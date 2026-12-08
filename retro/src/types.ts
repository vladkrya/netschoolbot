export type Color = "yellow" | "red" | "violet";

/** Задание урока: из дневника (есть id) или из отчёта StudentGrades (есть result). */
export interface Task {
  id?: number;
  kind: string;
  content: string;
  mark?: string | null;
  result?: string;
  due?: string | null;
  weight?: number | null;
  mark_comment?: string;
  assignment_comment?: string;
  marked_at?: string | null;
  published_at?: string | null;
  observed_at?: string;
  grade_only?: boolean;
  key?: string;
  auto_done?: boolean;
  classwork?: boolean;
  attachments?: { id: number | null; name: string }[];
  changes?: {
    seen_at?: string;
    old_text?: string;
    new_text?: string;
    old_comment?: string;
    new_comment?: string;
    added_files?: string[];
    removed_files?: string[];
  }[];
}

export interface Lesson {
  day: string;
  start: string;
  end: string;
  number: number;
  school_number?: number | null;
  custom_id?: string;
  subject: string;
  room: string;
  teacher: string;
  topic: string;
  absence?: string;
  distance: boolean;
  elective: boolean;
  cancelled?: boolean;
  changed?: boolean;
  imported?: boolean;
  custom?: boolean;
  school_time?: string;
  distance_id?: string | number;
  /** Группа предмета — только когда неделя собрана из расписания. */
  group?: string;
  sg?: number;
  /** Оценки из отчёта (когда дневник пустой). */
  marks?: string[];
  assignments: Task[];
  /** Демо: подпись и цвет как на макете. */
  kind?: string;
  color?: Color;
}

export interface Notice {
  id?: number | string;
  title?: string;
  text: string;
  detail?: string;
  source?: string;
}

export interface Week {
  start: string;
  end: string;
  class?: string;
  term?: string;
  source?: "mobile" | "diary" | "schedule" | "demo";
  lessons: Lesson[];
  stale?: boolean;
  hide_weekends?: boolean;
  notices?: (Notice & { day: string })[];
  hidden?: { day: string; subject: string }[];
}

export interface Me {
  name: string;
  class: string;
  mode?: "mobile" | "web";
}

export interface LessonDetails {
  due: Task[];
  next_day: string | null;
  next: Task[];
  note?: string;
}

export interface AssignmentCard {
  name: string;
  weight?: number | null;
  description: string;
  teacher: string;
  attachments: { id: number; name: string }[];
}

export interface MailEntry {
  id: number;
  subject: string;
  author: string;
  to: string;
  sent: string;
  read: boolean;
}

export interface MailPage {
  folder: string;
  page: number;
  pages: number;
  total: number;
  entries: MailEntry[];
}

export interface MailMessage {
  id: number;
  subject: string;
  text: string;
  sent: string;
  author: string;
  to: string;
  folder: string;
  can_reply: boolean;
  attachments: { id: number; name: string }[];
}

export interface Person {
  id: string;
  name: string;
}
