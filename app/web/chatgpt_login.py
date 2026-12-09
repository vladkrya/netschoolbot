"""Подключение приватного плагина ChatGPT к аккаунту СГОшки."""
from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
import time
from urllib.parse import urlencode

import aiohttp_jinja2
from aiohttp import web

from ..access import blocked
from .api.base import context, current_user, json_error
from .public_api import digest, issue_token, token_expiry

SITE = "https://sgoshka-school-journal.beadedgazelle2.chatgpt.site"
HOSTS = {"sgoshka.ru", "alt.sgoshka.ru"}
COOKIE = "__Host-ns-chatgpt"
PART = re.compile(r"[A-Za-z0-9_-]{43}")
PERMISSIONS = {
    "diary": ("Дневник и расписание", "Уроки, время занятий и задания в дневнике"),
    "marks": ("Оценки", "Текущие и итоговые оценки, средние баллы"),
    "homework": ("Домашние задания", "Список заданий и отметки о выполнении"),
    "profile": ("Профиль и ученики", "Имя, школа и выбор ученика в чате"),
    "history": ("История оценок", "Изменения и удаление оценок"),
    "school": ("Школьные сведения", "Объявления, звонки и каникулы"),
}
DEFAULT_PERMISSIONS = {"diary", "marks", "homework", "profile"}
routes = web.RouteTableDef()


def pending(request):
    value = request.cookies.get(COOKIE, "")
    fields = value.split(".")
    if request.host in HOSTS and len(fields) == 2 and all(PART.fullmatch(field) for field in fields):
        return fields
    return None


def callback(**params):
    return SITE + "/oauth/callback?" + urlencode(params)


@routes.head("/connect/chatgpt")
async def available(request):
    if request.host not in HOSTS:
        raise web.HTTPNotFound()
    return web.Response(status=204, headers={"Cache-Control": "no-store"})


def connection_page(request, title, description, url, action):
    response = aiohttp_jinja2.render_template("chatgpt_result.html", request, {
        "title": title, "description": description, "url": url, "action": action,
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@routes.get("/connect/chatgpt/result")
async def result(request):
    if request.host not in HOSTS:
        raise web.HTTPNotFound()
    outcomes = {
        "connected": ("Журнал подключён", "Теперь ChatGPT сможет читать данные, которые вы разрешили.", "https://chatgpt.com/", "Открыть ChatGPT"),
        "cancelled": ("Доступ не выдан", "Вы отменили подключение журнала.", "/connect/chatgpt", "К подключению"),
        "limit": ("Достигнут лимит токенов", "Отзовите один токен в настройках API и повторите подключение.", "/connect/chatgpt", "Повторить подключение"),
        "expired": ("Запрос подключения истёк", "Откройте плагин и начните вход заново.", "/connect/chatgpt", "Повторить подключение"),
        "failed": ("Журнал не подключился", "СГОшка не смогла завершить подключение к ChatGPT. Попробуйте ещё раз.", "/connect/chatgpt", "Повторить подключение"),
    }
    return connection_page(request, *outcomes.get(request.query.get("status"), outcomes["failed"]))


@routes.get("/connect/chatgpt", allow_head=False)
async def begin(request):
    state = request.query.get("state", "")
    challenge = request.query.get("code_challenge", "")
    if request.host not in HOSTS:
        raise web.HTTPNotFound()
    if "state" not in request.query and "code_challenge" not in request.query:
        via = "alt" if request.host == "alt.sgoshka.ru" else "main"
        return connection_page(
            request, "Журнал для ChatGPT",
            "Подключите журнал СГОшки к ChatGPT. Вы сами выберете, что можно читать и как долго.",
            f"{SITE}/connect?via={via}", "Подключить журнал",
        )
    if not PART.fullmatch(state) or not PART.fullmatch(challenge):
        raise web.HTTPBadRequest(text="Откройте подключение из плагина «СГОшка».")
    response = web.HTTPSeeOther("/", headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    response.set_cookie(COOKIE, f"{state}.{challenge}", secure=True, httponly=True, samesite="Lax",
                        max_age=900, path="/")
    raise response


@routes.post("/api/account/chatgpt/consent")
async def consent(request):
    flow = pending(request)
    if flow is None or request.headers.get("Origin") != f"https://{request.host}":
        return json_error("Откройте подключение заново из плагина «СГОшка».", status=403)
    body = await read_object(request)
    approved = body.get("approve")
    if type(approved) is not bool:
        return json_error("Выберите, разрешить ли доступ.")
    state, challenge = flow
    if approved:
        app, user = context(request), current_user(request)
        permissions = body.get("permissions")
        if (not isinstance(permissions, list) or not permissions
                or any(not isinstance(key, str) or key not in PERMISSIONS for key in permissions)):
            return json_error("Выберите хотя бы одно доступное право.")
        if "days" not in body and "expires_on" not in body:
            return json_error("Выберите срок доступа.")
        now = int(time.time())
        try:
            expires = token_expiry(body, user.tz, now)
        except (ValueError, TypeError, OverflowError):
            return json_error("Выберите срок доступа или укажите действительную дату окончания.")
        code = secrets.token_urlsafe(32)
        async with app.db.transaction() as db:
            await db.execute("DELETE FROM chatgpt_grants WHERE expires_at <= ?", (now - 900,))
            async with db.execute(
                "INSERT INTO chatgpt_grants (code_hash, state, challenge, owner_id, expires_at, permissions, token_expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(state) DO NOTHING",
                (digest(code), state, challenge, user.telegram_id, now + 120, json.dumps(sorted(set(permissions))), expires),
            ) as cursor:
                if cursor.rowcount != 1:
                    return json_error("Это подключение уже подтверждено. Начните вход заново.", status=409)
        url = callback(state=state, code=code, via=request.host)
    else:
        url = callback(state=state, error="access_denied", via=request.host)
    response = web.json_response({"ok": True, "data": {"url": url}}, headers={"Cache-Control": "no-store"})
    response.set_cookie(COOKIE, "", max_age=0, secure=True, httponly=True, samesite="Lax", path="/")
    return response


async def read_object(request):
    try:
        body = await request.json()
    except (ValueError, UnicodeError):
        return {}
    return body if isinstance(body, dict) else {}


@routes.post("/connect/chatgpt/token")
async def exchange(request):
    if request.host not in HOSTS or request.content_type != "application/json":
        return json_error("Недопустимый запрос.")
    body = await read_object(request)
    code, verifier = body.get("code"), body.get("code_verifier")
    if not all(isinstance(value, str) and PART.fullmatch(value) for value in (code, verifier)):
        return json_error("Недопустимый код подключения.")
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    now = int(time.time())
    app = context(request)
    key = digest(code), challenge, now
    grant = await app.db.fetch_one(
        "SELECT owner_id FROM chatgpt_grants WHERE code_hash = ? AND challenge = ? AND expires_at > ? AND used = 0", key,
    )
    if grant is None:
        return json_error("Код подключения истёк или уже использован.", status=401)
    owner = grant["owner_id"]
    number = await app.accounts.number(owner)
    if number is None or await blocked(app, owner):
        return json_error("Подключение недоступно для этого аккаунта.", status=403)
    async with app.db.transaction() as db:
        async with db.execute(
            "UPDATE chatgpt_grants SET used = 1 WHERE code_hash = ? AND challenge = ? AND expires_at > ? AND used = 0 RETURNING permissions, token_expires_at", key,
        ) as cursor:
            approved = await cursor.fetchone()
        if approved is None:
            return json_error("Код подключения истёк или уже использован.", status=401)
        if approved["permissions"] is None:
            return json_error("Подтвердите новый запрос, чтобы выбрать срок и права доступа.", status=409)
        permissions = json.loads(approved["permissions"])
        token = await issue_token(db, owner, number, "ChatGPT · СГОшка", "diary", permissions,
                                  now, approved["token_expires_at"])
    if token is None:
        return json_error("Достигнут лимит в 20 токенов. Отзовите один в настройках API.", status=409)
    return web.json_response({"ok": True, "data": {"token": token}}, headers={"Cache-Control": "no-store"})
