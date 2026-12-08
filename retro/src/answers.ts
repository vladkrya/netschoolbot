import { api } from "./api";
import { esc } from "./util";

interface Answer {
  available?: boolean;
  text?: string;
  files?: { id: number; name: string }[];
}

export function bindAnswers(slots: HTMLElement[]): void {
  for (const slot of slots) {
    const id = slot.dataset.retroAnswer;
    if (!id) continue;
    const base = `/api/homework/${encodeURIComponent(id)}/answer`;
    void api<{ data: Answer }>(base).then(({ data }) => {
      if (slot.isConnected && data.available) render(slot, base, data);
    }).catch(() => { /* API может не поддерживать ответы для этого задания */ });
  }
}

function render(slot: HTMLElement, base: string, answer: Answer): void {
  slot.hidden = false;
  slot.innerHTML = `<fieldset class="retro-answer"><legend>Мой ответ</legend>
    <textarea rows="3" maxlength="10000" aria-label="Текст ответа">${esc(answer.text)}</textarea>
    <div><button class="btn" type="button" data-answer-save>Сохранить текст</button></div>
    ${(answer.files ?? []).map(file => `<div>${esc(file.name)} <button class="btn" type="button" data-answer-remove="${esc(file.id)}">Убрать файл</button></div>`).join("")}
    <label>Приложить файл <input type="file"></label><p data-answer-status role="status"></p></fieldset>`;
  const status = slot.querySelector<HTMLElement>("[data-answer-status]")!;
  const run = async (path: string, init: RequestInit) => {
    const controls = [...slot.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input, button, textarea")];
    controls.forEach(control => { control.disabled = true; });
    try {
      const { data } = await api<{ data: Answer }>(base + path, init);
      if (slot.isConnected) {
        render(slot, base, data);
        slot.querySelector<HTMLElement>("[data-answer-status]")!.textContent = "Сохранено";
      }
    } catch (error) {
      status.textContent = (error as Error).message;
    } finally { controls.forEach(control => { control.disabled = false; }); }
  };
  slot.querySelector<HTMLButtonElement>("[data-answer-save]")!.onclick = () => {
    const text = slot.querySelector<HTMLTextAreaElement>("textarea")!.value.trim();
    if (!text && answer.text && !window.confirm("Стереть текст ответа?")) return;
    if (text || answer.text) void run("/text", { method: "POST", body: JSON.stringify({ text }) });
  };
  slot.querySelector<HTMLInputElement>("input[type=file]")!.onchange = event => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append("file", file, file.name);
    void run("/files", { method: "POST", body });
  };
  for (const button of slot.querySelectorAll<HTMLButtonElement>("[data-answer-remove]")) {
    button.onclick = () => {
      if (window.confirm("Убрать файл из ответа?"))
        void run(`/files/${encodeURIComponent(button.dataset.answerRemove!)}`, { method: "DELETE" });
    };
  }
}
