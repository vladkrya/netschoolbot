import { WINTER_ICONS } from './winter-icons.js';
import { winterPreviewHtml } from './winter-preview.js';
import { isWinterSeason, watchWinterSeason } from './winter-season.js';

const key = 'ns-winter-theme';
const autoKey = 'ns-winter-auto';
const paletteKey = 'ns-winter-palette';
const decorations = [
  { id: 'snow', label: 'Снег', detail: 'Снег по всему экрану', icon: WINTER_ICONS.flake },
  { id: 'garland', label: 'Гирлянда', detail: 'Огоньки над дневником', icon: WINTER_ICONS.sparkles },
  { id: 'landscape', label: 'Пейзаж', detail: 'Горы, лес и домики на фоне' },
];
const decorationChoices = new Map(decorations.map(({ id }) => [id, true]));
const palettes = [
  { id: 'spruce', title: 'Еловая', bg: '#102930', accent: '#ffd88f' },
  { id: 'polar', title: 'Полярная', bg: '#18283f', accent: '#bde6ff' },
  { id: 'amber', title: 'Янтарная', bg: '#342426', accent: '#ffd19c' },
  { id: 'aurora', title: 'Сияние', bg: '#182b37', accent: '#a4f5d2' },
  { id: 'cranberry', title: 'Клюквенная', bg: '#382332', accent: '#ffb9cf' },
  { id: 'midnight', title: 'Сумерки', bg: '#27243e', accent: '#e0cdff' },
  { id: 'morning', title: 'Снежное утро', bg: '#f2f7fc', accent: '#225987' },
];
let decorationsOpen = false;
let enabled = false;
let auto = false;
let stopSeasonClock;
let pickerPauseTimer;
let palette = palettes[0].id;

try {
  enabled = localStorage.getItem(key) === 'on';
  auto = localStorage.getItem(autoKey) === 'on';
  const storedPalette = localStorage.getItem(paletteKey);
  if (palettes.some(option => option.id === storedPalette)) palette = storedPalette;
  for (const { id } of decorations) {
    decorationChoices.set(id, localStorage.getItem(`ns-winter-${id}`) !== 'off');
  }
} catch { /* local storage unavailable */ }

function applyWinterOptions(active) {
  const root = document.documentElement;
  if (active) root.dataset.winterPalette = palette;
  else root.removeAttribute('data-winter-palette');
  for (const [id, enabled] of decorationChoices) {
    root.toggleAttribute(`data-winter-no-${id}`, active && !enabled);
  }
}

export function setWinterPalette(value) {
  if (!palettes.some(option => option.id === value)) return;
  palette = value;
  try { localStorage.setItem(paletteKey, value); } catch { /* keep the choice for this session */ }
  applyWinterOptions(document.documentElement.dataset.holiday === 'winter');
}

export function setWinterDecoration(id, enabled) {
  if (!decorationChoices.has(id)) return;
  decorationChoices.set(id, enabled);
  try {
    localStorage.setItem(`ns-winter-${id}`, enabled ? 'on' : 'off');
  } catch { /* keep the choice for this session */ }
  applyWinterOptions(document.documentElement.dataset.holiday === 'winter');
}

export function winterEnabled() { return auto ? isWinterSeason() : enabled; }

function syncSeasonClock() {
  stopSeasonClock?.();
  stopSeasonClock = auto ? watchWinterSeason(() => {
    window.dispatchEvent(new Event('netschool:winter-season'));
  }) : undefined;
}

syncSeasonClock();

export function setWinterChoice(on) {
  enabled = on;
  auto = false;
  try {
    localStorage.setItem(key, on ? 'on' : 'off');
    localStorage.removeItem(autoKey);
  } catch { /* keep the choice for this session */ }
  syncSeasonClock();
}

export function setWinterAuto(on) {
  auto = on;
  try { localStorage.setItem(autoKey, on ? 'on' : 'off'); } catch { /* keep the choice for this session */ }
  syncSeasonClock();
}

export function winterSettings(checked, managed) {
  return `<label class="switch-row winter-setting">
    <span class="winter-setting-icon" aria-hidden="true">${WINTER_ICONS.flake}</span>
    <span class="winter-setting-copy">Зимняя ночь<span class="winter-setting-note">Новогодняя тема</span></span>
    <input type="checkbox" switch class="switch" id="winterOn" aria-label="Зимняя ночь, новогодняя тема" ${checked ? 'checked' : ''} ${managed ? 'disabled' : ''}>
  </label>
  <label class="switch-row winter-auto-setting">
    <span>По сезону<span class="muted small switch-note">С 1 декабря по 14 января</span></span>
    <input type="checkbox" switch class="switch" id="winterAuto" ${auto ? 'checked' : ''} ${managed ? 'disabled' : ''}>
  </label>${winterPreviewHtml(palettes, palette)}${checked ? `<fieldset class="winter-palettes">
    <legend>Палитра</legend>
    <div class="swatches">
      ${palettes.map(({ id, title, bg, accent }) => `<label class="winter-palette">
        <input type="radio" name="winterPalette" value="${id}" ${palette === id ? 'checked' : ''}>
        <span class="swatch" aria-hidden="true" style="--sample-bg:${bg};--sample-accent:${accent}"></span>
        <span class="winter-palette-name">${title}</span>
      </label>`).join('')}
    </div>
  </fieldset>
  <details class="winter-decoration-list" ${decorationsOpen ? 'open' : ''}>
    <summary>Украшения</summary>
    <div class="winter-decoration-options">
    ${decorations.map(({ id, label, detail, icon }) => `<label class="switch-row winter-decoration-option">
      <span class="winter-decoration-option-icon" data-decoration-icon="${id}" aria-hidden="true">${icon ?? ''}</span>
      <span class="winter-decoration-option-copy">${label}<span class="winter-decoration-option-note">${detail}</span></span>
      <input type="checkbox" switch class="switch" data-winter-decoration="${id}" ${decorationChoices.get(id) ? 'checked' : ''}>
    </label>`).join('')}
    </div>
  </details>` : ''}`;
}

export function bindWinterDecorationList(container) {
  const list = container.querySelector('.winter-decoration-list');
  list?.addEventListener('toggle', () => {
    decorationsOpen = list.open;
  });
}

export function pauseWinterForPicker() {
  const root = document.documentElement;
  if (root.dataset.holiday !== 'winter') return;
  root.setAttribute('data-winter-picker', '');
  clearTimeout(pickerPauseTimer);
  pickerPauseTimer = setTimeout(() => root.removeAttribute('data-winter-picker'), 650);
}

function syncSnowMotion() {
  document.documentElement.toggleAttribute('data-winter-paused', document.hidden);
}

export function applyWinterDecor(active) {
  applyWinterOptions(active);
  if (!active) {
    document.getElementById('winterHeaderDecor')?.remove();
    document.getElementById('winterLandscape')?.remove();
    document.getElementById('winterScreenSnow')?.remove();
    document.removeEventListener('visibilitychange', syncSnowMotion);
    window.removeEventListener('pageshow', syncSnowMotion);
    document.documentElement.removeAttribute('data-winter-paused');
    return;
  }
  const header = document.querySelector('#appHeader .topbar');
  if (!header || document.getElementById('winterHeaderDecor')) return;

  const landscape = document.createElement('div');
  landscape.id = 'winterLandscape';
  landscape.className = 'winter-landscape';
  landscape.setAttribute('aria-hidden', 'true');
  landscape.innerHTML = ['range', 'hills', 'forest', 'windows']
    .map(layer => `<span class="winter-landscape-${layer}"></span>`).join('');
  document.body.prepend(landscape);

  const decoration = document.createElement('span');
  decoration.id = 'winterHeaderDecor';
  decoration.setAttribute('aria-hidden', 'true');
  decoration.className = 'winter-header-decor';
  decoration.innerHTML = '<span class="winter-wire"></span><span class="winter-lights"></span>'
    + '<span class="winter-snow winter-snow-near"></span><span class="winter-snow winter-snow-far"></span>';
  header.prepend(decoration);

  const snow = document.createElement('div');
  snow.id = 'winterScreenSnow';
  snow.setAttribute('aria-hidden', 'true');
  document.body.append(snow);
  syncSnowMotion();
  document.addEventListener('visibilitychange', syncSnowMotion);
  window.addEventListener('pageshow', syncSnowMotion);
}
