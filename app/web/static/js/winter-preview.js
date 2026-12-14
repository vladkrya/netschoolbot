import { winterPreviewDiary } from './winter-preview-diary.js';
import { createWinterPostcard, renderWinterPostcard } from './winter-postcard.js';

const pages = [
  ['postcard', 'Открытка'],
  ['diary', 'Дневник'],
  ['marks', 'Оценки'],
  ['homework', 'Задания'],
];

const dates = {
  december: { title: '31 декабря', month: 11, day: 31 },
  newYear: { title: '1 января', month: 0, day: 1 },
  january: { title: '15 января', month: 0, day: 15 },
};

function previewDate(key, now = new Date()) {
  const { month, day } = dates[key] ?? dates.december;
  const winterYear = now.getMonth() === 0 ? now.getFullYear() : now.getFullYear() + 1;
  return new Date(month === 11 ? winterYear - 1 : winterYear, month, day, 12);
}

export function winterPreviewHtml(palettes, activePalette) {
  return `<details class="winter-preview">
    <summary class="winter-preview-summary">Предпросмотр темы</summary>
    <div class="winter-preview-content">
      <div class="winter-preview-controls">
        <label>
          <span>Палитра предпросмотра</span>
          <select data-preview-palette>
            ${palettes.map(({ id, title }) => `<option value="${id}" ${id === activePalette ? 'selected' : ''}>${title}</option>`).join('')}
          </select>
        </label>
        <label>
          <span>Экран предпросмотра</span>
          <select data-preview-page>
            ${pages.map(([id, title]) => `<option value="${id}">${title}</option>`).join('')}
          </select>
        </label>
        <label data-preview-date-field>
          <span>Дата предпросмотра</span>
          <select data-preview-date>
            ${Object.entries(dates).map(([id, date]) => `<option value="${id}">${date.title}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="winter-preview-stage" data-winter-palette="${activePalette}" data-preview-stage></div>
    </div>
  </details>`;
}

export function bindWinterPreview(root) {
  const preview = root.querySelector('.winter-preview');
  if (!preview) return;
  const palette = preview.querySelector('[data-preview-palette]');
  const page = preview.querySelector('[data-preview-page]');
  const dateField = preview.querySelector('[data-preview-date-field]');
  const date = preview.querySelector('[data-preview-date]');
  const stage = preview.querySelector('[data-preview-stage]');
  let card;
  let renderedPage;

  function repaint() {
    if (!preview.open) return;
    stage.dataset.winterPalette = palette.value;
    const postcard = page.value === 'postcard';
    dateField.hidden = !postcard;
    if (renderedPage !== page.value) {
      renderedPage = page.value;
      if (postcard) {
        card ||= createWinterPostcard();
        stage.replaceChildren(card);
      } else {
        stage.innerHTML = winterPreviewDiary(renderedPage);
      }
    }
    if (postcard) renderWinterPostcard(card, previewDate(date.value));
  }

  preview.addEventListener('toggle', repaint);
  palette.addEventListener('change', repaint);
  page.addEventListener('change', repaint);
  date.addEventListener('change', repaint);
}
