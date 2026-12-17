// Настройки: ученик, оформление, уведомления, калькулятор. В классическом
// дизайне — выдвижное меню ☰, как в официальном приложении; в новом —
// вкладка «Настройки» с ещё одним разделом: какие вкладки в нижней панели.
'use strict';

import { $, ONLINE_ONLY, androidApkUrl, api, banner, demo, esc, initData, motionAtLeast, openDownload, state } from './core.js';
import {
  canUseWinter, isWinter, saveWinter, saveWinterAuto, isUnity, saveUnity, isGtaViEventActive, isGtaViEventTheme, selectedViceCity, saveViceCity, setViceCityAccess, setHalloweenAccess, setWinterAccess,
  ACCENTS, applyAccent, applyMotion, currentAccent, forgetAccent, HALLOWEEN_ACCENTS, halloweenAccent, isHalloween, isNewDesign, motionChosen, motionLevel, rememberAccent, saveAccent, saveAnswers, saveBells, saveConfetti, savedAccents, saveDesign, saveHalloween, saveHalloweenAccent, saveHomeworkStatus, saveMotion, saveWeekends, showAnswers, showBells, showConfetti, showHomeworkStatus, showWeekends, syncChromeColor, weakDevice,
} from './appearance.js';
import { bindWinterDecorationList, pauseWinterForPicker, setWinterDecoration, setWinterPalette, winterSettings } from './winter.js';
import { bindWinterPreview } from './winter-preview.js';
import { ICONS } from './icons.js';
import { smoothRepaint } from './motion.js';
import { loadCalc } from './calc.js';
import { openAssistant } from './assistant.js';
import { availableTabs, MAX_TABS, navTabs, resetTabs, saveTabs, TAB_NAMES } from './tabs.js';
import { pushScreen, syncBackButton } from './screens.js';
import { notify, select, tap } from './haptics.js';
import { flushPrefs, getPref, setPref } from './prefs.js';
import { openRetro, RETRO_AUTHOR_URL } from './retro.js';
import { closeSheet, openSheet, sheetOpen } from './sheet.js';
import { openBugReport } from './bugreport.js';
import { openLockSettings } from './lock.js';
import { openInBrowser, openInstallGuide } from './install.js';
import { pendingOps, send } from './outbox.js';
import { BELL_SHIFTS, bellShift } from './timer.js';
import { syncGtaViEvent } from './gta-event.js';
import { openCalendar } from './caldav.js';
import { openFamily } from './family.js';
import { openHistory } from './history.js';
import { bindPushToggle, pushHowto, pushRow, syncNowhere, unsubscribePush } from './push.js';
import { openExport } from './reports.js';
import { switchStudent } from './students.js';
import { countdownShown, saveCountdown } from './countdown.js';
import { saveSwipeBack, saveSwipeFromRight, swipeBackMode, swipeFromRight } from './swipeback.js';
import { openWhatsNew, whatsNewRow } from './whatsnew.js';
import { openSearch } from './search.js';
import { openChildren } from './children.js';
import { openScheduleImage } from './schedimage.js';

export async function loadProfile(force = false) {
  if (state.profile && !force) return state.profile;
  const { data, offline } = await api('/api/profile');
  // Переключённое без сети ещё не дошло до сервера (outbox.js).
  for (const { path, body } of pendingOps('settings:')) {
    if (data.notifications) Object.assign(data.notifications, localSettings(path, body));
  }
  state.profile = data;
  setViceCityAccess(data.vice_city);
  setHalloweenAccess(data.vice_city && data.halloween);
  setWinterAccess(!offline && data.winter === true);
  window.dispatchEvent(new CustomEvent('netschool:profile', { detail: data }));
  return data;
}

/** Что сервер записал бы в notifications по запросу настройки уведомлений. */
function localSettings(path, body) {
  if (path.endsWith('/notifications')) return { [body.key]: body.value };
  if (path.endsWith('/reminder')) return { reminder_hour: body.hour };
  if (path.endsWith('/marks-filter')) return { marks_filter: body.values.length >= 4 ? [] : [...body.values].sort() };
  return {};
}

/** Настройка уведомлений: сразу или, без сети, в очередь. → notifications.
 *  was — прежнее значение: вернули как было — отправлять нечего. */
async function saveSettings(id, path, body, was) {
  const { queued, data } = await send(`settings:${id}`, path, body, was);
  return queued ? { ...state.profile.notifications, ...localSettings(path, body) } : data;
}

/** Часовой пояс берём у устройства: «сегодня» и время уведомлений
 *  считаются по нему. Сервер обновляется, только когда пояс сменился. */
export async function syncTimezone(profile) {
  if (demo || !profile?.timezone) return;
  let zone = '';
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return;
  }
  if (!zone || zone === profile.timezone) return;
  try {
    await api('/api/settings/timezone', { method: 'POST', body: JSON.stringify({ timezone: zone }) });
    profile.timezone = zone;
  } catch {
    /* неизвестный серверу пояс — остаётся прежний */
  }
}

function currentTheme() {
  const theme = getPref('theme');
  return ['light', 'dark'].includes(theme) ? theme : 'auto';
}

export function applyStoredTheme() {
  const theme = currentTheme();
  const root = document.documentElement;
  if (theme === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
  root.style.removeProperty('background');
  root.style.removeProperty('--boot-bg');
  // «Анимации» могли выключить на другом устройстве — приходит с настройками.
  applyMotion();
  syncChromeColor();
}

/** Куда рисовать настройки: вкладка в новом дизайне, меню ☰ в классическом. */
const settingsRoot = () => $(isNewDesign() ? 'settingsContent' : 'drawerBody');

window.addEventListener('netschool:winter-season', () => {
  if (state.profile && settingsRoot().querySelector('#winterAuto')
      && (isDrawerOpen() || document.querySelector('#panel-settings.active'))) render();
});

export function isDrawerOpen() {
  return $('drawer').classList.contains('open');
}

export function closeDrawer() {
  if (!isDrawerOpen()) return;
  $('drawer').classList.remove('open');
  syncBackButton();
}

export async function openDrawer() {
  tap();
  $('drawer').classList.add('open');
  syncBackButton();
  await loadSettings();
}

/** Настройки: вкладка «Настройки» или меню ☰. Профиль нужен для имени,
 *  детей и уведомлений. */
export async function loadSettings(force = false) {
  const panel = settingsRoot();
  if (!state.profile || force) {
    if (!state.profile) panel.innerHTML = '<div class="muted small">Загрузка…</div>';
    try {
      await loadProfile(force);
    } catch (error) {
      panel.innerHTML = `<div class="muted small">${esc(error.message)}</div>`;
      return;
    }
  }
  render();
}

/** Нижняя панель: включённые вкладки по порядку, за ними выключенные. */
function tabRows() {
  const on = navTabs();
  const off = availableTabs().filter((tab) => !on.includes(tab));
  const row = (tab, enabled, index) => `<div class="tab-row ${enabled ? '' : 'off'}" data-tab-row="${tab}">
      <input type="checkbox" switch class="switch" data-tab-on="${tab}" ${enabled ? 'checked' : ''} ${tab === 'settings' ? 'disabled' : ''} aria-label="${TAB_NAMES[tab]}">
      <span class="tab-row-name">${TAB_NAMES[tab]}</span>
      ${enabled ? `<button class="tab-move" data-tab-move="${tab}" data-dir="-1" aria-label="Выше" ${index === 0 ? 'disabled' : ''}>${ICONS.up}</button>
      <button class="tab-move down" data-tab-move="${tab}" data-dir="1" aria-label="Ниже" ${index === on.length - 1 ? 'disabled' : ''}>${ICONS.up}</button>` : ''}
    </div>`;
  return on.map((tab, index) => row(tab, true, index)).join('') + off.map((tab) => row(tab, false)).join('');
}

/** «Нижняя панель» — свёрнутой строкой в «Оформлении», только в новом дизайне. */
function tabsMore() {
  if (!isNewDesign()) return '';
  return more('tabs', 'Нижняя панель', `
      <div class="muted small">Какие вкладки и в каком порядке. Первая открывается при входе.</div>
      <div class="tab-list" id="tabList">${tabRows()}</div>
      <button class="link" id="tabsReset">Как было</button>`);
}

// Редкие настройки свёрнуты, чтобы экран не был стеной переключателей.
// Раскрытое остаётся раскрытым при перерисовке (смена цвета, вкладок).
const openMore = new Set();

function more(key, title, body) {
  return `<details class="drawer-more" data-more="${key}"${openMore.has(key) ? ' open' : ''}>
      <summary>${title}</summary><div class="more-body">${body}</div></details>`;
}

/** Подменю выезжает и сворачивается плавно, строки вылетают по очереди.
 *  На 0% «Анимаций» — сразу, как обычный <details>; лесенка строк — от 75%. */
function animateMore(details) {
  const summary = details.querySelector(':scope > summary');
  const box = details.querySelector(':scope > .more-body');
  let running = null;
  summary.addEventListener('click', (event) => {
    if (!motionAtLeast(25)) return;
    event.preventDefault();
    tap();
    // Нажали посреди анимации — разворачиваемся с того места, где она сейчас.
    const opening = running ? running.closing : !details.open;
    const from = details.open ? box.getBoundingClientRect().height : 0;
    const fade = details.open ? Number(getComputedStyle(box).opacity) : 0;
    running?.cancel();
    details.open = true;
    // Стрелка поворачивается сразу, а не когда подменю уже свернулось.
    details.classList.toggle('closing', !opening);
    const to = opening ? box.scrollHeight : 0;
    box.style.overflow = 'hidden';
    const animation = box.animate(
      [{ height: `${from}px`, opacity: fade }, { height: `${to}px`, opacity: opening ? 1 : 0 }],
      { duration: Math.min(380, 180 + Math.abs(to - from) / 4), easing: 'cubic-bezier(.2, .8, .3, 1)' });
    animation.closing = !opening;
    running = animation;
    if (opening && !from && motionAtLeast(75)) {
      [...box.children].slice(0, 12).forEach((row, index) => row.animate(
        [{ opacity: 0, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, delay: 30 + index * 28, easing: 'cubic-bezier(.2, .8, .3, 1)', fill: 'backwards' }));
    }
    animation.onfinish = () => {
      running = null;
      box.style.overflow = '';
      details.classList.remove('closing');
      if (!opening) details.open = false;
    };
  });
}

function bindTabs() {
  const list = $('tabList');
  if (!list) return;
  // Строка, которую двигали или включали, мягко подсвечивается — видно,
  // куда она переехала.
  const apply = (tabs, touched) => {
    select();
    saveTabs(tabs);
    list.innerHTML = tabRows();
    list.querySelector(`[data-tab-row="${touched}"]`)?.classList.add('moved');
  };
  // Строки перерисовываются, поэтому слушаем сам список.
  list.addEventListener('change', (event) => {
    const input = event.target.closest('[data-tab-on]');
    if (!input) return;
    const tab = input.dataset.tabOn;
    const tabs = navTabs();
    if (input.checked) {
      if (tabs.length >= MAX_TABS) {
        input.checked = false;
        notify('error');
        banner(`Помещается до ${MAX_TABS} вкладок — сначала уберите какую-нибудь`, true, 3000);
        return;
      }
      // Новая вкладка встаёт перед «Настройками».
      const at = tabs.indexOf('settings');
      tabs.splice(at < 0 ? tabs.length : at, 0, tab);
    } else {
      if (tabs.length <= 2) {
        input.checked = true;
        notify('error');
        return;
      }
      tabs.splice(tabs.indexOf(tab), 1);
    }
    apply(tabs, tab);
  });
  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-tab-move]');
    if (!button) return;
    const tab = button.dataset.tabMove;
    const tabs = navTabs();
    const from = tabs.indexOf(tab);
    const to = from + Number(button.dataset.dir);
    if (to < 0 || to >= tabs.length) return;
    [tabs[from], tabs[to]] = [tabs[to], tabs[from]];
    apply(tabs, tab);
  });
  $('tabsReset').addEventListener('click', () => {
    tap();
    resetTabs();
    list.innerHTML = tabRows();
  });
}

const NOTIFY_LABELS = {
  grades: 'Новые оценки',
  changes: 'Изменения оценок',
  deletes: 'Удаления оценок',
  homework: 'Домашние задания и их изменения',
  mail: 'Школьная почта',
  weekly_summary: 'Сводка по понедельникам',
  evening_summary: 'Вечером — сводка на завтра',
  schedule: 'Замены и отмены уроков',
  absences: 'Новые пропуски',
  homework_reminder: 'Напоминать о несделанном Д/З',
  test_reminder: 'Контрольные — за день-два',
  grade_risk: 'Итоговая оценка под угрозой',
  monthly_summary: 'Итоги месяца и четверти',
  weekly_review: 'Разбор недели от помощника',
  vacation_quiet: 'Тихий режим на каникулы',
  all_children: 'Следить за всеми детьми',
};

// Подписи-пояснения под переключателями.
const NOTIFY_NOTES = {
  homework: 'обычно с 18:00 по местному времени, задания на сегодня — с 08:00',
  homework_reminder: 'накануне учебного дня — что ещё не отмечено',
  grade_risk: 'если из-за новой оценки итоговая стала ниже',
  all_children: 'уведомления подписываются именем',
  weekly_review: 'в сводке по понедельникам: где просел и что подтянуть',
  vacation_quiet: 'в каникулы и летом уведомления молчат',
};

// Отметки посещаемости есть только в мобильном API.
const MOBILE_ONLY = new Set(['absences']);

/** «Вход и данные»: файлы заданий и вход через Госуслуги — по одному
 *  переключателю, поэтому в одном разделе. */
function keepSection(files, signedIn) {
  const rows = keepFilesRow(files) + keepSignedInRow(signedIn);
  if (!rows) return '';
  return `<section class="drawer-section" id="keepFilesSection">
      <div class="drawer-heading">Вход и данные</div>${rows}
    </section>`;
}

/** «Сохранять файлы заданий»: включено у всех, здесь можно выключить. */
function keepFilesRow(keep) {
  if (!keep?.available) return '';
  return `
      <label class="switch-row"><span>Сохранять файлы заданий<span class="muted small switch-note">файлы к Д/З за 2 недели назад и вперёд скачиваются заранее и открываются, даже когда «Сетевой город» не работает</span></span>
        <input type="checkbox" switch class="switch" id="keepFiles" ${keep.on ? 'checked' : ''}></label>`;
}

/** «Не выходить из аккаунта» — вход через Госуслуги держится на мобильном токене. */
function keepSignedInRow(keep) {
  if (!keep?.available) return '';
  const note = keep.mobile ? 'вход уже мобильный и продлевается сам'
    : 'бот переведёт вход на мобильный — он продлевается сам, без нового входа через Госуслуги';
  return `
      <label class="switch-row"><span>Не выходить из аккаунта<span class="muted small switch-note">${note}</span></span>
        <input type="checkbox" switch class="switch" id="keepSignedIn" ${keep.on ? 'checked' : ''}></label>`;
}

/** «Администрирование» — только у владельца (TG_ADMIN_ID), экран admin.js. */
function adminSection(admin) {
  if (!admin || demo) return '';
  return `<section class="drawer-section">
      <div class="drawer-heading">Администрирование</div>
      <button class="drawer-link" id="drawerAdmin">${ICONS.shield} Админ-настройки</button>
      <div class="muted small">видно только вам: пользователи, доступ к темам, статистика, проверка иконок</div>
    </section>`;
}

/** «Android-приложение» внизу настроек — только владельцу; файл лежит на сервере (admin.py). */
function androidRow(apk) {
  if (!apk || demo) return '';
  const size = `${(apk.size / 1048576).toFixed(1).replace('.', ',')} МБ`;
  const date = new Date(apk.updated).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `<button class="drawer-link" id="drawerApk">${ICONS.install} Android-приложение (APK)
      <span class="muted small">${size}, ${esc(date)} · видно только вам</span></button>`;
}

// Атрибут switch — системный переключатель: в Safari на iPhone он сам
// тактильно щёлкает от касания (vibrate там нет, см. haptics.js).
function toggle(key, label, on) {
  const note = NOTIFY_NOTES[key] ? `<span class="muted small switch-note">${NOTIFY_NOTES[key]}</span>` : '';
  return `<label class="switch-row"><span>${label}${note}</span>
      <input type="checkbox" switch class="switch" data-notify="${key}" ${on ? 'checked' : ''}></label>`;
}

const timeFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});

function when(iso) {
  return iso ? timeFormat.format(new Date(iso)) : '—';
}

/** Что с фоновой проверкой: когда прошла, чем кончилась, когда следующая. */
function statusLine(status) {
  if (!status) return '';
  const failing = status.last_error_at && (!status.last_ok_at || status.last_error_at > status.last_ok_at);
  const rows = [`Последняя успешная проверка вашего дневника: ${when(status.last_ok_at)}`];
  if (failing) rows.push(`Ошибка ${when(status.last_error_at)}: ${esc(status.last_error)}`);
  if (status.running && status.next_check_at) rows.push(`Следующая: ${when(status.next_check_at)}`);
  if (status.queued) rows.push(`Ждут отправки: ${status.queued}`);
  return `<div class="muted small sync-status ${failing ? 'failing' : ''}">${rows.join('<br>')}</div>`;
}

function demoSection() {
  if (!demo) return '';
  return `<section class="drawer-section demo-box">
      <div class="drawer-heading">${ICONS.sparkles} Настройки демо</div>
      <label class="field-label">Ученики (через запятую)
        <input class="field" id="demoChildren" value=""></label>
      <label class="field-label">Школа
        <input class="field" id="demoSchool" value=""></label>
      <label class="field-label">Уроков в день: <b id="demoLessonsValue"></b>
        <input type="range" id="demoLessons" min="3" max="7"></label>
      <label class="field-label">Как часто ставят оценки: <b id="demoDensityValue"></b>
        <input type="range" id="demoDensity" min="0" max="90" step="5"></label>
      <label class="switch-row"><span>Пропуски по болезни</span><input type="checkbox" switch class="switch" id="demoAbsences"></label>
      <label class="switch-row"><span>Учимся по субботам</span><input type="checkbox" switch class="switch" id="demoSaturday"></label>
      <button class="btn" id="demoApply">Применить</button>
      <button class="btn outline" id="demoReset">Сбросить демо</button>
    </section>`;
}

// Класс ученика: отдельным запросом — профиль не ждёт ответа школы.
const classLabels = new Map();

async function loadStudentClass(studentId) {
  if (demo || classLabels.has(studentId)) return;
  classLabels.set(studentId, '');
  try {
    const { data } = await api('/api/student-class');
    classLabels.set(studentId, data.label || '');
  } catch {
    classLabels.delete(studentId);
    return;
  }
  const line = $('studentClass');
  const current = state.profile?.students?.find((s) => s.current)?.id ?? null;
  if (line && current === studentId && classLabels.get(studentId)) {
    line.textContent = classLabels.get(studentId);
    line.hidden = false;
  }
}

function render() {
  const data = state.profile;
  const currentStudent = data.students.find((s) => s.current)?.id ?? null;
  const studentClass = classLabels.get(currentStudent) || '';
  const theme = currentTheme();
  // В Хеллоуин — свои цвета и свой выбранный: отмеченный кружок совпадает с экраном.
  const winter = isWinter();
  const spooky = isHalloween();
  const unity = isUnity();
  const vice = selectedViceCity();
  const palette = unity ? [['#315fba', 'Праздничный синий']] : spooky ? HALLOWEEN_ACCENTS : ACCENTS;
  const accent = unity ? '#315fba' : spooky ? halloweenAccent() : currentAccent();
  // Дневник ученика по приглашению: его уведомления и почту не трогаем.
  const readonly = Boolean(data.readonly);
  const views = data.views || [];
  const saved = spooky || unity ? [] : savedAccents().filter((color) => !ACCENTS.some(([c]) => c === color));
  // Свой цвет, ещё не сохранённый: его можно оставить кружком рядом с готовыми.
  const customAccent = !palette.some(([c]) => c === accent) && !saved.includes(accent);
  const radio = (value, label) =>
    `<label class="drawer-option"><input type="radio" name="theme" value="${value}" ${theme === value ? 'checked' : ''}><span>${label}</span></label>`;
  // Новый дизайн: тема — капсулой с линзой, как переключатель периода в «Оценках».
  const themes = [['light', 'Светлая'], ['auto', 'Авто'], ['dark', 'Тёмная']];
  const themeIndex = Math.max(0, themes.findIndex(([value]) => value === theme));
  const themeSegment = `<div class="drawer-sub">Тема</div>
      <div class="seg-glass theme-seg" role="radiogroup" aria-label="Тема" style="--n:3;--i:${themeIndex}">
        <span class="seg-lens" aria-hidden="true"></span>
        ${themes.map(([value, label]) => `<button type="button" role="radio" class="${value === theme ? 'on' : ''}" aria-checked="${value === theme}" data-theme-set="${value}">${label}</button>`).join('')}
      </div>`;

  // Настройки живут в одном месте: копия в другом (вкладка или меню ☰)
  // осталась бы с теми же id, и обработчики вешались бы на неё — после
  // смены дизайна переключатели переставали работать до перезагрузки.
  $(isNewDesign() ? 'drawerBody' : 'settingsContent').replaceChildren();
  settingsRoot().innerHTML = `
    ${demo ? '<div class="demo-badge">Демо-режим · данные выдуманные</div>' : ''}
    ${pushHowto()}
    <section class="drawer-section">
      <div class="drawer-heading">Аккаунт ученика</div>
      ${readonly ? '<div class="view-badge">Просмотр дневника по приглашению · только чтение</div>' : ''}
      <div class="drawer-name">${esc(data.name)}</div>
      <div class="muted small" id="studentClass"${studentClass ? '' : ' hidden'}>${esc(studentClass)}</div>
      <div class="muted small">${esc(data.school)}</div>
      ${views.length > 1 ? `<div class="drawer-sub">Чей дневник открыть</div><div class="view-switch">${views
        .map((v) => `<button class="chip ${v.current ? 'active' : ''}" data-view="${v.id ?? ''}" aria-pressed="${v.current}">${esc(v.name)}</button>`)
        .join('')}</div>` : ''}
      ${!readonly && data.students.length > 1 ? `<div class="drawer-children">${data.students
        .map((s) => `<button class="chip ${s.current ? 'active' : ''}" data-student="${s.id}">${esc(s.name)}</button>`)
        .join('')}</div>` : ''}
      ${demo || (initData && readonly) ? '' : `<div class="account-links">
        <button class="drawer-link drawer-logout" id="drawerLogout">${ICONS.logout} Выйти из аккаунта</button>
      </div>`}
    </section>
    <section class="drawer-section">
      <div class="drawer-heading">Возможности</div>
      <div class="tool-grid">
      ${toolTile('drawerGames', 'game', 'Игры')}
      ${toolTile('drawerHistory', 'clock', 'История оценок')}
      ${toolTile('drawerSearch', 'search', 'Поиск за год')}
      </div>
      ${demo ? '' : `${toolGroupButton('security', 'shield', 'Безопасность аккаунта')}
      <div data-tool-list="security" hidden>
      ${toolTile('drawerAccount', 'mail', 'Вход по почте')}
      ${toolTile('drawerLock', 'shield', 'PIN-код')}
      ${toolTile('drawerDevices', 'install', 'Устройства')}
      ${demo || readonly ? '' : toolTile('drawerIntegrations', 'key', 'API и интеграции')}
      </div>`}
      ${toolGroupButton('tools', 'dots', 'Другие инструменты')}
      <div data-tool-list="tools" hidden>
      ${data.teacher_journal ? toolTile('drawerTeacher', 'book', 'Классный журнал') : ''}
      ${data.assistant && !demo && !readonly && !navTabs().includes('assistant') ? toolTile('drawerAssistant', 'sparkles', 'ИИ-помощник') : ''}
      ${toolTile('drawerCalc', 'calc', 'Калькулятор баллов')}
      ${!readonly && data.students.length > 1 ? toolTile('drawerChildren', 'users', 'Все дети') : ''}
      ${toolTile('drawerShareWeek', 'share', 'Расписание картинкой')}
      ${toolTile('drawerStatus', 'pulse', 'Статус серверов')}
      ${demo ? '' : toolTile('drawerExport', 'table', 'Отчёты в Excel')}
      ${demo ? '' : toolTile('drawerFamily', 'users', 'Родные')}
      ${demo || readonly ? '' : toolTile('drawerCalendar', 'calendar', 'Расписание в календарь')}
      ${data.api_mode === 'mobile' && !demo && !readonly ? `${toolTile('drawerEvents', 'trophy', 'Олимпиады')}
      ${toolTile('drawerReferences', 'doc', 'Заказать справку', referencesAllowed !== true)}` : ''}
      </div>
    </section>
    <section class="drawer-section">
      <div class="drawer-heading">Оформление</div>
      ${canUseWinter() ? winterSettings(winter, data.managed_prefs?.halloween === 'on' || data.managed_prefs?.unity === 'on') : ''}
      ${!winter && isGtaViEventActive() ? `<label class="switch-row"><span>GTA VI — временная тема</span>
        <input type="checkbox" switch class="switch" id="gtaEventOn" ${isGtaViEventTheme() ? 'checked' : ''}></label>` : ''}
      ${!winter && data.unity ? `<label class="switch-row unity-row"><span>День народного единства<span class="muted small switch-note">4 ноября · праздничная тема</span></span>
        <input type="checkbox" switch class="switch" id="unityOn" ${unity ? 'checked' : ''}></label>` : ''}
      ${!winter && data.vice_city ? more('private-themes', 'Темы владельца', `
        <label class="switch-row"><span>Вайс-Сити</span>
          <input type="checkbox" switch class="switch" id="viceCityOn" ${vice === 1 ? 'checked' : ''}
            ${data.managed_prefs?.halloween === 'on' ? 'disabled title="Хеллоуин задан администратором"' : ''}></label>
        <label class="switch-row"><span>Вайс-Сити 2<span class="muted small switch-note">Солнечная сцена с 06:00, неоновая с 18:00</span></span>
          <input type="checkbox" switch class="switch" id="viceCityTwoOn" ${vice === 2 ? 'checked' : ''}
            ${data.managed_prefs?.halloween === 'on' ? 'disabled title="Хеллоуин задан администратором"' : ''}></label>
        <label class="switch-row"><span>Вайс-Сити 3<span class="muted small switch-note">Живая набережная и расписание маршрутом</span></span>
          <input type="checkbox" switch class="switch" id="viceCityThreeOn" ${vice === 3 ? 'checked' : ''}
            ${data.managed_prefs?.halloween === 'on' ? 'disabled title="Хеллоуин задан администратором"' : ''}></label>
        <label class="switch-row"><span>Вайс-Сити 4<span class="muted small switch-note">Табло маршрута, прогресс и фильтр уроков</span></span>
          <input type="checkbox" switch class="switch" id="viceCityFourOn" ${vice === 4 ? 'checked' : ''}
            ${data.managed_prefs?.halloween === 'on' ? 'disabled title="Хеллоуин задан администратором"' : ''}></label>
        ${data.halloween ? `<label class="switch-row halloween-row"><span>Хеллоуин</span>
          <input type="checkbox" switch class="switch" id="halloweenOn" ${spooky ? 'checked' : ''}></label>` : ''}
      `) : ''}
      ${winter || vice ? '' : `${spooky ? '<div class="muted small halloween-note">В Хеллоуин тема всегда ночная. Светлая и свой цвет вернутся, когда выключите праздник.</div>'
        : isNewDesign() ? themeSegment : `${radio('light', 'Светлая тема')}
      ${radio('auto', 'Как в системе')}
      ${radio('dark', 'Тёмная тема')}`}
      <div class="drawer-sub">${ICONS.palette} ${spooky ? 'Цвет на Хеллоуин' : isNewDesign() ? 'Цвет акцента' : 'Цвет меню'}</div>
      <div class="swatches">
        ${palette.map(([color, name]) => `<button class="swatch ${color === accent ? 'on' : ''}" ${unity ? 'disabled' : ''} data-accent="${color}" style="background:${color}" aria-label="${name}" title="${name}"></button>`).join('')}
        ${saved.map((color) => `<button class="swatch saved ${color === accent ? 'on' : ''}" ${unity ? 'disabled' : ''} data-accent="${color}" style="background:${color}" aria-label="Сохранённый цвет ${color}" title="Сохранённый цвет"></button>`).join('')}
        ${unity ? '' : `<label class="swatch custom ${customAccent ? 'on' : ''}" title="Свой цвет" style="background:${accent}">
          <input type="color" id="accentCustom" value="${accent}">＋</label>`}
      </div>
      ${spooky || unity ? '' : customAccent ? '<button class="link accent-action" id="accentRemember">Сохранить этот цвет</button>'
        : saved.includes(accent) ? '<button class="link accent-action" id="accentForget">Убрать из сохранённых</button>' : ''}`}
      ${demo ? '' : `<button class="drawer-link" id="drawerAppIcon">${ICONS.install} Иконка приложения</button>`}
      ${tabsMore()}
      ${more('home', 'Главная и расписание', `
      <label class="switch-row"><span>Подсвечивать Д/З на главной<span class="muted small switch-note">красным — не сделано, зелёным — сделано</span></span>
        <input type="checkbox" switch class="switch" id="hwStatusShow" ${showHomeworkStatus() ? 'checked' : ''}></label>
      <label class="switch-row"><span>Отсчёт до каникул и экзаменов<span class="muted small switch-note">карточка на «Дне»</span></span>
        <input type="checkbox" switch class="switch" id="countdownShow" ${countdownShown() ? 'checked' : ''}></label>
      <label class="switch-row"><span>Показывать выходные без уроков</span>
        <input type="checkbox" switch class="switch" id="weekendsShow" ${showWeekends() ? 'checked' : ''}></label>
      ${isNewDesign() ? '' : `<label class="switch-row"><span>Звонки вместо расписания недели</span>
        <input type="checkbox" switch class="switch" id="bellsTab" ${showBells() ? 'checked' : ''}></label>`}
      <label class="switch-row"><span>Сдвиг звонка<span class="muted small switch-note">таймер урока: если звонок звенит позже или раньше ровной минуты</span></span>
        <select class="field reminder-hour" id="bellShift">${BELL_SHIFTS.map((value) =>
          `<option value="${value}" ${value === bellShift() ? 'selected' : ''}>${value ? `${value > 0 ? '+' : '−'}${Math.abs(value)} с` : 'точно'}</option>`).join('')}</select></label>
      ${data.api_mode === 'mobile' ? `<label class="switch-row"><span>Отправка ответа на задание<span class="muted small switch-note">блок «Мой ответ» на экране задания</span></span>
        <input type="checkbox" switch class="switch" id="answersShow" ${showAnswers() ? 'checked' : ''}></label>` : ''}
      `)}
      ${more('motion', 'Жесты и анимации', `
      ${motionRow()}
      <label class="switch-row"><span>Конфетти за пятёрку<span class="muted small switch-note">когда приходит новая 5</span></span>
        <input type="checkbox" switch class="switch" id="confettiShow" ${showConfetti() ? 'checked' : ''}></label>
      <label class="switch-row"><span>Свайп назад<span class="muted small switch-note">${SWIPE_NOTES[swipeBackMode()]}</span></span>
        <select class="field reminder-hour" id="swipeBack">${Object.entries(SWIPE_MODES).map(([value, label]) =>
          `<option value="${value}" ${value === swipeBackMode() ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label class="switch-row" id="swipeRightRow" ${swipeBackMode() === 'off' ? 'hidden' : ''}><span>Свайп назад от правого края<span class="muted small switch-note">влево, удобно правой рукой</span></span>
        <input type="checkbox" switch class="switch" id="swipeRight" ${swipeFromRight() ? 'checked' : ''}></label>
      `)}
      ${more('look', 'Другой вид', `
      <label class="switch-row design-row"><span>Дизайн</span>
        <select class="field reminder-hour" id="designMode" aria-label="Дизайн">
          ${data.admin || ['min', 'v3'].includes(getPref('design')) ? `<option value="min" ${['min', 'v3'].includes(getPref('design')) ? 'selected' : ''}>min</option>` : ''}
          <option value="new" ${!['min', 'v3'].includes(getPref('design')) && isNewDesign() ? 'selected' : ''}>новый</option>
          <option value="classic" ${isNewDesign() ? '' : 'selected'}>старый</option>
        </select></label>
      <label class="switch-row retro-row"><span>📟 Ретро-сайт<span class="muted small switch-note">дневник страничкой из 90-х: звёзды, котики, окна Windows 98</span></span>
        <input type="checkbox" switch class="switch" id="retroSite"></label>
      <div class="muted small retro-credit">Разработано: <a href="${RETRO_AUTHOR_URL}" target="_blank" rel="noopener">faustyu1</a> (netschool-retro). Спасибо!</div>
      `)}
    </section>
    ${demo || readonly ? '' : `<section class="drawer-section">
      <button class="drawer-link" id="drawerPrefSync">${ICONS.gear} Синхронизация настроек</button>
    </section>`}
    ${readonly ? '' : keepSection(data.keep_attachments, data.keep_signed_in)}
    ${!readonly && data.moderation ? `<section class="drawer-section">
      <button class="drawer-link" id="drawerModeration">${ICONS.shield} Модерация</button></section>` : ''}
    ${readonly ? '' : adminSection(data.admin)}
    ${readonly ? `<section class="drawer-section">
      <div class="drawer-heading">Уведомления</div>
      <div class="muted small">Уведомления об этом ученике приходят, если он разрешил их в приглашении. Отказаться — «Родные».</div>
    </section>` : `<section class="drawer-section">
      <div class="drawer-heading">Уведомления</div>
      ${toggle('telegram', 'В Telegram', data.notifications.telegram !== false)}
      ${pushRow()}
      <div class="muted small" id="notifyNowhere" hidden>Сейчас уведомления никуда не приходят.</div>
      ${more('notify', 'О чём сообщать', `
      ${Object.entries(NOTIFY_LABELS)
        .filter(([key]) => !MOBILE_ONLY.has(key) || data.api_mode === 'mobile')
        .filter(([key]) => key !== 'mail' || data.api_mode !== 'myschool')
        .filter(([key]) => key !== 'all_children' || data.students.length > 1)
        .filter(([key]) => key !== 'weekly_review' || data.assistant)
        .map(([key, label]) => toggle(key, label, data.notifications[key]))
        .join('')}
      ${data.api_mode === 'myschool' ? '' : `<label class="switch-row"><span>Обновления «Сетевого города»<span class="muted small switch-note">новая версия на сервере вашего региона — в Telegram и push</span></span>
        <input type="checkbox" switch class="switch" id="sgoUpdates" ${data.sgo_updates ? 'checked' : ''}></label>`}
      <label class="switch-row"><span>Время напоминания</span>
        <select class="field reminder-hour" id="reminderHour">${[15, 16, 17, 18, 19, 20, 21].map((hour) =>
          `<option value="${hour}" ${hour === (data.notifications.reminder_hour ?? 18) ? 'selected' : ''}>${hour}:00</option>`).join('')}</select></label>
      <div class="drawer-sub">Какие новые оценки присылать</div>
      <div class="chips marks-filter" id="marksFilter">${[5, 4, 3, 2].map((value) => {
        const chosen = data.notifications.marks_filter || [];
        const on = !chosen.length || chosen.includes(value);
        return `<button class="chip ${on ? 'active' : ''}" data-mark-value="${value}" aria-pressed="${on}">${value}</button>`;
      }).join('')}</div>
      <div class="muted small">Изменения и удаления оценок приходят всегда.</div>`)}
      <div class="muted small">Проверка каждые ${data.interval_minutes} мин</div>
      ${statusLine(data.status)}
    </section>`}
    ${demoSection()}
    ${readonly ? '' : androidRow(data.android_apk)}
    ${whatsNewRow()}
    <div class="drawer-foot muted small">СГОшка${window.NETSCHOOL.appVersion ? ` · v. ${esc(window.NETSCHOOL.appVersion)}` : ''}
      ${demo || !data.bug_report ? '' : `<button class="link small" id="drawerBug">Сообщить об ошибке или идее</button>`}</div>`;

  bindDrawer();
  loadStudentClass(currentStudent);
  checkReferences();
}

// Свайп «назад» (swipeback.js): где начинается и подпись под ним.
const SWIPE_MODES = { anywhere: 'везде', edge: 'от края', off: 'выключен' };
const SWIPE_NOTES = {
  anywhere: 'вправо с любого места экрана, на «Дне» — от края',
  edge: 'только от края экрана',
  off: 'назад — только кнопкой',
};

// Что остаётся на каждом уровне «Анимаций» — подпись под ползунком.
const MOTION_NOTES = {
  0: 'всё без движения',
  25: 'только переходы между экранами и шторки',
  50: 'для старых телефонов: без размытия, счётчиков и конфетти',
  75: 'без украшений: волн от касаний и фоновых анимаций',
  100: 'все анимации',
};

/** «Анимации» — ползунок в процентах, шагами по 25. */
function motionRow() {
  const level = motionLevel();
  return `<div class="motion-row">
        <label class="motion-head" for="motionLevel"><span>Анимации</span><b id="motionValue">${level}%</b></label>
        <input type="range" class="motion-range" id="motionLevel" min="0" max="100" step="25" value="${level}" style="--p:${level}%">
        <div class="motion-ticks" aria-hidden="true"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
        <div class="muted small" id="motionNote">${motionNote(level)}</div>
      </div>`;
}

function motionNote(level) {
  const auto = !motionChosen() && weakDevice() ? ' · подобрано под этот телефон' : '';
  return MOTION_NOTES[level] + auto;
}

/** Ползунок двигают — число и подпись меняются сразу, сохраняется по отпусканию. */
function showMotionLevel(level) {
  $('motionValue').textContent = `${level}%`;
  $('motionNote').textContent = MOTION_NOTES[level];
  $('motionLevel').style.setProperty('--p', `${level}%`);
}

/** Плитка инструмента: значок над подписью — восемь пунктов помещаются в
 *  три ряда, а не в восемь строк. */
function toolTile(id, icon, label, hidden = false) {
  return `<button class="tool-tile" id="${id}"${hidden ? ' hidden' : ''}><span class="tool-ico">${ICONS[icon]}</span><span>${label}</span></button>`;
}

function toolGroupButton(group, icon, title) {
  return `<button type="button" class="drawer-link tool-group" data-tool-group="${group}" aria-haspopup="dialog">
    ${ICONS[icon]}<span>${title}</span><span class="tool-group-chevron" aria-hidden="true">›</span></button>`;
}

function bindToolGroups(body, toolActions) {
  body.querySelectorAll('[data-tool-group]').forEach(button => {
    const list = body.querySelector(`[data-tool-list="${button.dataset.toolGroup}"]`);
    button.addEventListener('click', () => {
      tap();
      const panel = openSheet(button.querySelector('span').textContent, '<div class="tool-grid"></div>');
      const grid = panel.querySelector('.tool-grid');
      let chosen = false;
      for (const tool of list.querySelectorAll('.tool-tile:not([hidden])')) {
        const open = toolActions.get(tool.id);
        if (!open) continue;
        const tile = tool.cloneNode(true);
        tile.removeAttribute('id');
        if (tool.matches(ONLINE_ONLY)) tile.dataset.online = '';
        tile.addEventListener('click', () => {
          if (chosen || !sheetOpen() || grid.parentElement !== panel) return;
          chosen = true;
          closeSheet();
          open();
        });
        grid.append(tile);
      }
    });
  });
}

// Заказ справок школьный сервер разрешает не всем учётным записям (ученику
// обычно отказывает). Кнопка показывается, только когда он ответил списком
// справок; ответ помнится до перезапуска.
let referencesAllowed = null;
let referencesCheck = null;
function checkReferences() {
  if (!$('drawerReferences') || referencesAllowed !== null) return;
  referencesCheck ||= api('/api/references/types')
    .then(({ data }) => { referencesAllowed = Boolean(data.available && data.items?.length); })
    .catch(() => { referencesCheck = null; });
  referencesCheck.then(() => {
    const button = $('drawerReferences');
    if (button) button.hidden = referencesAllowed !== true;
  });
}

function bindDrawer() {
  const body = settingsRoot();
  const toolActions = new Map();
  const managedSelectors = {
    theme: '[name="theme"], [data-theme-set]', design: '#designMode', unity: '#unityOn',
    halloween: '#halloweenOn', motion: '#motionLevel', confetti: '#confettiShow',
  };
  for (const name of Object.keys(state.profile?.managed_prefs || {})) {
    if (!managedSelectors[name]) continue;
    body.querySelectorAll(managedSelectors[name]).forEach((control) => {
      control.disabled = true;
      control.title = 'Задано администратором';
    });
  }
  for (const [name, other] of [['unity', 'halloween'], ['halloween', 'unity']]) {
    if (state.profile?.managed_prefs?.[other] === 'on') {
      const control = body.querySelector(`#${name}On`);
      if (control) { control.disabled = true; control.title = 'Другая тема задана администратором'; }
    }
  }
  body.querySelectorAll('[data-more]').forEach((details) => {
    details.addEventListener('toggle', () => {
      if (details.open) openMore.add(details.dataset.more);
      else openMore.delete(details.dataset.more);
    });
    animateMore(details);
  });
  body.querySelectorAll('input[name="theme"]').forEach((input) =>
    input.addEventListener('change', () => {
      select();
      setPref('theme', input.value);
      smoothRepaint(applyStoredTheme);
    })
  );
  const themeSeg = body.querySelector('.theme-seg');
  themeSeg?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme-set]');
    if (!button || button.classList.contains('on')) return;
    select();
    const buttons = [...themeSeg.querySelectorAll('[data-theme-set]')];
    buttons.forEach((item) => {
      item.classList.toggle('on', item === button);
      item.setAttribute('aria-checked', String(item === button));
    });
    themeSeg.style.setProperty('--i', buttons.indexOf(button));
    setPref('theme', button.dataset.themeSet);
    smoothRepaint(applyStoredTheme);
  });
  $('hwStatusShow').addEventListener('change', (event) => {
    select();
    smoothRepaint(() => saveHomeworkStatus(event.target.checked));
  });
  $('answersShow')?.addEventListener('change', (event) => {
    select();
    saveAnswers(event.target.checked);
  });
  const motion = $('motionLevel');
  motion.addEventListener('input', () => {
    select();
    showMotionLevel(Number(motion.value));
  });
  motion.addEventListener('change', () => saveMotion(Number(motion.value)));
  $('confettiShow').addEventListener('change', (event) => {
    select();
    saveConfetti(event.target.checked);
  });
  $('bellShift').addEventListener('change', (event) => {
    select();
    setPref('bellShift', event.target.value);
  });
  $('swipeBack').addEventListener('change', (event) => {
    select();
    const mode = event.target.value;
    saveSwipeBack(mode);
    event.target.closest('.switch-row').querySelector('.switch-note').textContent = SWIPE_NOTES[mode];
    $('swipeRightRow').hidden = mode === 'off';
  });
  $('swipeRight').addEventListener('change', (event) => {
    select();
    saveSwipeFromRight(event.target.checked);
  });
  $('countdownShow').addEventListener('change', (event) => {
    select();
    smoothRepaint(() => saveCountdown(event.target.checked));
  });
  $('keepSignedIn')?.addEventListener('change', (event) => {
    select();
    setPref('keepSignedIn', event.target.checked);
    state.profile.keep_signed_in = { ...state.profile.keep_signed_in, on: event.target.checked };
  });
  $('drawerWhatsNew').addEventListener('click', () => { closeDrawer(); openWhatsNew(); });
  $('drawerSearch').addEventListener('click', () => { closeDrawer(); openSearch(); });
  toolActions.set('drawerChildren', () => { closeDrawer(); openChildren(); });
  toolActions.set('drawerShareWeek', () => { closeDrawer(); openScheduleImage(); });
  $('weekendsShow').addEventListener('change', (event) => {
    select();
    smoothRepaint(() => saveWeekends(event.target.checked));
  });
  $('bellsTab')?.addEventListener('change', (event) => {
    select();
    smoothRepaint(() => saveBells(event.target.checked));
  });
  bindWinterPreview(settingsRoot());
  bindWinterDecorationList(settingsRoot());
  $('winterOn')?.addEventListener('change', ({ target }) => {
    select();
    smoothRepaint(() => {
      saveWinter(target.checked);
      render();
      $('winterOn')?.focus({ preventScroll: true });
    });
  });
  $('winterAuto')?.addEventListener('change', ({ target }) => {
    select();
    smoothRepaint(() => {
      saveWinterAuto(target.checked);
      render();
      $('winterAuto')?.focus({ preventScroll: true });
    });
  });
  settingsRoot().querySelectorAll('input[name="winterPalette"]').forEach(radio => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      select();
      smoothRepaint(() => {
        setWinterPalette(radio.value);
        applyAccent();
      });
    });
  });
  settingsRoot().querySelectorAll('[data-winter-decoration]').forEach(input => {
    input.addEventListener('change', () => {
      select();
      setWinterDecoration(input.dataset.winterDecoration, input.checked);
    });
  });
  $('gtaEventOn')?.addEventListener('change', ({ target }) => {
    setPref('gtaViEvent', target.checked ? 'on' : 'off');
    syncGtaViEvent();
  });
  for (const [id, version] of [['viceCityOn', 1], ['viceCityTwoOn', 2], ['viceCityThreeOn', 3], ['viceCityFourOn', 4]]) {
    $(id)?.addEventListener('change', ({ target }) => {
      select();
      smoothRepaint(() => {
        saveViceCity(target.checked ? version : 0);
        render();
        $(id)?.focus({ preventScroll: true });
      });
    });
  }
  $('unityOn')?.addEventListener('change', (event) => {
    select();
    smoothRepaint(() => {
      saveUnity(event.target.checked);
      render();
    });
  });
  $('halloweenOn')?.addEventListener('change', (event) => {
    select();
    smoothRepaint(() => {
      saveHalloween(event.target.checked);
      render();
    });
  });
  $('drawerPrefSync')?.addEventListener('click', async () => {
    const { openSyncSettings } = await import('./sync-settings.js');
    closeDrawer();
    openSyncSettings();
  });
  $('retroSite').addEventListener('change', async (event) => {
    if (!event.target.checked) return;
    select();
    setPref('retro', 'on');
    await flushPrefs().catch(() => {});
    openRetro();
  });
  const designPicker = $('designMode');
  designPicker?.addEventListener('pointerdown', pauseWinterForPicker, { passive: true });
  designPicker?.addEventListener('keydown', (event) => {
    if ([' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) pauseWinterForPicker();
  });
  designPicker?.addEventListener('change', (event) => {
    select();
    smoothRepaint(() => saveDesign(event.target.value));
  });
  body.querySelectorAll('[data-accent]').forEach((button) =>
    button.addEventListener('click', () => {
      select();
      smoothRepaint(() => {
        (isHalloween() ? saveHalloweenAccent : saveAccent)(button.dataset.accent);
        render();
      });
    })
  );
  $('accentCustom')?.addEventListener('change', (event) => {
    select();
    smoothRepaint(() => {
      (isHalloween() ? saveHalloweenAccent : saveAccent)(event.target.value);
      render();
    });
  });
  $('accentRemember')?.addEventListener('click', () => {
    select();
    rememberAccent(currentAccent());
    notify('success');
    render();
  });
  $('accentForget')?.addEventListener('click', () => {
    select();
    forgetAccent(currentAccent());
    render();
  });
  body.querySelectorAll('[data-notify]').forEach((input) =>
    input.addEventListener('change', async () => {
      select();
      input.disabled = true;
      try {
        state.profile.notifications = await saveSettings(`notify:${input.dataset.notify}`, '/api/settings/notifications',
          { key: input.dataset.notify, value: input.checked }, { value: !input.checked });
      } catch (error) {
        notify('error');
        input.checked = !input.checked;
        banner(error.message, true);
      } finally {
        input.disabled = false;
        syncNowhere(Boolean($('pushToggle')?.checked));
      }
    })
  );
  for (const [id, key] of [['keepFiles', 'on']]) {
    $(id)?.addEventListener('change', async (event) => {
      select();
      const input = event.target;
      input.disabled = true;
      try {
        const { data } = await api('/api/settings/keep-attachments', {
          method: 'POST', body: JSON.stringify({ [key]: input.checked }),
        });
        state.profile.keep_attachments = data;
        input.checked = Boolean(data[key]);
      } catch (error) {
        notify('error');
        input.checked = !input.checked;
        banner(error.message, true);
      } finally {
        input.disabled = false;
      }
    });
  }
  $('sgoUpdates')?.addEventListener('change', async (event) => {
    select();
    const input = event.target;
    input.disabled = true;
    try {
      const { data } = await api('/api/sgo/notify', {
        method: 'POST', body: JSON.stringify({ kind: 'updates', on: input.checked }),
      });
      state.profile.sgo_updates = Boolean(data.subscribed?.updates);
      input.checked = state.profile.sgo_updates;
    } catch (error) {
      notify('error');
      input.checked = !input.checked;
      banner(error.message, true);
    } finally {
      input.disabled = false;
    }
  });
  $('reminderHour')?.addEventListener('change', async (event) => {
    select();
    try {
      state.profile.notifications = await saveSettings('reminder', '/api/settings/reminder', { hour: Number(event.target.value) },
        { hour: state.profile.notifications.reminder_hour ?? 18 });
    } catch (error) {
      notify('error');
      banner(error.message, true);
    }
  });
  $('marksFilter')?.addEventListener('click', async (event) => {
    const chip = event.target.closest('[data-mark-value]');
    if (!chip) return;
    const chips = [...$('marksFilter').querySelectorAll('[data-mark-value]')];
    chip.classList.toggle('active');
    const values = chips.filter((c) => c.classList.contains('active')).map((c) => Number(c.dataset.markValue));
    if (!values.length) {
      chip.classList.add('active');
      notify('error');
      banner('Хотя бы одна оценка должна остаться', true, 2500);
      return;
    }
    select();
    chips.forEach((c) => c.setAttribute('aria-pressed', String(c.classList.contains('active'))));
    try {
      // Прежний выбор в том же порядке, что у кнопок: пустой список — все оценки.
      const before = state.profile.notifications.marks_filter || [];
      state.profile.notifications = await saveSettings('marks-filter', '/api/settings/marks-filter', { values },
        { values: chips.map((c) => Number(c.dataset.markValue)).filter((v) => !before.length || before.includes(v)) });
    } catch (error) {
      chip.classList.toggle('active');
      notify('error');
      banner(error.message, true);
    }
  });
  toolActions.set('drawerExport', () => { closeDrawer(); openExport(); });
  toolActions.set('drawerFamily', () => { closeDrawer(); openFamily(); });
  body.querySelectorAll('[data-view]').forEach((chip) => chip.addEventListener('click', async () => {
    if (chip.classList.contains('active')) return;
    tap();
    chip.disabled = true;
    try {
      await api('/api/view', { method: 'POST', body: JSON.stringify({ id: chip.dataset.view ? Number(chip.dataset.view) : null }) });
      notify('success');
      // Другой дневник — совсем другие данные, как при смене ребёнка.
      location.reload();
    } catch (error) {
      notify('error');
      banner(error.message, true);
      chip.disabled = false;
    }
  }));
  body.querySelectorAll('[data-student]').forEach((button) =>
    button.addEventListener('click', () => switchStudent(button))
  );
  toolActions.set('drawerCalc', () => {
    closeDrawer();
    const screen = pushScreen('Калькулятор баллов');
    screen.innerHTML = '<div id="calcContent"></div>';
    loadCalc();
  });
  toolActions.set('drawerAssistant', () => { closeDrawer(); openAssistant(); });
  $('drawerGames').addEventListener('click', () => {
    closeDrawer();
    window.dispatchEvent(new CustomEvent('netschool:tab', { detail: 'games' }));
  });
  toolActions.set('drawerTeacher', () => {
    closeDrawer();
    window.dispatchEvent(new CustomEvent('netschool:tab', { detail: 'teacher' }));
  });
  $('drawerHistory').addEventListener('click', () => { tap(); openHistory(); });
  toolActions.set('drawerStatus', async () => {
    closeDrawer();
    const { openStatus } = await import('./sgo.js');
    openStatus();
  });
  toolActions.set('drawerEvents', async () => {
    closeDrawer();
    const { openEvents } = await import('./events.js');
    openEvents();
  });
  toolActions.set('drawerReferences', async () => {
    closeDrawer();
    const { openReferences } = await import('./events.js');
    openReferences();
  });
  toolActions.set('drawerLock', () => { closeDrawer(); openLockSettings().catch(error => banner(error.message, true)); });
  toolActions.set('drawerIntegrations', async () => {
    closeDrawer();
    const { openIntegrations } = await import('./integrations.js');
    openIntegrations();
  });
  toolActions.set('drawerCalendar', () => { tap(); openCalendar(); });
  toolActions.set('drawerDevices', async () => {
    tap();
    closeDrawer();
    const { openDevices } = await import('./devices.js');
    openDevices();
  });
  $('drawerAppIcon')?.addEventListener('click', async () => {
    tap();
    closeDrawer();
    const { openAppIcon } = await import('./app-icon.js');
    openAppIcon();
  });
  $('drawerModeration')?.addEventListener('click', async () => {
    closeDrawer();
    const { openModeration } = await import('./moderation.js');
    openModeration();
  });
  $('drawerAdmin')?.addEventListener('click', async () => {
    tap();
    closeDrawer();
    const { openAdmin } = await import('./admin.js');
    openAdmin();
  });
  toolActions.set('drawerAccount', async () => {
    tap();
    closeDrawer();
    const { openAccountSettings } = await import('./account.js');
    openAccountSettings();
  });
  $('drawerLogout')?.addEventListener('click', () => { tap(); chooseSignOut(Boolean(state.profile?.readonly)); });
  $('drawerBug')?.addEventListener('click', () => { tap(); closeDrawer(); openBugReport(); });
  $('drawerApk')?.addEventListener('click', async () => {
    tap();
    // Файл качает внешний браузер: туда не передать ни initData, ни PIN — нужен билет.
    if (!(await openDownload('/api/admin/android.apk', androidApkUrl))) {
      banner('Не удалось получить ссылку на APK', true);
      return;
    }
  });
  bindToolGroups(body, toolActions);
  bindTabs();
  bindPushToggle();
  $('pwaOpen')?.addEventListener('click', openInBrowser);
  $('installGuide')?.addEventListener('click', openInstallGuide);
  if (demo) bindDemo();
}

async function bindDemo() {
  const { demoConfig, resetDemoConfig, saveDemoConfig } = await import('./demo.js');
  const cfg = demoConfig();
  $('demoChildren').value = cfg.children.join(', ');
  $('demoSchool').value = cfg.school;
  $('demoLessons').value = cfg.lessons;
  $('demoDensity').value = cfg.density;
  $('demoAbsences').checked = cfg.absences;
  $('demoSaturday').checked = cfg.saturday;
  const labels = () => {
    $('demoLessonsValue').textContent = $('demoLessons').value;
    $('demoDensityValue').textContent = `${$('demoDensity').value}%`;
  };
  labels();
  $('demoLessons').addEventListener('input', () => { select(); labels(); });
  $('demoDensity').addEventListener('input', labels);
  $('demoApply').addEventListener('click', () => {
    const children = $('demoChildren').value.split(',').map((x) => x.trim()).filter(Boolean);
    saveDemoConfig({
      children: children.length ? children : ['Пятёркин Отличник'],
      student: children[0] || 'Пятёркин Отличник',
      child: 0,
      school: $('demoSchool').value.trim() || 'Демо-школа',
      lessons: Number($('demoLessons').value),
      density: Number($('demoDensity').value),
      absences: $('demoAbsences').checked,
      saturday: $('demoSaturday').checked,
    });
    notify('success');
    location.reload();
  });
  $('demoReset').addEventListener('click', () => {
    resetDemoConfig();
    notify('success');
    location.reload();
  });
}

/** «Выйти из аккаунта»: из «Сетевого города» (школа, пароль) или из самого
 * приложения на этом устройстве. В Telegram вход в приложение — сам
 * Telegram, там остаётся только «Сетевой город»; при просмотре чужого
 * дневника своего входа в школу нет — только приложение. */
function chooseSignOut(readonly) {
  const diary = state.profile?.api_mode === 'myschool' ? '«Моей школы»' : '«Сетевого города»';
  const options = [
    !readonly && ['netschool', `Из ${diary}`,
      'Сменили пароль или школу — войдёте заново, приложение и настройки останутся'],
    !initData && ['app', 'Из приложения', 'На этом устройстве: дневник закроется, уведомления сюда приходить перестанут'],
  ].filter(Boolean);
  const body = openSheet('Выйти из аккаунта', `<div class="student-list">${options.map(([id, title, note]) =>
    `<button class="student-option" data-out="${id}">
      <span class="student-name">${title}<br><span class="muted small">${note}</span></span>
    </button>`).join('')}</div>`);
  body.querySelector('[data-out="netschool"]')?.addEventListener('click', () => { tap(); closeSheet(); closeDrawer(); signOutNetschool(); });
  body.querySelector('[data-out="app"]')?.addEventListener('click', () => { tap(); closeSheet(); closeDrawer(); signOut(); });
}

/** Выйти из «Сетевого города», оставшись в приложении (как /logout в боте):
 * после перезагрузки приложение само откроет вход в школу. */
async function signOutNetschool() {
  const diary = state.profile?.api_mode === 'myschool' ? '«Моей школы»' : '«Сетевого города»';
  if (!window.confirm(`Выйти из ${diary}? Школу и вход придётся выбрать заново. `
    + 'Настройки, отметки о сделанных заданиях и история оценок вернутся, если войти в тот же дневник.')) return;
  try {
    await api('/api/account/netschool-logout', { method: 'POST', body: '{}' });
  } catch (error) {
    banner(error.message, true);
    return;
  }
  const { clearOffline } = await import('./lock.js');
  await clearOffline().catch(() => {});
  try {
    ['ns-viewing', 'ns-seen-marks', 'ns-shown-averages', 'ns-totals-counts'].forEach((key) => localStorage.removeItem(key));
  } catch { /* приватный режим */ }
  location.reload();
}

/** «Выйти из аккаунта» на сайте и в установленном приложении (в Telegram
 * вход — сам Telegram, выходить там не из чего). Отписывает устройство от
 * push, отзывает токен этого устройства, стирает офлайн-копию дневника и
 * запоминает выход: иначе иконка на домашнем экране, где токен вшит в
 * адрес, тут же входила бы обратно (см. boot.js). */
export async function signOut({ confirmed = false } = {}) {
  if (!confirmed && !window.confirm('Выйти из аккаунта на этом устройстве? Уведомления сюда приходить перестанут. '
    + 'Войти снова можно через Telegram-бота или по почте.')) return;
  await unsubscribePush().catch(() => {});
  await api('/api/account/logout', { method: 'POST', body: '{}' }).catch(() => {});
  const { clearOffline } = await import('./lock.js');
  await clearOffline().catch(() => {});
  try {
    localStorage.setItem('ns-signed-out', window.NETSCHOOL.token || '1');
    ['ns-viewing', 'ns-seen-marks', 'ns-shown-averages', 'ns-totals-counts'].forEach((key) => localStorage.removeItem(key));
  } catch { /* приватный режим */ }
  location.replace(`${window.NETSCHOOL.base}/`);
}
