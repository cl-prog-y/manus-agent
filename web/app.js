const messagesEl = document.getElementById('messages');
const form = document.getElementById('chat-form');
const input = document.getElementById('input');
const sendBtn = document.getElementById('send');
const welcome = document.getElementById('welcome');
const statusEl = document.getElementById('status');
const newChatBtn = document.getElementById('new-chat');
const modelSelect = document.getElementById('model');
const modeSelect = document.getElementById('mode');
const warpBar = document.getElementById('warp-bar');
const warpText = document.getElementById('warp-text');
const warpBtn = document.getElementById('warp-btn');
const warpOffBtn = document.getElementById('warp-off');
const warpHeaderStatus = document.getElementById('warp-header-status');
const i2pHeaderStatus = document.getElementById('i2p-header-status');
const computer = document.getElementById('computer');
const computerStatus = document.getElementById('computer-status');
const planEl = document.getElementById('plan');
const stepsEl = document.getElementById('steps');
const filesEl = document.getElementById('files');
const fileBar = document.getElementById('file-bar');
const fileName = document.getElementById('file-name');
const fileView = document.getElementById('file-view');
const fileClose = document.getElementById('file-close');
const fileDownload = document.getElementById('file-download');
const skillsEl = document.getElementById('skills');
const skillForm = document.getElementById('skill-form');
const skillRef = document.getElementById('skill-ref');
const skillMsg = document.getElementById('skill-msg');
const skillChoices = document.getElementById('skill-choices');
const skillSearchForm = document.getElementById('skill-search-form');
const skillSearch = document.getElementById('skill-search');
const skillResults = document.getElementById('skill-results');
const appEl = document.getElementById('app');
const sidebarClose = document.getElementById('sidebar-close');
const sidebarOpen = document.getElementById('sidebar-open');
const sideTabs = [...document.querySelectorAll('.side-tab')];
const panes = [...document.querySelectorAll('.panel-section[data-pane]')];
const memoryList = document.getElementById('memory-list');
const memoryForm = document.getElementById('memory-form');
const memoryInput = document.getElementById('memory-input');
const memoryMsg = document.getElementById('memory-msg');
const mcpList = document.getElementById('mcp-list');
const mcpRefresh = document.getElementById('mcp-refresh');
const memoryUploadForm = document.getElementById('memory-upload-form');
const memoryFile = document.getElementById('memory-file');
const mcpSkillForm = document.getElementById('mcp-skill-form');
const mcpSkillRef = document.getElementById('mcp-skill-ref');
const mcpSkillMsg = document.getElementById('mcp-skill-msg');
const memorySearchForm = document.getElementById('memory-search-form');
const memorySearch = document.getElementById('memory-search');
const memoryResults = document.getElementById('memory-results');
const providerList = document.getElementById('provider-list');
const providerForm = document.getElementById('provider-form');
const providerKey = document.getElementById('provider-key');
const providerUrl = document.getElementById('provider-url');
const providerName = document.getElementById('provider-name');
const providerFetch = document.getElementById('provider-fetch');
const providerModels = document.getElementById('provider-models');
const providerMsg = document.getElementById('provider-msg');
const publicSearchForm = document.getElementById('public-search-form');
const publicSearch = document.getElementById('public-search');
const publicResults = document.getElementById('public-results');
const attachBtn = document.getElementById('attach-btn');
const fileInput = document.getElementById('file-input');
const attachmentsEl = document.getElementById('attachments');
const browserMinimize = document.getElementById('browser-min');
const browserGo = document.getElementById('browser-go');
let attachments = [];
let uploading = [];
let activeTab = 'plan';

const history = [];
let busy = false;
const stepEls = new Map();

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function removeWelcome() {
  if (welcome && welcome.parentNode) welcome.remove();
}

function addBubble(role, text) {
  removeWelcome();
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.textContent = text;
  messagesEl.appendChild(el);
  scrollToBottom();
  return el;
}

function addTyping() {
  removeWelcome();
  const el = document.createElement('div');
  el.className = 'msg assistant typing';
  el.setAttribute('aria-label', 'The AI is thinking');
  const wrap = document.createElement('div');
  wrap.className = 'thinking-wrap';
  const canvas = document.createElement('canvas');
  canvas.className = 'thinking-orb';
  canvas.width = 192;
  canvas.height = 192;
  const label = document.createElement('span');
  label.className = 'thinking-label';
  label.hidden = true;
  wrap.append(canvas, label);
  el.appendChild(wrap);
  messagesEl.appendChild(el);
  scrollToBottom();
  return el;
}

// Swap the sphere in the typing bubble: multicolor mesh while thinking (model
// call), smaller mercury 5-node nerve sphere while building (running a tool).
function setBuildState(toolName) {
  const bubble = messagesEl.querySelector('.msg.typing');
  if (!bubble) return;
  const canvas = bubble.querySelector('canvas');
  const label = bubble.querySelector('.thinking-label');
  if (!canvas) return;
  if (toolName) {
    canvas.className = 'build-orb';
    bubble.dataset.state = 'building';
    bubble.setAttribute('aria-label', `Building with ${toolName}`);
    if (label) {
      label.textContent = `Building · ${toolName}`;
      label.hidden = false;
    }
  } else {
    canvas.className = 'thinking-orb';
    bubble.dataset.state = 'thinking';
    bubble.setAttribute('aria-label', 'The AI is thinking');
    if (label) {
      label.textContent = '';
      label.hidden = true;
    }
  }
}

function autoGrow() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
}

// ---------- animated colour orb (Manus-like sphere) ----------

function drawOrb(canvas, t) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.min(w, h) * 0.33;
  const hue = (t * 42) % 360;
  ctx.clearRect(0, 0, w, h);

  // Soft outer glow.
  const glow = ctx.createRadialGradient(cx, cy, R * 0.3, cx, cy, R * 1.75);
  glow.addColorStop(0, `hsla(${(hue + 200) % 360}, 95%, 65%, 0.5)`);
  glow.addColorStop(0.45, `hsla(${(hue + 285) % 360}, 95%, 60%, 0.2)`);
  glow.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Sphere body with moving colour blobs.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();
  const base = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
  base.addColorStop(0, `hsl(${hue}, 95%, 62%)`);
  base.addColorStop(0.5, `hsl(${(hue + 75) % 360}, 95%, 55%)`);
  base.addColorStop(1, `hsl(${(hue + 160) % 360}, 95%, 50%)`);
  ctx.fillStyle = base;
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  for (let i = 0; i < 3; i += 1) {
    const a = t * 1.25 + i * 2.094;
    const bx = cx + Math.cos(a) * R * 0.55;
    const by = cy + Math.sin(a * 1.2) * R * 0.5;
    const blob = ctx.createRadialGradient(bx, by, 0, bx, by, R * 0.9);
    blob.addColorStop(0, `hsla(${(hue + i * 115 + 30) % 360}, 100%, 70%, 0.9)`);
    blob.addColorStop(1, 'hsla(0, 0%, 100%, 0)');
    ctx.fillStyle = blob;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  }
  // Top-left shine.
  const shine = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, 0, cx - R * 0.35, cy - R * 0.4, R * 0.72);
  shine.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
  shine.addColorStop(0.4, 'rgba(255, 255, 255, 0.14)');
  shine.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = shine;
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  ctx.restore();

  // Orbiting particles around the sphere.
  for (let i = 0; i < 3; i += 1) {
    const a = t * (0.9 + i * 0.25) + i * 2.1;
    const x = cx + Math.cos(a) * R * 1.28;
    const y = cy + Math.sin(a) * R * 0.46;
    const front = Math.sin(a) > 0;
    ctx.beginPath();
    ctx.arc(x, y, R * (front ? 0.085 : 0.055), 0, Math.PI * 2);
    ctx.fillStyle = `hsla(${(hue + i * 120) % 360}, 100%, 72%, ${front ? 0.95 : 0.5})`;
    ctx.fill();
  }
}

// Medium mercury sphere for thinking mode: chrome ball with 5 glowing nerve
// nodes, links between them, and signal dots that run along the nerves.
function drawNeuralOrb(canvas, t) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.min(w, h) * 0.36;
  ctx.clearRect(0, 0, w, h);

  // Outer red sci-fi glow.
  const glow = ctx.createRadialGradient(cx, cy, R * 0.7, cx, cy, R * 1.9);
  glow.addColorStop(0, 'rgba(239, 68, 68, 0.42)');
  glow.addColorStop(0.5, 'rgba(220, 38, 38, 0.14)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();

  // Liquid mercury body.
  const body = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.05, cx, cy, R * 1.15);
  body.addColorStop(0, '#ffffff');
  body.addColorStop(0.18, '#d4d4de');
  body.addColorStop(0.45, '#7c7c8c');
  body.addColorStop(0.72, '#2a2a36');
  body.addColorStop(0.92, '#6b1020');
  body.addColorStop(1, '#ef4444');
  ctx.fillStyle = body;
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

  // Slow liquid-metal swirls.
  for (let i = 0; i < 2; i += 1) {
    const a = t * (0.35 + i * 0.2) + i * 2.4;
    const bx = cx + Math.cos(a) * R * 0.45;
    const by = cy + Math.sin(a * 1.3) * R * 0.4;
    const swirl = ctx.createRadialGradient(bx, by, 0, bx, by, R * 0.85);
    swirl.addColorStop(0, i === 0 ? 'rgba(255, 255, 255, 0.5)' : 'rgba(239, 68, 68, 0.35)');
    swirl.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = swirl;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  }

  // Five nerve nodes inside the sphere (moving slowly, like a brain net).
  const nodes = [];
  for (let i = 0; i < 5; i += 1) {
    const ang = t * 0.55 + (i * Math.PI * 2) / 5;
    const spread = R * (0.42 + 0.14 * Math.sin(t * 0.8 + i * 1.7));
    nodes.push({
      x: cx + Math.cos(ang) * spread * 1.15,
      y: cy + Math.sin(ang * 1.15 + i * 1.1) * spread * 0.85,
    });
  }
  const hub = { x: cx + Math.cos(t * 0.4) * R * 0.08, y: cy + Math.sin(t * 0.5) * R * 0.08 };

  // Nerves: hub to each node, plus a ring and short cross links.
  const edges = [];
  for (let i = 0; i < 5; i += 1) {
    edges.push([hub, nodes[i]], [nodes[i], nodes[(i + 1) % 5]], [nodes[i], nodes[(i + 2) % 5]]);
  }
  ctx.lineWidth = Math.max(1, R * 0.022);
  for (const [a, b] of edges) {
    const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    grad.addColorStop(0, 'rgba(255, 120, 120, 0.75)');
    grad.addColorStop(0.5, 'rgba(255, 230, 230, 0.38)');
    grad.addColorStop(1, 'rgba(255, 90, 90, 0.7)');
    ctx.strokeStyle = grad;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // Signals running along the nerves.
  for (let e = 0; e < edges.length; e += 1) {
    const [a, b] = edges[e];
    const phase = (t * 0.9 + e * 0.37) % 1;
    const px = a.x + (b.x - a.x) * phase;
    const py = a.y + (b.y - a.y) * phase;
    const pulse = ctx.createRadialGradient(px, py, 0, px, py, R * 0.11);
    pulse.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    pulse.addColorStop(0.4, 'rgba(255, 90, 90, 0.85)');
    pulse.addColorStop(1, 'rgba(255, 60, 60, 0)');
    ctx.fillStyle = pulse;
    ctx.beginPath();
    ctx.arc(px, py, R * 0.11, 0, Math.PI * 2);
    ctx.fill();
  }

  // Glowing nodes.
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    const pulseR = R * (0.085 + 0.02 * Math.sin(t * 3 + i));
    const ng = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, pulseR * 2.4);
    ng.addColorStop(0, '#ffffff');
    ng.addColorStop(0.35, '#ff6b6b');
    ng.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = ng;
    ctx.beginPath();
    ctx.arc(n.x, n.y, pulseR * 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(n.x, n.y, pulseR, 0, Math.PI * 2);
    ctx.fillStyle = '#fff5f5';
    ctx.fill();
  }

  // Glass shine on the top-left of the ball.
  const shine = ctx.createRadialGradient(cx - R * 0.4, cy - R * 0.45, 0, cx - R * 0.4, cy - R * 0.45, R * 0.6);
  shine.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
  shine.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = shine;
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  ctx.restore();

  // Thin rim light.
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1.2, R * 0.035);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.stroke();
}

function startOrbs() {
  const orbCanvas = document.getElementById('orb');
  let last = performance.now();
  let t = 0;
  let tt = 0;
  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    t += dt * (busy ? 1.7 : 0.55);
    tt += dt * 1.9;
    if (orbCanvas && orbCanvas.isConnected) drawOrb(orbCanvas, t);
    for (const c of document.querySelectorAll('canvas.thinking-orb')) {
      if (!c.isConnected) continue;
      if (typeof drawMeshOrb === 'function') drawMeshOrb(c, tt);
      else drawNeuralOrb(c, tt);
    }
    for (const c of document.querySelectorAll('canvas.build-orb')) {
      if (c.isConnected) drawNeuralOrb(c, tt * 0.85);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// ---------- Manus computer panel ----------

function setEmpty(el, text) {
  el.replaceChildren();
  const p = document.createElement('p');
  p.className = 'empty';
  p.textContent = text;
  el.appendChild(p);
}

function renderPlan(plan) {
  if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) {
    setEmpty(planEl, 'No plan yet.');
    return;
  }
  planEl.replaceChildren();
  const title = document.createElement('p');
  title.className = 'plan-title';
  title.textContent = plan.title || 'Plan';
  planEl.appendChild(title);
  const list = document.createElement('ol');
  list.className = 'plan-list';
  const marks = { not_started: '○', in_progress: '◐', completed: '✓', blocked: '✕' };
  plan.steps.forEach((step, i) => {
    const status = (plan.statuses && plan.statuses[i]) || 'not_started';
    const li = document.createElement('li');
    li.className = `plan-step ${status}`;
    const mark = document.createElement('span');
    mark.className = 'plan-mark';
    mark.textContent = marks[status] || '○';
    const text = document.createElement('span');
    text.className = 'plan-text';
    text.textContent = step;
    li.appendChild(mark);
    li.appendChild(text);
    const note = plan.notes && plan.notes[i];
    if (note) {
      const noteEl = document.createElement('span');
      noteEl.className = 'plan-note';
      noteEl.textContent = note;
      li.appendChild(noteEl);
    }
    list.appendChild(li);
  });
  planEl.appendChild(list);
}

// Pipeline shown in the chat: plan + tool steps, same neon sweep colours as the
// "Manus Agent" title.
let chatPipelineEl = null;
let chatPipelinePlanEl = null;
let chatToolsListEl = null;
let chatStepEls = new Map();

function ensureChatPipeline() {
  if (chatPipelineEl && chatPipelineEl.isConnected) return;
  chatPipelineEl = document.createElement('div');
  chatPipelineEl.className = 'chat-pipeline';
  chatPipelinePlanEl = document.createElement('div');
  chatPipelinePlanEl.className = 'chat-pipeline-plan';
  chatToolsListEl = document.createElement('ol');
  chatToolsListEl.className = 'chat-pipeline-steps chat-pipeline-tools';
  chatToolsListEl.hidden = true;
  chatPipelineEl.append(chatPipelinePlanEl, chatToolsListEl);
  messagesEl.appendChild(chatPipelineEl);
  chatStepEls = new Map();
}

function renderChatPipeline(plan) {
  if (!plan || !Array.isArray(plan.steps) || plan.steps.length === 0) return;
  ensureChatPipeline();
  chatPipelinePlanEl.replaceChildren();
  const title = document.createElement('div');
  title.className = 'chat-pipeline-title';
  title.textContent = plan.title || 'Plan';
  chatPipelinePlanEl.appendChild(title);
  const list = document.createElement('ol');
  list.className = 'chat-pipeline-steps';
  plan.steps.forEach((step, i) => {
    const status = (plan.statuses && plan.statuses[i]) || 'not_started';
    const li = document.createElement('li');
    li.className = `cp-step ${status}`;
    const dot = document.createElement('span');
    dot.className = 'cp-dot';
    const body = document.createElement('span');
    body.className = 'cp-body';
    const text = document.createElement('span');
    text.className = 'cp-text';
    text.textContent = step;
    body.appendChild(text);
    const note = plan.notes && plan.notes[i];
    if (note) {
      const noteEl = document.createElement('span');
      noteEl.className = 'cp-note';
      noteEl.textContent = note;
      body.appendChild(noteEl);
    }
    li.append(dot, body);
    list.appendChild(li);
  });
  chatPipelinePlanEl.appendChild(list);
  scrollToBottom();
}

// One row per tool call (task step) inside the chat pipeline card.
function addChatStep(ev) {
  ensureChatPipeline();
  if (chatToolsListEl.hidden) {
    chatToolsListEl.hidden = false;
    const head = document.createElement('li');
    head.className = 'chat-tools-head';
    head.textContent = 'Steps';
    chatToolsListEl.appendChild(head);
  }
  const li = document.createElement('li');
  li.className = 'cp-step tool in_progress';
  const dot = document.createElement('span');
  dot.className = 'cp-dot';
  const body = document.createElement('span');
  body.className = 'cp-body';
  const text = document.createElement('span');
  text.className = 'cp-text cp-tool-name';
  text.textContent = ev.name || 'tool';
  const argsEl = document.createElement('span');
  argsEl.className = 'cp-args';
  argsEl.textContent = summarizeArgs(ev.args);
  body.append(text, argsEl);
  li.append(dot, body);
  chatToolsListEl.appendChild(li);
  chatStepEls.set(ev.id || '', li);
  scrollToBottom();
}

function finishChatStep(ev) {
  const li = chatStepEls.get(ev.id || '');
  if (!li) return;
  li.classList.remove('in_progress');
  li.classList.add(ev.ok ? 'completed' : 'blocked');
}

function summarizeArgs(args) {
  if (!args || typeof args !== 'object') return '';
  let text;
  if (typeof args.command === 'string') text = args.command;
  else if (typeof args.code === 'string') text = args.code;
  else if (typeof args.query === 'string') text = args.query;
  else if (typeof args.url === 'string') text = args.url;
  else if (typeof args.path === 'string') text = `${args.command || ''} ${args.path}`.trim();
  else text = JSON.stringify(args);
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}

function clearSteps() {
  stepEls.clear();
  setEmpty(stepsEl, 'No steps yet.');
}

function addStep(ev) {
  if (stepEls.size === 0) stepsEl.replaceChildren();
  const details = document.createElement('details');
  details.className = 'step running';
  details.dataset.id = ev.id || '';
  const summary = document.createElement('summary');
  const state = document.createElement('span');
  state.className = 'step-state';
  state.textContent = '…';
  const name = document.createElement('span');
  name.className = 'step-name';
  name.textContent = ev.name || 'tool';
  const argsEl = document.createElement('span');
  argsEl.className = 'step-args';
  argsEl.textContent = summarizeArgs(ev.args);
  summary.appendChild(state);
  summary.appendChild(name);
  summary.appendChild(argsEl);
  const out = document.createElement('pre');
  out.className = 'step-out';
  out.textContent = 'Running...';
  details.appendChild(summary);
  details.appendChild(out);
  stepsEl.appendChild(details);
  stepEls.set(ev.id || '', details);
  stepsEl.scrollTop = stepsEl.scrollHeight;
}

function finishStep(ev) {
  const details = stepEls.get(ev.id || '');
  if (!details) return;
  details.classList.remove('running');
  details.classList.add(ev.ok ? 'ok' : 'failed');
  const state = details.querySelector('.step-state');
  if (state) state.textContent = ev.ok ? '✓' : '✕';
  const out = details.querySelector('.step-out');
  if (out) out.textContent = ev.output || '(no output)';
  if (ev.ok) details.open = false;
}

function handleAgentEvent(ev) {
  if (ev.type === 'status') {
    computerStatus.textContent = ev.text || '';
    setBuildState('');
  } else if (ev.type === 'plan') {
    renderPlan(ev.plan);
    renderChatPipeline(ev.plan);
  } else if (ev.type === 'tool_start') {
    addStep(ev);
    addChatStep(ev);
    setBuildState(ev.name || 'tool');
    if (activeTab === 'plan' || activeTab === 'steps') showTab('steps');
  } else if (ev.type === 'tool_end') {
    finishStep(ev);
    finishChatStep(ev);
    setBuildState('');
    refreshFiles();
  } else if (ev.type === 'skills') {
    refreshSkills();
  }
}

function resetPanel() {
  computerStatus.textContent = 'Ready.';
  setEmpty(planEl, 'No plan yet.');
  clearSteps();
  setEmpty(filesEl, 'No files yet.');
  hideFile();
}

function hideFile() {
  fileBar.hidden = true;
  fileView.hidden = true;
}

async function openFile(relPath) {
  if (fileDownload) fileDownload.href = `/api/agent/download?path=${encodeURIComponent(relPath)}`;
  try {
    const response = await fetch(`/api/agent/file?path=${encodeURIComponent(relPath)}`);
    const data = await response.json();
    if (!response.ok) {
      fileName.textContent = relPath;
      fileBar.hidden = false;
      fileView.hidden = false;
      fileView.textContent = data?.error || 'Could not open the file.';
      return;
    }
    fileName.textContent = data.path;
    fileBar.hidden = false;
    fileView.hidden = false;
    fileView.textContent = data.content || '(empty file)';
    fileView.scrollTop = 0;
  } catch {
    // Ignore open errors.
  }
}

async function refreshFiles() {
  try {
    const response = await fetch('/api/agent/files');
    if (!response.ok) return;
    const data = await response.json();
    const files = Array.isArray(data.files) ? data.files : [];
    if (files.length === 0) {
      setEmpty(filesEl, 'No files yet.');
      return;
    }
    filesEl.replaceChildren();
    for (const f of files) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = f.dir ? 'file-item dir' : 'file-item';
      btn.textContent = f.dir ? `${f.path}/` : `${f.path}${f.size ? ` (${f.size} B)` : ''}`;
      if (!f.dir) btn.addEventListener('click', () => openFile(f.path));
      filesEl.appendChild(btn);
    }
  } catch {
    // Keep the old list.
  }
}

async function refreshSkills() {
  try {
    const response = await fetch('/api/skills');
    if (!response.ok) return;
    const data = await response.json();
    const list = Array.isArray(data.skills) ? data.skills : [];
    if (list.length === 0) {
      setEmpty(skillsEl, 'No skills yet. Add one from GitHub below.');
      return;
    }
    skillsEl.replaceChildren();
    for (const s of list) {
      const item = document.createElement('div');
      item.className = 'skill-item';
      item.title = s.source ? `From ${s.source}` : s.description || '';
      const name = document.createElement('span');
      name.className = 'skill-name';
      name.textContent = s.name;
      const desc = document.createElement('span');
      desc.className = 'skill-desc';
      desc.textContent = s.description || '';
      item.appendChild(name);
      item.appendChild(desc);
      skillsEl.appendChild(item);
    }
  } catch {
    // Keep the old list.
  }
}

function hideSkillChoices() {
  skillChoices.hidden = true;
  skillChoices.replaceChildren();
}

function hideMcpSkillChoices() {
  // No separate choice container for MCP pane; clear message.
}

function renderMcpSkillChoices(choices) {
  mcpSkillMsg.hidden = false;
  mcpSkillMsg.textContent = `This repo has ${choices.length} SKILL.md files. Pick one to install:`;
}

function renderSkillChoices(ref, choices) {
  skillChoices.replaceChildren();
  skillChoices.hidden = false;
  const hint = document.createElement('p');
  hint.className = 'skill-choices-hint';
  hint.textContent = `This repo has ${choices.length} SKILL.md files. Pick one to install:`;
  skillChoices.appendChild(hint);
  const list = document.createElement('div');
  list.className = 'skill-choice-list';
  for (const c of choices) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'skill-choice';
    btn.textContent = c.path;
    btn.title = c.path;
    btn.addEventListener('click', () => installSkill(ref, c.path));
    list.appendChild(btn);
  }
  skillChoices.appendChild(list);
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'skill-cancel';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => {
    hideSkillChoices();
    skillMsg.hidden = true;
  });
  skillChoices.appendChild(cancel);
}

// Install one skill. Returns { skill } on success, { error } on failure, { choices } when the user must pick.
async function installSkill(ref, path = '', quiet = false) {
  const r = String(ref || '').trim();
  if (!r) return { error: 'Empty link.' };
  if (!quiet) {
    skillMsg.hidden = false;
    skillMsg.textContent = path ? `Installing ${path}...` : 'Looking for the skill...';
  }
  try {
    const response = await fetch('/api/skills/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: r, ...(path ? { path } : {}) }),
    });
    const data = await response.json();
    if (!response.ok) {
      const error = data?.error || 'Could not add the skill.';
      if (!quiet) {
        hideSkillChoices();
        skillMsg.hidden = false;
        skillMsg.textContent = error;
      }
      return { error };
    }
    if (Array.isArray(data.choices) && data.choices.length > 0) {
      skillMsg.hidden = false;
      skillMsg.textContent = 'Nothing installed yet. Pick a skill below.';
      renderSkillChoices(r, data.choices);
      return { choices: data.choices };
    }
    hideSkillChoices();
    if (!quiet) {
      skillMsg.hidden = false;
      skillMsg.textContent = `Added skill: ${data.skill.name}`;
      skillRef.value = '';
    }
    refreshSkills();
    return { skill: data.skill };
  } catch {
    if (!quiet) {
      skillMsg.hidden = false;
      skillMsg.textContent = 'Cannot reach the server.';
    }
    return { error: 'Cannot reach the server.' };
  }
}

skillForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const ref = skillRef.value.trim();
  if (!ref) return;
  hideSkillChoices();
  installSkill(ref);
});

mcpSkillForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const ref = mcpSkillRef.value.trim();
  if (!ref) return;
  hideMcpSkillChoices();
  mcpSkillMsg.hidden = false;
  mcpSkillMsg.textContent = 'Looking for the skill...';
  try {
    const response = await fetch('/api/skills/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref }),
    });
    const data = await response.json();
    if (!response.ok) {
      mcpSkillMsg.hidden = false;
      mcpSkillMsg.textContent = data?.error || 'Could not add the skill.';
      return;
    }
    if (Array.isArray(data.choices) && data.choices.length > 0) {
      mcpSkillMsg.hidden = false;
      mcpSkillMsg.textContent = 'Pick a skill to install below.';
      renderMcpSkillChoices(data.choices);
      return;
    }
    hideMcpSkillChoices();
    mcpSkillMsg.hidden = false;
    mcpSkillMsg.textContent = `Added skill: ${data.skill.name}`;
    mcpSkillRef.value = '';
    refreshSkills();
    refreshMcp();
  } catch {
    mcpSkillMsg.hidden = false;
    mcpSkillMsg.textContent = 'Cannot reach the server.';
  }
});

function installedSkillNames() {
  return new Set([...skillsEl.querySelectorAll('.skill-name')].map((e) => e.textContent));
}

function renderSkillResults(results) {
  skillResults.replaceChildren();
  skillResults.hidden = false;
  if (results.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No skills found on GitHub for that search.';
    skillResults.appendChild(p);
    return;
  }
  const installed = installedSkillNames();
  const bar = document.createElement('div');
  bar.className = 'skill-results-bar';
  const count = document.createElement('span');
  count.textContent = `${results.length} skills found`;
  const selAll = document.createElement('button');
  selAll.type = 'button';
  selAll.textContent = 'Select all';
  const selNone = document.createElement('button');
  selNone.type = 'button';
  selNone.textContent = 'None';
  const installSel = document.createElement('button');
  installSel.type = 'button';
  installSel.className = 'skill-install-selected';
  installSel.textContent = 'Install selected';
  installSel.disabled = true;
  bar.appendChild(count);
  bar.appendChild(selAll);
  bar.appendChild(selNone);
  bar.appendChild(installSel);
  skillResults.appendChild(bar);

  const list = document.createElement('div');
  list.className = 'skill-result-list';
  const rows = [];
  const updateBar = () => {
    installSel.disabled = !rows.some((r) => r.box.checked && !r.box.disabled);
  };
  selAll.addEventListener('click', () => {
    rows.forEach((r) => {
      if (!r.box.disabled) r.box.checked = true;
    });
    updateBar();
  });
  selNone.addEventListener('click', () => {
    rows.forEach((r) => {
      r.box.checked = false;
    });
    updateBar();
  });

  for (const s of results) {
    const row = document.createElement('div');
    row.className = 'skill-result';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.disabled = installed.has(s.name);
    box.addEventListener('change', updateBar);
    const info = document.createElement('span');
    info.className = 'skill-result-info';
    const nameEl = document.createElement('span');
    nameEl.className = 'skill-result-name';
    nameEl.textContent = s.name;
    const descEl = document.createElement('span');
    descEl.className = 'skill-result-desc';
    descEl.textContent = `${s.skillDescription || s.path} — ${s.repo}`;
    descEl.title = `${s.path} (${s.repo}, branch ${s.branch})`;
    info.appendChild(nameEl);
    info.appendChild(descEl);
    const one = document.createElement('button');
    one.type = 'button';
    one.className = 'skill-result-one';
    const markInstalled = () => {
      row.classList.add('installed');
      box.disabled = true;
      box.checked = false;
      one.disabled = true;
      one.textContent = 'Installed';
      nameEl.textContent = `${s.name} (installed)`;
      updateBar();
    };
    if (installed.has(s.name)) {
      markInstalled();
    } else {
      one.textContent = 'Install';
      one.addEventListener('click', async () => {
        one.disabled = true;
        const res = await installSkill(s.url, '', false);
        if (res.skill) markInstalled();
        else one.disabled = false;
      });
    }
    row.appendChild(box);
    row.appendChild(info);
    row.appendChild(one);
    list.appendChild(row);
    rows.push({ row, box, one, markInstalled, item: s });
  }
  skillResults.appendChild(list);

  installSel.addEventListener('click', async () => {
    const chosen = rows.filter((r) => r.box.checked && !r.box.disabled);
    if (chosen.length === 0) return;
    selAll.disabled = true;
    selNone.disabled = true;
    installSel.disabled = true;
    let ok = 0;
    const failed = [];
    for (let i = 0; i < chosen.length; i += 1) {
      skillMsg.hidden = false;
      skillMsg.textContent = `Installing ${i + 1}/${chosen.length}: ${chosen[i].item.name}...`;
      const res = await installSkill(chosen[i].item.url, '', true);
      if (res.skill) {
        ok += 1;
        chosen[i].markInstalled();
      } else {
        failed.push(chosen[i].item.name);
      }
    }
    selAll.disabled = false;
    selNone.disabled = false;
    updateBar();
    skillMsg.hidden = false;
    skillMsg.textContent = `Installed ${ok} skill(s).${failed.length ? ` Failed: ${failed.join(', ')}.` : ''}`;
  });
}

skillSearchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const q = skillSearch.value.trim();
  const button = skillSearchForm.querySelector('button');
  button.disabled = true;
  skillResults.hidden = false;
  skillResults.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'empty';
  loading.textContent = 'Searching GitHub for skills...';
  skillResults.appendChild(loading);
  try {
    const response = await fetch(`/api/skills/find?q=${encodeURIComponent(q)}`);
    const data = await response.json();
    if (!response.ok) {
      skillResults.replaceChildren();
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = data?.error || 'Could not search GitHub for skills.';
      skillResults.appendChild(p);
      return;
    }
    renderSkillResults(Array.isArray(data.results) ? data.results : []);
  } catch {
    skillResults.replaceChildren();
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'Cannot reach the server.';
    skillResults.appendChild(p);
  } finally {
    button.disabled = false;
  }
});

// ---------- sending messages ----------

async function runSwarm(typing) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: history,
      ...(modelSelect.value ? { model: modelSelect.value } : {}),
    }),
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  typing.remove();

  if (!response.ok || !data || typeof data.reply !== 'string') {
    const message = data?.error || `Request failed with status ${response.status}.`;
    addBubble('error', message);
    history.pop();
    return;
  }

  history.push({ role: 'assistant', content: data.reply });
  addBubble('assistant', data.reply);
}

async function runAgent(typing) {
  resetPanel();
  computerStatus.textContent = 'Starting...';
  await refreshFiles();
  const response = await fetch('/api/agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: history,
      ...(modelSelect.value ? { model: modelSelect.value } : {}),
    }),
  });

  if (!response.ok || !response.body) {
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    typing.remove();
    addBubble('error', data?.error || `Request failed with status ${response.status}.`);
    history.pop();
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalReply = null;
  let errorMsg = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (ev.type === 'final') finalReply = ev.reply;
      else if (ev.type === 'error') errorMsg = ev.error;
      else handleAgentEvent(ev);
    }
  }

  typing.remove();
  await refreshFiles();

  if (errorMsg) {
    addBubble('error', errorMsg);
    history.pop();
    return;
  }
  if (typeof finalReply === 'string') {
    history.push({ role: 'assistant', content: finalReply });
    addBubble('assistant', finalReply);
  } else {
    addBubble('error', 'The agent stopped without a final answer.');
    history.pop();
  }
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function renderAttachments() {
  if (!attachmentsEl) return;
  attachmentsEl.replaceChildren();
  attachmentsEl.hidden = attachments.length === 0 && uploading.length === 0;
  for (const item of attachments) {
    const chip = document.createElement('span');
    chip.className = 'attachment-chip';
    const name = document.createElement('span');
    name.className = 'attachment-name';
    name.textContent = item.name;
    name.title = item.path;
    const size = document.createElement('span');
    size.className = 'attachment-size';
    size.textContent = formatBytes(item.size);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'attachment-del';
    del.title = 'Remove';
    del.textContent = '✕';
    del.addEventListener('click', () => {
      attachments = attachments.filter((a) => a !== item);
      renderAttachments();
    });
    chip.append(name, size, del);
    attachmentsEl.appendChild(chip);
  }
  for (const up of uploading) {
    const chip = document.createElement('span');
    chip.className = 'attachment-chip uploading';
    chip.textContent = `Uploading ${up.name} · ${up.progress}%`;
    attachmentsEl.appendChild(chip);
  }
}

// Stream one file to the server. No type or size limit on the client side.
function uploadFile(file) {
  return new Promise((resolve) => {
    const up = { name: file.name, size: file.size, progress: 0 };
    uploading.push(up);
    renderAttachments();
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        up.progress = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        renderAttachments();
      }
    };
    const finish = (ok, data, errorText) => {
      uploading = uploading.filter((u) => u !== up);
      if (ok && data?.file) {
        attachments.push({ name: data.file.name, path: data.file.path, size: data.file.size });
      } else {
        addBubble('error', errorText || `Upload failed: ${file.name}`);
      }
      renderAttachments();
      resolve(ok);
    };
    xhr.onload = () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.ok) finish(true, data);
      else finish(false, null, data?.error || `Upload failed: ${file.name}`);
    };
    xhr.onerror = () => finish(false, null, `Upload failed: ${file.name}`);
    xhr.onabort = () => finish(false, null, `Upload stopped: ${file.name}`);
    xhr.send(file);
  });
}

if (attachBtn && fileInput) {
  attachBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    if (files.length === 0) return;
    attachBtn.disabled = true;
    for (const file of files) await uploadFile(file);
    attachBtn.disabled = false;
    input.focus();
  });
}

async function sendMessage(text) {
  if (busy) return;
  if (uploading.length > 0) return;
  let content = text.trim();
  if (attachments.length > 0) {
    const list = attachments.map((a) => `- ${a.path} (${a.name}, ${formatBytes(a.size)})`).join('\n');
    const note = `Attached files (saved in the workspace):\n${list}`;
    content = content ? `${content}\n\n${note}` : note;
  }
  if (!content) return;

  busy = true;
  sendBtn.disabled = true;
  input.disabled = true;

  addBubble('user', content);
  history.push({ role: 'user', content });
  input.value = '';
  autoGrow();
  chatPipelineEl = null;
  chatPipelinePlanEl = null;
  chatToolsListEl = null;
  chatStepEls = new Map();
  if (attachments.length > 0) {
    attachments = [];
    renderAttachments();
  }

  const typing = addTyping();

  try {
    if (modeSelect.value === 'agent') await runAgent(typing);
    else await runSwarm(typing);
  } catch {
    typing.remove();
    addBubble('error', 'Cannot reach the server. Check that the server is running.');
    history.pop();
  } finally {
    busy = false;
    sendBtn.disabled = false;
    input.disabled = false;
    input.focus();
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  sendMessage(input.value);
});

input.addEventListener('input', autoGrow);

input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage(input.value);
  }
});

function applyMode() {
  const agent = modeSelect.value === 'agent';
  consoleToggleSwarm(!agent);
  if (!appEl.classList.contains('side-closed')) computer.hidden = false;
  if (agent) {
    refreshFiles();
    refreshSkills();
  }
}

function consoleToggleSwarm(swarm) {
  computer.classList.toggle('swarm', swarm);
  const note = document.getElementById('swarm-note');
  if (note) note.hidden = !swarm;
}

function resetChat() {
  if (busy) return;
  attachments = [];
  renderAttachments();
  chatPipelineEl = null;
  chatPipelinePlanEl = null;
  chatToolsListEl = null;
  chatStepEls = new Map();
  history.length = 0;
  messagesEl.replaceChildren();
  if (welcome) messagesEl.appendChild(welcome);
  input.value = '';
  autoGrow();
  resetPanel();
  input.focus();
}

async function loadInfo() {
  try {
    const response = await fetch('/api/info');
    if (!response.ok) return;
    const data = await response.json();
    if (data && data.model) {
      const provider = data.provider ? `${data.provider} - ` : '';
      statusEl.textContent = `${provider}${data.model}`;
    }
  } catch {
    // Keep the default header text.
  }
}

newChatBtn.addEventListener('click', resetChat);

async function loadModels() {
  try {
    const response = await fetch('/api/models');
    if (!response.ok) return;
    const data = await response.json();
    const models = Array.isArray(data.models) ? data.models : [];
    if (models.length === 0) return;
    modelSelect.replaceChildren();
    for (const id of models) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = id;
      modelSelect.appendChild(option);
    }
    const saved = localStorage.getItem('chatModel');
    modelSelect.value = saved && models.includes(saved) ? saved : data.defaultModel || models[0];
    modelSelect.hidden = false;
  } catch {
    // Keep the model picker hidden if the list cannot load.
  }
}

modelSelect.addEventListener('change', () => {
  localStorage.setItem('chatModel', modelSelect.value);
});

modeSelect.value = localStorage.getItem('chatMode') === 'swarm' ? 'swarm' : 'agent';
modeSelect.addEventListener('change', () => {
  localStorage.setItem('chatMode', modeSelect.value);
  applyMode();
});

function renderWarp(state) {
  if (!state) {
    warpBar.hidden = true;
    if (warpHeaderStatus) warpHeaderStatus.textContent = 'WARP: off';
    return;
  }
  warpBar.hidden = false;
  warpBtn.disabled = false;
  if (!state.available) {
    warpText.textContent = 'WARP proxy: Cloudflare WARP is not installed';
    warpBtn.textContent = 'Install WARP';
    warpBtn.dataset.action = 'install';
    warpOffBtn.hidden = true;
    if (warpHeaderStatus) warpHeaderStatus.textContent = 'WARP: not installed';
    return;
  }
  warpBtn.dataset.action = 'connect';
  if (state.enabled) {
    warpText.textContent = `WARP proxy: on${state.ip ? ` - IP ${state.ip}` : ''}`;
    warpBtn.textContent = 'New IP';
    warpOffBtn.hidden = false;
    if (warpHeaderStatus) warpHeaderStatus.textContent = `WARP: on${state.ip ? ` (${state.ip})` : ''}`;
  } else {
    warpText.textContent = state.connected
      ? 'WARP proxy: off (WARP is connected)'
      : 'WARP proxy: off';
    warpBtn.textContent = 'Connect with WARP';
    warpOffBtn.hidden = true;
    if (warpHeaderStatus) warpHeaderStatus.textContent = 'WARP: off';
  }
}

async function loadWarp() {
  try {
    const response = await fetch('/api/warp');
    if (!response.ok) return;
    renderWarp(await response.json());
  } catch {
    // Leave the WARP bar hidden.
  }
}

async function loadI2P() {
  try {
    const response = await fetch('/api/i2p/status');
    if (!response.ok) return;
    const data = await response.json();
    if (i2pHeaderStatus) {
      i2pHeaderStatus.textContent = data.enabled
        ? `I2P: on (${data.clients} clients)`
        : 'I2P: off';
    }
  } catch {
    // Leave I2P status as off.
  }
}

async function warpAction(url, busyText) {
  warpBtn.disabled = true;
  warpText.textContent = busyText;
  try {
    const response = await fetch(url, { method: 'POST' });
    const data = await response.json();
    if (!response.ok) {
      warpText.textContent = `WARP: ${data.error || 'action failed'}`;
      warpBtn.disabled = false;
      return;
    }
    await loadWarp();
    if (data.enabled) {
      warpText.textContent = `WARP proxy: on${data.ip ? ` - IP ${data.ip}` : ''}`;
    }
  } catch {
    warpText.textContent = 'WARP: cannot reach the server';
  } finally {
    warpBtn.disabled = false;
  }
}

warpBtn.addEventListener('click', () => {
  if (warpBtn.dataset.action === 'install') {
    warpAction('/api/warp/install', 'WARP: downloading and installing (approve the admin prompt)...');
  } else {
    warpAction('/api/warp/connect', 'WARP: getting a new IP...');
  }
});
warpOffBtn.addEventListener('click', () => warpAction('/api/warp/off', 'WARP: turning off...'));

fileClose.addEventListener('click', hideFile);

// ---------- browser / terminal panel ----------

let browserMinimized = false;

function scrollToBottomChat() {
  const messagesEl = document.getElementById('messages');
  if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderBrowserTerminalOutput(text) {
  const termEl = document.getElementById('browser-terminal-output');
  if (!termEl) return;
  termEl.textContent = text;
  const browserBody = document.getElementById('browser-body');
  if (browserBody) {
    browserBody.classList.remove('minimized');
    browserMinimized = false;
  }
  scrollToBottomChat();
}

if (browserMinimize) {
  browserMinimize.addEventListener('click', () => {
    const browserBody = document.getElementById('browser-body');
    if (!browserBody) return;
    browserMinimized = !browserMinimized;
    browserBody.classList.toggle('minimized', browserMinimized);
    browserMinimize.textContent = browserMinimized ? '□' : '_';
  });
}

if (browserGo) {
  browserGo.addEventListener('click', async () => {
    const urlEl = document.getElementById('browser-url');
    const url = urlEl ? (urlEl.value || '').trim() : '';
    if (!url) return;
    urlEl.value = '';
    urlEl.disabled = true;
    if (browserMinimize) browserMinimize.disabled = true;
    const frame = document.getElementById('browser-frame');
    // If input looks like a URL (has a dot or starts with http), navigate iframe
    let navUrl = url;
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      // Check if it looks like a URL (contains a dot and no spaces)
      if (url.includes('.') && !url.includes(' ')) {
        navUrl = 'https://' + url;
      }
    }
    if (navUrl.startsWith('http://') || navUrl.startsWith('https://')) {
      if (frame) {
        frame.src = navUrl;
        renderBrowserTerminalOutput('Navigated to: ' + navUrl);
      }
    } else {
      // Otherwise, run as terminal command
      try {
        const res = await fetch('/api/terminal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: url, timeoutMs: 30000 }),
        });
        const data = await res.json();
        let output = '';
        if (data && data.stdout) output += data.stdout.slice(0, 2000);
        if (data && data.stderr) output += '\nSTDERR: ' + data.stderr.slice(0, 200);
        if (data && data.code !== undefined) output += '\nExit code: ' + (data.code || 0);
        renderBrowserTerminalOutput(output || 'No output.');
        if (browserMinimized) {
          const browserBody = document.getElementById('browser-body');
          if (browserBody) {
            browserBody.classList.add('minimized');
            browserMinimized = true;
            if (browserMinimize) browserMinimize.textContent = '_';
          }
        }
      } catch {
        renderBrowserTerminalOutput('Error running command.');
      }
    }
    urlEl.disabled = false;
    if (browserMinimize) browserMinimize.disabled = false;
  });
}

// ---------- sidebar: tabs, memory, MCP ----------


for (const tab of sideTabs) {
  tab.addEventListener('click', () => showTab(tab.dataset.tab));
}


// MCP select all and install ----------
let mcpSelected = [];
async function renderMcpSelectAll() {
  const response = await fetch('/api/mcp');
  const data = await response.json();
  const servers = data.servers || [];
  if (servers.length === 0) {
    flashMemory('No MCP servers to install.');
    return;
  }
  // Show checkboxes for each server.
  const html = servers.map((s) => {
    const checked = mcpSelected.includes(s.id) ? 'checked' : '';
    return `<div class="mcp-item" style="margin-bottom: 8px;">
      <input type="checkbox" id="mcp-${s.id}" class="mcp-checkbox" ${checked} data-id="${s.id}">
      <label for="mcp-${s.id}" style="margin-left: 4px; color: var(--text); font-size: 12px;">${s.name}</label>
    </div>`;
  }).join('');
  // Insert into a modal or sidebar panel.
  const existing = document.getElementById('mcp-select-all');
  if (existing) existing.remove();
  const modal = document.createElement('div');
  modal.id = 'mcp-select-all';
  modal.className = 'skill-results';
  modal.innerHTML = `
    <div style="background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 16px; max-width: 400px;" />
    <h3 style="margin: 0 0 8px; font-size: 13px; color: var(--text);">Select MCP servers to install</h3>
    ${html}
    <div style="margin-top: 12px; display: flex; gap: 8px; justify-content: flex-end;">
      <button id="mcp-select-all-btn" style="flex: 1; padding: 6px 10px; font-size: 12px;" />Select All</button>
      <button id="mcp-install-btn" style="flex: 1; padding: 6px 10px; font-size: 12px; background: var(--accent); color: #fff;" />Install</button>
    </div>
  </div>`;
  document.body.appendChild(modal);
  // Select All logic.
  document.getElementById('mcp-select-all-btn').addEventListener('click', () => {
    const checkboxes = document.querySelectorAll('.mcp-checkbox');
    checkboxes.forEach((cb) => { cb.checked = true; });
  });
  // Install logic.
  document.getElementById('mcp-install-btn').addEventListener('click', async () => {
    const checked = document.querySelectorAll('.mcp-checkbox:checked');
    if (checked.length === 0) return;
    flashMemory(`Installing ${checked.length} MCP server(s)...`);
    const promises = Array.from(checked).map((cb) => {
      const id = cb.dataset.id;
      const server = servers.find((s) => s.id === id);
      if (!server) return Promise.resolve();
      return fetch('/api/mcp/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: server.id, name: server.name }),
      });
    });
    await Promise.all(promises);
    flashMemory('MCP servers installed.');
    renderMcpSelectAll(); // Refresh list.
  });
}

// ---------- sidebar: tabs, memory, MCP ----------

function showTab(name) {
  activeTab = name;
  for (const tab of sideTabs) tab.classList.toggle('active', tab.dataset.tab === name);
  for (const pane of panes) pane.hidden = pane.dataset.pane !== name;
  if (name === 'memory') refreshMemory();
  if (name === 'mcp') refreshMcp();
  if (name === 'providers') loadProviders();
}

for (const tab of sideTabs) {
  tab.addEventListener('click', () => showTab(tab.dataset.tab));
}

function setSidebar(open) {
  appEl.classList.toggle('side-closed', !open);
  if (open) computer.hidden = false;
}

if (sidebarClose) sidebarClose.addEventListener('click', () => setSidebar(false));
if (sidebarOpen) sidebarOpen.addEventListener('click', () => setSidebar(true));
if (window.innerWidth < 900) setSidebar(false);

let memoryMsgTimer = null;
function flashMemory(text) {
  memoryMsg.textContent = text;
  memoryMsg.hidden = !text;
  clearTimeout(memoryMsgTimer);
  if (text) memoryMsgTimer = setTimeout(() => { memoryMsg.hidden = true; }, 4000);
}

async function refreshMemory() {
  try {
    const response = await fetch('/api/memory');
    const data = await response.json();
    const notes = Array.isArray(data.notes) ? data.notes : [];
    memoryList.replaceChildren();
    if (notes.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'No memories yet.';
      memoryList.appendChild(p);
      return;
    }
    for (const note of notes) {
      const row = document.createElement('div');
      row.className = 'memory-item';
      const span = document.createElement('span');
      span.textContent = note;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'memory-del';
      del.title = 'Remove memory';
      del.textContent = '✕';
      del.addEventListener('click', () => removeMemory(note));
      row.append(span, del);
      memoryList.appendChild(row);
    }
  } catch {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'Could not load memory.';
    memoryList.replaceChildren(p);
  }
}

async function removeMemory(note) {
  try {
    const response = await fetch('/api/memory/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: note }),
    });
    const data = await response.json();
    flashMemory(response.ok ? (data.removed ? 'Removed.' : 'Nothing removed.') : (data.error || 'Could not remove.'));
  } catch {
    flashMemory('Could not remove.');
  }
  refreshMemory();
}

if (memoryForm) {
  memoryForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = memoryInput.value.trim();
    if (!text) return;
    memoryInput.value = '';
    try {
      const response = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = await response.json();
      flashMemory(response.ok ? (data.message || 'Saved.') : (data.error || 'Could not save.'));
    } catch {
      flashMemory('Could not save.');
    }
    refreshMemory();
  });
}

async function refreshMcp() {
  try {
    const response = await fetch('/api/mcp');
    const data = await response.json();
    const servers = Array.isArray(data.servers) ? data.servers : [];
    mcpList.replaceChildren();
    if (servers.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'No MCP servers in .mcp.json.';
      mcpList.appendChild(p);
    }
    for (const s of servers) {
      const div = document.createElement('div');
      div.className = 'mcp-item';
      const strong = document.createElement('strong');
      strong.textContent = s.name;
      const status = document.createElement('span');
      status.className = s.status === 'ready' ? 'ok' : 'bad';
      status.textContent = ` · ${s.status}${s.status === 'ready' ? ` (${s.tools} tool${s.tools === 1 ? '' : 's'})` : ''}`;
      div.append(strong, status);
      if (s.error) {
        const err = document.createElement('span');
        err.className = 'mcp-err';
        err.textContent = s.error;
        div.appendChild(err);
      }
      mcpList.appendChild(div);
    }
    if (data.browser) {
      const div = document.createElement('div');
      div.className = 'mcp-item';
      const strong = document.createElement('strong');
      strong.textContent = 'Browser';
      const status = document.createElement('span');
      status.className = data.browser.available ? 'ok' : 'bad';
      status.textContent = data.browser.available ? ' · ready (headless Edge/Chrome)' : ' · not found';
      div.append(strong, status);
      mcpList.appendChild(div);
    }
  } catch {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'Could not load MCP status.';
    mcpList.replaceChildren(p);
  }
}

// ---------- memory: upload files and import from GitHub ----------

async function importMemoryUrl(item, quiet = false) {
  try {
    if (!quiet) flashMemory(`Importing ${item.repo}/${item.path}...`);
    const response = await fetch('/api/memory/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: item.url }),
    });
    const data = await response.json();
    if (!response.ok) {
      flashMemory(data.error || 'Could not import that file.');
      return false;
    }
    if (!quiet) {
      flashMemory(`Added ${data.added} note(s)${data.skipped ? ` (${data.skipped} already saved)` : ''}.`);
    }
    refreshMemory();
    return true;
  } catch {
    flashMemory('Could not import that file.');
    return false;
  }
}

function renderMemoryResults(results) {
  memoryResults.replaceChildren();
  memoryResults.hidden = false;
  if (results.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No memory files found. Try other words.';
    memoryResults.appendChild(p);
    return;
  }
  const bar = document.createElement('div');
  bar.className = 'skill-results-bar';
  const info = document.createElement('span');
  info.className = 'skill-results-count';
  info.textContent = `${results.length} file(s) found`;
  const btnAll = document.createElement('button');
  btnAll.type = 'button';
  btnAll.className = 'skill-results-btn';
  btnAll.textContent = 'Select all';
  const btnNone = document.createElement('button');
  btnNone.type = 'button';
  btnNone.className = 'skill-results-btn';
  btnNone.textContent = 'None';
  const btnImport = document.createElement('button');
  btnImport.type = 'button';
  btnImport.className = 'skill-results-btn skill-results-primary';
  btnImport.textContent = 'Import selected';
  btnImport.disabled = true;
  bar.append(info, btnAll, btnNone, btnImport);
  memoryResults.appendChild(bar);

  const checks = [];
  const updateImport = () => {
    btnImport.disabled = !checks.some((c) => c.checked);
  };

  results.forEach((item, i) => {
    const row = document.createElement('div');
    row.className = 'skill-result';
    const label = document.createElement('label');
    label.className = 'skill-result-main';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.index = String(i);
    cb.addEventListener('change', updateImport);
    checks.push(cb);
    const text = document.createElement('span');
    text.className = 'skill-result-text';
    const name = document.createElement('span');
    name.className = 'skill-result-name';
    name.textContent = `${item.name} — ${item.repo}/${item.path}`;
    const desc = document.createElement('span');
    desc.className = 'skill-result-desc';
    desc.textContent = item.description || '(no description)';
    text.append(name, desc);
    label.append(cb, text);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'skill-result-one';
    btn.textContent = 'Import';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Importing...';
      const ok = await importMemoryUrl(item);
      btn.textContent = ok ? 'Imported' : 'Import';
      btn.disabled = ok;
    });
    row.append(label, btn);
    memoryResults.appendChild(row);
  });

  btnAll.addEventListener('click', () => {
    for (const c of checks) c.checked = true;
    updateImport();
  });
  btnNone.addEventListener('click', () => {
    for (const c of checks) c.checked = false;
    updateImport();
  });
  btnImport.addEventListener('click', async () => {
    const picked = results.filter((_, i) => checks[i].checked);
    if (picked.length === 0) return;
    btnImport.disabled = true;
    let n = 0;
    for (let i = 0; i < picked.length; i += 1) {
      flashMemory(`Importing ${i + 1}/${picked.length}...`);
      if (await importMemoryUrl(picked[i], true)) n += 1;
    }
    flashMemory(`Imported ${n} of ${picked.length} file(s).`);
    updateImport();
  });
}

if (memoryUploadForm) {
  memoryUploadForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const file = memoryFile.files && memoryFile.files[0];
    if (!file) {
      flashMemory('Choose a file first.');
      return;
    }
    if (file.size > 300000) {
      flashMemory('That file is too large for memory (max 300 KB).');
      return;
    }
    flashMemory(`Uploading ${file.name}...`);
    try {
      const content = await file.text();
      const response = await fetch('/api/memory/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, content }),
      });
      const data = await response.json();
      flashMemory(
        response.ok
          ? `Added ${data.added} note(s) from ${file.name}${data.skipped ? ` (${data.skipped} already saved)` : ''}.`
          : (data.error || 'Could not import the file.')
      );
    } catch {
      flashMemory('Could not read the file.');
    }
    memoryFile.value = '';
    refreshMemory();
  });
}

if (memorySearchForm) {
  memorySearchForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const q = memorySearch.value.trim();
    flashMemory('Searching GitHub for memory files...');
    memoryResults.hidden = false;
    memoryResults.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'empty';
    loading.textContent = 'Searching GitHub...';
    memoryResults.appendChild(loading);
    try {
      const response = await fetch(`/api/memory/find?q=${encodeURIComponent(q)}`);
      const data = await response.json();
      if (!response.ok) {
        memoryResults.replaceChildren();
        const p = document.createElement('p');
        p.className = 'empty';
        p.textContent = data.error || 'Could not search GitHub.';
        memoryResults.appendChild(p);
        flashMemory(data.error || 'Search failed.');
        return;
      }
      flashMemory('');
      renderMemoryResults(Array.isArray(data.results) ? data.results : []);
    } catch {
      memoryResults.replaceChildren();
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'Could not search GitHub.';
      memoryResults.appendChild(p);
    }
  });
}

// ---------- providers: add a link (/v1) + API key, auto-find models ----------

let providerState = { providers: [], activeId: '', activeModel: '', current: null };
let providerMatches = [];
let providerPick = null;

function flashProvider(text) {
  if (!providerMsg) return;
  providerMsg.textContent = text || '';
  providerMsg.hidden = !text;
}

function renderProviderList() {
  providerList.replaceChildren();
  const cur = providerState.current || {};
  const head = document.createElement('div');
  head.className = 'provider-current';
  head.textContent = `Active: ${cur.provider || '-'} · ${cur.model || '-'}`;
  providerList.appendChild(head);
  if (providerState.activeId) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'side-btn provider-default-btn';
    btn.textContent = 'Use default provider (.env)';
    btn.addEventListener('click', () => setActiveProvider('', ''));
    providerList.appendChild(btn);
  }
  if (providerState.providers.length === 0) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No custom providers saved.';
    providerList.appendChild(p);
    return;
  }
  for (const p of providerState.providers) {
    const row = document.createElement('div');
    row.className = 'mcp-item provider-item';
    const strong = document.createElement('strong');
    strong.textContent = p.name || p.baseUrl;
    const active = p.id === providerState.activeId;
    const tag = document.createElement('span');
    tag.className = active ? 'ok' : '';
    tag.textContent = active ? ` · active${providerState.activeModel ? ` (${providerState.activeModel})` : ''}` : '';
    const urlEl = document.createElement('span');
    urlEl.className = 'mcp-err';
    urlEl.textContent = `${p.baseUrl}${p.lastModel ? ` · ${p.lastModel}` : ''}${p.hasKey ? ` · key ${p.keyHint}` : ''}`;
    const actions = document.createElement('div');
    actions.className = 'provider-actions';
    if (!active && p.lastModel) {
      const use = document.createElement('button');
      use.type = 'button';
      use.className = 'side-btn';
      use.textContent = 'Use';
      use.addEventListener('click', () => setActiveProvider(p.id, p.lastModel));
      actions.appendChild(use);
    }
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'side-btn';
    rm.textContent = 'Remove';
    rm.addEventListener('click', () => removeProvider(p.id));
    actions.appendChild(rm);
    row.append(strong, tag, urlEl, actions);
    providerList.appendChild(row);
  }
}

async function loadProviders() {
  try {
    const response = await fetch('/api/providers');
    if (!response.ok) return;
    providerState = await response.json();
    renderProviderList();
  } catch {
    // Keep the old list.
  }
}

async function setActiveProvider(id, model) {
  try {
    const response = await fetch('/api/providers/active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, model }),
    });
    const data = await response.json();
    if (!response.ok) {
      flashProvider(data.error || 'Could not switch the provider.');
      return;
    }
    flashProvider(id ? `Now using ${data.current.provider} · ${data.current.model}.` : `Now using the default provider: ${data.current.provider} · ${data.current.model}.`);
    await loadProviders();
    loadInfo();
    loadModels();
  } catch {
    flashProvider('Could not switch the provider.');
  }
}

async function removeProvider(id) {
  try {
    const response = await fetch('/api/providers/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const data = await response.json();
    flashProvider(response.ok ? 'Provider removed.' : (data.error || 'Could not remove the provider.'));
    await loadProviders();
    loadInfo();
    loadModels();
  } catch {
    flashProvider('Could not remove the provider.');
  }
}

function renderProviderModels() {
  providerModels.replaceChildren();
  if (providerMatches.length === 0) {
    providerModels.hidden = true;
    return;
  }
  providerModels.hidden = false;
  for (const match of providerMatches) {
    const wrap = document.createElement('div');
    wrap.className = 'provider-match';
    const title = document.createElement('div');
    title.className = 'provider-match-title';
    title.textContent = `${match.name} · ${match.baseUrl}`;
    const count = document.createElement('span');
    count.className = 'provider-match-count';
    count.textContent = ` ${match.models.length} model(s)`;
    title.appendChild(count);
    const badge = document.createElement('span');
    badge.className = match.verified || match.keyless ? 'provider-match-badge ok' : 'provider-match-badge';
    badge.textContent = match.verified ? ' · key verified' : match.keyless ? ' · local, no key needed' : ' · public list, key not confirmed';
    title.appendChild(badge);
    wrap.appendChild(title);
    const grid = document.createElement('div');
    grid.className = 'model-grid';
    for (const modelId of match.models) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'model-chip';
      chip.textContent = modelId;
      chip.title = modelId;
      if (providerPick && providerPick.baseUrl === match.baseUrl && providerPick.model === modelId) {
        chip.classList.add('selected');
      }
      chip.addEventListener('click', () => {
        providerPick = { name: match.name, baseUrl: match.baseUrl, model: modelId };
        renderProviderModels();
        flashProvider(`Selected ${match.name} · ${modelId}. Press "Save and use".`);
      });
      grid.appendChild(chip);
    }
    wrap.appendChild(grid);
    providerModels.appendChild(wrap);
  }
}

async function saveProvider() {
  if (!providerPick || !providerPick.model) {
    flashProvider('Press "Fetch models" first and pick a model.');
    return;
  }
  const apiKey = providerKey.value.trim();
  const name = providerName.value.trim() || providerPick.name;
  try {
    const response = await fetch('/api/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, baseUrl: providerPick.baseUrl, apiKey, model: providerPick.model }),
    });
    const data = await response.json();
    if (!response.ok) {
      flashProvider(data.error || 'Could not save the provider.');
      return;
    }
    flashProvider(`Saved. Now using ${data.current.provider} · ${data.current.model}.`);
    providerKey.value = '';
    await loadProviders();
    loadInfo();
    loadModels();
  } catch {
    flashProvider('Could not save the provider.');
  }
}

async function runProviderFetch(autoSave) {
  const apiKey = providerKey.value.trim();
  const rawUrl = providerUrl.value.trim();
  if (!rawUrl && !apiKey) {
    flashProvider('Put an API key, or a provider link ending with /v1.');
    return;
  }
  flashProvider(rawUrl ? 'Getting models from the link...' : 'Checking known worldwide providers for this key...');
  providerMatches = [];
  providerPick = null;
  providerModels.hidden = true;
  let data = null;
  try {
    const response = await fetch('/api/providers/detect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, baseUrl: rawUrl }),
    });
    data = await response.json();
    if (!response.ok) {
      flashProvider(data?.error || 'Could not fetch models.');
      return;
    }
  } catch {
    flashProvider('Could not reach the server.');
    return;
  }
  if (!data.ok || !Array.isArray(data.matches) || data.matches.length === 0) {
    flashProvider(data.error || 'This API key was not recognized. Add the provider link ending with /v1 and try again.');
    providerUrl.focus();
    return;
  }
  providerMatches = data.matches.slice().sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0));
  if (providerMatches.length === 1) {
    const m = providerMatches[0];
    providerPick = { name: m.name, baseUrl: m.baseUrl, model: m.models[0] || '' };
    if (!providerUrl.value.trim()) providerUrl.value = m.baseUrl;
    if (!providerName.value.trim()) providerName.value = m.name;
  }
  renderProviderModels();
  if (providerMatches.length === 1) {
    const m = providerMatches[0];
    flashProvider(
      m.verified
        ? `Found ${m.models.length} model(s) on ${m.name} — the key works. Pick a model, then press "Save and use".`
        : m.keyless
          ? `Found ${m.models.length} model(s) on ${m.name} — no key needed. Pick a model, then press "Save and use".`
          : `Found ${m.models.length} model(s) on ${m.name} (public model list; the key was not confirmed). Pick a model, then press "Save and use".`
    );
    if (autoSave && providerPick.model) await saveProvider();
  } else {
    const verifiedCount = providerMatches.filter((m) => m.verified).length;
    flashProvider(`Found models on ${providerMatches.length} providers (${verifiedCount} with a working key). Pick a provider and a model, then press "Save and use".`);
  }
}

// Search public model lists (no API key needed), like the GitHub skill search.
function selectProviderModel(name, baseUrl, modelId, note) {
  providerPick = { name, baseUrl, model: modelId };
  if (providerUrl && !providerUrl.value.trim()) providerUrl.value = baseUrl;
  if (providerName && !providerName.value.trim()) providerName.value = name;
  renderProviderModels();
  if (publicSearch && publicResults && !publicResults.hidden) renderPublicResults(publicResults._groups || []);
  flashProvider(note || `Selected ${name} · ${modelId}. Press "Save and use".`);
}

function renderPublicResults(groups) {
  publicResults._groups = groups;
  publicResults.replaceChildren();
  if (!groups || groups.length === 0) {
    publicResults.hidden = true;
    return;
  }
  publicResults.hidden = false;
  for (const g of groups) {
    const wrap = document.createElement('div');
    wrap.className = 'provider-match';
    const title = document.createElement('div');
    title.className = 'provider-match-title';
    title.textContent = `${g.name} · ${g.baseUrl}`;
    const count = document.createElement('span');
    count.className = 'provider-match-count';
    count.textContent = ` ${g.totalModels} model(s)${g.totalModels > g.models.length ? ` (showing ${g.models.length})` : ''}`;
    title.appendChild(count);
    const badge = document.createElement('span');
    badge.className = 'provider-match-badge ok';
    badge.textContent = g.catalog ? ' · Hugging Face catalog' : g.keyless ? ' · local, no key needed' : ' · public list';
    title.appendChild(badge);
    wrap.appendChild(title);
    const grid = document.createElement('div');
    grid.className = 'model-grid';
    const callableList = Array.isArray(g.callable) ? g.callable : g.models.map(() => true);
    g.models.forEach((modelId, idx) => {
      const isCallable = callableList[idx] !== false;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'model-chip';
      if (!isCallable) chip.classList.add('catalog-only');
      if (/(^|[:\-/])free([:\-/]|$)/i.test(modelId)) chip.classList.add('free-model');
      chip.textContent = modelId;
      chip.title = isCallable ? modelId : `${modelId} — listed on Hugging Face, not served by the HF router; cannot be used for chat here.`;
      if (providerPick && providerPick.baseUrl === g.baseUrl && providerPick.model === modelId) chip.classList.add('selected');
      chip.addEventListener('click', () => {
        if (!isCallable) {
          flashProvider(`"${modelId}" is listed on Hugging Face but is not served by the Hugging Face router, so it cannot be used for chat here.`);
          return;
        }
        selectProviderModel(
          g.name,
          g.baseUrl,
          modelId,
          g.catalog
            ? `Selected Hugging Face · ${modelId}. Put a Hugging Face token (hf_...) in the key box, then press "Save and use".`
            : `Selected ${g.name} · ${modelId}. Add your key if the provider asks for one, then press "Save and use".`
        );
      });
      grid.appendChild(chip);
    });
    wrap.appendChild(grid);
    publicResults.appendChild(wrap);
  }
}

if (publicSearchForm) {
  publicSearchForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const q = publicSearch.value.trim();
    flashProvider('Searching public model lists (no key needed)...');
    publicResults.hidden = false;
    publicResults.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'empty';
    loading.textContent = 'Searching public model lists...';
    publicResults.appendChild(loading);
    try {
      const response = await fetch('/api/providers/public', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q }),
      });
      const data = await response.json();
      if (!response.ok) {
        publicResults.hidden = true;
        flashProvider(data.error || 'Could not search public models.');
        return;
      }
      if (!Array.isArray(data.groups) || data.groups.length === 0) {
        publicResults.hidden = true;
        flashProvider(q ? `No public models match "${q}".` : 'No public model lists answered right now.');
        return;
      }
      flashProvider(`Found ${data.count} public model(s) on ${data.groups.length} provider(s). Click a model to select it.`);
      renderPublicResults(data.groups);
    } catch {
      publicResults.hidden = true;
      flashProvider('Could not reach the server.');
    }
  });
}

if (providerFetch) {
  providerFetch.addEventListener('click', () => runProviderFetch(false));
}
if (providerForm) {
  providerForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!providerPick || !providerPick.model) {
      await runProviderFetch(true);
      return;
    }
    await saveProvider();
  });
}

if (mcpRefresh) mcpRefresh.addEventListener('click', refreshMcp);

startOrbs();
applyMode();
loadInfo();
loadModels();
loadWarp();
loadI2P();
input.focus();
