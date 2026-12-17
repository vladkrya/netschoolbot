// Расписание недели картинкой: рисуется здесь же на canvas (со своими
// правками расписания), а дальше — в чат с ботом, чтобы переслать, в меню
// «Поделиться» или файлом на устройство.
'use strict';

import { addDays, api, dayMonth, demo, esc, isoToday, lessonNo, mondayOf, WEEKDAYS_FULL } from './core.js';
import { dayData, displayedWinterVacation, ensureWeek, isHiddenWeekend } from './day.js';
import { closeSheet, openSheet } from './sheet.js';
import { notify, select, tap } from './haptics.js';
import { loadCountdown } from './countdown.js';
import { scheduleVacationKind } from './winter-vacation.js';
import { paintWinterScheduleArt, paintWinterVacationDay, paintWinterVacationScheduleBanner, scheduleImageColors } from './winter-schedule-art.js';

const WIDTH = 1080;
const PAD = 56;
const COLUMN_GAP = 28;
const ROW = 50;

/** Кнопка под расписанием недели. */
export function shareWeekButton(monday) {
  return `<button class="btn outline share-week" data-share-week="${monday}">🖼 Расписание картинкой</button>`;
}

export function bindShareWeek(container) {
  container.querySelectorAll('[data-share-week]').forEach((button) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    openScheduleImage(button.dataset.shareWeek);
  }));
}

function fit(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1);
  return `${cut}…`;
}

// Чей это дневник: сайт и бот внизу картинки — её пересылают дальше.
let botName = null;
async function loadBotName() {
  if (botName !== null || demo) return botName || '';
  try {
    const { data } = await api('/api/account/config');
    botName = (data.bot || '').split('/').pop();
  } catch {
    return '';
  }
  return botName;
}

/** Неделя в две колонки: дни сверху вниз, у каждого — уроки со временем и кабинетом. */
export function drawWeek(monday, { site = 'sgoshka.ru', bot = '', colors = scheduleImageColors(), vacation = displayedWinterVacation() } = {}) {
  const days = [];
  for (let index = 0; index < 7; index += 1) {
    const iso = addDays(monday, index);
    const day = dayData(iso);
    const lessons = day?.lessons || [];
    if (!lessons.length && (index >= 5 || isHiddenWeekend(iso))) continue;
    days.push({ iso, index, lessons, vacationKind: scheduleVacationKind(iso, vacation, day) });
  }
  const columns = 2;
  const columnWidth = (WIDTH - PAD * 2 - COLUMN_GAP) / columns;
  const blockHeight = (day) => 78 + Math.max(1, day.lessons.length) * ROW + (day.vacationKind === 'approximate' ? 48 : 24);
  const heights = [0, 0];
  const placed = days.map((day) => {
    const column = heights[0] <= heights[1] ? 0 : 1;
    const top = heights[column];
    heights[column] += blockHeight(day) + COLUMN_GAP;
    return { ...day, column, top };
  });
  const showVacation = days.some((day) => day.vacationKind);
  const header = showVacation ? 262 : 186;
  const footer = 110;
  const height = header + Math.max(...heights, 200) + PAD - COLUMN_GAP + footer;
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const { accent } = colors;
  const font = (weight, size) => `${weight} ${size}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;

  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, WIDTH, height);
  if (colors.winter) paintWinterScheduleArt(ctx, WIDTH, height, colors);
  ctx.fillStyle = colors.ink;
  ctx.font = font(800, 54);
  ctx.fillText('Расписание', PAD, PAD + 46);
  ctx.fillStyle = colors.muted;
  ctx.font = font(500, 34);
  ctx.fillText(`${dayMonth(monday)} – ${dayMonth(addDays(monday, 6))}`, PAD, PAD + 94);
  if (showVacation) paintWinterVacationScheduleBanner(ctx, WIDTH, colors, vacation);

  for (const day of placed) {
    const x = PAD + day.column * (columnWidth + COLUMN_GAP);
    const y = header + day.top;
    const h = blockHeight(day);
    ctx.fillStyle = colors.card;
    ctx.beginPath();
    ctx.roundRect(x, y, columnWidth, h, 28);
    ctx.fill();
    if (colors.winter) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = colors.edge;
      ctx.stroke();
    }
    ctx.fillStyle = accent;
    ctx.font = font(800, 34);
    ctx.fillText(WEEKDAYS_FULL[day.index], x + 28, y + 52);
    ctx.fillStyle = colors.muted;
    ctx.font = font(500, 26);
    const date = dayMonth(day.iso);
    ctx.fillText(date, x + columnWidth - 28 - ctx.measureText(date).width, y + 50);
    if (!day.lessons.length) {
      if (day.vacationKind) paintWinterVacationDay(ctx, x + 28, y + 112, colors, day.vacationKind);
      else {
        ctx.fillStyle = colors.muted;
        ctx.font = font(500, 28);
        ctx.fillText('Уроков нет', x + 28, y + 112);
      }
      continue;
    }
    day.lessons.forEach((lesson, row) => {
      const line = y + 78 + row * ROW + 34;
      ctx.fillStyle = colors.number;
      ctx.font = font(700, 26);
      ctx.fillText(String(lessonNo(lesson) || row + 1), x + 28, line);
      ctx.fillStyle = colors.muted;
      ctx.font = font(500, 24);
      const time = lesson.start || '';
      ctx.fillText(time, x + 64, line);
      let subjectWidth = columnWidth - 172;
      const room = String(lesson.room ?? '').trim();
      if (room) {
        ctx.font = font(600, 22);
        const label = fit(ctx, /^каб(?:\.|инет(?:\s|$))/iu.test(room) ? room : `каб. ${room}`, 120);
        const badgeWidth = Math.ceil(ctx.measureText(label).width) + 20;
        const badgeX = x + columnWidth - 28 - badgeWidth;
        ctx.fillStyle = colors.raised || colors.background;
        ctx.beginPath();
        ctx.roundRect(badgeX, line - 24, badgeWidth, 32, 10);
        ctx.fill();
        ctx.fillStyle = colors.ink;
        ctx.fillText(label, badgeX + 10, line - 1);
        subjectWidth -= badgeWidth + 10;
      }
      ctx.fillStyle = colors.ink;
      ctx.font = font(600, 28);
      ctx.fillText(fit(ctx, lesson.subject, subjectWidth), x + 144, line);
    });
  }
  const line = height - footer + 20;
  ctx.fillStyle = colors.edge;
  ctx.fillRect(PAD, line, WIDTH - PAD * 2, 2);
  ctx.fillStyle = accent;
  ctx.font = font(700, 30);
  ctx.fillText(site, PAD, line + 56);
  if (bot) {
    ctx.fillStyle = colors.muted;
    ctx.font = font(600, 28);
    const label = `Telegram: @${bot}`;
    ctx.fillText(label, WIDTH - PAD - ctx.measureText(label).width, line + 56);
  }
  return canvas;
}

const toBlob = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));

export async function openScheduleImage(monday = mondayOf(isoToday())) {
  tap();
  const colors = scheduleImageColors();
  const printColors = scheduleImageColors(document.documentElement, true);
  let current = null;
  let disposed = false;
  let busy = false;

  function dispose() {
    disposed = true;
    if (current) URL.revokeObjectURL(current.url);
    current = null;
    observer.disconnect();
  }

  const body = openSheet('Расписание картинкой', '', { onClose: dispose });
  const view = document.createElement('div');
  view.className = 'schedule-share';
  view.innerHTML = '<div class="muted small">Рисую…</div>';
  body.append(view);
  const observer = new MutationObserver(() => { if (!view.isConnected) dispose(); });
  observer.observe(body, { childList: true });

  let bot;
  try {
    await Promise.all([ensureWeek(monday), colors.winter ? loadCountdown() : null]);
    bot = await loadBotName();
  } catch (error) {
    if (!disposed) view.innerHTML = `<div class="muted small">${esc(error.message)}</div>`;
    return;
  }
  if (disposed) return;
  const vacation = displayedWinterVacation();

  view.innerHTML = `${colors.winter ? `<fieldset class="winter-export-styles">
      <legend>Стиль картинки</legend>
      <label><input type="radio" name="scheduleImageStyle" value="winter" checked>Зимний</label>
      <label><input type="radio" name="scheduleImageStyle" value="print">Для печати</label>
    </fieldset>` : ''}
    <img class="share-preview" alt="Расписание недели" hidden>
    <div class="share-actions">
      ${!demo ? '<button class="btn" type="button" id="shareChat" disabled>Прислать в чат с ботом</button>' : ''}
      ${navigator.canShare ? '<button class="btn outline" type="button" id="shareSystem" hidden>Поделиться…</button>' : ''}
      <a class="btn outline" id="shareSave" hidden>Сохранить картинку</a>
    </div>
    <div class="muted small share-status" role="status"></div>`;
  const status = view.querySelector('.share-status');
  const preview = view.querySelector('.share-preview');
  const save = view.querySelector('#shareSave');
  const chat = view.querySelector('#shareChat');
  const system = view.querySelector('#shareSystem');
  const options = [...view.querySelectorAll('input[name="scheduleImageStyle"]')];

  function setBusy(value) {
    busy = value;
    options.forEach(input => { input.disabled = busy; });
    if (chat) chat.disabled = busy || !current;
    if (system) system.disabled = busy;
    if (busy || !current) {
      save.removeAttribute('href');
      save.setAttribute('aria-disabled', 'true');
    } else {
      save.href = current.url;
      save.removeAttribute('aria-disabled');
    }
    view.toggleAttribute('aria-busy', busy);
  }

  async function render(palette, print = false) {
    setBusy(true);
    status.textContent = 'Рисую…';
    try {
      const blob = await toBlob(drawWeek(monday, { bot, colors: palette, vacation }));
      if (disposed) return;
      if (!blob) throw new Error('Не удалось создать картинку');
      const file = new File([blob], `raspisanie-${monday}${print ? '-print' : ''}.png`, { type: 'image/png' });
      const url = URL.createObjectURL(blob);
      if (current) URL.revokeObjectURL(current.url);
      current = { blob, url, file };
      preview.src = url;
      preview.hidden = false;
      save.download = file.name;
      save.hidden = false;
      if (system) system.hidden = !navigator.canShare({ files: [file] });
      status.textContent = '';
    } catch (error) {
      if (!disposed) {
        if (current) URL.revokeObjectURL(current.url);
        current = null;
        preview.hidden = true;
        save.hidden = true;
        if (system) system.hidden = true;
        status.textContent = error.message || 'Не удалось создать картинку';
      }
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  options.forEach(input => input.addEventListener('change', () => {
    if (!input.checked || busy) return;
    const print = input.value === 'print';
    render(print ? printColors : colors, print);
  }));

  chat?.addEventListener('click', async () => {
    if (busy || !current) return;
    select();
    const { blob } = current;
    setBusy(true);
    chat.classList.add('loading');
    chat.innerHTML = '<span class="button-spinner" aria-hidden="true"></span>Отправляю…';
    status.textContent = 'Отправляю…';
    try {
      await api(`/api/share/schedule?caption=${encodeURIComponent(`Расписание на ${dayMonth(monday)} – ${dayMonth(addDays(monday, 6))}`)}`,
        { method: 'POST', body: blob, headers: { 'Content-Type': 'image/png' } });
      notify('success');
      status.textContent = 'Готово: картинка в чате с ботом — оттуда её можно переслать.';
    } catch (error) {
      notify('error');
      status.textContent = error.reason === 'no_telegram' ? 'Telegram не привязан — сохраните картинку или поделитесь ею.' : error.message;
    } finally {
      chat.classList.remove('loading');
      chat.textContent = 'Прислать в чат с ботом';
      if (!disposed) setBusy(false);
    }
  });

  system?.addEventListener('click', async () => {
    if (busy || !current) return;
    select();
    try {
      await navigator.share({ files: [current.file], title: 'Расписание' });
      if (!disposed) closeSheet();
    } catch { /* передумали */ }
  });

  await render(colors);
}
