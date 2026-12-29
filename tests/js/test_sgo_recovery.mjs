import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = (name) => readFileSync(new URL(`../../app/web/static/js/${name}.js`, import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

function setup({ myschool = false, hostname, version, fetch } = {}) {
  const elements = new Map();
  const storage = new Map();
  let removed = 0;
  let calls = [];
  let reply = { ok: true, data: {}, stale: false };
  let offline = false;
  let telegramUrl;
  const document = new EventTarget();
  document.getElementById = (id) => elements.get(id) || null;
  document.documentElement = { classList: {
    toggle() {}, add() {}, remove() {},
    contains: (name) => myschool && name === 'myschool-mode',
  } };
  document.createElement = () => {
    if (!myschool) throw new Error('Old outage must not create a new card');
    return { querySelector: () => new EventTarget(), setAttribute() {}, remove() { elements.delete(this.id); } };
  };
  document.body = { append: (element) => elements.set(element.id, element) };
  elements.set('banner', { dataset: { dismiss: '1' }, style: {}, classList: { toggle() {} } });
  elements.set('sgoDown', { dataset: {}, remove() { removed += 1; elements.delete('sgoDown'); } });
  const globals = {
    document, Event, CustomEvent: class extends Event {}, AbortController, URLSearchParams,
    location: Object.assign(new URL('https://sgoshka.ru'), { assign: (url) => { telegramUrl = url; } }),
    window: { location: { hostname }, NETSCHOOL: { base: '', token: hostname ? 'test-token' : '', demo: false, version }, matchMedia: () => ({ matches: false }), addEventListener() {} },
    navigator: {}, sessionStorage: {
      getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    setTimeout: () => 1, clearTimeout() {},
    fetch: fetch || (async (path, init) => {
      calls.push(path);
      if (init?.method === 'HEAD') {
        return new Response(null, { headers: { 'Content-Type': 'application/javascript' } });
      }
      return { ok: reply.ok, url: 'https://sgoshka.ru', headers: { get: (name) => name === 'X-Netschool-Offline' && offline ? '1' : null }, json: async () => reply };
    }),
  };
  const context = vm.createContext({ ...globals, ICONS: {} });
  const core = vm.runInContext(`${source('core')}\n({ api, dataTimeLabel, markSgoDown, markSgoUp, observedVersion, relogin, sgoDown });`, context);
  return { core, globals, storage, elements, calls, removed: () => removed,
    telegramUrl: () => telegramUrl,
    response(value, cachedOffline = false) { reply = value; offline = cachedOffline; } };
}

test('iOS PWA on the alternate host opens attachments on a different origin', () => {
  const h = setup({ hostname: 'alt.sgoshka.ru' });
  const location = new URL('https://alt.sgoshka.ru/');
  const context = vm.createContext({
    ...h.globals, URL, location,
    navigator: { standalone: true, userAgent: 'iPhone' },
    getComputedStyle: () => ({ colorScheme: 'dark' }),
    window: {
      ...h.globals.window,
      location,
      NETSCHOOL: { ...h.globals.window.NETSCHOOL, attachmentHosts: ['https://alt.sgoshka.ru', 'https://sgoshka.ru'] },
    },
  });
  const url = vm.runInContext(`${source('core')}\nattachmentUrl(42, 'test.pdf', 'ticket');`, context);
  assert.equal(new URL(url).origin, 'https://sgoshka.ru');
  assert.equal(new URL(url).searchParams.get('via'), 'pwa');
  assert.equal(new URL(url).searchParams.get('ticket'), 'ticket');
});

test('My School asks for a Telegram login when the cached diary has an expired session', async () => {
  const h = setup({ myschool: true });
  h.response({ ok: true, data: {}, stale: true, reason: 'auth' });
  await h.core.api('/api/diary?refresh=1');
  const card = h.elements.get('loginFailed');
  assert.match(card.innerHTML, /Войдите заново в «Мою школу»/);
  assert.match(card.innerHTML, /\/login/);
  assert.match(card.innerHTML, /Открыть бота/);
  h.response({ ok: true, data: {}, stale: false });
  await h.core.api('/api/diary?refresh=1');
  assert.equal(h.elements.has('loginFailed'), false);
});

test('My School also asks for a new login when the diary has no cache', async () => {
  const h = setup({ myschool: true });
  h.response({ ok: false, error: 'Вход истёк', reason: 'auth' });
  await assert.rejects(h.core.api('/api/diary'), /Вход истёк/);
  assert.match(h.elements.get('loginFailed').innerHTML, /Войдите заново в «Мою школу»/);
});

test('My School re-login opens the configured Telegram bot', async () => {
  const h = setup({ myschool: true });
  h.response({ ok: true, data: { bot: 'https://t.me/example_bot' } });
  await h.core.relogin();
  assert.deepEqual(h.calls, ['/api/account/config']);
  assert.equal(h.telegramUrl(), 'https://t.me/example_bot');
});

test('only a fresh school response clears the outage, not profile/cache/offline', async () => {
  const h = setup();
  h.elements.get('sgoDown').dataset.slow = '1';
  h.core.markSgoDown();
  await h.core.api('/api/profile');
  assert.equal(h.removed(), 0);
  assert.equal(h.core.sgoDown(), true);
  h.response({ ok: true, data: {}, stale: false, age: 10 });
  await h.core.api('/api/diary');
  assert.equal(h.removed(), 0);
  h.response({ ok: true, data: {}, stale: false }, true);
  await h.core.api('/api/diary');
  assert.equal(h.removed(), 0);
  h.response({ ok: true, data: {}, stale: false });
  await h.core.api('/api/diary');
  assert.equal(h.removed(), 1);
  assert.equal(h.core.sgoDown(), false);
});

test('manual refresh is sent to the school immediately after an outage', async () => {
  const h = setup();
  h.core.markSgoDown();
  await h.core.api('/api/diary?date=2026-10-18&refresh=1');
  assert.equal(h.calls[0], '/api/diary?date=2026-10-18&refresh=1');
  assert.equal(h.core.sgoDown(), false);
});

test('a delayed status failure cannot restore a card after the diary recovered', async () => {
  const h = setup();
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const context = vm.createContext({ ...h.globals,
    $: (id) => h.elements.get(id), api: () => pending, demo: false, isOffline: () => false,
    markSgoDown: h.core.markSgoDown,
  });
  const sgo = vm.runInContext(`${source('sgo')}\n({ checkServer });`, context);
  h.elements.delete('sgoDown');
  h.storage.set('ns-sgo-down-dismissed', '1');
  h.core.markSgoUp();
  assert.equal(h.storage.has('ns-sgo-down-dismissed'), false);
  const checking = sgo.checkServer({ failed: true });
  h.core.markSgoUp();
  resolve({ data: { state: 'down', ok: false } });
  await checking;
  assert.equal(h.elements.has('sgoDown'), false);
  assert.equal(h.core.sgoDown(), false);
});

test('a cached server status and a lost internet connection cannot show a school outage', async () => {
  const h = setup();
  h.elements.delete('sgoDown');
  let calls = 0;
  let offline = true;
  const context = vm.createContext({ ...h.globals,
    $: (id) => h.elements.get(id), demo: false, isOffline: () => offline,
    api: async () => { calls += 1; return { offline: true, data: { state: 'down' } }; },
  });
  const sgo = vm.runInContext(`${source('sgo')}\n({ checkServer });`, context);
  await sgo.checkServer({ failed: true });
  assert.equal(calls, 0);
  offline = false;
  await sgo.checkServer({ failed: true });
  assert.equal(calls, 1);
  assert.equal(h.elements.has('sgoDown'), false);
});

test('retry refreshes the diary even when a lesson screen is open', async () => {
  const calls = [];
  const state = { refreshing: false };
  const button = {};
  const code = source('app').split('async function refreshCurrentTab(event) {')[1]
    .split('/** Обновить экран поверх вкладки')[0];
  const context = vm.createContext({
    state, $: id => id === 'screens' ? { childElementCount: 1 } : button,
    forgetRevalidated() {}, syncStarted() {}, syncFinished() {},
    api: async path => calls.push(path),
    refreshScreen: async () => calls.push('screen'),
  });
  const refresh = vm.runInContext(`(async function refreshCurrentTab(event) {${code})`, context);
  await refresh({ detail: { done() { calls.push('done'); } } });
  assert.deepEqual(calls, ['/api/diary?refresh=1', 'screen', 'done']);
  assert.equal(button.disabled, false);
  assert.equal(state.refreshing, false);
});

test('homework updates use the verified alternate during a primary outage', async () => {
  const alternate = 'https://alt.sgoshka.ru';
  const calls = [];
  const { core } = setup({ hostname: 'sgoshka.ru', async fetch(url, init) {
    calls.push({ url, init });
    if (url === '/sw.js') return new Response(null, { status: 403 });
    if (url === alternate + '/sw.js') {
      return new Response(null, { headers: { 'Content-Type': 'application/javascript' } });
    }
    return { ok: true, url, headers: new Headers(), json: async () => ({ ok: true, data: {} }) };
  } });
  const body = JSON.stringify({ key: '0123456789abcdef', done: true });
  await core.api('/api/homework/done', { method: 'POST', body });
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method]), [
    ['/sw.js', 'HEAD'],
    [alternate + '/sw.js', 'HEAD'],
    [alternate + '/api/homework/done', 'POST'],
  ]);
  assert.equal(calls[2].init.body, body);
  assert.equal(calls[2].init.credentials, 'omit');
  assert.equal(calls[2].init.headers['X-Netschool-Token'], 'test-token');
});

test('old installed icon obtains its cookie on the current origin', async () => {
  const requests = [];
  const { core } = setup({ hostname: 'sgoshka.ru', async fetch(url, init) {
    requests.push({ url, init });
    return { ok: true, url, headers: new Headers(), json: async () => ({ ok: true, data: { token: 'new-token' } }) };
  } });
  await core.api('/api/devices/own', { method: 'POST', body: '{}' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/devices/own');
  assert.notEqual(requests[0].init.credentials, 'omit');
});

test('a version observed during boot is retained before update.js is loaded', async () => {
  const { core } = setup({ hostname: 'sgoshka.ru', version: 'old', async fetch(url) {
    return { ok: true, url, headers: new Headers({ 'X-Netschool-Version': 'new' }),
      json: async () => ({ ok: true, data: {} }) };
  } });
  await core.api('/api/account');
  assert.equal(core.observedVersion(), 'new');
});

test('a write whose connection drops is not sent to the other host', async () => {
  const calls = [];
  const { core } = setup({ hostname: 'sgoshka.ru', async fetch(url, init) {
    if (init.method === 'HEAD') {
      return new Response(null, { headers: { 'Content-Type': 'application/javascript' } });
    }
    calls.push(url);
    throw new DOMException('Timed out', 'AbortError');
  } });
  await assert.rejects(core.api('/api/homework/done', { method: 'POST', body: '{}' }), { source: 'app' });
  assert.deepEqual(calls, ['/api/homework/done']);
});

function liveSetup() {
  const timers = new Map();
  const sockets = [];
  const document = new EventTarget();
  document.hidden = false;
  const window = new EventTarget();
  let nextTimer = 0;
  class Socket {
    constructor(url) { this.url = String(url); sockets.push(this); }
    close() { this.onclose?.(); }
  }
  const context = vm.createContext({ document, window, URL,
    location: { origin: 'https://example.test', protocol: 'https:' }, WebSocket: Socket,
    setTimeout(fn) { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  });
  const text = readFileSync(new URL('../../app/web/static/status/live.js', import.meta.url), 'utf8').replace(/^export /gm, '');
  const watchStatus = vm.runInContext(`${text}\nwatchStatus;`, context);
  return { watchStatus, document, window, sockets, timers,
    flush() { const todo = [...timers.values()]; timers.clear(); todo.forEach((fn) => fn()); } };
}

test('status socket coalesces a burst without starving updates and uses wss', () => {
  const h = liveSetup();
  let updates = 0;
  const stop = h.watchStatus('/mini', () => { updates += 1; });
  assert.equal(h.sockets[0].url, 'wss://example.test/mini/status/ws');
  for (let i = 0; i < 100; i += 1) h.sockets[0].onmessage({ data: '{"t":"status"}' });
  assert.equal(h.timers.size, 1);
  h.flush();
  assert.equal(updates, 1);
  h.sockets[0].onmessage({ data: '{"t":"status"}' });
  h.flush();
  assert.equal(updates, 2);
  stop();
  assert.equal(h.timers.size, 0);
});

test('status socket reconnects, pauses when hidden and stops cleanly', () => {
  const h = liveSetup();
  const stop = h.watchStatus('', () => {});
  h.sockets[0].close();
  h.flush();
  assert.equal(h.sockets.length, 2);
  h.document.hidden = true;
  h.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(h.timers.size, 0);
  h.document.hidden = false;
  h.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(h.sockets.length, 3);
  stop();
  h.window.dispatchEvent(new Event('online'));
  assert.equal(h.sockets.length, 3);
  assert.equal(h.timers.size, 0);
});

test('the school outage notice is shown once, not after every request', async () => {
  const h = setup();
  const shown = [];
  const el = h.elements.get('banner');
  Object.defineProperty(el, 'textContent', { set(text) { if (text) shown.push(text); }, get: () => '' });
  h.elements.delete('sgoDown');
  const stale = { ok: true, data: {}, stale: true, reason: 'server' };
  h.response(stale);
  await h.core.api('/api/diary?refresh=1');
  // Ответ не от школы раньше снимал «закрыто» — и плашка всплывала снова.
  h.response({ ok: true, data: {} });
  await h.core.api('/api/profile');
  h.response(stale);
  await h.core.api('/api/homework?refresh=1');
  await h.core.api('/api/diary?refresh=1');
  assert.equal(shown.length, 1);
  // Школа ответила и снова пропала — это новый сбой, о нём говорим.
  h.core.markSgoUp();
  await h.core.api('/api/diary?refresh=1');
  assert.equal(shown.length, 2);
});

test('concurrent screens receive a fresh timestamp even when grades did not change', async () => {
  let finish;
  const refreshed = new Promise(resolve => { finish = resolve; });
  const old = { ok: true, data: { marks: [5] }, stale: true, refreshing: true, updated_at: '2026-12-25T10:00:00Z' };
  const fresh = { ...old, stale: false, refreshing: false, updated_at: '2026-12-25T10:05:00Z' };
  let refreshRequests = 0;
  const h = setup({ fetch: async path => {
    const payload = path.includes('refresh=1')
      ? (refreshRequests++, await refreshed) : old;
    return { ok: true, headers: { get: () => null }, json: async () => payload };
  } });
  const received = [];
  const first = await h.core.api('/api/marks', { onFresh: p => received.push(p), trackStatus: true });
  const second = await h.core.api('/api/marks', { onFresh: p => received.push(p), trackStatus: true });
  assert.equal(first.refreshing, true);
  assert.equal(second.refreshing, true);
  finish(fresh);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refreshRequests, 1);
  assert.equal(received.length, 2);
  assert.equal(received[0].updated_at, fresh.updated_at);
  assert.match(h.core.dataTimeLabel(old), /обновляем/);
  assert.doesNotMatch(h.core.dataTimeLabel(fresh), /обновляем/);
});
