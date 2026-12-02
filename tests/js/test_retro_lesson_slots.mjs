import assert from 'node:assert/strict';
import test from 'node:test';
import { daySlots } from '../../retro/src/lesson-slots.ts';

test('late lessons with repeated school numbers appear in rows 7 and 8', () => {
  const starts = ['08:00', '09:20', '10:10', '11:05', '12:00', '12:45', '13:30', '14:10'];
  const numbers = [1, 2, 3, 4, 5, 6, 2, 1];
  const lessons = starts.map((start, i) => ({ start, number: numbers[i] }));
  const slots = daySlots(lessons.toReversed(), true);
  assert.deepEqual([...slots.keys()], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(slots.get(7), [lessons[6]]);
  assert.deepEqual(slots.get(8), [lessons[7]]);
});

test('correct numbers retain gaps and simultaneous lessons share a cell', () => {
  const first = { start: '08:00', number: 1 };
  const seventh = { start: '13:30', number: 7 };
  const parallel = { ...seventh, subject: 'Информатика' };
  assert.deepEqual([...daySlots([seventh, first, parallel], true)], [
    [1, [first]],
    [7, [seventh, parallel]],
  ]);
});

test('weeks without lesson numbers group by time', () => {
  const lesson = { start: '8:55', number: 0 };
  assert.deepEqual([...daySlots([lesson], false)], [[535, [lesson]]]);
});
