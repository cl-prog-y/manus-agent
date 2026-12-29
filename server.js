import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import {
  connectWarp,
  disconnectWarp,
  fetchViaProxy,
  getWarpStatus,
  installWarp,
  WARP_PROXY,
} from './warp.js';
import { runManus } from './agent.js';
import { findSkillsOnGithub, installSkillFromGithub, searchGithubRepos, SkillStore } from './skills.js';
import { McpManager } from './mcp.js';
import { browserInfo } from './browser.js';
import { getI2PStatus } from './i2p.js';
import { CONTAINER_IMAGES, CONTAINER_VARIANTS, createContainer, detectRuntime, execInContainer, ensureImage, isDockerAvailable, isUdockerAvailable, listContainers, pullImage, removeContainer, runInSandbox, stopContainer } from './container.js';
import { addNotes, fetchMemoryFileFromGithub, findMemoryFilesOnGithub, readNotes, textToNotes, writeNotes } from './memory.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'web');
// The Manus agent works inside this folder.
const WORKSPACE_DIR = process.env.DATA_DIR || path.join(ROOT, 'workspace');
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
// Reusable skill instructions (skills/<name>/SKILL.md).
const skills = new SkillStore(path.join(ROOT, 'skills'));
// MCP servers from .mcp.json (optional).
const mcp = new McpManager(path.join(ROOT, '.mcp.json'));
// Long-term memory notes (workspace/MEMORY.md), shared with the memory tool.
const MEMORY_FILE = path.join(WORKSPACE_DIR, 'MEMORY.md');

// Load .env if it exists. Keep existing environment variables.
function loadEnvFile() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
loadEnvFile();

const PORT = Number(process.env.PORT) || 3000;
// Bind all interfaces by default so an Android phone on the same Wi-Fi can connect.
// Set HOST=127.0.0.1 in .env to keep the server local only.
const HOST = process.env.HOST || '0.0.0.0';

// The Arena setup script saves the key to ~/.arena/token. Use it when
// ARENA_API_KEY is not set in .env or the environment.
function readArenaToken() {
  try {
    return fs.readFileSync(path.join(os.homedir(), '.arena', 'token'), 'utf8').trim();
  } catch {
    return '';
  }
}

// Provider order: Kilo AI Gateway (KILO_API_KEY), then Google AI Studio
// (GEMINI_API_KEY), then Arena settings.
function pickProvider() {
  if (process.env.KILO_API_KEY) {
    return {
      name: 'Kilo',
      apiKey: process.env.KILO_API_KEY,
      baseUrl: (process.env.KILO_BASE_URL || 'https://ai-gateway.kilo.ai/api/v1').replace(/\/+$/, ''),
      model: process.env.KILO_MODEL || 'kilo-auto/free',
    };
  }
  if (process.env.GEMINI_API_KEY) {
    return {
      name: 'Google Gemini',
      apiKey: process.env.GEMINI_API_KEY,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    };
  }
  return {
    name: 'Arena',
    apiKey: process.env.ARENA_API_KEY || readArenaToken(),
    baseUrl: (process.env.ARENA_BASE_URL || 'https://api.arena.ai/v1').replace(/\/+$/, ''),
    model: process.env.ARENA_MODEL || 'arena-auto',
  };
}

// When true, all AI API requests go through the local Cloudflare WARP proxy.
let warpEnabled = false;
let warpIp = '';

// Send an HTTP request to the AI provider. Uses the WARP proxy when it is on.
async function providerRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 30_000 } = {}) {
  if (warpEnabled) {
    try {
      return await fetchViaProxy(url, { method, headers, body, timeoutMs });
    } catch (err) {
      const wrapped = new Error(`WARP proxy request failed: ${err?.message || err}`);
      wrapped.proxy = true;
      throw wrapped;
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const upstream = await fetch(url, {
      method,
      headers,
      body: body ?? undefined,
      signal: controller.signal,
    });
    return { status: upstream.status, headers: upstream.headers, text: await upstream.text() };
  } finally {
    clearTimeout(timer);
  }
}

const AI = pickProvider();
let AI_PROVIDER_NAME = AI.name;
let AI_API_KEY = AI.apiKey;
let AI_BASE_URL = AI.baseUrl;
let AI_MODEL = AI.model;

// ---------- Providers added in Manus's Computer (providers.json) ----------
// Worldwide OpenAI-compatible providers. With only an API key, the server
// tries these in parallel and uses the one that answers with a model list.
const KNOWN_PROVIDERS = [
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  { name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1' },
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { name: 'xAI (Grok)', baseUrl: 'https://api.x.ai/v1' },
  { name: 'Together AI', baseUrl: 'https://api.together.xyz/v1' },
  { name: 'Fireworks AI', baseUrl: 'https://api.fireworks.ai/inference/v1' },
  { name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1' },
  { name: 'SambaNova', baseUrl: 'https://api.sambanova.ai/v1' },
  { name: 'Nebius', baseUrl: 'https://api.studio.nebius.ai/v1' },
  { name: 'Hyperbolic', baseUrl: 'https://api.hyperbolic.xyz/v1' },
  { name: 'Kilo Gateway', baseUrl: 'https://ai-gateway.kilo.ai/api/v1' },
  { name: 'Perplexity', baseUrl: 'https://api.perplexity.ai' },
  { name: 'Hugging Face', baseUrl: 'https://router.huggingface.co/v1' },
  { name: 'Ollama (local)', baseUrl: 'http://127.0.0.1:11434/v1', keyless: true },
  { name: 'LM Studio (local)', baseUrl: 'http://127.0.0.1:1234/v1', keyless: true },
  { name: 'vLLM (local)', baseUrl: 'http://127.0.0.1:8000/v1', keyless: true },
  { name: 'LocalAI (local)', baseUrl: 'http://127.0.0.1:8080/v1', keyless: true },
  { name: 'Jan (local)', baseUrl: 'http://127.0.0.1:1337/v1', keyless: true },
  { name: 'GPT4All (local)', baseUrl: 'http://127.0.0.1:4891/v1', keyless: true },
  { name: 'text-gen-webui (local)', baseUrl: 'http://127.0.0.1:5000/v1', keyless: true },
];

const PROVIDERS_FILE = path.join(ROOT, 'providers.json');

function loadProviderStore() {
  try {
    const data = JSON.parse(fs.readFileSync(PROVIDERS_FILE, 'utf8'));
    return {
      providers: Array.isArray(data.providers) ? data.providers : [],
      activeId: typeof data.activeId === 'string' ? data.activeId : '',
      activeModel: typeof data.activeModel === 'string' ? data.activeModel : '',
    };
  } catch {
    return { providers: [], activeId: '', activeModel: '' };
  }
}

function saveProviderStore(store) {
  fs.writeFileSync(PROVIDERS_FILE, JSON.stringify(store, null, 2));
}

// Make a provider link clean. A bare host (no path) becomes ".../v1".
function normalizeProviderUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  let parsed;
  try {
    parsed = new URL(u);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  let text = u.replace(/\/+$/, '');
  if (parsed.pathname === '/' || parsed.pathname === '') text = `${text}/v1`;
  return text;
}

function applyActiveProvider() {
  const store = loadProviderStore();
  const active = store.providers.find((p) => p.id === store.activeId);
  if (active) {
    AI_PROVIDER_NAME = active.name || 'Custom provider';
    AI_BASE_URL = active.baseUrl;
    AI_API_KEY = active.apiKey || '';
    AI_MODEL = store.activeModel || active.lastModel || AI.model;
  } else {
    AI_PROVIDER_NAME = AI.name;
    AI_BASE_URL = AI.baseUrl;
    AI_API_KEY = AI.apiKey;
    AI_MODEL = AI.model;
  }
  modelCache = { at: 0, list: [] };
}

// GET {baseUrl}/models with the key. Returns sorted model ids.
async function fetchModelsFor(baseUrl, apiKey, timeoutMs = 15_000) {
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await providerRequest(`${baseUrl}/models`, { headers, timeoutMs });
  if (res.status < 200 || res.status >= 300) throw new Error(`status ${res.status}`);
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new Error('bad answer from /models');
  }
  const raw = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : Array.isArray(data) ? data : [];
  const ids = raw.map((m) => (typeof m === 'string' ? m : m?.id || m?.name || m?.model || '')).filter(Boolean);
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b)).slice(0, 600);
}

// Pick a cheap-looking model for the 1-token key check.
function pickDetectModel(models) {
  return models.find((m) => /(mini|flash|lite|small|haiku|free|tiny|nano)/i.test(m)) || models[0];
}

// Some providers show /models without a key. A 1-token chat request proves the key works.
async function verifyProviderKey(baseUrl, apiKey, model) {
  if (!apiKey || !model) return true;
  try {
    const res = await providerRequest(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
      timeoutMs: 15_000,
    });
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

// Try every known provider in parallel with this key. Providers whose key is
// confirmed come first (verified: true). Keyless local servers (keyless: true)
// and providers with a public /models list are kept too, marked verified: false.
async function detectProviderFor(apiKey) {
  const key = String(apiKey || '').trim();
  const matches = await Promise.all(
    KNOWN_PROVIDERS.map(async (p) => {
      try {
        const models = await fetchModelsFor(p.baseUrl, key, 9_000);
        if (models.length === 0) return null;
        const verified = p.keyless ? false : await verifyProviderKey(p.baseUrl, key, pickDetectModel(models));
        return { name: p.name, baseUrl: p.baseUrl, models, verified, keyless: Boolean(p.keyless), public: !verified && !p.keyless };
      } catch {
        return null;
      }
    })
  );
  return matches.filter(Boolean).sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0));
}

function providerSummary(p) {
  return {
    id: p.id,
    name: p.name || '',
    baseUrl: p.baseUrl,
    hasKey: Boolean(p.apiKey),
    keyHint: p.apiKey ? `...${String(p.apiKey).slice(-4)}` : '',
    lastModel: p.lastModel || '',
  };
}
// Real swarm: one model call makes the plan, then one separate model call
// runs each sub-agent role in parallel, then one final call joins the results.
const MAX_SUB_AGENTS = 4;
const STAGE_TIMEOUT_MS = 60_000;
const STYLE_PROMPT =
  process.env.SYSTEM_PROMPT || 'Give clear, useful answers. Use short sections when it helps.';

const PLAN_SYSTEM_PROMPT = [
  'You are the planner of a swarm of AI agents.',
  'Read the conversation and the user\'s new message.',
  'Make a short plan and choose 2 to 4 sub-agents with different roles that each do a useful part of the work.',
  'Reply with JSON only, without code fences, in this exact shape:',
  '{"plan":"one or two sentences","tasks":[{"role":"short role name","task":"clear task for this sub-agent"}]}',
].join('\n');

const FINAL_SYSTEM_PROMPT = [
  'You are the lead orchestrator of a swarm of AI agents.',
  'You get a plan and the results of real sub-agent model calls.',
  'Join the sub-agent results into one final answer for the user.',
  'Start with a short plan and the list of sub-agents that were used.',
  'Do not invent sub-agents, tools, or results that are not in the list.',
  'If a sub-agent failed, say so in one short line.',
  STYLE_PROMPT,
].join('\n');

const MAX_BODY_BYTES = 256 * 1024;
const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 8000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function cleanMessages(input) {
  if (!Array.isArray(input)) return null;
  const cleaned = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') return null;
    if (item.role !== 'user' && item.role !== 'assistant') return null;
    if (typeof item.content !== 'string') return null;
    const content = item.content.trim();
    if (!content) continue;
    if (content.length > MAX_MESSAGE_CHARS) return null;
    cleaned.push({ role: item.role, content });
  }
  if (cleaned.length === 0) return null;
  if (cleaned.length > MAX_MESSAGES) {
    return cleaned.slice(cleaned.length - MAX_MESSAGES);
  }
  return cleaned;
}

const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Models the user can pick from. Cached for 10 minutes.
const MODEL_CACHE_MS = 10 * 60 * 1000;
let modelCache = { at: 0, list: [] };

// Gemini lists many models that are not for chat (images, audio, TTS). Skip them.
function isChatModel(id) {
  if (AI_PROVIDER_NAME !== 'Google Gemini') return true;
  return (
    /^gemini-/.test(id) &&
    !/tts|image|transcribe|nano-banana|lyria|computer-use|robotics|embedding|antigravity|omni|live|audio/i.test(
      id
    )
  );
}

async function listModels() {
  const now = Date.now();
  if (modelCache.list.length > 0 && now - modelCache.at < MODEL_CACHE_MS) {
    return modelCache.list;
  }
  try {
    const headers = {};
    if (AI_API_KEY) headers.Authorization = `Bearer ${AI_API_KEY}`;
    const res = await providerRequest(`${AI_BASE_URL}/models`, {
      headers,
      timeoutMs: 20_000,
    });
    if (res.status < 200 || res.status >= 300) throw new Error(`status ${res.status}`);
    const data = JSON.parse(res.text);
    const ids = (Array.isArray(data.data) ? data.data : [])
      .map((m) => String(m.id || '').replace(/^models\//, ''))
      .filter((id) => id && isChatModel(id));
    const list = [...new Set(ids)];
    if (!list.includes(AI_MODEL)) list.unshift(AI_MODEL);
    modelCache = { at: now, list };
    return list;
  } catch (err) {
    console.error('Model list failed:', err?.message || err);
    return modelCache.list.length > 0 ? modelCache.list : [AI_MODEL];
  }
}

// One OpenAI-compatible chat completion call. Retries short failures
// (rate limit, high demand, network) up to 3 times. Throws AbortError on timeout.
async function callModel(messages, { model = AI_MODEL, timeoutMs = STAGE_TIMEOUT_MS, attempts = 3 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let retry = false;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (AI_API_KEY) headers.Authorization = `Bearer ${AI_API_KEY}`;
      const res = await providerRequest(`${AI_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, messages }),
        timeoutMs,
      });

      const text = res.text;
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }

      if (res.status < 200 || res.status >= 300) {
        const detail =
          data?.error?.message || data?.message || `The AI API returned status ${res.status}.`;
        console.error('AI API error:', res.status, text.slice(0, 500));
        lastError = new Error(`The AI service failed: ${detail}`);
        retry = RETRY_STATUSES.has(res.status);
      } else {
        const reply = data?.choices?.[0]?.message?.content;
        if (typeof reply === 'string' && reply.trim()) return reply.trim();
        lastError = new Error('The AI service returned an empty answer.');
        retry = true;
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      lastError = err;
      retry = true;
    }
    if (!retry || attempt === attempts) throw lastError;
    await sleep(1200 * attempt);
  }
  throw lastError;
}

// One chat completion call that may return tool calls (Manus agent).
// Returns { content, tool_calls } where tool_calls are kept exactly as sent.
async function callModelRaw(
  messages,
  { model = AI_MODEL, tools = null, timeoutMs = STAGE_TIMEOUT_MS, attempts = 3 } = {}
) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let retry = false;
    try {
      const payload = { model, messages };
      if (tools) payload.tools = tools;
      const headers = { 'Content-Type': 'application/json' };
      if (AI_API_KEY) headers.Authorization = `Bearer ${AI_API_KEY}`;
      const res = await providerRequest(`${AI_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        timeoutMs,
      });

      const text = res.text;
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }

      if (res.status < 200 || res.status >= 300) {
        const detail =
          data?.error?.message || data?.message || `The AI API returned status ${res.status}.`;
        console.error('AI API error:', res.status, text.slice(0, 500));
        lastError = new Error(`The AI service failed: ${detail}`);
        retry = RETRY_STATUSES.has(res.status);
      } else {
        const message = data?.choices?.[0]?.message;
        const content = Array.isArray(message?.content)
          ? message.content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('')
          : typeof message?.content === 'string'
            ? message.content
            : '';
        const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
        if (message && (content || toolCalls.length > 0)) {
          return { content, tool_calls: toolCalls };
        }
        lastError = new Error('The AI service returned an empty answer.');
        retry = true;
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      lastError = err;
      retry = true;
    }
    if (!retry || attempt === attempts) throw lastError;
    await sleep(1200 * attempt);
  }
  throw lastError;
}

// Read the planner JSON. If it is not valid, use one generalist sub-agent.
function parsePlan(text, fallbackTask) {
  let raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) raw = raw.slice(start, end + 1);
  try {
    const data = JSON.parse(raw);
    const tasks = (Array.isArray(data.tasks) ? data.tasks : [])
      .filter(
        (t) =>
          t &&
          typeof t.role === 'string' &&
          typeof t.task === 'string' &&
          t.role.trim() &&
          t.task.trim()
      )
      .slice(0, MAX_SUB_AGENTS)
      .map((t) => ({ role: t.role.trim().slice(0, 80), task: t.task.trim().slice(0, 800) }));
    const plan = typeof data.plan === 'string' ? data.plan.trim().slice(0, 1000) : '';
    if (tasks.length > 0) return { plan, tasks };
  } catch {
    // Not JSON: fall through to one generalist sub-agent.
  }
  return { plan: '', tasks: [{ role: 'Generalist', task: fallbackTask }] };
}

function transcript(messages, limit = 10) {
  return messages
    .slice(-limit)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
    .join('\n\n');
}

async function runSwarm(messages, model = AI_MODEL) {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'user') {
    throw Object.assign(new Error('The last message must be from the user.'), { status: 400 });
  }
  const earlier = transcript(messages.slice(0, -1));
  const context = earlier ? `Earlier conversation:\n${earlier}\n\n` : '';

  // 1. Plan call.
  const planText = await callModel(
    [
      { role: 'system', content: PLAN_SYSTEM_PROMPT },
      { role: 'user', content: `${context}User's new message:\n${last.content}` },
    ],
    { model }
  );
  const { plan, tasks } = parsePlan(planText, last.content);
  console.log(`Swarm: plan + ${tasks.length} sub-agent(s): ${tasks.map((t) => t.role).join(', ')}`);

  // 2. One separate model call per sub-agent, in parallel.
  const results = await Promise.all(
    tasks.map(async (t) => {
      try {
        const output = await callModel(
          [
            {
              role: 'system',
              content: [
                `You are the "${t.role}" sub-agent in a swarm of AI agents.`,
                'Do only your assigned task. Be clear and short.',
                'The lead agent will join your result with the other sub-agents.',
              ].join('\n'),
            },
            {
              role: 'user',
              content: `${context}Plan from the lead agent:\n${plan || '(no plan text)'}\n\nUser's new message:\n${last.content}\n\nYour task:\n${t.task}\n\nDo your part now.`,
            },
          ],
          { model }
        );
        return { ...t, output };
      } catch (err) {
        const reason = err?.name === 'AbortError' ? 'timed out' : err?.message || 'failed';
        console.error(`Swarm: sub-agent "${t.role}" failed: ${reason}`);
        return { ...t, error: reason };
      }
    })
  );

  if (results.every((r) => r.error)) {
    throw new Error(
      'All sub-agents failed: ' + results.map((r) => `${r.role}: ${r.error}`).join('; ')
    );
  }

  // 3. Final answer call.
  const agentReport = results
    .map((r, i) => {
      if (r.error) return `--- Sub-agent ${i + 1}: ${r.role} ---\nFAILED: ${r.error}`;
      return `--- Sub-agent ${i + 1}: ${r.role} ---\nTask: ${r.task}\nResult:\n${r.output}`;
    })
    .join('\n\n');

  console.log(`Swarm: final answer call (${model})`);
  const reply = await callModel(
    [
      { role: 'system', content: FINAL_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `${context}Plan:\n${plan || '(no plan text)'}\n\nSub-agent results:\n${agentReport}\n\nUser's last message:\n${last.content}\n\nWrite the final answer to the user now.`,
      },
    ],
    { model }
  );

  return {
    reply,
    plan,
    model,
    agents: results.map((r) => ({ role: r.role, task: r.task, ok: !r.error, error: r.error })),
  };
}

// List files in the agent workspace (up to 3 levels deep).
function listWorkspaceFiles(dir = WORKSPACE_DIR, base = '', depth = 0, out = []) {
  if (depth > 3 || out.length >= 200) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push({ path: rel, dir: true });
      listWorkspaceFiles(full, rel, depth + 1, out);
    } else {
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch {
        size = 0;
      }
      out.push({ path: rel, dir: false, size });
    }
  }
  return out;
}

function resolveWorkspacePath(rel) {
  const full = path.resolve(WORKSPACE_DIR, String(rel || ''));
  if (full !== WORKSPACE_DIR && !full.startsWith(WORKSPACE_DIR + path.sep)) return '';
  return full;
}

// Manus agent task. The answer is a stream of JSON lines (events):
// status, plan, tool_start, tool_end, final, error.
async function handleAgent(req, res) {
  if (!AI_API_KEY && !AI_BASE_URL) {
    sendJson(res, 503, {
      error:
        'The server has no AI API key. Add GEMINI_API_KEY or ARENA_API_KEY to the .env file, then restart the server.',
    });
    return;
  }

  let parsed;
  try {
    const raw = await readBody(req);
    parsed = JSON.parse(raw);
  } catch {
    sendJson(res, 400, { error: 'The request body must be valid JSON.' });
    return;
  }

  const messages = cleanMessages(parsed?.messages);
  if (!messages) {
    sendJson(res, 400, { error: 'Send a "messages" list with user or assistant messages.' });
    return;
  }
  if (messages[messages.length - 1].role !== 'user') {
    sendJson(res, 400, { error: 'The last message must be from the user.' });
    return;
  }

  let model = AI_MODEL;
  if (parsed?.model !== undefined && parsed?.model !== null && parsed?.model !== '') {
    const wanted = typeof parsed.model === 'string' ? parsed.model.trim() : '';
    if (!wanted || !/^[A-Za-z0-9._:\/~-]{1,120}$/.test(wanted)) {
      sendJson(res, 400, { error: 'That model is not available.' });
      return;
    }
    if (AI_API_KEY) {
      const models = await listModels();
      if (!models.includes(wanted)) {
        sendJson(res, 400, { error: 'That model is not available.' });
        return;
      }
    }
    model = wanted;
  }

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  const send = (event) => {
    try {
      if (!res.writableEnded) res.write(JSON.stringify(event) + '\n');
    } catch {
      // The page closed the connection.
    }
  };

  try {
    console.log(`Manus: task start (${model})`);
    const result = await runManus({
      messages,
      model,
      workspace: WORKSPACE_DIR,
      chat: (msgs, opts = {}) => callModelRaw(msgs, { model, ...opts }),
      webRequest: providerRequest,
      onEvent: send,
      skills,
      mcp,
    });
    console.log(`Manus: done, ${result.steps.length} tool call(s)`);
    send({
      type: 'final',
      reply: result.reply,
      plan: result.plan,
      model,
      steps: result.steps,
    });
  } catch (err) {
    console.error('Manus task failed:', err?.message || err);
    let message = typeof err?.message === 'string' ? err.message : '';
    if (
      !AI_API_KEY &&
      /auth|cookie|credential|unauthorized|401|403/i.test(message)
    ) {
      message = `This model needs an API key. Add a key for ${AI_PROVIDER_NAME} in the Providers panel, then press "Save and use".`;
    }
    if (err?.name === 'AbortError') {
      send({ type: 'error', error: 'The AI service took too long to answer.' });
    } else if (
      message.startsWith('The AI service') ||
      message.startsWith('WARP proxy') ||
      message.startsWith('This model needs')
    ) {
      send({ type: 'error', error: message });
    } else if (err?.status === 400) {
      send({ type: 'error', error: message || 'Bad request.' });
    } else {
      send({ type: 'error', error: 'Cannot reach the AI service. Check the internet connection.' });
    }
  }
  res.end();
}

async function handleChat(req, res) {
  if (!AI_API_KEY && !AI_BASE_URL) {
    sendJson(res, 503, {
      error:
        'The server has no AI API key. Add GEMINI_API_KEY or ARENA_API_KEY to the .env file, then restart the server.',
    });
    return;
  }

  let parsed;
  try {
    const raw = await readBody(req);
    parsed = JSON.parse(raw);
  } catch {
    sendJson(res, 400, { error: 'The request body must be valid JSON.' });
    return;
  }

  const messages = cleanMessages(parsed?.messages);
  if (!messages) {
    sendJson(res, 400, { error: 'Send a "messages" list with user or assistant messages.' });
    return;
  }

  let model = AI_MODEL;
  if (parsed?.model !== undefined && parsed.model !== null && parsed.model !== '') {
    const wanted = typeof parsed.model === 'string' ? parsed.model.trim() : '';
    if (!wanted || !/^[A-Za-z0-9._:\/~-]{1,120}$/.test(wanted)) {
      sendJson(res, 400, { error: 'That model is not available.' });
      return;
    }
    if (AI_API_KEY) {
      const models = await listModels();
      if (!models.includes(wanted)) {
        sendJson(res, 400, { error: 'That model is not available.' });
        return;
      }
    }
    model = wanted;
  }

  try {
    const result = await runSwarm(messages, model);
    sendJson(res, 200, result);
  } catch (err) {
    if (err?.name === 'AbortError') {
      sendJson(res, 504, { error: 'The AI service took too long to answer.' });
      return;
    }
    if (err?.status === 400) {
      sendJson(res, 400, { error: err.message });
      return;
    }
    let message = typeof err?.message === 'string' ? err.message : '';
    // Make auth errors understandable when no key is set.
    if (
      !AI_API_KEY &&
      /auth|cookie|credential|unauthorized|401|403/i.test(message)
    ) {
      message = `This model needs an API key. Add a key for ${AI_PROVIDER_NAME} in the Providers panel, then press "Save and use".`;
    }
    if (
      message.startsWith('The AI service') ||
      message.startsWith('All sub-agents failed') ||
      message.startsWith('WARP proxy') ||
      message.startsWith('This model needs')
    ) {
      sendJson(res, 502, { error: message });
      return;
    }
    console.error('AI API request failed:', err);
    sendJson(res, 502, { error: 'Cannot reach the AI service. Check the internet connection.' });
  }
}

function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/api/info') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    sendJson(res, 200, {
      provider: AI_PROVIDER_NAME,
      model: AI_MODEL,
      ready: Boolean(AI_API_KEY),
      mode: 'swarm',
      maxSubAgents: MAX_SUB_AGENTS,
      warp: { enabled: warpEnabled, ip: warpIp, proxy: WARP_PROXY },
    });
    return;
  }

  if (pathname === '/api/warp') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    const status = await getWarpStatus();
    sendJson(res, 200, { ...status, enabled: warpEnabled, ip: warpIp, proxy: WARP_PROXY });
    return;
  }

  if (pathname === '/api/warp/install') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    try {
      const result = await installWarp();
      console.log('WARP install:', result.already ? 'already installed' : 'installed');
      sendJson(res, 200, { ok: true, ...result, available: Boolean(result.already || result.installed) });
    } catch (err) {
      console.error('WARP install failed:', err?.message || err);
      sendJson(res, 502, { error: err?.message || 'Could not install WARP.' });
    }
    return;
  }

  if (pathname === '/api/warp/connect') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    try {
      const result = await connectWarp();
      warpEnabled = true;
      warpIp = result.ip || '';
      console.log(`WARP proxy on. IP: ${warpIp || 'unknown'}`);
      sendJson(res, 200, { ok: true, enabled: true, ip: warpIp, proxy: WARP_PROXY });
    } catch (err) {
      warpEnabled = false;
      warpIp = '';
      console.error('WARP connect failed:', err?.message || err);
      sendJson(res, err?.status || 502, { error: err?.message || 'Could not connect WARP.' });
    }
    return;
  }

  if (pathname === '/api/warp/off') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    warpEnabled = false;
    warpIp = '';
    await disconnectWarp();
    console.log('WARP proxy off.');
    sendJson(res, 200, { ok: true, enabled: false });
    return;
  }

  if (pathname === '/api/i2p/status') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    try {
      const status = await getI2PStatus();
      sendJson(res, 200, { ok: true, ...status, module: 'i2p' });
    } catch (err) {
      sendJson(res, 502, { error: err?.message || 'Could not get i2p status.' });
    }
    return;
  }

  // ---------- Container sandbox endpoints ----------
  if (pathname === '/api/containers') {
    if (req.method === 'GET') {
      const runtime = await detectRuntime();
      const containers = runtime ? await listContainers({ runtime }) : [];
      sendJson(res, 200, {
        runtime,
        dockerAvailable: await isDockerAvailable(),
        udockerAvailable: await isUdockerAvailable(),
        variants: CONTAINER_VARIANTS,
        images: CONTAINER_IMAGES,
        containers,
      });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      sendJson(res, 405, { error: 'Use GET or POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const action = typeof parsed?.action === 'string' ? parsed.action : '';
    const runtime = (await detectRuntime()) || 'docker';
    try {
      if (action === 'pull') {
        const variant = typeof parsed?.variant === 'string' ? parsed.variant : '';
        const result = await pullImage(variant, runtime);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (action === 'create') {
        const variant = typeof parsed?.variant === 'string' ? parsed.variant : '';
        const name = typeof parsed?.name === 'string' ? parsed.name : '';
        const result = await createContainer(variant, { name, workspace: WORKSPACE_DIR, runtime });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (action === 'exec') {
        const id = typeof parsed?.id === 'string' ? parsed.id : '';
        const command = typeof parsed?.command === 'string' ? parsed.command : '';
        if (!id || !command) {
          sendJson(res, 400, { error: 'Send "id" and "command".' });
          return;
        }
        const result = await execInContainer(id, command, { runtime, timeoutMs: parsed?.timeoutMs || 60_000 });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (action === 'run') {
        // Run a command in a fresh sandbox and clean up.
        const variant = typeof parsed?.variant === 'string' ? parsed.variant : '';
        const command = typeof parsed?.command === 'string' ? parsed.command : '';
        if (!variant || !command) {
          sendJson(res, 400, { error: 'Send "variant" and "command".' });
          return;
        }
        const result = await runInSandbox(variant, command, { workspace: WORKSPACE_DIR, runtime, timeoutMs: parsed?.timeoutMs || 120_000 });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (action === 'stop') {
        const id = typeof parsed?.id === 'string' ? parsed.id : '';
        if (!id) {
          sendJson(res, 400, { error: 'Send "id".' });
          return;
        }
        const result = await stopContainer(id, { runtime });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (action === 'remove') {
        const id = typeof parsed?.id === 'string' ? parsed.id : '';
        if (!id) {
          sendJson(res, 400, { error: 'Send "id".' });
          return;
        }
        const result = await removeContainer(id, { runtime });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (action === 'ensure') {
        const variant = typeof parsed?.variant === 'string' ? parsed.variant : '';
        const result = await ensureImage(variant, { runtime });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      sendJson(res, 400, { error: `Unknown action: ${action}. Use: pull, create, exec, run, stop, remove, ensure.` });
    } catch (err) {
      console.error('Container error:', err?.message || err);
      sendJson(res, 502, { error: err?.message || 'Container operation failed.' });
    }
    return;
  }

  if (pathname === '/api/providers') {
    if (req.method === 'GET') {
      const store = loadProviderStore();
      sendJson(res, 200, {
        providers: store.providers.map(providerSummary),
        activeId: store.activeId,
        activeModel: store.activeModel,
        current: { provider: AI_PROVIDER_NAME, baseUrl: AI_BASE_URL, model: AI_MODEL },
        known: KNOWN_PROVIDERS.map((p) => ({ name: p.name, baseUrl: p.baseUrl })),
      });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      sendJson(res, 405, { error: 'Use GET or POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const baseUrl = normalizeProviderUrl(parsed?.baseUrl);
    if (!baseUrl) {
      sendJson(res, 400, { error: 'Send a valid provider link (http or https).' });
      return;
    }
    const apiKey = typeof parsed?.apiKey === 'string' ? parsed.apiKey.trim() : '';
    const name = typeof parsed?.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 60) : '';
    const model = typeof parsed?.model === 'string' ? parsed.model.trim() : '';
    const store = loadProviderStore();
    let provider = parsed?.id ? store.providers.find((p) => p.id === parsed.id) : null;
    if (!provider) provider = store.providers.find((p) => p.baseUrl === baseUrl) || null;
    if (provider) {
      provider.baseUrl = baseUrl;
      if (name) provider.name = name;
      if (apiKey) provider.apiKey = apiKey;
      if (model) provider.lastModel = model;
    } else {
      provider = {
        id: `p${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`,
        name: name || new URL(baseUrl).hostname,
        baseUrl,
        apiKey,
        lastModel: model,
      };
      store.providers.push(provider);
    }
    if (model) {
      store.activeId = provider.id;
      store.activeModel = model;
    }
    saveProviderStore(store);
    applyActiveProvider();
    console.log(`Provider saved: ${provider.name} (${provider.baseUrl})${model ? `, model ${model}` : ''}`);
    sendJson(res, 200, {
      ok: true,
      provider: providerSummary(provider),
      activeId: store.activeId,
      activeModel: store.activeModel,
      current: { provider: AI_PROVIDER_NAME, baseUrl: AI_BASE_URL, model: AI_MODEL },
    });
    return;
  }

  if (pathname === '/api/providers/detect') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const key = typeof parsed?.apiKey === 'string' ? parsed.apiKey.trim() : '';
    const manualUrl = normalizeProviderUrl(parsed?.baseUrl || '');
    if (manualUrl) {
      try {
        const models = await fetchModelsFor(manualUrl, key, 20_000);
        if (models.length === 0) throw new Error('the link returned no models');
        const verified = await verifyProviderKey(manualUrl, key, pickDetectModel(models));
        let host = manualUrl;
        try {
          host = new URL(manualUrl).hostname;
        } catch {
          // Keep the link.
        }
        sendJson(res, 200, {
          ok: true,
          matches: [{ name: host, baseUrl: manualUrl, models, verified, public: !verified }],
          verifiedCount: verified ? 1 : 0,
          warning: verified || !key ? '' : 'The link returned models, but the key was not confirmed (it may be a public model list).',
          error: '',
        });
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          matches: [],
          error: `Could not get models from ${manualUrl}: ${err?.message || err}. Check that the link ends with /v1 and the API key is right.`,
        });
      }
      return;
    }
    if (!key) {
      sendJson(res, 400, { error: 'Put the API key in the key box, or put the provider link ending with /v1 in the link box.' });
      return;
    }
    try {
      const matches = await detectProviderFor(key);
      if (matches.length === 0) {
        sendJson(res, 200, {
          ok: false,
          matches: [],
          error:
            'This API key was not recognized by any known provider. Add the provider link ending with /v1 in the link box (for example https://api.example.com/v1) and press Fetch models again.',
        });
        return;
      }
      const verifiedCount = matches.filter((m) => m.verified).length;
      sendJson(res, 200, {
        ok: true,
        matches,
        verifiedCount,
        warning:
          verifiedCount === 0
            ? 'No key was confirmed by a chat call, but some public model lists answered. You can still pick a model, or add the provider link ending with /v1.'
            : '',
        error: '',
      });
    } catch (err) {
      sendJson(res, 502, { error: err?.message || 'Could not check the providers.' });
    }
    return;
  }

  if (pathname === '/api/providers/public') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    let parsed = {};
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      parsed = {};
    }
    const q = String(parsed?.q || '').trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    try {
      // Hugging Face: search its public model catalog (sorted by downloads) and
      // keep only models that the Hugging Face router can serve.
      const hfPromise = (async () => {
        try {
          const searchUrl = `https://huggingface.co/api/models?filter=text-generation&sort=downloads&direction=-1&limit=80${q ? `&search=${encodeURIComponent(q)}` : ''}`;
          const [routerRes, catRes] = await Promise.all([
            providerRequest('https://router.huggingface.co/v1/models', { timeoutMs: 9_000 }),
            providerRequest(searchUrl, { timeoutMs: 9_000 }),
          ]);
          if (routerRes.status < 200 || routerRes.status >= 300) return null;
          let rj;
          try {
            rj = JSON.parse(routerRes.text);
          } catch {
            return null;
          }
          const rArr = Array.isArray(rj) ? rj : Array.isArray(rj?.data) ? rj.data : Array.isArray(rj?.models) ? rj.models : [];
          const routerIds = rArr.map((m) => (typeof m === 'string' ? m : m?.id || m?.name || '')).filter(Boolean);
          if (routerIds.length === 0) return null;
          const routerSet = new Set(routerIds.map((id) => id.toLowerCase()));
          const nameMatch = terms.length > 0 && terms.every((t) => 'hugging face huggingface'.includes(t));
          const ids = [];
          const callable = [];
          const push = (id, isCallable) => {
            if (!id || ids.includes(id)) return;
            ids.push(id);
            callable.push(Boolean(isCallable));
          };
          // Show Hugging Face catalog models even when they are not on the router,
          // so the user can discover public models (including ablated/free ones).
          if (catRes.status >= 200 && catRes.status < 300 && !nameMatch) {
            let cat = null;
            try {
              cat = JSON.parse(catRes.text);
            } catch {
              cat = null;
            }
            if (Array.isArray(cat)) {
              for (const item of cat) {
                const id = String(item?.id || '').trim();
                if (id) push(id, routerSet.has(id.toLowerCase()));
              }
            }
          }
          if (terms.length === 0 || nameMatch) {
            for (const id of routerIds) push(id, true);
          } else {
            for (const id of routerIds) if (terms.some((t) => id.toLowerCase().includes(t))) push(id, true);
          }
          if (ids.length === 0) return null;
          return { name: 'Hugging Face', baseUrl: 'https://router.huggingface.co/v1', keyless: false, catalog: true, totalModels: ids.length, models: ids.slice(0, 200), callable: callable.slice(0, 200) };
        } catch {
          return null;
        }
      })();
      const found = await Promise.all(
        KNOWN_PROVIDERS.filter((p) => p.name !== 'Hugging Face').map(async (p) => {
          try {
            const models = await fetchModelsFor(p.baseUrl, '', 9_000);
            if (models.length === 0) return null;
            return { name: p.name, baseUrl: p.baseUrl, keyless: Boolean(p.keyless), models };
          } catch {
            return null;
          }
        })
      );
      const isFree = (m) => /(^|[:\-/])free([:\-/]|$)/i.test(m);
      const groups = [];
      let total = 0;
      const list = found.filter(Boolean);
      const hfGroup = await hfPromise;
      if (hfGroup) list.push(hfGroup);
      for (const g of list) {
        let models = g.models;
        if (terms.length > 0 && !g.catalog) {
          const providerMatch = terms.every((t) => g.name.toLowerCase().includes(t) || g.baseUrl.toLowerCase().includes(t));
          if (!providerMatch) models = models.filter((m) => terms.some((t) => m.toLowerCase().includes(t)));
        }
        if (models.length === 0) continue;
        models = models.slice().sort((a, b) => (isFree(a) ? 0 : 1) - (isFree(b) ? 0 : 1) || a.localeCompare(b));
        total += models.length;
        groups.push({
          name: g.name,
          baseUrl: g.baseUrl,
          keyless: g.keyless,
          catalog: Boolean(g.catalog),
          totalModels: g.totalModels || g.models.length,
          models: models.slice(0, 200),
          callable: Array.isArray(g.callable) ? g.callable.slice(0, 200) : models.slice(0, 200).map(() => true),
        });
      }
      groups.sort((a, b) => b.totalModels - a.totalModels);
      sendJson(res, 200, { ok: true, q, groups, count: total });
    } catch (err) {
      console.error('Public model search failed:', err?.message || err);
      sendJson(res, 502, { error: err?.message || 'Could not search public models.' });
    }
    return;
  }

  if (pathname === '/api/providers/active') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const store = loadProviderStore();
    const id = typeof parsed?.id === 'string' ? parsed.id : '';
    const model = typeof parsed?.model === 'string' ? parsed.model.trim() : '';
    if (!id) {
      store.activeId = '';
      store.activeModel = '';
    } else {
      const provider = store.providers.find((p) => p.id === id);
      if (!provider) {
        sendJson(res, 404, { error: 'Provider not found.' });
        return;
      }
      store.activeId = id;
      store.activeModel = model || provider.lastModel || '';
      if (model) provider.lastModel = model;
      if (!store.activeModel) {
        sendJson(res, 400, { error: 'Pick a model for this provider first.' });
        return;
      }
    }
    saveProviderStore(store);
    applyActiveProvider();
    sendJson(res, 200, {
      ok: true,
      activeId: store.activeId,
      activeModel: store.activeModel,
      current: { provider: AI_PROVIDER_NAME, baseUrl: AI_BASE_URL, model: AI_MODEL },
    });
    return;
  }

  if (pathname === '/api/providers/remove') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const store = loadProviderStore();
    const id = typeof parsed?.id === 'string' ? parsed.id : '';
    const before = store.providers.length;
    store.providers = store.providers.filter((p) => p.id !== id);
    if (store.providers.length === before) {
      sendJson(res, 404, { error: 'Provider not found.' });
      return;
    }
    if (store.activeId === id) {
      store.activeId = '';
      store.activeModel = '';
    }
    saveProviderStore(store);
    applyActiveProvider();
    sendJson(res, 200, { ok: true, activeId: store.activeId, current: { provider: AI_PROVIDER_NAME, baseUrl: AI_BASE_URL, model: AI_MODEL } });
    return;
  }

  if (pathname === '/api/upload') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    const rawName = (url.searchParams.get('name') || 'file').replace(/\\/g, '/');
    const base = path.basename(rawName);
    const clean =
      base
        .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
        .replace(/^\.+/, '')
        .slice(0, 120) || 'file';
    const uploadsDir = path.join(WORKSPACE_DIR, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    const ext = path.extname(clean);
    const stem = clean.slice(0, clean.length - ext.length) || 'file';
    let finalName = clean;
    let counter = 1;
    while (fs.existsSync(path.join(uploadsDir, finalName)) && counter <= 9999) {
      finalName = `${stem}-${counter}${ext}`;
      counter += 1;
    }
    const dest = path.join(uploadsDir, finalName);
    try {
      const size = await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(dest);
        let bytes = 0;
        let failed = false;
        const fail = (err) => {
          if (failed) return;
          failed = true;
          out.destroy();
          fs.rm(dest, { force: true }, () => {});
          reject(err);
        };
        req.on('data', (chunk) => {
          bytes += chunk.length;
        });
        req.on('aborted', () => fail(new Error('Upload stopped.')));
        req.on('error', fail);
        out.on('error', fail);
        out.on('finish', () => {
          if (!failed) resolve(bytes);
        });
        req.pipe(out);
      });
      console.log(`Upload: ${finalName} (${size} bytes)`);
      sendJson(res, 200, { ok: true, file: { name: finalName, path: `uploads/${finalName}`, size } });
    } catch (err) {
      sendJson(res, 400, { error: err?.message || 'Could not save the upload.' });
    }
    return;
  }

  if (pathname === '/api/memory') {
    if (req.method === 'GET') {
      sendJson(res, 200, { notes: readNotes(MEMORY_FILE) });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      sendJson(res, 405, { error: 'Use GET or POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const text = typeof parsed?.text === 'string' ? parsed.text.trim().replace(/\s*\n\s*/g, ' ') : '';
    if (!text) {
      sendJson(res, 400, { error: 'Send a note in "text".' });
      return;
    }
    const notes = readNotes(MEMORY_FILE);
    if (notes.some((note) => note.toLowerCase() === text.toLowerCase())) {
      sendJson(res, 200, { ok: true, message: 'Already in memory.', notes });
      return;
    }
    const next = [...notes, text];
    writeNotes(MEMORY_FILE, next);
    sendJson(res, 200, { ok: true, message: 'Saved to memory.', notes: next });
    return;
  }

  if (pathname === '/api/memory/upload') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const name = typeof parsed?.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 80) : 'file';
    const content = typeof parsed?.content === 'string' ? parsed.content : '';
    if (!content.trim()) {
      sendJson(res, 400, { error: 'The file is empty.' });
      return;
    }
    try {
      const newNotes = textToNotes(content);
      if (newNotes.length === 0) {
        sendJson(res, 400, { error: 'No text was found in that file.' });
        return;
      }
      const result = addNotes(MEMORY_FILE, newNotes);
      console.log(`Memory: added ${result.added} note(s) from upload ${name}`);
      sendJson(res, 200, { ok: true, added: result.added, skipped: result.skipped, notes: result.notes });
    } catch (err) {
      sendJson(res, 400, { error: err?.message || 'Could not import that file.' });
    }
    return;
  }

  if (pathname === '/api/memory/find') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    const q = (url.searchParams.get('q') || '').trim();
    try {
      const results = await findMemoryFilesOnGithub(q, providerRequest);
      sendJson(res, 200, { query: q || 'claude memory', results });
    } catch (err) {
      console.error('Memory search failed:', err?.message || err);
      sendJson(res, 502, { error: err?.message || 'Could not search GitHub for memory files.' });
    }
    return;
  }

  if (pathname === '/api/memory/import') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const link = typeof parsed?.url === 'string' ? parsed.url.trim() : '';
    if (!link) {
      sendJson(res, 400, { error: 'Send a GitHub file link in "url".' });
      return;
    }
    try {
      const content = await fetchMemoryFileFromGithub(link, providerRequest);
      const newNotes = textToNotes(content);
      if (newNotes.length === 0) {
        sendJson(res, 400, { error: 'No text was found in that file.' });
        return;
      }
      const result = addNotes(MEMORY_FILE, newNotes);
      console.log(`Memory: added ${result.added} note(s) from GitHub ${link}`);
      sendJson(res, 200, { ok: true, added: result.added, skipped: result.skipped, notes: result.notes });
    } catch (err) {
      sendJson(res, 502, { error: err?.message || 'Could not import that file.' });
    }
    return;
  }

  if (pathname === '/api/memory/remove') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const text = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
    if (!text) {
      sendJson(res, 400, { error: 'Send the note text in "text".' });
      return;
    }
    const notes = readNotes(MEMORY_FILE);
    const keep = notes.filter((note) => note.toLowerCase() !== text.toLowerCase());
    if (keep.length !== notes.length) writeNotes(MEMORY_FILE, keep);
    sendJson(res, 200, { ok: true, removed: notes.length - keep.length, notes: keep });
    return;
  }

  if (pathname === '/api/mcp') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    sendJson(res, 200, { servers: mcp.status(), browser: browserInfo() });
    return;
  }

  if (pathname === '/api/skills') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    sendJson(res, 200, { skills: skills.list(), mcp: mcp.status() });
    return;
  }

  if (pathname === '/api/skills/install') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: 'The request body must be valid JSON.' });
      return;
    }
    const ref = typeof parsed?.ref === 'string' ? parsed.ref.trim() : '';
    const pickPath = typeof parsed?.path === 'string' ? parsed.path.trim() : '';
    if (!ref) {
      sendJson(res, 400, { error: 'Send a GitHub repo or link in "ref".' });
      return;
    }
    try {
      const result = await installSkillFromGithub(skills, ref, providerRequest, { path: pickPath });
      if (result.choices) {
        sendJson(res, 200, { ok: false, multiple: true, choices: result.choices });
        return;
      }
      const skill = result.skill;
      console.log(`Skill installed: ${skill.name} (from ${skill.source})`);
      sendJson(res, 200, { ok: true, skill });
    } catch (err) {
      console.error('Skill install failed:', err?.message || err);
      sendJson(res, 502, { error: err?.message || 'Could not install the skill.' });
    }
    return;
  }

  if (pathname === '/api/skills/find') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    const q = (url.searchParams.get('q') || '').trim();
    try {
      const results = await findSkillsOnGithub(q, providerRequest);
      sendJson(res, 200, { query: q || 'claude skills', results });
    } catch (err) {
      console.error('Skill search failed:', err?.message || err);
      sendJson(res, 502, { error: err?.message || 'Could not search GitHub for skills.' });
    }
    return;
  }

  if (pathname === '/api/skills/search') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) {
      sendJson(res, 400, { error: 'Add a search word with ?q=.' });
      return;
    }
    try {
      const results = await searchGithubRepos(q, providerRequest, 6);
      sendJson(res, 200, { results });
    } catch (err) {
      sendJson(res, 502, { error: err?.message || 'GitHub search failed.' });
    }
    return;
  }

  if (pathname === '/api/agent/files') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    sendJson(res, 200, { files: listWorkspaceFiles(), workspace: WORKSPACE_DIR });
    return;
  }

  if (pathname === '/api/agent/download') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    const full = resolveWorkspacePath(url.searchParams.get('path') || '');
    if (!full) {
      sendJson(res, 400, { error: 'Bad file path.' });
      return;
    }
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) throw new Error('not a file');
      const name = path.basename(full);
      const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${name.replace(/["\\\r\n]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(full).pipe(res);
    } catch {
      sendJson(res, 404, { error: 'File not found.' });
    }
    return;
  }

  if (pathname === '/api/agent/file') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    const full = resolveWorkspacePath(url.searchParams.get('path') || '');
    if (!full) {
      sendJson(res, 400, { error: 'Bad file path.' });
      return;
    }
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) throw new Error('not a file');
      if (stat.size > 200_000) {
        sendJson(res, 400, { error: 'The file is too large to show here.' });
        return;
      }
      sendJson(res, 200, { path: path.relative(WORKSPACE_DIR, full).replace(/\\/g, '/'), content: fs.readFileSync(full, 'utf8') });
    } catch {
      sendJson(res, 404, { error: 'File not found.' });
    }
    return;
  }

  if (pathname === '/api/models') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    const models = await listModels();
    sendJson(res, 200, { models, defaultModel: AI_MODEL });
    return;
  }

  if (pathname === '/api/agent') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    await handleAgent(req, res);
    return;
  }

  if (pathname === '/api/chat') {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Use POST for this path.' });
      return;
    }
    await handleChat(req, res);
    return;
  }

  // ---------- Terminal / sandbox API ----------
  if (pathname === '/api/terminal') {
    if (req.method === 'POST') {
      let parsed;
      try {
        parsed = JSON.parse(await readBody(req));
      } catch {
        sendJson(res, 400, { error: 'The request body must be valid JSON.' });
        return;
      }
      const command = typeof parsed?.command === 'string' ? parsed.command : '';
      if (!command.trim()) {
        sendJson(res, 400, { error: 'Send a "command" to run.' });
        return;
      }
      const timeoutMs = Number(parsed?.timeoutMs) || 60_000;
      const { spawn } = await import('node:child_process');
      const proc = spawn('sh', ['-c', command], {
        cwd: WORKSPACE_DIR,
        windowsHide: true,
        timeout: timeoutMs,
      });
      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', (d) => { stdout += d.toString(); });
      proc.stderr.on('data', (d) => { stderr += d.toString(); });
      proc.on('close', (code) => {
        sendJson(res, 200, {
          ok: code === 0,
          code: code ?? -1,
          stdout: stdout.slice(0, 50_000),
          stderr: stderr.slice(0, 50_000),
          cwd: WORKSPACE_DIR,
        });
      });
      proc.on('error', (err) => {
        sendJson(res, 502, { error: err?.message || 'Command failed to start.' });
      });
      return;
    }
    sendJson(res, 405, { error: 'Use POST for this path.' });
    return;
  }

  if (pathname === '/api/terminal/info') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Use GET for this path.' });
      return;
    }
    // Check available storage.
    let storage = { path: WORKSPACE_DIR, total: 0, used: 0, free: 0 };
    try {
      const { execFile } = await import('node:child_process');
      execFile('df', ['-B1', WORKSPACE_DIR], { timeout: 5000 }, (err, stdout) => {
        if (err) {
          sendJson(res, 200, { storage, node: process.version, platform: process.platform, arch: process.arch });
          return;
        }
        const lines = stdout.trim().split('\n');
        if (lines.length >= 2) {
          const parts = lines[1].split(/\s+/);
          storage = {
            path: WORKSPACE_DIR,
            total: Number(parts[1]) || 0,
            used: Number(parts[2]) || 0,
            free: Number(parts[3]) || 0,
          };
        }
        sendJson(res, 200, { storage, node: process.version, platform: process.platform, arch: process.arch });
      });
    } catch {
      sendJson(res, 200, { storage, node: process.version, platform: process.platform, arch: process.arch });
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  serveStatic(req, res, pathname);
});

applyActiveProvider();
server.listen(PORT, HOST, () => {
      console.log(`Chat site is running at http://${HOST}:${PORT}`);
  if (!AI_API_KEY) {
    console.log(
      'Warning: no AI API key found. Add GEMINI_API_KEY or ARENA_API_KEY to the .env file.'
    );
  } else {
    console.log(`AI provider: ${AI_PROVIDER_NAME}, model: ${AI_MODEL}`);
  }
  mcp.init().catch((err) => console.error('MCP start failed:', err?.message || err));

// Start i2pd daemon for i2p status feature
// i2pd will run in background; status checked via /api/i2p/status
console.log('Starting i2pd daemon...');
exec('i2pd --datadir /var/lib/i2pd --config /etc/i2pd/i2pd.cfg > /var/log/i2pd.log 2>&1 &', (err) => {
  if (err) console.error('i2pd start error:', err?.message || err);
  else console.log('i2pd daemon started, checking status in 3 seconds...');
  setTimeout(() => {
    fetch('http://127.0.0.1:7657/getnetstatus?filter=clients', { timeoutMs: 3000 })
      .then(r => r.json().then(d => console.log('i2p initial status:', d.clients || 0, d.error || '')))
      .catch(e => console.log('i2p not ready yet, will be checked on first request'));
  }, 3000);
});
});
