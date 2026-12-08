import { api } from "./api";
import { $, esc, fullDate, iso } from "./util";

interface Note {
  id: number;
  date: string;
  subject: string;
  text: string;
  time: string;
  remind: number | null;
  done: boolean;
}
const reminders = [
  ["", "Без напоминания"], ["0", "В указанное время"], ["5", "За 5 минут"],
  ["10", "За 10 минут"], ["15", "За 15 минут"], ["30", "За 30 минут"],
  ["60", "За час"], ["120", "За 2 часа"], ["1440", "За день"],
];

export async function openNotes(): Promise<void> {
  const box = $("#retroTasks");
  box.innerHTML = "<p>Загружаю задачи…</p>";
  try {
    const [{ data: profile }, { data }] = await Promise.all([
      api<{ data: { readonly: boolean } }>("/api/profile"),
      api<{ data: { items: Note[] } }>("/api/notes"),
    ]);
    render(box, data.items, profile.readonly);
  } catch (error) { box.textContent = (error as Error).message; }
}

function render(box: HTMLElement, items: Note[], readonly: boolean): void {
  box.innerHTML = `<h3>Задачи</h3>${readonly ? "" : `<form data-note-form>
    <label>Дата <input name="date" type="date" value="${iso(new Date())}" required></label>
    <label>Предмет <input name="subject" maxlength="120"></label>
    <label>Текст <input name="text" maxlength="500" required></label>
    <label>Время <input name="time" type="time"></label>
    <label>Напоминание <select name="remind">${reminders.map(([key, text]) => `<option value="${key}">${text}</option>`).join("")}</select></label>
    <button class="btn" type="submit">Добавить задачу</button>
    <button class="btn" type="button" data-note-reset hidden>Отмена</button>
    <p data-note-status role="status"></p></form>`}
    <ul class="retro-tasks">${items.map(note => `<li><b>${esc(note.subject || "Задача")}</b>
      · ${esc(fullDate(note.date))} ${esc(note.time)}
      ${note.remind == null ? "" : `· ${esc(reminders.find(([key]) => key === String(note.remind))?.[1])}`}
      <div>${esc(note.text)}</div>
      ${readonly ? (note.done ? "✓ Выполнено" : "") : `<label><input type="checkbox" data-note-done="${note.id}" ${note.done ? "checked" : ""}> Выполнено</label>
        <button class="btn" type="button" data-note-edit="${note.id}">Изменить</button>
        <button class="btn" type="button" data-note-delete="${note.id}">Удалить</button>`}</li>`).join("")}</ul>
    ${items.length ? "" : "<p>Задач пока нет.</p>"}`;
  if (readonly) return;
  const form = box.querySelector<HTMLFormElement>("form")!;
  const reset = box.querySelector<HTMLButtonElement>("[data-note-reset]")!;
  const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const status = box.querySelector<HTMLElement>("[data-note-status]")!;
  let editing: number | null = null;
  let busy = false;
  const send = async (id: number | null, body: unknown) => {
    if (busy) return;
    busy = true;
    const controls = [...box.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("input, button, select")];
    controls.forEach(control => { control.disabled = true; });
    try {
      await api(`/api/notes${id == null ? "" : `/${id}`}`, { method: "POST", body: JSON.stringify(body) });
      await openNotes();
    } catch (error) {
      status.textContent = (error as Error).message;
      for (const checkbox of box.querySelectorAll<HTMLInputElement>("[data-note-done]")) {
        checkbox.checked = Boolean(items.find(note => note.id === Number(checkbox.dataset.noteDone))?.done);
      }
    } finally {
      busy = false;
      controls.forEach(control => { control.disabled = false; });
    }
  };
  form.onsubmit = event => {
    event.preventDefault();
    void send(editing, Object.fromEntries(new FormData(form)));
  };
  reset.onclick = () => {
    form.reset(); editing = null; reset.hidden = true; submit.textContent = "Добавить задачу";
  };
  for (const button of box.querySelectorAll<HTMLButtonElement>("[data-note-edit]")) {
    button.onclick = () => {
      const note = items.find(item => item.id === Number(button.dataset.noteEdit));
      if (!note) return;
      editing = note.id; reset.hidden = false; submit.textContent = "Сохранить задачу";
      for (const key of ["date", "text", "subject", "time", "remind"] as const) {
        const input = form.elements.namedItem(key) as HTMLInputElement | HTMLSelectElement;
        input.value = String(note[key] ?? "");
      }
      form.scrollIntoView({ block: "nearest" });
    };
  }
  for (const button of box.querySelectorAll<HTMLButtonElement>("[data-note-delete]")) {
    button.onclick = () => {
      if (window.confirm("Удалить задачу?")) void send(Number(button.dataset.noteDelete), { delete: true });
    };
  }
  for (const checkbox of box.querySelectorAll<HTMLInputElement>("[data-note-done]")) {
    checkbox.onchange = () => void send(Number(checkbox.dataset.noteDone), { done: checkbox.checked });
  }
}
