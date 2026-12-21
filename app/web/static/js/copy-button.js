import { ICONS } from './icons.js';

// The icon spring from the reference: unit mass, stiffness 420, damping 18.
const spring = { stiffness: 420, damping: 18 };
const confirmations = new WeakMap();
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function copyButton(attributes = '', label = 'Скопировать', compact = false) {
  return `<button class="copy-link animated-copy${compact ? ' compact-copy' : ''}" type="button" ${attributes} title="${label}" aria-label="${label}">
    <span class="copy-glyph" aria-hidden="true"><span class="copy-glyph-original">${ICONS.copy}</span><span class="copy-glyph-check">${ICONS.check}</span></span>
  </button>`;
}

function paint(button, progress) {
  const i = clamp(progress, -.2, 1.2);
  const t = clamp(i, 0, 1);
  const original = button.querySelector('.copy-glyph-original');
  const check = button.querySelector('.copy-glyph-check');
  original.style.opacity = clamp(1 - 1.6 * i, 0, 1);
  original.style.transform = `scale(${1 - .5 * t}) rotate(${-40 * t}deg)`;
  check.style.opacity = clamp(1.6 * i - .4, 0, 1);
  check.style.transform = `scale(${.4 + .6 * i})`;
}

function animate(button, state, target) {
  cancelAnimationFrame(state.frame);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    state.x = target;
    state.v = 0;
    paint(button, target);
    return;
  }
  let last = performance.now();
  function frame(now) {
    if (!button.isConnected) return;
    const dt = Math.min((now - last) / 1000, 1 / 30) / 4;
    last = now;
    for (let step = 0; step < 4; step++) {
      const acceleration = -spring.stiffness * (state.x - target) - spring.damping * state.v;
      state.v += acceleration * dt;
      state.x += state.v * dt;
    }
    if (Math.abs(state.x - target) < .001 && Math.abs(state.v) < .01) {
      state.x = target;
      state.v = 0;
      paint(button, target);
      return;
    }
    paint(button, state.x);
    state.frame = requestAnimationFrame(frame);
  }
  state.frame = requestAnimationFrame(frame);
}

export function confirmCopy(button) {
  if (!button?.classList.contains('animated-copy')) return;
  let state = confirmations.get(button);
  if (!state) {
    state = { x: 0, v: 0, label: button.getAttribute('aria-label') };
    confirmations.set(button, state);
  }
  clearTimeout(state.timer);
  button.setAttribute('aria-label', 'Скопировано');
  button.title = 'Скопировано';
  animate(button, state, 1);
  state.timer = setTimeout(() => {
    button.setAttribute('aria-label', state.label);
    button.title = state.label;
    animate(button, state, 0);
  }, 1800);
}
