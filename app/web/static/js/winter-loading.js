const sections = new Map([
  ['journal', ['Загружаем классный журнал', [[68, 40], [59, 52], [73, 36]]]],
  ['diary', ['Загружаем дневник', [[64, 41], [78, 55], [57, 36]]]],
  ['homework', ['Загружаем задания', [[66, 86], [53, 73], [72, 63]]]],
  ['marks', ['Загружаем оценки', [[57, 30], [75, 48], [64, 38]]]],
  ['mail', ['Загружаем письма', [[74, 49], [56, 68], [68, 39]]]],
  ['announcements', ['Загружаем объявления', [[68, 86], [56, 72], [73, 52]]]],
  ['schedule', ['Загружаем расписание', [[73, 38], [55, 62], [65, 47]]]],
]);

export function winterLoading(section) {
  const options = sections.get(section);
  if (!options) return '';
  const [label, rows] = options;
  return `<div class="winter-loading" data-winter-loading="${section}" role="status">
    <div class="winter-loading-caption">
      <span>${label}</span>
      <span class="winter-loading-art" aria-hidden="true"></span>
    </div>
    <div class="winter-loading-list" aria-hidden="true">
      ${rows.map(([title, detail]) => `<div class="winter-loading-row">
        <span class="winter-loading-badge"><span class="skeleton"></span></span>
        <span class="winter-loading-lines" style="--loading-title:${title}%;--loading-detail:${detail}%">
          <span class="skeleton"></span><span class="skeleton"></span>
        </span>
      </div>`).join('')}
    </div>
  </div>`;
}
