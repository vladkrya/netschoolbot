// Быстрый старт: PIN и проверка доступа не ждут загрузки всех экранов приложения.
import { api, base, demo, setToken, state, tg, token, isoToday, mondayOf } from './core.js';
import { unlockApp } from './lock.js';
import { initIosHaptics } from './haptics.js';

const INVITE_KEY = 'ns-invite';

/** Код из ссылки-приглашения (/?invite=…) — до входа и после него: после
 * регистрации по почте страница перезагружается уже без кода в адресе. */
function rememberInvite() {
  const params = new URLSearchParams(location.search);
  const code = params.get('invite');
  if (!code) return;
  try { localStorage.setItem(INVITE_KEY, code); } catch { /* приватный режим */ }
  window.netschoolInvite = code;
  params.delete('invite');
  const query = params.toString() ? `?${params}` : '';
  history.replaceState(null, '', location.pathname + query + location.hash);
}

function pendingInvite() {
  try { return localStorage.getItem(INVITE_KEY) || window.netschoolInvite || ''; } catch { return window.netschoolInvite || ''; }
}

const VIEWING_KEY = 'ns-viewing';
const MYSCHOOL_KEY = 'ns-myschool';
// Сколько ждать /api/account на старте. Service worker его не кэширует, а
// мобильный интернет с белыми списками не обрывает запрос, а держит его —
// без предела заставка «Открываем дневник…» стояла больше минуты, хотя
// сохранённый дневник показать можно.
const ACCOUNT_WAIT_MS = 4000;

async function syncBrowserSession() {
  if (demo || tg?.initData || signedOut() || !['sgoshka.ru', 'alt.sgoshka.ru'].includes(location.hostname)
      || window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true) return false;
  const query = new URLSearchParams(location.search);
  const preferLocal = ['enter', 'device', 'token'].some((key) => query.has(key));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${base}/api/account/shared-session${preferLocal ? '?prefer_local=1' : ''}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
    });
    if ((await response.json()).data?.changed) { location.reload(); return true; }
  } catch {
    if (location.hostname === 'sgoshka.ru' && token && navigator.onLine !== false) {
      const alternateController = new AbortController();
      const alternateTimer = setTimeout(() => alternateController.abort(), 5000);
      try {
        await fetch('https://alt.sgoshka.ru/api/account/shared-session', {
          method: 'POST', credentials: 'include', cache: 'no-store',
          headers: { 'X-Netschool-Token': token },
          signal: alternateController.signal,
        });
      } catch { /* оба пути недоступны — продолжаем с сохранённым входом */ }
      finally { clearTimeout(alternateTimer); }
    }
  }
  finally { clearTimeout(timer); }
  return false;
}

/** Аккаунт для старта; сервер медлит — прошлый признак просмотра, без входа в СГО. */
async function accountInfo() {
  const request = api('/api/account').then(({ data }) => {
    try {
      localStorage.setItem(VIEWING_KEY, data?.viewing ? '1' : '0');
      localStorage.setItem(MYSCHOOL_KEY, data?.myschool ? '1' : '0');
    } catch { /* приватный режим */ }
    return data;
  }, () => null);
  const late = new Promise(resolve => setTimeout(() => resolve(undefined), ACCOUNT_WAIT_MS));
  const info = await Promise.race([request, late]);
  if (info !== undefined) return info;
  // Сервер ответил позже и просит войти в «Сетевой город» — заново, со входом.
  request.then(late => { if (late?.needs_sgo) location.reload(); });
  return cachedAccountMode();
}

function cachedAccountMode() {
  let viewing = false;
  let myschool = false;
  try {
    viewing = localStorage.getItem(VIEWING_KEY) === '1';
    myschool = localStorage.getItem(MYSCHOOL_KEY) === '1';
  } catch { /* приватный режим */ }
  return { viewing, myschool };
}

function signedOut() {
  try { return localStorage.getItem('ns-signed-out') === token; } catch { return false; }
}

/** Начать качать модули, не дожидаясь их import: сеть простаивала, пока
 *  шли проверки PIN, аккаунта и настроек, и дневник ждал ещё и их. */
function preload(urls) {
  for (const url of urls || []) {
    if (document.querySelector(`link[rel="modulepreload"][href="${url}"]`)) continue;
    const link = document.createElement('link'); link.rel = 'modulepreload'; link.href = url;
    document.head.append(link);
  }
}

// В прошлый раз дошли до дневника этим входом: тогда его запрос идёт сразу
// после PIN, рядом с проверкой аккаунта, а не после неё. Первый запуск,
// приглашение и вход в «Сетевой город» — по-старому, по очереди.
const READY_KEY = 'ns-boot-ready';
const readyMark = () => token || 'telegram';
function wasReady() {
  try { return localStorage.getItem(READY_KEY) === readyMark(); } catch { return false; }
}

function loadInitialDiary() {
  state.initialDiary = api(`/api/diary?week=0&window=current&week_start=${mondayOf(isoToday())}`, {
    onFresh: fresh => {
      state.initialDiaryFresh = fresh;
      window.dispatchEvent(new CustomEvent('netschool:diaryfresh', { detail: fresh }));
    },
  })
    .then(payload => ({ payload }), error => ({ error }));
}

const OWN_KEY = 'ns-own-token';

/** iPhone при установке копирует в иконку на экране «Домой» cookie Safari —
 *  токен у них общий, и выход в Safari выкидывал иконку. Иконка один раз
 *  заводит себе свой (app/web/devices.py, own_token). #own — первый запуск
 *  по коду из манифеста: токен там уже свой. */
async function ownToken() {
  if (demo || tg?.initData || !token || navigator.standalone !== true) return;
  try {
    if (location.hash === '#own') {
      localStorage.setItem(OWN_KEY, token);
      history.replaceState(null, '', location.pathname + location.search);
      return;
    }
    if (localStorage.getItem(OWN_KEY) === token || sessionStorage.getItem(OWN_KEY)) return;
    sessionStorage.setItem(OWN_KEY, '1');
    const { data } = await api('/api/devices/own', { method: 'POST', body: '{}' });
    // Общий токен старых ссылок не трогаем — запоминаем, чтобы не спрашивать снова.
    localStorage.setItem(OWN_KEY, data.token || token);
    if (data.token) setToken(data.token);
  } catch { /* хранилище недоступно или нет сети — попробуем при следующем запуске */ }
}

/** iOS сохраняет картинку при установке и не обновляет её после отзыва. */
function showRevokedIcon() {
  const splash = document.getElementById('bootSplash') || document.createElement('div');
  if (splash.querySelector('[data-reinstall]')) return false;
  splash.id = 'bootSplash';
  splash.className = 'app-lock boot-splash';
  splash.style.zIndex = '11000';
  splash.innerHTML = `<div class="install-page-body">
    <h2>Иконка отозвана</h2>
    <p>Откройте дневник в Safari и добавьте новую иконку на экран «Домой». После этого удалите старую.</p>
    <a class="btn" data-reinstall target="_blank" rel="noopener noreferrer" style="text-decoration:none" hidden>Открыть в Safari</a>
    <button class="btn outline" data-copy type="button" hidden>Скопировать ссылку</button>
    <button class="btn outline" data-retry type="button" disabled>Готовим ссылку…</button>
    <p class="small" data-reinstall-note aria-live="polite"></p>
  </div>`;
  if (!splash.isConnected) document.body.append(splash);

  const link = splash.querySelector('[data-reinstall]');
  const copy = splash.querySelector('[data-copy]');
  const retry = splash.querySelector('[data-retry]');
  const note = splash.querySelector('[data-reinstall-note]');
  let refreshTimer;
  let loading = false;

  async function prepareLink() {
    if (loading) return;
    loading = true;
    clearTimeout(refreshTimer);
    link.hidden = true;
    copy.hidden = true;
    retry.hidden = false;
    retry.disabled = true;
    retry.textContent = 'Готовим ссылку…';
    note.textContent = '';
    try {
      const { data } = await api('/api/pwa-link?reinstall=1');
      link.href = data.url;
      link.hidden = false;
      copy.hidden = false;
      retry.hidden = true;
      note.textContent = 'Вход уже подготовлен. Если в Safari открыт тот же аккаунт, он сохранится.';
      // Не оставляем на экране ссылку после истечения её 15 минут.
      refreshTimer = setTimeout(prepareLink, 14 * 60 * 1000);
    } catch {
      retry.textContent = 'Получить ссылку';
      note.textContent = 'Не удалось подготовить вход. Подключитесь к интернету и попробуйте снова.';
    } finally {
      retry.disabled = false;
      loading = false;
    }
  }

  retry.addEventListener('click', prepareLink);
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link.href);
      note.textContent = 'Ссылка скопирована. Вставьте её в адресную строку Safari — она действует 15 минут.';
    } catch {
      note.textContent = 'Удерживайте кнопку «Открыть в Safari», чтобы скопировать ссылку вручную.';
    }
  });
  // Ссылка одноразовая. После открытия готовим следующую на случай,
  // если пользователь вернётся со страницы установки.
  link.addEventListener('click', () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(prepareLink, 1000);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !loading) prepareLink();
  });
  prepareLink();
  return false;
}

async function checkInstalledIcon() {
  if (demo || tg?.initData || navigator.standalone !== true || !token) return true;
  // Старая версия запоминала текущую иконку аккаунта как установленную,
  // даже если пользователь открывал стандартную. Начинаем с достоверной
  // метки в адресе или с метки, сохранённой новой версией.
  const key = 'ns-installed-icon-v2';
  let marker = new URLSearchParams(location.search).get('app_icon') || '';
  let revoked = false;
  try {
    localStorage.removeItem('ns-installed-icon');
    localStorage.removeItem('ns-installed-icon-revoked');
    marker ||= localStorage.getItem(key) || '';
    revoked = Boolean(marker && localStorage.getItem(key + '-revoked') === marker);
  } catch { /* приватный режим */ }
  try {
    const { data } = await api('/api/app-icon/installation', {
      method: 'POST', body: JSON.stringify({ icon: marker }),
    });
    try {
      localStorage.setItem(key, data.icon);
      if (data.allowed) localStorage.removeItem(key + '-revoked');
      else localStorage.setItem(key + '-revoked', data.icon);
    } catch { /* приватный режим */ }
    if (data.allowed) return true;
    return showRevokedIcon();
  } catch {
    // Уже подтверждённый отзыв действует и без сети. Остальные установки
    // могут открыть сохранённый дневник.
    return revoked ? showRevokedIcon() : true;
  }
}

async function connectChatGPT() {
  const dialog = document.getElementById('chatgpt-consent');
  if (!dialog) return false;
  const form = dialog.querySelector('form');
  const error = document.getElementById('chatgpt-consent-error');
  const dateField = document.getElementById('chatgpt-consent-date');
  const duration = form.elements.namedItem('days');
  const date = form.elements.namedItem('expires_on');
  const cancel = form.querySelector('button[value="cancel"]');
  const submit = form.querySelector('button[type="submit"]');
  duration.addEventListener('change', () => {
    const custom = duration.value === 'custom';
    dateField.hidden = !custom;
    date.disabled = !custom;
    date.required = custom;
  });

  return new Promise((resolve) => {
    async function send(approve) {
      if (submit.disabled) return;
      const body = { approve };
      if (approve) {
        body.permissions = new FormData(form).getAll('permissions');
        if (!body.permissions.length) {
          error.textContent = 'Выберите хотя бы одно право доступа.';
          return;
        }
        if (date.disabled) body.days = Number(duration.value);
        else body.expires_on = date.value;
      }
      error.textContent = '';
      submit.disabled = true;
      cancel.disabled = true;
      try {
        const { data } = await api('/api/account/chatgpt/consent', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        location.assign(data.url);
      } catch (failure) {
        if (!approve) {
          dialog.close();
          resolve(false);
          return;
        }
        error.textContent = failure.message || 'Не удалось подключить журнал.';
        submit.disabled = false;
        cancel.disabled = false;
      }
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      send(true);
    });
    cancel.addEventListener('click', () => send(false));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      send(false);
    });
    dialog.showModal();
  });
}

async function boot() {
  if (window.SGOSHKA_MOVING) return;
  // В браузере жест вниз — наше обновление дневника, а не перезагрузка страницы.
  if (!tg?.initData) {
    document.documentElement.classList.add('in-browser');
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    if (ios && navigator.standalone !== true && !matchMedia('(display-mode: standalone)').matches) {
      // Safari 26 рисует адресную строку поверх содержимого при прокрутке
      // корневой страницы. Прокручиваем вкладку внутри видимой области.
      document.documentElement.classList.add('ios-browser');
      document.querySelector('meta[name="viewport"]')?.setAttribute('content',
        'width=device-width, initial-scale=1, viewport-fit=auto, maximum-scale=1');
    }
  }
  // Safari на Mac не крутит колесом мыши блок с overscroll-behavior, пока на
  // странице есть wheel-обработчик с passive: false (трекпад, trackpad.js) —
  // WebKit bug 281300. Трекпад крутит, мышь — нет; на Mac этот запрет не нужен.
  if (navigator.vendor === 'Apple Computer, Inc.' && navigator.maxTouchPoints === 0) {
    document.documentElement.classList.add('mac-webkit');
  }
  if (tg?.initData && document.documentElement.dataset.holiday === 'winter') {
    const color = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (/^#[0-9a-f]{6}$/i.test(color)) {
      try { tg.setHeaderColor?.(color); } catch { /* старый клиент Telegram */ }
      try { tg.setBottomBarColor?.(color); } catch { /* старый клиент Telegram */ }
    }
  }
  tg?.ready();
  tg?.expand();
  initIosHaptics();
  rememberInvite();
  if (await syncBrowserSession()) return;
  // Ссылка из письма «Сброс пароля» — открывается и без входа, и поверх входа.
  const reset = !demo && !tg?.initData && new URLSearchParams(location.hash.slice(1)).get('reset');
  if (reset) {
    const { showResetLink } = await import('./account.js');
    await showResetLink(reset);
    return;
  }
  // Ни Telegram, ни ссылки с токеном — главный экран со входом. Сюда же —
  // после «Выйти из аккаунта», если адрес иконки на домашнем экране всё ещё
  // несёт прежний общий токен (signOut в profile.js). QR-код с экрана входа
  // другого устройства (account.js, startQrLogin) здесь не подтвердить.
  const qrLogin = demo ? '' : new URLSearchParams(location.search).get('qr') || '';
  if (!demo && !tg?.initData && (!token || signedOut())) {
    const { showAuth, showInvite, showQrWithoutSignIn } = await import('./account.js');
    if (qrLogin) await showQrWithoutSignIn(qrLogin);
    else if (pendingInvite()) await showInvite(pendingInvite(), false);
    else await showAuth();
    return;
  }
  preload(window.NETSCHOOL.appModules);
  await unlockApp();
  if (!await checkInstalledIcon()) return;
  if (!demo && !tg?.initData && navigator.standalone !== true && token
      && (/iPhone|iPad|iPod/.test(navigator.userAgent)
        || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))) {
    const icon = document.querySelector('link[rel="apple-touch-icon"]')?.href;
    const url = new URL(location.href);
    url.searchParams.set('app_icon', icon?.match(/\/app-icon\/([^/]+)\//)?.[1] || 'standard');
    history.replaceState(history.state, '', url);
  }
  await ownToken();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkInstalledIcon();
  });
  if (await connectChatGPT()) return;
  const tglink = /[?&]tglink=/.test(location.search) || location.hash.startsWith('#tglink=');
  if (!demo && !tglink && !pendingInvite() && wasReady()) {
    const { viewing, myschool } = cachedAccountMode();
    document.documentElement.classList.toggle('view-mode', viewing);
    document.documentElement.classList.toggle('myschool-mode', myschool);
    loadInitialDiary();
  }
  // Вернулись из Telegram после «Привязать через Telegram» (account.js).
  if (!demo && tglink) {
    const { finishTelegramLink } = await import('./account.js');
    if (await finishTelegramLink()) return;
  }
  // Вернулись с Яндекса после «Привязать Яндекс ID»: аккаунт тот же, дневник уже грузится.
  if (!demo && location.hash.startsWith('#yalink=')) {
    const { finishYandexLink } = await import('./account.js');
    finishYandexLink();
  }
  if (!demo && location.hash.startsWith('#googlelink=')) {
    const { finishGoogleLink } = await import('./account.js');
    finishGoogleLink();
  }
  // Сначала своё: оформление и настройки с сервера бота — раньше аккаунта и
  // дневника, который ждёт «Сетевой город» (app.js берёт этот же запрос).
  if (!demo) state.prefsSync = import('./prefs.js').then((module) => module.syncPrefs()).catch(() => false);
  // Пришли по ссылке-приглашению от ученика — сначала её.
  if (!demo && pendingInvite()) {
    const { showInvite } = await import('./account.js');
    await showInvite(pendingInvite(), true);
    return;
  }
  // Ещё не вошли в «Сетевой город» — сначала вход, потом дневник.
  if (!demo) {
    const info = await accountInfo();
    // Дневник ученика, пригласившего на просмотр: только чтение, без почты.
    document.documentElement.classList.toggle('view-mode', Boolean(info?.viewing));
    document.documentElement.classList.toggle('myschool-mode', Boolean(info?.myschool));
    // Зарегистрировались по почте — сначала код из письма, потом всё остальное.
    if (info?.needs_verify) {
      const { showVerify } = await import('./account.js');
      await showVerify(info);
      return;
    }
    if (info?.needs_sgo) {
      const { showSgoLogin } = await import('./account.js');
      await showSgoLogin(info);
      return;
    }
  }
  // Ретро-сайт включён (retro.js) — туда, когда ясно, что выбрано: настройка
  // общая с другими устройствами. Сервер бота медлит — решаем по сохранённой.
  if (!demo) await Promise.race([state.prefsSync, new Promise(resolve => setTimeout(resolve, 1500))]);
  {
    const { openRetro, wantsRetro } = await import('./retro.js');
    // QR-код с экрана входа подтверждается в обычном интерфейсе: в ретро
    // его некому показать, а другое устройство ждёт.
    if (wantsRetro() && !qrLogin && !new URLSearchParams(location.search).has('notification')) {
      openRetro();
      return;
    }
  }
  // Первый запрос идёт параллельно загрузке модулей интерфейса, после разблокировки.
  if (!demo) {
    if (!state.initialDiary) loadInitialDiary();
    try { localStorage.setItem(READY_KEY, readyMark()); } catch { /* приватный режим */ }
  }
  await import('./app.js');
  document.getElementById('bootSplash')?.remove();
  if (qrLogin) {
    history.replaceState(null, '', location.pathname + location.hash);
    import('./devices.js').then(({ openQrApproval }) => openQrApproval(qrLogin));
  }
  // Экраны по требованию — заранее, но после дневника: без сети они тоже откроются.
  setTimeout(() => preload(window.NETSCHOOL.modules), 1000);
  try { sessionStorage.removeItem('bootRetries'); } catch { /* приватный режим */ }
}
boot().catch(() => window.netschoolBootFailed());
