import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const core = readFileSync(new URL('../../app/web/static/js/core.js', import.meta.url), 'utf8');
const source = core.slice(core.indexOf('export function esc('), core.indexOf('function copyLinkButton('));
const { escRich } = vm.runInNewContext(`${source.replaceAll('export ', '')}; ({ escRich })`, {
  URL,
  copyLinkButton: () => '',
});

test('bare domains and domains adjacent to exercise numbers are clickable', () => {
  const html = escRich('№28.edu.ismart.org, online.test.com', { compact: true });
  assert.match(html, /№28\.<a[^>]+href="https:\/\/edu\.ismart\.org"/);
  assert.match(html, /href="https:\/\/online\.test\.com"/);
});

test('compact link preserves the destination and leaves surrounding text', () => {
  const html = escRich('Видео (https://yandex.ru/video/preview/123?utm=abc&value=2), записать.', { compact: true });
  assert.match(html, /href="https:\/\/yandex\.ru\/video\/preview\/123\?utm=abc&amp;value=2"/);
  assert.match(html, />yandex\.ru<\/a>\), записать\./);
});
