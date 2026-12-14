export function isWinterSeason(date = new Date()) {
  const month = date.getMonth();
  return month === 11 || (month === 0 && date.getDate() <= 14);
}

/** Watch the device calendar while the tab is visible and recheck on return. */
export function watchWinterSeason(onChange) {
  let timer;
  let previous = isWinterSeason();

  function refresh() {
    clearTimeout(timer);
    if (document.hidden) return;
    const now = new Date();
    const current = isWinterSeason(now);
    if (current !== previous) {
      previous = current;
      onChange();
    }
    const delay = 60_000 - now.getSeconds() * 1000 - now.getMilliseconds();
    timer = setTimeout(refresh, delay);
  }

  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('focus', refresh);
  refresh();

  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('pageshow', refresh);
    window.removeEventListener('focus', refresh);
  };
}
