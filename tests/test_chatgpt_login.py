"""Подключение плагина через действующий сеанс и одноразовый код."""
import asyncio
import base64
import hashlib
import secrets
import time

import pytest
from urllib.parse import parse_qs, urlsplit

from app.web.chatgpt_login import COOKIE, SITE
from tests.test_web import BASE, app_context, client, token  # noqa: F401


@pytest.mark.parametrize("host", ["sgoshka.ru", "alt.sgoshka.ru"])
async def test_chatgpt_consent_requires_session_and_proof(client, token, db, host):
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    headers = {"Host": host}
    assert (await client.head(BASE + "/connect/chatgpt", headers=headers)).status == 204
    entry = await client.get(BASE + "/connect/chatgpt", headers=headers)
    via = "alt" if host == "alt.sgoshka.ru" else "main"
    assert entry.status == 200
    assert f'{SITE}/connect?via={via}' in await entry.text()
    assert COOKIE not in entry.cookies
    begin = await client.get(
        BASE + "/connect/chatgpt", headers=headers, allow_redirects=False,
        params={"state": state, "code_challenge": challenge, "redirect_uri": "https://example.test/"},
    )
    assert begin.status == 303
    assert begin.headers["Location"] == "/"
    cookie = begin.cookies[COOKIE]
    assert cookie["secure"] and cookie["httponly"] and cookie["samesite"] == "Lax"
    headers |= {"Cookie": f"{COOKIE}={cookie.value}", "Origin": f"https://{host}"}
    consent = BASE + "/api/account/chatgpt/consent"
    assert (await client.post(consent, json={"approve": True}, headers=headers)).status == 401
    headers["X-Netschool-Token"] = token
    assert (await client.post(consent, json={"approve": True}, headers=headers | {
        "Origin": "https://example.test",
    })).status == 403
    for selection in (
        {"days": 0, "permissions": []},
        {"days": 7, "permissions": ["mail"]},
        {"days": True, "permissions": ["profile"]},
    ):
        assert (await client.post(consent, json={"approve": True, **selection}, headers=headers)).status == 400
    selection = {"days": 7, "permissions": ["profile", "diary"]}
    response = await client.post(consent, json={"approve": True, **selection}, headers=headers)
    assert response.status == 200
    callback = (await response.json())["data"]["url"]
    assert callback.startswith(SITE + "/oauth/callback?")
    query = parse_qs(urlsplit(callback).query)
    assert query["state"] == [state]
    assert query["via"] == [host]
    assert await db.fetch_one("SELECT id FROM api_tokens") is None
    code = query["code"][0]

    async def exchange(proof):
        return await client.post(BASE + "/connect/chatgpt/token", headers={"Host": host},
                                 json={"code": code, "code_verifier": proof})

    assert (await exchange(secrets.token_urlsafe(32))).status == 401
    results = await asyncio.gather(exchange(verifier), exchange(verifier))
    assert sorted(result.status for result in results) == [200, 401]
    result = next(result for result in results if result.status == 200)
    auth = {"Authorization": "Bearer " + (await result.json())["data"]["token"]}
    assert (await client.get(BASE + "/api/v1/profile", headers=auth)).status == 200
    assert (await client.get(BASE + "/api/v1/mail", headers=auth)).status == 403
    saved = await db.fetch_all("SELECT expires_at, permissions FROM api_tokens")
    assert len(saved) == 1
    assert 0 <= time.time() + 7 * 86400 - saved[0]["expires_at"] < 10
    assert saved[0]["permissions"] == '["diary", "profile"]'
    assert (await client.get(BASE + "/api/v1/homework", headers=auth)).status == 403
    result = await client.get(BASE + "/connect/chatgpt/result?status=failed", headers={"Host": host})
    assert result.status == 200
    assert "Журнал не подключился" in await result.text()
