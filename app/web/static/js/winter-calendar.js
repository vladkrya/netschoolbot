const occasions = {
  '12-31': { kind: 'eve', title: 'Канун Нового года' },
  '01-01': { kind: 'new-year', title: 'Новый год' },
};

export function winterCalendarOccasion(iso) {
  return occasions[iso.slice(-5)];
}

export function winterCalendarMarker(iso) {
  const occasion = winterCalendarOccasion(iso);
  if (!occasion) return '';
  return `<span class="winter-date-marker" data-occasion="${occasion.kind}">
    <span class="winter-date-marker-label">, ${occasion.title}</span>
  </span>`;
}
