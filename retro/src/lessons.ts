import type { Color, Lesson, Task } from "./types";
import { esc, fullDate, icon } from "./util";

/** Типы работ, которые красим красным, как лабораторные на макете. */
export const CONTROL = /контрол|проверочн|тест|зач[её]т|экзамен|диктант|самостоят|лаб/i;

export function lessonKind(l: Lesson): string {
  if (l.kind) return l.kind;
  if (l.distance) return "Онлайн";
  if (l.elective) return "Внеурочка";
  const control = l.assignments.find((a) => CONTROL.test(a.kind));
  return control ? control.kind.replace(/ работа$/, "") : "Урок";
}

export function lessonColor(l: Lesson): Color {
  if (l.color) return l.color;
  if (l.elective) return "violet";
  return l.assignments.some((a) => CONTROL.test(a.kind)) ? "red" : "yellow";
}

export const lessonIcon = (l: Lesson) => icon(lessonColor(l) === "red" ? "flask.svg" : "book.png");

export function lessonMarks(l: Lesson): string[] {
  return [...l.assignments.map((a) => a.mark).filter((m): m is string => !!m), ...(l.marks ?? [])];
}

export function assignmentText(l: Lesson): string {
  return l.assignments.filter(a => !a.grade_only).map(a => a.content).filter(Boolean).join("; ");
}

export function detailDate(value: string): string {
  const day = value.slice(0, 10);
  const time = value.slice(11, 16);
  return fullDate(day) + (time ? ` в ${time}` : "");
}

export function markHtml(mark: string): string {
  if (mark === "." || mark === "•") return `<span class="mark debt" title="Долг: задание не сдано">•</span>`;
  const n = Number.parseInt(mark, 10);
  return `<span class="mark m${n >= 2 && n <= 5 ? n : ""}">${esc(mark)}</span>`;
}

export const absenceHtml = (l: Lesson) =>
  l.absence ? `<span class="mark absence" title="Посещаемость">${esc(l.absence)}</span>` : "";

export function attachmentList(files: Task["attachments"] = []): string {
  return files.length ? `<ul class="files">${files.map(file => `<li>📎 ${file.id
    ? `<a href="/api/attachment/${esc(file.id)}?name=${encodeURIComponent(file.name)}">${esc(file.name)}</a>`
    : esc(file.name)}</li>`).join("")}</ul>` : "";
}

function changeList(changes: Task["changes"] = []): string {
  if (!changes.length) return "";
  return `<details class="task-changes"><summary>Изменения задания (${changes.length})</summary><ul>${changes.map(change => {
    const diff = (label: string, before?: string, after?: string) => before == null ? "" :
      `<div><b>${label} — было:</b> <span class="task-text">${esc(before || "—")}</span></div>
        <div><b>Стало:</b> <span class="task-text">${esc(after || "—")}</span></div>`;
    return `<li>${change.seen_at ? esc(detailDate(change.seen_at)) : ""}
      ${diff("Текст", change.old_text, change.new_text)}
      ${diff("Комментарий", change.old_comment, change.new_comment)}
      ${change.added_files?.length ? `<div>Добавили файлы: ${esc(change.added_files.join(", "))}</div>` : ""}
      ${change.removed_files?.length ? `<div>Убрали файлы: ${esc(change.removed_files.join(", "))}</div>` : ""}
    </li>`;
  }).join("")}</ul></details>`;
}

export function taskHtml(task: Task): string {
  const result = task.result || task.mark;
  return `<li class="task${CONTROL.test(task.kind || "") ? " control" : ""}">
    <div class="task-head"><span class="task-kind">${esc(task.kind || "Задание")}</span>${result ? markHtml(result) : ""}</div>
    <div class="task-text">${esc(task.content || "—")}</div>
    <div class="task-meta">
      ${task.weight != null ? `<span data-task-weight>Вес: ${esc(task.weight)}</span>` : ""}
      ${task.due ? `<span>Сдать к ${esc(detailDate(task.due))}</span>` : ""}
      ${task.published_at ? `<span>Задано ${esc(detailDate(task.published_at))}</span>` : ""}
      ${!task.published_at && task.observed_at ? `<span>Появилось ${esc(detailDate(task.observed_at))}</span>` : ""}
      ${task.marked_at ? `<span>Оценка внесена ${esc(detailDate(task.marked_at))}</span>` : ""}
    </div>
    ${task.mark_comment ? `<div class="task-comment"><b>Комментарий к оценке</b><div class="task-text">${esc(task.mark_comment)}</div></div>` : ""}
    ${task.assignment_comment ? `<div class="task-comment" data-assignment-comment><b>Комментарий к заданию</b><div class="task-text">${esc(task.assignment_comment)}</div></div>` : ""}

    ${task.attachments?.length ? `<div class="task-more" data-known-attachments>${attachmentList(task.attachments)}</div>` : ""}
    ${changeList(task.changes)}
    ${task.id ? `<div class="task-more" data-assignment="${esc(task.id)}"></div>` : ""}
    ${task.id ? `<div data-retro-answer="${esc(task.id)}" hidden></div>` : ""}
    ${task.auto_done ? '<div class="task-meta">✓ Не предусмотрено</div>' :
      task.key ? `<button class="btn task-done" type="button" data-task-done="${esc(task.key)}" disabled>Отметить выполненным</button>` : ""}
  </li>`;
}

// Уроки, на которые можно нажать: data-ref -> объект урока. Ключ стабильный,
// поэтому перерисовка сетки не ломает ссылки из карточек и наоборот.
const refs = new Map<string, Lesson>();
export function refOf(l: Lesson): string {
  const key = `${l.day}|${l.start}|${l.number}|${l.subject}`;
  refs.set(key, l);
  return esc(key);
}
export const lessonByRef = (ref: string | undefined) => (ref === undefined ? undefined : refs.get(ref));
