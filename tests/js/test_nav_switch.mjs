import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const app = readFileSync(new URL('../../app/web/static/js/app.js', import.meta.url), 'utf8');
const switchTabSource = app.slice(app.indexOf('function switchTab('), app.indexOf('/** Активный пункт'));
const tabRequestListener = app.split('\n').find(line => line.includes("window.addEventListener('netschool:tab',"));

test('switching a tab notifies the navigation without triggering another switch', async () => {
  const handlers = new Map();
  const rendered = [];
  const state = {};
  let dispatched = 0;
  let compactResets = 0;
  const window = {
    addEventListener(name, handler) {
      handlers.set(name, [...(handlers.get(name) || []), handler]);
    },
    dispatchEvent(event) {
      assert.ok(++dispatched < 4, 'recursive tab switch');
      for (const handler of handlers.get(event.type) || []) handler(event);
    },
  };
  window.addEventListener('netschool:tabchanged', () => { compactResets++; });
  const switchTab = vm.runInNewContext(`${switchTabSource}\n${tabRequestListener}\nswitchTab`, {
    window, Event, state,
    TABS: {
      day: async () => { rendered.push('day'); },
      homework: async () => { rendered.push('homework'); },
    },
    clearNotifications() {},
    clearScreens() {},
    document: { querySelectorAll: () => [] },
    syncNav() {},
    syncTopTitle() {},
    syncHeaderHeight() {},
    pageScroller: () => ({ scrollTo() {} }),
    banner() {},
  });

  await switchTab('day');
  window.dispatchEvent({ type: 'netschool:tab', detail: 'homework' });
  assert.equal(state.tab, 'homework');
  assert.deepEqual(rendered, ['day', 'homework']);
  assert.equal(compactResets, 2);
});
