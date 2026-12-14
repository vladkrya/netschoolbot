import { esc } from './core.js';

const hints = {
  day: 'Выберите другую дату в расписании.',
  search: 'Попробуйте сократить запрос или изменить фильтр.',
  homework: 'Здесь появятся новые задания и свои задачи.',
  'homework-done': 'Выполненные задания можно посмотреть в списке «Все».',
  'homework-past': 'Здесь будут задания за прошедшие дни.',
  bells: 'Время звонков появится вместе с расписанием.',
  history: 'Новые оценки и исправления появятся после следующих проверок.',
  'history-filter': 'Выберите другой тип изменений.',
  year: 'Введите хотя бы два символа.',
  'year-no-results': 'Попробуйте другое слово, фамилию или название предмета.',
  mail: 'Новые письма появятся во входящих.',
  'mail-unread': 'Все входящие письма доступны в списке «Все».',
  'mail-sent': 'Отправленные письма появятся в этой папке.',
  'mail-deleted': 'Здесь хранятся письма, которые вы удалили.',
  announcements: 'Здесь появятся объявления школы.',
  'marks-period': 'Здесь появятся оценки за выбранный период.',
  'marks-year': 'Здесь появятся итоги, опубликованные школой.',
  due: 'Здесь появятся работы, которые нужно сдать или исправить.',
  journal: 'Выберите другой учебный период, чтобы посмотреть журнал.',
  marks: 'Выберите другой учебный период.',
};

export function winterEmpty(kind, title, { compact = false } = {}) {
  const hint = hints[kind];
  return `<div class="empty ${compact ? 'winter-empty-compact' : 'big'} winter-empty" data-winter-empty="${esc(kind)}">
    <span class="winter-empty-art" aria-hidden="true"></span>
    <span class="winter-empty-title">${esc(title)}</span>
    ${hint ? `<span class="winter-empty-hint">${esc(hint)}</span>` : ''}
  </div>`;
}
