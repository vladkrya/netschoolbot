import { applyEdits } from "../../app/web/static/js/lesson-edits-core.js";
import type { Lesson, Notice, Task, Week } from "./types";
import { addDays, iso, parseIso, store } from "./util.ts";

export interface Homework {
  id: number | null;
  type: string;
  text: string;
  date: string;
  weight: number;
  published_at?: string;
  observed_at?: string;
  comment?: string | null;
  key?: string;
  auto_done?: boolean;
  classwork?: boolean;
  changes?: Task["changes"];
  attachments?: Task["attachments"];
}
interface Mark {
  type: string;
  topic: string;
  mark: string;
  weight: number;
  comment?: string;
  marked_at?: string;
  published_at?: string;
}
interface DiaryLesson {
  number?: number | string;
  subject: string;
  start?: string;
  end?: string;
  teacher?: string;
  room?: string;
  topic?: string;
  absence?: string;
  is_elective?: boolean;
  distance_meeting_id?: string | number;
  marks?: Mark[];
  homework?: Homework[];
  moderation_changed?: boolean;
  moderation_cancelled?: boolean;
  imported?: boolean;
  addedBy?: string;
  editedBy?: unknown;
  schoolTime?: string;
  place?: number;
}
interface Day {
  date: string;
  lessons: DiaryLesson[];
  moderation_notices?: Notice[];
  moderation_bells?: boolean;
}
export interface DiaryPayload {
  data: { days: Day[] };
  stale?: boolean;
}
export interface LessonEdit {
  id: string;
  kind: "time" | "hide" | "add";
  subject: string;
  date?: string;
  weekday?: number;
  number?: number | null;
  start?: string;
  end?: string;
  room?: string;
}

interface PrefsPayload {
  data: { lessonEdits?: LessonEdit[]; weekends?: string; answers?: string };
  managed?: { lessonEdits?: LessonEdit[]; weekends?: string; answers?: string };
}

let prefs: PrefsPayload | null = null;
export function setDiaryPrefs(value: PrefsPayload | null): void {
  if (value) prefs = value;
}

function localValue(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function diaryEdits(): LessonEdit[] {
  const local = store.get<LessonEdit[]>("ns-lesson-edits", []);
  const synced = personalEditsSync();
  const value = prefs?.managed?.lessonEdits ?? (synced ? prefs?.data.lessonEdits ?? local : local);
  return Array.isArray(value) ? value : [];
}

export function lessonEditsManaged(): boolean {
  return prefs?.managed?.lessonEdits !== undefined;
}

export function storeDiaryEdits(edits: LessonEdit[]): void {
  if (prefs) prefs.data.lessonEdits = edits;
  store.set("ns-lesson-edits", edits);
}

export function personalEditsSync(): boolean {
  return localValue("ns-lessonEdits-sync") !== "off";
}

export function answersVisible(): boolean {
  const local = localValue("ns-answers");
  const synced = localValue("ns-answers-sync") !== "off";
  return (prefs?.managed?.answers ?? (synced ? prefs?.data.answers ?? local : local)) !== "hide";
}

export function homeworkTask(item: Homework): Task {
  return {
    id: item.id ?? undefined, kind: item.type, content: item.text, due: item.date,
    weight: item.weight, assignment_comment: item.comment ?? undefined, published_at: item.published_at,
    observed_at: item.observed_at, changes: item.changes, attachments: item.attachments,
    key: item.key, auto_done: item.auto_done, classwork: item.classwork,
  };
}

function markTask(mark: Mark): Task {
  return {
    kind: mark.type || "Оценка", content: mark.topic, mark: mark.mark,
    weight: mark.weight, mark_comment: mark.comment, marked_at: mark.marked_at,
    published_at: mark.published_at, grade_only: true,
  };
}

function lessonOf(lesson: DiaryLesson, day: string): Lesson {
  return {
    day, number: Number(lesson.place ?? lesson.number) || 0,
    school_number: Number(lesson.number) || null, custom_id: lesson.addedBy,
    start: lesson.start || "", end: lesson.end || "", subject: lesson.subject,
    teacher: lesson.teacher || "", room: lesson.room || "", topic: lesson.topic || "",
    absence: lesson.absence, elective: Boolean(lesson.is_elective),
    distance: Boolean(lesson.distance_meeting_id), distance_id: lesson.distance_meeting_id,
    changed: Boolean(lesson.moderation_changed), cancelled: Boolean(lesson.moderation_cancelled),
    imported: Boolean(lesson.imported), custom: Boolean(lesson.addedBy), school_time: lesson.schoolTime,
    assignments: [...(lesson.marks ?? []).map(markTask), ...(lesson.homework ?? []).map(homeworkTask)],
  };
}

export function toWeek(start: string, payload: DiaryPayload): Week {
  const dates = Array.from({ length: 7 }, (_, index) => iso(addDays(parseIso(start), index)));
  const byDay = new Map(payload.data.days.map(day => [day.date, day]));
  const personal = diaryEdits();
  const days = dates.map(date => {
    const source = byDay.get(date) ?? { date, lessons: [] };
    const edited = applyEdits(source, personal);
    return { ...source, ...edited, lessons: (edited.lessons as DiaryLesson[]).map(lesson => lessonOf(lesson, date)) };
  });
  const weekendSetting = localValue("ns-weekends");
  const synced = localValue("ns-weekends-sync") !== "off";
  const weekends = prefs?.managed?.weekends ?? (synced ? prefs?.data.weekends ?? weekendSetting : weekendSetting);
  return {
    start, end: dates[6], source: "diary", stale: payload.stale,
    hide_weekends: weekends === "hide",
    lessons: days.flatMap(day => day.lessons),
    notices: days.flatMap(day => (day.moderation_notices ?? []).map(notice => ({ ...notice, day: day.date }))),
    hidden: days.flatMap(day => (day.hidden ?? []).map((lesson: { subject: string }) => ({ day: day.date, subject: lesson.subject }))),
  };
}
