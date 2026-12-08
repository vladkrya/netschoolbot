import type { Lesson } from "./types";
import { minutes } from "./util.ts";

export function daySlots(lessons: Lesson[], byNumber: boolean): Map<number, Lesson[]> {
  const untimed: Lesson[] = [];
  const starts = new Map<number, Lesson[]>();
  for (const lesson of lessons) {
    const start = minutes(lesson.start);
    if (!Number.isFinite(start)) {
      untimed.push(lesson);
      continue;
    }
    const group = starts.get(start) ?? [];
    group.push(lesson);
    starts.set(start, group);
  }
  const groups = [...starts.entries()].sort(([a], [b]) => a - b);
  const numbers = groups.map(([, [lesson]]) => lesson.number);
  // Сетевой город может нумеровать поздние занятия с единицы повторно.
  // Если номера противоречат времени, считаем последовательные звонки этого дня.
  const numbersFollowTime = groups.every(([, group], i) =>
    numbers[i] > (numbers[i - 1] ?? 0) && group.every(lesson => lesson.number === numbers[i]),
  );
  const slots = new Map(groups.map(([start, group], i) => [
    byNumber ? (numbersFollowTime ? numbers[i] : i + 1) : start, group,
  ]));
  let next = Math.max(byNumber ? 0 : 24 * 60 - 1, ...slots.keys()) + 1;
  for (const lesson of untimed) {
    const slot = byNumber && lesson.number > 0 ? lesson.number : next++;
    slots.set(slot, [...(slots.get(slot) ?? []), lesson]);
  }
  return slots;
}
