import { api } from "./api";
import { detailDate, markHtml } from "./lessons";
import { errorText, openWindow } from "./school";
import { state } from "./state";
import { $, esc, icon, store } from "./util";

type Thresholds = Record<3 | 4 | 5, number>;
type ThresholdPrefs = { all?: Thresholds; subjects?: Record<string, Thresholds> };
interface GradePreferences {
  thresholds?: ThresholdPrefs;
  goals?: Record<string, "3" | "4" | "5">;
  carryAverages?: Record<string, "periods" | "marks">;
  weights?: number[];
}
type Preferences = {
  data: GradePreferences;
  managed?: GradePreferences;
  shared_thresholds?: Thresholds;
};

interface Mark {
  date: string;
  quarter: string;
  mark: string;
  type: string;
  weight: number | null;
  lesson_number?: number;
  lesson_topic?: string;
  topic?: string;
  comment?: string;
  marked_at?: string;
  published_at?: string;
}
interface Period { key: string; label: string }
interface Subject {
  subject: string;
  marks: Mark[];
  attendance?: Mark[];
  teacher: string;
  lessons: Record<string, { done: number; total: number }>;
  totals?: {
    terms: Record<string, { average: number | null; mark: string | null }>;
    year?: string;
    final?: string;
  };
}
interface Report {
  quarters: Period[];
  subjects: Subject[];
  current_quarter: string | null;
  year_id: number | null;
  year?: string;
  years: { id: number; name: string; current: boolean }[];
  archived: boolean;
  mobile: boolean;
}
interface SubjectStats {
  available: boolean;
  class_average?: number;
  lessons?: { passed: number; scheduled: number };
}

const defaults: Thresholds = { 5: 4.5, 4: 3.5, 3: 2.5 };
const loading = '<p class="hint">Загружаю…</p>';
let year: number | null = null;

async function shared<T>(path: string): Promise<T> {
  return (await api<{ data: T }>(path)).data;
}

const preferenceKeys = { thresholds: "ns-thresholds", goals: "ns-goals", carryAverages: "ns-carry-averages", weights: "ns-weights" };

function preference<K extends keyof GradePreferences>(prefs: Preferences | null, name: K): GradePreferences[K] | null {
  const local = store.get<GradePreferences[K] | null>(preferenceKeys[name], null);
  const localOnly = localStorageValue(`ns-${name}-sync`) === "off";
  return prefs?.managed?.[name] ?? (localOnly ? local : prefs?.data[name] ?? local);
}

function thresholdsFor(prefs: Preferences | null, subject: string): Thresholds {
  const saved = preference(prefs, "thresholds");
  for (const candidate of [saved?.subjects?.[subject], saved?.all, prefs?.shared_thresholds]) {
    if (candidate && [5, 4, 3].every(g => Number.isFinite(candidate[g as keyof Thresholds]))
      && candidate[5] <= 5 && candidate[3] >= 1 && candidate[5] > candidate[4] && candidate[4] > candidate[3]) {
      return candidate;
    }
  }
  return defaults;
}

function localStorageValue(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

const num = (n: number) => n.toFixed(2).replace(/\.?0+$/, "").replace(".", ",");
const grade = (n: number, t: Thresholds) => n >= t[5] ? 5 : n >= t[4] ? 4 : n >= t[3] ? 3 : 2;
const valueOf = (mark: string) => mark === "•" || mark === "." ? 2 : Number(mark);
const averageBadge = (n: number | null, t: Thresholds) =>
  n == null ? "—" : `<span class="mark avg m${grade(n, t)}">${num(n)}</span>`;

function average(marks: Mark[]): number | null {
  let total = 0;
  let weights = 0;
  for (const mark of marks) {
    const value = valueOf(mark.mark);
    if (mark.type === "Посещаемость" || !Number.isFinite(value) || value < 1 || value > 5) continue;
    const weight = mark.weight && mark.weight > 0 ? mark.weight : 1;
    total += value * weight;
    weights += weight;
  }
  return weights ? total / weights : null;
}

function markDistribution(marks: Mark[]): string {
  const counts = new Map<number, number>();
  for (const mark of marks) {
    const value = Number(mark.mark);
    if (Number.isInteger(value) && value >= 2 && value <= 5) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  if (!counts.size) return "";
  const highest = Math.max(...counts.values());
  return `<fieldset><legend>Распределение оценок</legend><div class="bars">${[5, 4, 3, 2].filter(n => counts.has(n)).map(n =>
    `<div class="bar">${markHtml(String(n))}<i style="width:${Math.round((counts.get(n) ?? 0) * 100 / highest)}%"></i><b>${counts.get(n)}</b></div>`,
  ).join("")}</div></fieldset>`;
}

function periodMarks(subject: Subject, key: string): Mark[] {
  return subject.marks.filter(mark => mark.quarter === key);
}

export async function openReports(): Promise<void> {
  const box = $("#reportTable");
  if (state.demo) {
    box.innerHTML = '<p class="hint">Отчёты доступны после входа в дневник.</p>';
    return;
  }
  box.innerHTML = loading;
  const requestedYear = year;
  try {
    const [report, prefs] = await Promise.all([
      shared<Report>(`/api/marks${requestedYear == null ? "" : `?year=${requestedYear}`}`),
      api<Preferences>("/api/prefs").catch(() => null),
    ]);
    if (year !== requestedYear) return;
    if (!report.subjects.length) {
      box.innerHTML = '<p class="hint">За этот год пока нет оценок.</p>';
    } else {
      const hasYear = report.subjects.some(s => s.totals?.year);
      const hasFinal = report.subjects.some(s => s.totals?.final);
      const columns = report.quarters.map(p => `<th${p.key === report.current_quarter ? ' class="cur"' : ""}>${esc(p.label)}</th>`).join("");
      const rows = report.subjects.map((subject, index) => {
        const t = thresholdsFor(prefs, subject.subject);
        const first = report.current_quarter || report.quarters[0]?.key;
        const link = (text: string, key: string) =>
          `<button class="report-open" type="button" data-report-subject="${index}" data-period="${esc(key)}">${text}</button>`;
        const cells = report.quarters.map(({ key }) => {
          const official = subject.totals?.terms?.[key];
          const avg = official?.average ?? average(periodMarks(subject, key));
          const label = [official?.mark ? markHtml(official.mark) : "", avg == null ? "" : averageBadge(avg, t)].filter(Boolean).join(" ");
          return `<td${key === report.current_quarter ? ' class="cur"' : ""}>${link(label || "—", key)}</td>`;
        }).join("");
        return `<tr><td>${first ? link(esc(subject.subject), first) : esc(subject.subject)}</td>${cells}
          ${hasYear ? `<td>${subject.totals?.year ? markHtml(subject.totals.year) : ""}</td>` : ""}
          ${hasFinal ? `<td>${subject.totals?.final ? markHtml(subject.totals.final) : ""}</td>` : ""}</tr>`;
      }).join("");
      box.innerHTML = `<table class="report"><thead><tr><th>Предмет</th>${columns}
        ${hasYear ? "<th>Годовая</th>" : ""}${hasFinal ? "<th>Итоговая</th>" : ""}</tr></thead><tbody>${rows}</tbody></table>`;
      for (const button of box.querySelectorAll<HTMLButtonElement>("[data-report-subject]")) {
        button.onclick = () => {
          const subject = report.subjects[Number(button.dataset.reportSubject)];
          const period = report.quarters.find(p => p.key === button.dataset.period);
          if (subject && period) void openSubject(report, subject, period, prefs);
        };
      }
    }
    if (report.years?.length > 1) {
      box.insertAdjacentHTML("afterbegin", `<label class="report-year">Учебный год <select>${report.years.map(y =>
        `<option value="${y.id}" ${y.id === report.year_id || (report.year_id == null && y.current) ? "selected" : ""}>${esc(y.name)}</option>`,
      ).join("")}</select></label>`);
      $<HTMLSelectElement>("#reportTable select").onchange = event => {
        const selected = report.years.find(y => y.id === Number((event.target as HTMLSelectElement).value));
        if (!selected) return;
        year = selected.current ? null : selected.id;
        void openReports();
      };
    }
  } catch (error) {
    if (year === requestedYear) box.innerHTML = `<p class="gb-msg">${esc(errorText(error))}</p>`;
  }
}

async function openSubject(report: Report, overview: Subject, period: Period, prefs: Preferences | null): Promise<void> {
  const t = thresholdsFor(prefs, overview.subject);
  const title = `${icon("book.png")} ${esc(overview.subject)} — ${esc(period.label)}`;
  openWindow(title, `<div data-report-loading>${loading}</div>`);
  const slot = $("#lessonBody [data-report-loading]");
  const query = new URLSearchParams({ subject: overview.subject, quarter: period.key });
  try {
    let details = overview;
    if (report.archived && report.year_id != null) {
      query.set("year", String(report.year_id));
      details = (await shared<{ subject: Subject }>(`/api/marks/subject?${query}`)).subject;
    }
    if (!slot.isConnected) return;
    const marks = periodMarks(details, period.key);
    const attendance = (details.attendance ?? []).filter(entry => entry.quarter === period.key && !marks.some(mark =>
      mark.mark === entry.mark && mark.date === entry.date && mark.lesson_number === entry.lesson_number));
    const official = overview.totals?.terms?.[period.key];
    const avg = official?.average ?? average(marks);
    const previousKey = report.quarters[report.quarters.findIndex(p => p.key === period.key) - 1]?.key;
    const previous = previousKey && !overview.totals?.terms?.[previousKey]?.mark ? periodMarks(overview, previousKey) : [];
    const previousAverage = previousKey ? overview.totals?.terms?.[previousKey]?.average ?? average(previous) : null;
    const carry = preference(prefs, "carryAverages")?.[`${report.year_id || report.year || "current"}|${period.key}|${overview.subject}`];
    const forecast = (candidate: Mark[], current: number | null) => {
      if (!previous.length) return current;
      if (carry === "periods" && current != null && previousAverage != null) return (current + previousAverage) / 2;
      if (carry === "marks") return average([...previous, ...candidate].map(mark => ({ ...mark, weight: 1 })));
      return current;
    };
    const effective = forecast(marks, avg);
    const goal = preference(prefs, "goals")?.[overview.subject];
    const count = details.lessons?.[period.key];
    const rows = [...marks, ...attendance].sort((a, b) => a.date.localeCompare(b.date)).map(markRow).join("");
    slot.innerHTML = `<table class="info">
      <tr><th>Средний балл</th><td>${averageBadge(avg, t)}</td></tr>
      ${official?.mark ? `<tr><th>За период</th><td>${markHtml(official.mark)}</td></tr>` : ""}
      ${effective !== avg ? `<tr><th>С учётом прошлого периода</th><td>${averageBadge(effective, t)}</td></tr>` : ""}
      ${goal && goal in t ? `<tr><th>Цель</th><td>«${goal}» от ${num(t[Number(goal) as keyof Thresholds])}
        ${effective != null && effective >= t[Number(goal) as keyof Thresholds] ? " · достигнута" : ""}</td></tr>` : ""}
      <tr><th>Пороги</th><td>${([5, 4, 3] as const).map(g => `«${g}» от ${num(t[g])}`).join(" · ")}</td></tr>
      <tr data-report-count ${count ? "" : "hidden"}><th>Уроки</th><td>${count ? `${count.done} из ${count.total}` : ""}</td></tr>
      ${details.teacher ? `<tr><th>Учитель</th><td><span class="teacher">${esc(details.teacher)}</span></td></tr>` : ""}
    </table>
    ${!report.archived && !official?.mark ? whatIfHtml(preference(prefs, "weights")) : ""}
    ${markDistribution(marks)}
    <fieldset><legend>${icon("notes.png")} Оценки и посещаемость</legend>
      ${rows ? `<table class="marks-table"><thead><tr><th>Дата</th><th>Работа</th><th>Вес</th><th>Оценка</th></tr></thead><tbody>${rows}</tbody></table>`
        : '<p class="hint">За этот период записей пока нет.</p>'}
    </fieldset>`;
    const calculator = slot.querySelector<HTMLFormElement>("[data-retro-forecast]");
    if (calculator) {
      calculator.oninput = () => {
        const input = new FormData(calculator);
        const sample = { mark: String(input.get("grade")), weight: Number(input.get("weight")) } as Mark;
        const simulated = [...marks, sample];
        const projected = forecast(simulated, average(simulated));
        calculator.querySelector("output")!.textContent = projected == null ? "—" :
          `Средний балл ${num(projected)} · выходит «${grade(projected, t)}»`;
      };
      calculator.dispatchEvent(new Event("input"));
    }
    if (report.mobile && !report.archived) {
      const stats = await shared<SubjectStats>(`/api/subject?${query}`).catch(() => null);
      if (!slot.isConnected || !stats?.available) return;
      if (stats.class_average != null) {
        slot.querySelector(".info tbody")?.insertAdjacentHTML("beforeend", `<tr><th>Средний по классу</th><td>${averageBadge(stats.class_average, t)}</td></tr>`);
      }
      const row = slot.querySelector<HTMLTableRowElement>("[data-report-count]");
      if (!count && row && stats.lessons?.scheduled) {
        row.cells[1].textContent = `${stats.lessons.passed} из ${stats.lessons.scheduled}`;
        row.hidden = false;
      }
    }
  } catch (error) {
    if (slot.isConnected) slot.innerHTML = `<p class="gb-msg">${esc(errorText(error))}</p>`;
  }
}

function whatIfHtml(weights: number[] | null): string {
  const options = weights?.filter(weight => Number.isFinite(weight) && weight > 0) || [];
  return `<fieldset><legend>Что если поставят оценку</legend>
    <form class="retro-forecast" data-retro-forecast>
      <label>Оценка <select name="grade">${[5, 4, 3, 2, 1].map(n => `<option>${n}</option>`).join("")}</select></label>
      <label>Вес <select name="weight">${(options.length ? options : [1, 2, 3]).map(n => `<option value="${n}">${num(n)}</option>`).join("")}</select></label>
      <output aria-live="polite"></output>
    </form></fieldset>`;
}

function markRow(mark: Mark): string {
  const texts = [
    mark.lesson_topic && ["Тема урока", mark.lesson_topic],
    mark.topic && mark.topic !== mark.lesson_topic && ["Задание", mark.topic],
    mark.comment && ["Комментарий учителя", mark.comment],
  ];
  return `<tr><td>${esc(mark.date.split("-").reverse().join("."))}${mark.lesson_number ? `<br><small>${esc(mark.lesson_number)} урок</small>` : ""}</td>
    <td><b>${esc(mark.type || "Оценка")}</b>
      ${texts.map(item => item ? `<div class="report-detail"><span>${esc(item[0])}:</span> <span class="task-text">${esc(item[1])}</span></div>` : "").join("")}
      ${mark.marked_at ? `<small>Внесена ${esc(detailDate(mark.marked_at))}</small>` : ""}
      ${mark.published_at ? `<div><small>Задано ${esc(detailDate(mark.published_at))}</small></div>` : ""}
    </td><td>${esc(mark.weight)}</td><td>${markHtml(mark.mark)}</td></tr>`;
}
