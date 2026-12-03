// «Заметки» и «Обо мне». Грузятся лениво — при первом переходе.
import { state } from "./state";
import { $, esc, store } from "./util";

let ready = false;

export function initPages(onLogout: () => Promise<void>): void {
  if (ready) return;
  ready = true;

  const notes = $<HTMLTextAreaElement>("#notes");
  notes.value = store.get("notes", "");
  notes.addEventListener("input", () => store.set("notes", notes.value));

  $("#logoutBtn").addEventListener("click", () => void onLogout());
}

export function renderAbout(): void {
  const me = state.me;
  const source = me?.mode === "mobile" ? "мобильный API" : "веб-API";
  $("#aboutText").innerHTML = me
    ? `Меня зовут <b>${esc(me.name)}</b>${me.class ? `, класс <b>${esc(me.class)}</b>` : ""}. Люблю котиков и учиться!` +
      (state.demo ? "" : `<br><small>Данные идут через ${source} «Сетевого города».</small>`)
    : "Вы не вошли.";
}
