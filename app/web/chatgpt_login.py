"""Подключение приватного плагина ChatGPT к аккаунту СГОшки."""
from __future__ import annotations

import base64
import hashlib
import re
import secrets
import time
from urllib.parse import urlencode

from aiohttp import web

from ..access import blocked
from .api.base import context, current_user, json_error
from .public_api import digest, issue_token

SITE = "https://sgoshka-school-journal.beadedgazelle2.chatgpt.site"
HOSTS = {"sgoshka.ru", "alt.sgoshka.ru"}
COOKIE = "__Host-ns-chatgpt"
PART = re.compile(r"[A-Za-z0-9_-]{43}")
PERMISSIONS = ["diary", "history", "homework", "marks", "profile", "school"]
TOKEN_DAYS = 90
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


@routes.get("/connect/chatgpt", allow_head=False)
async def begin(request):
    state = request.query.get("state", "")
    challenge = request.query.get("code_challenge", "")
    if request.host not in HOSTS or not PART.fullmatch(state) or not PART.fullmatch(challenge):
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
        code = secrets.token_urlsafe(32)
        now = int(time.time())
        async with app.db.transaction() as db:
            await db.execute("DELETE FROM chatgpt_grants WHERE expires_at <= ?", (now - 900,))
            async with db.execute(
                "INSERT INTO chatgpt_grants (code_hash, state, challenge, owner_id, expires_at) "
                "VALUES (?, ?, ?, ?, ?) ON CONFLICT(state) DO NOTHING",
                (digest(code), state, challenge, user.telegram_id, now + 120),
            ) as cursor:
                if cursor.rowcount != 1:
                    return json_error("Это подключение уже подтверждено. Начните вход заново.", status=409)
        url = callback(state=state, code=code)
    else:
        url = callback(state=state, error="access_denied")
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
            "UPDATE chatgpt_grants SET used = 1 WHERE code_hash = ? AND challenge = ? AND expires_at > ? AND used = 0 RETURNING owner_id", key,
        ) as cursor:
            if await cursor.fetchone() is None:
                return json_error("Код подключения истёк или уже использован.", status=401)
        token = await issue_token(db, owner, number, "ChatGPT · СГОшка", "diary", PERMISSIONS,
                                  now, now + TOKEN_DAYS * 86400)
    if token is None:
        return json_error("Достигнут лимит в 20 токенов. Отзовите один в настройках API.", status=409)
    return web.json_response({"ok": True, "data": {"token": token}}, headers={"Cache-Control": "no-store"})
