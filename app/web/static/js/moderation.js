import { api, banner, DEFAULT_THRESHOLDS, esc, showFailure } from './core.js';
import { popScreen, pushScreen, topScreen } from './screens.js';
import { syncPrefs } from './prefs.js';

function formatDate(iso) {
  return iso.split('-').reverse().join('.');
}
const root = '/api/moderation';
const reasons = { time: 'Неверное время', room: 'Неверный кабинет', subject: 'Неверный предмет', cancelled: 'Уточнить отмену' };
const post = (path, body) => api(root + path, { method: 'POST', body: JSON.stringify(body) });

function noticeDetail(text) {
  return esc(text).replace(/\b\d{2}:\d{2}–\d{2}:\d{2}\b/g, '<span class="moderation-time">$&</span>');
}

const DISMISSED_KEY = 'ns-moderation-dismissed';
const dismissedNotices = new Set();
const reportStatus = new Map();

try {
  const saved = JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]');
  if (Array.isArray(saved)) saved.forEach(id => dismissedNotices.add(String(id)));
} catch { /* При отключённом хранилище работает до перезагрузки. */ }

export function visibleNotices(notices = []) {
  return notices.filter(notice => !dismissedNotices.has(String(notice.id)));
}

export function noticesHtml(notices, readonly = false) {
  if (!notices.length) return '';
  const items = notices.map(({ id, text, title, detail, source }) => {
    const status = reportStatus.get(String(id));
    const sent = status?.sent;
    return `<div class="moderation-notice-item">
      <b>${noticeDetail(title || text)}</b>
      ${detail ? `<p class="moderation-detail">${noticeDetail(detail)}</p>` : ''}
      <p class="muted small">${esc(source || 'Изменение внесено в СГОшке')}</p>
      ${readonly ? '' : `<div class="moderation-notice-actions"><details ${status && !sent ? 'open' : ''}><summary>Сообщить об ошибке</summary>
          <form data-report-notice="${esc(id)}" ${sent ? 'hidden' : ''}>
            <label>Что неверно <select name="reason" required><option value="">Выбери причину</option>
              ${Object.entries(reasons).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}
            </select></label>
            <button class="chip" type="submit" ${status?.pending ? 'disabled' : ''}>Отправить</button>
          </form>
        </details></div>`}
      <p class="small" data-notice-status role="status" ${status?.text ? '' : 'hidden'}>${esc(status?.text || '')}</p>
    </div>`;
  }).join('');
  return `<section class="card moderation-notice">${items}
    <button class="chip" type="button" data-dismiss-notices="${esc(notices.map(notice => notice.id).join(','))}"
      ${readonly ? '' : 'data-save-dismissal'}>Понятно</button></section>`;
}

export function bindNotices(container) {
  container.querySelector('[data-dismiss-notices]')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const ids = button.dataset.dismissNotices.split(',');
    ids.forEach(id => dismissedNotices.add(id));
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissedNotices])); } catch { /* Сессия продолжает работать. */ }
    button.closest('.moderation-notice').remove();
    if (button.hasAttribute('data-save-dismissal')) {
      try { await post('/dismiss-notices', { ids: ids.map(Number) }); } catch { /* Сохранено на этом устройстве. */ }
    }
  });
  container.querySelectorAll('[data-report-notice]').forEach(form => form.addEventListener('submit', async event => {
    event.preventDefault();
    const id = form.dataset.reportNotice;
    if (reportStatus.get(id)?.pending || reportStatus.get(id)?.sent) return;
    const reason = form.elements.reason.value;
    if (!reason) return;
    const update = status => {
      reportStatus.set(id, status);
      const current = container.querySelector(`[data-report-notice="${id}"]`);
      if (!current) return;
      current.hidden = Boolean(status.sent);
      current.querySelector('button').disabled = Boolean(status.pending);
      current.closest('details').open = !status.sent;
      const message = current.closest('.moderation-notice-item').querySelector('[data-notice-status]');
      message.hidden = false;
      message.textContent = status.text;
    };
    update({ pending: true, text: 'Отправляем…' });
    try {
      await post(`/changes/${id}/report`, { reason });
      update({ sent: true, text: 'Сообщение отправлено. Модераторы увидят его в истории правок.' });
    } catch (error) {
      update({ text: error.message || 'Не удалось отправить сообщение. Попробуй ещё раз.' });
    }
  }));
}

function quickGrantForm() {
  return `<form class="card" data-form="quick-grant">
    <h3>Выдать модератора школы</h3>
    <label>Номер аккаунта СГОшки <input name="account_no" type="number" min="1" required></label>
    <button class="btn">Выдать модератора</button>
    <p class="muted small">Школу определим по аккаунту и подключим её расписание.</p>
    <p data-grant-result role="status" hidden></p>
  </form>`;
}

function schoolForm() {
  return `<form class="card" data-form="schools"><h3>Подключение школы</h3>
    <label>Номер аккаунта для поиска <input name="find_account" type="number" min="1"></label>
    <button type="button" class="chip" data-resolve-school>Найти школу</button>
    <label>Адрес СГО без протокола <input name="installation" required maxlength="250"></label>
    <label>ID школы в СГО <input name="school_id" type="number" min="1" required></label>
    <label>Название <input name="title" required maxlength="150"></label>
    <label><input name="enabled" type="checkbox" checked> Собирать расписание</label>
    <button class="chip">Сохранить</button></form>`;
}

function permissionForm(data, classes, role = {}) {
  const options = Object.entries(classes).map(([key, label]) =>
    `<option value="${esc(key)}" ${key === role.class_key ? 'selected' : ''}>${esc(label)}</option>`).join('');
  return `<form class="card" data-form="roles"><h3>${role.account_no ? `Права аккаунта #${role.account_no}` : 'Назначить модератора'}</h3>
    <label>Номер аккаунта <input name="account_no" type="number" min="1" value="${role.account_no || ''}" required></label>
    <label>Область <select name="class_key"><option value="">Вся школа</option>${options}</select></label>
    ${Object.entries(data.permissions).map(([key, label]) =>
      `<label class="switch-row"><span>${esc(label)}</span><input type="checkbox" name="permission" value="${key}"
        ${role.permissions?.includes(key) ? 'checked' : ''} ${role.class_key && key === 'bells' ? 'disabled' : ''}></label>`).join('')}
    <button class="chip">Сохранить права</button>
    ${role.account_no ? '<button class="chip" name="revoke" value="1">Отозвать права</button>' : ''}</form>`;
}

function shiftForm(classes) {
  return `<form class="card" data-form="shift"><h3>Смена класса</h3>
    <label>Класс <select name="class_key" required>${Object.entries(classes).map(([key, label]) =>
      `<option value="${esc(key)}">${esc(label)}</option>`).join('')}</select></label>
    <label>Смена <select name="shift"><option value="0">Неизвестна</option>
      <option value="1">Первая</option><option value="2">Вторая</option></select></label>
    <button class="chip">Сохранить</button></form>`;
}

function bellsForm(today) {
  return `<form class="card" data-form="bells"><h3>Звонки</h3>
    <label>С <input name="date" type="date" value="${esc(today)}" required></label>
    <label>По <input name="end_date" type="date"> <span class="muted small">Для одного дня оставьте пустым</span></label>
    <label><input name="school_days_only" type="checkbox" checked> Понедельник — пятница, если выбран период</label>
    <label>Смена <select name="shift"><option value="0">Все смены</option>
      <option value="1">Первая</option><option value="2">Вторая</option></select></label>
    <label>Сколько уроков оставить <input name="limit" type="number" min="0" max="20" placeholder="Все"></label>
    <details><summary>Задать время отдельных уроков</summary>
      ${Array.from({ length: 20 }, (_, index) => `<label>${index + 1}-й урок
        <input type="time" name="start${index + 1}" aria-label="Начало ${index + 1}-го урока">
        <input type="time" name="end${index + 1}" aria-label="Конец ${index + 1}-го урока">
        <small data-slot-info="${index + 1}" class="muted"></small></label>`).join('')}
    </details>
    <button class="chip">Проверить и опубликовать</button></form>`;
}

function prefillBells(form, data) {
  const date = form.elements.date.value;
  const shift = Number(form.elements.shift.value);
  const shifts = new Map((data.classes || []).map(item => [item.class_key, item.shift]));
  for (let number = 1; number <= 20; number += 1) {
    const pairs = new Set();
    for (const lesson of data.lessons) {
      if (lesson.date !== date || (shift && shifts.get(lesson.class_key) !== shift)) continue;
      const shown = lesson.effective || lesson;
      if (shown.number === number && shown.start && shown.end && !shown.moderation_cancelled) {
        pairs.add(shown.start + '|' + shown.end);
      }
    }
    const [start, end] = pairs.size === 1 ? [...pairs][0].split('|') : ['', ''];
    const from = form.elements['start' + number];
    const to = form.elements['end' + number];
    from.defaultValue = from.value = start;
    to.defaultValue = to.value = end;
    form.querySelector(`[data-slot-info="${number}"]`).textContent =
      pairs.size > 1 ? 'Разное время у классов' : pairs.size === 0 ? 'Нет данных' : '';
  }
}

function lessonForm(lesson, index, lessons) {
  const shown = lesson.effective || lesson;
  const swaps = lessons.filter(other => other.class_key === lesson.class_key
      && (other.date === lesson.date
        ? (other.effective || other).number !== shown.number
        : !shown.moderation_cancelled && !other.effective?.moderation_cancelled))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.effective || a).number - (b.effective || b).number);
  const swapForm = swaps.length ? `<form class="card moderation-swap" data-form="swap" data-lesson-index="${index}"
      data-date="${lesson.date}" data-number="${shown.number}" data-subject="${esc(shown.subject)}" data-room="${esc(shown.room || '')}">
    <h3>Поменять уроки местами</h3>
    <label>Второй урок <select name="swap_key" required>
      <option value="">Выберите урок</option>${swaps.map(other => {
      const target = other.effective || other;
      return `<option value="${esc(other.date + ":" + other.lesson_key)}" data-date="${other.date}" data-key="${esc(other.lesson_key)}" data-number="${target.number}" data-subject="${esc(target.subject)}" data-room="${esc(target.room || '')}">${formatDate(other.date)} · ${target.number}. ${esc(target.subject)}${target.moderation_cancelled ? ' (отменён)' : ''}</option>`;
    }).join('')}</select></label>
    <label class="switch-row" data-swap-rooms hidden>
      <span>Перенести кабинеты вместе с уроками</span>
      <input type="checkbox" class="switch" name="swap_rooms" switch>
    </label>
    <div class="moderation-swap-preview" aria-live="polite" hidden>
      <small class="muted">После перестановки</small><ul data-swap-order></ul>
    </div>
    <button class="btn" type="submit" disabled>Опубликовать перестановку</button>
    <p class="small" data-swap-error role="alert" hidden></p>
    </form>` : '';
  return `${shown.moderation_cancelled ? '<p class="lesson-cancelled-label">Урок отменён</p>' : ''}
    ${swapForm}<details class="card"><summary>Изменить данные урока</summary>
    <form data-form="lesson" data-lesson-index="${index}">
    <label>Предмет <input name="subject" value="${esc(lesson.subject)}" maxlength="100" required></label>
    <label>Кабинет <input name="room" value="${esc(lesson.room || '')}" maxlength="100"></label>
    <label>Номер <input name="number" type="number" min="1" max="20" value="${lesson.number}" required></label>
    <label>Начало урока <input name="start" type="time" value="${esc(lesson.effective?.start || lesson.start || '')}"></label>
    <label>Конец урока <input name="end" type="time" value="${esc(lesson.effective?.end || lesson.end || '')}"></label>
    <label><input name="cancelled" type="checkbox"> Отменить урок</label>
    <label><input name="shift_after_cancel" type="checkbox"> При отмене сдвинуть следующие уроки раньше</label>
    <label>Повторять каждую неделю по <input name="end_date" type="date"></label>
    <button class="chip">Опубликовать</button></form></details>`;
}

function previewSwap(form) {
  const target = form.elements.swap_key.selectedOptions[0];
  const preview = form.querySelector('.moderation-swap-preview');
  const order = form.querySelector('[data-swap-order]');
  const error = form.querySelector('[data-swap-error]');
  preview.hidden = error.hidden = true;
  order.replaceChildren();
  form.querySelector('[type="submit"]').disabled = !target.value;
  const crossDate = Boolean(target.value && target.dataset.date !== form.dataset.date);
  form.querySelector('[data-swap-rooms]').hidden = !crossDate;
  if (!target.value) return;
  const moveRooms = !crossDate || form.elements.swap_rooms.checked;
  for (const [date, number, subject, room] of [
    [form.dataset.date, form.dataset.number, target.dataset.subject, moveRooms ? target.dataset.room : form.dataset.room],
    [target.dataset.date, target.dataset.number, form.dataset.subject, moveRooms ? form.dataset.room : target.dataset.room],
  ].sort(([a, x], [b, y]) => a.localeCompare(b) || Number(x) - Number(y))) {
    const row = document.createElement('li');
    const roomLabel = room ? (/^\d/.test(room) ? `каб. ${room}` : room) : 'кабинет не указан';
    row.textContent = `${formatDate(date)} · ${number}-й урок · ${subject} · ${roomLabel}`;
    order.append(row);
  }
  preview.hidden = false;
  form.dataset.requestId = crypto.randomUUID();
}

function lessonList(data, classes, selectedClass, selectedDate) {
  if (!Object.keys(classes).length) {
    return '<section class="card"><p>Чтобы класс появился здесь, ученик или родитель из него должен обновить дневник в СГОшке.</p></section>';
  }
  const instance = data.lessons.map((lesson, index) => ({ lesson, index }))
    .filter(({ lesson }) => lesson.class_key === selectedClass);
  const date = selectedDate || data.today;
  const onDay = instance.filter(({ lesson }) => lesson.date === date)
    .sort((a, b) => (a.lesson.effective || a.lesson).number - (b.lesson.effective || b.lesson).number);
  return `<section class="card">
    <div class="moderation-filters">
      <label>Класс <select data-class-picker>${Object.entries(classes).map(([key, label]) =>
        `<option value="${esc(key)}" ${key === selectedClass ? 'selected' : ''}>${esc(label)}</option>`
      ).join('')}</select></label>
      <div><span>Дата</span>
        <button type="button" class="chip" data-open-date aria-label="Выбрать дату, ${esc(formatDate(date))}">${esc(formatDate(date))}</button>
      </div>
    </div>
    ${onDay.length ? `<ul class="moderation-lessons">${onDay.map(({ lesson, index }) => {
      const shown = lesson.effective || lesson;
      const time = shown.moderation_cancelled ? 'Отменён' : [shown.start, shown.end].filter(Boolean).join('–');
      const room = (shown.room || '').match(/^(?:каб\.?\s*)?(\d+[а-яa-z]?)(?=\s|$)/i)?.[1];
      return `<li><button type="button" data-open-lesson="${index}">
        <span class="moderation-lesson-number">${shown.number}</span>
        <span><strong>${esc(shown.subject)}</strong><small${shown.moderation_cancelled ? ' class="lesson-cancelled-label"' : ''}>${esc(shown.moderation_cancelled ? time : [time, room ? `каб. ${room}` : shown.room].filter(Boolean).join(' · '))}</small></span>
        <span aria-hidden="true" class="muted">›</span>
      </button></li>`;
    }).join('')}</ul>` : '<p class="muted">На этот день расписание пока не получено.</p>'}
  </section>`;
}

function addLessonForm(data, classes) {
  const options = Object.entries(classes).filter(([key]) =>
    data.school_rights.includes('lessons') || key === data.scope.class_key);
  if (!options.length) return '';
  return `<form class="card" data-form="add"><h3>Добавить урок</h3>
    <label>Класс <select name="class_key">${options.map(([key, label]) =>
      `<option value="${esc(key)}">${esc(label)}</option>`).join('')}</select></label>
    <label>Дата <input name="date" type="date" required></label>
    <label>Предмет <input name="subject" maxlength="100" required></label>
    <label>Кабинет <input name="room" maxlength="100"></label>
    <label>Номер <input name="number" type="number" min="1" max="20" required></label>
    <label>Время <input name="start" type="time" aria-label="Начало" required>
      <input name="end" type="time" aria-label="Конец" required></label>
    <label>Повторять каждую неделю по <input name="end_date" type="date"></label>
    <button class="chip">Опубликовать</button></form>`;
}

function announceForm(data, classes) {
  const school = data.school_rights.includes('announce');
  const options = Object.entries(classes).filter(([key]) => school || key === data.scope.class_key)
    .map(([key, label]) => `<option value="${esc(key)}">${esc(label)}</option>`).join('');
  return `<form class="card" data-form="announce"><h3>Объявление</h3>
    <label>Дата <input name="date" type="date" required></label>
    <label>Для кого <select name="class_key">${school ? '<option value="">Вся школа</option>' : ''}${options}</select></label>
    <label>Текст <textarea name="text" maxlength="1000" required></textarea></label>
    <button class="chip">Опубликовать</button></form>`;
}

function thresholdForm({ key, label, values, inherited }) {
  const shown = values || inherited || DEFAULT_THRESHOLDS;
  return `<form class="card" data-form="thresholds">
    <h3>${esc(label)}</h3>
    <input type="hidden" name="class_key" value="${esc(key)}">
    <div class="thr-inputs">${[5, 4, 3].map(grade => `<label class="thr-field">«${grade}» от
      <input name="grade${grade}" type="number" min="1" max="5" step="0.01" inputmode="decimal"
        required value="${shown[grade]}"></label>`).join('')}</div>
    <div class="chips"><button class="chip">Сохранить</button>
      ${values ? '<button class="chip" name="reset" formnovalidate>Сбросить</button>' : ''}</div>
  </form>`;
}

export function openModeration() {
  const panel = pushScreen('Модерация');
  panel.classList.add('moderation-panel');
  panel.innerHTML = '<p class="muted">Загрузка…</p>';
  let selection = '';
  let activeTab = 0;
  let selectedClass = '';
  let selectedDate = '';
  let classes = {};
  let data;
  let loadId = 0;
  const load = async () => {
    const id = ++loadId;
    try {
      const result = await api(root + (selection ? `?${selection}` : ''));
      if (id !== loadId) return;
      data = result.data;
      const scope = data.scope;
      classes = Object.fromEntries((data.classes || []).map(item => [item.class_key, item.class_label]));
      if (scope?.class_key) classes[scope.class_key] ||= scope.class_label;
      for (const role of data.roles || []) if (role.class_key) classes[role.class_key] ||= role.class_key;
      if (!Object.hasOwn(classes, selectedClass)) selectedClass = Object.keys(classes)[0] || '';
      const tabs = scope ? ['Расписание', 'Звонки и объявления', 'История', ...(data.owner ? ['Модераторы'] : []),
        ...(data.threshold_editors?.length ? ['Пороги оценок'] : [])] : [];
      const thresholdTab = data.owner ? 4 : 3;
      if (activeTab >= tabs.length) activeTab = 0;
      panel.innerHTML = (data.owner ? quickGrantForm() + '<details class="card"><summary>Подключить школу вручную</summary>' + schoolForm() + '</details>' + `<label>Школа <select data-school aria-label="Школа">
        <option value="">Моя школа</option>${data.schools.map(school => {
          const query = new URLSearchParams({ installation: school.installation, school_id: school.school_id }).toString();
          return `<option value="${esc(query)}" ${query === selection ? 'selected' : ''}>${esc(school.title)}</option>`;
        }).join('')}</select></label>` : '') + (!scope ? `<p class="muted">${data.owner
        ? 'После выдачи прав школа появится в списке.'
        : 'Права модератора для твоей школы ещё не выданы.'}</p>` :
        `<div class="chips" aria-label="Разделы модерации">${tabs.map((label, index) =>
          `<button type="button" class="chip ${index === activeTab ? 'active' : ''}" aria-pressed="${index === activeTab}" data-tab-index="${index}">${label}</button>`).join('')}</div>
         <div data-pane="0" ${activeTab === 0 ? '' : 'hidden'}>${lessonList(data, classes, selectedClass, selectedDate)}</div>
         <div data-pane="1" ${activeTab === 1 ? '' : 'hidden'}>
           ${data.school_rights.includes('bells') ? bellsForm(data.today) : ''}
           ${[...data.school_rights, ...data.class_rights].includes('lessons') ? addLessonForm(data, classes) : ''}
           ${[...data.school_rights, ...data.class_rights].includes('announce') ? announceForm(data, classes) : ''}
         </div>
         <div data-pane="2" ${activeTab === 2 ? '' : 'hidden'} class="card"><h3>История и сообщения об ошибках</h3>
           ${data.history.map(item => `<p><b>${esc(formatDate(item.date))}${item.end_date !== item.date ? ` — ${esc(formatDate(item.end_date))}` : ''}</b> · ${esc(item.payload.text || item.payload.summary ||
             (item.payload.limit === null ? 'Изменены звонки' : `Количество уроков: ${item.payload.limit}`))}
             ${item.revoked_at ? ' · Отозвано' : item.can_revoke ? `<button class="chip" data-revoke="${item.id}">Отозвать</button>` : ''}
             ${item.reports?.map(report => `<br>${esc(reasons[report.reason])} · ${report.count}`).join('') || ''}</p>`).join('') || '<p>Правок пока нет.</p>'}
         </div>
         ${data.owner ? `<div data-pane="3" ${activeTab === 3 ? '' : 'hidden'}>${permissionForm(data, classes)}
           ${data.roles.map(role => permissionForm(data, classes, role)).join('')}
           ${Object.keys(classes).length ? shiftForm(classes) : ''}</div>` : ''}
         ${data.threshold_editors?.length ? `<div data-pane="${thresholdTab}" ${activeTab === thresholdTab ? '' : 'hidden'}>
           <p class="muted small">Общие пороги для расчёта итогов. Класс может использовать свои пороги, ученик — личные.</p>
           ${data.threshold_editors.map(thresholdForm).join('')}</div>` : ''}`);
      const bells = panel.querySelector('[data-form="bells"]');
      if (bells) prefillBells(bells, data);
      return true;
    } catch (error) {
      if (id === loadId) showFailure(panel, error, load);
    }
  };
  panel.addEventListener('change', event => {
    if (event.target.matches('[data-form="bells"] [name="date"], [data-form="bells"] [name="shift"]')) {
      prefillBells(event.target.form, data);
      return;
    }
    if (event.target.matches('[data-class-picker]')) {
      selectedClass = event.target.value;
      panel.querySelector('[data-pane="0"]').innerHTML = lessonList(data, classes, selectedClass, selectedDate);
      panel.querySelector('[data-class-picker]').focus();
      return;
    }
    if (event.target.matches('[data-form="roles"] select[name="class_key"]')) {
      const bells = event.target.form.querySelector('[name="permission"][value="bells"]');
      bells.disabled = Boolean(event.target.value);
      if (bells.disabled) bells.checked = false;
    }
    if (event.target.matches('[data-school]')) {
      selection = event.target.value;
      activeTab = 0;
      load();
    }
  });
  panel.addEventListener('click', async event => {
    if (event.target.closest('[data-open-date]')) {
      const { openCalendar } = await import('./day.js');
      openCalendar(selectedDate || data.today, date => {
        selectedDate = date;
        panel.querySelector('[data-pane="0"]').innerHTML = lessonList(data, classes, selectedClass, selectedDate);
        panel.querySelector('[data-open-date]').focus();
      });
      return;
    }
    const lessonButton = event.target.closest('[data-open-lesson]');
    if (lessonButton) {
      const index = Number(lessonButton.dataset.openLesson);
      const lesson = data.lessons[index];
      const shown = lesson.effective || lesson;
      const canEdit = data.school_rights.includes('lessons') ||
        (lesson.class_key === data.scope.class_key && data.class_rights.includes('lessons'));
      const date = formatDate(lesson.date);
      const editor = pushScreen(shown.subject, `${classes[lesson.class_key]} · ${date} · ${shown.number}-й урок`);
      editor.classList.add('moderation-panel');
      if (canEdit) {
        editor.innerHTML = lessonForm(lesson, index, data.lessons);
        editor.querySelectorAll('[name="swap_key"], [name="swap_rooms"]').forEach(input =>
          input.addEventListener('change', event => previewSwap(event.target.form)));
        editor.addEventListener('submit', submit);
      } else {
        const time = shown.moderation_cancelled ? 'Урок отменён' : [shown.start, shown.end].filter(Boolean).join('–');
        editor.innerHTML = `<div class="card"><p>${esc(time)}</p><p>${esc(shown.room || 'Кабинет не указан')}</p></div>`;
      }
      return;
    }
    const resolve = event.target.closest('[data-resolve-school]');
    if (resolve) {
      const form = resolve.form;
      resolve.disabled = true;
      try {
        const { data: school } = await post('/schools/resolve', { account_no: Number(form.elements.find_account.value) });
        ['installation', 'school_id', 'title'].forEach(key => { form.elements[key].value = school[key]; });
      } catch (error) {
        banner(error.message);
      } finally {
        resolve.disabled = false;
      }
      return;
    }
    const tab = event.target.closest('[data-tab-index]');
    const revoke = event.target.closest('[data-revoke]');
    if (tab) {
      activeTab = Number(tab.dataset.tabIndex);
      panel.querySelectorAll('[data-pane]').forEach(pane => { pane.hidden = pane.dataset.pane !== tab.dataset.tabIndex; });
      panel.querySelectorAll('[data-tab-index]').forEach(button => {
        button.classList.toggle('active', button === tab);
        button.setAttribute('aria-pressed', String(button === tab));
      });
    }
    if (revoke && window.confirm('Отозвать эту правку?')) {
      try {
        await api(root + '/changes/' + revoke.dataset.revoke, { method: 'DELETE' });
        await load();
      } catch (error) { banner(error.message); }
    }
  });
  async function submit(event) {
    const form = event.target;
    const kind = form.dataset.form;
    if (!kind) return;
    event.preventDefault();
    const f = new FormData(form);
    const fields = Object.fromEntries(f);
    let path = '/changes';
    let payload = { ...data.scope, ...fields, kind };
    let expectedSwap;
    if (kind === 'quick-grant') {
      path = '/quick-grant';
      payload = { account_no: Number(fields.account_no) };
    } else if (kind === 'schools') {
      path = '/schools';
      payload = { ...fields, school_id: Number(fields.school_id), enabled: f.has('enabled') };
    } else if (kind === 'roles') {
      path = '/roles';
      payload = { ...payload, account_no: Number(fields.account_no),
        permissions: event.submitter?.name === 'revoke' ? [] : f.getAll('permission') };
    } else if (kind === 'thresholds') {
      path = '/thresholds';
      payload = { ...data.scope, class_key: fields.class_key, thresholds: event.submitter?.name === 'reset'
        ? null : { 5: Number(fields.grade5), 4: Number(fields.grade4), 3: Number(fields.grade3) } };
    } else if (kind === 'shift') {
      path = '/shift';
      payload.shift = Number(fields.shift);
    } else if (kind === 'bells') {
      const slots = {};
      for (let number = 1; number <= 20; number += 1) {
        const pair = [fields['start' + number], fields['end' + number]];
        const from = form.elements['start' + number];
        const to = form.elements['end' + number];
        if (pair.some(Boolean) && (pair[0] !== from.defaultValue || pair[1] !== to.defaultValue)) slots[number] = pair;
      }
      const limit = fields.limit === '' ? null : Number(fields.limit);
      const shift = Number(fields.shift);
      const audience = ['Вся школа', 'Первая смена', 'Вторая смена'][shift];
      const changes = Object.entries(slots).map(([number, pair]) => `${number}-й урок: ${pair.join('–')}`);
      if (limit !== null) changes.push(limit ? `Уроки начиная с ${limit + 1}-го отменены` : 'Все уроки отменены');
      if (!changes.length) { banner('Укажите звонки или количество уроков'); return; }
      const period = fields.end_date && fields.end_date !== fields.date;
      const dateLabel = period ? `${fields.date} — ${fields.end_date}${f.has('school_days_only') ? ' (Пн–Пт)' : ''}` : fields.date;
      if (shift) changes.push("Правило применяется к классам с назначенной сменой");
      if (!window.confirm([dateLabel, audience, ...changes].join('\n'))) return;
      payload = { ...data.scope, kind, date: fields.date, end_date: fields.end_date,
        school_days_only: f.has('school_days_only'), class_key: '', shift, limit, slots };
    } else if (kind === 'add') {
      payload = { ...payload, kind: 'lesson', action: 'add', number: Number(fields.number) };
    } else if (kind === 'swap') {
      const lesson = data.lessons[Number(form.dataset.lessonIndex)];
      if (!fields.swap_key || !form.dataset.requestId || form.elements.swap_key.disabled) return;
      const target = form.elements.swap_key.selectedOptions[0];
      payload = { ...payload, kind: 'lesson', date: lesson.date, class_key: lesson.class_key,
        lesson_key: lesson.lesson_key, swap_key: target.dataset.key, swap_date: target.dataset.date,
        request_id: form.dataset.requestId };
      if (target.dataset.date !== lesson.date) {
        payload.swap_rooms = f.has('swap_rooms');
        expectedSwap = [
          [lesson.date, lesson.lesson_key, target.dataset.subject, payload.swap_rooms ? target.dataset.room : form.dataset.room],
          [target.dataset.date, target.dataset.key, form.dataset.subject, payload.swap_rooms ? form.dataset.room : target.dataset.room],
        ];
      } else expectedSwap = new Map([
        [lesson.lesson_key, Number(target.dataset.number)],
        [target.dataset.key, Number(form.dataset.number)],
      ]);
      form.elements.swap_key.disabled = true;
      form.elements.swap_rooms.disabled = true;
    } else if (kind === 'lesson') {
      const lesson = data.lessons[Number(form.dataset.lessonIndex)];
      payload = { ...payload, date: lesson.date, class_key: lesson.class_key, lesson_key: lesson.lesson_key,
        number: Number(fields.number), cancelled: f.has('cancelled'), shift_after_cancel: f.has('shift_after_cancel') };
      if (payload.shift_after_cancel && !payload.cancelled) {
        banner('Чтобы сдвинуть следующие уроки, отметь отмену урока', true, 3000);
        return;
      }
      if (payload.number === lesson.number && fields.start === form.elements.start.defaultValue &&
          fields.end === form.elements.end.defaultValue) {
        delete payload.start;
        delete payload.end;
      }
    }
    if (event.submitter) event.submitter.disabled = true;
    try {
      const result = await post(path, payload);
      if (kind === 'quick-grant') {
        selection = new URLSearchParams({
          installation: result.data.installation, school_id: result.data.school_id,
        }).toString();
        activeTab = 3;
        await load();
        banner(`Права выданы · ${result.data.title}`);
        return;
      }
      if (kind === 'thresholds') await syncPrefs();
      if (kind === 'schools') selection = new URLSearchParams({
        installation: payload.installation.trim().toLowerCase(), school_id: payload.school_id,
      }).toString();
      if ((kind === 'lesson' || kind === 'swap') && topScreen()?.contains(form)) popScreen();
      if (!await load()) return;
      if (Array.isArray(expectedSwap)) {
        const applied = expectedSwap.every(([date, key, subject, room]) => data.lessons.some(lesson =>
          lesson.date === date && lesson.class_key === payload.class_key && lesson.lesson_key === key
          && (lesson.effective || lesson).subject === subject && ((lesson.effective || lesson).room || '') === room));
        banner(applied ? 'Уроки поменялись местами' : 'Правка записана, проверьте расписание');
      } else if (expectedSwap) {
        const current = data.lessons.filter(lesson => lesson.date === payload.date && lesson.class_key === payload.class_key
          && expectedSwap.has(lesson.lesson_key));
        const applied = current.length === expectedSwap.size
          && current.every(lesson => (lesson.effective || lesson).number === expectedSwap.get(lesson.lesson_key));
        banner(applied ? 'Уроки поменялись местами' : 'Правка записана, но номера уроков не совпали с предпросмотром');
      } else {
        banner('Сохранено');
      }
    } catch (error) {
      const status = form.querySelector('[data-grant-result], [data-swap-error]');
      if (status) {
        status.textContent = error.message;
        status.hidden = false;
      } else {
        banner(error.message);
      }
    } finally {
      if (kind === 'swap') {
        form.elements.swap_key.disabled = false;
        form.elements.swap_rooms.disabled = false;
      }
      if (event.submitter) event.submitter.disabled = false;
    }
  }
  panel.addEventListener('submit', submit);
  load();
}
