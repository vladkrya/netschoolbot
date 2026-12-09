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
  let midpointBreak;

  for (const word of phrase.matchAll(/[^ ]+/g)) {
    range.setStart(probe.firstChild, word.index);
    range.setEnd(probe.firstChild, word.index + 1);
    const { top } = range.getBoundingClientRect();
    if (word.index > 0) {
      const space = word.index - 1;
      if (previousTop !== undefined && top > previousTop + 1) breaks.add(space);
      if (midpointBreak === undefined || Math.abs(space - phrase.length / 2) < Math.abs(midpointBreak - phrase.length / 2)) {
        midpointBreak = space;
      }
    }
    previousTop = top;
  }
  probe.remove();
  // Phrases that fit on a single line still get a second line for the scene.
  if (!breaks.size && midpointBreak !== undefined) breaks.add(midpointBreak);
  return phrase.split('').map((char, index) => breaks.has(index) ? '\n' : char).join('');
}

// The helper acts out line breaks. The heading stays in normal flow,
// so moving its lower edge also moves the content that follows it.
export function landingHeadlineScene(root, headline) {
  const hero = headline.closest('.ld-hero');
  const actor = hero.querySelector('.ld-helper');
  const arms = actor.querySelectorAll('.ld-helper-arm');
  const legs = actor.querySelectorAll('.ld-helper-leg');
  const head = actor.querySelector('.ld-helper-head');
  const face = actor.querySelector('.ld-helper-face');
  const lead = hero.querySelector('.ld-lead');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let probe, probeText, width, startingHeight;

  const pose = (x, y, angle = 0, scale = 'var(--ld-helper-scale, 1)') =>
    `translate(${x}px, ${y}px) rotate(${angle}deg) scale(${scale})`;
  const behindIcon = pose(8, 1, 0, .76);
  const transform = (...values) => values.map(value => ({ transform: value }));
  const visible = () => {
    const text = headline.getBoundingClientRect();
    const view = root.getBoundingClientRect();
    return text.bottom > view.top && text.top < view.bottom;
  };

  function finish() {
    headline.style.removeProperty('height');
    headline.classList.remove('ld-helper-moving', 'ld-helper-closing');
    actor.hidden = true;
    probe?.remove();
    probe = probeText = null;
  }

  // Advance the layout and the character on the same clock. A scroll away
  // freezes the exact frame, including the height applied to the heading.
  function play(duration, tracks, easing = 'cubic-bezier(.42, 0, .25, 1)') {
    const animations = tracks.map(([node, frames]) => {
      const animation = node.animate(frames, {
        duration,
        easing,
        fill: 'both',
      });
      animation.pause();
      animation.currentTime = 0;
      return animation;
    });
    return new Promise(resolve => {
      let elapsed = 0;
      let previous;
      function frame(now) {
        if (motion.matches || !headline.isConnected || headline.clientWidth !== width) {
          animations.forEach(animation => animation.cancel());
          finish();
          resolve([]);
          return;
        }
        const onScreen = visible();
        if (!onScreen) {
          previous = undefined;
          setTimeout(() => requestAnimationFrame(frame), 150);
          return;
        }
        if (previous !== undefined) elapsed += now - previous;
        previous = now;
        animations.forEach(animation => { animation.currentTime = Math.min(elapsed, duration); });
        if (elapsed < duration) requestAnimationFrame(frame);
        else resolve(animations);
      }
      requestAnimationFrame(frame);
    });
  }

  const gait = (limbs, angle) => [...limbs].map((limb, index) => {
    const swing = angle * (index === 0 ? 1 : -1);
    return [limb, transform(...[0, swing, -swing, swing, -swing, 0].map(deg => `rotate(${deg}deg)`))];
  });

  const heightFrame = height => ({ height: `${height}px` });

  // Arms end at the opening word of the paragraph as it moves.
  function hand(index, gripX, gripY, x, y, scale) {
    const dx = (gripX + index * 8 - x) / scale - 8;
    const dy = (gripY - y) / scale - 13;
    return `rotate(${Math.atan2(-dx, dy) * 180 / Math.PI}deg) scaleY(${Math.hypot(dx, dy) / 14})`;
  }

  async function closeScene(kept, next, before, after, edge, contact, scale) {
    const distance = before - after;
    headline.style.height = `${before}px`;
    headline.classList.add('ld-helper-moving', 'ld-helper-closing');
    kept.textContent = next;

    const resting = pose(edge, contact);
    const braced = pose(edge + 6, contact + 6);
    const upper = pose(edge, contact - distance);
    const gripX = lead.offsetLeft + 1;
    const gripY = lead.offsetTop + 1;
    const lift = await play(1240, [
      [headline, [heightFrame(before), { ...heightFrame(before), offset: .24 }, heightFrame(after)]],
      [actor, [{ transform: resting }, { transform: braced, offset: .24 }, { transform: upper }]],
      ...[...arms].map((arm, i) => [arm, [
        { transform: i === 0 ? 'rotate(30deg)' : 'rotate(-33deg)' },
        { transform: hand(i, gripX, gripY, edge + 6, contact + 6, scale), offset: .24 },
        { transform: hand(i, gripX - 1, gripY, edge, contact, scale) },
      ]]),
      [head, transform('rotate(0deg)', 'rotate(24deg)', 'rotate(0deg)')],
      ...[...legs].map((leg, i) => [leg,
        transform(i ? 'rotate(-23deg)' : 'rotate(23deg)',
          i ? 'rotate(-61deg)' : 'rotate(51deg)', i ? 'rotate(-22deg)' : 'rotate(22deg)')]),
    ]);
    headline.classList.remove('ld-helper-moving');
    if (!lift.length) return;
    headline.style.removeProperty('height');
    actor.style.transform = upper;
    lift.forEach(animation => animation.cancel());

    const run = await play(310, [
      [actor, transform(upper, pose(edge, contact * .4, -12), pose(edge, 8, 14), behindIcon)],
      ...gait(legs, -34), ...gait(arms, -38),
    ]);
    run.forEach(animation => animation.cancel());
    finish();
  }

  async function openScene(before, after, edge, contact, scale) {
    const travel = after - before;
    const current = pose(edge, contact);
    const destination = pose(edge, contact + travel);
    headline.style.height = `${before}px`;
    headline.classList.add('ld-helper-moving');
    actor.hidden = false;
    actor.classList.remove('ld-helper-looking');
    const run = await play(350, [
      [actor, transform(behindIcon, pose(edge, 8, -14), pose(edge, contact * .55, 12), current)],
      ...gait(legs, 34), ...gait(arms, 38),
    ]);
    if (!run.length) return;
    actor.style.transform = current;
    run.forEach(animation => animation.cancel());

    const frames = [
      { offset: 0, drop: 0, x: 0, y: 0, head: 0, feet: [23, -23] },
      { offset: .12, drop: 0, x: -1, y: -2, head: -6, feet: [25, -36] },
      { offset: .25, drop: 0, x: 3, y: 6, head: 17, feet: [39, -57] },
      // The page holds while he plants his feet and puts his weight on his hands.
      { offset: .32, drop: 0, x: 8, y: 9, head: 28, feet: [51, -64] },
      { offset: .4, drop: .08, x: 9, y: 10, head: 31, feet: [54, -65] },
      { offset: .52, drop: .38, x: 9, y: 10, head: 32, feet: [54, -64] },
      { offset: .65, drop: .68, x: 8, y: 9, head: 30, feet: [51, -59] },
      { offset: .75, drop: .86, x: 7, y: 7, head: 26, feet: [47, -54] },
      { offset: .85, drop: .96, x: 5, y: 5, head: 20, feet: [41, -48] },
      { offset: .94, drop: 1, x: 3, y: 1, head: 8, feet: [28, -34] },
      { offset: 1, drop: 1, x: 0, y: 0, head: 0, feet: [23, -23] },
    ];
    const beats = (value, property = 'transform') => frames.map(frame => ({
      [property]: value(frame),
      offset: frame.offset,
      easing: frame.offset >= .32 && frame.offset < .94 ? 'linear' : 'ease-in-out',
    }));
    const turns = angle => beats(frame => `rotate(${angle(frame)}deg)`);
    const gripX = lead.offsetLeft + 1;
    const gripY = lead.offsetTop + 1;
    const push = await play(2550, [
      [headline, beats(frame => `${before + frame.drop * travel}px`, 'height')],
      [actor, beats(frame => pose(edge + frame.x, contact + frame.drop * travel + frame.y))],
      [head, turns(frame => frame.head)],
      [face, beats(frame => frame.head >= 23 ? '45% 45% 10% 10%' : '0 0 50% 50%', 'borderRadius')],
      ...[...arms].map((arm, i) => [arm, beats(frame => (
        frame.offset === 0 || frame.offset === 1
          ? (i === 0 ? 'rotate(30deg)' : 'rotate(-33deg)')
          : hand(i, gripX, gripY, edge + frame.x, contact + frame.y, scale)
      ))]),
      ...[...legs].map((leg, i) => [leg, turns(frame => frame.feet[i])]),
    ], 'linear');
    headline.classList.remove('ld-helper-moving');
    if (!push.length) return;
    headline.style.height = `${after}px`;
    actor.style.transform = destination;
    actor.classList.add('ld-helper-looking');
    push.forEach(animation => animation.cancel());
  }

  return async (next, kept, fullPhrase) => {
    if (motion.matches || typeof actor.animate !== 'function') return;
    const currentWidth = headline.clientWidth;
    if (!actor.hidden && currentWidth !== width) finish();
    if (actor.hidden ? !fullPhrase : fullPhrase) return;
    // Let the first line finish, then move the paragraph before the first wrapped letter.
    const wrap = fullPhrase?.indexOf('\n') ?? -1;
    if (fullPhrase && (wrap < 0 || next.length !== wrap + 2)) return;

    if (!probe) {
      probe = kept.parentElement.cloneNode(true);
      probe.classList.add('ld-headline-probe');
      probeText = probe.querySelector('.typewriter-kept');
      headline.append(probe);
    }

    const before = headline.getBoundingClientRect().height;
    probeText.textContent = fullPhrase ?? next;
    const after = probe.getBoundingClientRect().height;
    const style = getComputedStyle(actor);
    const edge = Number.parseFloat(style.getPropertyValue('--ld-helper-edge'));
    const scale = Number.parseFloat(style.getPropertyValue('--ld-helper-scale')) || 1;
    const contact = lead.offsetTop - 25 * scale;
    width = currentWidth;

    if (!fullPhrase) {
      if (after > startingHeight + 1) return;
      await closeScene(kept, next, before, after, edge, contact, scale);
      return;
    }
    if (after <= before + 1) return;
    startingHeight = before;
    await openScene(before, after, edge, contact, scale);
  };
}
