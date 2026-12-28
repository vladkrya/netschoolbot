"""Пул сессий «Сетевого города» — один на весь процесс.

Это центральное изменение всей переработки. Раньше сессии жили в двух местах:
`NETSCHOOL_SESSION_CACHE` в модуле бота и отдельные клиенты, создаваемые в
`web/miniapp.py` на каждый HTTP-запрос через `asyncio.run()`. Два кэша не
знали друг о друге, поэтому:

  * один и тот же пользователь держал две сессии на школьном сервере;
  * веб создавал новый event loop на запрос, и соединения не переиспользовались;
  * протухание сессии в одном месте не было видно другому.

Теперь клиент один, живёт в общем event loop и выдаётся под блокировкой на
пользователя: два одновременных запроса (проверка оценок из фона и открытие
дневника в PWA) не начнут вход дважды.
"""

from __future__ import annotations

import asyncio
import contextlib
import datetime as dt
import json
import logging
import re
import time
from contextlib import asynccontextmanager
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, replace
from typing import Any
from weakref import WeakValueDictionary

from ..db.repositories import SessionRepository, UserRepository
from ..domain.models import ApiMode, LoginType, User
from ..settings import NetSchoolSettings
from .errors import CREDENTIALS_MESSAGE, NetSchoolError, Reason, classify, wrap
from .login_audit import LoginMethod, audit_login

logger = logging.getLogger("netschoolbot.netschool")

# После неудачного входа не дёргаем школу на каждом запросе. Пока пауза
# активна, запросы получают ту же ошибку без сетевого обращения.
LOGIN_FAILURE_COOLDOWN_S = 30.0
# Учительский журнал проверяется редко и тяжело — при отказе ждём дольше.
TEACHER_LOGIN_FAILURE_COOLDOWN_S = 300.0


@dataclass(slots=True)
class _Entry:
    client: Any
    last_used: dt.datetime
    lock: asyncio.Lock
    # Сессию Госуслуг без человека не восстановить, поэтому её клиент не
    # закрываем за простой: пока он жив, keep-alive netschoolpy продлевает
    # сессию на сервере школы.
    keep_alive: bool = False
    # Последняя неудачная попытка входа и срок, до которого её не повторяем.
    failure: NetSchoolError | None = None
    failure_until: float = 0.0


class SessionPool:
    """Хранит живые клиенты netschoolpy и умеет их восстанавливать."""

    def __init__(
        self,
        settings: NetSchoolSettings,
        sessions: SessionRepository,
        *,
        users: UserRepository | None = None,
        client_factory: Callable[[str, str | None], Any] | None = None,
        mobile_factory: Callable[[str, str | None, str], Any] | None = None,
        myschool_factory: Callable[[str | None], Any] | None = None,
    ) -> None:
        self._settings = settings
        self._sessions = sessions
        self._users = users
        self._password_locks: WeakValueDictionary[int, asyncio.Lock] = WeakValueDictionary()
        self._entries: dict[int, _Entry] = {}
        self._teacher_entries: dict[int, _Entry] = {}
        # Блокировка на сам словарь: создание записи должно быть атомарным,
        # иначе два одновременных запроса заведут два клиента.
        self._registry_lock = asyncio.Lock()
        self._client_factory = client_factory or _default_client_factory
        self._mobile_factory = mobile_factory or _default_mobile_factory
        self._myschool_factory = myschool_factory or _default_myschool_factory

    @asynccontextmanager
    async def acquire(self, user: User) -> AsyncIterator[Any]:
        """Выдать вошедший клиент для пользователя.

        Блокировка держится на всё время работы с клиентом: netschoolpy хранит
        состояние (выбранный ученик, куки) в самом объекте, поэтому делить его
        между одновременными запросами нельзя.
        """
        entry = await self._entry_for(user.telegram_id)
        async with entry.lock:
            self._raise_if_cooling(entry)
            try:
                client = await self._ensure_logged_in(user, entry)
            except NetSchoolError as exc:
                self._remember_failure(entry, exc, LOGIN_FAILURE_COOLDOWN_S)
                raise
            self._clear_failure(entry)
            # Клиент в пуле один на аккаунт, а запросы бывают за разных детей
            # (слежение за всеми детьми): ребёнок выставляется каждый раз.
            _apply_student(client, user)
            entry.last_used = dt.datetime.now()
            try:
                yield client
            finally:
                await self._persist(user.telegram_id, client)

    @asynccontextmanager
    async def acquire_teacher(self, user: User) -> AsyncIterator[Any]:
        """Выдать вошедший клиент для учительского журнала (только веб-API с ролью сотрудника)."""
        if not user.credentials.can_relogin:
            raise NetSchoolError(Reason.AUTH, "Для учительского журнала требуется вход по логину и паролю.")
        entry = await self._teacher_entry_for(user.telegram_id)
        async with entry.lock:
            self._raise_if_cooling(entry)
            try:
                client = await self._ensure_logged_in_teacher(user, entry)
            except NetSchoolError as exc:
                self._remember_failure(entry, exc, TEACHER_LOGIN_FAILURE_COOLDOWN_S)
                raise
            self._clear_failure(entry)
            entry.last_used = dt.datetime.now()
            try:
                yield client
            finally:
                pass

    @staticmethod
    def _raise_if_cooling(entry: _Entry) -> None:
        if entry.failure is not None and time.monotonic() < entry.failure_until:
            # Та же причина и текст для экранов, но без нового входа в школу.
            raise NetSchoolError(entry.failure.reason, entry.failure.user_message)

    @staticmethod
    def _remember_failure(entry: _Entry, error: NetSchoolError, cooldown: float) -> None:
        if error.reason is Reason.CREDENTIALS:
            # Неверный пароль уже запоминается в UserRepository и не повторяется
            # при следующих запросах; пауза здесь не нужна.
            return
        entry.failure = error
        entry.failure_until = time.monotonic() + cooldown

    @staticmethod
    def _clear_failure(entry: _Entry) -> None:
        entry.failure = None
        entry.failure_until = 0.0

    async def _teacher_entry_for(self, telegram_id: int) -> _Entry:
        async with self._registry_lock:
            entry = self._teacher_entries.get(telegram_id)
            if entry is None:
                entry = _Entry(client=None, last_used=dt.datetime.now(), lock=asyncio.Lock())
                self._teacher_entries[telegram_id] = entry
            return entry

    async def _ensure_logged_in_teacher(self, user: User, entry: _Entry) -> Any:
        if entry.client is not None:
            idle = (dt.datetime.now() - entry.last_used).total_seconds()
            if idle < 900:
                return entry.client
            try:
                await entry.client._authed_get("years/current")
                return entry.client
            except Exception:
                with contextlib.suppress(Exception):
                    await entry.client.logout()
                await _close_client(entry.client)
                entry.client = None

        web_user = replace(user, api_mode=ApiMode.WEB)
        client = self._new_client(web_user, ApiMode.WEB)
        client._prefer_teacher_role = True
        try:
            await self._login(web_user, client)
            entry.client = client
            return client
        except BaseException as exc:
            await _close_client(client)
            raise wrap(exc, context=f"вход учителя {user.telegram_id}") from exc

    async def invalidate(self, telegram_id: int, *, forget_saved: bool = False) -> None:
        """Закрыть сессию пользователя. `forget_saved` — стереть и сохранённую."""
        async with self._registry_lock:
            entry = self._entries.pop(telegram_id, None)
            t_entry = self._teacher_entries.pop(telegram_id, None)
        if entry is not None:
            async with entry.lock:
                await _close_client(entry.client)
        if t_entry is not None:
            async with t_entry.lock:
                if t_entry.client is not None:
                    with contextlib.suppress(Exception):
                        await t_entry.client.logout()
                    await _close_client(t_entry.client)
        if forget_saved:
            await self._sessions.drop(telegram_id)

    async def close_all(self) -> None:
        async with self._registry_lock:
            entries = list(self._entries.items())
            self._entries.clear()
            t_entries = list(self._teacher_entries.items())
            self._teacher_entries.clear()
        for telegram_id, entry in entries:
            async with entry.lock:
                if entry.client is not None:
                    await self._persist(telegram_id, entry.client)
                    await _close_client(entry.client)
        for _, t_entry in t_entries:
            async with t_entry.lock:
                if t_entry.client is not None:
                    with contextlib.suppress(Exception):
                        await t_entry.client.logout()
                    await _close_client(t_entry.client)

    async def checkpoint_all(self) -> None:
        """Сохранить текущие cookies живых клиентов на случай внезапного рестарта."""
        async with self._registry_lock:
            entries = list(self._entries.items())
        for telegram_id, entry in entries:
            async with entry.lock:
                if entry.client is not None:
                    await self._persist(telegram_id, entry.client)

    async def has_client(self, telegram_id: int) -> bool:
        async with self._registry_lock:
            entry = self._entries.get(telegram_id)
            return entry is not None and entry.client is not None

    async def evict_idle(self) -> int:
        """Закрыть сессии, которыми давно не пользовались.

        Школьные серверы ограничивают число одновременных сессий, а держать
        клиент ради пользователя, заходившего час назад, незачем.
        """
        deadline = dt.datetime.now() - dt.timedelta(seconds=self._settings.session_ttl)
        async with self._registry_lock:
            stale = [
                uid
                for uid, e in self._entries.items()
                if e.last_used < deadline and not e.keep_alive
            ]
            entries = [self._entries.pop(uid) for uid in stale]
            stale_t = [
                uid
                for uid, e in self._teacher_entries.items()
                if e.last_used < deadline
            ]
            t_entries = [self._teacher_entries.pop(uid) for uid in stale_t]
        for entry in entries:
            async with entry.lock:
                await _close_client(entry.client)
        for t_entry in t_entries:
            async with t_entry.lock:
                if t_entry.client is not None:
                    with contextlib.suppress(Exception):
                        await t_entry.client.logout()
                    await _close_client(t_entry.client)
        if stale or stale_t:
            logger.debug("Закрыто простаивающих сессий: %s (учительских: %s)", len(stale), len(stale_t))
        return len(stale) + len(stale_t)

    @property
    def mobile_available(self) -> bool:
        return bool(self._settings.mobile_client_secret)

    async def switch_api(self, user: User, mode: ApiMode) -> None:
        """Перевести сессию пользователя на другое API.

        В мобильное — из живой веб-сессии: сервер выдаёт одноразовый код, он
        меняется на 60-дневный токен. Так переключаются и пользователи
        Госуслуг, у которых нет пароля. Если код получить не удалось, а
        пароль сохранён, входим в мобильное API по паролю.

        Обратно в веб — просто забываем токен: следующий запрос войдёт
        заново по паролю (пользователям Госуслуг понадобится /login).
        """
        if mode is ApiMode.MYSCHOOL or user.api_mode is ApiMode.MYSCHOOL:
            raise NetSchoolError(Reason.UNKNOWN, "Режим API «Моей школы» не переключается")
        entry = await self._entry_for(user.telegram_id)
        async with entry.lock:
            if mode is ApiMode.MOBILE:
                if not self.mobile_available:
                    raise NetSchoolError(Reason.UNKNOWN, "Мобильное API не настроено на сервере бота")
                web_user = replace(user, api_mode=ApiMode.WEB)
                web = await self._ensure_logged_in(web_user, entry)
                mobile = await self._mobile_from_web(web_user, web)
                await _close_client(web)
                entry.client = mobile
                entry.keep_alive = False
                _apply_student(mobile, user)
                await self._persist(user.telegram_id, mobile)
            else:
                client, entry.client = entry.client, None
                await _close_client(client)
                await self._sessions.drop(user.telegram_id)

    async def with_web_once(self, user: User, call: Callable[[Any], Awaitable[Any]]) -> Any:
        """Разовый вход в веб-API по сохранённому паролю — для данных, которых
        нет в мобильном API (расписание звонков).

        Клиент живёт только на время вызова и в пул не попадает: мобильная
        сессия пользователя остаётся как была.
        """
        if not user.credentials.can_relogin:
            raise NetSchoolError(Reason.AUTH, "Для веб-API нужен сохранённый пароль")
        web_user = replace(user, api_mode=ApiMode.WEB)
        client = self._new_client(web_user, ApiMode.WEB)
        try:
            await self._login(web_user, client)
            _apply_student(client, user)
            return await call(client)
        except NetSchoolError:
            raise
        except Exception as exc:
            raise wrap(exc, context=f"разовый веб-вход {user.telegram_id}") from exc
        finally:
            try:
                await client.logout()
            except Exception as exc:
                logger.debug("Разовая веб-сессия %s не закрылась: %s", user.telegram_id, exc)
            await _close_client(client)

    async def _mobile_from_web(self, user: User, web: Any) -> Any:
        secret = self._settings.mobile_client_secret
        try:
            from netschoolpy import MobileNetSchool

            return await MobileNetSchool.from_web(web, client_secret=secret)
        except Exception as exc:
            if not user.credentials.can_relogin:
                raise wrap(exc, context=f"мобильный токен {user.telegram_id}") from exc
            logger.info("Код из веб-сессии %s не получен (%s), вход по паролю", user.telegram_id, exc)
        client = self._new_client(user, ApiMode.MOBILE)
        await self._login(replace(user, api_mode=ApiMode.MOBILE), client)
        return client

    def _new_client(self, user: User, mode: ApiMode) -> Any:
        proxy = self._settings.proxy_for(user.school.url)
        if mode is ApiMode.MYSCHOOL:
            return self._myschool_factory(proxy)
        if mode is ApiMode.MOBILE:
            return self._mobile_factory(user.school.url, proxy, self._settings.mobile_client_secret)
        return self._client_factory(user.school.url, proxy)

    async def _entry_for(self, telegram_id: int) -> _Entry:
        async with self._registry_lock:
            entry = self._entries.get(telegram_id)
            if entry is None:
                entry = _Entry(client=None, last_used=dt.datetime.now(), lock=asyncio.Lock())
                self._entries[telegram_id] = entry
            return entry

    async def _ensure_logged_in(self, user: User, entry: _Entry) -> Any:
        entry.keep_alive = (
            user.credentials.login_type.is_gosuslugi and user.effective_api_mode is ApiMode.WEB
        )
        if entry.client is not None and _client_mode(entry.client) is not user.effective_api_mode:
            # Режим сменили, а в пуле остался клиент другого API.
            await _close_client(entry.client)
            entry.client = None
        relogin = user.credentials.can_relogin and not user.credentials.login_type.is_gosuslugi
        if entry.client is not None:
            alive = await self._check(entry.client)
            if alive or (alive is None and not relogin):
                return entry.client
            if alive is None:
                # Сервер ответил 5xx. Старые серверы (net.mephi3.ru, 5.17) так
                # отвечают на протухшую сессию — и клиент, которого раз в пять
                # минут трогает слежение за почтой, считался живым вечно.
                # Новый вход по паролю это различает: при настоящем сбое он
                # тоже не пройдёт, и прежний клиент останется в пуле.
                entry.client = await self._replace_by_login(user, entry.client)
                return entry.client
            await _close_client(entry.client)
            entry.client = None

        client = self._new_client(user, user.effective_api_mode)

        try:
            try:
                restored = await self._restore(user.telegram_id, client)
            except NetSchoolError as error:
                unclear = error.reason is Reason.UNKNOWN or _server_answered_5xx(error)
                if not unclear or not relogin:
                    raise
                # Непонятный ответ (или 5xx, см. выше) ещё не значит, что токен
                # мёртв, но и вечно сидеть с ошибкой нельзя: пробуем войти по
                # паролю новым клиентом. Сохранённая сессия заменится только
                # после удачного входа.
                logger.info("Сессия %s не проверилась (%s), входим по паролю", user.telegram_id, error)
                await _close_client(client)
                client = self._new_client(user, user.effective_api_mode)
                restored = False
            if restored:
                # import_session сам проверил сессию: 5xx сразу после него
                # о токене ничего не говорит.
                if await self._check(client) is not False:
                    _apply_student(client, user)
                    entry.client = client
                    return client
                # Сохранённая сессия протухла — она больше не пригодится.
                await self._sessions.drop(user.telegram_id)

            await self._login(user, client)
            _apply_student(client, user)
            await self._persist(user.telegram_id, client)
            entry.client = client
            return client
        except BaseException:
            await _close_client(client)
            raise

    async def _replace_by_login(self, user: User, old: Any) -> Any:
        """Войти по паролю новым клиентом и отдать его вместо `old`.

        Если вход не удался, `old` не трогаем, а ошибка входа уходит наверх.
        """
        client = self._new_client(user, user.effective_api_mode)
        try:
            await self._login(user, client)
        except BaseException:
            await _close_client(client)
            raise
        logger.info("Сессия %s отвечала 5xx, а вход по паролю прошёл — сессия заменена", user.telegram_id)
        await _close_client(old)
        _apply_student(client, user)
        await self._persist(user.telegram_id, client)
        return client

    async def _restore(self, telegram_id: int, client: Any) -> bool:
        payload = await self._sessions.load(telegram_id)
        if not payload:
            return False
        if _client_mode(client) is ApiMode.MYSCHOOL:
            return await self._restore_myschool(telegram_id, client, payload)
        try:
            await client.import_session(payload)
            return True
        except (ValueError, KeyError, TypeError) as exc:
            # Сохранённая запись испорчена (не JSON, нет токена) — сервер тут
            # ни при чём, и пользы от неё уже не будет.
            logger.warning("Сохранённая сессия %s испорчена: %r", telegram_id, exc)
            await self._sessions.drop(telegram_id)
            return False
        except Exception as exc:
            from netschoolpy import exceptions as ns_errors

            # «Сервер недоступен» (5xx, обрыв) библиотека говорит типом — текст
            # тут не важен. 12.10 на техработах Мордовии сервер отвечал 500 с
            # «не авторизован» в тексте, и по тексту 14 живых сессий выбросили:
            # троим (Госуслуги) пришлось входить заново.
            if isinstance(exc, ns_errors.ServerUnavailable):
                raise NetSchoolError(Reason.SERVER_UNAVAILABLE,
                                     f"восстановление {telegram_id}: сервер недоступен") from exc
            # Токен умирает только по ответу «не принят» (401, SessionExpired
            # без сетевой причины). Техработы, 5xx, таймауты и HTML вместо
            # JSON о токене ничего не говорят — его сохраняем.
            # netschoolpy заворачивает в SessionExpired любую ошибку проверки,
            # включая таймаут. Судим по тексту: из-за сетевого сбоя сессию не
            # выбрасываем — для Госуслуг это означало бы новый вход с кодом.
            # Префикс «Сессия истекла или невалидна:» сам похож на ошибку
            # входа, поэтому классифицируем исходную причину после него.
            cause = Exception(str(exc).split(": ", 1)[-1])
            reason = classify(cause)
            if reason is not Reason.AUTH:
                raise wrap(cause, context=f"восстановление {telegram_id}") from exc
            if _client_mode(client) is ApiMode.MOBILE and _mobile_token_valid(payload):
                # Токен мобильного API выдаётся на 60 дней, и досрочно его не
                # отзывают: отказ в действующем токене — сбой сервера. Раньше
                # токен выбрасывали и входили по паролю, а при сломанном входе
                # «Сетевого города» человек получал «смените пароль».
                raise NetSchoolError(Reason.SERVER_UNAVAILABLE,
                                     f"восстановление {telegram_id}: мобильное API не приняло действующий токен") from exc
            logger.info("Сохранённая сессия %s не восстановилась: %s", telegram_id, exc)
            await self._sessions.drop(telegram_id)
            return False

    async def _restore_myschool(self, telegram_id: int, client: Any, payload: str) -> bool:
        from myschoolpy import exceptions as ms

        try:
            await client.import_session(payload)
            return True
        except (ValueError, KeyError, TypeError) as exc:
            logger.warning("Сохранённая сессия %s испорчена: %r", telegram_id, exc)
            await self._sessions.drop(telegram_id)
            return False
        except ms.SessionExpired:
            # Токен «Моей школы» живёт часы: отказ — это конец срока, а не сбой.
            logger.info("Токен «Моей школы» %s истёк", telegram_id)
            await self._sessions.drop(telegram_id)
            return False
        except ms.ServerUnavailable as exc:
            raise NetSchoolError(Reason.SERVER_UNAVAILABLE,
                                 f"восстановление {telegram_id}: «Моя школа» недоступна") from exc

    async def _persist(self, telegram_id: int, client: Any) -> None:
        try:
            payload = client.export_session()
        except Exception as exc:
            logger.debug("Не удалось выгрузить сессию %s: %s", telegram_id, exc)
            return
        if payload:
            try:
                await self._sessions.save(telegram_id, payload)
            except Exception:
                logger.exception("Не удалось сохранить сессию %s", telegram_id)

    async def _login(self, user: User, client: Any) -> None:
        if user.credentials.login_type.is_gosuslugi:
            # Вход через Госуслуги нельзя повторить без участия человека:
            # он требует кода или подтверждения в приложении.
            if user.effective_api_mode is ApiMode.MYSCHOOL:
                raise NetSchoolError(
                    Reason.AUTH,
                    "Вход в «Мою школу» истёк. Войдите заново: /login",
                )
            if user.effective_api_mode is ApiMode.MOBILE:
                raise NetSchoolError(
                    Reason.AUTH,
                    "Токен мобильного API истёк. Войдите заново: /login",
                )
            raise NetSchoolError(
                Reason.AUTH,
                "Сессия Госуслуг истекла. Войдите заново: /login",
            )
        if not user.credentials.can_relogin:
            raise NetSchoolError(Reason.AUTH, "Не удалось восстановить вход в «Сетевой город». Для повторного входа используйте /login")
        # Почта, дневник и учительский журнал могут использовать разные клиенты.
        lock = self._password_locks.setdefault(user.telegram_id, asyncio.Lock())
        async with lock:
            if self._users is not None:
                rejected = await self._users.saved_password_rejected(user)
                if rejected:
                    raise NetSchoolError(Reason.CREDENTIALS, CREDENTIALS_MESSAGE)
                if rejected is None:
                    raise NetSchoolError(Reason.UNKNOWN, "Данные входа изменились. Обновите дневник.")
            try:
                with audit_login(user.telegram_id, LoginMethod.PASSWORD, user.effective_api_mode, automatic=True):
                    await client.login(
                        user.credentials.login,
                        user.credentials.password,
                        user.school.name,
                    )
            except Exception as exc:
                error = wrap(exc, context=f"вход {user.telegram_id}",
                             myschool=user.api_mode is ApiMode.MYSCHOOL)
                if self._users is not None and error.reason is Reason.CREDENTIALS:
                    await self._users.reject_saved_password(user)
                raise error from exc

    async def _check(self, client: Any) -> bool | None:
        """Принимает ли сервер сессию: True — да, False — нет, None — сервер
        ответил 5xx, и по ответу не понять.

        Недоступность сервера не означает протухшую сессию — в этом случае
        считаем её живой, чтобы не устраивать бессмысленный повторный вход.
        """
        # Веб-клиент netschoolpy.is_alive считает живой и сессию, на которую
        # сервер ответил 500, поэтому веб проверяем сами.
        check = getattr(client, "is_alive", None)
        if check is not None and _client_mode(client) in (ApiMode.MOBILE, ApiMode.MYSCHOOL):
            try:
                return bool(await check())
            except Exception as exc:
                return not wrap(exc).reason.needs_relogin
        try:
            response = await client._authed_get("student/diary/init")
        except Exception as exc:
            if wrap(exc).reason.needs_relogin:
                return False
            return None if _server_answered_5xx(exc) else True
        status = getattr(response, "status_code", 200)
        if status in (401, 403):
            return False
        return None if status >= 500 else True


def _mobile_token_valid(payload: str) -> bool:
    """Сохранённая сессия — мобильный токен, срок которого ещё не вышел."""
    try:
        data = json.loads(payload)
        if data.get("kind") != "mobile" or not data.get("access_token"):
            return False
        expires = dt.datetime.fromisoformat(data["expires_at"])
    except (ValueError, KeyError, TypeError, AttributeError):
        return False
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=dt.timezone.utc)
    return expires > dt.datetime.now(dt.timezone.utc)


# «Server error '500 …» — httpx, «сервер ответил 500» — netschoolpy. Сервер
# именно ответил, а не промолчал: таймауты и обрывы сюда не попадают.
_ANSWERED_5XX = re.compile(r"server error '5\d\d|сервер ответил 5\d\d", re.IGNORECASE)


def _server_answered_5xx(exc: BaseException) -> bool:
    """Ответил ли сервер школы ошибкой 5xx (по исключению или его причине)."""
    seen: set[int] = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        status = getattr(getattr(exc, "response", None), "status_code", None)
        if isinstance(status, int) and status >= 500:
            return True
        if _ANSWERED_5XX.search(str(exc)):
            return True
        exc = getattr(exc, "cause", None) or exc.__cause__
    return False


def _default_client_factory(url: str, proxy: str | None) -> Any:
    from netschoolpy import NetSchool

    return NetSchool(url, proxy=proxy) if proxy else NetSchool(url)


def _default_myschool_factory(proxy: str | None) -> Any:
    from .myschool import new_client

    return new_client(proxy)


def _client_mode(client: Any) -> ApiMode:
    if type(client).__name__ == "MySchool":
        return ApiMode.MYSCHOOL
    # У мобильного клиента есть маршруты, которых нет в веб-API.
    return ApiMode.MOBILE if hasattr(client, "classmeetings") else ApiMode.WEB


def _default_mobile_factory(url: str, proxy: str | None, client_secret: str) -> Any:
    from netschoolpy import MobileNetSchool

    return MobileNetSchool(url, proxy=proxy, client_secret=client_secret or None)


def _apply_student(client: Any, user: User) -> None:
    """Переключить клиент на выбранного ребёнка."""
    if user.selected_student_id is not None:
        client._student_id = int(user.selected_student_id)


async def _close_client(client: Any) -> None:
    """Закрыть клиент, не роняя вызывающий код.

    Здесь `except Exception` уместен: мы уже отпускаем ресурс, и ошибка
    закрытия не должна маскировать причину, по которой мы сюда попали.
    """
    if client is None:
        return
    try:
        http = getattr(client, "_http", None)
        if http is not None and hasattr(http, "aclose"):
            await http.aclose()
        elif hasattr(client, "close"):
            result = client.close()
            if asyncio.iscoroutine(result):
                await result
    except Exception as exc:
        logger.debug("Ошибка при закрытии клиента «Сетевого города»: %s", exc)
