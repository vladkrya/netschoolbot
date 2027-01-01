"""Страница статуса «Сетевого города» — открыта всем, без входа.

Пути без `/api/`: иначе запрос ушёл бы в проверку входа (api.auth_middleware).
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone

import aiohttp_jinja2
from aiohttp import web

from .. import __version__
from ..status.service import REPORT_KINDS
from .api import CONTEXT

routes = web.RouteTableDef()
logger = logging.getLogger(__name__)

REGION_SLUGS = {
    "netschool.edu22.info": "altai-krai", "region.obramur.ru": "amur",
    "sgo.volganet.ru": "volgograd", "region.zabedu.ru": "zabaikalie",
    "edu.admoblkaluga.ru": "kaluga", "school.sgo41.ru": "kamchatka",
    "netschool.eduportal44.ru": "kostroma", "sgo.rso23.ru": "krasnodar",
    "e-school.obr.lenreg.ru": "leningrad", "sgo.prim-edu.ru": "primorye",
    "sgo.altaiobr04.ru": "altai", "deti.obr03.ru": "buryatia",
    "sgo.edu-ri.ru": "ingushetia", "giseo.rkomi.ru": "komi",
    "sgo.mari-el.gov.ru": "mari-el", "sgo.e-mordovia.ru": "mordovia",
    "sgo.e-yakutia.ru": "yakutia", "e-school.ryazan.gov.ru": "ryazan",
    "asurso.ru": "samara", "netcity.admsakhalin.ru": "sakhalin",
    "sgo.tvobr.ru": "tver", "sgo.tomedu.ru": "tomsk",
    "sgo.cit73.ru": "ulyanovsk", "sgo.edu-74.ru": "chelyabinsk",
    "journal.nschg.ru": "chernogolovka", "net-school.cap.ru": "chuvashia",
    "sgo.yanao.ru": "yanao",
}


def region_slug(host: str) -> str:
    return REGION_SLUGS.get(host, host)


def regional_targets(request: web.Request):
    return [target for target in _service(request).targets() if target.region]


def region_status(host: dict, now: float) -> str:
    """Те же условия доступности, что в status/availability.js."""
    check = host.get("latest_check")
    at = (check or {}).get("checked_at") or host.get("checked_at")
    mobile = check.get("mobile") if check else host.get("mobile")
    if host["state"] == "blocked" and mobile is not True:
        return "Недоступен с наших серверов"
    if not at or now - at > 180:
        return "Проверяем"
    web_ok = check.get("ok") if check else (
        True if host.get("web_state") in ("up", "slow") else False if host.get("error") else None
    )
    if web_ok is False and (mobile is False or not host.get("in_app")):
        return "Сервер недоступен"
    if host.get("diary_issues"):
        return "Проблемы с дневниками"
    if web_ok is True:
        return "Веб работает" if host.get("in_app") and mobile is False else "Работает"
    if mobile is True:
        return "Мобильное API работает"
    return "Проверяем"


def time_label(timestamp: float | None) -> str:
    return datetime.fromtimestamp(timestamp, timezone.utc).strftime("%d.%m.%Y %H:%M UTC") if timestamp else "—"


def _service(request: web.Request):
    return request.app[CONTEXT].status


@routes.get("/status")
async def status_page(request: web.Request) -> web.Response:
    from .server import STATIC_VERSION, _base, _site_url

    slug = request.match_info.get("slug")
    targets = regional_targets(request)
    target = next((t for t in targets if region_slug(t.host) == slug), None)
    if slug and target is None:
        raise web.HTTPNotFound()
    canonical = f"{_site_url(request)}status" + (f"/region/{slug}" if slug else "")
    region = target.region if target else ""
    title = f"Сетевой город не работает? {'Сбои сегодня — ' + region if region else 'СГО: сбои и статус сегодня'}"
    description = (f"Сетевой город (СГО) — {region}. " if region else "Не работает Сетевой город (СГО, NetSchool) сегодня? ") + (
        "Проверьте доступность серверов электронного дневника, историю сбоев, ошибки входа и жалобы пользователей. Неофициальный сервис."
    )
    snapshot = None
    try:
        snapshot = await asyncio.wait_for(_service(request).summary(), timeout=5)
    except Exception:
        logger.exception("Не удалось собрать HTML-сводку статуса")
    hosts = []
    if snapshot:
        for host in snapshot["hosts"]:
            if target and host["host"] != target.host:
                continue
            hosts.append({**host, "label": region_status(host, snapshot["generated_at"]),
                          "slug": region_slug(host["host"]), "checked": time_label(host.get("checked_at")),
                          "last_ok": time_label(host.get("last_ok_at"))})
    down = sum(h["label"] == "Сервер недоступен" for h in hosts)
    issues = sum(h["label"] == "Проблемы с дневниками" for h in hosts)
    checked = sum(h["label"] not in ("Проверяем", "Недоступен с наших серверов") for h in hosts)
    schema = {"@context": "https://schema.org", "@graph": [
        {"@type": "WebPage", "name": title, "url": canonical, "description": description, "inLanguage": "ru"},
        {"@type": "Dataset", "name": "Мониторинг доступности Сетевого города" + (f" — {region}" if region else ""),
         "description": description, "url": canonical, "inLanguage": "ru",
         "creator": {"@type": "Organization", "name": "СГОшка", "url": _site_url(request)},
         "variableMeasured": ["Доступность серверов", "Жалобы пользователей", "История сбоев"]},
    ]}
    theme = request.query.get("theme", "")
    response = aiohttp_jinja2.render_template(
        "status.html", request,
        {"base": _base(request), "version": STATIC_VERSION, "app_version": __version__,
         "embed": request.query.get("embed") == "1", "theme": theme if theme in ("light", "dark") else "",
         "canonical": canonical, "title": title, "description": description, "schema": schema,
         "region": region, "region_host": target.host if target else "", "hosts": hosts,
         "region_url": target.url if target else "", "region_snapshot": hosts[0] if target and hosts else {},
         "report_kinds": REPORT_KINDS,
         "regions": [(region_slug(t.host), t.region, t.host) for t in targets],
         "updated": time_label(snapshot["generated_at"]) if snapshot else "—",
         "down": down, "issues": issues, "checked": checked},
    )
    response.headers["Cache-Control"] = "no-cache"
    return response


routes.get("/status/region/{slug}")(status_page)


@routes.get("/status/")
async def status_slash(request: web.Request) -> web.Response:
    from .server import _base

    raise web.HTTPFound(f"{_base(request)}/status")


@routes.get("/status/data")
async def status_data(request: web.Request) -> web.Response:
    data = await _service(request).summary(request.query.get("range", "24h"))
    return web.json_response(data, headers={"Cache-Control": "no-cache"})


@routes.post("/status/report")
async def status_report(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        body = None
    if not isinstance(body, dict):
        return web.json_response({"ok": False, "error": "Не удалось прочитать жалобу"}, status=400)
    # Поле-ловушка: человек его не видит и не заполняет.
    if body.get("website"):
        return web.json_response({"ok": True})
    ip = request.headers.get("X-Real-IP") or request.remote or "?"
    refused = await _service(request).report(
        str(body.get("host") or ""), str(body.get("kind") or ""), str(body.get("comment") or ""), ip)
    if refused:
        return web.json_response({"ok": False, "error": refused}, status=400)
    return web.json_response({"ok": True})


@routes.get("/status/ws")
async def status_socket(request: web.Request) -> web.WebSocketResponse:
    """Только публичный сигнал об изменении; снимок клиент читает по HTTP."""
    service = _service(request)
    socket = web.WebSocketResponse(heartbeat=25, max_msg_size=1024)
    await socket.prepare(request)
    queue = service.subscribe()

    async def publish() -> None:
        while True:
            revision = await queue.get()
            if revision is None:
                return
            await socket.send_json({"t": "status", "revision": revision})

    async def receive() -> None:
        async for _message in socket:
            pass

    tasks = [asyncio.create_task(publish()), asyncio.create_task(receive())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    except (ConnectionError, RuntimeError):
        pass
    finally:
        service.unsubscribe(queue)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await socket.close()
    return socket


# ───────────────────────── из приложения (со входом) ─────────────────────────


async def _school_url(request: web.Request) -> tuple[int, str]:
    """Кому сообщать и о каком сервере: о школе открытого дневника — своего
    или того, что приглашённый смотрит."""
    from . import viewing
    from .api import context, current_user

    app, user = context(request), current_user(request)
    owner = await viewing.target(app, user)
    return user.telegram_id, (owner or user).school.url


@routes.get("/api/sgo/server")
async def sgo_server(request: web.Request) -> web.Response:
    """Что с сервером «Сетевого города» школы — приложение спрашивает,
    когда дневник грузится долго или школа не ответила."""
    from .api import context, json_error

    telegram_id, url = await _school_url(request)
    if not url:
        return json_error("Школа не выбрана")
    data = await context(request).sgo_alerts.info(telegram_id, url)
    return web.json_response({"ok": True, "data": data})


@routes.post("/api/sgo/notify")
async def sgo_notify(request: web.Request) -> web.Response:
    """Подписка: «сообщить, когда заработает» (up) или «об обновлениях» (updates)."""
    from ..status.alerts import KINDS
    from .api import context, json_error

    try:
        body = await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        body = None
    if not isinstance(body, dict) or body.get("kind") not in KINDS:
        return json_error("Некорректный запрос")
    telegram_id, url = await _school_url(request)
    if not url:
        return json_error("Школа не выбрана")
    data = await context(request).sgo_alerts.subscribe(telegram_id, url, body["kind"], bool(body.get("on", True)))
    return web.json_response({"ok": True, "data": data})
