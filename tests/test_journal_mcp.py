"""The self-hosted MCP uses PKCE and MCP-scoped read-only tokens."""
import base64
import hashlib
import secrets
from urllib.parse import parse_qs, urlsplit

from app.web.mcp_oauth import ISSUER, REDIRECT, RESOURCE, SCOPE, COOKIE
from tests.test_web import BASE, app_context, client, token  # noqa: F401


async def test_mcp_oauth_connection(client, token):
    headers = {"Host": "sgoshka.ru"}

    async def rpc(method, params=None, access=None):
        auth = {"Authorization": f"Bearer {access}"} if access else {}
        return await client.post(BASE + "/mcp", headers=headers | auth,
                                 json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}})

    async def tool(name, access=None):
        return await rpc("tools/call", {"name": name}, access)

    metadata = await client.get(BASE + "/.well-known/oauth-protected-resource/mcp", headers=headers)
    assert (await metadata.json())["resource"] == RESOURCE
    oauth = await client.get(BASE + "/.well-known/oauth-authorization-server", headers=headers)
    assert (await oauth.json())["code_challenge_methods_supported"] == ["S256"]
    listed = (await (await rpc("tools/list")).json())["result"]["tools"]
    assert len(listed) == 12
    assert all(item["_meta"]["securitySchemes"][0]["scopes"] == [SCOPE] for item in listed)
    denied = await client.get(BASE + "/mcp", headers=headers)
    assert denied.status == 401
    assert ".well-known/oauth-protected-resource/mcp" in denied.headers["WWW-Authenticate"]
    required = (await (await tool("journal_profile")).json())["result"]
    assert required["isError"]
    assert 'error="invalid_token"' in required["_meta"]["mcp/www_authenticate"][0]

    register = BASE + "/connect/chatgpt/register"
    invalid = await client.post(register, headers=headers, json={"redirect_uris": [REDIRECT + "/other"]})
    assert invalid.status == 400
    registered = await client.post(register, headers=headers, json={"redirect_uris": [REDIRECT]})
    assert registered.status == 201
    client_id = (await registered.json())["client_id"]
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    begin = await client.get(
        BASE + "/connect/chatgpt/authorize", headers=headers, allow_redirects=False,
        params={"client_id": client_id, "redirect_uri": REDIRECT, "state": state,
                "code_challenge": challenge, "code_challenge_method": "S256", "resource": RESOURCE,
                "response_type": "code", "scope": SCOPE},
    )
    assert begin.status == 303
    assert begin.headers["Location"] == "/"
    approved = await client.post(
        BASE + "/api/account/chatgpt/consent", json={"approve": True, "days": 7, "permissions": ["profile"]},
        headers=headers | {"Origin": ISSUER, "X-Netschool-Token": token,
                           "Cookie": f"{COOKIE}={begin.cookies[COOKIE].value}"},
    )
    assert approved.status == 200
    callback = (await approved.json())["data"]["url"]
    assert callback.startswith(REDIRECT + "?")
    query = parse_qs(urlsplit(callback).query)
    assert query["state"] == [state]
    assert query["iss"] == [ISSUER]

    code = query["code"][0]
    legacy = await client.post(BASE + "/connect/chatgpt/token", headers=headers,
                               json={"code": code, "code_verifier": verifier})
    assert legacy.status == 400
    data = {"grant_type": "authorization_code", "client_id": client_id, "code": code,
            "redirect_uri": REDIRECT, "code_verifier": verifier, "resource": RESOURCE}
    exchange = BASE + "/connect/chatgpt/oauth-token"
    wrong = await client.post(exchange, headers=headers, data=data | {"code_verifier": "a" * 64})
    assert (await wrong.json())["error"] == "invalid_grant"
    response = await client.post(exchange, headers=headers, data=data)
    assert response.status == 200
    access = (await response.json())["access_token"]
    assert (await client.post(exchange, headers=headers, data=data)).status == 400
    assert (await client.get(BASE + "/api/v1/profile", headers={"Authorization": f"Bearer {access}"})).status == 401
    profile = (await (await tool("journal_profile", access)).json())["result"]
    assert "Иванов" in profile["content"][0]["text"]
    assert (await (await tool("journal_homework", access)).json())["result"]["isError"]
    listed_tokens = await client.get(BASE + "/api/integration-tokens", headers={"X-Netschool-Token": token})
    token_id = (await listed_tokens.json())["data"]["items"][0]["id"]
    await client.delete(f"{BASE}/api/integration-tokens/{token_id}", headers={"X-Netschool-Token": token})
    revoked = (await (await tool("journal_profile", access)).json())["result"]
    assert revoked["isError"] and revoked["_meta"]["mcp/www_authenticate"]
