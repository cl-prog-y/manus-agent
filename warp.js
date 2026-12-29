// Cloudflare WARP proxy control for the chat server.
// Same idea as D:\opencode-bypass: renew the WARP identity, switch to the
// MASQUE proxy mode on a local port, connect, verify traffic goes through
// WARP, then send the AI API requests through that local proxy.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';

const PROXY_URL = new URL(process.env.WARP_PROXY || 'http://127.0.0.1:40000');
const PROXY_HOST = PROXY_URL.hostname;
const PROXY_PORT = Number(PROXY_URL.port) || 80;
const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';

export const WARP_PROXY = `${PROXY_HOST}:${PROXY_PORT}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Check if passwordless sudo is available. */
export function hasPasswordlessSudo() {
  return new Promise((resolve) => {
    execFile('sudo', ['-n', 'true'], { timeout: 5000, windowsHide: false }, (err) => {
      resolve(!err);
    });
  });
}

/** Find the warp-cli binary path. */
export function findWarpCli() {
  const env = process.env;
  const candidates = [];
  // Windows candidates (ProgramFiles, ProgramFiles(x86), LOCALAPPDATA, PATH).
  for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]) {
    if (!base) continue;
    candidates.push(path.join(base, 'Cloudflare', 'Cloudflare WARP', 'warp-cli.exe'));
  }
  if (env.LOCALAPPDATA) {
    candidates.push(path.join(env.LOCALAPPDATA, 'Programs', 'Cloudflare', 'Cloudflare WARP', 'warp-cli.exe'));
  }
  for (const dir of (env.PATH || env.Path || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, 'warp-cli.exe'));
  }
  // Linux (including WSL): warp-cli in PATH, common locations, or extracted.
  if (env.PATH) {
    for (const dir of env.PATH.split(path.delimiter)) {
      if (dir) candidates.push(path.join(dir, 'warp-cli'));
    }
    candidates.push('/usr/local/bin/warp-cli');
    candidates.push('/usr/bin/warp-cli');
    candidates.push('/snap/bin/warp-cli');
  }
  const home = process.env.HOME || '.';
  const localDir = path.join(home, '.local', 'cloudflare-warp');
  candidates.push(path.join(localDir, 'bin', 'warp-cli'));
  candidates.push(path.join(localDir, 'usr', 'bin', 'warp-cli'));
  candidates.push(path.join(localDir, 'usr', 'local', 'bin', 'warp-cli'));

  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) return file;
    } catch {
      // Ignore bad PATH entries.
    }
  }
  return '';
}

function runWarp(cli, args, timeoutMs = 60_000) {
  return new Promise((resolve) => {
    execFile(
      cli,
      ['--accept-tos', ...args],
      { timeout: timeoutMs, windowsHide: false },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
        resolve({ ok: code === 0, code, output: `${stdout || ''}${stderr || ''}` });
      }
    );
  });
}

/** Get WARP status. */
export async function getWarpStatus() {
  const cli = findWarpCli();
  if (!cli) {
    return {
      available: false,
      connected: false,
      cli: '',
      message: 'Cloudflare WARP is not installed on this computer.',
    };
  }
  const res = await runWarp(cli, ['status'], 15_000);
  const connected = /Status update:\s*Connected/i.test(res.output);
  return { available: true, connected, cli, message: res.output.trim().slice(0, 300) };
}

// Download the WARP installer from Cloudflare and run it with a UAC prompt.
/** Install WARP. */
export async function installWarp() {
  if (findWarpCli()) return { already: true };

  if (process.platform === 'win32') {
    // Windows: download MSI and install with UAC prompt
    const url = 'https://downloads.cloudflareclient.com/v1/download/windows/ga';
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(900_000) });
    if (!res.ok) throw new Error(`Could not download the WARP installer (status ${res.status}).`);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length < 5_000_000) throw new Error('The WARP installer download was not valid.');

    const tempDir = process.env.TEMP || process.env.LOCALAPPDATA || '.';
    const msi = path.join(tempDir, 'Cloudflare_WARP.msi');
    fs.writeFileSync(msi, data);

    try {
      await new Promise((resolve, reject) => {
        const ps = [
          `$p = Start-Process -FilePath msiexec.exe -ArgumentList '/i "${msi}" /qn /norestart' -Verb RunAs -Wait -PassThru`,
          'exit $p.ExitCode',
        ].join('; ');
        execFile(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
          { timeout: 900_000, windowsHide: false },
          (err, stdout, stderr) => {
            if (err) {
              const exitCode = typeof err.code === 'number' ? err.code : -1;
              reject(new Error(`WARP installation failed (exit ${exitCode}). Approve the admin prompt and try again.`));
              return;
            }
            resolve(`${stdout || ''}${stderr || ''}`);
          }
        );
      });
    } finally {
      try {
        fs.unlinkSync(msi);
      } catch {
        // Ignore cleanup errors.
      }
    }

    for (let i = 0; i < 20; i += 1) {
      if (findWarpCli()) return { installed: true };
      await sleep(1000);
    }
    throw new Error('WARP installed, but warp-cli.exe was not found. Restart the computer and try again.');
  } else if (process.platform === 'linux') {
    // Linux: prefer apt-get with sudo when passwordless sudo is available.
    const sudoOk = await hasPasswordlessSudo();
    if (sudoOk) {
      const installCmd = [
        'curl -fsSL https://pkg.cloudflareclient.com/pubkey.gpg | sudo gpg --yes --dearmor --output /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg',
        'echo "deb [signed-by=/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg] https://pkg.cloudflareclient.com/ $(lsb_release -cs) main" | sudo tee /etc/apt/sources.list.d/cloudflare-client.list',
        'sudo apt-get update -qq',
        'sudo apt-get install -y cloudflare-warp',
      ].join(' && ');

      await new Promise((resolve, reject) => {
        execFile(
          'bash',
          ['-c', installCmd],
          { timeout: 900_000, windowsHide: false },
          (err, stdout, stderr) => {
            if (err) {
              const exitCode = typeof err.code === 'number' ? err.code : -1;
              reject(new Error(`WARP installation failed (exit ${exitCode}). ${stderr || err.message}. Make sure you have sudo access.`));
              return;
            }
            resolve(`${stdout || ''}${stderr || ''}`);
          }
        );
      });

      for (let i = 0; i < 20; i += 1) {
        if (findWarpCli()) return { installed: true, method: 'apt' };
        await sleep(1000);
      }
      throw new Error('WARP installed, but warp-cli was not found. Run "warp-cli --version" in a terminal to check.');
    }

    // Non-sudo fallback: download the .deb from Cloudflare's repo and extract it
    // into a user-local directory. The daemon still needs root to run, but the CLI
    // binary becomes available for detection and manual use.
    try {
      // Fetch the Packages file to find the exact .deb filename (includes version).
      const codename = 'noble';
      const pkgUrl = `https://pkg.cloudflareclient.com/dists/${codename}/main/binary-amd64/Packages`;
      const packagesText = await new Promise((resolve, reject) => {
        https.get(pkgUrl, { timeout: 15_000 }, (res) => {
          let body = '';
          res.on('data', (c) => { body += c; });
          res.on('end', () => resolve(body));
        }).on('error', reject);
      });
      // Find the .deb filename for cloudflare-warp.
      let filename = '';
      for (const line of packagesText.split('\n')) {
        if (line.startsWith('Filename:') && line.includes('cloudflare-warp')) {
          filename = line.slice(9).trim();
          break;
        }
      }
      if (!filename) throw new Error('Could not find a WARP package in the Cloudflare repository.');
      const debUrl = `https://pkg.cloudflareclient.com/${filename}`;
      const res = await fetch(debUrl, { redirect: 'follow', signal: AbortSignal.timeout(900_000) });
      if (!res.ok) throw new Error(`Could not download the WARP package (status ${res.status}).`);
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length < 5_000_000) throw new Error('The WARP package download was not valid.');
      const dir = path.join(process.env.HOME || '.', '.local', 'cloudflare-warp');
      fs.mkdirSync(dir, { recursive: true });
      const debPath = path.join(dir, 'cloudflare-warp.deb');
      fs.writeFileSync(debPath, data);
      await new Promise((resolve, reject) => {
        execFile('dpkg-deb', ['-x', debPath, dir], { timeout: 300_000, windowsHide: false }, (err, stdout, stderr) => {
          if (err) {
            reject(new Error(`Could not extract the WARP package: ${stderr || err.message}`));
            return;
          }
          resolve(`${stdout || ''}${stderr || ''}`);
        });
      });
      try { fs.unlinkSync(debPath); } catch { /* ignore */ }
      for (let i = 0; i < 10; i += 1) {
        if (findWarpCli()) return { installed: true, method: 'extract', local: true, note: 'Extracted without sudo. The WARP daemon still needs root to run; start it with sudo or install via apt for full functionality.' };
        await sleep(500);
      }
      throw new Error('WARP package extracted, but warp-cli was not found inside it.');
    } catch (fallbackErr) {
      const err = new Error(
        `WARP is not installed and sudo is not available (passwordless). ` +
        `Install it manually with: sudo apt-get install -y cloudflare-warp  (after adding the Cloudflare repo). ` +
        `See https://developers.cloudflare.com/cloudflare-one/connections/connect-devices/warp/download-warp/. ` +
        `Fallback error: ${fallbackErr?.message || fallbackErr}`
      );
      err.status = 400;
      throw err;
    }
  } else {
    throw new Error('Cloudflare WARP can only be installed on Windows or Linux.');
  }
}

/** Connect WARP. */
export async function connectWarp() {
  const cli = findWarpCli();
  if (!cli) {
    const err = new Error(
      'Cloudflare WARP is not installed on this computer. Install it from https://1.1.1.1/ and try again.'
    );
    err.status = 400;
    throw err;
  }

  const log = [];
  const step = async (args, timeoutMs = 30_000) => {
    const r = await runWarp(cli, args, timeoutMs);
    log.push(`warp-cli ${args.join(' ')} -> ${r.ok ? 'ok' : `code ${r.code}`}`);
    return r;
  };

  // 1. Renew the WARP identity to get a new egress IP.
  await step(['disconnect'], 20_000);
  await step(['registration', 'delete'], 20_000);
  await sleep(2000);
  let reg = await step(['registration', 'new'], 30_000);
  if (!reg.ok) {
    await sleep(5000);
    reg = await step(['registration', 'new'], 30_000);
  }

  // 2. Local MASQUE proxy on PROXY_PORT.
  await step(['tunnel', 'protocol', 'set', 'MASQUE'], 15_000);
  await step(['mode', 'proxy'], 15_000);
  await step(['proxy', 'port', String(PROXY_PORT)], 15_000);
  await step(['connect'], 20_000);

  // 3. Wait for the tunnel.
  let connected = false;
  for (let i = 0; i < 25; i += 1) {
    const st = await runWarp(cli, ['status'], 10_000);
    if (/Status update:\s*Connected/i.test(st.output)) {
      connected = true;
      break;
    }
    await sleep(1000);
  }
  if (!connected) {
    const err = new Error('WARP did not connect in time. Try: warp-cli --accept-tos connect');
    err.log = log;
    throw err;
  }

  // 4. Check that traffic really goes through WARP.
  let ip = '';
  let warpOn = false;
  let lastError = '';
  // The proxy can take a while to pass traffic after connect, so keep trying.
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetchViaProxy(TRACE_URL, { timeoutMs: 8_000 });
      if (res.status === 200 && /^warp=on$/m.test(res.text)) {
        warpOn = true;
        ip = (res.text.match(/^ip=(.+)$/m) || [])[1]?.trim() || '';
        break;
      }
      lastError = `trace status ${res.status}${res.status === 200 ? ', warp=off' : ''}`;
    } catch (err) {
      lastError = err?.message || String(err);
    }
    await sleep(1500);
  }
  if (!warpOn) {
    const err = new Error(
      `WARP is connected, but traffic does not go through the proxy (${lastError || 'warp=off'}).`
    );
    err.log = log;
    throw err;
  }

  return { ip, log };
}

/** Disconnect WARP. */
export async function disconnectWarp() {
  const cli = findWarpCli();
  if (!cli) return { ok: false };
  const res = await runWarp(cli, ['disconnect'], 15_000);
  return { ok: res.ok };
}

// Open an HTTP CONNECT tunnel through the local WARP proxy.
// Note: send the CONNECT request by hand, like curl does. Node's http client adds
// "Connection: keep-alive", and the WARP proxy then passes the tunnel traffic
// directly instead of through WARP (trace shows warp=off).
function openTunnel(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: PROXY_HOST, port: PROXY_PORT });
    let buf = '';
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };

    const timer = setTimeout(() => fail(new Error('The WARP proxy timed out.')), timeoutMs);

    const onData = (chunk) => {
      buf += chunk.toString('latin1');
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) {
        if (buf.length > 65_536) fail(new Error('The WARP proxy sent a bad reply.'));
        return;
      }
      const statusLine = buf.slice(0, idx).split('\r\n')[0];
      const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(statusLine);
      if (!match || match[1] !== '200') {
        fail(new Error(`The WARP proxy refused the tunnel (status ${match ? match[1] : 'unknown'}).`));
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      const rest = buf.slice(idx + 4);
      if (rest) socket.unshift(Buffer.from(rest, 'latin1'));
      resolve(socket);
    };

    const onError = (err) => fail(err);
    const onClose = () => fail(new Error('The WARP proxy closed the connection.'));

    socket.on('connect', () => {
      socket.write(
        `CONNECT ${host}:${port} HTTP/1.1\r\n` +
          `Host: ${host}:${port}\r\n` +
          'Proxy-Connection: Keep-Alive\r\n' +
          'User-Agent: curl/8.22.0\r\n\r\n'
      );
    });
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

// HTTPS request through the WARP proxy. Resolves { status, text }.
/** Fetch via WARP proxy. */
export async function fetchViaProxy(url, { method = 'GET', headers = {}, body = null, timeoutMs = 120_000 } = {}) {
  const target = new URL(url);
  if (target.protocol !== 'https:') {
    throw new Error('The WARP proxy client only supports https URLs.');
  }
  const port = Number(target.port) || 443;
  const socket = await openTunnel(target.hostname, port, Math.min(timeoutMs, 20_000));
  const tlsSocket = tls.connect({ socket, servername: target.hostname });

  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      fn(value);
    };
    const abort = () => {
      const err = new Error('The WARP proxy request timed out.');
      err.name = 'AbortError';
      try {
        req?.destroy();
      } catch {
        // Ignore destroy errors.
      }
      tlsSocket.destroy();
      finish(reject, err);
    };
    // The https "timeout" option does not fire for a socket from createConnection,
    // so use our own timer.
    const watchdog = setTimeout(abort, timeoutMs);

    // Use createConnection without "agent: false": with agent: false, Node
    // ignores createConnection and connects directly, outside the proxy.
    req = https.request(
      {
        host: target.hostname,
        port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: {
          Host: target.host,
          ...headers,
          ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
        },
        createConnection: () => tlsSocket,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          finish(resolve, {
            status: res.statusCode || 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (err) => finish(reject, err));
      }
    );
    tlsSocket.on('error', (err) => finish(reject, err));
    req.on('error', (err) => finish(reject, err));
    if (body) req.write(body);
    req.end();
  });
}
