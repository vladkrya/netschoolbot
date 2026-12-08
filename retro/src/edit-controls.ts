import { api, currentCachedWeek } from "./api";
import { diaryEdits, lessonEditsManaged, personalEditsSync, setDiaryPrefs, storeDiaryEdits, type LessonEdit } from "./diary";
import { redraw, renderUpcoming } from "./schedule";
import { state } from "./state";
import type { Lesson } from "./types";
import { DAYS_LONG, addDays, esc, fullDate, iso, parseIso } from "./util";

const scopeOf = (date: string, repeat: boolean) =>
  repeat ? { weekday: (parseIso(date).getDay() + 6) % 7 } : { date };
const labelOf = (edit: LessonEdit) => edit.date ? fullDate(edit.date) : DAYS_LONG[((edit.weekday ?? 0) + 1) % 7];

export async function openLessonEdits(lesson?: Lesson): Promise<void> {
  if (state.demo || document.querySelector("#retroEditDialog")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "retroEditDialog";
  dialog.innerHTML = `<div class="titlebar"><strong>Свои правки расписания</strong><button class="x" type="button" aria-label="Закрыть">✕</button></div>
    <div class="retro-settings-body" data-edit-body>Загружаю…</div>`;
  dialog.querySelector("button")!.onclick = () => dialog.close();
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  const body = dialog.querySelector<HTMLElement>("[data-edit-body]")!;
  try {
    const [profile, prefs] = await Promise.all([
      api<{ data: { readonly?: boolean } }>("/api/profile"),
      api<Parameters<typeof setDiaryPrefs>[0]>("/api/prefs"),
    ]);
    if (!dialog.isConnected) return;
    setDiaryPrefs(prefs);
    if (profile.data.readonly || lessonEditsManaged()) {
      body.textContent = "Правки расписания доступны владельцу дневника.";
      return;
    }
  } catch (error) {
    body.textContent = (error as Error).message;
    return;
  }

  const date = lesson?.day ?? iso(new Date());
  const custom = lesson?.custom_id && diaryEdits().find(edit => edit.id === lesson.custom_id);
  body.innerHTML = `<form data-edit>
    ${lesson ? `<p><b>${esc(lesson.subject)}</b> · ${esc(fullDate(date))}</p>`
      : `<label>Дата <input name="date" type="date" value="${date}" required></label>
         <label>Предмет <input name="subject" maxlength="120" required></label>
         <label>Кабинет <input name="room" maxlength="40"></label>`}
    ${lesson && !custom ? `<label>Действие <select name="kind"><option value="time">Изменить время</option><option value="hide">Скрыть урок</option></select></label>` : ""}
    <div data-edit-times>
      <label>Начало <input name="start" type="time" value="${esc(lesson?.start)}" required></label>
      <label>Конец <input name="end" type="time" value="${esc(lesson?.end)}" required></label>
    </div>
    ${custom ? "" : '<label><input name="weekly" type="checkbox"> Повторять каждую неделю</label>'}
    <button class="btn" type="submit">${lesson ? "Сохранить" : "Добавить урок"}</button>
    <p data-edit-status role="status"></p>
  </form>
  <div data-edit-list></div>`;
  const form = body.querySelector<HTMLFormElement>("form")!;
  const status = body.querySelector<HTMLElement>("[data-edit-status]")!;
  const list = body.querySelector<HTMLElement>("[data-edit-list]")!;
  const kind = form.elements.namedItem("kind") as HTMLSelectElement | null;
  const times = form.querySelector<HTMLElement>("[data-edit-times]")!;
  if (kind) kind.onchange = () => {
    times.hidden = kind.value === "hide";
    times.querySelectorAll("input").forEach(input => { input.disabled = times.hidden; });
  };
  let saving = false;
  const save = async (edits: LessonEdit[]) => {
    if (saving) return;
    saving = true;
    const buttons = [...body.querySelectorAll<HTMLButtonElement>("button")];
    buttons.forEach(button => { button.disabled = true; });
    const recent = iso(addDays(new Date(), -30));
    const next = edits.filter(edit => !edit.date || edit.date >= recent).slice(-100);
    try {
      if (personalEditsSync()) await api("/api/prefs", { method: "POST", body: JSON.stringify({ lessonEdits: next }) });
      storeDiaryEdits(next);
      state.lastWeek = currentCachedWeek(state.weekStart) ?? state.lastWeek;
      redraw();
      void renderUpcoming();
      document.querySelector("#lessonWin")?.classList.add("hidden");
      renderList();
      status.textContent = "Сохранено";
    } catch (error) {
      status.textContent = (error as Error).message;
    } finally {
      saving = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  };
  function renderList() {
    const edits = diaryEdits();
    list.innerHTML = edits.length ? `<h2>Сохранённые правки</h2><ul>${edits.map(edit => `<li>
      <b>${esc(edit.subject)}</b> · ${esc(labelOf(edit))} ·
      ${edit.kind === "hide" ? "Скрыт" : `${edit.kind === "add" ? "Свой урок" : "Своё время"} ${esc(edit.start)}–${esc(edit.end)}`}
      <button class="btn" type="button" data-undo-edit="${esc(edit.id)}">Убрать правку</button>
    </li>`).join("")}</ul>` : "";
    for (const button of list.querySelectorAll<HTMLButtonElement>("[data-undo-edit]")) {
      button.onclick = () => void save(diaryEdits().filter(edit => edit.id !== button.dataset.undoEdit));
    }
  }
  renderList();
  form.onsubmit = event => {
    event.preventDefault();
    const data = new FormData(form);
    const start = String(data.get("start") ?? ""), end = String(data.get("end") ?? "");
    const action = lesson ? (custom ? "add" : kind?.value === "hide" ? "hide" : "time") : "add";
    if (action !== "hide" && (!start || start >= end)) {
      status.textContent = "Время окончания должно быть позже начала.";
      return;
    }
    const subject = lesson?.subject ?? String(data.get("subject") ?? "").trim();
    if (!subject) return;
    const scope = custom ? { date: custom.date, weekday: custom.weekday } :
      scopeOf(lesson?.day ?? String(data.get("date")), data.has("weekly"));
    const edit: LessonEdit = {
      id: custom ? custom.id : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      kind: action, subject, ...scope,
      ...(action === "add" ? { room: custom ? custom.room : String(data.get("room") ?? "").trim() } : { number: lesson?.school_number ?? null }),
      ...(action !== "hide" ? { start, end } : {}),
    };
    void save([...diaryEdits().filter(old => old.id !== edit.id && !(action !== "add" && old.kind === action
      && old.subject === edit.subject && old.number === edit.number && old.date === edit.date && old.weekday === edit.weekday)), edit]);
  };
}
