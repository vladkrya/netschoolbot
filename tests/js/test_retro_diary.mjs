import assert from 'node:assert/strict';
import test from 'node:test';
import { setDiaryPrefs, toWeek } from '../../retro/src/diary.ts';
import { daySlots } from '../../retro/src/lesson-slots.ts';

test('retro keeps school changes, cancellations, homework revisions and the original times of personal edits', () => {
  const start = '2026-12-07';
  const date = '2026-12-09';
  setDiaryPrefs({ data: { lessonEdits: [
    { id: 'a', kind: 'time', subject: 'Алгебра', number: 1, date, start: '08:30', end: '09:10' },
    { id: 'b', kind: 'hide', subject: 'Труд', number: 4, date },
    { id: 'c', kind: 'add', subject: 'Кружок', date: '2026-12-13', start: '15:00', end: '16:00' },
  ] } });
  const homework = { id: 8, type: 'Д/З', text: '§ 2', date, weight: 1, changes: [{ old_text: '§ 1', new_text: '§ 2' }] };
  const week = toWeek(start, { data: { days: [{ date,
    moderation_notices: [{ id: 1, text: 'Изменились звонки' }],
    lessons: [
      { number: 1, subject: 'Алгебра', start: '08:00', end: '08:40', homework: [homework], moderation_changed: true },
      { number: 2, subject: 'Физика', moderation_cancelled: true },
      { number: 3, subject: 'География', start: '10:00', end: '10:40', imported: true },
      { number: 4, subject: 'Труд', start: '11:00', end: '11:40' },
    ],
  }] } });
  const [algebra, geography, physics, activity] = week.lessons;
  assert.equal(algebra.changed, true);
  assert.equal(algebra.start, '08:30');
  assert.equal(algebra.school_time, '08:00–08:40');
  assert.deepEqual(algebra.assignments[0].changes, homework.changes);
  assert.equal(geography.imported, true);
  assert.equal(physics.cancelled, true);
  assert.equal(daySlots([algebra, geography, physics], true).get(2)[0].subject, 'Физика');
  assert.equal(activity.day, '2026-12-13');
  assert.equal(activity.custom, true);
  assert.deepEqual(week.hidden, [{ day: date, subject: 'Труд' }]);
  assert.deepEqual(week.notices, [{ day: date, id: 1, text: 'Изменились звонки' }]);
});
