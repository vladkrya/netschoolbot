import { api, loadWeek } from "./api";
import { homeworkTask, type Homework } from "./diary";
import { bindTasks, openLesson } from "./lesson-window";
import { attachmentList, detailDate, markHtml, taskHtml } from "./lessons";
import { openMessage, openWindow } from "./school";
import { state } from "./state";
import { $, DAYS_LONG, esc, fullDate, iso, mondayOf, parseIso } from "./util";

async function data<T>(path: string): Promise<T> {
  return (await api<{ data: T }>(path)).data;
}

function panel(title: string, html: string): HTMLElement {
  openWindow(title, `<div data-retro-panel-body>${html}</div>`);
  return $("#lessonBody [data-retro-panel-body]");
}

export function openPanel(kind: string | undefined, refresh: () => Promise<void>): void {
  if (kind === "bells") void bells();
  if (kind === "homework") homework();
  if (kind === "announcements") void announcements();
  if (kind === "history") history();
  if (kind === "search") searchYear();
  if (kind === "imports") void import("./schedule-import").then(({ openImports }) => openImports(refresh));
}

interface Bell { weekday: number; shift?: number; number: number; start: string; end: string; used?: boolean }
async function bells(): Promise<void> {
  const box = panel("Расписание звонков", "<p>Загружаю…</p>");
  const school = state.demo ? [] : (await data<{ items: Bell[] | null }>("/api/bells").catch(() => null))?.items ?? [];
  if (!box.isConnected) return;
  const rows = school.filter(row => row.used !== false && !!row.start && !!row.end);
  const fromDiary = !rows.length;
  if (fromDiary) {
    for (const lesson of state.lastWeek?.lessons ?? []) {
      if (!lesson.cancelled && lesson.start && lesson.end)
        rows.push({ weekday: (parseIso(lesson.day).getDay() + 6) % 7 + 1, number: lesson.number, start: lesson.start, end: lesson.end });
    }
  }
  rows.sort((a, b) => (a.shift ?? 0) - (b.shift ?? 0) || a.weekday - b.weekday || a.start.localeCompare(b.start));
  box.innerHTML = rows.length ? `
    ${fromDiary ? "<p>Звонки собраны из уроков текущей недели.</p>" : ""}
    <table class="marks-table"><thead><tr><th>День</th>${fromDiary ? "" : "<th>Смена</th>"}<th>Урок</th><th>Время</th></tr></thead><tbody>
    ${rows.map(row => `<tr><td>${esc(DAYS_LONG[row.weekday % 7])}</td>${fromDiary ? "" : `<td>${esc(row.shift)}</td>`}
      <td>${esc(row.number || "—")}</td><td>${esc(row.start)}–${esc(row.end)}</td></tr>`).join("")}</tbody></table>`
    : "<p>Расписание звонков пока недоступно.</p>";
}

interface Announcement { title: string; author: string; text: string; posted: string; attachments: { id: number; name: string }[] }
async function announcements(): Promise<void> {
  const box = panel("Объявления школы", "<p>Загружаю…</p>");
  try {
    const { items } = await data<{ items: Announcement[] }>("/api/announcements");
    box.innerHTML = items.map(item => `<fieldset><legend>${esc(item.title)}</legend>
      <small>${[item.author, item.posted ? detailDate(item.posted) : ""].filter(Boolean).map(esc).join(" · ")}</small>
      <p class="panel-text">${esc(item.text)}</p>${attachmentList(item.attachments)}</fieldset>`).join("") || "<p>Объявлений пока нет.</p>";
  } catch (error) { box.textContent = (error as Error).message; }
}

function homework(): void {
  const box = panel("Домашние задания", `<div class="schedule-tools">
    <select aria-label="Период заданий" data-hw-period><option value="upcoming">Предстоящие</option><option value="past">Прошедшие</option></select>
    <input type="search" aria-label="Поиск заданий" placeholder="Предмет или задание" data-hw-query>
    </div><div data-hw-items></div>`);
  const select = box.querySelector<HTMLSelectElement>("[data-hw-period]")!;
  const search = box.querySelector<HTMLInputElement>("[data-hw-query]")!;
  const output = box.querySelector<HTMLElement>("[data-hw-items]")!;
  let items: (Homework & { subject: string })[] = [];
  const draw = () => {
    const today = iso(new Date()), needle = search.value.trim().toLocaleLowerCase("ru");
    const visible = items.filter(item => (select.value === "past" ? item.date < today : item.date >= today)
      && `${item.subject} ${item.text}`.toLocaleLowerCase("ru").includes(needle));
    output.innerHTML = visible.map(item => `<fieldset><legend>${esc(item.subject)} · ${esc(fullDate(item.date))}</legend>
      <ul class="tasks">${taskHtml(homeworkTask(item))}</ul></fieldset>`).join("") || "<p>Заданий нет.</p>";
    bindTasks();
  };
  const load = async () => {
    const period = select.value;
    output.innerHTML = "<p>Загружаю…</p>";
    search.disabled = true;
    try {
      const result = await data<{ items: typeof items }>(`/api/homework${period === "past" ? "?past=1" : ""}`);
      if (select.value !== period || !box.isConnected) return;
      items = period === "past" ? result.items.toReversed() : result.items;
      draw();
    } catch (error) {
      if (select.value === period) output.textContent = (error as Error).message;
    } finally {
      if (select.value === period) search.disabled = false;
    }
  };
  select.onchange = () => void load();
  search.oninput = draw;
  void load();
}

interface SearchResult {
  homework: (Homework & { subject: string })[];
  mail: { id: number; subject: string; author: string; sent: string }[];
  failed: string[];
  pending: string[];
}
function searchYear(): void {
  const box = panel("Поиск за год", `<form>
    <input type="search" name="query" aria-label="Задание или письмо" placeholder="Задание, тема, письмо" minlength="2" maxlength="100" required>
    <button class="btn" type="submit">Найти</button></form>
    <p role="status" data-search-status></p><div data-search-results></div>`);
  const form = box.querySelector<HTMLFormElement>("form")!;
  const status = box.querySelector<HTMLElement>("[data-search-status]")!;
  const output = box.querySelector<HTMLElement>("[data-search-results]")!;
  let version = 0;
  let timer: ReturnType<typeof setTimeout>;
  const run = async (query: string, generation: number) => {
    try {
      const result = await data<SearchResult>(`/api/search?q=${encodeURIComponent(query)}`);
      if (version !== generation || !box.isConnected || $("#lessonWin").classList.contains("hidden")) return;
      const documents = result.homework.map(item => `<fieldset><legend>${esc(item.subject)} · ${esc(fullDate(item.date))}</legend>
        <ul class="tasks">${taskHtml(homeworkTask(item))}</ul></fieldset>`).join("");
      const letters = result.mail.map(item => `<li><button class="btn" type="button" data-letter="${item.id}">${esc(item.subject)}</button> · ${esc(item.author)}</li>`).join("");
      output.innerHTML = documents + (letters ? `<h3>Письма</h3><ul>${letters}</ul>` : "");
      status.textContent = result.pending.length ? "Школа ещё загружает данные за год. Поиск обновится автоматически."
        : result.failed.length ? "Часть данных школы недоступна."
        : !documents && !letters ? "Ничего не найдено." : "";
      if (result.pending.length) timer = setTimeout(() => {
        if (box.isConnected && !$("#lessonWin").classList.contains("hidden")) void run(query, generation);
      }, 3000);
      output.querySelectorAll<HTMLButtonElement>("[data-letter]").forEach(button => {
        button.onclick = () => void openMessage(Number(button.dataset.letter));
      });
      bindTasks();
    } catch (error) {
      if (version === generation) status.textContent = (error as Error).message;
    }
  };
  form.onsubmit = event => {
    event.preventDefault();
    const query = String(new FormData(form).get("query") ?? "").trim();
    if (query.length < 2) { status.textContent = "Введите хотя бы два символа."; return; }
    clearTimeout(timer);
    status.textContent = "Ищу…";
    output.innerHTML = "";
    void run(query, ++version);
  };
  form.querySelector("input")!.focus();
}

interface HistoryItem { id: number; kind: "new" | "changed" | "deleted"; date: string; subject: string; title: string; lesson?: number; mark: string; old?: string; new?: string; seen: string }
function history(): void {
  const label = { new: "Поставлена", changed: "Исправлена", deleted: "Удалена" };
  const box = panel("История оценок", `<label>События <select data-history-filter>
    <option value="all">Все</option><option value="new">Новые</option><option value="changed">Исправленные</option><option value="deleted">Удалённые</option>
    </select></label><div data-history-items></div><p data-history-status role="status"></p><button class="btn" type="button" data-history-more>Показать ещё</button>`);
  const filter = box.querySelector<HTMLSelectElement>("[data-history-filter]")!;
  const output = box.querySelector<HTMLElement>("[data-history-items]")!;
  const status = box.querySelector<HTMLElement>("[data-history-status]")!;
  const more = box.querySelector<HTMLButtonElement>("[data-history-more]")!;
  const entries: HistoryItem[] = [];
  const draw = () => {
    output.innerHTML = entries.filter(entry => filter.value === "all" || entry.kind === filter.value).map(entry => `
      <fieldset><legend>${esc(entry.subject)}</legend>
      <div>${esc(label[entry.kind])} · ${esc(detailDate(entry.seen))}</div>
      <div>${esc(entry.title)} · ${esc(fullDate(entry.date))} ·
        ${entry.kind === "changed" ? `${markHtml(entry.old ?? "")} → ${markHtml(entry.new ?? "")}` : markHtml(entry.mark)}</div>
      <button class="btn" type="button" data-history-lesson="${entry.id}">Открыть урок</button>
      </fieldset>`).join("") || "<p>Записей пока нет.</p>";
  };
  output.onclick = async event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-history-lesson]");
    const entry = entries.find(item => item.id === Number(button?.dataset.historyLesson));
    if (!button || !entry) return;
    button.disabled = true;
    try {
      const week = await loadWeek(mondayOf(parseIso(entry.date)));
      const candidates = week.lessons.filter(lesson => lesson.day === entry.date && lesson.subject === entry.subject);
      const lesson = candidates.find(item => item.school_number === entry.lesson) ?? candidates[0];
      if (!lesson) throw new Error("Урока больше нет в расписании этого дня.");
      if (box.isConnected) void openLesson(lesson);
    } catch (error) { status.textContent = (error as Error).message; }
    finally { button.disabled = false; }
  };
  more.onclick = async () => {
    more.disabled = true;
    status.textContent = "Загружаю…";
    try {
      const cursor = entries[entries.length - 1]?.id;
      const { items } = await data<{ items: HistoryItem[] }>(`/api/history${cursor ? `?before=${cursor}` : ""}`);
      entries.push(...items);
      more.hidden = items.length < 50;
      status.textContent = "";
      draw();
    } catch (error) { status.textContent = (error as Error).message; }
    finally { more.disabled = false; }
  };
  filter.onchange = draw;
  more.click();
}
