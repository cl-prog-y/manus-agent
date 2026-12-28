// Small MCP (Model Context Protocol) client, zero dependencies.
// Local servers use stdio, remote servers use Streamable HTTP.
// Config file: .mcp.json in the project root, same shape as Claude/Manus:
//   { "mcpServers": {
//       "local":  { "command": "node", "args": ["server.js"], "env": {} },
//       "remote": { "url": "https://example.com/mcp", "headers": {} }
//   } }
// Each MCP tool becomes an agent tool named mcp__<server>__<tool>.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PROTOCOL_VERSION = '2024-11-05';
const REQUEST_TIMEOUT_MS = 30_000;

class McpConnection {
  constructor(name, config) {
    this.name = name;
    this.config = config;
    this.child = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.tools = [];
    this.status = 'new';
    this.error = '';
  }

  start() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      let child;
      try {
        child = spawn(this.config.command, Array.isArray(this.config.args) ? this.config.args : [], {
          cwd: this.config.cwd || process.cwd(),
          env: { ...process.env, ...(this.config.env || {}) },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        reject(new Error(`Could not start ${this.config.command}: ${err?.message || err}`));
        return;
      }
      this.child = child;
      const timer = setTimeout(() => {
        done(reject, new Error('MCP server did not start in time.'));
        try {
          child.kill();
        } catch {
          // Ignore.
        }
      }, REQUEST_TIMEOUT_MS);

      child.on('error', (err) => {
        this.status = 'error';
        this.error = err?.message || String(err);
        for (const p of this.pending.values()) p.reject(new Error(this.error));
        this.pending.clear();
        done(reject, new Error(`MCP server "${this.name}" failed: ${this.error}`));
      });
      child.on('exit', (code) => {
        this.status = 'stopped';
        for (const p of this.pending.values()) p.reject(new Error(`MCP server "${this.name}" exited (code ${code}).`));
        this.pending.clear();
      });
      child.stdout.on('data', (chunk) => this.onData(chunk));
      child.stderr.on('data', () => {
        // Keep the pipe open; log only in debug mode.
      });

      this.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'manus-agent', version: '1.0.0' },
      })
        .then(() => {
          this.notify('notifications/initialized', {});
          return this.request('tools/list', {});
        })
        .then((result) => {
          this.tools = Array.isArray(result?.tools) ? result.tools : [];
          this.status = 'ready';
          done(resolve, this);
        })
        .catch((err) => {
          this.status = 'error';
          this.error = err?.message || String(err);
          done(reject, err);
        });
    });
  }

  onData(chunk) {
    this.buffer += chunk.toString('utf8');
    let idx;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message || 'MCP error'));
        else p.resolve(msg.result);
      }
    }
  }

  send(obj) {
    if (!this.child || !this.child.stdin.writable) throw new Error(`MCP server "${this.name}" is not running.`);
    this.child.stdin.write(JSON.stringify(obj) + '\n');
  }

  notify(method, params) {
    this.send({ jsonrpc: '2.0', method, params });
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP "${this.name}" did not answer ${method} in time.`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async callTool(toolName, args) {
    const result = await this.request('tools/call', { name: toolName, arguments: args || {} });
    const parts = Array.isArray(result?.content) ? result.content : [];
    const text = parts
      .map((p) => (p?.type === 'text' ? p.text : p?.type === 'resource' ? p.resource?.text || '' : `[${p?.type || 'content'}]`))
      .filter(Boolean)
      .join('\n');
    const output = text || JSON.stringify(result ?? {});
    return result?.isError ? `Error: ${output}` : output;
  }

  stop() {
    try {
      this.child?.kill();
    } catch {
      // Ignore.
    }
    this.status = 'stopped';
  }
}

// Remote MCP server over Streamable HTTP (JSON-RPC by POST, JSON or SSE answer).
class McpHttpConnection {
  constructor(name, config) {
    this.name = name;
    this.config = config;
    this.tools = [];
    this.status = 'new';
    this.error = '';
    this.nextId = 1;
    this.sessionId = '';
  }

  headers() {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    const extra = this.config.headers && typeof this.config.headers === 'object' ? this.config.headers : {};
    for (const [key, value] of Object.entries(extra)) headers[key] = String(value);
    return headers;
  }

  async post(body) {
    const res = await fetch(this.config.url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (res.status === 202 || res.status === 204) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const type = res.headers.get('content-type') || '';
    if (type.includes('text/event-stream')) {
      const raw = await res.text();
      let last = null;
      for (const block of raw.split(/\r?\n\r?\n/)) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());
        if (data.length === 0) continue;
        try {
          const msg = JSON.parse(data.join('\n'));
          if (msg.id === body.id) return msg;
          last = msg;
        } catch {
          // Skip keep-alive or non-JSON data.
        }
      }
      if (last) return last;
      throw new Error('The MCP server sent no answer.');
    }
    return res.json();
  }

  async request(method, params) {
    const id = this.nextId++;
    const msg = await this.post({ jsonrpc: '2.0', id, method, params });
    if (msg && msg.error) throw new Error(msg.error.message || 'MCP error');
    return msg ? msg.result : null;
  }

  async notify(method, params) {
    try {
      await this.post({ jsonrpc: '2.0', method, params });
    } catch {
      // Notifications do not need an answer.
    }
  }

  async start() {
    try {
      await this.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'manus-agent', version: '1.0.0' },
      });
      await this.notify('notifications/initialized', {});
      const result = await this.request('tools/list', {});
      this.tools = Array.isArray(result?.tools) ? result.tools : [];
      this.status = 'ready';
    } catch (err) {
      this.status = 'error';
      this.error = err?.message || String(err);
      throw err;
    }
  }

  async callTool(toolName, args) {
    const result = await this.request('tools/call', { name: toolName, arguments: args || {} });
    const parts = Array.isArray(result?.content) ? result.content : [];
    const text = parts
      .map((p) => (p?.type === 'text' ? p.text : p?.type === 'resource' ? p.resource?.text || '' : `[${p?.type || 'content'}]`))
      .filter(Boolean)
      .join('\n');
    const output = text || JSON.stringify(result ?? {});
    return result?.isError ? `Error: ${output}` : output;
  }

  stop() {
    this.status = 'stopped';
  }
}

export class McpManager {
  constructor(configPath) {
    this.configPath = configPath;
    this.connections = new Map();
    this.definitions = [];
  }

  async init() {
    let config = null;
    try {
      config = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
    } catch {
      return this;
    }
    const servers = config && typeof config.mcpServers === 'object' ? config.mcpServers : {};
    const names = Object.keys(servers);
    if (names.length === 0) return this;
    await Promise.all(
      names.map(async (name) => {
        const conf = servers[name];
        if (!conf) return;
        const isHttp = typeof conf.url === 'string' && conf.url.startsWith('http');
        const isStdio = typeof conf.command === 'string' && Boolean(conf.command);
        if (!isHttp && !isStdio) return;
        const conn = isHttp ? new McpHttpConnection(name, conf) : new McpConnection(name, conf);
        this.connections.set(name, conn);
        try {
          await conn.start();
          console.log(`MCP: connected to "${name}" (${conn.tools.length} tool(s))`);
        } catch (err) {
          console.error(`MCP: "${name}" not available: ${err?.message || err}`);
        }
      })
    );
    this.rebuild();
    return this;
  }

  rebuild() {
    this.definitions = [];
    for (const conn of this.connections.values()) {
      if (conn.status !== 'ready') continue;
      for (const tool of conn.tools) {
        const fullName = `mcp__${conn.name.replace(/[^A-Za-z0-9_]/g, '_')}__${String(tool.name || '').replace(/[^A-Za-z0-9_]/g, '_')}`;
        conn.toolNames = conn.toolNames || new Map();
        conn.toolNames.set(fullName, tool.name);
        const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} };
        this.definitions.push({
          type: 'function',
          function: {
            name: fullName,
            description: `[MCP ${conn.name}] ${tool.description || tool.name || ''}`.slice(0, 900),
            parameters: { ...schema, type: 'object', properties: schema.properties || {} },
          },
        });
      }
    }
  }

  status() {
    return [...this.connections.entries()].map(([name, conn]) => ({
      name,
      status: conn.status,
      tools: conn.status === 'ready' ? conn.tools.length : 0,
      error: conn.error || '',
    }));
  }

  async execute(fullName, args) {
    for (const conn of this.connections.values()) {
      if (conn.status !== 'ready' || !conn.toolNames || !conn.toolNames.has(fullName)) continue;
      return conn.callTool(conn.toolNames.get(fullName), args);
    }
    throw new Error(`Unknown MCP tool: ${fullName}`);
  }

  stopAll() {
    for (const conn of this.connections.values()) conn.stop();
  }
}
