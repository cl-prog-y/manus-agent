// Tools for the Manus-style agent, in the spirit of OpenManus:
// bash, python_execute, str_replace_editor, planning, web_search, web_fetch.
// Zero dependencies.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findSkillsOnGithub, installSkillFromGithub, searchGithubRepos } from './skills.js';
import { closeBrowser, getBrowser } from './browser.js';

export const MAX_OBSERVE = 8000;
const MAX_EDIT_VIEW = 16000;
const TRUNCATED_NOTE =
  '<response clipped><NOTE>To save context only part of this result is shown. Narrow the request (for example a view_range or a smaller command) to see more.</NOTE>';

function clip(text, limit = MAX_OBSERVE) {
  const s = String(text ?? '');
  if (s.length <= limit) return s;
  return s.slice(0, limit) + '\n' + TRUNCATED_NOTE;
}

// ---------- process helpers ----------

function findBash() {
  if (process.platform !== 'win32') return '/bin/bash';
  const candidates = [];
  if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'));
  if (process.env['ProgramFiles(x86)']) candidates.push(path.join(process.env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'));
  if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'));
  for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir.replace(/"/g, ''), 'bash.exe'));
  }
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) return file;
    } catch {
      // Ignore bad PATH entries.
    }
  }
  return '';
}

export function runProcess(command, args, { cwd, timeoutMs = 60_000, input = '' } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { cwd, windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: err?.message || String(err), notFound: err?.code === 'ENOENT' });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore kill errors.
      }
      finish({
        code: -1,
        stdout,
        stderr: `${stderr}${stderr ? '\n' : ''}Command timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
      });
    }, timeoutMs);
    child.stdout?.on('data', (d) => {
      stdout += d.toString();
      if (stdout.length > MAX_OBSERVE * 4) stdout = stdout.slice(0, MAX_OBSERVE * 4);
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > MAX_OBSERVE * 4) stderr = stderr.slice(0, MAX_OBSERVE * 4);
    });
    child.on('error', (err) => {
      finish({ code: -1, stdout, stderr: err?.message || String(err), notFound: err?.code === 'ENOENT' });
    });
    child.on('close', (code) => finish({ code: code ?? 0, stdout, stderr }));
    if (input) {
      try {
        child.stdin.write(input);
        child.stdin.end();
      } catch {
        // Ignore stdin errors.
      }
    }
  });
}

// ---------- file path safety ----------

function resolveInWorkspace(workspace, p) {
  const raw = String(p ?? '');
  if (!raw) throw new Error('Parameter `path` is required.');
  const full = path.resolve(workspace, raw);
  const root = path.resolve(workspace);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error(`Path is outside the workspace (${workspace}): ${raw}`);
  }
  return full;
}

function numberedView(text, startLine = 1, endLine = null) {
  const lines = text.split('\n');
  const from = Math.max(1, startLine);
  const to = endLine && endLine > 0 ? Math.min(endLine, lines.length) : lines.length;
  const out = [];
  for (let i = from; i <= to; i += 1) out.push(`${String(i).padStart(6, ' ')}\t${lines[i - 1]}`);
  return out.join('\n');
}

// ---------- web helpers ----------

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)));
}

function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr|section|article|header|footer|table|ul|ol)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const SEARCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

function parseDuckDuckGoLite(html) {
  const results = [];
  const linkRe = /<a\b([^>]*class=['"]result-link['"][^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(html)) && results.length < 8) {
    const attrs = m[1];
    const title = htmlToText(m[2]);
    const hrefMatch = /href=['"]([^'"]+)['"]/i.exec(attrs);
    let url = hrefMatch ? decodeEntities(hrefMatch[1]) : '';
    const uddg = /[?&]uddg=([^&]+)/.exec(url);
    if (uddg) {
      try {
        url = decodeURIComponent(uddg[1]);
      } catch {
        // Keep the raw link.
      }
    } else if (url.startsWith('//')) {
      url = 'https:' + url;
    }
    // Snippet follows the title row.
    const rest = html.slice(linkRe.lastIndex);
    const snipMatch = /<td class=['"]result-snippet['"]>([\s\S]*?)<\/td>/i.exec(rest);
    const snippet = snipMatch ? htmlToText(snipMatch[1]).slice(0, 320) : '';
    if (title && url) results.push({ title, url, snippet });
  }
  return results;
}

// ---------- plan state ----------

const PLAN_STATUSES = new Set(['not_started', 'in_progress', 'completed', 'blocked']);

export function makePlan(title, steps, planId = 'main') {
  const list = (Array.isArray(steps) ? steps : []).map((s) => String(s).trim()).filter(Boolean);
  return {
    plan_id: planId,
    title: String(title || 'Plan').trim(),
    steps: list,
    statuses: list.map(() => 'not_started'),
    notes: list.map(() => ''),
  };
}

function formatPlan(plan) {
  if (!plan) return 'No plan yet.';
  const marks = { not_started: '[ ]', in_progress: '[~]', completed: '[x]', blocked: '[!]' };
  const lines = plan.steps.map((s, i) => {
    const note = plan.notes[i] ? ` (note: ${plan.notes[i]})` : '';
    return `${i}. ${marks[plan.statuses[i]] || '[ ]'} ${s}${note}`;
  });
  return `Plan: ${plan.title}\nID: ${plan.plan_id}\n${lines.join('\n')}`;
}

function planningTool(args, ctx) {
  const command = String(args.command || '');
  const status = args.step_status;
  if (command === 'create') {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    if (!args.title || steps.length === 0) throw new Error('create needs `title` and a non-empty `steps` list.');
    ctx.plan = makePlan(args.title, steps, args.plan_id || 'main');
    ctx.emitPlan();
    return `Plan created successfully.\n\n${formatPlan(ctx.plan)}`;
  }
  if (command === 'update') {
    if (!ctx.plan) throw new Error('No plan exists yet. Use command "create" first.');
    if (args.title) ctx.plan.title = String(args.title);
    if (Array.isArray(args.steps) && args.steps.length) {
      const old = ctx.plan;
      const next = makePlan(old.title, args.steps, old.plan_id);
      next.statuses = next.statuses.map((_, i) => old.statuses[i] || 'not_started');
      ctx.plan = next;
    }
    ctx.emitPlan();
    return `Plan updated.\n\n${formatPlan(ctx.plan)}`;
  }
  if (command === 'list') {
    return ctx.plan ? formatPlan(ctx.plan) : 'No plans yet.';
  }
  if (command === 'get') {
    return ctx.plan ? formatPlan(ctx.plan) : 'No plan found.';
  }
  if (command === 'set_active') {
    return ctx.plan ? `Active plan is ${ctx.plan.plan_id}.` : 'No plan exists yet.';
  }
  if (command === 'mark_step') {
    if (!ctx.plan) throw new Error('No plan exists yet.');
    const idx = Number(args.step_index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= ctx.plan.steps.length) {
      throw new Error(`step_index must be 0..${ctx.plan.steps.length - 1}.`);
    }
    if (status && !PLAN_STATUSES.has(status)) {
      throw new Error('step_status must be one of: not_started, in_progress, completed, blocked.');
    }
    if (status) ctx.plan.statuses[idx] = status;
    if (typeof args.step_notes === 'string') ctx.plan.notes[idx] = args.step_notes.slice(0, 400);
    ctx.emitPlan();
    return `Step ${idx} marked ${ctx.plan.statuses[idx]}.\n\n${formatPlan(ctx.plan)}`;
  }
  if (command === 'delete') {
    ctx.plan = null;
    ctx.emitPlan();
    return 'Plan deleted.';
  }
  throw new Error('Unknown command. Use: create, update, list, get, set_active, mark_step, delete.');
}

// ---------- tool context + executor ----------

export function createToolContext({ workspace, webRequest, onEvent, skills = null, mcp = null, chat = null }) {
  const ctx = {
    workspace,
    webRequest,
    skills,
    mcp,
    chat,
    plan: null,
    fileHistory: new Map(),
    emit: (event) => {
      try {
        onEvent?.(event);
      } catch {
        // Ignore listener errors.
      }
    },
    emitPlan() {
      ctx.emit({ type: 'plan', plan: ctx.plan });
    },
  };
  return ctx;
}

export const toolDefinitions = [
  {
    type: 'function',
    function: {
      name: 'bash',
      description:
        'Execute a shell command in the workspace folder (bash on this computer). Returns exit code, output and error text. Long commands are cut off after 60 seconds; run servers in the background with output redirected to a file.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The shell command to execute.' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'python_execute',
      description:
        'Execute Python code in the workspace folder and return what it prints. Use it for calculations, data work and quick scripts.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The Python code to run.' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'str_replace_editor',
      description:
        'View, create and edit files in the workspace. Commands: view (show a file with line numbers, or list a directory), create (new file with file_text), str_replace (replace old_str with new_str; old_str must match exactly once), insert (add new_str after line insert_line), undo_edit (revert the last edit).',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', enum: ['view', 'create', 'str_replace', 'insert', 'undo_edit'] },
          path: { type: 'string', description: 'File or directory path, relative to the workspace or absolute inside it.' },
          file_text: { type: 'string', description: 'Content for the create command.' },
          old_str: { type: 'string', description: 'Text to replace (str_replace).' },
          new_str: { type: 'string', description: 'New text for str_replace or insert.' },
          insert_line: { type: 'integer', description: 'Line number after which to insert (insert).' },
          view_range: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Optional [start, end] line range for view (1-based; end -1 means to the end).',
          },
        },
        required: ['command', 'path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'planning',
      description:
        'Create and track the task plan. Commands: create (plan_id, title, steps), update (title, steps), list, get, set_active, mark_step (step_index, step_status: not_started | in_progress | completed | blocked, optional step_notes), delete.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            enum: ['create', 'update', 'list', 'get', 'set_active', 'mark_step', 'delete'],
          },
          plan_id: { type: 'string' },
          title: { type: 'string' },
          steps: { type: 'array', items: { type: 'string' } },
          step_index: { type: 'integer' },
          step_status: { type: 'string', enum: ['not_started', 'in_progress', 'completed', 'blocked'] },
          step_notes: { type: 'string' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web (DuckDuckGo Lite) and return titles, links and short snippets.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search words.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: 'Open a web page (http or https) and return its readable text, cut to a short length.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Full page URL.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'skills',
      description:
        'Skill library: reusable instruction sets. Commands: list (show skills), get (name: load the full instructions of a skill), install (ref: GitHub owner/repo or link to a SKILL.md), remove (name). Load a matching skill before starting work.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', enum: ['list', 'get', 'install', 'remove'] },
          name: { type: 'string', description: 'Skill name (get, remove).' },
          ref: { type: 'string', description: 'GitHub repo or link (install).' },
          path: { type: 'string', description: 'Path of the SKILL.md inside the repo (install). Use it when a repo has several skills.' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'skill_find',
      description:
        'Search public skill libraries (GitHub repos and SKILL.md files) for a topic. Use it to find skills the user asks for, then show the matches and install the one the user picks with the skills tool (command "install").',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Topic or skill name to search for, for example "pdf" or "web research".' },
          limit: { type: 'integer', description: 'How many repos to show (1-10, default 5).' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'models',
      description:
        'Search public model lists on Hugging Face (no API key). Command "public" (query): returns model ids, marked [callable] (served by the HF router, needs an hf_ token) or [catalog-only] (listed on Hugging Face only). Use it to find models the user asks for, then guide them to Providers to select and save one.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', enum: ['public'], description: 'Use "public" to search public models.' },
          query: { type: 'string', description: 'Search words, for example "ablate", "qwen", "free" or "llama".' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'github_search',
      description:
        'Search public GitHub repositories, best match first by stars. Returns full name, link, description, stars, language and default branch.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search words.' },
          limit: { type: 'integer', description: 'How many results (1-10, default 5).' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser',
      description:
        'Control a real headless browser (Edge or Chrome). Commands: open (url: open the page and return its visible text), script (code: run JavaScript in the page and return the value), screenshot (path: save a PNG of the page into the workspace), close (close the browser).',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', enum: ['open', 'script', 'screenshot', 'close'] },
          url: { type: 'string', description: 'Page URL (open).' },
          code: { type: 'string', description: 'JavaScript to run in the page (script).' },
          path: { type: 'string', description: 'PNG file path in the workspace (screenshot, default screenshot.png).' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wide_research',
      description:
        'Wide research: run 2 to 4 separate research sub-agents in parallel on one question (different angles) and return their short findings together. Use it for broad questions that need many sides.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The main question.' },
          angles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional 2-4 angles or sub-questions. Empty = default angles.',
          },
        },
        required: ['question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory',
      description:
        'Long-term memory that stays between chats. Commands: save (text: one fact or preference to remember), list (show all saved notes), remove (text: notes that contain this text are deleted).',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', enum: ['save', 'list', 'remove'] },
          text: { type: 'string', description: 'The note text (save, remove).' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'download',
      description:
        'Download any file from any link into the workspace: video, audio, image, document, archive, data, any type. Streams to disk with no size limit and follows redirects. Parameters: url (required), path (optional file path inside the workspace, default downloads/<name from the link>).',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Full http or https link.' },
          path: { type: 'string', description: 'Optional save path inside the workspace (a folder ends with /).' },
        },
        required: ['url'],
      },
    },
  },
];

async function toolBash(args, ctx) {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command) throw new Error('Parameter `command` is required.');
  const bash = findBash();
  const result = bash
    ? await runProcess(bash, ['-c', command], { cwd: ctx.workspace, timeoutMs: 60_000 })
    : await runProcess(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
        cwd: ctx.workspace,
        timeoutMs: 60_000,
      });
  const parts = [`exit code: ${result.code}`];
  if (result.stdout.trim()) parts.push(`output:\n${result.stdout.trim()}`);
  if (result.stderr.trim()) parts.push(`error:\n${result.stderr.trim()}`);
  if (!result.stdout.trim() && !result.stderr.trim()) parts.push('(no output)');
  return parts.join('\n');
}

async function toolPython(args, ctx) {
  const code = typeof args.code === 'string' ? args.code : '';
  if (!code.trim()) throw new Error('Parameter `code` is required.');
  const candidates = process.platform === 'win32' ? ['py', 'python', 'python3'] : ['python3', 'python'];
  let lastError = '';
  for (const exe of candidates) {
    const argsList = exe === 'py' ? ['-3', '-c', code] : ['-c', code];
    const result = await runProcess(exe, argsList, { cwd: ctx.workspace, timeoutMs: 60_000, input: '' });
    // "spawn UNKNOWN" / permission denied means this command cannot start (not a Python error).
    const cannotStart =
      result.notFound ||
      (result.code === -1 &&
        !result.stdout &&
        !/timed out/i.test(result.stderr) &&
        /spawn |ENOENT|EACCES|Permission denied|not recognized/i.test(result.stderr));
    if (cannotStart) {
      lastError = `${exe}: ${result.notFound ? 'not found' : result.stderr.trim().slice(0, 80)}`;
      continue;
    }
    const parts = [`exit code: ${result.code}`];
    if (result.stdout.trim()) parts.push(`output:\n${result.stdout.trim()}`);
    if (result.stderr.trim()) parts.push(`error:\n${result.stderr.trim()}`);
    if (!result.stdout.trim() && !result.stderr.trim()) parts.push('(no output)');
    return parts.join('\n');
  }
  throw new Error(`Python is not available on this computer (${lastError || 'no python command'}). Use bash with node or another tool.`);
}

async function toolEditor(args, ctx) {
  const command = String(args.command || '');
  const filePath = resolveInWorkspace(ctx.workspace, args.path);
  const history = ctx.fileHistory;

  if (command === 'view') {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw new Error(`Path does not exist: ${args.path}`);
    }
    if (stat.isDirectory()) {
      const lines = [];
      const walk = (dir, depth) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
        for (const entry of entries) {
          const rel = path.relative(ctx.workspace, path.join(dir, entry.name)).replace(/\\/g, '/');
          lines.push(entry.isDirectory() ? `${rel}/` : rel);
          if (entry.isDirectory() && depth < 2) walk(path.join(dir, entry.name), depth + 1);
        }
      };
      walk(filePath, 1);
      if (lines.length === 0) return 'Directory is empty.';
      return clip(lines.slice(0, 400).join('\n'), MAX_EDIT_VIEW);
    }
    const text = fs.readFileSync(filePath, 'utf8');
    if (text.length > 200_000) return 'File is too large to view. Use bash (grep, sed, head) to look at parts of it.';
    const range = Array.isArray(args.view_range) ? args.view_range : null;
    const start = range && range.length === 2 ? Math.max(1, Number(range[0]) || 1) : 1;
    const end = range && range.length === 2 ? Number(range[1]) || -1 : -1;
    const out = `Here's the content of ${args.path} with line numbers:\n${numberedView(text, start, end)}`;
    return clip(out, MAX_EDIT_VIEW);
  }

  if (command === 'create') {
    if (typeof args.file_text !== 'string') throw new Error('Parameter `file_text` is required.');
    if (fs.existsSync(filePath)) throw new Error(`File already exists: ${args.path}. Use str_replace or insert to edit it.`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, args.file_text, 'utf8');
    history.set(filePath, []);
    return `File created successfully at: ${args.path}`;
  }

  if (command === 'str_replace') {
    if (typeof args.old_str !== 'string') throw new Error('Parameter `old_str` is required.');
    const oldStr = args.old_str;
    const newStr = typeof args.new_str === 'string' ? args.new_str : '';
    if (oldStr === '') throw new Error('old_str must not be empty.');
    if (oldStr === newStr) throw new Error('old_str and new_str are the same; nothing to change.');
    const text = fs.readFileSync(filePath, 'utf8');
    const first = text.indexOf(oldStr);
    if (first === -1) throw new Error(`old_str was not found in ${args.path}. Use view to check the exact text.`);
    if (text.indexOf(oldStr, first + oldStr.length) !== -1) {
      throw new Error('old_str is not unique in the file. Add more context to make it match exactly once.');
    }
    const before = text.slice(0, first);
    const lineNo = before.split('\n').length;
    const updated = text.replace(oldStr, newStr);
    const stack = history.get(filePath) || [];
    stack.push(text);
    if (stack.length > 10) stack.shift();
    history.set(filePath, stack);
    fs.writeFileSync(filePath, updated, 'utf8');
    return `The file ${args.path} has been edited at line ${lineNo}.`;
  }

  if (command === 'insert') {
    if (!Number.isInteger(args.insert_line) || args.insert_line < 0) {
      throw new Error('Parameter `insert_line` must be a whole number of 0 or more.');
    }
    if (typeof args.new_str !== 'string') throw new Error('Parameter `new_str` is required.');
    const text = fs.readFileSync(filePath, 'utf8');
    const lines = text.split('\n');
    if (args.insert_line > lines.length) {
      throw new Error(`insert_line ${args.insert_line} is past the end of the file (${lines.length} lines).`);
    }
    const stack = history.get(filePath) || [];
    stack.push(text);
    if (stack.length > 10) stack.shift();
    history.set(filePath, stack);
    const inserted = args.new_str.split('\n');
    lines.splice(args.insert_line, 0, ...inserted);
    fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
    return `Inserted ${inserted.length} line(s) after line ${args.insert_line} in ${args.path}.`;
  }

  if (command === 'undo_edit') {
    const stack = history.get(filePath);
    if (!stack || stack.length === 0) throw new Error(`No edits to undo for ${args.path}.`);
    const previous = stack.pop();
    fs.writeFileSync(filePath, previous, 'utf8');
    return `Last edit to ${args.path} reverted.`;
  }

  throw new Error(`Unknown command: ${command}. Use view, create, str_replace, insert or undo_edit.`);
}

async function toolWebSearch(args, ctx) {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) throw new Error('Parameter `query` is required.');
  const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
  const res = await ctx.webRequest(url, { headers: SEARCH_HEADERS, timeoutMs: 30_000 });
  if (res.status < 200 || res.status >= 300) throw new Error(`Search failed with status ${res.status}.`);
  const results = parseDuckDuckGoLite(res.text);
  if (results.length === 0) return 'No search results were found or the search page could not be read.';
  return results
    .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`)
    .join('\n\n');
}

async function toolWebFetch(args, ctx) {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  let target;
  try {
    target = new URL(rawUrl);
  } catch {
    throw new Error('Parameter `url` must be a full http or https URL.');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('Only http and https URLs can be opened.');
  }
  const res = await ctx.webRequest(target.href, { headers: SEARCH_HEADERS, timeoutMs: 30_000 });
  if (res.status < 200 || res.status >= 300) throw new Error(`The page returned status ${res.status}.`);
  const html = res.text.slice(0, 600_000);
  const isHtml = /<html|<!doctype|<body|<p[\s>]/i.test(html);
  if (!isHtml) return clip(html.trim(), MAX_OBSERVE);
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? htmlToText(titleMatch[1]) : '';
  const body = htmlToText(html);
  const head = title ? `Title: ${title}\nURL: ${target.href}\n\n` : `URL: ${target.href}\n\n`;
  return clip(head + body, MAX_OBSERVE);
}

async function toolSkills(args, ctx) {
  if (!ctx.skills) throw new Error('The skills library is not available.');
  const command = String(args.command || 'list');
  if (command === 'list') {
    const list = ctx.skills.list();
    if (list.length === 0) return 'No skills installed.';
    return list.map((s) => `- ${s.name}: ${s.description}${s.source ? ` (from ${s.source})` : ''}`).join('\n');
  }
  if (command === 'get') {
    const skill = ctx.skills.get(args.name);
    if (!skill) throw new Error(`Skill not found: ${args.name}. Use command "list" to see all skills.`);
    return `Skill: ${skill.name}\n${skill.description}\n\n${skill.content}`;
  }
  if (command === 'install') {
    const ref = String(args.ref || args.name || '').trim();
    if (!ref) throw new Error('Parameter `ref` is required for install.');
    const result = await installSkillFromGithub(ctx.skills, ref, ctx.webRequest, {
      path: typeof args.path === 'string' ? args.path : '',
    });
    if (result.choices) {
      const list = result.choices.map((c, i) => `${i + 1}. ${c.path}`).join('\n');
      return `That repo has ${result.choices.length} SKILL.md files. Nothing was installed.\n\n${list}\n\nAsk the user which one to install (do not pick one yourself), then call skills install again with "ref": "${ref}" and "path" set to the chosen path.`;
    }
    const skill = result.skill;
    ctx.emit?.({ type: 'skills' });
    return `Installed skill "${skill.name}" from ${skill.source}.\nDescription: ${skill.description}\n\n${skill.content}`;
  }
  if (command === 'remove') {
    const ok = ctx.skills.remove(args.name);
    if (!ok) throw new Error(`Skill not found: ${args.name}`);
    ctx.emit?.({ type: 'skills' });
    return `Removed skill "${args.name}".`;
  }
  throw new Error('Unknown command. Use: list, get, install, remove.');
}

async function toolSkillFind(args, ctx) {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) throw new Error('Parameter `query` is required.');
  const limit = Math.min(10, Math.max(1, Number(args.limit) || 5));
  const repos = await searchGithubRepos(`${query} SKILL.md`, ctx.webRequest, limit);
  const skillsFound = await findSkillsOnGithub(query, ctx.webRequest, limit);
  const lines = [];
  if (skillsFound.length > 0) {
    lines.push('Skills found (ready to install with the skills tool: command "install", ref + path):');
    skillsFound.forEach((s, i) => {
      lines.push(`${i + 1}. ${s.name || 'skill'} — ${s.repo || ''}${s.path ? ` (path: ${s.path})` : ''}${s.skillDescription ? `\n   ${s.skillDescription}` : ''}`);
    });
  }
  if (repos.length > 0) {
    lines.push('Repo results (may contain SKILL.md files):');
    repos.forEach((r, i) => {
      lines.push(`${i + 1}. ${r.full_name} (${r.stars} stars)\n   ${r.url}\n   ${r.description || ''}`.trimEnd());
    });
  }
  if (lines.length === 0) return 'No public skills or repos were found for that topic.';
  lines.push('Ask the user which one to install, then call skills install with its ref (and path when known).');
  return lines.join('\n\n');
}

async function toolModels(args, ctx) {
  const command = String(args.command || 'public').toLowerCase();
  if (command !== 'public') throw new Error('Unknown command. Use: public (query).');
  const q = String(args.query || args.q || '').trim();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const routerRes = await ctx.webRequest('https://router.huggingface.co/v1/models', { timeoutMs: 15_000 });
  if (routerRes.status < 200 || routerRes.status >= 300) throw new Error('Could not fetch the Hugging Face router model list.');
  let rj;
  try { rj = JSON.parse(routerRes.text); } catch { rj = null; }
  const rArr = Array.isArray(rj) ? rj : Array.isArray(rj?.data) ? rj.data : Array.isArray(rj?.models) ? rj.models : [];
  const routerIds = rArr.map((m) => (typeof m === 'string' ? m : m?.id || m?.name || '')).filter(Boolean);
  const routerSet = new Set(routerIds.map((id) => id.toLowerCase()));
  const searchUrl = `https://huggingface.co/api/models?filter=text-generation&sort=downloads&direction=-1&limit=60${q ? `&search=${encodeURIComponent(q)}` : ''}`;
  let catIds = [];
  try {
    const catRes = await ctx.webRequest(searchUrl, { timeoutMs: 15_000 });
    if (catRes.status >= 200 && catRes.status < 300) {
      const cat = JSON.parse(catRes.text);
      if (Array.isArray(cat)) catIds = cat.map((x) => String(x?.id || '').trim()).filter(Boolean);
    }
  } catch {
    // Keep going with the router list only.
  }
  const ids = [];
  const callable = [];
  const push = (id, isCallable) => {
    if (!id || ids.includes(id)) return;
    ids.push(id);
    callable.push(Boolean(isCallable));
  };
  const nameMatch = terms.length > 0 && terms.every((t) => 'hugging face huggingface'.includes(t));
  if (!nameMatch) {
    for (const id of catIds) push(id, routerSet.has(id.toLowerCase()));
  }
  if (terms.length === 0 || nameMatch) {
    for (const id of routerIds) push(id, true);
  } else {
    for (const id of routerIds) if (terms.some((t) => id.toLowerCase().includes(t))) push(id, true);
  }
  if (ids.length === 0) return 'No Hugging Face public models matched that search.';
  const lines = [`Found ${ids.length} Hugging Face public model(s)${q ? ` for "${q}"` : ''}. [callable] = served by the HF router (needs an hf_ token). [catalog-only] = listed on Hugging Face only.`];
  for (let i = 0; i < Math.min(ids.length, 60); i += 1) {
    lines.push(`${i + 1}. ${ids[i]}${callable[i] ? '  [callable]' : '  [catalog-only]'}`);
  }
  lines.push('To use a callable model: open Providers in the sidebar, click it (or paste the id), add an hf_... token, then press "Save and use". WARP proxy is used when it is on.');
  return lines.join('\n');
}

async function toolGithubSearch(args, ctx) {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) throw new Error('Parameter `query` is required.');
  const limit = Math.min(10, Math.max(1, Number(args.limit) || 5));
  const results = await searchGithubRepos(query, ctx.webRequest, limit);
  if (results.length === 0) return 'No GitHub repositories were found.';
  return results
    .map((r, i) => `${i + 1}. ${r.full_name} (${r.stars} stars${r.language ? `, ${r.language}` : ''}, branch ${r.branch})\n   ${r.url}\n   ${r.description}`.trimEnd())
    .join('\n\n');
}

async function toolBrowser(args, ctx) {
  const command = String(args.command || '');
  if (command === 'close') {
    await closeBrowser();
    return 'Browser closed.';
  }
  const browser = getBrowser();
  if (command === 'open') {
    const url = String(args.url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('Parameter `url` must be a full http or https URL.');
    return clip(await browser.open(url), MAX_OBSERVE);
  }
  if (command === 'script') {
    const code = typeof args.code === 'string' ? args.code.trim() : '';
    if (!code) throw new Error('Parameter `code` is required.');
    return clip(await browser.script(code), MAX_OBSERVE);
  }
  if (command === 'screenshot') {
    let rel = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : 'screenshot.png';
    if (!/\.png$/i.test(rel)) rel += '.png';
    const full = resolveInWorkspace(ctx.workspace, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const size = await browser.screenshot(full);
    return `Screenshot saved: ${rel} (${size} bytes) in the workspace. Open it from the Files panel.`;
  }
  throw new Error('Unknown command. Use open, script, screenshot or close.');
}

async function toolWideResearch(args, ctx) {
  if (!ctx.chat) throw new Error('The model is not available for wide research.');
  const question = String(args.question || '').trim();
  if (!question) throw new Error('Parameter `question` is required.');
  const defaultAngles = [
    'key facts, definitions and how it works',
    'examples, numbers, dates and comparisons',
    'risks, limits, problems and criticism',
    'practical steps, tools and best sources',
  ];
  const angles = (Array.isArray(args.angles) && args.angles.length ? args.angles : defaultAngles)
    .map((a) => String(a).trim())
    .filter(Boolean)
    .slice(0, 4);
  const parts = await Promise.all(
    angles.map(async (angle) => {
      try {
        const msg = await ctx.chat(
          [
            {
              role: 'system',
              content:
                'You are one research sub-agent in a wide research team. Do only your assigned angle. Be brief: notes and key points only.',
            },
            {
              role: 'user',
              content: `Main question: ${question}\n\nYour angle: ${angle}\n\nGive 4 to 6 short factual points. Say when you are not sure.`,
            },
          ],
          { timeoutMs: 60_000 }
        );
        const text = (msg?.content || '').trim();
        return `--- Angle: ${angle} ---\n${text || '(empty result)'}`;
      } catch (err) {
        return `--- Angle: ${angle} ---\nFAILED: ${err?.message || err}`;
      }
    })
  );
  return parts.join('\n\n');
}

async function toolDownload(args, ctx) {
  const url = String(args.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Parameter `url` must be a full http or https URL.');
  const res = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      Accept: '*/*',
    },
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!res.ok) throw new Error(`The link returned status ${res.status}.`);

  const cd = res.headers.get('content-disposition') || '';
  const mUtf = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const mPlain = /filename="?([^";]+)"?/i.exec(cd);
  let name = '';
  if (mUtf) {
    try {
      name = decodeURIComponent(mUtf[1]);
    } catch {
      name = mUtf[1];
    }
  } else if (mPlain) {
    name = mPlain[1];
  }
  const finalUrl = res.url || url;
  if (!name) {
    try {
      const u = new URL(finalUrl);
      name = decodeURIComponent(path.posix.basename(u.pathname));
    } catch {
      name = '';
    }
  }
  name = (name || 'download').replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'download';

  let rel = typeof args.path === 'string' && args.path.trim() ? args.path.trim().replace(/\\/g, '/') : `downloads/${name}`;
  if (rel.endsWith('/')) rel += name;
  const full = resolveInWorkspace(ctx.workspace, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });

  const out = fs.createWriteStream(full);
  let bytes = 0;
  try {
    if (!res.body) throw new Error('The link returned no data.');
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (!out.write(Buffer.from(chunk))) {
        await new Promise((resolve) => out.once('drain', resolve));
      }
    }
    await new Promise((resolve, reject) => {
      out.end(() => resolve());
      out.on('error', reject);
    });
  } catch (err) {
    try {
      out.destroy();
      fs.rmSync(full, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
    throw new Error(`Download failed: ${err?.message || err}`);
  }
  const type = res.headers.get('content-type') || 'unknown';
  const relOut = path.relative(ctx.workspace, full).replace(/\\/g, '/');
  return `Downloaded ${relOut} (${bytes} bytes, type ${type}) from ${finalUrl}`;
}

async function toolMemory(args, ctx) {
  const command = String(args.command || '');
  const text = typeof args.text === 'string' ? args.text.trim().replace(/\s*\n\s*/g, ' ') : '';
  const file = path.join(ctx.workspace, 'MEMORY.md');
  let content = '';
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch {
    content = '';
  }
  const notes = content
    .split('\n')
    .map((line) => line.replace(/^-\s*/, '').trim())
    .filter((line) => line && !line.startsWith('#'));
  if (command === 'list') {
    if (notes.length === 0) return 'No memories saved yet.';
    return notes.map((note, i) => `${i + 1}. ${note}`).join('\n');
  }
  if (command === 'save') {
    if (!text) throw new Error('Parameter `text` is required.');
    if (notes.some((note) => note.toLowerCase() === text.toLowerCase())) return `Already in memory: ${text}`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# Memory\n\n${[...notes, text].map((note) => `- ${note}`).join('\n')}\n`);
    return `Saved to memory: ${text}`;
  }
  if (command === 'remove') {
    if (!text) throw new Error('Parameter `text` is required.');
    const keep = notes.filter((note) => !note.toLowerCase().includes(text.toLowerCase()));
    const removed = notes.length - keep.length;
    if (removed === 0) return `No memory note contains: ${text}`;
    fs.writeFileSync(file, `# Memory\n\n${keep.map((note) => `- ${note}`).join('\n')}\n`);
    return `Removed ${removed} note(s).`;
  }
  throw new Error('Unknown command. Use save, list or remove.');
}

export async function executeTool(name, args, ctx) {
  const input = args && typeof args === 'object' ? args : {};
  if (String(name).startsWith('mcp__')) {
    if (!ctx.mcp) throw new Error('No MCP servers are connected. Add servers to .mcp.json and restart the server.');
    return ctx.mcp.execute(name, input);
  }
  switch (name) {
    case 'skills':
      return toolSkills(input, ctx);
    case 'skill_find':
      return toolSkillFind(input, ctx);
    case 'github_search':
      return toolGithubSearch(input, ctx);
    case 'models':
      return toolModels(input, ctx);
    case 'skill_find':
      return toolSkillFind(input, ctx);
    case 'browser':
      return toolBrowser(input, ctx);
    case 'wide_research':
      return toolWideResearch(input, ctx);
    case 'memory':
      return toolMemory(input, ctx);
    case 'download':
      return toolDownload(input, ctx);
    case 'bash':
      return toolBash(input, ctx);
    case 'python_execute':
      return toolPython(input, ctx);
    case 'str_replace_editor':
      return toolEditor(input, ctx);
    case 'planning':
      return planningTool(input, ctx);
    case 'web_search':
      return toolWebSearch(input, ctx);
    case 'web_fetch':
      return toolWebFetch(input, ctx);
    default:
      throw new Error(`Unknown tool '${name}'.`);
  }
}
