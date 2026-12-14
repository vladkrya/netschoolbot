// Обратный отсчёт на «Дне»: до каникул. Отсчёт до ОГЭ/ЕГЭ сервер ещё
// отдаёт, но на карточке его не показываем — владелец попросил убрать.
//
// Сервер отдаёт даты (/api/countdown), число дней считается здесь от
// сегодняшнего дня: ответ хранится полдня и после полуночи не отстаёт.
'use strict';

import { addDays, api, banner, dayMonth, esc, isoToday, isReadOnly, parseIso, plural, state } from './core.js';
import { tap } from './haptics.js';
import { winterVacation, winterVacationCard } from './winter-vacation.js';
import { getPref, setPref } from './prefs.js';

const ICON = { 'Осенние каникулы': '🍂', 'Зимние каникулы': '❄️', 'Весенние каникулы': '🌷', 'Летние каникулы': '☀️' };
const TO_LABEL = {
  'Осенние каникулы': 'осенних каникул', 'Зимние каникулы': 'зимних каникул',
  'Весенние каникулы': 'весенних каникул', 'Летние каникулы': 'летних каникул',
};

let loading = null;

export function countdownShown() {
  return getPref('countdown') !== 'hide';
}

export function saveCountdown(show) {
  setPref('countdown', show ? 'show' : 'hide');
  // «День» перерисуется (слушатель в app.js) и при включении сам загрузит даты.
  window.dispatchEvent(new CustomEvent('netschool:design'));
}

/** Загрузить даты один раз за сессию; `onReady` — перерисовать «День». */
export function loadCountdown(onReady) {
  if (state.countdown !== undefined || !countdownShown()) return;
  if (!loading) {
    loading = api('/api/countdown')
      .then(({ data }) => { state.countdown = data; })
      .catch(() => { state.countdown = null; })
      .finally(() => { loading = null; });
  }
  return onReady ? loading.then(onReady) : loading;
}

const daysBetween = (from, to) => Math.round((parseIso(to) - parseIso(from)) / 86400000);
const days = (count) => `${count} ${plural(count, 'день', 'дня', 'дней')}`;

/** Карточка для сегодняшнего дня; на другие дни отсчёт не нужен. */
export function countdownHtml() {
  const data = state.countdown;
  const today = isoToday();
  if (!data || state.date !== today || !countdownShown()) return '';
  const range = document.documentElement.dataset.holiday === 'winter' ? winterVacation(data) : null;
  if (range) return winterVacationCard(range, today, { canHide: !isReadOnly() });
  const rows = [];
  const vacation = data.vacation;
  if (vacation) {
    const icon = ICON[vacation.label] || '🎒';
    if (vacation.now) {
      // Сегодня тоже считается: в последний день каникул — «1 день».
      const left = daysBetween(today, vacation.end) + 1;
      const title = left === 1 ? '<b>Последний день каникул</b>'
        : `До конца ${esc(TO_LABEL[vacation.label] || 'каникул')} <b>${days(left)}</b>`;
      rows.push(`<div class="cd-row"><span class="cd-ico">${icon}</span><span class="cd-text">
        ${title}
        <span class="cd-note">в школу — ${esc(dayMonth(addDays(vacation.end, 1)))}${data.vacation_exact ? '' : ' · примерно'}</span></span></div>`);
    } else {
      const left = daysBetween(today, vacation.start);
      rows.push(`<div class="cd-row"><span class="cd-ico">${icon}</span><span class="cd-text">
        До ${esc(TO_LABEL[vacation.label] || 'каникул')} <b>${days(left)}</b>
        <span class="cd-note">с ${esc(dayMonth(vacation.start))}${data.vacation_exact ? '' : ' · даты примерные'}</span></span></div>`);
    }
  }
  if (!rows.length) return '';
  return `<div class="countdown-card">${rows.join('')}
    ${isReadOnly() ? '' : '<button class="cd-close" data-countdown-hide aria-label="Скрыть отсчёт">×</button>'}</div>`;
}

export function bindCountdown(container, rerender, openCalendar) {
  const calendar = container.querySelector('[data-vacation-calendar]');
  calendar?.addEventListener('click', () => openCalendar?.(calendar.dataset.vacationCalendar));
  container.querySelector('[data-countdown-hide]')?.addEventListener('click', (event) => {
    event.stopPropagation();
    tap();
    saveCountdown(false);
    rerender();
    banner('Отсчёт скрыт. Вернуть — в настройках, «Отсчёт до каникул».', false, 3500);
  });
}
