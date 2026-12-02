import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const syncPolicy = readFileSync(new URL('../../app/web/static/js/pref-sync.js', import.meta.url), 'utf8')
  .replace(/^export /gm, '');

const source = readFileSync(new URL('../../app/web/static/js/prefs.js', import.meta.url), 'utf8')
  .replace(/^import [^;]*;\n/gm, '').replace(/^export /gm, '');

test('managed preferences override stale local and queued edits, and unlock after release', async () => {
  const local = new Map([['ns-theme', 'light']]);
  const notices = [];
  let payload = { data: { theme: 'dark' }, managed: { theme: 'dark' } };
  const context = vm.createContext({
    localStorage: { getItem: (k) => local.get(k) ?? null, setItem: (k,v) => local.set(k,v) },
    api: async () => payload, demo: false, banner: (s) => notices.push(s),
    pendingOp: () => ({body:{theme:'light'}}), send: async () => {},
    setTimeout: () => 1, clearTimeout() {},
  });
  vm.runInContext(`${syncPolicy}\n${source}\nglobalThis.exports = { syncPrefs, getPref, setPref };`, context);
  const app = context.exports;
  assert.equal(await app.syncPrefs(), true);
  assert.equal(app.getPref('theme'), 'dark');
  assert.equal(local.get('ns-theme'), 'dark');
  app.setPref('theme', 'light');
  assert.equal(app.getPref('theme'), 'dark');
  assert.equal(notices.length, 1);
  payload = { data: { theme: 'dark' }, managed: {} };
  assert.equal(await app.syncPrefs(), true);
  app.setPref('theme', 'light');
  assert.equal(app.getPref('theme'), 'light');
});

test('local settings keep their value without importing or uploading it', async () => {
  const local = new Map([['ns-theme', 'light'], ['ns-retro', 'on']]);
  const sent = [];
  const context = vm.createContext({
    localStorage: { getItem: key => local.get(key), setItem: (key, value) => local.set(key, value) },
    api: async () => ({ data: { theme: 'dark', retro: 'off', motion: 'on' } }),
    demo: false, pendingOp: () => null, dropLocalPrefs() {},
    send: async (id, path, body) => sent.push(JSON.parse(JSON.stringify(body))),
    setTimeout: () => 1, clearTimeout() {},
  });
  const app = vm.runInContext(`${syncPolicy}\n${source}\n({ syncPrefs, setPref, setPrefSync, flushPrefs })`, context);
  app.setPref('theme', 'dark');
  app.setPrefSync(['theme', 'retro'], false);
  app.setPref('theme', 'light');
  await app.syncPrefs();
  await app.flushPrefs();
  assert.equal(local.get('ns-theme'), 'light');
  assert.equal(local.get('ns-retro'), 'on');
  assert.equal(local.get('ns-motion'), 'on');
  app.setPref('motion', 'off');
  await app.flushPrefs();
  assert.deepEqual(sent, [{ motion: 'off' }]);
  app.setPrefSync(['theme'], true);
  await app.syncPrefs();
  assert.equal(local.get('ns-theme'), 'dark');
});
