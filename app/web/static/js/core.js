// Общее для всех экранов: доступ к API, разметка, состояние.
'use strict';

import { copyButton, confirmCopy } from './copy-button.js';
import { winterLoading } from './winter-loading.js';
import { ICONS } from './icons.js';

export const { base, pushEnabled, student, school, demo } = window.NETSCHOOL;
export let { token } = window.NETSCHOOL;
/** Иконка на экране «Домой» завела свой токен (boot.js, ownToken). */
export function setToken(value) {
  token = value;
  window.NETSCHOOL.token = value;
}
/** Эта вкладка: сервер не шлёт ей по сокету её же изменения (app/web/sync.py). */
export const tabId = Math.random().toString(36).slice(2, 12);
/** Есть ли ИИ-помощник: на сервере задан ключ, и это не демо. */
export const assistantEnabled = Boolean(window.NETSCHOOL.assistant);

/** Обычно «Фамилия Имя Отчество», но «Моя школа» может не вернуть фамилию. */
export function studentFirstName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  const secondIsPatronymic = /(?:ович|евич|ич|овна|евна|ична|инична|оглы|кызы)$/iu.test(parts[1] || '');
  return (secondIsPatronymic ? parts[0] : parts[1]) || parts[0] || '';
}

// Telegram отдаёт объект только внутри мини-приложения. Вне его
// (установленное на домашний экран) работаем по токену из ссылки.
export const tg = window.Telegram && window.Telegram.WebApp;
export const initData = (tg && tg.initData) || '';

/** Состояние приложения. Одно место вместо переменных врассыпную. */
export const state = {
  tab: 'day',
  date: null,
  scheduleWeek: 0,
  grades: null,
  totals: null,
  homework: null,
  homeworkPast: null,
  // Ключи выполненных заданий (Set): общие с /dz в боте.
  hwDone: null,
  // Свои задачи ученика (notes.js).
  notes: null,
  mail: null,
  profile: null,
  calc: null,
  initialDiary: null,
  // Настройки с сервера бота (prefs.js), запрошенные из boot.js раньше дневника.
  prefsSync: null,
  initialDiaryFresh: null,
  // Экран обновляют свайпом (screens.js): его запросы идут к школе, мимо
  // сохранённого сервером бота.
  freshScreen: false,
  screenFailed: false,
};

export const $ = (id) => document.getElementById(id);

/** Прокрутка основной вкладки: у браузеров iOS она внутри приложения. */
export function pageScroller() {
  return document.documentElement.classList.contains('ios-browser')
    ? $('appMain') || document.scrollingElement : document.scrollingElement;
}

/** Касание, начатое на элементе, который потом перерисовали (переписка
 *  чата, список уроков): его движения и отпускание браузер шлёт этому, уже
 *  убранному, элементу — до document они не всплывают, и жест застревал на
 *  середине. Ловим их на самом элементе, но только пока он откреплён:
 *  иначе событие пришло бы дважды. */
export function keepTouch(target, { move, end, cancel = end }) {
  if (!target?.addEventListener) return;
  const detached = (handler) => (event) => { if (!target.isConnected) handler(event); };
  const onMove = detached(move);
  const onEnd = detached(end);
  const onCancel = detached(cancel);
  const off = () => {
    target.removeEventListener('touchmove', onMove);
    target.removeEventListener('touchend', onEnd);
    target.removeEventListener('touchcancel', onCancel);
    target.removeEventListener('touchend', off);
    target.removeEventListener('touchcancel', off);
  };
  target.addEventListener('touchmove', onMove, { passive: false });
  target.addEventListener('touchend', onEnd);
  target.addEventListener('touchcancel', onCancel);
  target.addEventListener('touchend', off);
  target.addEventListener('touchcancel', off);
}

/** Движение выключено: системное «Уменьшить движение» или «Анимации» на 0%
 *  в настройках (класс no-motion на <html>, appearance.js). */
export const stillMotion = () => document.documentElement.classList.contains('no-motion')
  || matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Играть ли анимацию, которой нужен уровень «Анимаций» не ниже percent
 *  (25, 50, 75 или 100). Уровень лежит классами на <html>: ниже 100% —
 *  motion-calm, ниже 75% — ещё motion-lite, ниже 50% — ещё motion-min. */
export function motionAtLeast(percent) {
  if (stillMotion()) return false;
  const classes = document.documentElement.classList;
  if (percent > 75) return !classes.contains('motion-calm');
  if (percent > 50) return !classes.contains('motion-lite');
  if (percent > 25) return !classes.contains('motion-min');
  return true;
}

/** Номер урока для показа. В день со своими уроками они нумеруются по
 *  порядку вместе со школьными (place, edits.js); сам number не трогаем —
 *  по нему правки находят школьный урок. */
export const lessonNo = (lesson) => lesson?.place ?? lesson?.number ?? '';

/** Текст для вставки в HTML — и в содержимое, и в значение атрибута.
 *  Кавычки тоже: иначе «МОУ "Школа № 24"» в data-атрибуте обрывался на
 *  кавычке, а чужой текст (имя вложения в письме) мог дописать свой атрибут. */
export function esc(value) {
  return (value == null ? '' : String(value))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function* webLinks(text) {
  const pattern = /https?:\/\/[^\s<>"«»]+|(?<![\p{L}\p{N}_@/-])(?:[a-z][a-z0-9-]*\.)+(?:[a-z]{2,63})(?![a-z0-9_-])(?:[/?#][^\s<>"«»]*)?/giu;
  for (const match of text.matchAll(pattern)) {
    let label = match[0].replace(/[.,;:!?]+$/, '');
    while (label.endsWith(')') && label.split(')').length > label.split('(').length) {
      label = label.slice(0, -1).replace(/[.,;:!?]+$/, '');
    }
    const url = /^https?:\/\//i.test(label) ? label : `https://${label}`;
    try {
      if (!new URL(url).hostname) continue;
    } catch { continue; }
    yield { url, start: match.index, end: match.index + label.length };
  }
}

/** Экранирование плюс переносы строк и кликабельные ссылки. */
export function escRich(value, { compact = false } = {}) {
  const text = String(value ?? '');
  const plain = (part) => esc(part).replace(/\n/g, '<br>');
  let html = '';
  let offset = 0;
  for (const { url, start, end } of webLinks(text)) {
    const safe = esc(url);
    if (compact) {
      html += plain(text.slice(offset, start)) + `<a class="link" href="${safe}" target="_blank" rel="noopener noreferrer">${esc(new URL(url).hostname)}</a>`;
      offset = end;
      continue;
    }
    const before = text.slice(offset, start);
    const opening = before.match(/[\[(«][ \t]*$/)?.[0] ?? '';
    const punctuation = text.slice(end).match(/^[ \t]*[\])}».,;:!?]+/)?.[0] ?? '';
    const label = url.replace(/^https?:\/\//, '').split(/[?#]/, 1)[0].replace(/\/$/, '') || url;
    const shortLabel = label.length > 38 ? `${label.slice(0, 37)}…` : label;
    html += plain(before.slice(0, before.length - opening.length));
    html += `<span class="rich-link-group">${esc(opening)}<a class="link rich-link" href="${safe}" title="${safe}" target="_blank" rel="noopener noreferrer">${esc(shortLabel)}</a>${esc(punctuation.trimStart())}`
      + copyLinkButton('data-copy-rich-link', 'Скопировать ссылку') + '</span>';
    offset = end + punctuation.length;
  }
  return html + plain(text.slice(offset));
}

function copyLinkButton(attribute, label) {
  return copyButton(attribute, label, true);
}

export function markClass(mark) {
  if (String(mark || '').trim() === DUTY_MARK) return 'mark m2 duty';
  const digit = String(mark || '').match(/[2-5]/);
  return digit ? `mark m${digit[0]}` : 'mark';
}

/** С какого среднего ставится оценка — обычное правило «от 4,5 — пятёрка». */
export const DEFAULT_THRESHOLDS = { 5: 4.5, 4: 3.5, 3: 2.5 };

/** Цвет среднего балла по оценке, которая из него выходит. */
export function avgClass(value, thresholds = DEFAULT_THRESHOLDS) {
  const avg = Number(value) || 0;
  return avg >= thresholds[5] ? 'g5' : avg >= thresholds[4] ? 'g4' : avg >= thresholds[3] ? 'g3' : 'g2';
}

/** Заглушка загрузки. При обновлении свайпом экран не очищается — видно
 *  только индикатор сверху, а данные меняются на месте. → заменено ли. */
export function showLoading(container, html) {
  if (state.refreshing && container.childElementCount) return false;
  container.innerHTML = html || skeleton();
  return true;
}

/** Ошибка загрузки. При обновлении свайпом прежние данные остаются, а
 *  ошибка — плашкой; иначе карточка ошибки вместо содержимого. */
export function showFailure(container, error, html) {
  // «Сетевой город» объявлен недоступным (sgo.js) — карточка уже всё сказала,
  // показанные данные остаются без лишней плашки.
  // То же, если о простое школы уже сказали плашкой: одной хватит.
  if ((error.sgoDown || sgoSaid(error)) && container.childElementCount && !container.querySelector('.skeleton')) return;
  // Экран, который строится заново после свайпа: прежний останется (screens.js).
  if (state.freshScreen) state.screenFailed = true;
  if (state.refreshing && container.childElementCount && !container.querySelector('.skeleton')) {
    state.refreshFailed = true;
    banner(error.message, true, 5000);
    return;
  }
  container.innerHTML = html || `<p class="empty">${esc(error?.message || 'Не удалось загрузить данные')}</p>`;
}

export function skeleton(count = 5, section) {
  const ordinary = '<div class="skeleton" aria-hidden="true"></div>'.repeat(count);
  const winter = document.documentElement.dataset.holiday === 'winter' ? winterLoading(section) : '';
  return winter || `<div class="card loading-card" role="status" aria-label="Загрузка данных">${ordinary}</div>`;
}

let bannerTimer = 0;

/** Смахнуть плашку вверх или вбок; нажатие тоже закрывает. */
function bindBannerDismiss(el) {
  let x0 = 0, y0 = 0, dx = 0, dy = 0, active = false;
  el.addEventListener('touchstart', (event) => {
    const t = event.touches[0];
    x0 = t.clientX; y0 = t.clientY; dx = dy = 0; active = true;
    el.style.transition = 'none';
  }, { passive: true });
  el.addEventListener('touchmove', (event) => {
    if (!active) return;
    const t = event.touches[0];
    dx = t.clientX - x0;
    dy = Math.min(0, t.clientY - y0);
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    el.style.opacity = String(Math.max(0, 1 - Math.max(Math.abs(dx), -dy) / 160));
  }, { passive: true });
  el.addEventListener('touchend', () => {
    if (!active) return;
    active = false;
    el.style.transition = '';
    if (Math.abs(dx) > 60 || dy < -30) {
      el.style.transform = dy < -30 && Math.abs(dx) < 60
        ? 'translateY(-150%)' : `translateX(${dx > 0 ? 120 : -120}%)`;
      el.style.opacity = '0';
      setTimeout(() => banner(''), 150);
    } else {
      el.style.transform = '';
      el.style.opacity = '';
    }
  });
  el.addEventListener('click', () => banner(''));
}

/** Сообщение под шапкой. Закрывается нажатием или смахиванием; hideAfter
 *  (мс) — само гаснет: для «Отправлено» и подобного, иначе оно висело бы на
 *  всех вкладках. */
export function banner(text, isError, hideAfter = 0) {
  const el = $('banner');
  if (!el.dataset.dismiss) {
    el.dataset.dismiss = '1';
    bindBannerDismiss(el);
  }
  clearTimeout(bannerTimer);
  // Закрыли плашку о сохранённых данных — повторные запросы её не возвращают.
  if (!text && notice) dismissedNotice = notice;
  notice = '';
  el.textContent = text || '';
  el.style.transform = '';
  el.style.opacity = '';
  el.classList.toggle('error', Boolean(isError));
  el.classList.toggle('banner-toast', Boolean(hideAfter));
  el.hidden = !text;
  if (text && hideAfter) bannerTimer = setTimeout(() => banner(''), hideAfter);
}

/* ─────────────────────────── Без сети ─────────────────────────── */
// Одна плашка на всё приложение вместо разных сообщений на каждом экране.
// То, что без сети не работает (вложения, почта, вход), бледнеет, а
// касание объясняет почему. Отметки, свои задачи и настройки работают и так:
// они копятся в очереди (outbox.js) и уходят на сервер, когда сеть вернётся.

export const NO_INTERNET = 'Нет подключения к интернету';
// Что без сети не работает. Тот же список — в app.css (html.offline).
export const ONLINE_ONLY = [
  'a.attach', '[data-online]', '#refreshBtn', '#composeBtn', '#composeSend', '#aiFab',
  '.nav-item[data-tab="assistant"]', '#drawerAccount',
  '#drawerAssistant', '#drawerStatus', '#drawerExport', '#drawerFamily',
  '#drawerCalendar', '#drawerEvents', '#drawerReferences', '#drawerBug', '#drawerLogout', '#drawerApk',
  '.view-switch [data-view]', '[data-student]', '#pushToggle', '#keepFiles', '#sgoUpdates',
  '[data-answer-save]', '[data-answer-edit]', '[data-answer-clear]', '[data-answer-delete]',
  '[data-reference]', '.distance-join',
].join(', ');
const PROBE_EVERY_MS = 8000;
const PROBE_LIMIT_MS = 5000;
const ALTERNATE_ORIGIN = window.location?.hostname === 'sgoshka.ru' ? 'https://alt.sgoshka.ru' : '';
let alternateActive = false;

async function alternateFetch(path, init = {}) {
  if (!ALTERNATE_ORIGIN || navigator.onLine === false) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${ALTERNATE_ORIGIN}${base}${path}`, {
      ...init, cache: 'no-store', credentials: 'omit', signal: controller.signal,
    });
    const type = response.headers.get('Content-Type') || '';
    if (appDown(response) || response.headers.get('X-Netschool-Offline')
        || (path.includes('/api/') && !type.includes('application/json') && !type.includes('application/x-ndjson'))
        || (path.endsWith('/sw.js') && !healthyProbe(response))) return null;
    alternateActive = true;
    clearTimeout(probeTimer);
    probeTimer = setTimeout(probe, PROBE_EVERY_MS);
    return response;
  } catch { return null; }
  finally { clearTimeout(timer); }
}

let offline = !demo && navigator.onLine === false;
let outboxCount = 0;
let probeTimer = 0;
document.documentElement.classList.toggle('offline', offline);

/** Нет связи с сервером приложения: сети нет или он недоступен. */
export const isOffline = () => offline;

// Сервер приложения перезапускается (выкладка обновления): nginx или
// Cloudflare отвечают за него своей страницей 502/503. Раньше в этот момент
// экраны писали «Сервер приложения вернул некорректный ответ».
let updating = false;
const DOWN_STATUSES = [502, 503, 504, 520, 521, 522, 523, 524];
const appDown = (response) => response.headers.get('X-Netschool-Down') === '1'
  || (DOWN_STATUSES.includes(response.status) && !(response.headers.get('Content-Type') || '').includes('application/json'));
const healthyProbe = (response) => response.ok && !appDown(response)
  && !response.headers.get('X-Netschool-Offline')
  && response.headers.get('Content-Type')?.includes('javascript');
const UPDATING_TEXT = 'Приложение обновляется — через минуту всё заработает.';

const offlineTitle = () => (navigator.onLine === false ? 'Нет интернета'
  : updating ? 'Приложение обновляется' : 'Нет связи с сервером');
// Сеть есть, а сервер перезапускается — пишем про обновление, а не «нет интернета».
const isUpdating = () => updating && navigator.onLine !== false;
/** Почему нет связи — для плашек и карточек ошибок. */
export const noConnectionText = () => (isUpdating() ? 'Приложение обновляется' : NO_INTERNET);
const onlineOnlyText = () => (isUpdating()
  ? 'Приложение обновляется — это заработает через минуту'
  : 'Нет подключения к интернету — это заработает, когда появится сеть');

/** Сервер перезапускается: та же плашка, что без сети, со своим заголовком.
 *  Проверка связи раз в 8 секунд вернёт экраны, когда он поднимется. */
function serverDown() {
  const changed = !updating;
  updating = true;
  // Повторный вызов только переставляет проверку связи.
  const was = offline;
  setOffline(true);
  if (was && changed) paintOfflinePill();
}

// Плашка — кружок справа над панелью, как у решения в фоне (и на месте
// кнопки помощника: без сети она прячется). Раскрывается на три секунды,
// когда сеть пропала и по касанию — с заголовком; на две, когда изменение
// встало в очередь — одной строкой «1 изменение ждёт сети».
const PILL_OPEN_MS = 3000;
const PILL_BRIEF_MS = 2000;
let pillTimer = 0;

// Ширина плашки — по тексту, а не по текущей ширине переносимых строк:
// иначе каждое касание растягивало её ещё немного.
function fitOfflinePill(pill) {
  if (!pill.classList.contains('open')) { pill.style.width = ''; return; }
  const textEl = pill.querySelector('.net-pill-text');
  if (!textEl) return;
  const limit = Math.min(390, window.innerWidth - 24);
  // Подсказка про VPN переносится. Её scrollWidth зависит от текущей ширины
  // плашки, поэтому повторные касания иначе расширяют её снова и снова.
  if (textEl.querySelector('.vpn-hint')) {
    pill.style.width = `${limit}px`;
    textEl.style.width = `${limit - 68}px`;
    return;
  }
  const lines = [...textEl.children].filter((line) => line.offsetParent);
  const canvas = document.createElement('canvas');
  const measure = canvas.getContext('2d');
  const text = Math.max(0, ...lines.map((line) => {
    if (!measure) return line.scrollWidth;
    measure.font = getComputedStyle(line).font;
    return measure.measureText(line.textContent).width;
  }));
  const target = Math.min(limit, Math.max(220, Math.ceil(68 + text + 6)));
  pill.style.width = `${target}px`;
  textEl.style.width = `${target - 68}px`;
}

function openOfflinePill(brief = false) {
  const pill = $('netPill');
  if (!pill) return;
  // Уже раскрыта полностью — касание не сворачивает её до одной строки.
  pill.classList.toggle('brief', brief && !(pill.classList.contains('open') && !pill.classList.contains('brief')));
  pill.classList.add('open');
  requestAnimationFrame(() => fitOfflinePill(pill));
  clearTimeout(pillTimer);
  pillTimer = setTimeout(() => {
    pill.classList.remove('open');
    pill.style.width = '';
  }, pill.classList.contains('brief') ? PILL_BRIEF_MS : PILL_OPEN_MS);
}

function paintOfflinePill() {
  let pill = $('netPill');
  if (!offline) {
    clearTimeout(pillTimer);
    if (pill) {
      // Сеть вернулась — плашка тает, а не пропадает рывком.
      pill.removeAttribute('id');
      pill.classList.add('leaving');
      setTimeout(() => pill.remove(), 300);
    }
    return;
  }
  const fresh = !pill;
  if (fresh) {
    pill = document.createElement('button');
    pill.id = 'netPill';
    pill.type = 'button';
    pill.className = 'net-pill';
    pill.setAttribute('role', 'status');
    pill.addEventListener('click', () => openOfflinePill());
    // Одна строка остаётся до конца сворачивания: иначе текст прыгал.
    pill.addEventListener('transitionend', (event) => {
      if (event.propertyName === 'width' && !pill.classList.contains('open')) pill.classList.remove('brief');
    });
    document.body.append(pill);
  }
  const waiting = outboxCount
    ? `${outboxCount} ${plural(outboxCount, 'изменение ждёт', 'изменения ждут', 'изменений ждут')} сети`
    : 'Показано сохранённое';
  const vpnHint = navigator.onLine !== false && !updating
    ? 'Если включён VPN, смените сервер или отключите его' : '';
  pill.setAttribute('aria-label', `${offlineTitle()}. ${waiting}${vpnHint ? `. ${vpnHint}` : ''}`);
  const waitingForServer = updating && navigator.onLine !== false;
  pill.toggleAttribute('data-waiting-for-server', waitingForServer);
  pill.innerHTML = `<span class="net-pill-icon">${waitingForServer ? ICONS.updating : ICONS.offline}</span>`
    + `<span class="net-pill-text"><b>${offlineTitle()}</b><small>${waiting}</small>${vpnHint ? `<small class="vpn-hint">${vpnHint}</small>` : ''}</span>`
    + (outboxCount ? `<span class="net-pill-count">${outboxCount}</span>` : '');
  if (fresh) requestAnimationFrame(() => openOfflinePill());
  else fitOfflinePill(pill);
}

export function setOffline(value) {
  if (demo) return;
  clearTimeout(probeTimer);
  if (value || alternateActive) probeTimer = setTimeout(probe, PROBE_EVERY_MS);
  if (!value) updating = false;
  if (offline === value) return;
  offline = value;
  document.documentElement.classList.toggle('offline', value);
  paintOfflinePill();
  // Плашки «не удалось обновить» без сети ничего не добавляют к общей.
  if (value && notice) banner('');
  dismissedNotice = '';
  // Worker после обрыва минуту отдаёт сохранённое, не дожидаясь сети: сеть
  // вернулась — пусть снова спрашивает её.
  if (!value) navigator.serviceWorker?.controller?.postMessage('online');
  document.dispatchEvent(new CustomEvent('netschool:network', { detail: { offline: value } }));
}

/** Есть ли связь с сервером: короткий запрос мимо кэша worker. */
let probing = null;
// Был ответ из сохранённой копии worker, а не из сети.
let servedCached = false;
export function probe() {
  if (demo) return Promise.resolve(true);
  if (probing) return probing;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_LIMIT_MS);
  probing = fetch(`${base}/sw.js`, { method: 'HEAD', cache: 'no-store', signal: controller.signal })
    .then(async (response) => {
      if (!healthyProbe(response)) {
        if (await alternateFetch('/sw.js', { method: 'HEAD' })) {
          setOffline(false);
          return true;
        }
        if (appDown(response) && response.status < 520) serverDown();
        else setOffline(true);
        return false;
      }
      alternateActive = false;
      noticeVersion(response);
      const wasOffline = offline;
      setOffline(false);
      // Сеть есть, а показана копия worker (при запуске сеть проснулась позже
      // его ожидания, и минуту он отдаёт копии сразу). Раньше на этом всё и
      // кончалось: дневник так и оставался сохранённым. Снимаем с worker
      // отметку «нет сети» и перечитываем экран, как при возврате сети.
      if (servedCached && !wasOffline) {
        navigator.serviceWorker?.controller?.postMessage('online');
        document.dispatchEvent(new CustomEvent('netschool:network', { detail: { offline: false } }));
      }
      servedCached = false;
      return true;
    }, async () => {
      if (await alternateFetch('/sw.js', { method: 'HEAD' })) {
        setOffline(false);
        return true;
      }
      setOffline(true); return false;
    })
    .finally(() => { clearTimeout(timer); probing = null; });
  return probing;
}

if (!demo) {
  window.addEventListener('offline', () => setOffline(true));
  window.addEventListener('online', probe);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && offline) probe(); });
  document.addEventListener('netschool:outbox', ({ detail }) => {
    const more = detail.count > outboxCount;
    outboxCount = detail.count;
    paintOfflinePill();
    if (more) openOfflinePill(true);
  });
  if (offline) {
    if (document.body) paintOfflinePill();
    else document.addEventListener('DOMContentLoaded', paintOfflinePill, { once: true });
    probeTimer = setTimeout(probe, PROBE_EVERY_MS);
  }
  // Касание того, что без сети не работает: объяснение вместо ошибки.
  document.addEventListener('click', (event) => {
    if (!offline || !event.target.closest?.(ONLINE_ONLY)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    banner(onlineOnlyText(), true, 3500);
  }, true);
}

// Плашки о работе без связи: одна на состояние. Закрытая не всплывает при
// каждом следующем запросе, пока связь не вернётся.
let notice = '';
let dismissedNotice = '';
const NOTICE_HIDE_MS = 6000;

function showNotice(text) {
  if (notice === text || dismissedNotice === text) return;
  banner(text, false, NOTICE_HIDE_MS);
  notice = text;
}

// О том, что «Сетевой город» не отвечает, говорим один раз — плашкой или
// карточкой (sgo.js). Раньше плашка возвращалась после каждого ответа
// не от школы (/api/profile и др. снимали «закрыто») и после каждого
// обновления, а рядом вставала карточка. Снова — только когда школа
// ответила (markSgoUp) и потом опять пропала.
let sgoNoticed = false;

/** Об этой ошибке школы человеку уже сказано. */
export const sgoSaid = (error) => sgoNoticed && error?.source !== 'app' && error?.reason in WAIT_TEXTS;

/** Показали карточку простоя (sgo.js): плашка о том же уже не нужна. */
export function sgoNoticeShown() {
  if (notice && notice !== APP_SERVER_TEXT) banner('');
  sgoNoticed = true;
}

function clearNotices() {
  dismissedNotice = '';
  if (notice) banner('');
  dismissedNotice = '';
}

let unlockToken = '';
export function setUnlock(value) { unlockToken = value; }
export function unlock() { return unlockToken; }
// Вход был без сети: на 423 пробуем войти на сервере и повторить запрос.
let lockedHandler = null;
export function onLocked(handler) { lockedHandler = handler; }

const REQUEST_TIMEOUT_MS = 75000;
// Кэш моложе минуты — его только что получили со школьного сервера,
// перепроверять незачем.
const REVALIDATE_AFTER_S = 60;
const STALE_TEXT = 'Не удалось обновить дневник. Показаны сохранённые данные.';
// Школьный сервер не отвечает (техработы, сбой): ничего делать не нужно.
const APP_SERVER_TEXT = 'Не удалось подключиться к серверу приложения. Показаны сохранённые данные.';
const SERVER_TEXT = 'Не удалось подключиться к серверу «Сетевого города». Показаны сохранённые данные.';
// Причина неудачного обновления (reason от сервера) → текст плашки.
// Сюда — то, что пройдёт само: человеку делать ничего не нужно.
const WAIT_TEXTS = {
  server: 'Сервер «Сетевого города» недоступен. Показаны сохранённые данные — приложение само попробует подключиться позже.',
  esia: 'Госуслуги сейчас недоступны. Показаны сохранённые данные — приложение попробует позже.',
  rate_limit: '«Сетевой город» временно не пускает. Показаны сохранённые данные — приложение попробует позже.',
};
// А здесь без человека не обойтись: плашка с «Войти заново» и «Продолжить так».
const LOGIN_TEXTS = {
  credentials: '«Сетевой город» не принял логин или пароль — возможно, их сменили.',
  auth: 'Вход в «Сетевой город» истёк — нужно войти заново.',
  mfa: 'Нужно подтвердить вход в «Сетевой город».',
};
// Один запрос фоновой сверки на путь, даже если его ждут несколько экранов.
const revalidated = new Map();

/** Сервер сообщил о новом в дневнике: всё показанное снова сверить
 *  со школьным сервером при следующем открытии вкладки. */
export function forgetRevalidated() {
  revalidated.clear();
}

function staleBanner(show, reason, source) {
  // Без сети обновить нельзя ничего — об этом уже говорит общая плашка.
  if (show && offline) return;
  // Карточку простоя снимает только markSgoUp после ответа самой школы.
  if (!show) {
    clearNotices();
  }
  else if (LOGIN_TEXTS[reason]) loginFailedNotice(reason);
  else if (source === 'app') showNotice(APP_SERVER_TEXT);
  else if ($('sgoDown') || sgoNoticed) return;  // о простое школы уже сказано
  else {
    showNotice(WAIT_TEXTS[reason] || STALE_TEXT);
    sgoNoticed = true;
  }
  if (show && reason === 'server' && source !== 'app') sgoHint(true);
}

// Дневник грузится дольше SGO_SLOW_MS — спрашиваем, не лежит ли сервер
// школы по странице статуса (sgo.js). Дольше SGO_STUCK_MS — говорим «долго не
// отвечает» в любом случае: сервер бота ждёт школу при обновлении до минуты,
// и всё это время человек видел только крутящийся кружок.
const SGO_SLOW_MS = 8000;
const SGO_STUCK_MS = 20000;

// Запросы, на которые сервер бота отвечает сам, без «Сетевого города»: их
// простой школьного сервера не касается — ни подсказок, ни обрыва.
const OWN_PATHS = [
  '/api/moderation', '/api/schedule/', '/api/lock/', '/api/sgo/', '/api/account', '/api/profile', '/api/prefs', '/api/visit', '/api/notices/',
  '/api/push/', '/api/family', '/api/devices', '/api/live', '/api/notes', '/api/history',
  '/api/attachment-ticket', '/api/settings/', '/api/bug-report', '/api/assistant', '/api/view',
];
const touchesSgo = (path) => !OWN_PATHS.some((prefix) => path.startsWith(prefix));

// Сказали человеку, что «Сетевой город» недоступен (sgo.js), — дальше его не
// ждём: идущие запросы к нему обрываются, а пару минут новые не просят
// обновления (сервер бота отдаёт сохранённое сразу) и ждут не дольше 10 с.
// Раньше после карточки «недоступен» загрузка всё равно шла ещё минуту.
const SGO_DOWN_MS = 120000;
const SGO_DOWN_WAIT_MS = 10000;
let sgoDownUntil = 0;
let sgoRecoveryGeneration = 0;
const sgoRequests = new Set();

export const sgoDown = () => Date.now() < sgoDownUntil;

export function resetSgoWait() {
  sgoDownUntil = 0;
  sgoNoticed = false;
  sgoRecoveryGeneration += 1;
}

export function markSgoUp() {
  resetSgoWait();
  $('sgoDown')?.remove();
  if (isMyschool()) $('loginFailed')?.remove();
  document.dispatchEvent(new CustomEvent('netschool:sgo-up'));
}

export function markSgoDown() {
  sgoDownUntil = Date.now() + SGO_DOWN_MS;
  for (const controller of sgoRequests) {
    controller.sgoDown = true;
    controller.abort();
  }
  sgoRequests.clear();
}

const withoutRefresh = (path) => path.replace(/([?&])refresh=1(&|$)/, (_, lead, tail) => (tail ? lead : ''));

function sgoHint(failed = false, slow = false) {
  // Без сети не ответит никто — дело не в «Сетевом городе».
  if (demo || offline) return;
  const generation = sgoRecoveryGeneration;
  import('./sgo.js').then((module) => {
    if (generation === sgoRecoveryGeneration) module.checkServer({ failed, slow });
  }).catch(() => {});
}

// «Продолжить так» скрывает просьбу о повторном входе до закрытия приложения.
const LOGIN_FAILED_KEY = 'ns-login-failed-dismissed';

function loginFailedNotice(reason) {
  if ($('loginFailed') || $('accountScreen')) return;
  const myschool = isMyschool();
  if (myschool && isReadOnly()) return;
  const dismissKey = myschool ? `${LOGIN_FAILED_KEY}-myschool` : LOGIN_FAILED_KEY;
  try { if (sessionStorage.getItem(dismissKey)) return; } catch { /* приватный режим */ }
  const el = document.createElement('div');
  el.id = 'loginFailed';
  el.className = 'banner error login-failed';
  el.setAttribute('role', 'alert');
  const text = myschool
    ? 'Войдите заново в «Мою школу». В боте отправьте /login и выберите «Госуслуги Моя школа».'
    : LOGIN_TEXTS[reason];
  el.innerHTML = `<p>${text}</p>
    <div class="login-failed-actions">
      <button class="btn" data-sgo-relogin>${myschool ? 'Открыть бота' : 'Войти заново'}</button>
      <button class="btn outline" data-act="continue">Продолжить так</button>
    </div>`;
  el.querySelector('[data-act="continue"]').addEventListener('click', () => {
    try { sessionStorage.setItem(dismissKey, '1'); } catch { /* приватный режим */ }
    el.remove();
  });
  document.body.append(el);
}

/** Кнопка повторного входа в уведомлении и в карточке ошибки. */
async function relogin() {
  if (isMyschool()) {
    try {
      const { data } = await request('/api/account/config');
      if (!data.bot) throw new Error();
      if (initData && tg?.openTelegramLink) tg.openTelegramLink(data.bot);
      else location.assign(data.bot);
    } catch {
      banner('Не удалось открыть бота. Откройте его в Telegram и отправьте /login.', true);
    }
    return;
  }
  $('loginFailed')?.remove();
  const [{ showSgoLogin }, info] = await Promise.all([
    import('./account.js'), request('/api/account').then((r) => r.data).catch(() => ({})),
  ]);
  showSgoLogin(info);
}

document.addEventListener('click', (event) => {
  if (event.target.closest?.('[data-sgo-relogin]')) relogin();
});

/** NDJSON может разрезаться посередине строки и даже UTF-8 символа. */
async function readAssistantStream(response, onDelta, timeout = 100000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', text = '', result = null;
  // Решение задания пишется дольше ответа помощника — у него свой предел.
  const timer = setTimeout(() => reader.cancel(), timeout);
  const line = (raw) => {
    if (!raw.trim()) return;
    const event = JSON.parse(raw);
    if (result) throw new Error('Данные после конца ответа');
    if (event.type === 'delta') {
      text += event.text;
      onDelta?.(text);
    } else if (event.type === 'reset') {
      text = '';
      onDelta?.(text);
    } else if ('ok' in event) result = event;
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        line(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
      }
      if (done) break;
    }
    if (buffer.trim()) line(buffer);
    if (!result) throw new Error('Ответ прервался');
    return result;
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Сервер уже на другой версии (выкатили обновление) — update.js
 *  перезапустит приложение. Копии worker сюда не попадают: в них версия
 *  того дня, когда их сохранили. */
let newVersionSeen = "";
export function observedVersion() { return newVersionSeen; }
function noticeVersion(response) {
  const version = response.headers.get('X-Netschool-Version');
  if (demo || !version || !window.NETSCHOOL?.version || version === window.NETSCHOOL.version || version === newVersionSeen) return;
  newVersionSeen = version;
  document.dispatchEvent(new CustomEvent('netschool:newversion', { detail: { version } }));
}

/** Запрос к API с удостоверением личности и разбором ошибки. */
async function request(path, options = {}) {
  // Для FormData браузер сам ставит Content-Type с границей частей.
  const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = { ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...(options.headers || {}) };
  // initData подписана токеном бота — сервер доверяет ей больше, чем
  // токену из ссылки, поэтому шлём оба и приоритет отдаёт он.
  headers['X-Netschool-Client'] = initData ? 'telegram'
    : (window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true) ? 'pwa' : 'web';
  if (initData) headers['X-Telegram-Init-Data'] = initData;
  if (token) headers['X-Netschool-Token'] = token;
  if (unlockToken) headers['X-Netschool-Unlock'] = unlockToken;
  headers['X-Netschool-Tab'] = tabId;

  // Без предела запрос к зависшему школьному серверу крутил загрузку
  // бесконечно. Сервер сам отвечает не дольше минуты при обновлении.
  const controller = new AbortController();
  const watched = !options.method && touchesSgo(path);
  // Явный жест обновления должен проверить школу даже сразу после сбоя.
  if (watched && path.includes('refresh=1')) sgoDownUntil = 0;
  const down = watched && sgoDown();
  if (down) path = withoutRefresh(path);
  const method = options.method || 'GET';
  const canAlternate = ALTERNATE_ORIGIN && (method === 'GET' || method === 'HEAD');
  // These startup requests are bounded and the device token must be set on
  // this origin, not returned from the alternate with credentials omitted.
  const localStartup = ['/api/devices/own', '/api/app-icon/installation'].includes(path);
  const routeWrite = ALTERNATE_ORIGIN && !localStartup && path.startsWith('/api/')
    && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  // Определяем адрес до отправки изменения: после обрыва сервер уже мог его сохранить.
  if (routeWrite && !alternateActive && !(await probe())) {
    throw Object.assign(new Error(noConnectionText()), { reason: 'server', source: 'app', offline: true });
  }
  const writeOrigin = routeWrite && alternateActive ? ALTERNATE_ORIGIN : '';
  const timer = setTimeout(() => {
    if (down) controller.sgoDown = true;
    controller.abort();
  }, localStartup ? 4000
    : path.startsWith('/api/lock/') ? 10000 : down ? SGO_DOWN_WAIT_MS
    : canAlternate && !alternateActive ? 8000 : REQUEST_TIMEOUT_MS);
  if (watched) sgoRequests.add(controller);
  const slow = watched && !down ? setTimeout(sgoHint, SGO_SLOW_MS) : 0;
  const stuck = watched && !down ? setTimeout(() => sgoHint(true, true), SGO_STUCK_MS) : 0;
  const { onFresh, onDelta, streamTimeout, retried, networkRetried, ...init } = options;
  let response;
  try {
    if (canAlternate && alternateActive) response = await alternateFetch(path, { ...init, headers });
    if (!response) response = await fetch(writeOrigin + base + path, {
      ...init, headers, cache: 'no-store', signal: controller.signal,
      ...(writeOrigin ? { credentials: 'omit', redirect: 'error' } : {}),
    });
    if (canAlternate && (appDown(response) || response.headers.get('X-Netschool-Offline'))) {
      response = await alternateFetch(path, { ...init, headers }) || response;
    }
  } catch (error) {
    if (canAlternate) response = await alternateFetch(path, { ...init, headers });
    if (response) setOffline(false);
    else {
      if (controller.sgoDown) {
        throw Object.assign(new Error('«Сетевой город» сейчас не отвечает — попробуйте позже.'),
          { reason: 'server', sgoDown: true });
      }
      // Соединение оборвалось сразу (iPhone после сна, смена сети) — чтение
      // повторяем один раз, прежде чем говорить, что сервер недоступен.
      // Уже известно, что связи нет, — не ждём зря: показываем сохранённое.
      if (error.name !== 'AbortError' && !init.method && !networkRetried && !offline) {
        clearTimeout(timer);
        await new Promise((resolve) => setTimeout(resolve, 700));
        return request(path, { ...options, networkRetried: true });
      }
      // Оба адреса недоступны — показываем сохранённое и совет про VPN.
      if (canAlternate || error.name !== 'AbortError' || navigator.onLine === false) setOffline(true);
      if (offline && !updating && navigator.onLine !== false) probe();
      const failure = new Error(offline ? noConnectionText()
        : error.name === 'AbortError'
          ? 'Сервер приложения не ответил вовремя. Проверьте интернет и повторите попытку.'
          : 'Не удалось подключиться к серверу приложения. Проверьте интернет и повторите попытку.');
      failure.reason = 'server';
      failure.source = 'app';
      failure.offline = offline;
      throw failure;
    }
  } finally {
    sgoRequests.delete(controller);
    clearTimeout(timer);
    clearTimeout(slow);
    clearTimeout(stuck);
  }

  if (appDown(response)) {
    if (canAlternate && response.status >= 520) {
      setOffline(true);
      throw Object.assign(new Error(noConnectionText()),
        { reason: 'server', source: 'app', offline: true });
    }
    // Перезапуск длится секунды — чтение повторяем один раз, прежде чем сказать.
    if (!init.method && !networkRetried && !offline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return request(path, { ...options, networkRetried: true });
    }
    serverDown();
    // source 'app' — изменение встанет в очередь и уйдёт, когда сервер поднимется.
    throw Object.assign(new Error(UPDATING_TEXT), { reason: 'server', source: 'app', offline: true, updating: true });
  }
  if (alternateActive && !response.url?.startsWith(ALTERNATE_ORIGIN)) alternateActive = false;

  let payload;
  try {
    payload = response.headers.get('Content-Type')?.includes('application/x-ndjson')
      ? await readAssistantStream(response, onDelta, streamTimeout)
      : await response.json();
  } catch {
    throw Object.assign(new Error('Сервер приложения вернул некорректный ответ. Повторите попытку позже.'), { reason: 'server', source: 'app' });
  }
  if (!response.ok || !payload.ok) {
    if (payload.reason === 'locked' && lockedHandler && !retried && !path.startsWith('/api/lock/') &&
        await lockedHandler()) {
      return request(path, { ...options, retried: true });
    }
    const error = new Error(payload.error || `Ошибка ${response.status}`);
    error.reason = payload.reason;
    // Сохранённых данных нет — экран покажет ошибку, а уведомление даст войти.
    if (LOGIN_TEXTS[error.reason]) loginFailedNotice(error.reason);
    if (error.reason === 'server' && !path.startsWith('/api/sgo/')) sgoHint(true);
    throw error;
  }
  if (response.headers.get('X-Netschool-Offline')) {
    // Ответ из копии service worker: сеть не ответила вовремя. Проверяем,
    // есть ли она вообще, — без неё общая плашка.
    servedCached = true;
    if (response.headers.get('X-Netschool-Offline') === 'down') serverDown();
    if (!offline) probe();
    return { ...payload, offline: true, stale: false };
  }
  // Первый запрос при установке и ответы зеркала могут пройти мимо worker.
  if (!initData && token && method === 'GET' && /^\/api\/(diary|marks|history|homework|schedule)(?:[/?]|$)/.test(path)) {
    try {
      const key = new URL(base + path, location.origin);
      key.searchParams.delete('refresh');
      if (key.searchParams.has('week_start')) key.searchParams.delete('week');
      const headers = new Headers(response.headers);
      headers.delete('Content-Encoding');
      headers.delete('Content-Length');
      const cache = await caches.open('ns-offline-v2');
      if (!payload.partial || !(await cache.match(key.href))) {
        await cache.put(key.href, new Response(JSON.stringify(payload), { headers }));
      }
    } catch { /* storage unavailable */ }
  }
  // Ответ пришёл по сети — связь есть.
  setOffline(false);
  noticeVersion(response);
  // У кэшированного ответа есть age. Только ответ самой школы снимает
  // сообщение о простое; /profile и сохранённая копия ничего не доказывают.
  if (watched && payload.stale === false && payload.age == null) markSgoUp();
  return payload;
}

/** Время последней успешной загрузки данных из школы. */
export function dataTimeLabel(payload) {
  if (demo) return "";
  const timestamp = payload?.updated_at;
  const date = timestamp ? new Date(timestamp) : null;
  const time = date && !Number.isNaN(date.getTime())
    ? date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : 'время неизвестно';
  const status = payload?.refreshing ? ' · обновляем…' : payload?.stale || payload?.offline ? ' · сохранённые данные' : '';
  return `<p class="muted small" role="status">Данные: ${time}${status}</p>`;
}

/** Файл с сервера (например, выгрузка оценок) с тем же удостоверением, что у API. */
export async function apiBlob(path) {
  const headers = {};
  headers['X-Netschool-Client'] = initData ? 'telegram'
    : (window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true) ? 'pwa' : 'web';
  if (initData) headers['X-Telegram-Init-Data'] = initData;
  if (token) headers['X-Netschool-Token'] = token;
  if (unlockToken) headers['X-Netschool-Unlock'] = unlockToken;
  headers['X-Netschool-Tab'] = tabId;
  let response;
  try {
    response = await fetch(base + path, { headers, cache: 'no-store' });
  } catch {
    throw new Error('Не удалось подключиться к серверу приложения. Проверьте интернет и повторите попытку.');
  }
  if (!response.ok) {
    let message = `Ошибка ${response.status}`;
    try { message = (await response.json()).error || message; } catch { /* не JSON */ }
    throw new Error(message);
  }
  const disposition = response.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/);
  return { data: await response.blob(), name: match ? decodeURIComponent(match[1]) : '' };
}

const withRefresh = (path) => path.includes('refresh=1') ? path : `${path}${path.includes('?') ? '&' : '?'}refresh=1`;

/** Сверить показанные сохранённые данные со школьным сервером.
 *  Новое — отдаём в onFresh и сообщаем экранам событием netschool:fresh. */
let syncing = 0;

/** Тонкая полоса под шапкой, пока сверяем данные со школьным сервером. */
export function syncStarted() {
  syncing += 1;
  document.documentElement.classList.add('syncing');
}

export function syncFinished() {
  syncing = Math.max(0, syncing - 1);
  if (!syncing) document.documentElement.classList.remove('syncing');
}

function revalidate(path, shown, onFresh, trackStatus) {
  let task = revalidated.get(path);
  if (!task) {
    syncStarted();
    task = revalidateNow(path).finally(() => {
      if (revalidated.get(path) === task) revalidated.delete(path);
      syncFinished();
    });
    revalidated.set(path, task);
  }
  task.then(fresh => {
    if (!fresh) {
      if (trackStatus) onFresh({ ...shown, stale: true, refreshing: false });
      return;
    }
    const changed = JSON.stringify(fresh.data) !== JSON.stringify(shown.data);
    if (changed || trackStatus) onFresh(fresh);
    if (changed) document.dispatchEvent(new CustomEvent('netschool:fresh', { detail: path }));
  }).catch(() => {});
}

async function revalidateNow(path) {
  const startedAt = Date.now();
  let fresh;
  try {
    fresh = await request(withRefresh(path));
  } catch (error) {
    staleBanner(true, error.reason, error.source);
    return null;
  }
  // Сервер ещё ждёт школу (refreshing): обновление идёт у него в фоне и
  // скоро ляжет в кэш. Раньше на этом сдавались — новое появлялось только
  // после ручного обновления жестом. Переспрашиваем без refresh=1: свежий
  // кэш сервер отдаёт сразу, а новое обновление не запускает.
  for (let attempt = 0; fresh.stale && fresh.refreshing && attempt < 4; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
    try {
      fresh = await request(path);
    } catch {
      break;
    }
  }
  // Школьный сервер не ответил — на экране остаются сохранённые данные.
  if (fresh.stale || fresh.offline) {
    staleBanner(true, fresh.reason);
    // Не дождались свежего и без причины (сервер всё ещё ждал школу) — это
    // тоже «школа не ответила»: пусть sgo.js скажет, что с сервером.
    if (fresh.stale && fresh.reason !== 'server' && fresh.reason !== 'auth') sgoHint(true);
    return null;
  }
  // После фонового обновления сервер может вернуть уже свежий кэш.
  // Он подтверждает восстановление, только если записан после нашей попытки.
  if (touchesSgo(path) && (fresh.age == null || fresh.age <= Math.floor((Date.now() - startedAt) / 1000) + 1)) markSgoUp();
  staleBanner(false);
  return fresh;
}

/** Запрос к API. Сохранённые сервером данные показываются сразу; если
 *  передан onFresh, устаревшие тут же сверяются со школьным сервером. */
export async function api(path, options = {}) {
  if (demo) {
    // Демо: данные выдумывает браузер, сервер не участвует.
    const { demoApi } = await import('./demo.js');
    return demoApi(path, options);
  }
  if (state.freshScreen && !options.method && touchesSgo(path) && !path.includes('refresh=1')) path = withRefresh(path);
  let payload = await request(path, options);

  // offline — копия из service worker: при запуске на iPhone сеть
  // просыпается дольше его ожидания, и он отдаёт сохранённое. Такую копию
  // тоже сверяем: refresh=1 он всегда отправляет в сеть.
  const outdated = payload.stale || payload.offline || (payload.age ?? 0) > REVALIDATE_AFTER_S;
  const canRevalidate = !options.method && !sgoDown();
  if (outdated && canRevalidate && (!path.includes("refresh=1") || payload.refreshing)) {
    if (options.onFresh) {
      const [route, query] = path.split("?");
      const params = new URLSearchParams(query);
      params.delete("refresh");
      const key = route + (params.size ? "?" + params : "");
      revalidate(key, payload, options.onFresh, options.trackStatus);
      return options.trackStatus ? { ...payload, refreshing: true } : payload;
    }
    // Экрану без перерисовки отдаём сразу свежее, если сервер успевает.
    if (payload.stale) {
      try {
        payload = await request(withRefresh(path));
      } catch {
        /* остаётся сохранённое */
      }
    }
  }
  // Обновление жестом: сервер ждал школу минуту и так и не дождался
  // (refreshing) — для человека это та же неудача, а не «всё хорошо».
  if (payload.stale && (!payload.refreshing || path.includes('refresh=1'))) staleBanner(true, payload.reason || 'server');
  else if ('data' in payload && !payload.stale) staleBanner(false);
  return payload;
}

/** Открыт дневник ученика, пригласившего на просмотр (viewing.py): только
 * чтение. Класс ставит boot.js по /api/account ещё до загрузки экранов. */
export function isReadOnly() {
  return document.documentElement.classList.contains('view-mode');
}

/** Дневник из «Госуслуги Моя школа»: нет почты и объявлений. Класс ставит boot.js
 * по /api/account, как и view-mode. */
export function isMyschool() {
  return document.documentElement.classList.contains('myschool-mode');
}

/** Попытка что-то изменить при просмотре: подсказка вместо запроса. */
export function refuseReadOnly() {
  if (!isReadOnly()) return false;
  banner('Это просмотр дневника ученика — менять в нём ничего нельзя', true);
  return true;
}

// Билет выдаётся для конкретного скачивания перед открытием браузера.
async function downloadTicket(resource, report) {
  const params = new URLSearchParams({ resource });
  if (report) params.set('report', report);
  const { data } = await api(`/api/attachment-ticket?${params}`);
  return data.ticket;
}

export async function openDownload(resource, buildUrl, report) {
  const tab = (initData && tg?.openLink) || appleStandalone() ? null : window.open('about:blank', '_blank');
  if (tab) tab.opener = null;
  try {
    const ticket = await downloadTicket(resource, report);
    const url = new URL(buildUrl(ticket), location.href).href;
    if (tab) tab.location.replace(url);
    else if (initData && tg?.openLink) openExternal(url);
    else location.assign(url);
    return true;
  } catch {
    tab?.close();
    return false;
  }
}

export function attachmentUrl(id, name, ticket) {
  const filename = name ? `&name=${encodeURIComponent(name)}` : '';
  const filesOrigin = appleStandalone() && location.hostname === 'alt.sgoshka.ru'
    ? attachmentHost() || 'https://sgoshka.ru'
    : ['sgoshka.ru', 'www.sgoshka.ru', 'alt.sgoshka.ru'].includes(location.hostname)
    ? 'https://alt.sgoshka.ru' : undefined;
  return fileUrl(`attachment/${id}`, filename, ticket, filesOrigin);
}

export function androidApkUrl(ticket) {
  return `${alternateActive ? ALTERNATE_ORIGIN : ''}${base}/api/admin/android.apk?ticket=${encodeURIComponent(ticket)}`;
}

export function exportUrl(scope, report, ticket) {
  return fileUrl(`export/${scope}`, `&report=${encodeURIComponent(report)}`, ticket);
}

function fileUrl(path, extra, ticket, filesOrigin) {
  const credential = `ticket=${encodeURIComponent(ticket)}`;
  // Страница ожидания, а не сам файл: она показывает загрузку и ошибку,
  // пока перегруженный сервер школы отдаёт вложение.
  const pwaHost = attachmentHost();
  const host = filesOrigin ?? (alternateActive ? ALTERNATE_ORIGIN : pwaHost);
  // via=pwa: страница вложения подскажет нажать компас «Открыть в Safari».
  let via = '';
  if (appleStandalone()) {
    if (host && host !== location.origin) via = '&via=pwa';
    else if (filesOrigin) via = '&via=standalone';
  }
  const root = document.documentElement;
  const scheme = getComputedStyle(root).colorScheme;
  const theme = scheme === 'dark' || scheme === 'light' ? scheme : root.dataset.theme
    || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  return `${host}${base}/${path}?${credential}${extra}${via}&theme=${theme}`;
}

// В установленном на iPhone приложении (PWA) ссылка на свой домен
// открывается внутри него, а там pptx и docx не показать — только
// «Открыть в…». Ссылку на другой домен того же сервера iOS открывает во
// встроенном Safari: он предлагает просмотреть или сохранить файл, а
// компас переносит в обычный Safari. Билет на вложения к домену не привязан.
// Только iPhone и iPad: на Android Chrome и в установленном приложении
// сам скачивает файл и предлагает открыть, а во вкладке другого домена
// компаса нет — подсказка про него только запутала бы.
function appleStandalone() {
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  // iPad с iPadOS 13 представляется Mac-ом, но у Mac нет сенсорного экрана.
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return standalone && apple;
}

function attachmentHost() {
  if (!appleStandalone()) return '';
  const hosts = window.NETSCHOOL.attachmentHosts || [];
  return hosts.find((host) => host !== location.origin) || '';
}

export function attachmentsHtml(items) {
  if (!items || !items.length) return '';
  return items
    .map(
      (item) =>
        `<div class="attach-row"><a class="attach" href="#" data-attach="${esc(item.id)}" data-name="${esc(item.name)}" target="_blank" rel="noopener">${ICONS.clip}<span class="attach-name">${esc(item.name)}</span></a>`
        + (demo ? '' : copyLinkButton('data-copy-attachment data-online', 'Скопировать ссылку на вложение (3 часа)'))
        + '</div>'
    )
    .join('');
}

export function errorCard(error, retryId) {
  // Без сети — одинаково на всех экранах: сохранённого здесь ещё нет.
  if (error.offline || (offline && error.source === 'app')) {
    return `<div class="card error-card offline-card">
      <p><b>${noConnectionText()}</b></p>
      <p class="muted small">Этого ещё нет на устройстве — откроется, ${isUpdating() ? 'как только сервер обновится' : 'когда появится сеть'}.</p>
      ${retryId ? `<button class="btn outline" id="${retryId}">Повторить</button>` : ''}
    </div>`;
  }
  const needsLogin = (error.reason === 'login' || Boolean(LOGIN_TEXTS[error.reason]))
    && !(isMyschool() && isReadOnly());
  return `<div class="card error-card">
      <p>${esc(String(error.message).replace(/\s*Войти заново: \/login$/, ''))}</p>
      ${needsLogin ? `<button class="btn outline" data-sgo-relogin>${isMyschool() ? 'Открыть бота' : 'Войти заново'}</button>` : ''}
      ${retryId ? `<button class="btn" id="${retryId}">Повторить</button>` : ''}
    </div>`;
}

/* ─────────────────────── Оценки и пропуски ─────────────────────── */

/** Отметки посещаемости: в официальном приложении они пишутся текстом
 * в карточке урока («Пропуск по болезни»), а не рамкой, как оценка. */
export const ABSENCES = {
  'Б': 'Пропуск по болезни',
  'УП': 'Пропуск по уважительной причине',
  'НП': 'Пропуск без причины',
  'Н': 'Пропуск',
  'ОТ': 'Отсутствовал',
  'ОП': 'Опоздал',
  'ОСВ': 'Освобождён',
};

export function absenceText(mark) {
  return ABSENCES[String(mark || '').trim().toUpperCase()] || '';
}

export function isAbsence(mark) {
  return Boolean(absenceText(mark));
}

export function observedTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

/** Средневзвешенный балл по числовым оценкам. null — считать не из чего. */
/** Точка — долг: работа не сдана в срок. Журнал «Сетевого города» считает
 *  её двойкой, поэтому и здесь она входит в средний как «2». */
export const DUTY_MARK = '•';

/** Числовое значение оценки для средних: точка — 2, остальное как есть. */
export function markValue(mark) {
  return String(mark ?? '').trim() === DUTY_MARK ? 2 : Number(mark);
}

export function weightedAverage(marks) {
  let total = 0;
  let weights = 0;
  for (const mark of marks) {
    if (mark.type === "Посещаемость") continue;
    const value = markValue(mark.mark);
    if (!Number.isFinite(value) || value < 1 || value > 5) continue;
    const weight = Number(mark.weight) > 0 ? Number(mark.weight) : 1;
    total += value * weight;
    weights += weight;
  }
  return weights ? total / weights : null;
}

export function formatAverage(value) {
  return value == null ? '-' : value.toFixed(2).replace('.', ',');
}

/* ─────────────────────────── Даты ─────────────────────────── */

export const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
export const MONTHS = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

export function isoToday() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function pad(n) {
  return n < 10 ? `0${n}` : String(n);
}

export function parseIso(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function shortDate(iso) {
  const date = parseIso(iso);
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}`;
}

export function longDate(iso) {
  const date = parseIso(iso);
  return `${WEEKDAYS[(date.getDay() + 6) % 7]}, ${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

export const WEEKDAYS_FULL = [
  'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье',
];
const WEEKDAYS_ACC = [
  'понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу', 'воскресенье',
];

export function weekdayIndex(iso) {
  return (parseIso(iso).getDay() + 6) % 7;
}

/** «30 сентября» */
export function dayMonth(iso) {
  const date = parseIso(iso);
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

/** «на среду, 30 сентября» — подзаголовок экранов задания и оценки. */
export function forDate(iso) {
  return `на ${WEEKDAYS_ACC[weekdayIndex(iso)]}, ${dayMonth(iso)}`;
}

/** «Среда, 30 сентября» */
export function fullDate(iso) {
  return `${WEEKDAYS_FULL[weekdayIndex(iso)]}, ${dayMonth(iso)}`;
}

export function addDays(iso, days) {
  const date = parseIso(iso);
  date.setDate(date.getDate() + days);
  return isoOf(date);
}

export function isoOf(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** «1 урок», «2 урока», «5 уроков». */
export function plural(count, one, few, many) {
  if (count % 100 >= 11 && count % 100 <= 14) return many;
  const last = count % 10;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

/** Понедельник недели, в которую попадает дата. */
export function mondayOf(iso) {
  return addDays(iso, -weekdayIndex(iso));
}

/** На сколько недель дата отстоит от текущей. */
export function weekOffsetOf(iso) {
  const diff = parseIso(mondayOf(iso)) - parseIso(mondayOf(isoToday()));
  return Math.round(diff / (7 * 24 * 3600 * 1000));
}

/** Крутилка на вложении, пока файл качается: школьный сервер отдаёт его
 *  секундами, и без неё было непонятно, нажалось или зависло. */
function attachBusy(link, busy) {
  link.classList.toggle('loading', busy);
  link.setAttribute('aria-busy', String(busy));
}

// Вложения открываются во внешнем браузере: там их можно посмотреть, сохранить
// и переслать. Внутри Telegram — через openLink, иначе он открыл бы файл в
// своём окне; в установленном приложении — обычной ссылкой в новой вкладке.
document.addEventListener('click', async event => {
  const copy = event.target.closest('[data-copy-rich-link], [data-copy-attachment]');
  if (copy) {
    const link = copy.previousElementSibling;
    copy.disabled = true;
    try {
      const clipboard = navigator.clipboard;
      if (!clipboard) throw new Error('Clipboard unavailable');
      if (copy.hasAttribute('data-copy-attachment')) {
        const { attach: id, name } = link.dataset;
        const url = downloadTicket(`/api/attachment/${id}`).then(ticket =>
          new URL(attachmentUrl(id, name, ticket), location.href).href);
        // Safari требует начать запись до завершения сетевого запроса.
        if (typeof ClipboardItem !== 'undefined' && clipboard.write) {
          const contents = url.then(value => new Blob([value], { type: 'text/plain' }));
          await Promise.all([contents, clipboard.write([new ClipboardItem({ 'text/plain': contents })])]);
        } else {
          await clipboard.writeText(await url);
        }
        confirmCopy(copy);
        banner('Ссылка скопирована · действует 3 часа', false, 3000);
      } else {
        await clipboard.writeText(link.getAttribute('href'));
        confirmCopy(copy);
      }
    } catch {
      banner('Не удалось скопировать ссылку', true, 3000);
    } finally {
      copy.disabled = false;
    }
    return;
  }
  const link = event.target.closest('a.attach');
  if (!link) return;
  if (demo) {
    event.preventDefault();
    banner('В демо вложения не открываются', false, 2000);
    return;
  }
  if (link.classList.contains('loading')) {
    event.preventDefault();
    return;
  }
  attachBusy(link, true);
  const done = () => attachBusy(link, false);
  document.addEventListener('visibilitychange', done, { once: true });
  setTimeout(done, 8000);
  event.preventDefault();
  const { attach: id, name } = link.dataset;
  const opened = await openDownload(`/api/attachment/${id}`, ticket => attachmentUrl(id, name, ticket));
  if (!opened) {
    done();
    banner('Не удалось открыть вложение', true);
  }
});

export function openExternal(url) {
  const absolute = new URL(url, location.href).href;
  if (initData && tg?.openLink) tg.openLink(absolute, { try_instant_view: false });
  else window.open(absolute, '_blank', 'noopener');
}
