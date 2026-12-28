"""Профиль, ученик, уведомления, пояс и push — то, что показывают настройки."""

from __future__ import annotations

import asyncio
import datetime as dt
import hashlib
import hmac
import os
import re
import secrets
import time
from dataclasses import asdict, replace
from urllib.parse import urlencode
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from aiohttp import web

from ...context import AppContext
from ...domain import formatting
from ...domain.models import TIMEZONES, ApiMode, User
from ...netschool.errors import NetSchoolError
from .base import _utc_iso, context, current_user, unity_season, json_error, routes, logger

# Учительский журнал — необязательная возможность. Проверять её на каждом
# открытии настроек через школьный сервер долго: при сбое школы профиль ждал
# до 20 секунд. Результат держим в общем кэше, а обновляем в фоне.
_TEACHER_JOURNAL_CACHE = "teacher-journal-available"
_TEACHER_JOURNAL_TRUE_TTL = dt.timedelta(hours=24)
_TEACHER_JOURNAL_FALSE_TTL = dt.timedelta(minutes=10)


async def _keep_attachments_info(app: AppContext, user: User) -> dict:
    """Тумблер «Сохранять файлы заданий»: есть ли он и включён ли."""
    if app.attachments is None or not app.attachments.enabled:
        return {"available": False}
    return {"available": True, "on": await app.keep_attachments_wanted(user)}


async def _teacher_journal_available(app: AppContext, user: User) -> bool:
    """Спросить школу, есть ли у роли хотя бы один учительский журнал."""
    data = await app.diary.fetch_teacher_journal_filter(user)
    return bool(data.get("classes") or data.get("classGroups") or data.get("classList"))


async def _refresh_teacher_journal(app: AppContext, user: User) -> None:
    try:
        available = await _teacher_journal_available(app, user)
        await app.cache.put(user.telegram_id, _TEACHER_JOURNAL_CACHE, {
            "available": available,
            "school": user.school.url,
            "api_mode": user.effective_api_mode.value,
        })
    except NetSchoolError:
        # Не запоминаем отказ входа как «учителя нет»: проверим позже.
        logger.debug("Учительский журнал для %s не проверен: отказ входа", user.telegram_id)
    except asyncio.CancelledError:
        raise
    except Exception:  # noqa: BLE001 — проверка не должна ронять приложение
        logger.exception("Не удалось проверить учительский журнал %s", user.telegram_id)


def _schedule_teacher_journal_check(app: AppContext, user: User) -> None:
    key = (user.telegram_id, _TEACHER_JOURNAL_CACHE, "")
    if key in app.cache_refreshes:
        return
    task = asyncio.create_task(_refresh_teacher_journal(app, user),
                               name=f"teacher-journal:{user.telegram_id}")
    app.cache_refreshes[key] = task

    def done(completed: asyncio.Task) -> None:
        if app.cache_refreshes.get(key) is completed:
            app.cache_refreshes.pop(key, None)
        if not completed.cancelled() and (error := completed.exception()):
            logger.debug("Проверка учительского журнала не удалась: %s", type(error).__name__)

    task.add_done_callback(done)


async def _teacher_journal_info(app: AppContext, user: User) -> bool:
    """Есть ли у текущей роли хотя бы один доступный учительский журнал."""
    if not hasattr(app.diary, "fetch_teacher_journal_filter"):
        return False
    # Упрощённые контексты (тесты, CLI) могут не иметь кэша.
    cache = getattr(app, "cache", None)
    refreshes = getattr(app, "cache_refreshes", None)
    if cache is None or refreshes is None:
        try:
            return await _teacher_journal_available(app, user)
        except NetSchoolError:
            return False

    cached = await cache.get(user.telegram_id, _TEACHER_JOURNAL_CACHE)
    available = False
    if cached is not None:
        payload, updated = cached
        if (isinstance(payload, dict)
                and payload.get("school") == user.school.url
                and payload.get("api_mode") == user.effective_api_mode.value):
            available = bool(payload.get("available"))
            ttl = _TEACHER_JOURNAL_TRUE_TTL if available else _TEACHER_JOURNAL_FALSE_TTL
            now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
            if now - updated < ttl:
                return available
    _schedule_teacher_journal_check(app, user)
    return available


async def _keep_signed_in_info(app: AppContext, user: User) -> dict:
    from ...context import KEEP_SIGNED_IN_PREF

    if not (user.credentials.login_type.is_gosuslugi and app.diary.mobile_available):
        return {"available": False}
    return {
        "available": True,
        "on": (await app.miniapp.prefs(user.telegram_id)).get(KEEP_SIGNED_IN_PREF) is not False,
        # Уже на мобильном токене — держится сам, переключатель лишь не даёт уйти обратно.
        "mobile": user.effective_api_mode is ApiMode.MOBILE,
    }


@routes.post("/api/settings/keep-attachments")
async def keep_attachments_setting(request: web.Request) -> web.Response:
    """Свой тумблер «Сохранять файлы заданий»: у всех включён, выключить можно."""
    from ...attachments.keeper import PREF

    app, user = context(request), current_user(request)
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        return json_error("Некорректный запрос")
    if "on" in body:
        await app.miniapp.save_prefs(user.telegram_id, {PREF: bool(body["on"])})
    return web.json_response({"ok": True, "data": await _keep_attachments_info(app, user)})


async def _sgo_updates(app: AppContext, telegram_id: int, url: str) -> bool:
    from ...db.repositories import SgoStatusRepository
    from ...status.service import host_of

    if not url:
        return False
    return "updates" in await SgoStatusRepository(app.db).alert_kinds(telegram_id, host_of(url))


@routes.get("/api/profile")
async def profile(request: web.Request) -> web.Response:
    from .. import solver, viewing
    from ... import moderation
    from ...access import UNITY_ENABLED, controls, feature
    from ...solver.permissions import rules_for
    from ..admin import android_apk_info

    app, user = context(request), current_user(request)
    status = await app.state.watch_status(user.telegram_id)
    viewer = request.get(viewing.VIEWER)
    readonly = viewer is not None and viewer.telegram_id != user.telegram_id
    is_admin = solver.is_owner(app, viewer or user)
    solver_rules = await rules_for(app, viewer or user)
    managed_prefs = (await controls(app, (viewer or user).telegram_id))["forced_prefs"]
    if not is_admin:
        managed_prefs.pop("halloween", None)
    if not UNITY_ENABLED:
        managed_prefs.pop("unity", None)
    return web.json_response(
        {
            "ok": True,
            "data": {
                # Просмотр дневника родным: интерфейс прячет всё, что меняет данные.
                "readonly": readonly,
                "views": await viewing.summary(
                    app, viewer or user, user if viewer is not None and viewer.telegram_id != user.telegram_id else None),
                "name": user.label,
                "school": user.school.name,
                "students": [
                    {"id": s.id, "name": s.name, "current": s.id == user.selected_student_id}
                    for s in user.available_students
                ],
                "notifications": asdict(user.notifications),
                # «Об обновлениях «Сетевого города»» — подписка на сервер школы (status/alerts.py).
                "sgo_updates": await _sgo_updates(app, (viewer or user).telegram_id, user.school.url),
                # «Сохранять файлы заданий» (бета, attachments/keeper.py).
                "keep_attachments": await _keep_attachments_info(app, viewer or user),
                # «Не выходить из аккаунта» — вход через Госуслуги (AppContext.keep_signed_in).
                "keep_signed_in": await _keep_signed_in_info(app, user)
                if viewer is None or viewer.telegram_id == user.telegram_id else {"available": False},
                # Тумблер пропусков показывается только там, где есть отметки посещаемости.
                "api_mode": user.effective_api_mode.value,
                "teacher_journal": not readonly and await _teacher_journal_info(app, user),
                "interval_minutes": user.check_interval // 60,
                "quiet_hours": user.quiet_hours.as_text(),
                "enabled": user.enabled,
                "assistant": app.settings.assistant.enabled and await feature(app, (viewer or user).telegram_id, "assistant", True),
                # Кнопка «Решение» под заданием (web/solver.py).
                "solver": await solver.solver_access(app, viewer or user),
                "solver_subjects": sorted({s.casefold() for rule in solver_rules for s in rule["subjects"]}) if solver_rules else None,
                # Тумблер «Решения заданий всему классу» — только у владельца.
                "solver_class": {"on": await solver.class_open(app)}
                if app.settings.assistant.enabled and solver.is_owner(app, viewer or user) else None,
                # Строка «Администрирование» в настройках (web/admin.py).
                "admin": is_admin,
                "vice_city": is_admin,
                "moderation": (viewer is None or viewer.telegram_id == user.telegram_id)
                and await moderation.has_dashboard(app, user),
                "managed_prefs": managed_prefs,
                # Строка «Android-приложение» внизу настроек — только владельцу (admin.py).
                "android_apk": android_apk_info(app) if solver.is_owner(app, viewer or user) else None,
                "halloween": is_admin,
                "winter": True,
                "unity": await feature(app, (viewer or user).telegram_id, "unity", unity_season(user.today()) or solver.is_owner(app, viewer or user)),
                # Без капчи отчёт об ошибке не отправить — пункт меню прячется.
                "bug_report": bool(app.settings.web.captcha_url),
                "timezone": user.timezone,
                "periods": (await app.miniapp.prefs(user.telegram_id)).get("periods")
                or {"scheme": "auto"},
                "timezones": [{"id": key, "name": city} for key, city in TIMEZONES],
                "status": {
                    "running": user.telegram_id in app.watchers.running,
                    "last_ok_at": _utc_iso(status.last_ok_at),
                    "last_error_at": _utc_iso(status.last_error_at),
                    "last_error": status.last_error,
                    "next_check_at": _utc_iso(status.next_check_at),
                    "queued": status.queued,
                },
            },
        }
    )


@routes.post("/api/student")
async def switch_student(request: web.Request) -> web.Response:
    app, user = context(request), current_user(request)
    body = await request.json()
    try:
        student_id = int(body["id"])
    except (KeyError, TypeError, ValueError):
        return json_error("Не указан ученик")

    student = next((s for s in user.available_students if s.id == student_id), None)
    if student is None:
        return json_error("Такого ученика нет в аккаунте", status=404)

    updated = await app.users.save(
        replace(user, selected_student_id=student.id, student_name=student.name)
    )
    # Тот же сброс, что и в боте: журнал другого ребёнка иначе приедет
    # как «новые оценки».
    await app.state.forget_all(updated.telegram_id)
    await app.state.mark_baseline_pending(updated.telegram_id, True)
    await app.cache.clear(updated.telegram_id)
    await app.pool.invalidate(updated.telegram_id)
    return web.json_response({"ok": True, "data": {"name": student.name}})


NOTIFICATION_KEYS = (
    "grades", "changes", "deletes", "homework", "mail", "weekly_summary", "evening_summary",
    "schedule", "absences", "telegram", "homework_reminder", "test_reminder", "grade_risk",
    "monthly_summary", "all_children", "weekly_review", "vacation_quiet",
)


@routes.post("/api/settings/notifications")
async def notification_settings(request: web.Request) -> web.Response:
    """Переключатели уведомлений в Telegram — те же, что в /settings бота."""
    app, user = context(request), current_user(request)
    try:
        body = await request.json()
    except ValueError:
        return json_error("Некорректный запрос")
    key = str(body.get("key") or "")
    if key not in NOTIFICATION_KEYS:
        return json_error("Неизвестная настройка")
    prefs = replace(user.notifications, **{key: bool(body.get("value"))})
    updated = await app.users.save(replace(user, notifications=prefs))
    return web.json_response({"ok": True, "data": asdict(updated.notifications)})


def valid_timezone(name: str) -> bool:
    if name in {key for key, _ in TIMEZONES}:
        return True
    if not name or len(name) > 64 or "/" not in name:
        return False
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return False
    return True


@routes.post("/api/settings/timezone")
async def timezone_settings(request: web.Request) -> web.Response:
    """Пояс устройства: приложение присылает его само, когда он не совпал.

    Принимается любой пояс IANA, а не только российские из списка бота.
    """
    app, user = context(request), current_user(request)
    try:
        body = await request.json()
    except ValueError:
        return json_error("Некорректный запрос")
    name = str(body.get("timezone") or "")
    if not valid_timezone(name):
        return json_error("Неизвестный часовой пояс")
    if name == user.timezone:
        return web.json_response({"ok": True, "data": {"timezone": name}})
    await app.users.save(replace(user, timezone=name))
    # «Сегодня» сдвинулось — сохранённые окна дневника посчитаны от старого.
    await app.cache.clear(user.telegram_id)
    return web.json_response({"ok": True, "data": {"timezone": name}})


CLASS_FRESH = dt.timedelta(days=1)


async def class_name(app: AppContext, user: User) -> str:
    """Класс выбранного ученика. Меняется раз в год — храним сутки, а без
    связи со школой отдаём прошлый ответ или пустую строку."""
    section = f"class:{user.selected_student_id}"
    cached = await app.cache.get(user.telegram_id, section)
    now_utc = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    if cached is not None and now_utc - cached[1] < CLASS_FRESH:
        return cached[0]
    try:
        name = await app.diary.fetch_class_name(user)
    except NetSchoolError:
        return cached[0] if cached is not None else ""
    await app.cache.put(user.telegram_id, section, name)
    return name


@routes.get("/api/student-class")
async def student_class(request: web.Request) -> web.Response:
    """Класс ученика для настроек."""
    app, user = context(request), current_user(request)
    name = await class_name(app, user)
    return web.json_response({"ok": True, "data": {
        "name": name, "label": formatting.class_label(name),
        "account_no": await app.accounts.number(user.telegram_id),
    }})


@routes.post("/api/sdam-link")
async def sdam_link(request: web.Request) -> web.Response:
    app, user = context(request), current_user(request)
    secret = os.environ.get("SDAM_SGOSHKA_SECRET", "")
    if len(secret) < 32:
        return json_error("Вход в Сдам временно недоступен", status=503)

    account_no = str(await app.accounts.number(user.telegram_id))
    if not re.fullmatch(r"[0-9]{5}", account_no):
        return json_error("Для входа в Сдам нужен пятизначный номер аккаунта", status=403)

    stamp = str(int(time.time()))
    nonce = secrets.token_urlsafe(24)
    message = f"sdam-sgoshka-v1\n{account_no}\n{stamp}\n{nonce}"
    signature = hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()
    query = urlencode({
        "sgoshka_id": account_no, "sgoshka_ts": stamp,
        "sgoshka_nonce": nonce, "sgoshka_sig": signature,
    })
    return web.json_response(
        {"ok": True, "data": {"url": f"https://sdam.colave.ru/?sgoshka&{query}"}},
        headers={"Cache-Control": "no-store"},
    )


@routes.get("/api/pwa-link")
async def pwa_link(request: web.Request) -> web.Response:
    """Ссылка «Открыть в Safari» из инструкции установки: та же, что
    «Добавить устройство», — 15 минут, одно открытие, свой токен устройства."""
    from ..devices import _device_url

    app, user = context(request), current_user(request)
    code, expires = await app.miniapp.issue_device_code(user.telegram_id)
    url = _device_url(app, code)
    if request.query.get("reinstall") == "1":
        url += "&reinstall=1"
    return web.json_response({"ok": True, "data": {"url": url, "expires": expires}})


@routes.get("/api/migrate-link")
async def migrate_link(request: web.Request) -> web.Response:
    """Ссылка на новый домен для плашки о переезде: вход уже выполнен.

    Сутки и несколько открытий, как у ссылки установки: на iPhone её открывают
    сначала в окне поверх приложения, затем через компас в Safari, и каждый
    раз выдаётся свой токен устройства. Метка install=1 показывает, как
    добавить приложение на экран «Домой».
    """
    app, user = context(request), current_user(request)
    code = await app.miniapp.issue_enter_code(user.telegram_id)
    url = f"{app.settings.web.miniapp_url}/?enter={code}&install=1"
    return web.json_response({"ok": True, "data": {"url": url}})


@routes.get("/api/migrate-status")
async def migrate_status(request: web.Request) -> web.Response:
    """Когда отключится прежний адрес: срок есть, если приложение уже поставлено с основного домена."""
    from .. import migration

    value = await migration.deadline(context(request).db, current_user(request).telegram_id)
    return web.json_response({"ok": True, "data": {"deadline": value}})


@routes.get("/api/push/key")
async def push_key(request: web.Request) -> web.Response:
    settings = context(request).settings.push
    if not settings.configured:
        return json_error("Push-уведомления не настроены", status=503)
    return web.json_response({"ok": True, "data": {"key": settings.public_key}})


@routes.post("/api/push/subscribe")
async def push_subscribe(request: web.Request) -> web.Response:
    app, user = context(request), current_user(request)
    body = await request.json()
    endpoint = str(body.get("endpoint") or "").strip()
    keys = body.get("keys") or {}
    p256dh, auth = str(keys.get("p256dh") or ""), str(keys.get("auth") or "")

    if not endpoint or not p256dh or not auth:
        return json_error("Неполные данные подписки")

    await app.miniapp.add_push_subscription(user.telegram_id, endpoint, p256dh, auth)
    return web.json_response({"ok": True})


@routes.post("/api/push/unsubscribe")
async def push_unsubscribe(request: web.Request) -> web.Response:
    body = await request.json()
    endpoint = str(body.get("endpoint") or "").strip()
    if endpoint:
        await context(request).miniapp.drop_push_subscription(endpoint)
    return web.json_response({"ok": True})
