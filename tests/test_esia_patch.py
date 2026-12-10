import json
import httpx
import pytest

from app.netschool.patches import esia


@pytest.fixture(autouse=True)
def apply_patch():
    esia.apply()


async def test_patch_supplies_json_body_for_verify():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"redirect_url": "https://school.example/ok"})

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        resp = await client.post(
            f"{esia.ESIA_LOGIN_API}/otp/verify",
            params={"code": "123456"},
            headers={"content-type": "application/json"},
        )
        assert resp.status_code == 200
        assert len(seen) == 1
        assert json.loads(seen[0].read()) == {"code": "123456"}


async def test_patch_converts_202_with_next_step_to_200():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(202, json={"action": "MAX_QUIZ"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        resp = await client.post(f"{esia.ESIA_LOGIN_API}/otp/verify", params={"code": "123456"})
        assert resp.status_code == 200


async def test_patch_converts_403_with_failed_to_200():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"failed": "INVALID_OTP", "mfa_details": {"otp_details": {"verify_attempts_left": 2}}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        resp = await client.post(f"{esia.ESIA_LOGIN_API}/otp/verify", params={"code": "123456"})
        assert resp.status_code == 200
        data = resp.json()
        assert data["failed"] == "INVALID_OTP"


async def test_patch_anomaly_reaction_verify_does_not_turn_failure_into_success():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"failed": "INVALID_OTP"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        resp = await client.post(f"{esia.ESIA_LOGIN_API}/anomaly-reaction/verify", json={"code": "123456", "guid": "abc"})
        assert resp.status_code == 403
        data = resp.json()
        assert data["failed"] == "INVALID_OTP"


@pytest.mark.parametrize(("mfa_type", "path"), [("SMS", "otp"), ("TOTP", "totp"), ("TTP", "totp"), ("MAX", "otp-max")])
@pytest.mark.parametrize("status", [202, 404])
async def test_mfa_sends_code_once_to_the_matching_endpoint(mfa_type, path, status):
    from netschoolpy.client import NetSchool
    from netschoolpy.exceptions import MFAError

    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(status, json={"redirect_url": "https://school.example/ok"})

    async def get_code(*_):
        return "012345"

    school = NetSchool("https://school.example")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        data = {"mfa_details": {"type": mfa_type}}
        if status == 404:
            with pytest.raises(MFAError, match="endpoint"):
                await school._handle_esia_mfa(client, data, otp_callback=get_code)
        else:
            assert await school._handle_esia_mfa(client, data, otp_callback=get_code) == "https://school.example/ok"
    assert len(seen) == 1
    assert str(seen[0].url).split("?")[0] == f"{esia.ESIA_LOGIN_API}/{path}/verify"
    assert seen[0].url.params["code"] == "012345"


@pytest.mark.parametrize(("mfa_type", "path"), [("SMS", "otp"), ("TOTP", "totp"), ("TTP", "totp"), ("MAX", "otp-max")])
async def test_myschool_mfa_sends_code_to_the_matching_endpoint(mfa_type, path):
    from myschoolpy import _esia

    seen = []

    def handler(request):
        seen.append(request)
        if not request.url.path.endswith(f"/{path}/verify"):
            return httpx.Response(400)
        return httpx.Response(202, json={"action": "MAX_QUIZ"})

    async def get_code(*_):
        return "012345"

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        flow = _esia._Flow(http=client, otp_callback=get_code)
        result = await _esia._mfa(flow, {"mfa_details": {"type": mfa_type}})

    assert result == {"action": "MAX_QUIZ"}
    assert len(seen) == 1
    assert str(seen[0].url).split("?")[0] == f"{esia.ESIA_LOGIN_API}/{path}/verify"
    assert seen[0].url.params["code"] == "012345"


@pytest.mark.parametrize("method", ["login_via_gosuslugi", "login_via_gosuslugi_qr"])
@pytest.mark.parametrize("host", ["asurso.ru", "school.example"])
async def test_samara_esia_routes_only_regional_hosts(monkeypatch, method, host):
    from netschoolpy import NetSchool

    seen = []

    class StopBeforeAuthentication(Exception):
        pass

    def transport(proxy, **kwargs):
        def handler(request):
            seen.append((request.url.host, proxy))
            return httpx.Response(200)

        return httpx.MockTransport(handler)

    async def direct_request(transport, request):
        seen.append((request.url.host, None))
        return httpx.Response(200)

    async def crosslogin(self, client, origin):
        for url in (origin, "https://esiagw.asurso.ru/", "https://esia.gosuslugi.ru/"):
            await client.get(url)
        async with httpx.AsyncClient() as other_client:
            await other_client.get("https://asurso.ru/")
        raise StopBeforeAuthentication

    proxy = "http://school-proxy.example"
    esia.apply(samara_proxy=proxy)
    monkeypatch.setattr(esia, "ProxyFallbackTransport", transport)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", direct_request)
    monkeypatch.setattr(NetSchool, "_esia_crosslogin", crosslogin)
    school = NetSchool(f"https://{host}")
    try:
        kwargs = {"esia_login": "unused", "esia_password": "unused"} if method == "login_via_gosuslugi" else {}
        with pytest.raises(StopBeforeAuthentication):
            await getattr(school, method)(**kwargs)
    finally:
        esia.apply()
        await school._http._client.aclose()

    expected_proxy = proxy if host == "asurso.ru" else None
    assert seen == [
        (host, expected_proxy),
        ("esiagw.asurso.ru", expected_proxy),
        ("esia.gosuslugi.ru", None),
        ("asurso.ru", None),
    ]


async def test_samara_keeps_school_cookie_through_esia_session_handoff(monkeypatch):
    from netschoolpy import NetSchool

    origin = "https://asurso.ru"
    school = NetSchool(origin)
    regional = school._http
    initial_requests = []

    def esia_response(request):
        if request.url.path.endswith("/account-info"):
            return httpx.Response(200, json={"users": [{"id": 123}]})
        if request.url.path.endswith("/auth/login"):
            return httpx.Response(200, json={"at": "school-token"}, headers={
                "Set-Cookie": "SchoolSession=school-cookie; Domain=asurso.ru; Path=/webapi; Secure; HttpOnly",
            })
        return httpx.Response(200)

    def diary_response(request):
        initial_requests.append(request)
        if request.headers.get("cookie") != "SchoolSession=school-cookie":
            return httpx.Response(401)
        return httpx.Response(200, json={})

    async def finish_login(**kwargs):
        pass

    await regional.client.aclose()
    async with (
        httpx.AsyncClient(base_url=f"{origin}/webapi/", transport=httpx.MockTransport(diary_response)) as diary_client,
        httpx.AsyncClient(transport=httpx.MockTransport(esia_response)) as esia_client,
    ):
        monkeypatch.setattr(regional, "_client", diary_client)
        monkeypatch.setattr(school, "_init_students", lambda data: None)
        monkeypatch.setattr(school, "_finish_login", finish_login)
        monkeypatch.setattr(school, "_start_keepalive", lambda: None)
        esia_client.cookies.set("ESIA_SESSION", "esia-only", domain="esia.gosuslugi.ru")
        esia_client.cookies.set("ESIA_HELPER", "not-domain-scoped")
        esia_client.cookies.set("GATEWAY", "gateway-only", domain="esiagw.asurso.ru")

        await school._esia_finalize_login_sgo(esia_client, origin, "login-state", None)

        assert len(initial_requests) == 1
        assert initial_requests[0].headers["at"] == "school-token"
        assert json.loads(school.export_session())["cookies"] == {"SchoolSession": "school-cookie"}
        cookie, = list(diary_client.cookies.jar)
        assert cookie.domain.lstrip(".") == "asurso.ru"
        assert cookie.path == "/webapi" and cookie.secure
        assert "get" not in vars(regional)
