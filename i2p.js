// I2P anonymous network status module.
// Requires i2pd daemon running (https://i2p.net/installing/i2pd).
// Status API: http://127.0.0.1:7657
// CLI: i2pd command or i2pdctl

import { exec } from 'node:child_process';

let i2pdStarted = false;
let i2pdStarting = false;

/** Start i2pd daemon if not already running. */
export async function ensureI2PRunning() {
  if (i2pdStarted || i2pdStarting) return;
  i2pdStarting = true;
  try {
    // First check if i2pd is already running
    const checkRes = await fetch('http://127.0.0.1:7657/getnetstatus?filter=clients', { timeoutMs: 2000 });
    if (checkRes.ok) {
      i2pdStarted = true;
      i2pdStarting = false;
      return;
    }
  } catch {
    // i2pd not running, need to start it
  }

  // Try to start i2pd
  return new Promise((resolve) => {
    exec('i2pd --datadir /var/lib/i2pd --config /etc/i2pd/i2pd.cfg > /var/log/i2pd.log 2>&1 &', (err) => {
      if (err) {
        console.log('i2pd start attempt:', err?.message || err);
      } else {
        console.log('i2pd daemon starting...');
      }
      // Wait a bit for i2pd to start
      setTimeout(() => {
        i2pdStarted = true;
        i2pdStarting = false;
        resolve();
      }, 3000);
    });
  });
}

export async function getI2PStatus() {
  // Ensure i2pd is running on first request
  await ensureI2PRunning();

  try {
    const res = await fetch('http://127.0.0.1:7657/getnetstatus?filter=clients', { timeoutMs: 5000 });
    if (res.ok) {
      const data = await res.json();
      const clients = data.clients?.length || 0;
      return { enabled: true, clients, note: 'i2p status checked' };
    }
    return { enabled: false, clients: 0, note: 'i2p not reachable' };
  } catch {
    return { enabled: false, clients: 0, note: 'i2p not running' };
  }
}