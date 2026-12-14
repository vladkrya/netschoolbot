import { WINTER_ICONS } from './winter-icons.js';

const screens = {
  diary: { title: 'Дневник', art: 'journal' },
  marks: { title: 'Оценки', art: 'marks' },
  homework: { title: 'Задания', art: 'homework' },
};

const lessons = [
  { subject: 'Алгебра', time: '08:30–09:10', room: 'Каб. 21', grade: 5 },
  { subject: 'Литература', time: '09:20–10:00', room: 'Каб. 14' },
];

const subjects = [
  { name: 'Алгебра', grades: [5, 4, 5] },
  { name: 'Литература', grades: [4, 3, 5] },
  { name: 'География', grades: [3, 2, 4] },
];

const homework = [
  {
    subject: 'География',
    task: 'Повторить условные знаки на карте',
    completed: false,
  },
  {
    subject: 'Литература',
    task: 'Прочитать рассказ к уроку',
    completed: true,
  },
];

const gradeChip = (grade) => `<span class="winter-sample-grade" data-grade="${grade}">${grade}</span>`;

export function winterPreviewDiary(page) {
  const screen = screens[page];
  if (!screen) return '';
  const content = { diary: diarySample, marks: marksSample, homework: homeworkSample }[page]();
  return `<section class="winter-sample" aria-label="Пример экрана «${screen.title}»">
    <div class="winter-sample-heading" data-sample-art="${screen.art}">
      <div>
        <span>Пример</span>
        <strong>${screen.title}</strong>
      </div>
      <span class="winter-sample-art" aria-hidden="true"></span>
    </div>
    ${content}
  </section>`;
}

function diarySample() {
  const fragment = lessons.map(({ subject, time, room, grade }, index) => `
    <li class="winter-sample-lesson">
      <span class="winter-sample-number">${index + 1}</span>
      <span class="winter-sample-copy">
        <b>${subject}</b>
        <small>${time} · ${room}</small>
      </span>
      ${grade ? gradeChip(grade) : ''}
    </li>`).join('');
  return `<div class="winter-sample-day-caption">
    ${WINTER_ICONS.calendar}
    <b>2 урока</b>
    <small>08:30–10:00</small>
  </div>
  <ol class="winter-sample-list" aria-label="Пример уроков">${fragment}</ol>`;
}

function marksSample() {
  const marks = subjects.flatMap(({ grades }) => grades);
  const counts = [2, 3, 4, 5].map(grade => [grade, marks.filter(mark => mark === grade).length]);
  const key = counts.map(([grade, count]) => `<span data-grade="${grade}">${grade} · ${count}</span>`).join('');
  const distribution = counts.map(([grade, count]) => `
    <span data-grade="${grade}" style="flex-grow:${count}"></span>`).join('');
  return `<div class="winter-sample-summary">
    <b>Оценки за период</b>
    <div class="winter-sample-distribution" aria-hidden="true">${distribution}</div>
    <div class="winter-sample-distribution-key" aria-label="Количество оценок">${key}</div>
  </div>
  <ul class="winter-sample-list" aria-label="Пример оценок">
    ${subjects.map(({ name, grades }) => `<li class="winter-sample-subject">
      <b>${name}</b>
      <div class="winter-sample-grades">${grades.map(gradeChip).join('')}</div>
    </li>`).join('')}
  </ul>`;
}

function homeworkSample() {
  return `<ul class="winter-sample-list" aria-label="Пример заданий">
    ${homework.map(({ subject, task, completed }) => `
      <li class="winter-sample-task" data-sample-done="${completed}">
        <div class="winter-sample-copy">
          <b>${subject}</b>
          <small>${task}</small>
          <span class="winter-sample-task-status">${completed ? 'Выполнено' : 'К следующему уроку'}</span>
        </div>
        <span class="winter-sample-task-icon" aria-hidden="true">${completed ? WINTER_ICONS.checklist : WINTER_ICONS.clock}</span>
      </li>`).join('')}
  </ul>`;
}
