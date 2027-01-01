"""Веб-сервер мини-приложения.

aiohttp вместо Flask + flask-socketio + eventlet в отдельном потоке: веб
живёт в том же event loop, что и бот, и они делят один пул сессий
«Сетевого города» и одно соединение с базой.

Приложение отдаётся с корня домена либо, если задан NETSCHOOL_MINIAPP_PATH,
подприложением под этим префиксом. Это не косметика: страница строит ссылки на
статику и API от этого префикса, и когда маршруты висели в корне, браузер
получал 404 на CSS, JS и на каждый запрос данных — работал только голый
HTML-каркас.
"""

from __future__ import annotations

from .token_cookie import browser_token, shared_token, clear_browser_token, set_browser_token

import asyncio
import hashlib
import logging
import re
from pathlib import Path

import aiohttp_jinja2
import jinja2
from aiohttp import web

from .. import __version__
from ..context import AppContext
from . import account, admin, admin_users, android_updates, api, app_icon, assistant, bugreport, caldav, captcha_proxy, clock, devices, extras, live, lock, moderation, passkeys, retro, schedule_import, solver, status, sync
from .api import BOT, CONTEXT
from . import chatgpt_login, journal_mcp, mcp_oauth, public_api

logger = logging.getLogger("netschoolbot.web")

TEMPLATES_DIR = Path(__file__).parent / "templates"
STATIC_DIR = Path(__file__).parent / "static"

def _static_version() -> str:
    """Версия статики — хэш содержимого файлов.

    Раньше это было время запуска, и каждый перезапуск сервера, даже без
    изменений, давал новые адреса: телефоны заново качали всю статику, а на
    медленной сети приложение долго стояло на пустом экране.
    """
    digest = hashlib.sha1()
    for path in sorted(STATIC_DIR.rglob("*")):
        if path.is_file():
            digest.update(str(path.relative_to(STATIC_DIR)).encode())
            digest.update(path.read_bytes())
    return digest.hexdigest()[:12]


STATIC_VERSION = _static_version()
# Модули приложения — в <head> как modulepreload: браузер качает их разом,
# а не цепочкой «app.js → его импорты → их импорты».
JS_MODULES = sorted(path.name for path in (STATIC_DIR / "js").glob("*.js") if path.name != "demo.js")

# prefs.js, outbox.js и retro.js boot.js берёт до дневника: без них в <head>
# каждый шёл отдельным кругом до сервера, по очереди.
BOOT_MODULES = ['boot.js', 'core.js', 'icons.js', 'haptics.js', 'lock.js', 'biometrics.js', 'pinpad.js',
                'prefs.js', 'outbox.js', 'retro.js']

_STATIC_IMPORT = re.compile(r"""^\s*(?:import|export)\b[^'"();]*?['"](\./[\w./-]+\.js)['"]""", re.M)


def _static_imports(entry: str) -> list[str]:
    """Модули, которые entry тянет статическим import (без import()).

    Их boot.js начинает качать сразу, ещё до проверки PIN и аккаунта, а
    экраны, которые открываются по требованию, — после первой отрисовки.
    """
    root = (STATIC_DIR / "js").resolve()
    seen: set[str] = set()
    queue = [entry]
    while queue:
        name = queue.pop()
        path = root / name
        if name in seen or not path.is_file():
            continue
        seen.add(name)
        for target in _STATIC_IMPORT.findall(path.read_text(encoding="utf-8")):
            queue.append((path.parent / target).resolve().relative_to(root).as_posix())
    return sorted(seen)


APP_MODULES = [name for name in _static_imports("app.js") if name not in BOOT_MODULES]

page_routes = web.RouteTableDef()

# Прежний адрес приложения. Ссылки на него остались в чатах, на домашних
# экранах и в подписках на push, поэтому он по-прежнему ведёт в приложение.
LEGACY_PREFIX = "/mini/netschool"


@web.middleware
async def access_middleware(request, handler):
    from ..access import blocked
    from .api.base import USER
    from .viewing import VIEWER

    app = request.config_dict.get(api.CONTEXT)
    if app is not None:
        for key in (USER, VIEWER):
            user = request.get(key)
            if user is not None and await blocked(app, user.telegram_id):
                return api.json_error("Доступ ограничен администратором", status=403, reason="blocked")
    return await handler(request)


@web.middleware
async def compress_static(request: web.Request, handler):
    response = await handler(request)
    if '/static/' in request.path and request.path.endswith(('.js', '.css')):
        response.headers['Vary'] = 'Accept-Encoding'
        if response.status == 200 and 'Range' not in request.headers:
            # Прокси не сжимал JS/CSS: на мобильной сети уходили сотни килобайт.
            response.enable_compression()
    # Ответы API (неделя дневника — десятки килобайт) тоже сжимаем: JSON
    # идёт через туннель зеркала и мобильную сеть, а сжимается в разы.
    # Потоки (ndjson помощника, WebSocket) уже отправлены — их не трогаем.
    elif ('/api/' in request.path and type(response) is web.Response and not response.prepared
          and response.content_type == 'application/json'
          and isinstance(response.body, (bytes, bytearray)) and len(response.body) > 1024):
        response.headers['Vary'] = 'Accept-Encoding'
        response.enable_compression()
    return response


# Встраивать страницы можно только себе и веб-версии Telegram: чужой сайт не
# подложит экран PIN в невидимую рамку и не перехватит нажатия.
FRAME_ANCESTORS = "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
DISABLED_PERMISSIONS = "microphone=(), geolocation=(), payment=()"


def _secure(request: web.Request, headers) -> None:
    headers.setdefault('X-Content-Type-Options', 'nosniff')
    headers.setdefault('Referrer-Policy', 'no-referrer')
    headers.setdefault('Strict-Transport-Security', 'max-age=31536000')
    headers.setdefault('Permissions-Policy', f'camera=(), {DISABLED_PERMISSIONS}')
    if 'X-Frame-Options' not in headers:
        headers.setdefault('Content-Security-Policy', FRAME_ANCESTORS)
    # Личные данные и ключи входа не оседают в кэшах браузера и прокси.
    if '/api/' in request.path:
        headers.setdefault('Cache-Control', 'no-store')
        # Открытое приложение сверяет её со своей и после выкладки
        # перезапускается на новую версию (static/js/update.js).
        headers.setdefault('X-Netschool-Version', STATIC_VERSION)


@web.middleware
async def security_headers(request: web.Request, handler):
    """Защитные заголовки на всех ответах, в том числе на зеркале без nginx."""
    try:
        response = await handler(request)
    except web.HTTPException as error:
        _secure(request, error.headers)
        raise
    _secure(request, response.headers)
    return response


@web.middleware
async def alternate_cors(request: web.Request, handler):
    """Разрешить основному сайту обращаться к API через резервный адрес."""
    origin = request.headers.get("Origin", "")
    api_path = "/api/" in request.path
    session_bridge = request.path.endswith("/api/account/shared-session")
    methods = ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE") if api_path else ("GET", "HEAD")
    allowed = (request.host.split(":")[0] == "alt.sgoshka.ru"
               and origin == "https://sgoshka.ru"
               and (api_path or request.path.endswith("/sw.js")))
    if not allowed:
        return await handler(request)
    if request.method == "OPTIONS":
        response = web.Response(status=204)
        response.headers["Access-Control-Allow-Methods"] = ", ".join((*methods, "OPTIONS"))
        response.headers["Access-Control-Allow-Headers"] = (
            "Content-Type, X-Netschool-Client, X-Netschool-Token, "
            "X-Netschool-Unlock, X-Netschool-Tab, X-Telegram-Init-Data")
    elif request.method in methods:
        response = await handler(request)
    else:
        return await handler(request)
    response.headers["Access-Control-Allow-Origin"] = origin
    if session_bridge:
        response.headers["Access-Control-Allow-Credentials"] = "true"
    response.headers["Access-Control-Expose-Headers"] = "X-Netschool-Version, X-Netschool-Offline"
    vary = response.headers.get("Vary", "")
    response.headers["Vary"] = f"{vary}, Origin" if vary else "Origin"
    return response


def create_app(context: AppContext, bot=None) -> web.Application:
    """Собрать сервер: подприложение под префиксом плюс проверка живости."""
    # Неделя может состоять из семи фото: base64 в JSON заметно больше файлов.
    inner = web.Application(client_max_size=8 * 1024 * 1024, middlewares=[security_headers, alternate_cors, caldav.root_discovery, compress_static, public_api.readable_json, api.error_middleware, public_api.authenticate, api.auth_middleware, access_middleware, sync.sync_middleware])
    inner[CONTEXT] = context
    inner[BOT] = bot
    inner[live.HUB] = context.hub
    # Проверка оценок сообщает открытому приложению о новом сразу, по сокету.
    context.watchers.live = context.hub.publish_user
    async def stop_refreshes(app):
        context.status.close_listeners()
        await app[live.HUB].close()
        await context.stop_cache_refreshes()

    inner.on_shutdown.append(stop_refreshes)

    templates = aiohttp_jinja2.setup(
        inner,
        loader=jinja2.FileSystemLoader(TEMPLATES_DIR),
        autoescape=True,
    )

    if context.settings.caldav_enabled:
        from ..caldav.service import CaldavService
        context.caldav = CaldavService(context)
        async def calendar_lifecycle(app):
            context.caldav.start()
            yield
            await context.caldav.close()
        inner.cleanup_ctx.append(calendar_lifecycle)
    inner.add_routes(caldav.routes)
    inner.add_routes(public_api.routes)
    inner.add_routes(chatgpt_login.routes)
    inner.add_routes(mcp_oauth.routes)
    inner.add_routes(journal_mcp.routes)
    inner.add_routes(api.routes)
    inner.add_routes(lock.routes)
    inner.add_routes(live.routes)
    inner.add_routes(account.routes)
    inner.add_routes(admin.routes)
    inner[admin_users.CONFIRMATIONS] = {}
    inner.add_routes(admin_users.routes)
    inner.add_routes(app_icon.routes)
    inner[android_updates.POLICY_LOCK] = asyncio.Lock()
    inner.add_routes(android_updates.routes)
    inner.add_routes(devices.routes)
    inner.add_routes(passkeys.routes)
    inner.add_routes(bugreport.routes)
    inner.add_routes(assistant.routes)
    inner.add_routes(solver.routes)
    inner.add_routes(extras.routes)
    inner.add_routes(schedule_import.routes)
    inner.add_routes(moderation.routes)
    inner.add_routes(captcha_proxy.routes)
    inner.add_routes(status.routes)
    inner.add_routes(retro.routes)
    inner.add_routes(page_routes)
    inner.add_routes(app_icon.page_routes)
    inner.add_routes(retro.page_routes)
    # Те же файлы под путём с версией. Модули JS импортируют друг друга
    # относительными путями без ?v=, а Cloudflare навязывает браузеру кэш
    # на 4 часа поверх наших заголовков — после деплоя экраны оставались
    # старыми. С версией в пути каждый деплой даёт всем модулям новые адреса.
    inner.router.add_static(f"/static/v{STATIC_VERSION}", STATIC_DIR, name="static_versioned")
    # Открытая до обновления вкладка продолжает запрашивать ленивые модули
    # по прежнему хэшу. Без этого экран, который ещё не открывали, получает 404.
    async def old_versioned_static(request: web.Request) -> web.StreamResponse:
        relative = request.match_info["path"]
        target = (STATIC_DIR / relative).resolve()
        if not target.is_relative_to(STATIC_DIR.resolve()) or not target.is_file():
            raise web.HTTPNotFound()
        response = web.FileResponse(target)
        response.headers["Cache-Control"] = "no-cache"
        return response

    inner.router.add_get(r"/static/v{version:[0-9a-f]{12}}/{path:.*}", old_versioned_static)
    # Порядок важен: иначе /static перехватит и путь с версией.
    inner.router.add_static("/static", STATIC_DIR, name="static")
    inner.on_response_prepare.append(_revalidate_static)

    prefix = context.settings.web.miniapp_path.rstrip("/")
    not_found_template = templates.get_template("404.html")

    @web.middleware
    async def page_not_found(request: web.Request, handler):
        try:
            return await handler(request)
        except web.HTTPNotFound:
            path = request.path
            if prefix and path.startswith(f"{prefix}/"):
                path = path[len(prefix):]
            if (
                not isinstance(request.match_info.http_exception, web.HTTPNotFound)
                or request.method not in ("GET", "HEAD")
                or path.split("/", 2)[1] in {"api", "static", "caldav", ".well-known"}
                or request.headers.get("Sec-Fetch-Mode", "navigate") != "navigate"
                or "text/html" not in request.headers.get("Accept", "text/html")
            ):
                raise
            response = web.Response(
                text=not_found_template.render(base=prefix, version=STATIC_VERSION),
                content_type="text/html",
                status=404,
            )
            _secure(request, response.headers)
            return response

    if not prefix:
        # Приложение отдаётся с корня домена — вложенность не нужна.
        inner.middlewares.insert(0, _legacy_prefix_middleware)
        inner.middlewares.insert(1, page_not_found)
        inner.router.add_get(LEGACY_PREFIX, index)
        inner.router.add_get(LEGACY_PREFIX + "/", index)
        inner.router.add_get(LEGACY_PREFIX + "/sw.js", service_worker)
        inner.router.add_route("*", "/.well-known/caldav", caldav.discovery)
        inner.router.add_get("/.well-known/assetlinks.json", android_updates.asset_links)
        inner.router.add_get("/health", health)
        inner.router.add_get("/robots.txt", robots)
        inner.router.add_get("/sitemap.xml", sitemap)
        inner.router.add_get("/{name:google[0-9a-f]+\\.html}", google_verification)
        inner.router.add_get("/{name:yandex_[0-9a-f]+\\.html}", yandex_verification)
        return inner

    outer = web.Application(middlewares=[caldav.root_discovery, _make_redirect_middleware(prefix), page_not_found])
    outer[CONTEXT] = context
    outer.add_subapp(prefix, inner)

    # Проверка живости остаётся в корне: ею пользуются systemd и мониторинг,
    # которым незачем знать про префикс приложения.
    outer.router.add_route("*", "/.well-known/caldav", caldav.discovery)
    outer.router.add_get("/.well-known/assetlinks.json", android_updates.asset_links)
    outer.router.add_get("/health", health)
    outer.router.add_get("/robots.txt", robots)
    outer.router.add_get("/sitemap.xml", sitemap)
    outer.router.add_get("/{name:google[0-9a-f]+\\.html}", google_verification)
    outer.router.add_get("/{name:yandex_[0-9a-f]+\\.html}", yandex_verification)
    return outer


async def _revalidate_static(request: web.Request, response: web.StreamResponse) -> None:
    """Кэш статики.

    По пути с версией (/static/v<хэш>/) файл не меняется никогда: новая
    версия — новый адрес. Его можно хранить сколько угодно и не спрашивать
    сервер при каждом запуске — на мобильной сети эти перепроверки двух
    десятков модулей и были заметной частью пустого экрана.

    Без версии статику браузер обязан перепроверять: без заголовка WebView
    Telegram брал старые модули из своего кэша.
    """
    if "/static/" not in request.path:
        return
    response.headers["X-Netschool-Static-Version"] = STATIC_VERSION
    if f"/static/v{STATIC_VERSION}/" in request.path and response.status == 200:
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    else:
        response.headers["Cache-Control"] = "no-cache"


def _make_redirect_middleware(prefix: str):
    """Переадресация на приложение с корня и с префикса без слэша.

    Сделано middleware, а не маршрутом: `add_subapp` забирает себе весь
    путь, начинающийся с префикса, поэтому обычный маршрут на `/mini`
    до обработчика уже не доходит и отдаёт 404. А открывают ссылку люди
    именно так — без завершающего слэша.
    """

    @web.middleware
    async def redirect(request: web.Request, handler):
        if request.path in ("/", prefix):
            target = f"{prefix}/"
            # Токен и данные Telegram живут в query: потерять их при
            # переадресации означало бы «не удалось вас опознать».
            if request.query_string:
                target = f"{target}?{request.query_string}"
            raise web.HTTPFound(target)
        return await handler(request)

    return redirect


@web.middleware
async def _legacy_prefix_middleware(request: web.Request, handler):
    """Старые адреса `/mini/netschool/...` ведут на те же пути от корня.

    Service worker отдаётся на месте, а не переадресацией: браузер не
    обновляет его по редиректу, и вместе с ним отвалились бы push-подписки
    уже установленных приложений.
    """
    path = request.path
    if path != LEGACY_PREFIX and not path.startswith(LEGACY_PREFIX + "/"):
        return await handler(request)
    if path in (LEGACY_PREFIX, LEGACY_PREFIX + "/", LEGACY_PREFIX + "/sw.js") and request.method in ("GET", "HEAD"):
        # These routes preserve the old Home Screen navigation scope and run
        # through all ordinary page middleware.
        return await handler(request)
    target = path[len(LEGACY_PREFIX):] or "/"
    if request.query_string:
        target = f"{target}?{request.query_string}"
    # 307 сохраняет метод и тело: устаревший JS шлёт и POST-запросы к API.
    if request.method in ("GET", "HEAD"):
        raise web.HTTPFound(target)
    raise web.HTTPTemporaryRedirect(target)


async def health(request: web.Request) -> web.Response:
    context: AppContext = request.app[CONTEXT]
    return web.json_response(
        {
            "ok": True,
            "watchers": len(context.watchers.running),
            "sessions": len(context.pool._entries),
        }
    )


def _site_url(request: web.Request) -> str:
    """Главная страница на основном домене — её и показываем поисковикам.

    Зеркала (ns, ns2, netschool, yavds) отдают ту же страницу, и без явного
    адреса поиск счёл бы их дублями или выбрал бы любое из них.
    """
    return f"{request.app[CONTEXT].settings.web.miniapp_url}/"


async def robots(request: web.Request) -> web.Response:
    """В поиск попадают только главная, демо, статус серверов и политика.

    Остальное — личные страницы и API; адреса с токеном (`/?token=…`)
    правило `/$` не пропускает. Статику и настройки входа поисковик
    должен получить: лендинг рисует скрипт.
    """
    base = _base(request)
    lines = [
        "User-agent: *",
        f"Allow: {base}/$",
        f"Allow: {base}/demo$",
        f"Allow: {base}/status$",
        f"Allow: {base}/privacy$",
        f"Allow: {base}/status/data",
        f"Allow: {base}/status/region/",
        f"Allow: {base}/static/",
        f"Allow: {base}/api/account/config$",
        "Disallow: /",
        "",
        f"Sitemap: {request.app[CONTEXT].settings.web.public_url}/sitemap.xml",
    ]
    return web.Response(text="\n".join(lines) + "\n")


async def sitemap(request: web.Request) -> web.Response:
    url = _site_url(request)
    region_urls = "".join(
        f"  <url><loc>{url}status/region/{status.region_slug(target.host)}</loc></url>\n"
        for target in status.regional_targets(request)
    )
    body = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"  <url><loc>{url}</loc></url>\n"
        f"  <url><loc>{url}demo</loc></url>\n"
        f"  <url><loc>{url}status</loc></url>\n"
        f"  <url><loc>{url}privacy</loc></url>\n"
        f"{region_urls}"
        "</urlset>\n"
    )
    return web.Response(text=body, content_type="application/xml")


# Файлы подтверждения прав на сайт в Google Search Console. Их нельзя
# удалять: без файла Google снимает подтверждение.
GOOGLE_VERIFICATIONS = frozenset({"googled7947c6e3217a546.html"})


async def google_verification(request: web.Request) -> web.Response:
    name = request.match_info["name"]
    if name not in GOOGLE_VERIFICATIONS:
        raise web.HTTPNotFound()
    return web.Response(text=f"google-site-verification: {name}", content_type="text/html")


# То же для Яндекс Вебмастера.
YANDEX_VERIFICATIONS = frozenset({"yandex_08b9430a7e269f67.html", "yandex_cb3c3e55bc7efa33.html"})


async def yandex_verification(request: web.Request) -> web.Response:
    name = request.match_info["name"]
    if name not in YANDEX_VERIFICATIONS:
        raise web.HTTPNotFound()
    code = name.removeprefix("yandex_").removesuffix(".html")
    return web.Response(
        text=f'<html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"></head>'
             f"<body>Verification: {code}</body></html>",
        content_type="text/html",
    )


def _moved_to(request: web.Request) -> str:
    """Основной адрес, если страницу открыли на прежнем домене, иначе пусто.

    На прежних адресах (ns.ikrya.ru и другие) приложение работает для уже
    установленных копий, а плашка зовёт их на новый домен.
    """
    public = request.app[CONTEXT].settings.web.public_url
    current = request.host.split(":")[0].lower()
    if current == "alt.sgoshka.ru":
        return ""
    if current in ("localhost", "127.0.0.1", "[::1]") or current.endswith((".localhost", ".test")):
        return ""
    return public if current != public.split("//")[-1].lower() else ""


def _base(request: web.Request) -> str:
    """Префикс, под которым смонтировано приложение.

    Берётся из настроек, а не из request.path: ссылки в шаблоне должны
    указывать на префикс независимо от того, каким маршрутом пришёл запрос.
    """
    return request.app[CONTEXT].settings.web.miniapp_path.rstrip("/")


# Превью ссылок в мессенджерах загружают страницу сами — одноразовую ссылку
# с экрана «Добавить устройство» это погасило бы раньше, чем её откроет человек.
LINK_PREVIEWS = re.compile(
    r"TelegramBot|Twitterbot|facebookexternalhit|WhatsApp|vkShare|Slackbot|Discordbot|SkypeUriPreview"
    r"|Viber|LinkedInBot|Googlebot|bingbot|YandexBot|Applebot|redditbot|curl/|python-|Go-http-client",
    re.IGNORECASE,
)


@page_routes.get("/")
async def index(request: web.Request) -> web.Response:
    """Страница приложения.

    Открывается двумя путями: кнопкой Telegram Mini App (тогда личность
    подтверждается подписанной initData уже в браузере) и по постоянной
    ссылке с токеном (для установленного на домашний экран приложения).
    Здесь достаточно отдать каркас — данные страница запрашивает сама,
    и там же происходит настоящая проверка доступа.
    """
    # The browser can distinguish a normal tab from an installed PWA in moved.js.
    # A server redirect here would leave the old icon's origin and its cookies.
    context: AppContext = request.app[CONTEXT]
    page_path = (LEGACY_PREFIX + "/" if request.path in (LEGACY_PREFIX, LEGACY_PREFIX + "/")
                 else f"{_base(request)}/")
    # Иконка на экране «Домой», первый запуск: код из start_url меняется на
    # свой токен устройства в cookie, и иконка открывает чистый адрес.
    if (icon := request.query.get("icon")) and (telegram_id := await context.miniapp.use_icon_code(icon)):
        # #own — токен уже свой, заводить его заново незачем (boot.js, ownToken).
        marker = request.query.get("app_icon", "")
        suffix = f"?app_icon={marker}" if re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", marker) else ""
        response = web.HTTPFound(f"{page_path}{suffix}#own")
        _set_token_cookie(request, response, await context.miniapp.issue_token(telegram_id, device=True, method="icon"))
        raise response
    # Ссылка установки прежнего /app_install (новых не выдаём, старые живут
    # до суток): адрес с кодом не меняем — из
    # встроенного браузера Telegram его ещё откроют «в Safari», и там код
    # тоже должен сработать (сутки, каждый раз свой токен устройства).
    entered = ""
    if (enter := request.query.get("enter")) and (telegram_id := await context.miniapp.use_enter_code(enter)):
        current = await context.miniapp.resolve_token(browser_token(request))
        if current == telegram_id and await context.miniapp.is_device_token(browser_token(request)):
            entered = browser_token(request)  # обновили страницу — токен уже есть
        else:
            entered = await context.miniapp.issue_token(telegram_id, device=True, method="install")
    # Ссылка с экрана «Добавить устройство»: открывается один раз — токен
    # уходит в cookie, а адрес сразу чистый. Погасший код в адресе (обновили
    # страницу, добавили на экран «Домой») больше нигде не остаётся.
    if (
        (device_code := request.query.get("device"))
        and request.method == "GET"
        and not LINK_PREVIEWS.search(request.headers.get("User-Agent", ""))
    ):
        if request.query.get("reinstall") == "1":
            return await _reinstall_icon(request, context, device_code)
        response = web.HTTPFound(page_path + ("?install=1" if request.query.get("install") == "1" else ""))
        if issued := await context.miniapp.use_device_code(device_code):
            # Прежний токен этого браузера (уже входили здесь) заменяется новым.
            await context.miniapp.revoke_device_token(browser_token(request))
            await devices.touch(request, issued)
            _set_token_cookie(request, response, issued)
        raise response
    # Ссылка с токеном важнее cookie, но отозванный токен в ссылке (старая
    # иконка на домашнем экране после «Выйти») не мешает войти по cookie.
    token, user = "", None
    linked = request.query.get("token")
    stored = browser_token(request)
    # A legacy start_url may contain the account-wide token forever. Prefer
    # a device session for this same account so each launch keeps its own login.
    if linked and stored and linked != stored and not entered:
        linked_owner = await context.miniapp.resolve_token(linked)
        stored_owner = await context.miniapp.resolve_token(stored)
        if (linked_owner is not None and linked_owner == stored_owner
                and not await context.miniapp.is_device_token(linked)
                and await context.miniapp.is_device_token(stored)):
            linked = None
    for candidate in (entered, linked, stored):
        candidate = (candidate or "").strip()
        if candidate and (telegram_id := await context.miniapp.resolve_token(candidate)):
            token, user = candidate, await context.users.get(telegram_id)
            break

    protected = bool(user and await lock.enabled(context.db, user.telegram_id))
    response = aiohttp_jinja2.render_template(
        "app.html",
        request,
        {
            "base": _base(request),
            "version": STATIC_VERSION,
            "app_version": __version__,
            "modules": JS_MODULES,
            "chatgpt_consent": chatgpt_login.pending(request),
            "chatgpt_permissions": chatgpt_login.PERMISSIONS,
            "chatgpt_default_permissions": chatgpt_login.DEFAULT_PERMISSIONS,
            "chatgpt_account": (user.student_name or user.display_name) if user and not protected else "",
            "app_modules": APP_MODULES,
            "boot_modules": BOOT_MODULES,
            "token": token,
            "student": user.student_name if user and not protected else "",
            "school": user.school.name if user and not protected else "",
            "push_enabled": context.settings.push.configured,
            "push_key": context.settings.push.public_key if context.settings.push.configured else "",
            "assistant": context.settings.assistant.enabled,
            "attachment_hosts": context.settings.web.attachment_hosts,
            "site_url": _site_url(request),
            "moved_to": _moved_to(request),
            "icon_192": await app_icon.icon_url(context, _base(request), user.telegram_id, 192) if user else "",
            "icon_180": await app_icon.icon_url(context, _base(request), user.telegram_id, 180) if user else "",
        },
    )
    response.headers["Permissions-Policy"] = f"camera=(self), {DISABLED_PERMISSIONS}"
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Netschool-Version"] = STATIC_VERSION
    # В поиск — только чистая главная: адрес с токеном или кодом входа
    # (а его могли где-то опубликовать) не индексируется.
    if token or request.query_string:
        response.headers["X-Robots-Tag"] = "noindex"
    if not token and browser_token(request):
        clear_browser_token(response)
    if token:
        _set_token_cookie(request, response, token)
    return response


async def _reinstall_icon(request: web.Request, context: AppContext, code: str) -> web.Response:
    """Вход из отозванной иконки в Safari с сохранением действующего сеанса."""
    base = _base(request)
    owner = await context.miniapp.device_code_owner(code)
    current = browser_token(request)
    current_owner = await context.miniapp.resolve_token(current)
    shared_host = request.host.split(":")[0] in account.SHARED_HOSTS
    if shared_host:
        shared = shared_token(request)
        if shared_owner := await context.miniapp.resolve_token(shared):
            # Как при обычном открытии сайта в Safari: общий вход между
            # основным и резервным адресом имеет приоритет.
            current, current_owner = shared, shared_owner

    def page(*, expired: bool) -> web.Response:
        response = aiohttp_jinja2.render_template("reinstall_icon.html", request, {
            "base": base,
            "expired": expired,
            "code": code,
        })
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Robots-Tag"] = "noindex"
        return response

    if owner is None:
        return page(expired=True)
    if current_owner is not None and current_owner != owner and request.query.get("switch") != "1":
        return page(expired=False)

    issued = await context.miniapp.use_device_code(code, current_token=current)
    if not issued:
        return page(expired=True)
    await devices.touch(request, issued)
    response = web.HTTPFound(f"{base}/?install=1", headers={"Cache-Control": "no-store"})
    _set_token_cookie(request, response, issued)
    if shared_host:
        # Иначе загрузка главной страницы могла восстановить вход на другом
        # домене из старой общей cookie и показать чужой дневник.
        response.set_cookie(account.SHARED_COOKIE, issued, domain="sgoshka.ru",
                            max_age=365 * 24 * 3600, httponly=True, samesite="Lax", secure=True)
    return response


def _set_token_cookie(request: web.Request, response: web.StreamResponse, token: str) -> None:
    set_browser_token(request, response, token)


@page_routes.get("/attachment/{attachment_id:\\d+}")
async def attachment_page(request: web.Request) -> web.Response:
    """Страница ожидания вложения: сервер школы бывает перегружен, и прямая
    ссылка на файл минутами держала пустую вкладку. Здесь — анимация,
    прогресс, понятная ошибка и «Повторить». Файл качает сам скрипт страницы
    с тем же билетом; данных пользователя в странице нет."""
    response = aiohttp_jinja2.render_template(
        "attachment.html", request, {
            "name": request.query.get("name", "")[:200],
            "waiting": "Скачиваем файл из «Сетевого города»",
        })
    response.headers["Cache-Control"] = "no-store"
    return response


EXPORT_NAMES = {
    "grades": "Оценки", "subjects": "Сводка по предметам", "dynamics": "Динамика оценок",
    "tests": "Контрольные", "absences": "Пропуски", "homework": "Задания", "lessons": "Уроки",
    "schedule": "Расписание",
}


@page_routes.get("/export/{scope:(period|year)}")
async def export_page(request: web.Request) -> web.Response:
    """Отчёты в Excel — та же страница ожидания, что у вложений: книга за год
    собирается до минуты, а потом открывается просмотром или скачивается."""
    response = aiohttp_jinja2.render_template(
        "attachment.html", request, {
            "name": f"{EXPORT_NAMES.get(request.query.get('report', ''), 'Оценки')} за "
                    + ("год" if request.match_info["scope"] == "year" else "период"),
            "waiting": "Собираем отчёт — за год это может занять до минуты",
        })
    response.headers["Cache-Control"] = "no-store"
    return response


@page_routes.get("/privacy")
async def privacy(request: web.Request) -> web.Response:
    """Политика конфиденциальности: ссылка с главной и со статуса, есть в sitemap."""
    from email.utils import parseaddr

    context: AppContext = request.app[CONTEXT]
    response = aiohttp_jinja2.render_template(
        "privacy.html",
        request,
        {
            "base": _base(request),
            "app_version": __version__,
            "canonical": f"{_site_url(request)}privacy",
            "host": context.settings.web.public_url.split("//")[-1],
            "contact_email": parseaddr(context.settings.mail.sender)[1],
            "bot_username": await account.bot_username(request),
        },
    )
    response.headers["Cache-Control"] = "no-cache"
    return response


@page_routes.get("/demo")
async def demo(request: web.Request) -> web.Response:
    """Демо на выдуманных данных: страница та же, данные генерирует браузер."""
    return aiohttp_jinja2.render_template(
        "app.html",
        request,
        {
            "base": _base(request),
            "version": STATIC_VERSION,
            "app_version": __version__,
            "modules": JS_MODULES,
            "app_modules": APP_MODULES,
            "boot_modules": BOOT_MODULES,
            "token": "",
            "student": "Пятёркин Отличник",
            "school": "Демо-школа",
            "push_enabled": False,
            "assistant": False,
            "demo": True,
            "moved_to": _moved_to(request),
        },
    )


@page_routes.get("/captcha-frame")
async def captcha_frame(request: web.Request) -> web.Response:
    """Рамка с KryaCaptcha для отчёта об ошибке — см. templates/captcha.html.

    Скрипт, стили и API капчи идут через /captcha-proxy на этом же домене.
    """
    settings = request.app[CONTEXT].settings.web
    if not settings.captcha_url:
        raise web.HTTPNotFound()
    response = aiohttp_jinja2.render_template(
        "captcha.html",
        request,
        {"base": _base(request), "rounds": settings.captcha_rounds},
    )
    # Встраивать рамку можно только в своё же приложение.
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Cache-Control"] = "no-store"
    return response


@page_routes.get("/manifest.webmanifest")
async def manifest(request: web.Request) -> web.Response:
    context: AppContext = request.app[CONTEXT]
    token = (request.query.get("token") or "").strip()
    base = _base(request)
    user = None
    if telegram_id := await context.miniapp.resolve_token(token):
        user = await context.users.get(telegram_id)

    start_url = f"{base}/"
    if user and await context.miniapp.is_device_token(token):
        start_url = f"{base}/?icon={await context.miniapp.icon_code(user.telegram_id, token)}"
    elif token:
        start_url = f"{base}/?token={token}"
    if user:
        marker = await app_icon.AppIconRepository(context.db).active_token(user.telegram_id) or "standard"
        # Метка установки отличает стандартную иконку от пользовательской.
        start_url += ("&" if "?" in start_url else "?") + f"app_icon={marker}"
    payload = {
        # Одно имя для всех: Android подписывает иконку то short_name, то name,
        # и с названием школы в name у части пользователей под иконкой была школа.
        "name": "СГОшка",
        "short_name": "СГОшка",
        "description": "СГОшка: дневник, оценки и домашние задания",
        # start_url с токеном: иначе установленное приложение открывалось бы
        # на странице «не удалось вас опознать». Вошли на этом устройстве
        # (ссылка установки, бот, почта) — вместо токена одноразовый код:
        # первый запуск иконки меняет его на свой токен, и через «Поделиться»
        # иконки уходит адрес, который уже ничего не открывает.
        "start_url": start_url,
        "scope": f"{base}/",
        "display": "standalone",
        "orientation": "portrait",
        "background_color": "#0d1117",
        "theme_color": "#0d1117",
        "lang": "ru",
        # Своя иконка — только одобренная владельцем (app_icon.py).
        "icons": [
            {
                "src": await app_icon.icon_url(context, base, user.telegram_id, size) if user else f"{base}/static/icon-{size}.png",
                "sizes": f"{size}x{size}",
                "type": "image/png",
                "purpose": "any maskable",
            }
            for size in (192, 512)
        ],
    }
    return web.json_response(payload, content_type="application/manifest+json", headers={"Cache-Control": "no-store"})


@page_routes.get("/time")
async def server_time(request: web.Request) -> web.Response:
    # Часы телефонов расходятся на десятки секунд, и таймер урока на двух
    # телефонах показывал разное. Он сверяется с этими часами. Путь вне
    # /api/: без входа и мимо service worker — копия времени не нужна.
    # Часы самого сервера тоже спешили, поэтому время — с поправкой по NTP.
    now, synced = clock.now()
    return web.json_response({"now": now, "synced": synced}, headers={"Cache-Control": "no-store"})


@page_routes.get("/sw.js")
async def service_worker(request: web.Request) -> web.Response:
    # Change the worker on every static release. An old cached shell can then
    # recover even when its boot module cannot import the new module graph.
    script = (STATIC_DIR / "sw.js").read_text(encoding="utf-8")
    return web.Response(
        text=f'"use strict";\nself.NETSCHOOL_STATIC_VERSION = "{STATIC_VERSION}";\n' + script,
        headers={
            "Content-Type": "application/javascript; charset=utf-8",
            "Service-Worker-Allowed": _base(request) + "/",
            "Cache-Control": "no-cache, no-store",
            "X-Netschool-Version": STATIC_VERSION,
        },
    )


async def start_web(context: AppContext, bot=None) -> None:
    """Запустить сервер и держать его до отмены задачи."""
    settings = context.settings.web
    runner = web.AppRunner(create_app(context, bot), access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, settings.host, settings.port)
    await site.start()
    logger.info(
        "Мини-приложение слушает %s:%s (%s)", settings.host, settings.port, settings.miniapp_url
    )
    try:
        while True:
            # «Завершать неактивные сеансы» (экран «Устройства»): раз в час.
            try:
                if ended := await context.miniapp.end_inactive_sessions():
                    logger.info("Завершено неактивных сеансов: %s", ended)
            except Exception:
                logger.exception("Не удалось завершить неактивные сеансы")
            await asyncio.sleep(3600)
    finally:
        await runner.cleanup()
