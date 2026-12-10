"""Правки входа через Госуслуги в netschoolpy.

Перенесено из старого `netschool/esia_patch.py`. Две проблемы боевого входа,
которые чинятся здесь без правки самой библиотеки:

1. **HTTP 202 на проверке кода.** После верного SMS/TOTP/MAX-кода ЕСИА
   отвечает ``202 Accepted`` и телом со следующим шагом (например
   ``{"action": "MAX_QUIZ", ...}``). netschoolpy считает успехом только
   200/201, поэтому корректный код превращался в ошибку. Неверный код ЕСИА
   отдаёт иначе — 200 с полем ``failed``, — так что 202 без ``failed``
   безопасно считать успехом.

2. **MAX_QUIZ.** После входа ЕСИА предлагает подтвердить вход в приложении
   «МАКС». netschoolpy пробует пропустить этот шаг только при
   ``max_details.skippable``, которого в ответе может не быть, и сразу падает
   с советом «настройте Госключ». Пробуем пропустить шаг в любом случае, а
   если ЕСИА не разрешает — отдаём понятное сообщение.
"""

from __future__ import annotations

import json
import logging
from contextvars import ContextVar
from copy import copy
from functools import wraps
from urllib.parse import urlsplit

from .http import ProxyFallbackTransport

logger = logging.getLogger("netschoolbot.netschool")

ESIA_LOGIN_API = "https://esia.gosuslugi.ru/aas/oauth2/api/login"
_MFA_PATHS = {"SMS": "otp", "TOTP": "totp", "TTP": "totp", "MAX": "otp-max"}
_LEGACY_VERIFY_URLS = {
    f"{ESIA_LOGIN_API}/{path}/verify" for path in (*_MFA_PATHS.values(), "mfa")
}
_mfa_path: ContextVar[str | None] = ContextVar("esia_mfa_path", default=None)

_applied = False
_samara_proxy: str | None = None
_samara_route: ContextVar[str | None] = ContextVar("samara_esia_route", default=None)


def _is_next_step(response) -> bool:
    """202 от ЕСИА с телом следующего шага, а не с ошибкой."""
    try:
        data = response.json()
    except (json.JSONDecodeError, ValueError):
        return False
    if not isinstance(data, dict) or data.get("failed"):
        return False
    return bool(data.get("action") or data.get("redirect_url"))


def _patch_httpx_202() -> None:
    """202 от ЕСИА на шагах входа приравниваем к 200, а тело запроса проверки кода снабжаем JSON."""
    import httpx

    if getattr(httpx.AsyncClient.post, "__netschoolbot_patched__", False):
        return

    original_post = httpx.AsyncClient.post

    async def post(self, url, *args, **kwargs):
        path = _mfa_path.get()
        if path and str(url) in _LEGACY_VERIFY_URLS:
            verify_url = f"{ESIA_LOGIN_API}/{path}/verify"
            # В 10.0.0 библиотека перебирает адреса при 404. Отправляем
            # код только на первом шаге перебора и только на адрес его типа.
            if str(url) != f"{ESIA_LOGIN_API}/otp/verify":
                return httpx.Response(404)
            url = verify_url
        # На шаге проверки кода (/otp/verify, /totp/verify) netschoolpy передаёт
        # code только в query params, а в заголовках шлёт Content-Type: application/json.
        # WAF ЕСИА при пустом теле и заголовке json может возвращать 403.
        # Дублируем code в json-тело, сохраняя и query params.
        if (
            str(url).startswith(ESIA_LOGIN_API)
            and str(url).endswith("/verify")
            and kwargs.get("json") is None
            and kwargs.get("params", {}).get("code")
        ):
            kwargs["json"] = {"code": kwargs["params"]["code"]}

        response = await original_post(self, url, *args, **kwargs)
        if (
            response.status_code == 202
            and str(url).startswith(ESIA_LOGIN_API)
            and _is_next_step(response)
        ):
            logger.info("ЕСИА ответила 202 со следующим шагом — считаем код принятым")
            response.status_code = 200
        elif (
            response.status_code in (400, 401, 403)
            and str(url) in _LEGACY_VERIFY_URLS
        ):
            try:
                data = response.json()
                if isinstance(data, dict) and data.get("failed"):
                    # ЕСИА возвращает 403/400 с телом {"failed": ...}. В netschoolpy
                    # проверка кода ожидает 200, чтобы прочитать failed и число
                    # оставшихся попыток; 403 иначе превращается в сырой «403 {...}».
                    response.status_code = 200
            except Exception:
                pass
        return response

    post.__netschoolbot_patched__ = True
    httpx.AsyncClient.post = post


def _patch_mfa_paths() -> None:
    from netschoolpy import client as ns_client

    if hasattr(ns_client, "_ESIA_MFA_VERIFY_PATHS"):
        return
    original = ns_client.NetSchool._handle_esia_mfa
    if getattr(original, "__netschoolbot_patched__", False):
        return

    async def handle_esia_mfa(self, esia_client, data, otp_callback=None):
        mfa_type = str(data.get("mfa_details", {}).get("type", "")).upper()
        token = _mfa_path.set(_MFA_PATHS.get(mfa_type))
        try:
            return await original(self, esia_client, data, otp_callback=otp_callback)
        finally:
            _mfa_path.reset(token)

    handle_esia_mfa.__netschoolbot_patched__ = True
    ns_client.NetSchool._handle_esia_mfa = handle_esia_mfa


def _patch_myschool_mfa_paths() -> None:
    """Направляем код на нужный адрес в версиях с перебором адресов."""
    from myschoolpy import _esia

    if hasattr(_esia, "_VERIFY_PATHS"):
        return
    original = _esia._mfa
    if getattr(original, "__netschoolbot_patched__", False):
        return

    async def handle_mfa(flow, data):
        mfa_type = str(data.get("mfa_details", {}).get("type", "")).upper()
        token = _mfa_path.set(_MFA_PATHS.get(mfa_type))
        try:
            return await original(flow, data)
        finally:
            _mfa_path.reset(token)

    handle_mfa.__netschoolbot_patched__ = True
    _esia._mfa = handle_mfa


def _patch_max_quiz() -> None:
    """Пробуем пропустить MAX_QUIZ даже без флага ``skippable``."""
    from netschoolpy import client as ns_client
    from netschoolpy import exceptions

    if getattr(ns_client.NetSchool._handle_esia_post_mfa, "__netschoolbot_patched__", False):
        return

    original = ns_client.NetSchool._handle_esia_post_mfa

    async def handle_esia_post_mfa(self, esia_client, data, otp_callback=None):
        if isinstance(data, dict) and data.get("action") == "MAX_QUIZ":
            details = data.get("max_details") or {}
            if not details.get("skippable"):
                logger.info("ЕСИА просит подтверждение через «МАКС» — пробуем пропустить шаг")
                response = await esia_client.post(
                    f"{ESIA_LOGIN_API}/quiz-max/skip",
                    json={},
                    headers=ns_client._ESIA_API_HEADERS,
                )
                if response.status_code in (200, 201, 202):
                    try:
                        data = response.json()
                    except (json.JSONDecodeError, ValueError):
                        data = {}
                else:
                    # Именно MFAError: автоповтор входа не поможет, нужен шаг
                    # со стороны пользователя.
                    raise exceptions.MFAError(
                        "Госуслуги требуют подтвердить вход в приложении «МАКС», "
                        "и пропустить этот шаг нельзя. Подтвердите вход в «МАКС» "
                        "или войдите по QR-коду Госуслуг."
                    )
        return await original(self, esia_client, data, otp_callback=otp_callback)

    handle_esia_post_mfa.__netschoolbot_patched__ = True
    ns_client.NetSchool._handle_esia_post_mfa = handle_esia_post_mfa


def _patch_samara_route() -> None:
    import httpx
    from netschoolpy import NetSchool

    original_init = httpx.AsyncClient.__init__

    @wraps(original_init)
    def init(self, *args, **kwargs):
        proxy = _samara_route.get()
        if proxy:
            # netschoolpy создаёт клиент ЕСИА первым внутри обоих методов входа.
            # Колбэки QR и MFA могут открывать свои клиенты, поэтому метка одноразовая.
            _samara_route.set(None)
            kwargs["mounts"] = {
                f"https://{host}": ProxyFallbackTransport(proxy, verify=kwargs["verify"])
                for host in ("asurso.ru", "esiagw.asurso.ru")
            }
        original_init(self, *args, **kwargs)

    def routed(original):
        @wraps(original)
        async def login(self, *args, **kwargs):
            if not _samara_proxy or urlsplit(str(self._http.base_url)).hostname != "asurso.ru":
                return await original(self, *args, **kwargs)
            token = _samara_route.set(_samara_proxy)
            try:
                return await original(self, *args, **kwargs)
            finally:
                _samara_route.reset(token)

        return login

    httpx.AsyncClient.__init__ = init
    NetSchool.login_via_gosuslugi = routed(NetSchool.login_via_gosuslugi)
    NetSchool.login_via_gosuslugi_qr = routed(NetSchool.login_via_gosuslugi_qr)


def _patch_samara_session() -> None:
    from netschoolpy import NetSchool

    original = NetSchool._esia_finalize_login_sgo

    @wraps(original)
    async def finalize(self, esia_client, sgo_origin, *args, **kwargs):
        host = urlsplit(sgo_origin).hostname
        if host != "asurso.ru":
            return await original(self, esia_client, sgo_origin, *args, **kwargs)

        school_http = self._http
        school_get = school_http.get

        async def first_school_get(path, *get_args, **get_kwargs):
            # К этому шагу IDP уже установил cookies, а netschoolpy перенёс
            # только cookies с «sgo» в домене и вспомогательные без домена.
            del school_http.get
            jar = school_http.client.cookies.jar
            for cookie in list(jar):
                if not cookie.domain:
                    jar.clear(cookie.domain, cookie.path, cookie.name)
            for cookie in esia_client.cookies.jar:
                if cookie.domain.lstrip(".").lower() == host:
                    jar.set_cookie(copy(cookie))
            return await school_get(path, *get_args, **get_kwargs)

        school_http.get = first_school_get
        try:
            return await original(self, esia_client, sgo_origin, *args, **kwargs)
        finally:
            # При отказе IDP первый запрос к дневнику не выполняется.
            if school_http.get is first_school_get:
                del school_http.get

    NetSchool._esia_finalize_login_sgo = finalize


def apply(*, samara_proxy: str | None = None) -> None:
    """Применить правки. Безопасно вызывать несколько раз."""
    global _applied, _samara_proxy
    _samara_proxy = samara_proxy
    if _applied:
        return
    try:
        _patch_httpx_202()
        _patch_mfa_paths()
        _patch_max_quiz()
        _patch_myschool_mfa_paths()
        _patch_samara_route()
        _patch_samara_session()
    except (ImportError, AttributeError) as exc:
        logger.warning("Не удалось пропатчить ЕСИА-вход netschoolpy: %s", exc)
        return
    _applied = True
