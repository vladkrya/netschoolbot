// Мост между ретро-сайтом (netschool-retro, сборка в app.js) и
// ботом. Их фронт ходит в свой сервер по /api/…; здесь эти запросы уходят в
// /api/retro/… нашего сервера (app/web/retro.py) с нашим удостоверением:
// initData Telegram, токен ссылки, разблокировка PIN. Ещё мост ведёт
// «Выйти» и окно входа обратно в приложение и открывает вложения писем
// через нашу страницу ожидания.
'use strict';

(function () {
  const config = window.RETRO || {};
  const base = config.base || '';
  const tg = window.Telegram && window.Telegram.WebApp;
  const initData = (tg && tg.initData) || '';
  const realFetch = window.fetch.bind(window);

  // Их демо-режим — флаг demo в localStorage (state.ts): ставим его по адресу.
  try {
    if (config.demo) localStorage.setItem('demo', 'true');
    else localStorage.removeItem('demo');
  } catch { /* приватный режим */ }

  let unlock = '';
  try { unlock = sessionStorage.getItem('ns-retro-unlock') || ''; sessionStorage.removeItem('ns-retro-unlock'); } catch { /* приватный режим */ }

  function headers(extra) {
    const result = new Headers(extra || {});
    result.set('X-Netschool-Client', initData ? 'telegram' : 'web');
    if (initData) result.set('X-Telegram-Init-Data', initData);
    if (config.token) result.set('X-Netschool-Token', config.token);
    if (unlock) result.set('X-Netschool-Unlock', unlock);
    return result;
  }

  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  /** В обычное приложение. Один раз за сессию оно не отправит обратно сюда:
   *  иначе ошибка входа гоняла бы между страницами по кругу. */
  function toApp(settings = false) {
    try { sessionStorage.setItem('ns-retro-skip', '1'); } catch { /* приватный режим */ }
    location.replace((config.app_url || `${base}/`) + (settings ? '#settings' : ''));
  }

  /** «Выйти» на странице «Обо мне»: ретро выключается, открывается приложение. */
  async function leave() {
    let sync = true;
    try {
      localStorage.setItem('ns-retro', 'off');
      sync = localStorage.getItem('ns-retro-sync') !== 'off';
    } catch { /* приватный режим */ }
    if (!config.demo && sync) {
      await realFetch(`${base}/api/prefs`, {
        method: 'POST',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ retro: 'off' }),
      }).catch(() => {});
    }
    return json({ ok: true });
  }

  async function request(path, body) {
    const response = await realFetch(`${base}/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      cache: 'no-store',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw Object.assign(new Error(payload.error || 'Не удалось выполнить запрос'), { status: response.status });
    return payload.data;
  }

  window.retroBridge = { toApp, request, setUnlock: value => { unlock = value || ''; }, hasUnlock: () => Boolean(unlock) };

  document.addEventListener('click', async (event) => {
    const button = event.target.closest && event.target.closest('[data-retro-exit]');
    if (!button) return;
    event.preventDefault();
    // Сразу блокируем возврат в ретро, даже если сохранение ещё идёт.
    try { sessionStorage.setItem('ns-retro-skip', '1'); } catch { /* приватный режим */ }
    const saving = leave();
    await Promise.race([saving, new Promise(resolve => setTimeout(resolve, 1500))]);
    toApp(button.dataset.retroExit === 'settings');
  });

  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (typeof url !== 'string' || !url.startsWith('/api/')) return realFetch(input, init);
    const options = { ...(init || {}) };
    if (url === '/api/logout') return leave();
    // В демо сервера нет: гостевая книга пустая, писать в неё нельзя.
    if (config.demo) {
      if (url.startsWith('/api/guestbook')) return json({ entries: [], token: '', can_post: false });
      return json({ detail: 'В демо-режиме этого нет' }, 400);
    }
    options.headers = headers(options.headers);
    options.cache = 'no-store';
    const path = url.split('?')[0];
    const isRead = !options.method || options.method === 'GET';
    const shared = ['/api/homework/done', '/api/prefs', '/api/schedule/imports', '/api/schedule/recognize'].includes(path)
      || /^\/api\/homework\/\d+\/answer(?:\/text|\/files(?:\/\d+)?)?$/.test(path)
      || /^\/api\/notes(?:\/\d+)?$/.test(path) || (isRead && (
      ['/api/marks', '/api/marks/subject', '/api/profile', '/api/subject', '/api/bells', '/api/announcements', '/api/homework', '/api/history', '/api/search'].includes(path)
      || /^\/api\/distance\/[^/]+\/join$/.test(path)
    ));
    const target = shared ? url : `/api/retro/${url.slice(5)}`;
    let response = await realFetch(`${base}${target}`, options);
    // Просроченный PIN: вводим здесь и повторяем исходный запрос.
    if (response.status === 423) {
      await window.retroBridge.ensureUnlocked(true);
      options.headers = headers(options.headers);
      response = await realFetch(`${base}${target}`, options);
    }
    if (response.ok) return response;
    // Ошибки нашего сервера ({error}) — в их виде ({detail}): api.ts показывает detail.
    const body = await response.json().catch(() => ({}));
    return json({ detail: body.detail || body.error || `Ошибка ${response.status}` }, response.status);
  };

  // Вложения писем и заданий открываются через страницу ожидания по билету.
  document.addEventListener('click', async (event) => {
    const link = event.target.closest && event.target.closest('a[href^="/api/mail/attachment/"], a[href^="/api/attachment/"]');
    if (!link) return;
    event.preventDefault();
    const match = link.getAttribute('href').match(/attachment\/(\d+)\?name=([^&]*)/);
    if (!match || config.demo) return;
    const tab = initData && tg?.openLink ? null : window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const params = new URLSearchParams({ resource: `/api/attachment/${match[1]}` });
      const response = await realFetch(`${base}/api/attachment-ticket?${params}`, { headers: headers(), cache: 'no-store' });
      if (!response.ok) throw new Error('Не удалось получить билет');
      const { data } = await response.json();
      const target = `${location.origin}${base}/attachment/${match[1]}?ticket=${encodeURIComponent(data.ticket)}&name=${match[2]}`;
      if (tab) tab.location.replace(target);
      else if (initData && tg?.openLink) tg.openLink(target, { try_instant_view: false });
      else location.assign(target);
    } catch {
      tab?.close();
      window.alert('Не удалось открыть вложение');
    }
  });

  if (tg) {
    try { tg.ready(); tg.expand(); } catch { /* старый клиент */ }
  }
})();
