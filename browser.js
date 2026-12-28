// Real headless browser control (Edge/Chrome) through the Chrome DevTools
// Protocol. Zero dependencies: uses Node's built-in fetch and WebSocket.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findBrowser() {
  const env = process.env.BROWSER_PATH;
  if (env) {
    try {
      if (fs.existsSync(env)) return env;
    } catch {
      // Ignore.
    }
  }
  const candidates = [];
  if (process.platform === 'win32') {
    for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
      if (!base) continue;
      candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) return file;
    } catch {
      // Ignore bad paths.
    }
  }
  return '';
}

class BrowserSession {
  constructor() {
    this.child = null;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.sessionId = '';
    this.targetId = '';
    this.profile = '';
  }

  async ensure() {
    if (this.ws && this.child && this.child.exitCode === null) return;
    await this.start();
  }

  async start() {
    if (typeof WebSocket !== 'function') {
      throw new Error('This Node version has no WebSocket. Use Node 22 or newer for the browser tool.');
    }
    const exe = findBrowser();
    if (!exe) {
      throw new Error('No Chrome or Edge browser was found on this computer. Set BROWSER_PATH to the browser .exe file.');
    }
    const port = 9300 + Math.floor(Math.random() * 300);
    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'manus-browser-'));
    const child = spawn(
      exe,
      [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${this.profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        '--disable-extensions',
        '--mute-audio',
        '--window-size=1280,800',
        'about:blank',
      ],
      { stdio: 'ignore', windowsHide: true }
    );
    this.child = child;

    let version = null;
    for (let i = 0; i < 60; i += 1) {
      if (child.exitCode !== null) break;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          version = await res.json();
          break;
        }
      } catch {
        // Not ready yet.
      }
      await sleep(250);
    }
    if (!version || !version.webSocketDebuggerUrl) {
      try {
        child.kill();
      } catch {
        // Ignore.
      }
      throw new Error('Could not start the headless browser.');
    }

    await this.connect(version.webSocketDebuggerUrl);
    const target = await this.send('Target.createTarget', { url: 'about:blank' });
    this.targetId = target.targetId;
    const attached = await this.send('Target.attachToTarget', { targetId: this.targetId, flatten: true });
    this.sessionId = attached.sessionId;
    await this.cmd('Page.enable', {});
    await this.cmd('Runtime.enable', {});
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('Could not connect to the browser.'));
      ws.onmessage = (event) => {
        let msg;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || 'Browser error'));
          else p.resolve(msg.result);
        }
      };
      ws.onclose = () => {
        this.ws = null;
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('The browser closed.'));
        }
        this.pending.clear();
      };
    });
  }

  send(method, params = {}, sessionId = '') {
    return new Promise((resolve, reject) => {
      if (!this.ws) {
        reject(new Error('The browser is not started.'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The browser did not answer ${method} in time.`));
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  cmd(method, params = {}) {
    return this.send(method, params, this.sessionId);
  }

  async pageText() {
    const r = await this.cmd('Runtime.evaluate', {
      expression:
        'JSON.stringify({ title: document.title, url: location.href, text: document.body ? document.body.innerText : "" })',
      returnByValue: true,
    });
    let info = {};
    try {
      info = JSON.parse(r?.result?.value || '{}');
    } catch {
      info = {};
    }
    return { title: info.title || '', url: info.url || '', text: String(info.text || '').trim() };
  }

  async open(url) {
    await this.ensure();
    const r = await this.cmd('Page.navigate', { url });
    if (r?.errorText) throw new Error(`Could not open ${url}: ${r.errorText}`);
    await sleep(1800);
    try {
      await this.cmd('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
    } catch {
      // Ignore.
    }
    await sleep(600);
    const info = await this.pageText();
    const head = `Title: ${info.title}\nURL: ${info.url}\n\n`;
    return head + (info.text || '(the page has no visible text)');
  }

  async script(code) {
    await this.ensure();
    const r = await this.cmd('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
    if (r?.exceptionDetails) {
      const desc = r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Script error';
      throw new Error(desc.split('\n')[0].slice(0, 300));
    }
    const value = r?.result?.value;
    if (typeof value === 'string') return value;
    const json = JSON.stringify(value ?? null);
    return json ?? 'undefined';
  }

  async screenshot(file) {
    await this.ensure();
    const r = await this.cmd('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(r.data, 'base64');
    fs.writeFileSync(file, buf);
    return buf.length;
  }

  stop() {
    try {
      this.ws?.close();
    } catch {
      // Ignore.
    }
    try {
      this.child?.kill();
    } catch {
      // Ignore.
    }
    this.ws = null;
    this.child = null;
    this.sessionId = '';
    if (this.profile) {
      setTimeout(() => {
        try {
          fs.rmSync(this.profile, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors.
        }
      }, 1500);
    }
  }
}

let current = null;

export function getBrowser() {
  if (!current) current = new BrowserSession();
  return current;
}

export async function closeBrowser() {
  if (current) {
    current.stop();
    current = null;
  }
}

export function browserInfo() {
  const exe = findBrowser();
  return { available: Boolean(exe), path: exe };
}
