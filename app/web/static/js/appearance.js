// Оформление: цвет шапки и меню, полноэкранный режим в Telegram.
'use strict';

import { initData, motionAtLeast, tg } from './core.js';
import { getPref, setPref, prefManaged } from './prefs.js';
import { flyBats, landBats, swoopOnce } from './bats.js';
import { HALLOWEEN_ICONS, ICONS } from './icons.js';
import { applyWinterDecor, setWinterAuto, setWinterChoice, winterEnabled } from './winter.js';
import { WINTER_ICONS } from './winter-icons.js';

// Новогодняя тема пока доступна только владельцу. Начальное значение — из
// кэша прошлого профиля, чтобы владелец не видел смену темы после загрузки.
const WINTER_ACCESS_KEY = 'ns-winter-access';
let winterAllowed = false;
try {
  winterAllowed = localStorage.getItem(WINTER_ACCESS_KEY) === 'on';
} catch { /* хранилище недоступно */ }

export function isWinter() {
  return winterAllowed && winterEnabled() && !(prefManaged('halloween') && getPref('halloween') === 'on')
    && !(prefManaged('unity') && getPref('unity') === 'on');
}

function refreshWinter() {
  applyGtaViEvent();
  applyHalloween();
}

/** Профиль сказал, можно ли этому человеку новогоднее оформление. */
export function setWinterAccess(allowed) {
  winterAllowed = allowed === true;
  try { localStorage.setItem(WINTER_ACCESS_KEY, winterAllowed ? 'on' : 'off'); } catch { /* приватный режим */ }
  applyHalloween();
}

export function saveWinter(on) {
  if (!winterAllowed) return;
  setWinterChoice(on);
  refreshWinter();
}

export function saveWinterAuto(on) {
  if (!winterAllowed) return;
  setWinterAuto(on);
  refreshWinter();
}

window.addEventListener('netschool:winter-season', refreshWinter);

export const ACCENTS = [
  ['#4a6fae', 'Синий'],
  ['#2e8b6e', 'Изумрудный'],
  ['#6b4fa8', 'Фиолетовый'],
  ['#a8434f', 'Вишнёвый'],
  ['#c9702f', 'Оранжевый'],
  ['#2a8fa3', 'Бирюзовый'],
  ['#3d4450', 'Графит'],
  ['#1f2a44', 'Ночной'],
];

export function currentAccent() {
  const color = getPref('accent');
  return /^#[0-9a-f]{6}$/i.test(color || '') ? color : ACCENTS[0][0];
}

/** Смешать цвет с белым (amount > 0) или чёрным (amount < 0). */
function shade(hex, amount) {
  const value = parseInt(hex.slice(1), 16);
  const channels = [value >> 16, (value >> 8) & 255, value & 255];
  const target = amount > 0 ? 255 : 0;
  const mixed = channels.map((c) => Math.round(c + (target - c) * Math.abs(amount)));
  return `#${mixed.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

const VICE_CITY_KEY = 'ns-vice-city';
let viceCityAllowed = false;
let viceCityClock;
let privateViceCity = 0;
let gtaViEventActive = false;

export function isGtaViEventActive() { return gtaViEventActive; }
export function isGtaViEventTheme() { return !isWinter() && gtaViEventActive && getPref('gtaViEvent') !== 'off'; }
export function selectedViceCity() { return viceCityAllowed ? privateViceCity : 0; }

export function applyGtaViEvent(active = gtaViEventActive) {
  const wasActive = gtaViEventActive;
  gtaViEventActive = active;
  const version = isWinter() ? 0 : isGtaViEventTheme() ? 1 : selectedViceCity();
  const changed = version !== viceCityVersion();
  if (changed) applyViceCity(version);
  if (wasActive !== active || (active && changed)) window.dispatchEvent(new Event('netschool:gta-event'));
}

export function viceCityVersion() {
  const style = document.documentElement.getAttribute('data-style');
  if (style === 'vice-city-4') return 4;
  if (style === 'vice-city-3') return 3;
  return style === 'vice-city-2' ? 2 : style === 'vice-city' ? 1 : 0;
}

export function isViceCity() {
  return viceCityVersion() > 0;
}

function syncViceCityClock() {
  clearTimeout(viceCityClock);
  const root = document.documentElement;
  if (viceCityVersion() < 2) {
    root.removeAttribute('data-vice-phase');
    root.removeAttribute('data-vice-paused');
    return;
  }
  root.toggleAttribute('data-vice-paused', document.hidden);
  if (document.hidden) return;
  const now = new Date();
  const phase = now.getHours() >= 6 && now.getHours() < 18 ? 'morning' : 'evening';
  if (root.getAttribute('data-vice-phase') !== phase) {
    root.setAttribute('data-vice-phase', phase);
    applyAccent();
  }
  // Re-read the device's local clock, including time-zone changes.
  viceCityClock = setTimeout(syncViceCityClock, 60_000 - now.getSeconds() * 1000 - now.getMilliseconds());
}

function applyViceCity(version) {
  const root = document.documentElement;
  if (version) root.setAttribute('data-style', version === 1 ? 'vice-city' : `vice-city-${version}`);
  else root.removeAttribute('data-style');
  if (version >= 2) {
    document.addEventListener('visibilitychange', syncViceCityClock);
    window.addEventListener('pageshow', syncViceCityClock);
  } else {
    document.removeEventListener('visibilitychange', syncViceCityClock);
    window.removeEventListener('pageshow', syncViceCityClock);
  }
  root.style.removeProperty('background');
  root.style.removeProperty('--boot-bg');
  syncViceCityClock();
  applyHalloween();
  applyAccent();
}

export function setViceCityAccess(allowed) {
  viceCityAllowed = allowed === true;
  if (viceCityAllowed) {
    try {
      const saved = localStorage.getItem(VICE_CITY_KEY);
      privateViceCity = saved === 'on' ? 1 : ['2', '3', '4'].includes(saved) ? Number(saved) : 0;
    } catch { /* хранилище недоступно */ }
  }
  applyGtaViEvent();
}

export function saveViceCity(version) {
  if (!viceCityAllowed || (version && prefManaged('halloween') && getPref('halloween') === 'on')) return;
  try {
    if (version) localStorage.setItem(VICE_CITY_KEY, version === 1 ? 'on' : String(version));
    else localStorage.removeItem(VICE_CITY_KEY);
  } catch { /* приватный режим — до перезагрузки */ }
  privateViceCity = version;
  applyGtaViEvent();
}

export function applyAccent(color = currentAccent()) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) color = ACCENTS[0][0];
  // У хеллоуинского оформления свой акцент — обычный выбранный цвет не трогаем.
  if (isHalloween()) color = halloweenAccent();
  if (isUnity()) color = '#315fba';
  if (viceCityVersion() === 1) color = '#9b4b58';
  if (viceCityVersion() >= 2) {
    color = document.documentElement.getAttribute('data-vice-phase') === 'morning' ? '#a23d4e' : '#8f435d';
  }
  if (isWinter()) {
    color = getComputedStyle(document.documentElement).getPropertyValue('--winter-head').trim() || '#286653';
  }
  const root = document.documentElement.style;
  const dark = shade(color, -0.18);
  root.setProperty('--head', color);
  root.setProperty('--head-2', dark);
  root.setProperty('--bar', shade(color, 0.12));
  syncChromeColor();
  // Шапка и нижняя панель самого Telegram — в тон приложению.
  if (initData && tg) {
    try {
      // Панель вкладок теперь стеклянная и парит над фоном — низ Telegram в цвет фона.
      tg.setBottomBarColor?.((isViceCity() || isWinter()) ? getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() : 'bg_color');
    } catch {
      /* старый клиент Telegram — просто без покраски */
    }
  }
}

/** Цвет системной области совпадает с шапкой поверх фона текущей темы. */
export function syncChromeColor() {
  const styles = getComputedStyle(document.documentElement);
  const head = styles.getPropertyValue('--head').trim();
  const bg = styles.getPropertyValue('--bg').trim();
  if (![head, bg].every((value) => /^#[0-9a-f]{6}$/i.test(value))) return;
  const glass = CSS.supports('background', 'color-mix(in srgb, red 50%, transparent)')
    && (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'));
  const channels = [1, 3, 5].map((offset) => {
    const foreground = parseInt(head.slice(offset, offset + 2), 16);
    const background = parseInt(bg.slice(offset, offset + 2), 16);
    return Math.round(glass ? foreground * 0.8 + background * 0.2 : foreground);
  });
  // В новом дизайне шапка в тон фону — и системная область тоже.
  const color = (isNewDesign() || isViceCity() || isWinter()) ? bg
    : `#${channels.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  document.documentElement.style.setProperty('--chrome-head', color);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  if (initData && tg) {
    try { tg.setHeaderColor?.(color); } catch { /* старый клиент */ }
  }
}

// В режиме «как в системе» оформление меняется без перезапуска приложения.
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncChromeColor);

/** Новый дизайн — по умолчанию у всех; min — отдельный, синхронизируемый выбор. */
export function isNewDesign() {
  // v3 keeps the native-screen structure introduced by the new design.
  return getPref('design') !== 'classic';
}

export function isMinDesign() {
  // v3 was the short-lived internal name. Old saved preferences remain valid.
  return ['min', 'v3'].includes(getPref('design'));
}

/** Включить или выключить новый дизайн: атрибут на <html>, правила в new.css. */
export function applyDesign() {
  if (isMinDesign()) {
    // min is a compact variant of the maintained new layout.  It must inherit
    // every structural rule (not merely share its palette), otherwise a new
    // screen can silently lose its grid or typography.
    document.documentElement.setAttribute('data-design', 'new');
    document.documentElement.setAttribute('data-variant', 'min');
  } else if (isNewDesign()) {
    document.documentElement.setAttribute('data-design', 'new');
    document.documentElement.removeAttribute('data-variant');
  } else {
    document.documentElement.removeAttribute('data-design');
    document.documentElement.removeAttribute('data-variant');
  }
  syncChromeColor();
}

export function saveDesign(value) {
  // Boolean is retained for old callers while min is rolled out.
  const design = typeof value === 'boolean' ? (value ? 'new' : 'classic') : value;
  setPref('design', ['min', 'new', 'classic'].includes(design) ? design : 'new');
  applyDesign();
  // Часть экранов в новом дизайне устроена иначе — их надо перерисовать.
  window.dispatchEvent(new CustomEvent('netschool:design'));
}

// Хеллоуин включается владельцем после загрузки профиля.
let halloweenAllowed = false;

export const HALLOWEEN_ACCENTS = [
  ['#e8740c', 'Тыквенный'],
  ['#8e4fd6', 'Ведьмин'],
  ['#5ea82e', 'Зелье'],
  ['#c7303d', 'Кровавая луна'],
  ['#3f9fae', 'Призрачный'],
  ['#c2a46a', 'Костяной'],
];

export function halloweenAccent() {
  const color = getPref('halloweenAccent');
  return /^#[0-9a-f]{6}$/i.test(color || '') ? color : HALLOWEEN_ACCENTS[0][0];
}

export function saveHalloweenAccent(color) {
  setPref('halloweenAccent', color);
  applyAccent();
}

/** Иконка вкладки нижней панели и кнопки помощника: в Хеллоуин — праздничная, если такая есть. */
export function navIcon(name) {
  return (isWinter() && WINTER_ICONS[name]) || (isHalloween() && HALLOWEEN_ICONS[name]) || ICONS[name] || '';
}

export function halloweenAvailable() {
  return halloweenAllowed === true;
}

// После загрузки профиля праздничная тема включена по умолчанию у всех с доступом.
let unityAllowed = false;

export function isUnity() {
  return !isWinter() && unityAllowed && getPref('unity') !== 'off';
}

export function setUnityAccess(allowed) {
  unityAllowed = Boolean(allowed);
  applyHalloween();
}

export function saveUnity(on) {
  if (prefManaged('unity') || (on && prefManaged('halloween') && getPref('halloween') === 'on')) return;
  if (on) setPref('halloween', 'off');
  setPref('unity', on ? 'on' : 'off');
  applyHalloween();
}

export function isHalloween() {
  return !isWinter() && halloweenAllowed && !isViceCity() && !isUnity() && getPref('halloween') === 'on';
}

export function applyHalloween() {
  const on = isHalloween();
  const root = document.documentElement;
  const previous = root.getAttribute('data-holiday');
  const holiday = isWinter() ? 'winter' : on ? 'halloween' : !isViceCity() && isUnity() ? 'unity' : null;
  if (holiday) root.setAttribute('data-holiday', holiday);
  else root.removeAttribute('data-holiday');
  applyWinterDecor(holiday === 'winter');
  // Луна, паутина, мыши и паук — слой внутри шапки, под её кнопками и
  // именем: мышь пролетает за заголовком, паук не закрывает стрелки.
  // Мерцающие звёзды — за всем экраном, туман — над панелью вкладок
  // (halloween.css). В сам Хеллоуин мышей больше.
  let decor = document.querySelector('.hw-decor');
  if (on && !decor) {
    decor = document.createElement('div');
    decor.className = 'hw-decor';
    decor.ariaHidden = 'true';
    const bats = halloweenDaysLeft() === 0 ? 6 : 3;
    decor.innerHTML = '<span class="hw-moon"></span><span class="hw-web"></span><span class="hw-spider"></span>'
      + '<span class="hw-bat"></span>'.repeat(bats);
    const stars = document.createElement('div');
    stars.className = 'hw-stars';
    stars.ariaHidden = 'true';
    stars.innerHTML = '<span></span>'.repeat(7);
    const fog = document.createElement('div');
    fog.className = 'hw-fog';
    fog.ariaHidden = 'true';
    (document.getElementById('appHeader') || document.body).prepend(decor);
    document.body.append(stars, fog);
    flyBats(decor, batsAllowed);
    swoop();
  } else if (!on) {
    document.querySelectorAll('.hw-decor, .hw-stars, .hw-fog, .hw-swoop').forEach((el) => el.remove());
  }
  if (holiday === previous && previous !== 'winter') return;
  // Фон, который скрипт в <head> записал в style до загрузки стилей, —
  // по прошлому запуску. Если Хеллоуин включился (или выключился) позже,
  // он перебивал ночное небо: под прозрачным body светлел весь экран.
  root.style.removeProperty('background');
  root.style.removeProperty('--boot-bg');
  applyAccent();
  // Иконки панели и кнопки помощника меняются на месте — значки
  // непрочитанного остаются.
  document.querySelectorAll('.bottom-nav .ico[data-icon], .ai-fab[data-icon]').forEach((icon) => {
    icon.querySelector('svg.icon')?.remove();
    icon.insertAdjacentHTML('afterbegin', navIcon(icon.dataset.icon));
  });
}

/** Сколько дней до 31 октября этого года; 0 — сегодня; после — отрицательное. */
export function halloweenDaysLeft(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(now.getFullYear(), 9, 31);
  return Math.round((day - today) / 86400000);
}

/** Мыши летают от 75% «Анимаций»: ниже motion.css ставит их на место. */
function batsAllowed() {
  return motionAtLeast(75);
}

/** Большая летучая мышь пролетает через экран: через 2,5 с после запуска,
 *  потом изредка, раз в 1,5–3 минуты, каждый раз своим маршрутом (bats.js).
 *  Пока приложение свёрнуто, не летает. */
let swooping = false;
function swoop() {
  if (swooping) return;
  swooping = true;
  const next = (delay) => setTimeout(() => {
    if (!isHalloween()) { swooping = false; return; }
    if (batsAllowed() && !document.hidden) swoopOnce();
    next(90000 + Math.random() * 90000);
  }, delay);
  next(2500);
}

/** Профиль сказал, доступно ли оформление этому человеку. */
export function setHalloweenAccess(allowed) {
  halloweenAllowed = Boolean(allowed);
  applyHalloween();
}

export function saveHalloween(on) {
  if (!halloweenAllowed || prefManaged('halloween') || (on && prefManaged('unity') && getPref('unity') === 'on')) return;
  if (on) setPref('unity', 'off');
  setPref('halloween', on ? 'on' : 'off');
  if (on && selectedViceCity()) saveViceCity(0);
  applyHalloween();
}

/** Субботу и воскресенье без уроков прячем, если не включено «Показывать выходные». */
export function showWeekends() {
  return getPref('weekends') === 'show';
}

/** Подсветка Д/З на главной: красным — не сделано, зелёным — сделано. По умолчанию включена. */
export function showHomeworkStatus() {
  return getPref('hwStatus') !== 'hide';
}

/** Телефон, на котором полные анимации и размытие подтормаживают: мало
 *  памяти (знает только Chrome на Android; iPhone не сообщает). */
export function weakDevice() {
  return (navigator.deviceMemory || 8) <= 2;
}

/** Сколько анимаций играть, в процентах: 0, 25, 50, 75 или 100. Хранится
 *  'off' и 'on' для краёв (так их понимали прежние версии и ретро-сайт) и
 *  числом между ними. Не выбрано — 100%, а на слабом телефоне 50%. Классы
 *  на <html> ставит и скрипт в <head> до отрисовки — правила те же. */
export function motionLevel() {
  const raw = getPref('motion');
  if (raw === 'off') return 0;
  if (raw === 'on') return 100;
  if (/^(25|50|75)$/.test(raw || '')) return Number(raw);
  return weakDevice() ? 50 : 100;
}

/** Уровень выбран сам, а не подобран под телефон. */
export function motionChosen() {
  return getPref('motion') != null;
}

export function applyMotion() {
  const level = motionLevel();
  const classes = document.documentElement.classList;
  classes.toggle('motion-calm', level < 100);
  classes.toggle('motion-lite', level < 75);
  classes.toggle('motion-min', level < 50);
  classes.toggle('no-motion', level === 0);
  if (!batsAllowed()) landBats();
  else {
    const decor = document.querySelector('.hw-decor');
    if (decor) flyBats(decor, batsAllowed);
  }
}

export function saveMotion(level) {
  setPref('motion', level === 0 ? 'off' : level === 100 ? 'on' : String(level));
  applyMotion();
}

/** Конфетти у новой пятёрки. По умолчанию включено. */
export function showConfetti() {
  return getPref('confetti') !== 'hide';
}

export function saveConfetti(on) {
  setPref('confetti', on ? 'show' : 'hide');
}

/** Блок «Мой ответ» на экранах задания и урока (мобильное API). */
export function showAnswers() {
  return getPref('answers') !== 'hide';
}

export function saveAnswers(on) {
  setPref('answers', on ? 'show' : 'hide');
}

export function saveHomeworkStatus(on) {
  setPref('hwStatus', on ? 'show' : 'hide');
  window.dispatchEvent(new CustomEvent('netschool:design'));
}

export function saveWeekends(on) {
  setPref('weekends', on ? 'show' : 'hide');
  // Полоса недели и расписание перерисуются (слушатель в app.js).
  window.dispatchEvent(new CustomEvent('netschool:design'));
}

/** Вторая вкладка: расписание звонков (по умолчанию) или неделя уроков. */
export function showBells() {
  return getPref('scheduleTab') !== 'week';
}

export function saveBells(on) {
  setPref('scheduleTab', on ? 'bells' : 'week');
  applyScheduleTab();
  window.dispatchEvent(new CustomEvent('netschool:design'));
}

/** Подпись и значок второй вкладки в нижнем меню. */
export function applyScheduleTab() {
  const item = document.querySelector('.nav-item[data-tab="schedule"]');
  if (!item) return;
  const bells = showBells();
  const icon = item.querySelector('.ico');
  icon.dataset.icon = bells ? 'clock' : 'calendar';
  icon.innerHTML = navIcon(icon.dataset.icon);
  item.querySelector('.lbl-old').textContent = bells ? 'Звонки' : 'Расписание';
  item.querySelector('.lbl-new').textContent = bells ? 'Звонки' : 'Неделя';
}

export function saveAccent(color) {
  setPref('accent', color);
  applyAccent(color);
}

// Свои цвета, сохранённые рядом с готовыми: выбрал готовый — свой не пропал.
const MAX_SAVED_ACCENTS = 8;

export function savedAccents() {
  const list = getPref('accents');
  return Array.isArray(list) ? list.filter((color) => /^#[0-9a-f]{6}$/i.test(color)) : [];
}

export function rememberAccent(color) {
  const list = [...savedAccents().filter((c) => c !== color), color].slice(-MAX_SAVED_ACCENTS);
  setPref('accents', list);
}

export function forgetAccent(color) {
  setPref('accents', savedAccents().filter((c) => c !== color));
}

/**
 * Во весь экран внутри Telegram (Bot API 8.0+).
 * Сверху Telegram оставляет свои кнопки «закрыть» и «…» — их отступ
 * (contentSafeAreaInset) учитывает CSS через переменные --tg-*.
 */
export function initFullscreen() {
  if (!initData || !tg) return;
  try {
    tg.disableVerticalSwipes?.();
    if (tg.isVersionAtLeast?.('8.0') && !tg.isFullscreen && ['ios', 'android'].includes(tg.platform)) {
      tg.requestFullscreen();
    }
  } catch {
    /* клиент без полноэкранного режима */
  }
  const sync = () => {
    const root = document.documentElement.style;
    const safe = tg.safeAreaInset || {};
    const content = tg.contentSafeAreaInset || {};
    root.setProperty('--tg-top', `${(safe.top || 0) + (content.top || 0)}px`);
    root.setProperty('--tg-bottom', `${safe.bottom || 0}px`);
    document.documentElement.classList.toggle('tg-inset', Boolean(content.top));
  };
  sync();
  for (const event of ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged']) {
    tg.onEvent?.(event, sync);
  }
}
