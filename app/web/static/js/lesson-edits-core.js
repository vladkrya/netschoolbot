// Наложение личных правок расписания для обычного и ретро-дневника.

export function minutes(text) {
  const [hours, mins] = String(text || '').split(':').map(Number);
  return Number.isFinite(hours) && Number.isFinite(mins) ? hours * 60 + mins : null;
}

/** Совпадает ли время правки с этим: «8:30» и «08:30» — одно и то же. */
export function sameTime(times, start, end) {
  const from = minutes(start);
  return from != null && from === minutes(times.start) && minutes(end) === minutes(times.end);
}

/** Урок дня, к которому относится правка: тот же предмет и номер, а если
 *  номер в эту неделю другой — единственный урок с этим предметом. */
function findLesson(lessons, edit) {
  const same = lessons.filter((lesson) => lesson.subject === edit.subject);
  const exact = same.find((lesson) => String(lesson.number ?? '') === String(edit.number ?? ''));
  return exact || (same.length === 1 ? same[0] : null);
}

/** День из дневника с наложенными правками. Исходный объект не меняется. */
export function applyEdits(day, edits) {
  if (!day || !edits?.length) return day;
  const weekday = (new Date(day.date + "T00:00:00Z").getUTCDay() + 6) % 7;
  // Сначала еженедельные, затем разовые: правка на день главнее.
  const relevant = [
    ...edits.filter((edit) => edit.weekday === weekday && !edit.date),
    ...edits.filter((edit) => edit.date === day.date),
  ];
  if (!relevant.length) return day;
  let lessons = (day.lessons || []).map((lesson) => ({ ...lesson }));
  const hidden = [];
  for (const edit of relevant) {
    if (edit.kind === 'add') {
      lessons.push({
        number: '', subject: edit.subject, start: edit.start, end: edit.end, time: `${edit.start}–${edit.end}`,
        room: edit.room || '', teacher: '', topic: '', absence: '', is_elective: false,
        marks: [], homework: [], addedBy: edit.id,
      });
      continue;
    }
    const lesson = findLesson(lessons, edit);
    if (!lesson) continue;
    if (edit.kind === 'hide') {
      lessons = lessons.filter((item) => item !== lesson);
      hidden.push({ subject: lesson.subject, number: lesson.number, edit });
    } else if (edit.kind === 'time') {
      lesson.schoolTime ??= lesson.time || [lesson.start, lesson.end].filter(Boolean).join('–');
      lesson.schoolStart ??= lesson.start;
      lesson.schoolEnd ??= lesson.end;
      lesson.start = edit.start;
      lesson.end = edit.end;
      if (sameTime(edit, lesson.schoolStart, lesson.schoolEnd)) {
        // Время как в дневнике — не своё: сохранили, ничего не поменяв.
        lesson.time = lesson.schoolTime;
        delete lesson.schoolTime;
        delete lesson.editedBy;
      } else {
        lesson.time = `${edit.start}–${edit.end}`;
        lesson.editedBy = edit;
      }
    }
  }
  // По времени начала; урок без времени остаётся на своём месте в конце.
  lessons = lessons
    .map((lesson, index) => ({ lesson, index, start: minutes(lesson.start) ?? 24 * 60 }))
    .sort((a, b) => a.start - b.start || a.index - b.index)
    .map(({ lesson }) => lesson);
  // Свой урок без номера выбивался из списка — в такой день все уроки
  // нумеруются по порядку (lessonNo в core.js).
  if (lessons.some((lesson) => lesson.addedBy)) lessons.forEach((lesson, index) => { lesson.place = index + 1; });
  return { ...day, lessons, hidden };
}
