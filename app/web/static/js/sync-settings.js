import { banner } from './core.js';
import { prefManaged, setPrefSync } from './prefs.js';
import { prefSyncEnabled } from './pref-sync.js';
import { pushScreen } from './screens.js';

const GROUPS = [
  ['Оформление', [
    ['Тема', 'theme'],
    ['Дизайн', 'design'],
    ['Ретро-сайт', 'retro'],
    ['Цвет оформления и палитра', 'accent', 'accents'],
    ['Праздничные темы и цвет', 'unity', 'halloween', 'halloweenAccent'],
    ['Тема GTA VI', 'gtaViEvent'],
    ['Анимации', 'motion'],
    ['Конфетти за пятёрку', 'confetti'],
  ]],
  ['Навигация', [
    ['Вкладки нижней панели', 'tabs'],
    ['Свайп назад', 'swipeBack', 'swipeRight'],
  ]],
  ['Дневник', [
    ['Выходные в расписании', 'weekends'],
    ['Вид расписания', 'scheduleTab'],
    ['Сдвиг звонка', 'bellShift'],
    ['Отсчёт до каникул', 'countdown'],
    ['Правки расписания', 'lessonEdits'],
    ['Подсветка заданий', 'hwStatus'],
    ['Ответы на задания', 'answers', 'answerHint'],
    ['Дата начала списка долгов', 'dueFrom'],
    ['Закреплённые предметы', 'pins'],
  ]],
  ['Оценки', [
    ['Веса калькулятора', 'weights'],
    ['Пороги оценок', 'thresholds'],
    ['Цели на четверть', 'goals'],
    ['Учёт прошлых периодов', 'carryAverages'],
  ]],
  ['Прочее', [
    ['Просмотренные подсказки и «Что нового»', 'designNotice', 'whatsNew'],
    ['Отметка об установке приложения', 'pwa'],
  ]],
];

export function openSyncSettings() {
  const screen = pushScreen('Синхронизация');
  screen.innerHTML = `
    <p class="muted small">Выключите переключатель, чтобы хранить настройку только в этом браузере. При включении общая настройка применится при следующей загрузке.</p>
    <p class="muted small">Вход, защита и уведомления Telegram действуют для всего аккаунта.</p>
    ${GROUPS.map(([heading, rows]) => `
      <section class="drawer-section">
        <div class="drawer-heading">${heading}</div>
        ${rows.map(([label, ...names]) => {
          const editable = names.filter(name => !prefManaged(name));
          return `<label class="switch-row"><span>${label}${editable.length ? '' : '<span class="muted small switch-note">Задано администратором</span>'}</span>
            <input type="checkbox" switch class="switch" data-sync-prefs="${editable.join(' ')}"
              ${editable.length && editable.every(prefSyncEnabled) ? 'checked' : ''} ${editable.length ? '' : 'disabled'}></label>`;
        }).join('')}
      </section>
    `).join('')}`;
  for (const input of screen.querySelectorAll('input[data-sync-prefs]')) {
    input.addEventListener('change', () => {
      const names = input.dataset.syncPrefs.split(' ');
      try {
        setPrefSync(names, input.checked);
      } catch {
        input.checked = names.every(prefSyncEnabled);
        banner('Не удалось сохранить выбор в этом браузере', true);
      }
    });
  }
}
