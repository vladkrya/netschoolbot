import { addDays, dayMonth, esc, isoOf, parseIso, plural } from './core.js';

function validDate(iso) {
  return typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) && isoOf(parseIso(iso)) === iso;
}

export function winterVacation(data) {
  const vacation = data?.vacation;
  if (vacation?.label !== 'Зимние каникулы' || !validDate(vacation.start) || !validDate(vacation.end) || vacation.start > vacation.end) {
    return null;
  }
  return { start: vacation.start, end: vacation.end, exact: data.vacation_exact === true };
}

export function vacationDateLabel(iso, range) {
  if (!range || iso < range.start || iso > range.end) return '';
  if (!range.exact) return 'Зимние каникулы, примерная дата';
  if (range.start === range.end) return 'Зимние каникулы';
  if (iso === range.start) return 'Начало зимних каникул';
  if (iso === range.end) return 'Последний день зимних каникул';
  return 'Зимние каникулы';
}

export function vacationRangeCaption(range) {
  const end = `${dayMonth(range.end)} ${range.end.slice(0, 4)}`;
  if (range.start === range.end) return end;
  const start = range.start.slice(0, 7) === range.end.slice(0, 7)
    ? String(Number(range.start.slice(-2))) : dayMonth(range.start);
  return `${start} — ${end}`;
}

export function winterVacationLegend(month, range) {
  if (!range) return '';
  const first = isoOf(month);
  const last = isoOf(new Date(month.getFullYear(), month.getMonth() + 1, 0));
  if (range.start > last || range.end < first) return '';
  return `<div class="winter-vacation-legend" data-confidence="${range.exact ? 'exact' : 'approximate'}">
    <span class="winter-vacation-key" aria-hidden="true"></span>
    <div><strong>Зимние каникулы</strong>
    <span>${esc(vacationRangeCaption(range))}${range.exact ? '' : ' · даты примерные'}</span></div>
  </div>`;
}


export function scheduleVacationKind(iso, range, day) {
  if (!day || day.lessons?.length || !vacationDateLabel(iso, range)) return '';
  return range.exact ? 'exact' : 'approximate';
}

const dayDistance = (from, to) => Math.round((parseIso(to) - parseIso(from)) / 86400000);

export function winterVacationCard(range, today, { canHide = true } = {}) {
  if (today > range.end) return '';
  const upcoming = today < range.start;
  const phase = upcoming ? 'upcoming' : today === range.end ? 'last' : 'active';
  const headline = upcoming ? 'До зимних каникул' : phase === 'last' ? 'Последний день каникул' : 'Зимние каникулы';
  const total = dayDistance(range.start, range.end) + 1;
  const ordinal = dayDistance(range.start, today) + 1;
  const left = dayDistance(today, range.start);
  const detail = upcoming ? `${left} ${plural(left, 'день', 'дня', 'дней')}` : `День ${ordinal} из ${total}`;
  const start = dayMonth(range.start);
  const dates = range.start === range.end ? start : `${start} — ${dayMonth(range.end)}`;
  return `<div class="countdown-card winter-vacation-card" data-vacation-phase="${phase}">
    <div class="winter-vacation-summary">
      <div class="winter-vacation-title">${headline}<strong>${detail}</strong></div>
      <span class="winter-vacation-scene" aria-hidden="true"></span>
    </div>
    ${upcoming ? '' : `<div class="winter-vacation-progress" aria-hidden="true"><span style="width:${ordinal / total * 100}%"></span></div>`}
    <div class="winter-vacation-dates">${esc(dates)}${range.exact ? '' : ' · даты примерные'}</div>
    <button class="winter-vacation-open" data-vacation-calendar="${esc(upcoming ? range.start : today)}">Каникулы в календаре</button>
    ${canHide ? '<button class="cd-close" data-countdown-hide aria-label="Скрыть отсчёт">×</button>' : ''}
  </div>`;
}


export function winterVacationDay(range, iso) {
  if (!vacationDateLabel(iso, range)) return '';
  const after = addDays(range.end, 1);
  const title = range.exact ? 'Зимние каникулы' : 'Уроков нет';
  let subtitle = 'На этот день уроков нет.';
  if (!range.exact) subtitle = 'Этот день входит в примерные даты зимних каникул.';
  else if (range.start !== range.end) {
    if (iso === range.start) subtitle = 'Первый день отдыха.';
    if (iso === range.end) subtitle = 'Последний день отдыха.';
  }
  return `<div class="empty winter-vacation-day-card">
    <span class="winter-vacation-day-art" aria-hidden="true"></span>
    <strong>${title}</strong>
    <span class="winter-vacation-day-subtitle">${subtitle}</span>
    <span class="winter-vacation-day-range">${esc(vacationRangeCaption(range))}</span>
    <div class="winter-vacation-day-actions">
      <button class="btn outline" data-vacation-calendar="${esc(iso)}">Каникулы в календаре</button>
      ${range.exact ? `<button class="btn outline" data-vacation-after="${esc(after)}">После каникул · ${esc(dayMonth(after))}</button>` : ''}
    </div>
  </div>`;
}
