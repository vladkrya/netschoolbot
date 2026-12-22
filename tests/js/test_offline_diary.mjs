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
