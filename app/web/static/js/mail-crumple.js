// Лист письма превращается в скомканную бумагу. Треугольники сетки несут
// фактуру настоящего письма: текст деформируется вместе со сгибами.
'use strict';

import { motionAtLeast } from './core.js';

const clamp = (value) => Math.max(0, Math.min(1, value));
const smooth = (value) => { const t = clamp(value); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;

function paperTexture(paper, bounds) {
  const texture = document.createElement('canvas');
  const scale = Math.min(2, window.devicePixelRatio || 1);
  texture.width = Math.ceil(bounds.width * scale);
  texture.height = Math.ceil(bounds.height * scale);
  const ctx = texture.getContext('2d');
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.fillStyle = getComputedStyle(paper).backgroundColor;
  ctx.beginPath();
  ctx.roundRect(0, 0, bounds.width, bounds.height, Math.min(18, bounds.height / 2));
  ctx.fill();
  ctx.clip();
  const walker = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const style = getComputedStyle(node.parentElement);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    ctx.textBaseline = 'middle';
    // Range учитывает фактические переносы, шрифты и положение текста на экране.
    for (const word of node.textContent.matchAll(/\S+/gu)) {
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      const rect = range.getBoundingClientRect();
      if (rect.bottom < bounds.top || rect.top > bounds.bottom || !rect.width) continue;
      ctx.fillText(word[0], rect.left - bounds.left, rect.top - bounds.top + rect.height / 2, rect.width);
    }
  }
  return texture;
}

// Неровная сетка: разные размеры граней и фиксированные складки, чтобы
// рисунок не мерцал от кадра к кадру.
function mesh(width, height) {
  const columns = 12;
  const rows = 12;
  const points = [];
  const faces = [];
  const noise = (x, y) => Math.sin(x * 127.1 + y * 311.7) * 43758.5453 % 1;
  for (let y = 0; y <= rows; y++) {
    for (let x = 0; x <= columns; x++) {
      const u = (x + (x && x < columns ? noise(x, y) * .32 : 0)) / columns;
      const v = (y + (y && y < rows ? noise(y, x + 23) * .32 : 0)) / rows;
      points.push({ u, v, x: u * width, y: v * height, fold: noise(x + 5, y + 7) });
    }
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const a = y * (columns + 1) + x;
      const b = a + 1;
      const c = a + columns + 1;
      const d = c + 1;
      faces.push([a, b, c], [b, d, c]);
    }
  }
  return { points, faces };
}

// Аффинное отображение фрагмента фактуры на деформированный треугольник.
function paintFace(ctx, texture, source, target, shade) {
  const [a, b, c] = source;
  const [p, q, r] = target;
  const ux = b.x - a.x, uy = b.y - a.y;
  const vx = c.x - a.x, vy = c.y - a.y;
  const det = ux * vy - uy * vx;
  const mx = ((q.x - p.x) * vy - (r.x - p.x) * uy) / det;
  const my = ((q.y - p.y) * vy - (r.y - p.y) * uy) / det;
  const nx = ((r.x - p.x) * ux - (q.x - p.x) * vx) / det;
  const ny = ((r.y - p.y) * ux - (q.y - p.y) * vx) / det;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(p.x, p.y);
  ctx.lineTo(q.x, q.y);
  ctx.lineTo(r.x, r.y);
  ctx.closePath();
  ctx.clip();
  ctx.transform(mx, my, nx, ny, p.x - mx * a.x - nx * a.y, p.y - my * a.x - ny * a.y);
  ctx.drawImage(texture, 0, 0);
  ctx.restore();
  // Тени граней зависят от глубины и направления их нормалей.
  if (Math.abs(shade) < .005) return;
  ctx.save();
  ctx.globalAlpha *= Math.abs(shade);
  ctx.fillStyle = shade > 0 ? '#fff' : '#000';
  ctx.fill();
  ctx.restore();
}

export async function crumpleLetter(paper, button) {
  if (!paper || !paper.isConnected || !motionAtLeast(50) || !window.CanvasRenderingContext2D) return;
  const rect = paper.getBoundingClientRect();
  const screen = paper.closest('.screen');
  const head = screen?.querySelector('.screen-head')?.getBoundingClientRect();
  const destination = button.getBoundingClientRect();
  const top = Math.max(rect.top, head?.bottom || 0);
  const bottom = Math.min(rect.bottom, destination.top, window.innerHeight);
  const bounds = { left: rect.left, top, bottom, width: rect.width, height: bottom - top };
  if (bounds.height < 32 || bounds.width < 32) return;
  const texture = paperTexture(paper, bounds);
  if (!texture) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'mail-crumple-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const viewportWidth = window.innerWidth, viewportHeight = window.innerHeight;
  canvas.width = Math.ceil(viewportWidth * dpr);
  canvas.height = Math.ceil(viewportHeight * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { points, faces } = mesh(texture.width, texture.height);
  const centerX = bounds.left + bounds.width / 2;
  const centerY = bounds.top + bounds.height / 2;
  const size = Math.min(bounds.width, bounds.height, 340);
  const radius = Math.max(18, size * .26);
  const endX = destination.left + destination.width / 2;
  const endY = Math.min(viewportHeight - 15, destination.top + destination.height / 2);
  const start = performance.now();
  const duration = 1250;
  let frame = 0;
  let deadline = 0;
  const previousVisibility = paper.style.visibility;
  document.body.append(canvas);
  paper.style.visibility = 'hidden';
  try {
    await new Promise((resolve, reject) => {
      const draw = (now) => {
        try {
          if (!paper.isConnected || !screen?.isConnected || now - start >= duration) { resolve(); return; }
          const t = (now - start) / duration;
          const fold = smooth(t / .62);
          const drop = clamp((t - .61) / .39);
          const shrink = 1 - .93 * drop * drop;
          const rotation = (fold * .55 + drop * 2.1);
          const cos = Math.cos(rotation), sin = Math.sin(rotation);
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, viewportWidth, viewportHeight);
          ctx.globalAlpha = 1 - smooth((drop - .78) / .22);
          const projected = points.map((point) => {
            const x = point.u * 2 - 1, y = point.v * 2 - 1;
            const distance = Math.hypot(x, y);
            const angle = distance * Math.PI * .83;
            const radial = distance ? Math.sin(angle) / distance : 0;
            const wrinkle = 1 + point.fold * .22;
            const bx = radius * x * radial * wrinkle;
            const by = radius * y * radial * wrinkle;
            const z = radius * Math.cos(angle) * wrinkle * fold;
            const px = mix(x * bounds.width / 2, bx, fold);
            const py = mix(y * bounds.height / 2, by, fold);
            return {
              x: mix(centerX, endX, drop * drop) + (px * cos - py * sin) * shrink,
              y: mix(centerY, endY, drop * drop) + (px * sin + py * cos) * shrink,
              z,
            };
          });
          const sorted = faces.map((face) => ({ face, z: face.reduce((sum, i) => sum + projected[i].z, 0) }))
            .sort((a, b) => a.z - b.z);
          for (const { face } of sorted) {
            const target = face.map((i) => projected[i]);
            const [a, b, c] = target;
            const dx = (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y);
            const dy = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
            const dz = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
            const norm = Math.hypot(dx, dy, dz) || 1;
            const shade = fold * Math.max(-.55, Math.min(.38, (-dx * .45 - dy * .65 + Math.abs(dz) * .25) / norm));
            paintFace(ctx, texture, face.map((i) => points[i]), target, shade);
          }
          frame = requestAnimationFrame(draw);
        } catch (error) { reject(error); }
      };
      frame = requestAnimationFrame(draw);
      deadline = setTimeout(resolve, duration + 100);
    });
    return true;
  } finally {
    cancelAnimationFrame(frame);
    clearTimeout(deadline);
    canvas.remove();
    paper.style.visibility = previousVisibility;
  }
}
