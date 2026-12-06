const SELECTOR = 'input[type="checkbox"]:is(.switch, .bb-sw)';
const clamp = (value) => Math.min(1, Math.max(0, value));

export function initSpringSwitches() {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const motionDisabled = () => reducedMotion.matches || document.documentElement.classList.contains('no-motion');
  const active = new WeakMap();

  document.addEventListener('change', ({ target: input }) => {
    if (!input.matches?.(SELECTOR)) return;

    const target = Number(input.checked);
    const spring = active.get(input) ?? { position: 1 - target, speed: 0, stretch: 0, stretchSpeed: 0 };
    if (spring.frame !== undefined) cancelAnimationFrame(spring.frame);
    const finish = () => {
      active.delete(input);
      for (const property of ['--switch-progress', '--switch-width', '--switch-x']) {
        input.style.removeProperty(property);
      }
    };
    if (motionDisabled()) {
      finish();
      return;
    }

    spring.stretchSpeed = 60;
    active.set(input, spring);
    let last = performance.now();

    const render = () => {
      const progress = clamp(spring.position);
      const growth = 10 * clamp(spring.stretch);
      const offset = spring.position * 20 - (target ? growth * progress : 0);
      input.style.setProperty('--switch-progress', `${progress * 100}%`);
      input.style.setProperty('--switch-width', `${26 + growth}px`);
      input.style.setProperty('--switch-x', `${offset}px`);
    };

    const tick = (now) => {
      if (!input.isConnected || Number(input.checked) !== target || motionDisabled()) {
        finish();
        return;
      }
      const step = Math.max(0, Math.min((now - last) / 1000, 1 / 30)) / 4;
      last = now;
      for (let i = 0; i < 4; i++) {
        spring.speed += (-320 * (spring.position - target) - 18 * spring.speed) * step;
        spring.position += spring.speed * step;
        spring.stretchSpeed += (-300 * spring.stretch - 20 * spring.stretchSpeed) * step;
        spring.stretch += spring.stretchSpeed * step;
      }
      if (Math.abs(spring.position - target) < .001 && Math.abs(spring.speed) < .01 &&
          Math.abs(spring.stretch) < .001 && Math.abs(spring.stretchSpeed) < .01) {
        finish();
        return;
      }
      render();
      spring.frame = requestAnimationFrame(tick);
    };

    render();
    spring.frame = requestAnimationFrame(tick);
  }, { capture: true });
}
