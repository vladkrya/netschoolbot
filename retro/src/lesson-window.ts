// Окно урока в стиле Win98. Грузится лениво — при первом клике по уроку.
import { api } from "./api";
import { absenceHtml, attachmentList, lessonIcon, lessonMarks, markHtml, taskHtml } from "./lessons";
import { lessonNotices, redraw } from "./schedule";
import { answersVisible } from "./diary";
import { state } from "./state";
import type { AssignmentCard, Lesson, LessonDetails } from "./types";
import { $, esc, fullDate, icon } from "./util";

const none = (text: string, cls = "") => `<li class="none ${cls}">${esc(text)}</li>`;

function infoRows(l: Lesson): string {
  const marks = lessonMarks(l);
  const rows: [string, string | false][] = [
    [
      "Когда",
      `${esc(fullDate(l.day))}${l.number ? `, ${l.number} урок` : ""}
        <br>${l.cancelled ? "Отменён" : esc([l.start, l.end].filter(Boolean).join(" – "))}`,
    ],
    ["Изменения", lessonNotices(l)],
    ["Время в дневнике", !!l.school_time && esc(l.school_time)],
    ["Учитель", !!l.teacher && `<span class="teacher">${esc(l.teacher)}</span>`],
    ["Кабинет", !!l.room && `${icon("pin.svg")} ${esc(l.room)}`],
    ["Формат", l.distance && `${icon("computer.png")} дистанционно`],
    ["Группа", !!l.group && esc(l.group)],
    ["Тема урока", !!l.topic && `<span class="task-text">${esc(l.topic)}</span>`],
    ["Оценки", `${marks.length ? marks.map(markHtml).join("") : "—"}${absenceHtml(l)}`],
  ];
  return rows.map(([th, td]) => (td ? `<tr><th>${th}</th><td>${td}</td></tr>` : "")).join("");
}

export async function openLesson(l: Lesson): Promise<void> {
  // Расписание без дневника: задания приходят отчётом по клику.
  const fromReport = l.sg !== undefined && !state.demo;
  $("#winExtra").innerHTML = "";
  $("#lessonTitle").innerHTML = `${lessonIcon(l)} ${esc(l.subject)}`;
  $("#lessonBody").innerHTML = `
    <table class="info">${infoRows(l)}</table>
    ${l.distance_id && !l.cancelled ? `<button class="btn" type="button" data-join="${esc(l.distance_id)}">Подключиться к уроку</button><span data-join-error role="status"></span>` : ""}
    ${!state.demo ? '<button class="btn" type="button" data-edit-retro-lesson>Изменить в своём расписании</button>' : ""}
    <fieldset><legend>${icon("notes.png")} Задания к уроку</legend>
      <ul class="tasks" id="dueTasks">${
        l.assignments.length
          ? l.assignments.map(taskHtml).join("")
          : none(fromReport ? "Загружаю…" : "Ничего не задано")
      }</ul>
    </fieldset>
    ${
      fromReport
        ? `<fieldset><legend>${icon("calendar.png")} <span id="nextTitle">Задано на следующий урок</span></legend>
            <ul class="tasks" id="nextTasks">${none("Загружаю…")}</ul></fieldset>`
        : ""
    }`;
  $("#lessonWin").classList.remove("hidden");
  $("#lessonOk").focus();

  if (fromReport) await loadFromReport(l);
  if (!state.demo) {
    bindTasks();
    bindDistance();
    document.querySelector<HTMLElement>("[data-edit-retro-lesson]")?.addEventListener("click", async () => {
      const { openLessonEdits } = await import("./edit-controls");
      void openLessonEdits(l);
    });
  }
}

async function loadFromReport(l: Lesson): Promise<void> {
  try {
    const d = await api<LessonDetails>(`/api/lesson?sg=${l.sg}&day=${l.day}`);
    $("#dueTasks").innerHTML = d.note
      ? none(d.note)
      : d.due.length
        ? d.due.map(taskHtml).join("")
        : none("Ничего не задано");
    $("#nextTitle").textContent = d.next_day
      ? `Задано на ${fullDate(d.next_day).toLowerCase()}`
      : "Задано на следующий урок";
    $("#nextTasks").innerHTML = d.next.length ? d.next.map(taskHtml).join("") : none("Пока ничего");
    // Задания предмета теперь известны — покажем их и в клетке урока.
    if (d.due.length && !l.assignments.length) {
      l.assignments = d.due.map((a) => ({ ...a, mark: null }));
      redraw();
    }
  } catch (err) {
    $("#dueTasks").innerHTML = none((err as Error).message, "err");
    $("#nextTasks").innerHTML = "";
  }
}

/**
 * Задания из дневника: описание и вложения — из карточки задания. Пока карточка
 * грузится, ничего не показываем; пустую карточку не показываем вовсе.
 * Карточки кэшируются: повторное открытие урока — без запросов.
 */
const cards = new Map<string, Promise<AssignmentCard | null>>();

function card(id: string): Promise<AssignmentCard | null> {
  let pending = cards.get(id);
  if (!pending) {
    pending = api<AssignmentCard>(`/api/assignment/${id}`, { signal: AbortSignal.timeout(8000) }).catch(
      () => {
        cards.delete(id); // ошибку не кэшируем — в следующий раз попробуем снова
        return null;
      },
    );
    cards.set(id, pending);
  }
  return pending;
}

function loadCards(): void {
  for (const el of document.querySelectorAll<HTMLElement>("#lessonBody [data-assignment]")) {
    const id = el.dataset.assignment;
    if (!id) continue;
    void card(id).then((c) => {
      if (!el.isConnected) return;
      const files = el.parentElement?.querySelector("[data-known-attachments]") ? "" : attachmentList(c?.attachments);
      const known = el.parentElement?.querySelector("[data-assignment-comment] .task-text")?.textContent;
      const text = c?.description && c.description !== known
        ? `<div class="task-comment"><b>Комментарий к заданию</b><div class="task-text">${esc(c.description)}</div></div>`
        : "";
      const weight = c?.weight != null && !el.parentElement?.querySelector("[data-task-weight]")
        ? `<div class="task-meta">Вес: ${esc(c.weight)}</div>`
        : "";
      if (weight || text || files) el.innerHTML = `${weight}${text}${files}`;
      else el.remove();
    });
  }
}

export function bindTasks(): void {
  if (state.demo) return;
  loadCards();
  void bindDone();
  if (state.me?.mode === "mobile" && answersVisible()) {
    const slots = [...document.querySelectorAll<HTMLElement>("#lessonBody [data-retro-answer]")];
    if (slots.length) void import("./answers").then(({ bindAnswers }) => bindAnswers(slots));
  }
}

async function bindDone(): Promise<void> {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("#lessonBody [data-task-done]")];
  if (!buttons.length) return;
  try {
    const { data } = await api<{ data: { keys: string[]; readonly?: boolean } }>("/api/homework/done");
    if (data.readonly) return;
    const keys = new Set(data.keys);
    for (const button of buttons) {
      const key = button.dataset.taskDone!;
      const paint = () => {
        button.textContent = keys.has(key) ? "✓ Выполнено" : "Отметить выполненным";
        button.setAttribute("aria-pressed", String(keys.has(key)));
      };
      paint();
      button.disabled = false;
      button.onclick = async () => {
        button.disabled = true;
        const done = !keys.has(key);
        try {
          await api("/api/homework/done", { method: "POST", body: JSON.stringify({ key, done }) });
          if (done) keys.add(key);
          else keys.delete(key);
          paint();
        } catch (error) {
          window.alert((error as Error).message);
        } finally {
          button.disabled = false;
        }
      };
    }
  } catch {
    // Без ответа сервера не меняем отметки.
  }
}

function bindDistance(): void {
  const button = document.querySelector<HTMLButtonElement>("#lessonBody [data-join]");
  if (!button) return;
  button.onclick = async () => {
    button.disabled = true;
    const status = $("#lessonBody [data-join-error]");
    try {
      const { data } = await api<{ data: { url: string } }>(`/api/distance/${encodeURIComponent(button.dataset.join!)}/join`);
      const url = new URL(data.url);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("Ссылка на урок недоступна");
      if (button.isConnected) window.location.assign(url.href);
    } catch (error) {
      status.textContent = (error as Error).message;
    } finally {
      button.disabled = false;
    }
  };
}

export function closeLesson(): void {
  $("#lessonWin").classList.add("hidden");
}
