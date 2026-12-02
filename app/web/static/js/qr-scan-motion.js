import jsQR from './vendor/jsQR.js';

// DesignBookmark QR Scan. Coefficients are [stiffness, damping].
const trail = [190, 19], fade = [420, 32], pop = [520, 16];
const frame = [240, 20], row = [170, 21], reveal = [230, 24];
const clamp = (value, max = 1) => Math.min(max, Math.max(0, value));

export function animateQrRead(view, image, { location, version, cameraFrame }, fromCamera, onDone, codeSize) {
  const width = view.clientWidth, height = view.clientHeight;
  if (!width || !height) {
    onDone();
    return;
  }
  const canvas = document.createElement('canvas');
  const label = document.createElement('div');
  const tick = document.createElement('span');
  label.className = 'qr-read-result';
  label.setAttribute('aria-hidden', 'true');
  tick.textContent = '✓';
  label.append(tick, 'QR-код считан');
  canvas.className = 'qr-read-motion';
  canvas.setAttribute('aria-hidden', 'true');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    onDone();
    return;
  }
  view.replaceChildren(canvas, label);
  ctx.scale(dpr, dpr);
  const midX = width / 2, midY = height / 2;
  const size = version * 4 + 17;

  const { topLeftCorner: tl, topRightCorner: tr, bottomLeftCorner: bl, bottomRightCorner: br } = location;
  let codeX = midX, codeY = midY;
  if (fromCamera && cameraFrame) {
    const { width: sourceWidth, height: sourceHeight, left, top, cropWidth, cropHeight } = cameraFrame;
    const scale = Math.max(width / sourceWidth, height / sourceHeight);
    const x = (tl.x + tr.x + bl.x + br.x) / 4 * cropWidth / image.width + left;
    const y = (tl.y + tr.y + bl.y + br.y) / 4 * cropHeight / image.height + top;
    codeX += (x - sourceWidth / 2) * scale;
    codeY += (y - sourceHeight / 2) * scale;
  }
  const side = codeSize ?? Math.min(width, height) * .4;
  const pitch = side / size;
  const source = image.getContext('2d').getImageData(0, 0, image.width, image.height).data;
  const modules = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const u = (c + .5) / size, v = (r + .5) / size;
      const sx = Math.round((tl.x * (1 - u) + tr.x * u) * (1 - v) + (bl.x * (1 - u) + br.x * u) * v);
      const sy = Math.round((tl.y * (1 - u) + tr.y * u) * (1 - v) + (bl.y * (1 - u) + br.y * u) * v);
      const i = (sy * image.width + sx) * 4;
      if (sx >= 0 && sx < image.width && sy >= 0 && sy < image.height &&
          source[i] + source[i + 1] + source[i + 2] < 384) modules.push({ r, u, v });
    }
  }

  const values = [];
  const spring = (x, [k, d]) => {
    const value = { x, target: x, speed: 0, k, d };
    values.push(value);
    return value;
  };
  const bx = spring(midX, trail), by = spring(midY, trail);
  const bw = spring(100, frame), bh = spring(100, frame);
  const opacity = spring(.8, fade), bounce = spring(1.18, pop);
  const rows = Array.from({ length: size }, () => spring(0, row));
  const pill = spring(0, reveal), check = spring(0, pop);
  const pillWidth = label.offsetWidth;
  ctx.fillStyle = ctx.strokeStyle = getComputedStyle(canvas).color;
  ctx.lineWidth = 2.5;
  ctx.lineCap = ctx.lineJoin = 'round';
  let id, time = 0, last = performance.now();

  function render(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30) / 4;
    last = now;
    for (let i = 0; i < 4; i++) {
      time += dt;
      const elapsed = time - .45;
      bx.target = elapsed < 0 ? codeX : midX;
      by.target = elapsed < 0 ? codeY : midY;
      bw.target = elapsed < 0 ? side / 2 + 7 : pillWidth / 2;
      bh.target = elapsed < 0 ? bw.target : 30;
      opacity.target = elapsed > .5 ? 0 : 1;
      rows.forEach((value, i) => { value.target = Number(elapsed >= i * .6 / (size - 1)); });
      pill.target = Number(elapsed >= .42);
      check.target = Number(elapsed >= .85);
      for (const value of values) {
        value.speed += (-value.k * (value.x - value.target) - value.d * value.speed) * dt;
        value.x += value.speed * dt;
      }
    }

    ctx.clearRect(0, 0, width, height);
    for (const { r, u, v } of modules) {
      const p = clamp(rows[r].x, 1.05);
      const x = (codeX + (u - .5) * side) * (1 - p) + (midX + (u - .5) * (pillWidth - 44)) * p;
      const y = (codeY + (v - .5) * side) * (1 - p) + midY * p;
      const dot = pitch * .82 * (1 - .45 * clamp(p));
      ctx.globalAlpha = 1 - clamp((p - .72) / .28);
      ctx.fillRect(x - dot / 2, y - dot / 2, dot, dot);
    }
    ctx.globalAlpha = clamp(opacity.x);
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x = bx.x + sx * bw.x * bounce.x, y = by.x + sy * bh.x * bounce.x;
      ctx.moveTo(x, y - sy * 15);
      ctx.lineTo(x, y);
      ctx.lineTo(x - sx * 15, y);
    }
    ctx.stroke();
    label.style.clipPath = `inset(0 ${(1 - clamp(pill.x)) * 50}%)`;
    label.style.opacity = clamp(pill.x * 3);
    tick.style.transform = `scale(${clamp(check.x, 1.3)})`;
    if (!view.isConnected) return;
    if (time < 1.55) id = requestAnimationFrame(render);
    else onDone();
  }

  id = requestAnimationFrame(render);
  return () => cancelAnimationFrame(id);
}

export async function prepareLoginQr(view) {
  const img = view.querySelector('img');
  if (!img) return;
  await img.decode();
  if (!view.isConnected || !img.isConnected) return;
  const image = document.createElement('canvas');
  image.width = img.naturalWidth;
  image.height = img.naturalHeight;
  const ctx = image.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const match = jsQR(ctx.getImageData(0, 0, image.width, image.height).data, image.width, image.height);
  if (!match) return;
  const qrWidth = match.location.topRightCorner.x - match.location.topLeftCorner.x;
  const css = getComputedStyle(img);
  const contentWidth = img.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
  return (onDone) => animateQrRead(view, image, match, false, onDone, qrWidth * contentWidth / image.width);
}
