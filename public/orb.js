// Multicolor mesh sphere for thinking mode, like the Manus orb: a fast
// spinning wireframe mesh over a purple / green / yellow energy ball.
function drawMeshOrb(canvas, t) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.min(w, h) * 0.36;
  ctx.clearRect(0, 0, w, h);

  // Multicolor halo.
  const glow = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, R * 1.9);
  glow.addColorStop(0, `hsla(${(t * 120) % 360}, 95%, 62%, 0.5)`);
  glow.addColorStop(0.45, `hsla(${(t * 120 + 90) % 360}, 95%, 58%, 0.22)`);
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();

  // Energy ball inside: fast mixing purple, green and yellow blobs.
  ctx.fillStyle = '#120a24';
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  const palette = [282, 145, 55];
  for (let i = 0; i < 6; i += 1) {
    const a = t * (1.7 + i * 0.22) + i * 1.05;
    const bx = cx + Math.cos(a) * R * (0.34 + 0.16 * Math.sin(t + i));
    const by = cy + Math.sin(a * 1.25) * R * (0.34 + 0.12 * Math.cos(t * 0.8 + i));
    const hue = palette[i % 3];
    const blob = ctx.createRadialGradient(bx, by, 0, bx, by, R * 0.72);
    blob.addColorStop(0, `hsla(${hue}, 100%, 62%, 0.85)`);
    blob.addColorStop(0.55, `hsla(${hue}, 100%, 55%, 0.35)`);
    blob.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = blob;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  }

  // Wireframe mesh: latitude rings and longitude meridians, turning in 3D.
  const ay = t * 1.55;
  const ax = t * 0.95 - 0.35;
  const cosY = Math.cos(ay);
  const sinY = Math.sin(ay);
  const cosX = Math.cos(ax);
  const sinX = Math.sin(ax);
  const project = (lon, lat) => {
    const x0 = Math.cos(lat) * Math.sin(lon);
    const y0 = Math.sin(lat);
    const z0 = Math.cos(lat) * Math.cos(lon);
    const x1 = x0 * cosY + z0 * sinY;
    const z1 = -x0 * sinY + z0 * cosY;
    const y2 = y0 * cosX - z1 * sinX;
    const z2 = y0 * sinX + z1 * cosX;
    return { x: cx + x1 * R, y: cy - y2 * R, z: z2 };
  };
  const hueAt = (lon, lat) => {
    const f = (t * 0.55 + lon / (Math.PI * 2) + lat * 0.28) % 1;
    const s = ((f % 1) + 1) % 1;
    if (s < 0.34) return 288 + (s / 0.34) * 28;
    if (s < 0.67) return 120 + ((s - 0.34) / 0.33) * 38;
    return 48 + ((s - 0.67) / 0.33) * 14;
  };
  const drawLine = (a, b) => {
    const z = (a.z + b.z) / 2;
    const front = Math.max(0, z);
    const alpha = 0.14 + 0.72 * front;
    const hue = hueAt((a.lon + b.lon) / 2, (a.lat + b.lat) / 2);
    ctx.strokeStyle = `hsla(${hue}, 100%, ${58 + 18 * front}%, ${alpha})`;
    ctx.lineWidth = Math.max(0.9, (1.1 + 2.3 * front) * (R / 69));
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    if (front > 0.55) {
      ctx.fillStyle = `hsla(${hue}, 100%, 78%, ${0.25 + 0.6 * (front - 0.55)})`;
      ctx.beginPath();
      ctx.arc(a.x, a.y, Math.max(1, R * 0.024 * (0.6 + front)), 0, Math.PI * 2);
      ctx.fill();
    }
  };

  ctx.lineCap = 'round';
  const SEG = 28;
  for (let ring = -2; ring <= 2; ring += 1) {
    const lat = (ring * Math.PI) / 6.2;
    let prev = null;
    for (let i = 0; i <= SEG; i += 1) {
      const lon = (i / SEG) * Math.PI * 2;
      const p = project(lon, lat);
      p.lon = lon;
      p.lat = lat;
      if (prev) drawLine(prev, p);
      prev = p;
    }
  }
  for (let m = 0; m < 10; m += 1) {
    const lon = (m / 10) * Math.PI * 2;
    let prev = null;
    for (let i = 0; i <= SEG; i += 1) {
      const lat = -Math.PI / 2 + (i / SEG) * Math.PI;
      const p = project(lon, lat);
      p.lon = lon;
      p.lat = lat;
      if (prev) drawLine(prev, p);
      prev = p;
    }
  }

  // Glass shine.
  const shine = ctx.createRadialGradient(cx - R * 0.38, cy - R * 0.42, 0, cx - R * 0.38, cy - R * 0.42, R * 0.55);
  shine.addColorStop(0, 'rgba(255, 255, 255, 0.8)');
  shine.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = shine;
  ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
  ctx.restore();

  // Multicolor rim.
  const rim = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
  rim.addColorStop(0, `hsla(${(t * 130 + 140) % 360}, 100%, 68%, 0.85)`);
  rim.addColorStop(0.5, `hsla(${(t * 130 + 290) % 360}, 100%, 68%, 0.85)`);
  rim.addColorStop(1, `hsla(${(t * 130 + 55) % 360}, 100%, 68%, 0.85)`);
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1.4, R * 0.03);
  ctx.strokeStyle = rim;
  ctx.stroke();
}
