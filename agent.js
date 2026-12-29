// Manus-style agent loop, modeled on OpenManus (ToolCallAgent + PlanningFlow):
// 1. a planner call makes a short numbered plan
// 2. the agent calls tools step by step until it writes the final answer
// 3. every plan change and tool call is sent to the page as an event
import fs from 'node:fs';
import path from 'node:path';
import { createToolContext, executeTool, makePlan, toolDefinitions, MAX_OBSERVE } from './tools.js';

const MAX_STEPS = Math.min(20, Math.max(3, Number(process.env.AGENT_MAX_STEPS) || 12));

function plannerPrompt(skillCatalog, memoryText) {
  return [
    'You are the planner of Manus, an AI agent that solves tasks with tools.',
    'Break the user task into 2 to 5 short steps, in order.',
    'Each step must name the tool that does the work: bash, python_execute, str_replace_editor, web_search, web_fetch or planning.',
    'The last step is writing the final answer for the user.',
    'Respect the long-term memory notes below when planning. Use them as facts and preferences.',
    'Consider all installed skills. Use the skills tool to load a skill when it fits a step.',
    'Skills library (load with skills tool "get" when needed):',
    skillCatalog || '(no skills installed)',
    'Long-term memory (respect these notes):',
    memoryText || '(no memories yet)',
    'Reply with JSON only, without code fences, in this exact shape:',
    '{"title":"short plan title","steps":["step 1","step 2"]}',
  ].join('\n');
}

function systemPrompt(workspace, { skillCatalog = '(no skills installed)', mcpCount = 0, memoryText = '' } = {}) {
  return [
    'You are Manus, an all-capable AI assistant that solves tasks by calling tools step by step.',
    `The initial working directory is: ${workspace}`,
    'Tools: bash (shell commands), python_execute (Python code), str_replace_editor (view/create/str_replace/insert/undo_edit files), planning (track the plan), web_search, web_fetch, github_search (find repos on GitHub), skill_find (find public skills on GitHub and show install options), models (search public Hugging Face models: callable vs catalog-only), browser (real headless Edge/Chrome: open pages, run page JavaScript, take screenshots), wide_research (parallel research sub-agents), skills (skill library: list, get, install, remove), memory (save/list/remove long-term notes), download (save any file from any link into the workspace: video, docs, images, archives, any type, no size limit).',
    mcpCount > 0
      ? `MCP tools are also available (${mcpCount} tools; names start with mcp__). Use them when they fit the task.`
      : 'No MCP tools are connected.',
    'Skills library (use the skills tool with command "get" to load a skill when it fits the task):',
    skillCatalog,
    'You can install more skills from GitHub with the skills tool (command "install", ref: owner/repo or a link to SKILL.md).',
    'Long-term memory (notes saved in earlier chats; use the memory tool to save, list or remove notes):',
    memoryText || '(no memories yet)',
    'How to work:',
    '- Respect all long-term memory notes. They are facts and preferences from earlier chats. Use them when relevant.',
    '- Use all installed skills. Load a skill with the skills tool (command "get") when it fits the task. Check the skills library before starting.',
    '- Do the task with tools; do not only describe it.',
    '- The plan is already created. Before you start a step, call planning with command "mark_step", step_index (0-based) and step_status "in_progress". When the step is done, mark it "completed".',
    '- Create and edit files in the working directory. Use str_replace_editor for file work and bash for commands.',
    '- Look at each tool output before moving on. If a tool fails, fix the cause and try again.',
    '- Keep going until the task is done. Then stop calling tools and write the final answer for the user: say what you did and show the key results.',
  ].join('\n');
}

function cleanPlanStep(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const text = value.step ?? value.task ?? value.description ?? value.title;
    if (typeof text === 'string') return text.trim();
  }
  return '';
}

// Read the planner JSON. If it is not valid, use one step with the task text.
export function parsePlanner(text, taskText) {
  let raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) raw = raw.slice(start, end + 1);
  try {
    const data = JSON.parse(raw);
    const steps = (Array.isArray(data.steps) ? data.steps : [])
      .map(cleanPlanStep)
      .filter(Boolean)
      .slice(0, 6);
    if (steps.length > 0) return makePlan(data.title || 'Plan', steps);
  } catch {
    // Not JSON: fall through.
  }
  return makePlan('Plan', [taskText.trim().slice(0, 200) || 'Do the task']);
}

function transcript(messages, limit = 8) {
  return messages
    .slice(-limit)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
    .join('\n\n');
}

function clipObserve(text) {
  const s = String(text ?? '');
  if (s.length <= MAX_OBSERVE) return s;
  return s.slice(0, MAX_OBSERVE) + '\n<response clipped><NOTE>Result shortened. Ask for a smaller part to see more.</NOTE>';
}

export async function runManus({
  messages,
  chat,
  webRequest,
  workspace,
  onEvent,
  maxSteps = MAX_STEPS,
  skills = null,
  mcp = null,
}) {
  const task = messages[messages.length - 1];
  if (!task || task.role !== 'user') {
    throw Object.assign(new Error('The last message must be from the user.'), { status: 400 });
  }
  const earlier = transcript(messages.slice(0, -1));
  const ctx = createToolContext({
    workspace,
    webRequest,
    onEvent,
    skills,
    mcp,
    chat: (msgs, opts = {}) => chat(msgs, opts),
  });
  const trace = [];
  const mcpTools = mcp && Array.isArray(mcp.definitions) ? mcp.definitions : [];
  const skillCatalog = skills ? skills.catalogText() : '(no skills installed)';
  let memoryText = '';
  try {
    memoryText = fs.readFileSync(path.join(workspace, 'MEMORY.md'), 'utf8').trim().slice(0, 2000);
  } catch {
    // No memory file yet.
  }

  // 1. Plan call (like the PlanningAgent in OpenManus).
  onEvent({ type: 'status', text: 'Making a plan...' });
  let planText = '';
  try {
    const planMsg = await chat(
      [
        { role: 'system', content: plannerPrompt(skillCatalog, memoryText) },
        { role: 'user', content: `${earlier ? `Earlier conversation:\n${earlier}\n\n` : ''}Task:\n${task.content}` },
      ],
      { timeoutMs: 45_000 }
    );
    planText = planMsg?.content || '';
  } catch (err) {
    console.error('Manus: planner failed:', err?.message || err);
  }
  ctx.plan = parsePlanner(planText, task.content);
  ctx.emitPlan();
  onEvent({ type: 'status', text: 'Working on the task...' });

  // 2. Agent loop (like ToolCallAgent in OpenManus).
  const chatMessages = [
    { role: 'system', content: systemPrompt(workspace, { skillCatalog, mcpCount: mcpTools.length, memoryText }) },
    ...messages.slice(0, -1).slice(-8).map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: task.content },
  ];

  let finalText = '';
  for (let step = 1; step <= maxSteps; step += 1) {
    let msg;
    try {
      msg = await chat(chatMessages, { tools: [...toolDefinitions, ...mcpTools], timeoutMs: 60_000 });
    } catch (err) {
      if (err?.name === 'AbortError') {
        onEvent({ type: 'status', text: 'The AI service was too slow.' });
      }
      throw err;
    }
    const content = typeof msg?.content === 'string' ? msg.content : '';
    const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];

    if (toolCalls.length === 0) {
      if (content.trim()) {
        finalText = content.trim();
        break;
      }
      chatMessages.push({
        role: 'user',
        content: 'Continue the task with a tool call, or write the final answer now if the task is done.',
      });
      continue;
    }

    // Keep the tool calls exactly as returned (they carry Gemini thought signatures).
    chatMessages.push({ role: 'assistant', content, tool_calls: toolCalls });

    for (const call of toolCalls) {
      const name = call?.function?.name || '';
      let args = {};
      let parseError = '';
      try {
        args = JSON.parse(call?.function?.arguments || '{}');
      } catch {
        parseError = 'The tool arguments were not valid JSON.';
      }
      const eventId = call?.id || `${step}-${trace.length}`;
      onEvent({ type: 'tool_start', id: eventId, name, args, step });
      let output;
      let ok = true;
      try {
        if (parseError) throw new Error(parseError);
        output = await executeTool(name, args, ctx);
      } catch (err) {
        ok = false;
        output = `Error: ${err?.message || err}`;
      }
      const clipped = clipObserve(output);
      trace.push({ name, ok, output: clipped });
      onEvent({ type: 'tool_end', id: eventId, name, ok, output: clipped.slice(0, 3000) });
      chatMessages.push({ role: 'tool', tool_call_id: call?.id || eventId, content: clipped });
    }
  }

  // 3. If the step limit was reached, ask once for the final answer without tools.
  if (!finalText) {
    onEvent({ type: 'status', text: 'Writing the final answer...' });
    try {
      const msg = await chat(
        [
          ...chatMessages,
          { role: 'user', content: 'Stop using tools. Write the final answer for the user now, based on the work done.' },
        ],
        { timeoutMs: 45_000 }
      );
      finalText = (msg?.content || '').trim();
    } catch (err) {
      console.error('Manus: final answer failed:', err?.message || err);
    }
    if (!finalText) {
      finalText = 'I reached the step limit before finishing. Check the plan and tool steps in the computer panel.';
    }
  }

  onEvent({ type: 'status', text: 'Done.' });
  return {
    reply: finalText,
    plan: ctx.plan,
    steps: trace.map((t) => ({ name: t.name, ok: t.ok })),
  };
}
