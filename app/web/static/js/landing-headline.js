export function fadeLandingPhrases(headline, phrases) {
  const slides = phrases.map((phrase, index) => {
    const slide = document.createElement('span');
    slide.textContent = phrase;
    slide.setAttribute('aria-hidden', 'true');
    slide.classList.toggle('ld-phrase-active', index === 0);
    return slide;
  });
  headline.setAttribute('aria-label', phrases[0]);
  headline.classList.add('ld-phrases');
  headline.textContent = '';
  headline.append(...slides);

  let current = 0;
  const timer = setInterval(() => {
    if (!headline.isConnected) {
      clearInterval(timer);
      return;
    }
    if (document.hidden) return;
    slides[current].classList.remove('ld-phrase-active');
    current = (current + 1) % slides.length;
    slides[current].classList.add('ld-phrase-active');
  }, 3800);
}

// Read the browser's line breaks for the completed phrase. Keeping those
// breaks while typing prevents a partially entered word from jumping lines.
export function layoutLandingPhrase(headline, phrase) {
  const probe = document.createElement('span');
  probe.className = 'typewriter-screen ld-headline-probe';
  probe.setAttribute('aria-hidden', 'true');
  probe.textContent = phrase;
  headline.append(probe);
  const range = document.createRange();
  const breaks = new Set();
  let previousTop;

  for (const word of phrase.matchAll(/[^ ]+/g)) {
    range.setStart(probe.firstChild, word.index);
    range.setEnd(probe.firstChild, word.index + 1);
    const { top } = range.getBoundingClientRect();
    if (word.index > 0 && previousTop !== undefined && top > previousTop + 1) {
      breaks.add(word.index - 1);
    }
    previousTop = top;
  }
  probe.remove();
  return phrase.split('').map((char, index) => breaks.has(index) ? '\n' : char).join('');
}

// On the first wrap, the helper makes room for the incoming line by
// increasing the heading's height in normal flow.
export function landingHeadlineScene(headline) {
  const hero = headline.closest('.ld-hero');
  const actor = hero.querySelector('.ld-helper');
  const lead = hero.querySelector('.ld-lead');
  const arms = [...actor.querySelectorAll('.ld-helper-arm')];
  const legs = [...actor.querySelectorAll('.ld-helper-leg')];
  const spark = actor.querySelector('.ld-helper-spark');
  let played = false;

  return async (next, kept, fullPhrase) => {
    if (played || !fullPhrase || next.at(-2) !== '\n' ||
        !actor.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    played = true;
    const before = headline.getBoundingClientRect().height;
    // Measure the actual new line so the content below can settle without a jump.
    kept.textContent = next;
    const distance = headline.getBoundingClientRect().height - before;
    if (distance <= 1) return;
    kept.textContent = next.slice(0, -1);

    const origin = hero.getBoundingClientRect();
    const text = headline.getBoundingClientRect();
    const scale = Number.parseFloat(getComputedStyle(actor).getPropertyValue('--ld-helper-scale'));
    const edge = text.left - origin.left - 14 * scale;
    const contact = lead.getBoundingClientRect().top - origin.top - 24 * scale;
    const home = 'translate(6px, 2px) scale(.65)';
    const pose = (dx = 0, dy = 0, tilt = 0) =>
      `translate(${edge + dx}px, ${contact + dy}px) scale(${scale}) rotate(${tilt}deg)`;
    const steps = [0, .13, .27, .38, .48, .57, .68, .77, .87, 1];
    const frames = (values, property = 'transform') => values.map((value, i) => ({
      [property]: value, offset: steps[i],
    }));
    const turns = angles => frames(angles.map(angle => `rotate(${angle}deg)`));
    const timing = { duration: 1650, easing: 'ease-in-out', fill: 'both' };
    actor.hidden = false;
    const animations = [
      headline.animate(frames([0, 0, 0, 0, .22, .22, 1, 1, 1, 1]
        .map(fraction => `${before + distance * fraction}px`), 'height'), timing),
      actor.animate(frames([home, pose(-5, -contact * .56, 12), pose(-3, -5, -10),
        pose(-2, -3, 10), pose(0, distance * .22, 2), pose(-3, distance * .22 - 4, 12),
        pose(0, distance, 2), pose(-1, distance - 5, -12), pose(-4, -contact * .64, -14), home]), timing),
      arms[0].animate(turns([30, 55, -22, -68, -28, -65, -28, 55, -42, 30]), timing),
      arms[1].animate(turns([-33, -55, 22, -45, -24, -45, -24, -40, 42, -33]), timing),
      legs[0].animate(turns([23, 45, -12, 45, 54, 25, 55, -40, 32, 23]), timing),
      legs[1].animate(turns([-23, -45, 28, -24, -42, -32, -40, 40, -32, -23]), timing),
      spark.animate(frames([0, 0, 0, 0, .6, 0, 1, 0, 0, 0], 'opacity'), timing),
    ];
    try {
      await Promise.all(animations.map(animation => animation.finished));
    } finally {
      actor.hidden = true;
      kept.textContent = next;
      animations.forEach(animation => animation.cancel());
    }
  };
}
