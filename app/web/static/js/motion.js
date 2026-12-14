// Общие анимации: вспышка новой оценки с конфетти, одометр среднего балла и
// перелёт элемента с одного экрана на другой. Всё молчит, если в системе
// включено «Уменьшить движение»; счётчики и перелёты — от 50% «Анимаций»,
// конфетти и волна от касания — от 75%.
'use strict';

import { isoToday, motionAtLeast, stillMotion } from './core.js';
import { showConfetti } from './appearance.js';
import { paintWinterConfetti, winterConfettiPart } from './winter-confetti.js';

export const reducedMotion = stillMotion;

/** Перекрасить страницу одним плавным перетеканием (тема, цвет акцента):
 *  без него шапка, панель и карточки менялись в разное время, и на миг
 *  светлая шапка висела над тёмной страницей. */
let repaint = null;
export function smoothRepaint(change) {
  if (!document.startViewTransition || !motionAtLeast(50)) {
    change();
    return;
  }
  // Переключили снова, пока страница ещё перетекает, — прошлое перетекание
  // сразу доводим до конца, а не наслаиваем второй снимок поверх первого.
  repaint?.skipTransition();
  const root = document.documentElement;
  // .repainting (app.css): пока идёт перетекание, живые переходы цвета и
  // праздничные анимации стоят — новый снимок сразу в итоговом виде, и
  // браузер не перерисовывает его каждый кадр. От этого и были подлагивания.
  const transition = document.startViewTransition(() => {
    root.classList.add('repainting');
    change();
  });
  repaint = transition;
  transition.finished.finally(() => {
    if (repaint !== transition) return;
    repaint = null;
    root.classList.remove('repainting');
  });
}

/* ─────────────────────────── Новые оценки ─────────────────────────── */

// Какие оценки человек уже видел — чтобы вспыхивали только свежие. since —
// день, с которого ведётся учёт: старые оценки при первом запуске не
// должны все разом «прийти».
const SEEN_KEY = 'ns-seen-marks';
const SEEN_MAX = 3000;
let seen = null;

function loadSeen() {
  if (seen) return seen;
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null');
    if (raw?.since && Array.isArray(raw.keys)) seen = { since: raw.since, keys: new Set(raw.keys) };
  } catch {
    /* хранилище недоступно или испорчено — начнём учёт заново */
  }
  if (!seen) {
    seen = { since: isoToday(), keys: new Set() };
    saveSeen();
  }
  return seen;
}

function saveSeen() {
  try {
    const keys = [...seen.keys].slice(-SEEN_MAX);
    localStorage.setItem(SEEN_KEY, JSON.stringify({ since: seen.since, keys }));
  } catch {
    /* без хранилища вспышка повторится после перезагрузки — не страшно */
  }
}

export function markKey(mark, subject, date) {
  return [subject, mark.date || date, mark.type || mark.title || '', mark.mark, mark.weight ?? ''].join('|');
}

/** Оценки, которых человек ещё не видел, — по ключам markKey. Сразу же
 *  запоминаются увиденными: вспыхнуть оценка должна один раз. */
export function takeFresh(entries) {
  const store = loadSeen();
  const fresh = new Set();
  for (const { key, date } of entries) {
    if (store.keys.has(key)) continue;
    store.keys.add(key);
    if (date >= store.since) fresh.add(key);
  }
  if (entries.length) saveSeen();
  return fresh;
}

/** Вспышка у новых оценок внутри root (.mark-box.is-fresh); у пятёрки —
 *  ещё и конфетти. Двойка появляется мягко, без праздника. */
export function playFresh(root) {
  // Одна и та же оценка видна и в сводке дня, и в карточке урока —
  // конфетти одно, из сводки.
  const summary = root.querySelector('.ds-mark .is-fresh');
  root.querySelectorAll('.mark-box.is-fresh').forEach((box, index) => {
    const value = (box.firstChild?.textContent || '').trim();
    const party = !summary || box.closest('.ds-mark');
    box.classList.add(/^[12]/.test(value) ? 'mark-soft' : 'mark-flash');
    box.style.animationDelay = `${120 + index * 90}ms`;
    if (value === '5' && party && showConfetti() && motionAtLeast(75)) setTimeout(() => confetti(box), 300 + index * 90);
  });
}

let canvas = null;
let parts = [];
let frame = 0;

function confetti(origin) {
  // A delayed burst can outlive the card or a change to the motion preferences.
  if (!origin.isConnected || document.hidden || !motionAtLeast(75) || !showConfetti()) return;
  const rect = origin.getBoundingClientRect();
  if (!rect.width) return;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'confetti';
    canvas.ariaHidden = 'true';
    document.body.append(canvas);
  }
  // Плотность не выше 1.5: на телефоне холст на весь экран в 3x тяжело
  // перерисовывать каждый кадр, а конфетти мелкие — разницы не видно.
  const ratio = Math.min(devicePixelRatio || 1, 1.5);
  canvas.width = innerWidth * ratio;
  canvas.height = innerHeight * ratio;
  const styles = getComputedStyle(document.documentElement);
  const colors = ['--g5', '--g4', '--primary', '--g3'].map((name) => styles.getPropertyValue(name).trim() || '#22a04b');
  // В Хеллоуин вместо бумажек летят тыквы, мыши и привидения — их меньше и они крупнее.
  const holiday = document.documentElement.dataset.holiday;
  const spooky = holiday === 'halloween';
  const winter = holiday === 'winter';
  const emoji = ['🎃', '🦇', '👻', '🍬'];
  for (let i = 0; i < (spooky ? 14 : winter ? 24 : 30); i += 1) {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
    const speed = 3 + Math.random() * 4;
    parts.push({
      x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
      vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
      turn: Math.random() * 6, spin: (Math.random() - 0.5) * 0.4,
      w: 4 + Math.random() * 4, h: 2 + Math.random() * 3, color: colors[i % colors.length], life: 1,
      emoji: spooky ? emoji[i % emoji.length] : '', size: 14 + Math.random() * 8,
      ...(winter ? winterConfettiPart(i, styles) : {}),
    });
  }
  if (!frame) frame = requestAnimationFrame(drawConfetti);
}

function drawConfetti() {
  const ctx = canvas.getContext('2d');
  const ratio = Math.min(devicePixelRatio || 1, 1.5);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  parts = document.hidden ? [] : parts.filter((p) => p.life > 0);
  for (const p of parts) {
    p.vy += p.winter ? 0.10 : 0.18;
    p.vx *= p.winter ? 0.985 : 0.98;
    p.x += p.vx;
    p.y += p.vy;
    p.turn += p.spin * (p.winter ? 0.4 : 1);
    p.life -= p.winter ? 0.0105 : 0.014;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.5));
    ctx.translate(p.x * ratio, p.y * ratio);
    ctx.rotate(p.turn);
    if (p.emoji) {
      ctx.font = `${Math.round(p.size * ratio)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.rotate(-p.turn * 0.8);  // крутятся слегка, чтобы оставались узнаваемыми
      ctx.fillText(p.emoji, 0, 0);
    } else if (p.winter) {
      paintWinterConfetti(ctx, p, p.size * ratio);
    } else {
      ctx.fillStyle = p.color;
      ctx.fillRect((-p.w * ratio) / 2, (-p.h * ratio) / 2, p.w * ratio, p.h * ratio);
    }
    ctx.restore();
  }
  frame = parts.length ? requestAnimationFrame(drawConfetti) : 0;
  if (!frame) {
    canvas.remove();
    canvas = null;
  }
}

/* ─────────────────────────── Одометр ─────────────────────────── */

// Последний показанный средний по ключу (предмет и период) — между
// перерисовками и перезапусками. Сдвинулся — цифры прокручиваются.
const AVG_KEY = 'ns-shown-averages';
let shownAverages = null;

function averages() {
  if (shownAverages) return shownAverages;
  try {
    shownAverages = JSON.parse(localStorage.getItem(AVG_KEY) || '{}') || {};
  } catch {
    shownAverages = {};
  }
  return shownAverages;
}

/** Средние баллы внутри root.
 *
 *  data-odo="ключ" — цифры прокручиваются, как счётчик: от прошлого
 *  значения, если оно поменялось, а при входе во вкладку (entrance) — и
 *  без изменений, с нулей. data-count="ключ" (экран предмета) — число
 *  досчитывает от нуля до своего значения. С data-odo-trend рядом
 *  появляется стрелка, если средний сдвинулся с прошлого показа. */
export function playAverages(root, { entrance = false } = {}) {
  const store = averages();
  let changed = false;
  root.querySelectorAll('[data-odo], [data-count]').forEach((el) => {
    // Вкладку рисуют и заранее, в фоне: там прокрутку никто не увидит —
    // пусть отыграет, когда вкладку откроют.
    if (!el.getClientRects().length) return;
    const key = el.dataset.odo ?? el.dataset.count;
    const text = el.textContent.trim();
    const before = store[key];
    if (before !== text) {
      store[key] = text;
      changed = true;
    }
    const to = Number(text.replace(',', '.'));
    if (!motionAtLeast(50) || !Number.isFinite(to)) return;
    const from = before == null ? NaN : Number(before.replace(',', '.'));
    const moved = Number.isFinite(from) && before !== text;
    if (el.dataset.count != null) countUp(el, text);
    else if (moved) odometer(el, before, text);
    else if (entrance) odometer(el, text.replace(/\d/g, '0'), text);
    if (moved && el.dataset.odoTrend != null) trendChip(el, to - from);
  });
  if (!changed) return;
  try {
    localStorage.setItem(AVG_KEY, JSON.stringify(store));
  } catch {
    /* без хранилища прокрутка просто не повторится */
  }
}

/** Число плавно переходит от from к to («4,08» → «4,14»), с лёгким толчком
 *  в сторону изменения: вверх — зелёным, вниз — красным (app.css). */
export function tweenNumber(el, from, to, { digits = 2, duration = 650 } = {}) {
  if (!el || !motionAtLeast(50) || from == null || to == null || Math.abs(to - from) < 0.005) return;
  const text = (value) => value.toFixed(digits).replace('.', ',');
  const start = performance.now();
  el.classList.remove('tween-up', 'tween-down');
  void el.offsetWidth;
  el.classList.add(to > from ? 'tween-up' : 'tween-down');
  const frame = (now) => {
    if (!el.isConnected) return;
    const t = Math.min(1, (now - start) / duration);
    el.textContent = text(from + (to - from) * (1 - (1 - t) ** 3));
    if (t < 1) requestAnimationFrame(frame);
  };
  el.textContent = text(from);
  requestAnimationFrame(frame);
}

/** Число досчитывает от нуля до text («4,57»): быстро в начале, плавно к концу. */
function countUp(el, text) {
  const target = Number(text.replace(',', '.'));
  const digits = (text.split(',')[1] || '').length;
  const start = performance.now();
  const duration = 900;
  const frame = (now) => {
    if (!el.isConnected) return;
    const t = Math.min(1, (now - start) / duration);
    el.textContent = t < 1 ? (target * (1 - (1 - t) ** 3)).toFixed(digits).replace('.', ',') : text;
    if (t < 1) requestAnimationFrame(frame);
  };
  el.textContent = (0).toFixed(digits).replace('.', ',');
  requestAnimationFrame(frame);
}

/** Цифры прокручиваются от from к to. Сам текст остаётся на месте, только
 *  прозрачный, а катушки лежат слоем поверх: раскладка не меняется ни в
 *  начале, ни в конце — раньше карточки прыгали на пару пикселей. */
function odometer(el, from, to) {
  if (from.length !== to.length) return;
  const reel = (digit) => `<span class="odo-col"><span class="odo-reel" style="transform:translateY(${-digit}em)">${
    '0123456789'.split('').map((n) => `<span>${n}</span>`).join('')}</span></span>`;
  el.querySelector(':scope > .odo-layer')?.remove();
  const layer = document.createElement('span');
  layer.className = 'odo-layer';
  layer.ariaHidden = 'true';
  layer.style.color = getComputedStyle(el).color;
  layer.innerHTML = [...from].map((ch) => (/\d/.test(ch) ? reel(Number(ch)) : `<span>${ch}</span>`)).join('');
  el.classList.add('odo');
  el.append(layer);
  // Кадр на то, чтобы старые цифры встали, — потом едут к новым.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    [...to].forEach((ch, index) => {
      const strip = layer.children[index]?.querySelector('.odo-reel');
      if (strip) strip.style.transform = `translateY(${-Number(ch)}em)`;
    });
  }));
  setTimeout(() => {
    layer.remove();
    el.classList.remove('odo');
  }, 1100);
}

function trendChip(el, delta) {
  if (!delta) return;
  const chip = document.createElement('span');
  chip.className = `odo-trend ${delta > 0 ? 'up' : 'down'}`;
  chip.textContent = `${delta > 0 ? '↑' : '↓'} ${Math.abs(delta).toFixed(2).replace('.', ',')}`;
  el.after(chip);
  setTimeout(() => chip.classList.add('hide'), 2600);
  setTimeout(() => chip.remove(), 3000);
}

/* ─────────────────────────── Перелёт ─────────────────────────── */

/** Где target окажется, когда доиграют анимации появления вокруг него
 *  (экран урока въезжает, карточки поднимаются). Анимации на миг
 *  перематываются в конец, место замеряется один раз и время
 *  возвращается — так копии не нужно гнаться за целью каждый кадр:
 *  замер на каждом кадре заставлял телефон заново раскладывать страницу,
 *  и полёт подлагивал. */
function settledRect(target) {
  const moving = document.getAnimations().filter((animation) => {
    const element = animation.effect?.target;
    const end = animation.effect?.getComputedTiming().endTime;
    return element?.contains(target) && Number.isFinite(end) && animation.playState !== 'finished';
  });
  const saved = moving.map((animation) => animation.currentTime);
  moving.forEach((animation) => { animation.currentTime = animation.effect.getComputedTiming().endTime; });
  const rect = target.getBoundingClientRect();
  moving.forEach((animation, index) => { animation.currentTime = saved[index]; });
  return rect;
}

/** Копия target перелетает из прямоугольника rect на место target. Пока
 *  летит, сам target спрятан. Летит одна анимация transform — её ведёт
 *  видеокарта, без пересчёта страницы. */
export function flyTo(rect, target, duration = 460) {
  if (!target || !motionAtLeast(50) || !rect?.width) return;
  const end = settledRect(target);
  if (!end.width) return;
  const flyer = target.cloneNode(true);
  flyer.classList.add('flyer');
  Object.assign(flyer.style, { left: `${end.left}px`, top: `${end.top}px`, width: `${end.width}px`, height: `${end.height}px` });
  document.body.append(flyer);
  target.style.visibility = 'hidden';
  const animation = flyer.animate([
    { transform: `translate(${rect.left - end.left}px, ${rect.top - end.top}px) scale(${rect.width / end.width})` },
    { transform: 'none' },
  ], { duration, easing: 'cubic-bezier(.2, .8, .3, 1)' });
  const done = () => {
    flyer.remove();
    target.style.visibility = '';
  };
  animation.onfinish = done;
  animation.oncancel = done;
}

/* ─────────────────────────── Волна от касания ─────────────────────────── */

// Что нажимается и получает волну. У отметки «Сделано» своя заливка
// (details.js, homework.js) — её не трогаем.
const WAVE_TARGETS = '.btn, .chip, .tile, .tool-tile, .lesson-card, .hw-card, .mail-card, .ann-card, .subject-card, .drawer-link, .recipient, .tt-cell, .cal-day, .swatch';
const WAVE_SKIP = '.hw-check, .hw-done-toggle, [disabled]';

/** От точки касания по кнопке или карточке расходится мягкая волна —
 *  только при 100% «Анимаций». Волна — слой внутри элемента и проседает
 *  вместе с ним (слоем поверх страницы она торчала за края нажатой,
 *  чуть уменьшившейся карточки). Элементу без position на время волны
 *  ставится relative: вложенных слоёв, привязанных к чему-то снаружи, у
 *  этих кнопок и карточек нет. Палец пошёл листать — волна гаснет. */
export function initTapWaves() {
  let current = null;
  const fade = () => {
    current?.classList.add('out');
    current = null;
  };
  document.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || !motionAtLeast(100)) return;
    const host = event.target.closest?.(WAVE_TARGETS);
    if (!host || host.closest(WAVE_SKIP) || event.target.closest(WAVE_SKIP)) return;
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    fade();
    const layer = document.createElement('span');
    layer.className = 'tap-wave';
    layer.ariaHidden = 'true';
    const size = Math.hypot(rect.width, rect.height) * 2;
    const dot = document.createElement('span');
    Object.assign(dot.style, {
      left: `${event.clientX - rect.left - size / 2}px`, top: `${event.clientY - rect.top - size / 2}px`,
      width: `${size}px`, height: `${size}px`,
    });
    layer.append(dot);
    const anchored = getComputedStyle(host).position === 'static';
    if (anchored) host.style.position = 'relative';
    host.append(layer);
    layer.addEventListener('animationend', (end) => {
      if (end.target !== layer) return;
      layer.remove();
      if (anchored && !host.querySelector(':scope > .tap-wave')) host.style.position = '';
    });
    current = layer;
  }, { passive: true });
  document.addEventListener('pointerup', fade, { passive: true });
  document.addEventListener('pointercancel', fade, { passive: true });
}
