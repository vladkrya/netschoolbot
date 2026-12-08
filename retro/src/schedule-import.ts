import { photoData } from "../../app/web/static/js/schedule-photo.js";
import { api } from "./api";
import { openWindow } from "./school";
import { state } from "./state";
import { $, esc, fullDate, iso } from "./util";

interface ImportedLesson { number: number | null; subject: string; start: string; end: string; room: string }
interface ImportedDay { date: string; lessons: ImportedLesson[] }
interface Imports { days: ImportedDay[]; shared: { id: number; days: ImportedDay[] }[]; recognition: boolean; warning?: string }
const formats = "image/jpeg,image/png,image/webp";
const title = "Импорт расписания";
const post = <T>(path: string, value: unknown) =>
  api<{ data: T }>(`/api/schedule/${path}`, { method: "POST", body: JSON.stringify(value) });

export async function openImports(refresh: () => Promise<void>): Promise<void> {
  const box = document.createElement("div");
  box.textContent = "Загружаю…";
  openWindow(title, "");
  $("#lessonBody").append(box);
  try {
    const [{ data }, { data: profile }] = await Promise.all([
      api<{ data: Imports }>("/api/schedule/imports"),
      api<{ data: { readonly?: boolean } }>("/api/profile"),
    ]);
    if (!box.isConnected) return;
    if (profile.readonly) {
      box.textContent = "Импорт доступен владельцу дневника.";
      return;
    }
    const selected = iso(state.weekStart);
    box.innerHTML = `<form data-recognize>
      <label>Дата <input name="date" type="date" value="${selected}" required></label>
      <label>Период <select name="mode"><option value="day">День</option><option value="week">Неделя</option></select></label>
      <label>Фото уроков <input name="photos" type="file" accept="${formats}" multiple></label>
      <label>Фото звонков <input name="bells" type="file" accept="${formats}"></label>
      <label>Уточнение <input name="hint" maxlength="300" placeholder="Например, 8А, первая смена"></label>
      <p>Обрежьте снимок до нужного класса и дня. Уберите имена, лица и оценки перед отправкой на распознавание.</p>
      <button class="btn" type="submit" ${data.recognition ? "" : "disabled"}>Распознать и проверить</button>
      ${data.recognition ? "" : "<p>Распознавание фото пока не настроено.</p>"}
    </form>
    <p data-import-status role="status"></p>
    <h3>Сохранённые замены</h3>
    ${data.days.map((day, i) => `<p><button class="btn" type="button" data-import-saved="${i}">${esc(fullDate(day.date))}</button></p>`).join("") || "<p>Замен пока нет.</p>"}
    <h3>Расписания класса</h3>${data.warning ? `<p>${esc(data.warning)}</p>` : ""}
    ${data.shared.map((item, i) => `<p><button class="btn" type="button" data-import-shared="${i}">${esc(item.days.map(day => day.date).join(", "))}</button></p>`).join("") || "<p>Общих расписаний пока нет.</p>"}`;
    const form = box.querySelector<HTMLFormElement>("form")!;
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector<HTMLButtonElement>("button")!;
      const status = box.querySelector<HTMLElement>("[data-import-status]")!;
      const fields = new FormData(form);
      const photos = fields.getAll("photos").filter((file): file is File => file instanceof File && file.size > 0);
      const bells = fields.get("bells");
      const hasBells = bells instanceof File && bells.size > 0;
      const mode = fields.get("mode");
      if ((!photos.length && !hasBells) || photos.length > (mode === "day" ? 1 : 7)) {
        status.textContent = "Выберите до одного фото на день или до семи на неделю. Можно добавить фото звонков.";
        return;
      }
      button.disabled = true;
      status.textContent = "Распознаю расписание…";
      try {
        const { data: result } = await post<{ days: ImportedDay[] }>("recognize", {
          images: await Promise.all(photos.map(photoData)), bellsImage: hasBells ? await photoData(bells) : "",
          date: fields.get("date"), mode, hint: fields.get("hint"),
        });
        if (box.isConnected) preview(result.days, refresh);
      } catch (error) { status.textContent = (error as Error).message; }
      finally { button.disabled = false; }
    };
    for (const button of box.querySelectorAll<HTMLButtonElement>("[data-import-saved], [data-import-shared]")) {
      button.onclick = () => {
        if (button.dataset.importSaved != null) {
          const day = data.days[Number(button.dataset.importSaved)];
          if (day) preview([day], refresh, true);
        } else {
          const item = data.shared[Number(button.dataset.importShared)];
          if (item) preview(item.days, refresh);
        }
      };
    }
  } catch (error) { box.textContent = (error as Error).message; }
}

function row(lesson?: ImportedLesson): string {
  return `<fieldset data-import-row>
    <label>№ <input name="number" type="number" min="0" max="30" value="${esc(lesson?.number)}"></label>
    <label>Предмет <input name="subject" maxlength="120" value="${esc(lesson?.subject)}" required></label>
    <label>Начало <input name="start" type="time" value="${esc(lesson?.start)}"></label>
    <label>Конец <input name="end" type="time" value="${esc(lesson?.end)}"></label>
    <label>Кабинет <input name="room" maxlength="40" value="${esc(lesson?.room)}"></label>
    <button class="btn" type="button" data-remove-import-row>Убрать урок</button>
  </fieldset>`;
}

function preview(days: ImportedDay[], refresh: () => Promise<void>, saved = false): void {
  openWindow("Проверка расписания", `<form class="retro-import-preview">
    ${days.map(day => `<section data-import-day><h3>${esc(fullDate(day.date))}</h3>
      <label>Дата <input name="date" type="date" value="${esc(day.date)}" required></label>
      <div data-import-rows>${day.lessons.map(row).join("")}</div>
      <button class="btn" type="button" data-add-import-row>Добавить урок</button>
      <button class="btn" type="button" data-remove-import-day>Убрать день</button>
    </section>`).join("")}
    <p data-import-status role="status"></p>
    <button class="btn" name="action" value="save">Сохранить</button>
    <button class="btn" name="action" value="share">Поделиться с классом</button>
    ${saved ? '<button class="btn" name="action" value="delete" formnovalidate>Удалить замену</button>' : ""}
    <button class="btn" type="button" data-import-back>Назад</button></form>`);
  const form = $<HTMLFormElement>(".retro-import-preview");
  const status = form.querySelector<HTMLElement>("[data-import-status]")!;
  form.onclick = event => {
    const button = (event.target as HTMLElement).closest("button");
    if (button?.hasAttribute("data-add-import-row"))
      button.closest("section")?.querySelector("[data-import-rows]")?.insertAdjacentHTML("beforeend", row());
    if (button?.hasAttribute("data-remove-import-row")) button.closest("fieldset")?.remove();
    if (button?.hasAttribute("data-remove-import-day")) button.closest("section")?.remove();
    if (button?.hasAttribute("data-import-back")) void openImports(refresh);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const action = (event.submitter as HTMLButtonElement)?.value || "save";
    if (action === "delete" && !window.confirm("Удалить сохранённую замену расписания?")) return;
    const updated = [...form.querySelectorAll<HTMLElement>("[data-import-day]")].map(day => {
      const field = (parent: HTMLElement, name: string) => parent.querySelector<HTMLInputElement>(`[name=${name}]`)!.value;
      return { date: field(day, "date"), lessons: [...day.querySelectorAll<HTMLElement>("[data-import-row]")].map(lesson => ({
        number: field(lesson, "number") ? Number(field(lesson, "number")) : null,
        subject: field(lesson, "subject").trim(), start: field(lesson, "start"),
        end: field(lesson, "end"), room: field(lesson, "room").trim(),
      })) };
    });
    const buttons = [...form.querySelectorAll<HTMLButtonElement>("button")];
    buttons.forEach(button => { button.disabled = true; });
    try {
      await post("imports", { action, days: action === "delete" ? days : updated });
      if (action !== "share") await refresh();
      status.textContent = action === "share" ? "Расписание доступно одноклассникам." : "Расписание обновлено.";
      if (action === "delete") void openImports(refresh);
    } catch (error) { status.textContent = (error as Error).message; }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  };
}
