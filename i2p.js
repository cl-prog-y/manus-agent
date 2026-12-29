// I2P anonymous network status module.
// Requires i2pd daemon running (https://i2p.net/installing/i2pd).
// Status API: http://127.0.0.1:7657
// CLI: i2pd command or i2pdctl

export async function getI2PStatus() {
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