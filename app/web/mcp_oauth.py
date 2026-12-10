"""OAuth 2.1 public client flow for the journal MCP resource."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
from urllib.parse import urlencode

from aiohttp import web

from .api.base import context

ISSUER = "https://sgoshka.ru"
RESOURCE = ISSUER + "/mcp"
METADATA = ISSUER + "/.well-known/oauth-protected-resource/mcp"
REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect"
SCOPE = "journal.read"
COOKIE = "__Host-ns-journal-mcp"
PKCE = re.compile(r"[A-Za-z0-9_-]{43}")
CALLBACK = re.compile(r"https://chatgpt\.com/connector/oauth/[A-Za-z0-9_-]{1,128}")
NO_STORE = {"Cache-Control": "no-store"}
routes = web.RouteTableDef()


def supported_redirect(url):
    return isinstance(url, str) and (url == REDIRECT or CALLBACK.fullmatch(url))


def client_id(request, redirect_uri):
    secret = context(request).settings.telegram.bot_token.encode()
    return hmac.new(secret, ("journal-mcp-client:" + redirect_uri).encode(), hashlib.sha256).hexdigest()


def valid_client(request, identifier, redirect_uri):
    return supported_redirect(redirect_uri) and isinstance(identifier, str) and identifier.isascii() and hmac.compare_digest(
        client_id(request, redirect_uri), identifier
    )


def oauth_error(error, status=400):
    return web.json_response({"error": error}, status=status, headers=NO_STORE)


@routes.get("/.well-known/oauth-protected-resource/mcp")
@routes.get("/.well-known/oauth-protected-resource")
async def protected_resource(request):
    return web.json_response({
        "resource": RESOURCE, "authorization_servers": [ISSUER],
        "scopes_supported": [SCOPE], "bearer_methods_supported": ["header"],
        "resource_name": "СГОшка",
    })


@routes.get("/.well-known/oauth-authorization-server")
async def metadata(request):
    return web.json_response({
        "issuer": ISSUER,
        "authorization_response_iss_parameter_supported": True,
        "authorization_endpoint": ISSUER + "/connect/chatgpt/authorize",
        "token_endpoint": ISSUER + "/connect/chatgpt/oauth-token",
        "registration_endpoint": ISSUER + "/connect/chatgpt/register",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "token_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": [SCOPE],
    })


@routes.post("/connect/chatgpt/register")
async def register(request):
    try:
        body = await request.json()
    except ValueError:
        return oauth_error("invalid_client_metadata")
    uris = body.get("redirect_uris") if isinstance(body, dict) else None
    if not isinstance(uris, list) or len(uris) != 1 or not supported_redirect(uris[0]):
        return oauth_error("invalid_redirect_uri")
    if body.get("token_endpoint_auth_method", "none") != "none":
        return oauth_error("invalid_client_metadata")
    return web.json_response({
        "client_id": client_id(request, uris[0]), "redirect_uris": uris,
        "token_endpoint_auth_method": "none", "response_types": ["code"],
        "grant_types": ["authorization_code"], "scope": SCOPE,
    }, status=201, headers=NO_STORE)


def callback(flow, **params):
    return flow["redirect_uri"] + "?" + urlencode({"state": flow["state"], "iss": ISSUER, **params})


def pending(request):
    value = request.cookies.get(COOKIE, "")
    if not value or len(value) > 2500 or request.host != "sgoshka.ru":
        return None
    try:
        flow = json.loads(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
        return flow if valid_flow(request, flow) else None
    except (ValueError, TypeError):
        return None


def valid_flow(request, flow):
    return (isinstance(flow, dict)
            and valid_client(request, flow.get("client_id"), flow.get("redirect_uri"))
            and isinstance(flow.get("state"), str) and 1 <= len(flow["state"]) <= 512
            and flow["state"].isascii()
            and isinstance(flow.get("code_challenge"), str) and PKCE.fullmatch(flow["code_challenge"]))


@routes.get("/connect/chatgpt/authorize", allow_head=False)
async def authorize(request):
    if request.host != "sgoshka.ru":
        raise web.HTTPNotFound()
    flow = {key: request.query.get(key, "") for key in ("client_id", "redirect_uri", "state", "code_challenge")}
    if not valid_flow(request, flow):
        return oauth_error("invalid_request")
    if (request.query.get("response_type") != "code" or request.query.get("resource") != RESOURCE
            or request.query.get("code_challenge_method") != "S256"):
        return web.HTTPSeeOther(callback(flow, error="invalid_request"), headers=NO_STORE)
    if set(request.query.get("scope", SCOPE).split()) != {SCOPE}:
        return web.HTTPSeeOther(callback(flow, error="invalid_scope"), headers=NO_STORE)
    value = base64.urlsafe_b64encode(json.dumps(flow).encode()).decode().rstrip("=")
    response = web.HTTPSeeOther("/", headers={**NO_STORE, "Referrer-Policy": "no-referrer"})
    response.set_cookie(COOKIE, value, secure=True, httponly=True, samesite="Lax", max_age=900, path="/")
    raise response
