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

// Once per visit, let the character make contact with the finished headline.
export function landingHeadlineScene(headline) {
  const hero = headline.closest('.ld-hero');
  const actor = hero.querySelector('.ld-helper');
  const arms = [...actor.querySelectorAll('.ld-helper-arm')];
  const legs = [...actor.querySelectorAll('.ld-helper-leg')];
  const spark = actor.querySelector('.ld-helper-spark');
  let played = false;

  return async (next, kept, fullPhrase) => {
    if (played || !fullPhrase || next !== fullPhrase || !actor.animate ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    played = true;
    kept.textContent = next;
    const origin = hero.getBoundingClientRect();
    const text = headline.getBoundingClientRect();
    const scale = Number.parseFloat(getComputedStyle(actor).getPropertyValue('--ld-helper-scale'));
    const edge = text.left - origin.left - 20 * scale;
    const shoulder = text.top - origin.top + (text.height / next.split('\n').length) / 2 - 13 * scale;
    const home = 'translate(6px, 2px) scale(.65)';
    const pose = (dx = 0, dy = 0, tilt = 0) =>
      `translate(${edge + dx}px, ${shoulder + dy}px) scale(${scale}) rotate(${tilt}deg)`;
    const steps = [0, .14, .28, .36, .44, .53, .62, .72, .82, 1];
    const frames = (values, property = 'transform') => values.map((value, i) => ({
      [property]: value, offset: steps[i],
    }));
    const turns = angles => frames(angles.map(angle => `rotate(${angle}deg)`));
    const screen = kept.parentElement;
    actor.hidden = false;
    headline.classList.add('ld-headline-moving');
    const timing = { duration: 1840, easing: 'ease-in-out', fill: 'both' };
    const animations = [
      actor.animate(frames([home, pose(-5, -12, 12), pose(-3, 0), pose(-5, 3, -12),
        pose(0, 0, 0), pose(14, 0, 0), pose(11, 0, -6), pose(-3, 0, -12),
        pose(-4, -10, -14), home]), timing),
      screen.animate(frames([0, 0, 0, 0, 0, 14, 11, 0, 0, 0].map(x => `translateX(${x}px)`)), timing),
      arms[0].animate(turns([30, 55, -22, 38, -92, -90, -84, 55, -42, 30]), timing),
      arms[1].animate(turns([-33, -55, 22, -38, -88, -93, -96, -40, 42, -33]), timing),
      legs[0].animate(turns([23, 45, -12, 40, 46, 54, 25, -40, 32, 23]), timing),
      legs[1].animate(turns([-23, -45, 28, -35, -25, -42, -32, 40, -32, -23]), timing),
      spark.animate(frames([0, 0, 0, 0, 0, 1, 0, 0, 0, 0], 'opacity'), timing),
    ];
    try {
      await Promise.all(animations.map(animation => animation.finished));
    } finally {
      actor.hidden = true;
      headline.classList.remove('ld-headline-moving');
      animations.forEach(animation => animation.cancel());
    }
  };
}
