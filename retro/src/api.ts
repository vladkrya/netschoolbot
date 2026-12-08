import { setDiaryPrefs, toWeek, type DiaryPayload } from "./diary";
import { state } from "./state";
import type { Week } from "./types";
import { iso } from "./util";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: init.headers ?? (init.body instanceof FormData ? undefined : { "Content-Type": "application/json" }),
  });
  const data = (await response.json().catch(() => ({}))) as { detail?: string };
  if (!response.ok) throw new ApiError(data.detail || `Ошибка ${response.status}`, response.status);
  return data as T;
}

// ---------- недели: stale-while-revalidate ----------
// Неделя сразу рисуется из кэша (память → sessionStorage), а свежая версия
// догружается в фоне. Так листание недель мгновенное, а сервер «Сетевого
// города» не дёргается чаще, чем раз в FRESH_MS на неделю.

const FRESH_MS = 60_000;
const memory = new Map<string, { at: number; payload: DiaryPayload }>();
const inflight = new Map<string, Promise<Week>>();

function storageKey(start: string) {
  return `retro-diary:${start}`;
}

export function cachedWeek(start: Date): { week: Week; fresh: boolean } | null {
  if (state.demo) return null;
  const key = iso(start);
  let hit = memory.get(key);
  if (!hit) {
    try {
      const raw = sessionStorage.getItem(storageKey(key));
      if (raw) memory.set(key, (hit = JSON.parse(raw) as { at: number; payload: DiaryPayload }));
    } catch {
      /* sessionStorage недоступен */
    }
  }
  return hit ? { week: toWeek(key, hit.payload), fresh: Date.now() - hit.at < FRESH_MS } : null;
}

export async function fetchWeek(start: Date, force = false): Promise<Week> {
  if (state.demo) {
    const { demoWeek } = await import("./demo");
    return demoWeek(start);
  }
  const key = iso(start);
  // Два одновременных запроса одной недели (сетка и карточки) — один поход на сервер.
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = Promise.all([
    api<DiaryPayload>(`/api/diary?start=${key}${force ? "&refresh=1" : ""}`),
    api<Parameters<typeof setDiaryPrefs>[0]>("/api/prefs").catch(() => null),
  ]).then(([payload, prefs]) => {
    setDiaryPrefs(prefs);
    const entry = { at: Date.now(), payload };
    memory.set(key, entry);
    try {
      sessionStorage.setItem(storageKey(key), JSON.stringify(entry));
    } catch {
      /* переполнено — остаётся в памяти */
    }
    return toWeek(key, payload);
  })
    .finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request;
}

export function currentCachedWeek(start: Date): Week | null {
  return cachedWeek(start)?.week ?? null;
}

/** Неделя для показа: из кэша, если он свежий, иначе с сервера. */
export async function loadWeek(start: Date): Promise<Week> {
  const hit = cachedWeek(start);
  return hit?.fresh ? hit.week : fetchWeek(start);
}

export function forgetWeeks(): void {
  memory.clear();
  try {
    for (const key of Object.keys(sessionStorage))
      if (key.startsWith("retro-diary:")) sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
