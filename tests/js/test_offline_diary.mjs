import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const origin = 'https://sgoshka.ru';
const source = await readFile(new URL('../../app/web/static/sw.js', import.meta.url), 'utf8');
const sandbox = vm.createContext({
  URL, Date, Response, Headers, Promise, setTimeout, clearTimeout,
  self: {
    location: { origin },
    registration: { scope: origin + '/' },
    addEventListener() {},
  },
});
vm.runInContext(source, sandbox);
const { cacheKey, legacyDiary } = sandbox;

test('a calendar week keeps the same offline key when its relative offset changes', () => {
  const request = (week, start, refresh = '') => ({
    url: `${origin}/api/diary?week=${week}&window=current&week_start=${start}${refresh}`,
  });
  assert.equal(cacheKey(request(0, '2026-12-21')), cacheKey(request(-1, '2026-12-21', '&refresh=1')));
  assert.notEqual(cacheKey(request(0, '2026-12-21')), cacheKey(request(0, '2026-12-28')));
});

test('old expanded diary windows can supply a downloaded week without internet', async () => {
  const entries = [
    { url: origin + '/api/diary?week=-1' },
    { url: origin + '/api/diary?week=1' },
  ];
  const payloads = [
    { data: { days: [{ date: '2026-12-14', lessons: [] }] } },
    { data: { days: [{ date: '2026-12-29', lessons: [{ marks: [5] }] }] } },
  ];
  const cache = {
    keys: async () => entries,
    match: async entry => Response.json(payloads[entries.indexOf(entry)]),
  };
  const saved = await legacyDiary(cache, {
    url: origin + '/api/diary?week=1&window=current&week_start=2026-12-28',
  });
  assert.deepEqual(await saved.json(), payloads[1]);
  assert.equal(await legacyDiary(cache, {
    url: origin + '/api/diary?week=2&window=current&week_start=2027-01-04',
  }), undefined);
});

function worker({ fetch, cache, version = 'bbbbbbbbbbbb' }) {
  const timers = new Map();
  let nextTimer = 0;
  const context = vm.createContext({
    URL, Date, Response, Headers, Promise, AbortController, fetch,
    caches: { open: async () => cache },
    setTimeout(fn, delay) { timers.set(++nextTimer, { fn, delay }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    self: {
      NETSCHOOL_STATIC_VERSION: version,
      location: { origin }, registration: { scope: origin + '/' },
      addEventListener() {},
    },
  });
  vm.runInContext(source, context);
  return { context, timers };
}

const oldVersion = 'aaaaaaaaaaaa';
const newVersion = 'bbbbbbbbbbbb';
function shell(version) {
  return new Response(`<script src="/static/v${version}/js/boot.js" type="module"></script>`,
    { headers: { 'Content-Type': 'text/html' } });
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const event = { waitUntil(task) { task.catch(() => {}); } };

test('an installed old shell waits for the current page instead of booting old modules on a slow connection', async () => {
  let finish;
  const network = new Promise(resolve => { finish = resolve; });
  const old = shell(oldVersion);
  const h = worker({ fetch: () => network, cache: {
    match: async () => old, put: async () => {}, keys: async () => [],
  } });
  let settled = false;
  const request = h.context.networkFirst({ url: origin + '/', mode: 'navigate' }, event)
    .then(response => { settled = true; return response; });
  await flush();
  const slow = [...h.timers.values()].find(timer => timer.delay === 3000);
  assert.ok(slow);
  slow.fn();
  await flush();
  assert.equal(settled, false);
  finish(shell(newVersion));
  assert.match(await (await request).text(), new RegExp(newVersion));
});

test('the previous shell remains usable when the network is genuinely unavailable', async () => {
  const h = worker({ fetch: async () => { throw new Error('offline'); }, cache: {
    match: async () => shell(oldVersion), keys: async () => [],
  } });
  const response = await h.context.networkFirst({ url: origin + '/', mode: 'navigate' }, event);
  assert.equal(response.headers.get('X-Netschool-Offline'), '1');
  assert.match(await response.text(), new RegExp(oldVersion));
});

test('new JavaScript cannot be stored under an old module URL', async () => {
  const saved = [];
  const h = worker({ fetch: async () => new Response('new export', {
    headers: { 'X-Netschool-Static-Version': newVersion },
  }), cache: {
    match: async () => undefined, put: async (...args) => saved.push(args),
  } });
  const response = await h.context.cacheFirst({ url: origin + '/static/v' + oldVersion + '/js/boot.js' }, event);
  assert.equal(response.type, 'error');
  assert.equal(saved.length, 0);
});

test('loading a new module does not delete older cached module graphs', async () => {
  let deletes = 0;
  const h = worker({ fetch: async () => new Response('export {}', {
    headers: { 'X-Netschool-Static-Version': newVersion },
  }), cache: {
    match: async () => undefined, put: async () => {},
    keys: async () => [{ url: origin + '/static/v' + oldVersion + '/js/boot.js' }],
    delete: async () => { deletes++; },
  } });
  assert.equal((await h.context.cacheFirst({ url: origin + '/static/v' + newVersion + '/js/boot.js' }, event)).status, 200);
  assert.equal(deletes, 0);
});

test('status navigation shows the updating screen even with a cached status page', async () => {
  const h = worker({ fetch: async () => new Response('unavailable', {
    status: 503, headers: { 'X-Netschool-Down': '1' },
  }), cache: { match: async () => new Response('cached status') } });
  for (const path of ['/status', '/status/region/tula', '/mini/netschool/status']) {
    const response = await h.context.networkFirst({ url: origin + path, mode: 'navigate' }, event);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('X-Netschool-Offline'), 'down');
    const html = await response.text();
    assert.match(html, /Обновляем приложение/);
    assert.match(html, /data:image\/webp;base64,/);
    assert.match(html, /update-logo-frame/);
    assert.match(html, /logo-lift/);
  }
});
