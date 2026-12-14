import { WINTER_ICONS } from './winter-icons.js';

const decemberLength = 31;
const russianDays = new Intl.PluralRules('ru');
const dayWords = { one: 'день', few: 'дня', many: 'дней' };
const postcardIcons = {
  countdown: WINTER_ICONS.calendar,
  festival: WINTER_ICONS.sparkles,
  winter: WINTER_ICONS.flake,
};

export function newYearGreeting(now = new Date()) {
  const year = now.getFullYear();
  const day = now.getDate();
  if (now.getMonth() === 11) {
    // Calendar arithmetic keeps the count correct across local clock changes.
    const days = decemberLength + 1 - day;
    return {
      title: 'С наступающим!',
      detail: `До Нового года ${days} ${dayWords[russianDays.select(days)]}`,
      postcard: 'countdown',
      daysElapsed: day - 1,
    };
  }
  if (now.getMonth() === 0) {
    return {
      title: 'С Новым годом!',
      detail: `Пусть ${year} год будет добрым`,
      postcard: day <= 7 ? 'festival' : 'winter',
    };
  }
  return {
    title: 'Зимняя ночь',
    detail: 'Новогоднее оформление',
    postcard: 'winter',
  };
}

export function createWinterPostcard(id) {
  const card = document.createElement('div');
  if (id) card.id = id;
  card.className = 'winter-greeting';
  card.innerHTML = `
    <span class="winter-postcard-art" aria-hidden="true"></span>
    <div class="winter-greeting-copy">
      <span class="winter-postcard-icon" aria-hidden="true"></span>
      <strong class="winter-greeting-title"></strong>
      <span class="winter-greeting-detail"></span>
      <span class="winter-postcard-progress" aria-hidden="true" hidden>
        <span class="winter-postcard-progress-bar"></span>
      </span>
    </div>`;
  return card;
}

export function renderWinterPostcard(card, now) {
  const { title, detail, postcard, daysElapsed } = newYearGreeting(now);
  if (card.dataset.postcard !== postcard) {
    card.dataset.postcard = postcard;
    card.querySelector('.winter-postcard-icon').innerHTML = postcardIcons[postcard];
  }
  card.querySelector('.winter-greeting-title').textContent = title;
  card.querySelector('.winter-greeting-detail').textContent = detail;
  const progress = card.querySelector('.winter-postcard-progress');
  progress.hidden = daysElapsed === undefined;
  if (daysElapsed !== undefined) {
    progress.style.setProperty('--winter-postcard-progress', `${100 * daysElapsed / decemberLength}%`);
  }
}
