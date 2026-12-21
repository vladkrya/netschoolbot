// Детальные экраны: урок, домашнее задание, оценка.
// Открываются из «Дня», «Д/З» и «Итогов» — поэтому живут отдельно.
'use strict';

import {
  DUTY_MARK, absenceText, api, attachmentsHtml, banner, dayMonth, esc, escRich, forDate, fullDate, isAbsence,
  isoToday, lessonNo, markClass, refuseReadOnly, state,
} from './core.js';
import { notify, tap } from './haptics.js';
import { markScreen, popScreen, pushScreen, reopenOnRefresh } from './screens.js';
import { dayData, ensureWeek } from './day.js';
import { openLessonEditor } from './edits.js';
import { ICONS } from './icons.js';
import { isNewDesign } from './appearance.js';
import { answerSlot, bindDistance, distanceButton, loadAnswers } from './answer.js';
import { loadSolve, solveSlot } from './solve.js';
import { pendingOps, send } from './outbox.js';
import { bellShift, msToBell, syncedNow } from './timer.js';

/* ───────────────────── Отметка «выполнено» ───────────────────── */
// Общая для «Д/З», экрана урока и экрана задания; хранится на сервере и
// видна в /dz бота. Без сети отметка ждёт в очереди (outbox.js).

let doneRequest;
let doneRevision = 0;
const savingDone = new Map();
export function loadDone() {
  doneRequest ??= fetchDone().finally(() => { doneRequest = null; });
  return doneRequest;
}

async function fetchDone() {
  const revision = doneRevision;
  let done;
  try {
    const { data, offline } = await api('/api/homework/done');
    if (revision !== doneRevision) return fetchDone();
    // После записи зеркало может отвечать, пока service worker отдаёт старую копию.
    done = offline && state.hwDone ? new Set(state.hwDone) : new Set(data.keys);
    if (!offline || !state.hwDone) state.hwDoneSince = data.since || '';
  } catch {
    done = state.hwDone;
  }
  // Сохранённая копия с сервера ещё не знает отметок, сделанных без сети.
  for (const { body } of pendingOps('hw:')) {
    done ??= new Set();
    if (body.done) done.add(body.key);
    else done.delete(body.key);
  }
  for (const [key, change] of savingDone) {
    done ??= new Set();
    if (change.done) done.add(key);
    else done.delete(key);
  }
  if (!done) return;
  state.hwDone = done;
  window.dispatchEvent(new CustomEvent('netschool:hwdone', { detail: { source: 'load' } }));
}

/** Отмечать нечего: учитель написал «Не предусмотрено» («Нет», «нет
 *  задания») или это работа на уроке, который уже прошёл. */
export function isAutoDone(item) {
  return Boolean(item.auto_done) || Boolean(item.classwork && item.date && item.date < isoToday());
}

/** Выполнено: отмечено человеком или отмечать нечего (isAutoDone). */
export function isDoneItem(item, done = state.hwDone || new Set()) {
  return isAutoDone(item) || done.has(item.key);
}

/** Заголовок задания: у работы на уроке — её вид («Диктант»). */
export function homeworkKind(item) {
  return item.classwork ? (item.type || 'Работа на уроке') : 'Домашнее задание';
}

/** Отметить и сохранить. apply(value) рисует состояние — сразу, не дожидаясь
 *  сервера, и ещё раз с прежним значением, если сохранить не вышло.
 *  source — кто отметил: этот экран уже перерисован и событие пропустит. */
export async function saveDone(item, next, apply, source = '') {
  if (refuseReadOnly()) return;
  const set = (value) => {
    const done = state.hwDone ??= new Set();
    if (value) done.add(item.key);
    else done.delete(item.key);
    apply(value);
    // Главная перекрашивает Д/З (подсветка «сделано / не сделано»).
    window.dispatchEvent(new CustomEvent('netschool:hwdone', { detail: { source } }));
  };
  const change = { done: next };
  savingDone.set(item.key, change);
  doneRevision += 1;
  set(next);
  next ? notify('success') : tap('soft');
  try {
    await send(`hw:${item.key}`, '/api/homework/done', { key: item.key, done: next }, { done: !next });
  } catch (error) {
    if (savingDone.get(item.key) !== change) return;
    set(!next);
    notify('error');
    banner(error.message, true);
  } finally {
    if (savingDone.get(item.key) === change) {
      savingDone.delete(item.key);
      doneRevision += 1;
    }
  }
}

/** Кнопка «выполнено» под заданием на экранах урока и задания. */
function doneToggle(item, index) {
  if (item.auto_done) return '<div class="hw-done-toggle on auto">✓ Не предусмотрено — отмечено само</div>';
  if (isAutoDone(item)) return '<div class="hw-done-toggle on auto">✓ Работа на уроке — отмечено само</div>';
  if (!item.key) return '';
  return `<button class="hw-done-toggle" data-done-toggle="${index}" aria-pressed="false">Отметить выполненным</button>`;
}

function paintToggle(button, on) {
  button.classList.toggle('on', on);
  button.setAttribute('aria-pressed', String(on));
  button.textContent = on ? '✓ Выполнено' : 'Отметить выполненным';
}

/** Оживить кнопки «выполнено»; отметки подгружаются, если их ещё нет. */
function bindDoneToggles(body, items) {
  const buttons = [...body.querySelectorAll('[data-done-toggle]')];
  if (!buttons.length) return;
  const paintAll = () => buttons.forEach((button) =>
    paintToggle(button, isDoneItem(items[Number(button.dataset.doneToggle)])));
  if (state.hwDone) paintAll();
  else loadDone().then(paintAll);
  // Отметили в списке или на другом устройстве — кнопки здесь совпадут.
  const repaint = () => {
    if (body.isConnected) paintAll();
    else window.removeEventListener('netschool:hwdone', repaint);
  };
  window.addEventListener('netschool:hwdone', repaint);
  buttons.forEach((button) => button.addEventListener('click', (event) => {
    event.stopPropagation();
    // Заливка расходится от точки нажатия (app.css, .hw-done-toggle.ripple).
    const rect = button.getBoundingClientRect();
    button.style.setProperty('--x', `${event.clientX ? event.clientX - rect.left : rect.width / 2}px`);
    button.style.setProperty('--y', `${event.clientY ? event.clientY - rect.top : rect.height / 2}px`);
    button.classList.add('ripple');
    const item = items[Number(button.dataset.doneToggle)];
    saveDone(item, !isDoneItem(item), (value) => paintToggle(button, value));
  }));
}

/** Статус урока справа от времени, как в официальном приложении. Начало и
 *  конец — со сдвигом звонка из настроек, как у таймера над днём: иначе
 *  «Урок окончен» появлялся на несколько секунд раньше звонка. */
export function lessonStatus(lesson, iso, now = syncedNow(), shift = bellShift()) {
  if (lesson.moderation_cancelled) return 'Отменён';
  if (lesson.absence) return absenceText(lesson.absence) || lesson.absence;
  const absence = (lesson.marks || []).map((m) => absenceText(m.mark)).find(Boolean);
  if (absence) return absence;

  const [endH, endM] = String(lesson.end || '').split(':').map(Number);
  const [startH, startM] = String(lesson.start || '').split(':').map(Number);
  const day = new Date(`${iso}T00:00:00`);
  if (Number.isFinite(endH)) {
    const end = new Date(day);
    end.setHours(endH, endM || 0, shift);
    if (now >= end) return 'Урок окончен';
    if (Number.isFinite(startH)) {
      const start = new Date(day);
      start.setHours(startH, startM || 0, shift);
      if (now >= start) return 'Идёт урок';
    }
  } else if (day < new Date(now.getFullYear(), now.getMonth(), now.getDate())) {
    return 'Урок окончен';
  }
  return '';
}

/** Оценки урока без отметок посещаемости: пропуски идут статусом. */
export function realMarks(marks) {
  return (marks || []).filter((m) => !isAbsence(m.mark));
}

/** Оценка в рамке. weight — коэффициент маленькой цифрой в углу
 *  (виден в новом дизайне, см. .mw в new.css). */
export function markBox(mark, extra = '', weight = null) {
  const coef = weight == null ? '' : `<sup class="mw">${esc(String(weight).replace('.', ','))}</sup>`;
  return `<span class="mark-box ${markClass(mark)} ${extra}">${esc(mark)}${coef}</span>`;
}

function timeRange(lesson) {
  return lesson.time || [lesson.start, lesson.end].filter(Boolean).join(' – ');
}

function bindSubject(body, subject, iso) {
  body.querySelector('[data-subject-results]')?.addEventListener('click', async () => {
    const { openSubjectForDate } = await import('./totals.js');
    openSubjectForDate(subject, iso);
  });
}

/** Статус на открытом экране урока («Идёт урок» → «Урок окончен») меняется
 *  со звонком, пока экран открыт. */
function keepStatusFresh(body, lesson, iso) {
  const schedule = () => setTimeout(() => {
    // Экран закрыли — отсчёт больше не нужен.
    if (!body.isConnected) return;
    const el = body.querySelector('[data-lesson-status]');
    if (el) el.textContent = lessonStatus(lesson, iso);
    schedule();
  }, msToBell());
  schedule();
}

function compactTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date).replace(',', '');
}

/* Обновление свайпом: тот же урок, задание или оценка из только что
 * загруженной недели. Не нашлось (урок убрали) — показываем прежнее. */
const lessonsOf = (iso) => dayData(iso)?.lessons || [];

function freshLesson(lesson, iso) {
  return lessonsOf(iso).find((item) => lessonNo(item) === lessonNo(lesson) && item.subject === lesson.subject) || lesson;
}

function freshHomework(item) {
  const day = dayData(item.date);
  const items = [...(day?.homework || []), ...lessonsOf(item.date).flatMap((lesson) => lesson.homework || [])];
  return items.find((other) => (
    (item.revision_key && other.revision_key === item.revision_key)
    || (item.id && other.id === item.id)
    || (item.key && other.key === item.key)
  )) || item;
}

function freshMark(mark) {
  const date = mark.moderation_date || mark.date;
  const day = dayData(date);
  return [...(day?.marks || []), ...lessonsOf(date).flatMap((lesson) => lesson.marks || [])]
    .find((other) => other.subject === mark.subject && other.type === mark.type && other.title === mark.title
      && other.lesson_number === mark.lesson_number && other.date === mark.date) || mark;
}

export function openLesson(lesson, iso) {
  const body = pushScreen(`Урок ${lessonNo(lesson)}`.trim(), fullDate(iso));
  markScreen(body, 'lesson', [lesson, iso]);
  reopenOnRefresh(body, () => openLesson(freshLesson(lesson, iso), iso), () => ensureWeek(iso, true));
  const status = lessonStatus(lesson, iso);

  // Горизонтальная лента, как в приложении: кабинет, учитель, тема —
  // только то, что школа заполнила.
  const info = [
    ['Кабинет', lesson.room],
    ['Учитель', lesson.teacher],
  ].filter(([, value]) => value);

  const blocks = [
    // Новый дизайн: оценка целиком здесь — с коэффициентом и временем внесения.
    ...realMarks(lesson.marks).map((mark, index) => isNewDesign() ? markBlock(mark) : `
      <button class="task-block task-mark" data-mark="${index}">
        <div class="task-head">
          <span class="task-icon">${ICONS.chat}</span>
          <span class="task-kind">${esc(mark.type || 'Оценка')}</span>
          ${markBox(mark.mark)}
        </div>
        ${markOriginalDate(mark)}
        <span class="task-go">Перейти ›</span>
      </button>`),
    // Новый дизайн: задание целиком прямо здесь, без отдельного экрана.
    ...(lesson.homework || []).map((item, index) => isNewDesign() ? homeworkBlock(item, index) : `
      <button class="task-block task-hw" data-hw="${index}">
        <div class="task-head">
          <span class="task-icon">${ICONS.homework}</span>
          <span class="task-kind">${esc(homeworkKind(item))}</span>
          ${item.attachments?.length ? `<span class="clip">${ICONS.clip}</span>` : ''}
        </div>
        <span class="task-go">Перейти ›</span>
      </button>${doneToggle(item, index)}`),
  ];

  body.innerHTML = `
    <div class="card lesson-head winter-detail winter-detail-lesson">
      <div class="lesson-title"><span class="lc-num">${esc(lessonNo(lesson))}</span>
        <button class="link subject-link" data-subject-results>${esc(lesson.subject)}</button></div>
      ${lesson.is_elective ? '<div class="lc-badges"><span class="elective-badge">Внеурочка</span></div>' : ''}
      <div class="lc-bottom"><span>${esc(timeRange(lesson))}</span><span data-lesson-status>${esc(status)}</span></div>
      ${lesson.schoolTime ? `<div class="muted small">В дневнике: ${esc(lesson.schoolTime)}</div>` : ''}
      ${distanceButton(lesson)}
      <button class="link lesson-edit-link" data-lesson-edit>${lesson.addedBy ? 'Изменить свой урок' : 'Изменить время или скрыть'}</button>
    </div>
    ${info.length ? `<div class="info-strip">${info
      .map(([label, value]) => `<div class="info-card"><div class="info-label">${label}</div><div class="info-value">${esc(value)}</div></div>`)
      .join('')}</div>` : ''}
    ${lesson.topic ? `<div class="info-card info-topic"><div class="info-label">Тема урока</div>
      <div class="info-value">${esc(lesson.topic)}</div></div>` : ''}
    ${blocks.join('') || '<div class="empty">Заданий на этот урок нет</div>'}`;

  bindSubject(body, lesson.subject, iso);
  bindDistance(body);
  keepStatusFresh(body, lesson, iso);
  // После правки карточка урока устарела — возвращаемся к дню.
  body.querySelector('[data-lesson-edit]').addEventListener('click', () => openLessonEditor(lesson, iso, popScreen));
  if (isNewDesign()) {
    loadComments(body, lesson.homework || []);
    loadAnswers(body, lesson.homework || []);
    loadSolve(body, lesson.homework || []);
  }
  bindDoneToggles(body, lesson.homework || []);

  const marks = realMarks(lesson.marks);
  body.querySelectorAll('[data-mark]').forEach((el) =>
    el.addEventListener('click', () => openMark(marks[Number(el.dataset.mark)], lesson.subject, lesson.topic))
  );
  body.querySelectorAll('[data-hw]').forEach((el) =>
    el.addEventListener('click', () => openHomework(lesson.homework[Number(el.dataset.hw)], lesson.topic))
  );
}

/** Оценка на экране урока: вид работы, оценка с коэффициентом, комментарий
 *  учителя и когда внесена. */
function markOriginalDate(mark) {
  return mark.moderation_date && mark.date !== mark.moderation_date
    ? `<div class="hw-times">Фактически оценка за ${esc(dayMonth(mark.date))}</div>`
    : '';
}

function markBlock(mark) {
  const work = realTopic(mark.topic, mark);
  const entered = compactTime(mark.marked_at || mark.published_at);
  return `<div class="task-block task-mark mark-inline">
      <div class="task-head">
        <span class="task-icon">${ICONS.chat}</span>
        <span class="task-kind">${esc(mark.type || 'Оценка')}</span>
        ${markBox(mark.mark, 'big', mark.weight || 1)}
      </div>
      ${work ? `<div class="detail-text">${esc(work)}</div>` : ''}
      ${mark.comment ? `<div class="mark-comment"><span class="detail-label">Комментарий учителя</span>${esc(mark.comment)}</div>` : ''}
      ${markOriginalDate(mark)}
      ${entered ? `<div class="hw-times">Внесена ${esc(entered)}</div>` : ''}
    </div>`;
}

/** Домашнее задание на экране урока: текст, файлы и когда опубликовано. */
function homeworkBlock(item, index) {
  const timestamps = homeworkTimes(item);
  return `<div class="task-block task-hw hw-inline">
      <div class="task-head">
        <span class="task-icon">${ICONS.homework}</span>
        <span class="task-kind">${esc(homeworkKind(item))}</span>
        ${Number(item.weight) > 1 ? `<span class="hw-weight">вес ${esc(item.weight)}</span>` : ''}
      </div>
      <div class="detail-text">${escRich(item.text) || '<span class="muted">—Не указано—</span>'}</div>
      ${commentSlot(item)}
      ${attachmentsHtml(item.attachments)}
      ${homeworkChangesHtml(item)}
      ${timestamps.length ? `<div class="hw-times">${timestamps.map(esc).join(' · ')}</div>` : ''}
      ${solveSlot(item, index)}
      ${answerSlot(item)}
      ${doneToggle(item, index)}
    </div>`;
}

function commentSlot(item) {
  const comment = typeof item.comment === 'string' ? item.comment.trim() : '';
  if (!item.id && !comment) return '';
  return `<div class="hw-comment" data-comment-for="${esc(item.id)}" ${comment ? '' : 'hidden'}>${comment ? commentHtml(comment) : ''}</div>`;
}

function commentHtml(text) {
  return `<div class="detail-label">Комментарий к заданию</div><div class="detail-text">${escRich(text)}</div>`;
}

function loadComments(body, items) {
  for (const item of items) {
    if (!item.id || item.comment?.trim()) continue;
    const slot = body.querySelector(`[data-comment-for="${CSS.escape(String(item.id))}"]`);
    if (!slot) continue;
    api(`/api/homework/${encodeURIComponent(item.id)}/comment`)
      .then(({ data }) => {
        if (!data.comment?.trim()) return;
        item.comment = data.comment;
        slot.innerHTML = commentHtml(data.comment);
        slot.hidden = false;
      })
      .catch(() => {});
  }
}

/** Когда задание опубликовали и когда его заметила наша система. Второе —
 *  только если разница больше 10 минут (или времени публикации нет):
 *  иначе это одно и то же событие и строка лишняя. */
export function homeworkTimes(item, format = compactTime) {
  const published = format(item.published_at);
  const observed = format(item.observed_at);
  const close = published && observed
    && Math.abs(new Date(item.observed_at) - new Date(item.published_at)) <= 10 * 60 * 1000;
  return [
    published ? `Опубликовано ${published}` : '',
    observed && !close ? `Замечено системой ${observed}` : '',
  ].filter(Boolean);
}

export function homeworkChangesHtml(item) {
  if (!item.changes?.length) return '';
  const hasText = change => typeof change.old_text === 'string'
    && !/^(?:---)?Не указана(?:---)?$/i.test(change.old_text.trim()) && change.old_text.trim();
  const changes = item.changes.filter(change => hasText(change) || typeof change.old_comment === 'string'
    || change.added_files?.length || change.removed_files?.length);
  if (!changes.length) return '';
  const rows = changes.map((change) => `
    <li>
      <time datetime="${esc(change.seen_at)}">${esc(compactTime(change.seen_at))}</time>
      ${hasText(change) ? `
        <div class="detail-text"><strong>Текст задания — было</strong>
${escRich(change.old_text) || '—'}</div>
        <div class="detail-text"><strong>Стало</strong>
${escRich(change.new_text) || '—'}</div>` : ''}
      ${typeof change.old_comment === 'string' ? `
        <div class="detail-label">Комментарий учителя</div>
        <div class="detail-text"><strong>Было</strong>
${escRich(change.old_comment) || '—'}</div>
        <div class="detail-text"><strong>Стало</strong>
${escRich(change.new_comment) || '—'}</div>` : ''}
      ${change.added_files?.length ? `<div class="detail-text"><strong>Добавили</strong>
${change.added_files.map(esc).join('\n')}</div>` : ''}
      ${change.removed_files?.length ? `<div class="detail-text"><strong>Убрали</strong>
${change.removed_files.map(esc).join('\n')}</div>` : ''}
    </li>`).join('');
  return `<details class="hw-changes">
    <summary>Изменения (${changes.length})</summary>
    <ol>${rows}</ol>
  </details>`;
}

export function openHomework(item, topic = '') {
  topic = topic || item.topic || '';
  const body = pushScreen(homeworkKind(item), forDate(item.date));
  markScreen(body, 'homework', [item, topic]);
  reopenOnRefresh(body, () => openHomework(freshHomework(item), topic), () => ensureWeek(item.date, true));
  const timestamps = homeworkTimes(item);
  body.innerHTML = `
    <div class="detail">
      <h2><button class="subject-link" data-subject-results>${esc(item.subject)}</button></h2>
      <div class="detail-weight">Вес задания: ${esc(item.weight || 1)}</div>
      ${topic ? `<div class="detail-label">Тема урока</div><div class="detail-text">${esc(topic)}</div>` : ''}
      <div class="assignment-heading"><span class="detail-label">Задание</span>
        ${timestamps.length ? `<span class="assignment-times">${timestamps.map(esc).join('<br>')}</span>` : ''}</div>
      <div class="detail-text">${escRich(item.text) || '<span class="muted">—Не указано—</span>'}</div>
      ${commentSlot(item)}
      ${attachmentsHtml(item.attachments)}
      ${homeworkChangesHtml(item)}
      ${solveSlot(item, 0)}
      ${answerSlot(item)}
      ${doneToggle(item, 0)}
    </div>`;
  bindSubject(body, item.subject, item.date);
  loadComments(body, [item]);
  loadAnswers(body, [item]);
  loadSolve(body, [item]);
  bindDoneToggles(body, [item]);
}

/** Текст, который на самом деле тема, а не повтор оценки или типа работы. */
function realTopic(text, mark) {
  const value = String(text ?? '').trim();
  if (!value) return '';
  const same = [mark.mark, mark.type, mark.title, 'Оценка'].map((item) => String(item ?? '').trim().toLowerCase());
  return same.includes(value.toLowerCase()) ? '' : value;
}

export function openMark(mark, subject, lessonTopic = '') {
  const body = pushScreen(mark.type || 'Оценка', forDate(mark.moderation_date || mark.date));
  markScreen(body, 'mark', [mark, subject, lessonTopic]);
  reopenOnRefresh(body, () => openMark(freshMark(mark), subject, lessonTopic), () => ensureWeek(mark.moderation_date || mark.date, true));
  // Тема — это тема урока; название работы показываем отдельно, если оно
  // есть и не совпадает с ней. Раньше в «Тему» шло что попало, вплоть до
  // самой оценки, когда у работы не было названия.
  const topic = realTopic(lessonTopic || mark.lesson_topic, mark);
  const work = realTopic(mark.topic, mark);
  const absence = mark.type === 'Посещаемость' || isAbsence(mark.mark);
  body.innerHTML = `
    <div class="detail">
      <h2><button class="subject-link" data-subject-results>${esc(subject || mark.subject)}</button></h2>
      ${!absence ? `<div class="detail-weight">Вес задания: ${esc(mark.weight || 1)}</div>` : ''}
      <div class="detail-label">Тема урока</div>
      <div class="detail-text">${esc(topic) || '<span class="muted">—Не указана—</span>'}</div>
      ${!absence ? `<div class="assignment-heading"><span class="detail-label">Задание</span>
        ${mark.published_at ? `<span class="assignment-times">Опубликовано ${esc(compactTime(mark.published_at))}</span>` : ''}</div>
        <div class="detail-text">${esc(work) || '<span class="muted">—Не указано—</span>'}</div>` : ''}
      <div class="grade-row ${absence ? 'absence' : ''}">
        <span>${absence ? esc(absenceText(mark.mark) || 'Посещаемость') : mark.mark === DUTY_MARK ? 'Долг: работа не сдана в срок, в среднем считается как 2' : 'Оценка'}</span>
        ${mark.marked_at ? `<span class="grade-entered">Внесена ${esc(compactTime(mark.marked_at))}</span>` : ''}
        ${markBox(mark.mark)}
      </div>
      ${markOriginalDate(mark)}
      ${mark.comment ? `<div class="detail-label">Комментарий учителя</div><div class="detail-text">${esc(mark.comment)}</div>` : ''}
    </div>`;
  bindSubject(body, subject || mark.subject, mark.date);
}
