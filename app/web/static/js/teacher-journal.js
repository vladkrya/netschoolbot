// Классный журнал учителя.
'use strict';

import { $, api, avgClass, demo, esc, formatAverage, isReadOnly, showFailure, showLoading, skeleton } from './core.js';

import { mountTeacherGrading } from './teacher-grading.js';
import { isWinter } from './appearance.js';
import { winterEmpty } from './winter-empty.js';

let filters;
let lastPayload;
let lastUpdated;
let lastStatus = "";
let journalContext;
let loadId = 0;
let saving = false;

function formatUpdated(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  const now = new Date();
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) {
    return `Обновлено в ${time}`;
  }
  return `Обновлено ${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}, ${time}`;
}

function list(data, names) {
  for (const name of names) if (Array.isArray(data && data[name])) return data[name];
  return [];
}
function number(item, names) {
  for (const name of names) if (Number.isFinite(Number(item && item[name]))) return Number(item[name]);
  return 0;
}
function label(item, names) {
  for (const name of names) if (item && item[name]) return String(item[name]);
  return '';
}
function options(items, ids, names, preferred) {
  let targetId = null;
  const prefStr = preferred != null ? String(preferred).toLowerCase() : '';
  if (prefStr) {
    for (const item of items) {
      const val = number(item, ids);
      const lbl = label(item, names).toLowerCase();
      if (String(val) === prefStr || lbl === prefStr || lbl.includes(prefStr)) {
        targetId = val;
        break;
      }
    }
  }
  if (targetId === null && items.length) {
    targetId = number(items[0], ids);
  }
  let selectedFound = false;
  return items.map((item) => {
    const value = number(item, ids);
    const isSel = value === targetId && !selectedFound;
    if (isSel) selectedFound = true;
    return value ? '<option value="' + value + '"' + (isSel ? ' selected' : '') + '>' + esc(label(item, names)) + '</option>' : '';
  }).join('');
}
function data() {
  return {
    classes: list(filters, ['classes', 'classGroups', 'classList']),
    subjects: list(filters, ['subjectGroups', 'subjects', 'subjectList']),
    terms: list(filters, ['terms', 'periods']),
    years: list(filters, ['years', 'schoolYears']),
  };
}
function selected(id) { return Number($(id)?.value) || 0; }
function yearId(years) {
  return number(filters, ['yearId']) || number(filters && filters.year, ['id', 'yearId']) ||
    number(years[0], ['id', 'yearId']);
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  const parts = String(dateStr).split('T')[0].split('-');
  if (parts.length === 3) {
    const [, m, d] = parts;
    return `${d.padStart(2, '0')}.${m.padStart(2, '0')}`;
  }
  return String(dateStr).slice(5, 10);
}

function renderFilter() {
  const choices = data();
  const year = yearId(choices.years);
  const defs = filters?.defaults || {};
  const prefClass = defs.classId || '5а';
  const prefSubject = defs.subjectId || 'алгебра';
  const prefTerm = defs.termId || null;

  function subjectsFor(cid) {
    const key = String(cid);
    if (filters?.subjectsByClass && filters.subjectsByClass[key]?.length) {
      return filters.subjectsByClass[key];
    }
    return choices.subjects;
  }

  $('teacherJournalContent').innerHTML =
    '<section class="teacher-journal"><h2 class="teacher-title">Классный журнал</h2>' +
    '<div class="teacher-filters">' +
    '<label>Класс<select id="teacherClass">' + options(choices.classes, ['id', 'classId'], ['name', 'className', 'title'], prefClass) + '</select></label>' +
    '<label>Предмет<select id="teacherSubject"></select></label>' +
    '<label>Период<select id="teacherTerm">' + options(choices.terms, ['id', 'termId'], ['name', 'title'], prefTerm) + '</select></label>' +
    '<input id="teacherYear" type="hidden" value="' + year + '">' +
    '</div><button class="primary-btn" id="teacherLoad">Показать оценки</button>' +
    '<div id="teacherJournalResult"></div></section>';

  function updateSubjects(preferred) {
    const cid = selected('teacherClass');
    const items = subjectsFor(cid);
    $('teacherSubject').innerHTML = options(items, ['id', 'subjectGroupId', 'sgId'], ['name', 'subjectName', 'title'], preferred);
  }

  updateSubjects(prefSubject);

  $('teacherLoad').addEventListener('click', () => loadJournal(true));
  $('teacherClass').addEventListener('change', () => {
    updateSubjects();
    loadJournal();
  });
  $('teacherSubject').addEventListener('change', loadJournal);
  $('teacherTerm').addEventListener('change', loadJournal);
}

function renderJournal(payload) {
  const journal = payload && payload.journals && payload.journals[0];
  const box = $('teacherJournalResult');
  if (!box) return;
  if (!journal) {
    box.innerHTML = isWinter()
      ? winterEmpty('journal', 'В выбранном периоде оценок пока нет', { compact: true })
      : '<p class="empty">В выбранном периоде оценок пока нет.</p>';
    return;
  }
  const meetings = journal.classMeeting || [];
  const dates = new Map(meetings.map((item) => [item.id, item.date]));
  const attendance = new Map();
  const meetingsWithAttendance = new Set();
  for (const row of journal.attendance || []) {
    const meetingId = row.classMeetingId ?? row.cmId;
    if (meetingId == null || !row.reason) continue;
    attendance.set(row.studentId + ':' + meetingId, row.reason);
    meetingsWithAttendance.add(meetingId);
  }
  const columns = [
    ...(journal.assignments || []).filter((item) => !item.isNotAssigned),
    ...[...meetingsWithAttendance].map((classMeetingId) => ({ classMeetingId, attendance: true })),
  ].sort((a, b) =>
    String(dates.get(a.classMeetingId) || '').localeCompare(String(dates.get(b.classMeetingId) || '')) ||
    (a.classMeetingId ?? 0) - (b.classMeetingId ?? 0) ||
    Number(Boolean(b.attendance)) - Number(Boolean(a.attendance)) || (a.id ?? 0) - (b.id ?? 0));
  const marks = new Map((journal.marks || []).map((item) => [item.studentId + ':' + item.assignmentId, item.mark]));
  const averages = new Map((journal.avgMarks || []).map((item) => [item.studentId, item.avgMark]));
  const editable = journalContext && !demo && !isReadOnly() && !journalContext.iup;
  const head = columns.map((item, colIdx) => {
    const date = esc(formatDate(dates.get(item.classMeetingId)));
    if (item.attendance) return '<th scope="col" title="Посещаемость">' + date + '<br>Посещ.</th>';
    const title = esc(item.assignmentName || 'Задание');
    const weight = item.weight ?? marksWeight(journal.marks, item.id);
    const label = date + (weight > 0 ? ' · ×' + esc(String(weight)) : '');
    return '<th scope="col" data-col="' + colIdx + '" title="' + title + '">' +
      (editable && item.classMeetingId
        ? '<button type="button" class="teacher-mark" data-weight-column="' + colIdx +
          '" aria-label="Изменить вес: ' + title + '">' + label + '</button>'
        : label) + '</th>';
  }).join('');
  const rows = (journal.students || []).map((student, rowIndex) => {
    const avgVal = averages.get(student.id);
    const avgCls = avgVal != null ? avgClass(avgVal) : '';
    const fullName = student.fullName || student.name || '';
    return '<tr data-row="' + rowIndex + '"><th scope="row" class="teacher-student" title="' + esc(fullName) + '">' + (rowIndex + 1) + '. ' +
      esc(fullName) + '</th>' + columns.map((item, colIdx) => {
        if (item.attendance) {
          const reason = attendance.get(student.id + ':' + item.classMeetingId);
          return '<td class="teacher-attendance">' + esc(String(reason ?? '')) + '</td>';
        }
        const mark = marks.get(student.id + ':' + item.id);
        return '<td class="teacher-cell" data-col="' + colIdx + '">' +
          (editable && item.classMeetingId
            ? '<button type="button" class="teacher-mark" aria-label="' +
              esc('Оценка: ' + fullName + ' · ' + (item.assignmentName || 'Урок')) + '">' +
              esc(String(mark || '—')) + '</button>'
            : esc(String(mark || ''))) + '</td>';
      }).join('') +
      '<td class="teacher-average ' + avgCls + '">' + (formatAverage(avgVal) || '—') + '</td></tr>';
  }).join('');
  const updatedText = formatUpdated(lastUpdated) + lastStatus;
  const caption = [journal.className, journal.subjectGroupName].filter(Boolean).map(esc);
  box.innerHTML = '<div class="teacher-caption-row"><p class="teacher-caption">' +
    caption.map((part) => '<span>' + part + '</span>').join('<span class="teacher-caption-separator"> · </span>') + '</p>'  + (updatedText ? '<span class="teacher-updated">' + esc(updatedText) + '</span>' : '') +
    '</div>' + (editable && meetings.length
      ? '<button type="button" class="primary-btn" id="teacherAddColumn">Добавить контрольную</button>'
      : '') +
    '<p class="teacher-hint" role="status" id="teacherSaveStatus"></p><div id="teacherGrading"></div>' +
    '<div id="teacherMarkEditor"></div>' +
    '<div class="teacher-table-wrap" data-own-gesture="true"><table class="teacher-table"><thead><tr><th scope="col">Ученик</th>' +
    head + '<th scope="col">Средний</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  const context = journalContext;
  if (context) {
    const periods = data().terms.map((term) => ({
      id: number(term, ['id', 'termId']), name: label(term, ['name', 'title']),
    }));
    mountTeacherGrading($('teacherGrading'), journal, periods, context.term_id, async (termId) => {
      const result = await api('/api/teacher/journal?' + journalParams({ ...context, term_id: termId }));
      return result.data?.journals?.[0];
    }, (editable || demo) ? (marks) => api('/api/teacher/journal/totals', {
      method: 'POST', body: JSON.stringify({ ...context, marks }),
    }) : null);
  }
  const add = $('teacherAddColumn');
  if (add) add.onclick = () => editColumn(meetings);
  for (const button of box.querySelectorAll('[data-weight-column]')) {
    const item = columns[Number(button.dataset.weightColumn)];
    button.onclick = () => editColumn(meetings, item, item.weight ?? marksWeight(journal.marks, item.id));
  }

  const table = box.querySelector('.teacher-table');
  if (table) {
    table.addEventListener('click', (event) => {
      const target = event.target;
      const studentTh = target.closest('.teacher-student');
      const cellTd = target.closest('.teacher-cell');

      if (studentTh) {
        const tr = studentTh.closest('tr');
        const wasSelected = tr.classList.contains('row-selected') && !table.querySelector('.cell-selected');
        table.querySelectorAll('.row-selected').forEach((el) => el.classList.remove('row-selected'));
        table.querySelectorAll('.col-selected').forEach((el) => el.classList.remove('col-selected'));
        table.querySelectorAll('.cell-selected').forEach((el) => el.classList.remove('cell-selected'));
        if (!wasSelected) {
          tr.classList.add('row-selected');
        }
        return;
      }

      if (cellTd) {
        const tr = cellTd.closest('tr');
        const col = cellTd.dataset.col;
        if (target.closest('.teacher-mark')) {
          editMark(journal.students[Number(tr.dataset.row)], columns[Number(col)], marks);
        }
        const headerTh = table.querySelector('thead th[data-col="' + col + '"]');
        const wasSelected = cellTd.classList.contains('cell-selected');

        table.querySelectorAll('.row-selected').forEach((el) => el.classList.remove('row-selected'));
        table.querySelectorAll('.col-selected').forEach((el) => el.classList.remove('col-selected'));
        table.querySelectorAll('.cell-selected').forEach((el) => el.classList.remove('cell-selected'));

        if (!wasSelected) {
          tr.classList.add('row-selected');
          cellTd.classList.add('cell-selected');
          if (headerTh) headerTh.classList.add('col-selected');
        }
        return;
      }
    });
  }
}

function editMark(student, assignment, marks) {
  const editor = $('teacherMarkEditor');
  if (saving || !editor || !journalContext) return;
  const raw = marks.get(student.id + ':' + assignment.id);
  const previous = raw == null || raw === '' ? null : Number(raw);
  if (previous !== null && ![1, 2, 3, 4, 5].includes(previous)) return;
  const request = {
    ...journalContext, meeting_id: assignment.classMeetingId,
    assignment_id: assignment.id, student_id: student.id, previous,
  };
  editor.innerHTML = '<form class="teacher-filters"><label>' +
    esc(student.fullName || student.name || 'Ученик') +
    '<select name="mark" required><option value="">Выберите оценку</option>' +
    [1, 2, 3, 4, 5].map((mark) =>
      '<option value="' + mark + '"' + (mark === previous ? ' selected' : '') + '>' + mark + '</option>'
    ).join('') + '</select></label><button class="primary-btn" type="submit">Сохранить</button>' +
    '<button type="button" data-cancel>Отмена</button></form>';
  const form = editor.querySelector('form');
  form.querySelector('[data-cancel]').onclick = () => { editor.replaceChildren(); };
  editor.scrollIntoView({ block: 'nearest' });
  form.elements.mark.focus();
  form.onsubmit = (event) => {
    event.preventDefault();
    const mark = Number(form.elements.mark.value);
    if (mark === previous) {
      editor.replaceChildren();
      return;
    }
    saveJournalEdit(form, '/api/teacher/journal/mark', { ...request, mark }, 'Оценка сохранена.');
  };
}

function marksWeight(marks, assignmentId) {
  return marks?.find((row) => row.assignmentId === assignmentId && row.weight != null)?.weight;
}

function editColumn(meetings, assignment, currentWeight) {
  const editor = $('teacherMarkEditor');
  if (saving || !editor || !journalContext) return;
  const context = journalContext;
  const creation = !assignment;
  const lessonOptions = [...meetings].sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .map((meeting) => {
      const time = meeting.lessonNum ?? meeting.lessonNumber;
      const title = [formatDate(meeting.date), time ? 'урок ' + time : '', meeting.lessonName || '']
        .filter(Boolean).join(' · ');
      return '<option value="' + Number(meeting.id) + '">' + esc(title) + '</option>';
    }).join('');
  editor.innerHTML = '<form class="teacher-filters">' +
    (creation
      ? '<label>Урок<select name="meeting" required><option value="">Выберите урок</option>' +
        lessonOptions + '</select></label><label>Название<input name="title" value="Контрольная работа" required></label>'
      : '<p>' + esc(assignment.assignmentName || 'Задание') + '</p>') +
    '<label>Вес<input name="weight" type="number" min="1" step="1" required value="' +
    (creation ? '3' : Number(currentWeight) > 0 ? Number(currentWeight) : '') + '"></label>' +
    '<button class="primary-btn" type="submit">' + (creation ? 'Создать' : 'Сохранить вес') + '</button>' +
    '<button type="button" data-cancel>Отмена</button></form>';
  const form = editor.querySelector('form');
  form.querySelector('[data-cancel]').onclick = () => { editor.replaceChildren(); };
  editor.scrollIntoView({ block: 'nearest' });
  (creation ? form.elements.meeting : form.elements.weight).focus();
  form.onsubmit = (event) => {
    event.preventDefault();
    const fields = creation
      ? { meeting_id: Number(form.elements.meeting.value), name: form.elements.title.value }
      : { meeting_id: assignment.classMeetingId, assignment_id: assignment.id };
    saveJournalEdit(form, '/api/teacher/journal/column',
      { ...context, ...fields, weight: Number(form.elements.weight.value) },
      creation ? 'Контрольная создана.' : 'Вес сохранён.');
  };
}

async function saveJournalEdit(form, path, body, message) {
  if (saving) return;
  const status = $('teacherSaveStatus');
  const filtersAtSave = loadId;
  saving = true;
  for (const control of form.elements) control.disabled = true;
  status.textContent = 'Сохраняем…';
  try {
    await api(path, { method: 'POST', body: JSON.stringify(body) });
    if (filtersAtSave === loadId) {
      await loadJournal(true);
      const freshStatus = $('teacherSaveStatus');
      if (freshStatus && loadId === filtersAtSave + 1) freshStatus.textContent = message;
    }
  } catch (error) {
    status.textContent = error.message || 'Не удалось сохранить изменения.';
    for (const control of form.elements) control.disabled = false;
  } finally {
    saving = false;
  }
}

function journalParams({ iup, ...context }) {
  return new URLSearchParams({ ...context, ...(iup ? { iup: '1' } : {}) });
}

async function loadJournal(refresh = false) {
  const box = $('teacherJournalResult');
  if (!box) return;
  const currentLoad = ++loadId;
  if (refresh !== true) {
    journalContext = null;
    lastPayload = null;
  }
  const classId = selected('teacherClass');
  const subjectId = selected('teacherSubject');
  const termId = selected('teacherTerm');
  const yearIdVal = selected('teacherYear');
  if (!classId || !subjectId || !termId) {
    box.innerHTML = '<p class="empty">Выберите класс, предмет и период.</p>';
    return;
  }
  const classItem = data().classes.find((c) => number(c, ['id', 'classId']) === classId);
  const isIup = Boolean(classItem && (classItem.isIup || String(classItem.name || '').includes('*')));
  const context = { class_id: classId, subject_group_id: subjectId,
    term_id: termId, year_id: yearIdVal, iup: isIup };
  const params = journalParams(context);
  if (refresh === true) params.set('refresh', '1');
  if (refresh !== true || !box.children.length) showLoading(box, skeleton(5, 'journal'));
  else {
    const status = box.querySelector('.teacher-updated');
    if (status) status.textContent = formatUpdated(lastUpdated) + ' · Обновляем…';
  }
  try {
    const res = await api('/api/teacher/journal?' + params);
    if (currentLoad !== loadId) return;
    journalContext = context;
    lastPayload = res.data;
    lastUpdated = Date.parse(res.updated_at) || (demo ? Date.now() : 0);
    lastStatus = res.refreshing ? " · Обновляем…" : res.offline || res.stale ? " · Сохранённые данные" : "";
    renderJournal(res.data);
  } catch (error) {
    if (currentLoad !== loadId) return;
    showFailure(box, error, '<p class="empty">' + esc(error.message || 'Не удалось загрузить журнал') + '</p>');
  }
}

export async function loadTeacherJournal(force = false) {
  const container = $('teacherJournalContent');
  if (!container) return;
  if (filters && lastPayload) {
    if (saving) return;
    if (!$('teacherClass')) {
      renderFilter();
    }
    renderJournal(lastPayload);
    if (force || Date.now() - lastUpdated >= 60000) await loadJournal(true);
    return;
  }
  showLoading(container, skeleton(6, 'journal'));
  try {
    if (!filters) {
      filters = (await api('/api/teacher/journal/filter')).data;
    }
    const choices = data();
    if (!choices.classes.length || !choices.subjects.length || !choices.terms.length) {
      container.innerHTML = '<section class="teacher-journal"><h2 class="teacher-title">Классный журнал</h2><p class="empty">Учительский журнал для этого аккаунта недоступен.</p></section>';
      return;
    }
    renderFilter();
    await loadJournal();
  } catch (error) {
    showFailure(container, error, '<p class="empty">' + esc(error.message || 'Ошибка загрузки') + '</p>');
  }
}
