import type { Lesson } from "./types";
import { minutes } from "./util.ts";

export function daySlots(lessons: Lesson[], byNumber: boolean): Map<number, Lesson[]> {
  const starts = new Map<number, Lesson[]>();
  for (const lesson of lessons) {
    const start = minutes(lesson.start);
    const group = starts.get(start) ?? [];
    group.push(lesson);
    starts.set(start, group);
  }
  if (!byNumber) return starts;

  const groups = [...starts.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
  // Сетевой город может нумеровать поздние занятия с единицы повторно.
  // Если номера противоречат времени, считаем последовательные звонки этого дня.
  const numbers = groups.map(([lesson]) => lesson.number);
  const numbersFollowTime = groups.every((group, i) =>
    numbers[i] > (numbers[i - 1] ?? 0) && group.every(lesson => lesson.number === numbers[i]),
  );
  return new Map(groups.map((group, i) => [numbersFollowTime ? numbers[i] : i + 1, group]));
}
