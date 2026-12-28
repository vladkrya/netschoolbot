"""Тесты обработчиков бота.

Обработчики вызываются напрямую с поддельными объектами aiogram: контекст
приложения приходит параметром, а не берётся из глобальных переменных, как
в старой версии — благодаря этому их вообще можно вызвать в тесте.
"""

import datetime as dt
import asyncio
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.bot.handlers import auth, menu, settings as settings_handlers
from app.bot.handlers.settings import parse_interval, parse_quiet_hours
from app.bot.notifier import TelegramNotifier
from app.context import AppContext
from app.db.repositories import CaldavRepository
from app.domain.models import MarkKind, NotificationPrefs, QuietHours
from app.domain.records import MarkEvent, MarkRecord
from app.netschool.errors import NetSchoolError, Reason
from tests.test_repositories import make_user
from tests.test_watcher import FakeDiary, FakeNotifier, record


class FakeMessage:
    def __init__(self, text=""):
        self.text = text
        self.answers: list[tuple[str, dict]] = []
        self.deleted = False

    async def answer(self, text, **kwargs):
        self.answers.append((text, kwargs))
        return FakeMessage(text)

    async def answer_photo(self, photo, **kwargs):
        self.answers.append(("<фото>", kwargs))
        return FakeMessage("<фото>")

    async def edit_text(self, text, **kwargs):
        self.answers.append((text, kwargs))

    async def edit_reply_markup(self, **kwargs):
        self.answers.append(("<клавиатура>", kwargs))

    async def delete(self):
        self.deleted = True

    @property
    def texts(self) -> str:
        return "\n".join(text for text, _ in self.answers)


class FakeCallback:
    def __init__(self, data="", message=None):
        self.data = data
        self.message = message or FakeMessage()
        self.answered: list[str] = []

    async def answer(self, text="", **kwargs):
        self.answered.append(text)


@pytest.fixture
async def app(db, users, marks, sessions, miniapp, cache):
    from app.netschool.session import SessionPool
    from app.notifications.watcher import WatcherRegistry
    from app.settings import (
        NetSchoolSettings, PushSettings, Settings, TelegramSettings, WebSettings,
    )
    from pathlib import Path

    diary = FakeDiary()
    notifier = FakeNotifier()
    watchers = WatcherRegistry(users=users, state=marks, diary=diary, notifier=notifier)
    settings = Settings(
        data_dir=Path("/tmp"),
        db_path=Path("/tmp/x.sqlite3"),
        telegram=TelegramSettings(bot_token="t", admin_id=1),
        web=WebSettings(
            enabled=True, host="127.0.0.1", port=8283,
            public_url="https://example.ru", miniapp_path="/mini",
            token_ttl=900, login_code_ttl=600,
            cache_fresh_seconds=3600,
        ),
        push=PushSettings(public_key="", private_key="", subject=""),
        netschool=NetSchoolSettings(
            default_check_interval=300, session_ttl=1800, http_timeout=20,
            blocked_host_ttl=600, qr_login_ttl=60, fallback_proxy="",
        ),
        debug=False,
        caldav_enabled=False,
    )
    context = AppContext(
        settings=settings, db=db, users=users, state=marks, sessions=sessions,
        miniapp=miniapp, cache=cache,
        pool=SessionPool(settings.netschool, sessions),
        diary=diary, watchers=watchers,
    )
    yield context
    await watchers.stop_all()


@pytest.fixture
async def login_state():
    from aiogram.fsm.context import FSMContext
    from aiogram.fsm.storage.base import StorageKey
    from aiogram.fsm.storage.memory import MemoryStorage

    storage = MemoryStorage()
    state = FSMContext(storage, StorageKey(bot_id=1, chat_id=1, user_id=1))
    await state.set_state(auth.Login.method)
    await state.update_data(url="https://school.example", school="Школа 13")
    yield state
    await storage.close()


@pytest.mark.parametrize("query", ["9", "школа 9", "Школа №9", "школа номер9"])
async def test_school_search_number_prioritizes_schools_and_pages(query, app, login_state, monkeypatch):
    schools = [
        SimpleNamespace(name=f"Детский сад №{n}9", short_name=f"МБДОУ №{n}9")
        for n in range(25)
    ] + [SimpleNamespace(name='МОУ "Средняя школа номер9"', short_name="МОУ СШ №9")]
    lookup = AsyncMock(return_value=schools)
    monkeypatch.setattr("netschoolpy.search_schools", lookup)
    await login_state.set_state(auth.Login.school_query)
    message = FakeMessage(query)
    await auth.search_school(message, login_state, app)
    assert lookup.await_args.args[1] == "9"
    keyboard = message.answers[-1][1]["reply_markup"].inline_keyboard
    assert keyboard[0][0].text == "🏫 МОУ СШ №9"
    assert len((await login_state.get_data())["schools"]) == 26
    assert keyboard[8][1].text == "1 из 4"
    callback = FakeCallback("school:page:3", message)
    await auth.choose_school(callback, login_state, make_user(1))
    last_page = message.answers[-1][1]["reply_markup"].inline_keyboard
    assert last_page[0][0].callback_data == "school:24"
    assert last_page[2][1].text == "4 из 4"
    assert await login_state.get_state() == auth.Login.school_choice.state


class TestQrRetry:
    @pytest.mark.parametrize("error", [asyncio.TimeoutError(), RuntimeError("ESIA QR expired")])
    async def test_expiration_keeps_school_and_retry_logs_in(self, app, users, login_state, monkeypatch, error):
        attempts = []
        clients = []

        class FakeClient:
            def __init__(self, url, **kwargs):
                self.url = url
                self._http = SimpleNamespace(aclose=AsyncMock())
                clients.append(self)

            async def login_via_gosuslugi_qr(self, **kwargs):
                attempts.append((self.url, kwargs["school"]))
                await kwargs["qr_callback"](f"gosuslugi://qr-{len(attempts)}")
                if len(attempts) == 1:
                    raise error

            def export_session(self):
                return '{"session": "new"}'

        monkeypatch.setattr("netschoolpy.NetSchool", FakeClient)
        finish = AsyncMock()
        monkeypatch.setattr(auth, "_finish_login", finish)
        user = await users.get_or_create(1)
        message = FakeMessage()
        await auth.login_by_qr(FakeCallback("login:qr", message), login_state, user, app)

        assert await login_state.get_state() == auth.Login.qr_retry.state
        assert (await login_state.get_data())["school"] == "Школа 13"
        button = message.answers[-1][1]["reply_markup"].inline_keyboard[0][0]
        assert "новый QR-код" in button.text
        assert "/login" not in message.answers[-1][0]

        await auth.retry_qr(FakeCallback(button.callback_data, message), login_state, user, app)
        assert attempts == [("https://school.example", "Школа 13")] * 2
        assert len([text for text, _ in message.answers if text == "<фото>"]) == 2
        assert await login_state.get_state() is None
        assert await app.sessions.load(user.telegram_id) == '{"session": "new"}'
        finish.assert_awaited_once()
        for client in clients:
            client._http.aclose.assert_awaited_once()

    async def test_stale_or_busy_retry_does_not_request_new_code(self, app, users, login_state, monkeypatch):
        await login_state.update_data(qr_attempt="new")
        await login_state.set_state(auth.Login.qr_retry)
        run_qr = AsyncMock()
        monkeypatch.setattr(auth, "login_by_qr", run_qr)
        user = await users.get_or_create(1)
        callback = FakeCallback("login:qr_retry:old")
        await auth.retry_qr(callback, login_state, user, app)
        run_qr.assert_not_awaited()
        assert "устарела" in callback.answered[-1]
        await login_state.set_state(auth.Login.qr_pending)
        await auth.retry_qr(FakeCallback("login:qr_retry:new"), login_state, user, app)
        run_qr.assert_not_awaited()

    async def test_cancelled_attempt_does_not_restore_login_flow(self, login_state):
        await login_state.clear()
        message = FakeMessage()
        await auth._offer_qr_retry(FakeCallback(message=message), login_state, "old", "Истёк")
        assert await login_state.get_state() is None
        assert message.answers == []


class TestMenu:
    async def test_greeting_before_login(self, app, users):
        user = await users.get_or_create(1)
        message = FakeMessage()
        await menu.show_menu(message, user, app)
        assert "login" in message.texts
        assert "ещё не вошли" in message.texts

    async def test_unrecognized_message_before_login(self, users):
        message = FakeMessage("привет")
        await menu.unrecognized_message(message, await users.get_or_create(1))
        assert "ещё не вошли" in message.texts
        assert "/login" in message.texts

    async def test_unrecognized_message_after_login(self):
        message = FakeMessage("привет")
        await menu.unrecognized_message(message, make_user())
        assert message.answers == []

    async def test_menu_has_no_app_button_before_login(self, app, users):
        # Кнопка мини-приложения без выбранной школы вела бы в пустоту.
        user = await users.get_or_create(1)
        message = FakeMessage()
        await menu.show_menu(message, user, app)
        assert len(message.answers) == 1
        assert message.answers[-1][1]["reply_markup"].remove_keyboard is True

    async def test_menu_has_app_button_after_login(self, app, users):
        user = await users.save(make_user())
        message = FakeMessage()
        await menu.show_menu(message, user, app)
        assert message.answers[0][1]["reply_markup"].remove_keyboard is True
        rows = message.answers[-1][1]["reply_markup"].inline_keyboard
        assert rows[0][0].web_app is not None
        assert rows[0][0].style == "primary"
        assert rows[0][0].web_app.url == "https://example.ru/mini/"

    async def test_homework_requires_school(self, app, users):
        user = await users.get_or_create(1)
        message = FakeMessage()
        await menu.homework(message, user, app)
        assert "/login" in message.texts

    async def test_homework_lists_items(self, app, users):
        from app.domain.records import HomeworkRecord

        user = await users.save(make_user())
        today = user.today()
        app.diary.homework = [
            HomeworkRecord("Алгебра", d, "ДЗ", "Упр. 1")
            for d in menu.next_school_days(today)
        ]
        message = FakeMessage()
        await menu.homework(message, user, app)
        assert "Алгебра" in message.texts

    async def test_homework_done_toggle_syncs_with_app(self, app, users, marks):
        from app.domain.records import HomeworkRecord

        user = await users.save(make_user())
        day = menu.next_school_days(user.today())[0]
        item = HomeworkRecord("Алгебра", day, "ДЗ", "Упр. 1")
        app.diary.homework = [item]
        message = FakeMessage()
        await menu.homework(message, user, app)
        markup = message.answers[-1][1]["reply_markup"]
        assert markup.inline_keyboard[0][0].text.startswith("⬜")

        message.reply_markup = markup
        callback = FakeCallback(f"hwdone:{item.key}", message)
        await menu.toggle_homework_done(callback, user, app)
        assert await marks.done_homework(1) == {item.key}
        assert markup.inline_keyboard[0][0].text.startswith("✅")

        again = FakeMessage()
        await menu.homework(again, user, app)
        assert "✅ Алгебра" in again.texts

    async def test_netschool_error_is_shown_readably(self, app, users):
        user = await users.save(make_user())
        app.diary.error = NetSchoolError(Reason.AUTH, "Сессия истекла. Войдите: /login")
        message = FakeMessage()
        await menu.homework(message, user, app)
        assert "Сессия истекла" in message.texts

    async def test_grades_offers_subjects(self, app, users):
        user = await users.save(make_user())
        app.diary.marks = [record(0, subject="Алгебра"), record(1, subject="Химия")]
        message = FakeMessage()
        await menu.grades(message, user, app)
        assert "Выберите предмет" in message.texts
        cached, _ = await app.cache.get(1, "subjects")
        assert cached == ["Алгебра", "Химия"]

    async def test_subject_marks(self, app, users):
        user = await users.save(make_user())
        app.diary.marks = [record(0, subject="Алгебра"), record(1, subject="Химия")]
        await menu.grades(FakeMessage(), user, app)
        callback = FakeCallback("subject:0")
        await menu.subject_marks(callback, user, app)
        assert "Алгебра" in callback.message.texts

    async def test_stale_subject_index_is_handled(self, app, users):
        user = await users.save(make_user())
        await app.cache.put(1, "subjects", ["Алгебра"])
        callback = FakeCallback("subject:99")
        await menu.subject_marks(callback, user, app)
        assert "заново" in callback.message.texts

    async def test_statistics(self, app, users):
        user = await users.save(make_user(student_name="Иванов И."))
        app.diary.marks = [record(0), record(1)]
        message = FakeMessage()
        await menu.statistics(message, user, app)
        assert "Статистика" in message.texts

    async def test_app_opens_as_telegram_mini_app(self, app, users):
        """Кнопка должна открывать приложение внутри Telegram, а не в браузере."""
        user = await users.save(make_user())
        message = FakeMessage()
        await menu.open_miniapp(message, user, app)
        button = message.answers[-1][1]["reply_markup"].inline_keyboard[0][0]
        assert button.web_app is not None
        assert button.url is None
        assert button.web_app.url == "https://example.ru/mini/"

    async def test_install_opens_app_with_guide(self, app, users):
        """Многоразовой ссылки на сутки больше нет: приложение открывается с
        инструкцией, а одноразовую ссылку в браузер даёт оно само."""
        user = await users.save(make_user())
        message = FakeMessage()
        await menu.install_miniapp(message, user, app)
        button = message.answers[-1][1]["reply_markup"].inline_keyboard[0][0]
        assert button.web_app.url == "https://example.ru/mini/?open=install"
        assert "15 минут" in message.texts and "один раз" in message.texts

    async def test_app_requires_school(self, app, users):
        user = await users.get_or_create(1)
        message = FakeMessage()
        await menu.open_miniapp(message, user, app)
        assert "/login" in message.texts

    async def test_app_reset_changes_token(self, app, users):
        user = await users.save(make_user())
        first = await app.miniapp.issue_token(1)
        await menu.miniapp_reset(FakeMessage(), user, app)
        assert await app.miniapp.resolve_token(first) is None

    async def test_status_mentions_pending_baseline(self, app, users, marks):
        user = await users.save(make_user())
        await marks.mark_baseline_pending(1, True)
        message = FakeMessage()
        await menu.status(message, user, app)
        assert "молча" in message.texts


class TestNextSchoolDays:
    def test_friday_rolls_into_monday(self):
        friday = dt.date(2026, 3, 6)
        days = menu.next_school_days(friday)
        assert days == [dt.date(2026, 3, 6), dt.date(2026, 3, 9), dt.date(2026, 3, 10)]

    def test_saturday_starts_on_monday(self):
        days = menu.next_school_days(dt.date(2026, 3, 7))
        assert days[0] == dt.date(2026, 3, 9)

    def test_always_three_weekdays(self):
        for offset in range(14):
            days = menu.next_school_days(dt.date(2026, 3, 2) + dt.timedelta(days=offset))
            assert len(days) == 3
            assert all(d.weekday() < 5 for d in days)


class TestSettingsToggles:
    async def test_toggle_starts_watcher(self, app, users):
        user = await users.save(make_user(enabled=False))
        await settings_handlers.toggle(FakeCallback("toggle:enabled"), user, app)
        # Флаг и реально запущенная задача больше не расходятся.
        assert (await users.get(1)).enabled is True
        assert app.watchers.running == {1}

    async def test_toggle_off_stops_watcher(self, app, users):
        user = await users.save(make_user(enabled=True))
        await app.watchers.start(1)
        await settings_handlers.toggle(FakeCallback("toggle:enabled"), user, app)
        assert app.watchers.running == set()

    async def test_toggle_notification_flag(self, app, users):
        user = await users.save(make_user(notifications=NotificationPrefs(changes=True)))
        await settings_handlers.toggle(FakeCallback("toggle:changes"), user, app)
        assert (await users.get(1)).notifications.changes is False

    async def test_unknown_toggle_is_reported(self, app, users):
        user = await users.save(make_user())
        callback = FakeCallback("toggle:чепуха")
        await settings_handlers.toggle(callback, user, app)
        assert callback.answered == ["Не знаю такой настройки"]

    async def test_interval_change_restarts_watcher(self, app, users):
        user = await users.save(make_user(enabled=True, check_interval=300))
        await app.watchers.start(1)
        await settings_handlers.set_interval(FakeCallback("interval:600"), user, app)
        assert (await users.get(1)).check_interval == 600
        assert app.watchers.running == {1}


class TestChildSwitching:
    async def test_switch_resets_tracking(self, app, users, marks):
        from app.domain.models import Student
        from app.domain.records import TrackedMark

        user = await users.save(
            make_user(
                available_students=(Student(10, "А"), Student(11, "Б")),
                selected_student_id=10,
            )
        )
        r = record(0)
        await marks.replace_marks(1, {r.identity: TrackedMark(r)})

        await settings_handlers.set_child(FakeCallback("child:11"), user, app)

        updated = await users.get(1)
        assert updated.selected_student_id == 11
        assert updated.student_name == "Б"
        # Иначе журнал второго ребёнка приехал бы как «новые оценки».
        assert await marks.load_marks(1) == {}
        assert await marks.is_baseline_pending(1) is True

    async def test_unknown_child_is_rejected(self, app, users):
        from app.domain.models import Student

        user = await users.save(make_user(available_students=(Student(10, "А"),)))
        callback = FakeCallback("child:999")
        await settings_handlers.set_child(callback, user, app)
        assert callback.answered == ["Такого ученика нет в списке"]


class TestLogout:
    async def test_logout_ends_school_login_but_keeps_app_link(self, app, users, marks, sessions):
        user = await users.save(make_user())
        await sessions.save(1, "{}")
        token = await app.miniapp.issue_token(1)
        await CaldavRepository(app.db).create(1)
        await app.watchers.start(1)

        await settings_handlers.logout(FakeMessage(), user, app)

        updated = await users.get(1)
        assert updated.enabled is False
        assert updated.school.url == ""
        assert await sessions.load(1) is None
        # Приложение на телефоне и календарь остаются: войти можно заново.
        assert await app.miniapp.resolve_token(token) == 1
        assert await CaldavRepository(app.db).get(1) is not None
        assert app.watchers.running == set()


class TestParsing:
    @pytest.mark.parametrize(
        "raw,expected",
        [("10м", 600), ("10m", 600), ("1ч", 3600), ("600", 600), ("30s", 30), ("чушь", None), ("", None)],
    )
    def test_interval(self, raw, expected):
        assert parse_interval(raw) == expected

    @pytest.mark.parametrize(
        "raw,start,end",
        [
            ("22:00-07:00", dt.time(22), dt.time(7)),
            ("22:00 – 07:00", dt.time(22), dt.time(7)),
            ("9-18", dt.time(9), dt.time(18)),
        ],
    )
    def test_quiet_hours(self, raw, start, end):
        window = parse_quiet_hours(raw)
        assert window is not None
        assert (window.start, window.end) == (start, end)

    @pytest.mark.parametrize("raw", ["чушь", "22:00", "25:00-30:00", ""])
    def test_bad_quiet_hours(self, raw):
        assert parse_quiet_hours(raw) is None


class TestQuietHoursWindow:
    def test_window_across_midnight(self):
        window = QuietHours(dt.time(22), dt.time(7))
        assert window.covers(dt.time(23)) is True
        assert window.covers(dt.time(3)) is True
        assert window.covers(dt.time(12)) is False

    def test_normal_window(self):
        window = QuietHours(dt.time(9), dt.time(18))
        assert window.covers(dt.time(12)) is True
        assert window.covers(dt.time(20)) is False

    def test_boundaries(self):
        window = QuietHours(dt.time(22), dt.time(7))
        assert window.covers(dt.time(22)) is True
        assert window.covers(dt.time(7)) is False

    def test_disabled(self):
        assert QuietHours().covers(dt.time(3)) is False


class TestTelegramNotifier:
    class Bot:
        def __init__(self, error=None):
            self.sent: list[tuple[int, str]] = []
            self.error = error

        async def send_message(self, chat_id, text, **kwargs):
            if self.error:
                error, self.error = self.error, None
                raise error
            self.sent.append((chat_id, text))

    async def test_few_events_sent_separately(self, users, monkeypatch):
        import app.bot.notifier as module

        monkeypatch.setattr(module.asyncio, "sleep", _no_sleep)
        bot = self.Bot()
        user = await users.save(make_user())
        notifier = TelegramNotifier(bot, users)
        events = [MarkEvent(MarkKind.NEW, record(i)) for i in range(3)]
        await notifier.send_mark_events(user, events)
        assert len(bot.sent) == 3

    async def test_many_events_become_digest(self, users):
        bot = self.Bot()
        user = await users.save(make_user())
        notifier = TelegramNotifier(bot, users)
        events = [MarkEvent(MarkKind.NEW, record(i)) for i in range(10)]
        await notifier.send_mark_events(user, events)
        assert len(bot.sent) == 1
        assert "Изменения в оценках" in bot.sent[0][1]

    async def test_push_goes_out_even_when_telegram_fails_and_only_once(self, users):
        from aiogram.exceptions import TelegramNetworkError

        class Push:
            def __init__(self):
                self.sent = []

            async def send(self, telegram_id, title, body, kind=""):
                self.sent.append((telegram_id, title, body))
                return 1

        push = Push()
        bot = self.Bot(error=TelegramNetworkError(method=None, message="record layer failure"))
        user = await users.save(make_user())
        notifier = TelegramNotifier(bot, users, push)
        events = [MarkEvent(MarkKind.NEW, record())]
        with pytest.raises(TelegramNetworkError):
            await notifier.send_mark_events(user, events)
        # Telegram лёг — push уже на телефоне, а не ждёт его.
        assert len(push.sent) == 1
        # Повтор из очереди: Telegram дошёл, push второй раз не шлём.
        await notifier.send_mark_events(user, events)
        assert len(bot.sent) == 1
        assert len(push.sent) == 1

    async def test_blocked_user_is_disabled(self, users):
        from aiogram.exceptions import TelegramForbiddenError

        bot = self.Bot(error=TelegramForbiddenError(method=None, message="bot was blocked"))
        user = await users.save(make_user(enabled=True))
        notifier = TelegramNotifier(bot, users)
        await notifier.send_mark_events(user, [MarkEvent(MarkKind.NEW, record())])
        # Иначе такой пользователь навсегда остаётся в цикле и на каждом
        # круге даёт ошибку в логах.
        assert (await users.get(1)).enabled is False

    async def test_rate_limit_is_retried_once(self, users, monkeypatch):
        import app.bot.notifier as module
        from aiogram.exceptions import TelegramRetryAfter

        monkeypatch.setattr(module.asyncio, "sleep", _no_sleep)
        bot = self.Bot(
            error=TelegramRetryAfter(method=None, message="flood", retry_after=1)
        )
        user = await users.save(make_user())
        notifier = TelegramNotifier(bot, users)
        await notifier.send_mark_events(user, [MarkEvent(MarkKind.NEW, record())])
        assert len(bot.sent) == 1

    class Push:
        def __init__(self):
            self.sent: list[tuple[int, str, str]] = []

        async def send(self, telegram_id, title, body, kind=""):
            self.sent.append((telegram_id, title, body))

    async def test_telegram_off_leaves_only_push(self, users):
        from dataclasses import replace

        bot, push = self.Bot(), self.Push()
        user = await users.save(make_user())
        user = await users.save(replace(user, notifications=replace(user.notifications, telegram=False)))
        assert (await users.get(user.telegram_id)).notifications.telegram is False
        notifier = TelegramNotifier(bot, users, push=push)
        await notifier.send_mark_events(user, [MarkEvent(MarkKind.NEW, record())])
        await notifier.send_text(user, "Замены", push=("Изменения в расписании", "завтра"))
        assert bot.sent == []
        assert [title for _, title, _ in push.sent] == ["Новые оценки", "Изменения в расписании"]

    async def test_service_messages_ignore_channel(self, users):
        from dataclasses import replace

        bot = self.Bot()
        user = await users.save(make_user())
        user = replace(user, notifications=replace(user.notifications, telegram=False))
        notifier = TelegramNotifier(bot, users)
        await notifier.send_error(user, NetSchoolError(Reason.AUTH, "нет входа"))
        assert len(bot.sent) == 1

    async def test_relogin_notice_has_buttons(self, users):
        sent = []

        class Bot:
            async def send_message(self, chat_id, text, **kwargs):
                sent.append(kwargs.get("reply_markup"))

        user = await users.save(make_user())
        notifier = TelegramNotifier(Bot(), users)
        await notifier.send_error(user, NetSchoolError(Reason.CREDENTIALS, "Пароль сменили. Войти заново: /login"))
        await notifier.send_error(user, NetSchoolError(Reason.SERVER_UNAVAILABLE, "нет связи"))
        buttons = [b.callback_data for row in sent[0].inline_keyboard for b in row]
        assert buttons == ["relogin:start", "relogin:keep"]
        assert not hasattr(sent[1], "inline_keyboard")


async def _no_sleep(_seconds):
    return None


class TestPushDelivery:
    class Push:
        def __init__(self, error=None):
            self.sent = []
            self.error = error

        async def send(self, telegram_id, title, body, url="", kind=""):
            if self.error:
                raise self.error
            self.sent.append((telegram_id, title, body))
            return 1

    async def test_push_accompanies_telegram(self, users):
        bot = TestTelegramNotifier.Bot()
        push = self.Push()
        user = await users.save(make_user())
        notifier = TelegramNotifier(bot, users, push)
        await notifier.send_mark_events(user, [MarkEvent(MarkKind.NEW, record())])
        assert len(bot.sent) == 1
        assert len(push.sent) == 1

    async def test_homework_push_shows_due_dates(self, users):
        from datetime import date
        from app.domain.records import HomeworkRecord

        push = self.Push()
        user = await users.save(make_user())
        notifier = TelegramNotifier(TestTelegramNotifier.Bot(), users, push)
        await notifier.send_homework(user, [
            HomeworkRecord("Алгебра", date(2026, 11, 20), "ДЗ", "№ 1"),
            HomeworkRecord("Алгебра", date(2026, 11, 23), "ДЗ", "№ 2"),
        ])
        assert push.sent == [(user.telegram_id, "Новые задания", "Алгебра · на 20.11, Алгебра · на 23.11")]

    async def test_push_failure_does_not_break_telegram(self, users):
        bot = TestTelegramNotifier.Bot()
        push = self.Push(error=RuntimeError("сервис push недоступен"))
        user = await users.save(make_user())
        notifier = TelegramNotifier(bot, users, push)
        await notifier.send_mark_events(user, [MarkEvent(MarkKind.NEW, record())])
        # Telegram-сообщение ушло, несмотря на сбой push.
        assert len(bot.sent) == 1

    async def test_no_push_configured_is_fine(self, users):
        bot = TestTelegramNotifier.Bot()
        user = await users.save(make_user())
        notifier = TelegramNotifier(bot, users, None)
        await notifier.send_mark_events(user, [MarkEvent(MarkKind.NEW, record())])
        assert len(bot.sent) == 1


class TestLoginSteps:
    async def test_regions_are_paged(self):
        regions = [f"Регион {i}" for i in range(20)]
        first = auth._regions_keyboard(regions, 0).inline_keyboard
        assert [row[0].text for row in first[:auth.REGIONS_PER_PAGE]] == regions[:auth.REGIONS_PER_PAGE]
        nav = first[auth.REGIONS_PER_PAGE]
        assert [b.text for b in nav] == ["◀️", "1 из 3", "▶️"]
        assert nav[0].callback_data == "region:page:2" and nav[2].callback_data == "region:page:1"
        last = auth._regions_keyboard(regions, 2).inline_keyboard
        # Номер в callback — индекс во всём списке, а не на странице.
        assert last[0][0].text == "Регион 16" and last[0][0].callback_data == "region:16"
        assert len(last) == 4 + 4

    async def test_page_button_edits_keyboard(self, login_state):
        await login_state.set_state(auth.Login.region)
        await login_state.update_data(regions=[f"Регион {i}" for i in range(20)])
        callback = FakeCallback("region:page:1")
        await auth.choose_region(callback, login_state)
        (_, kwargs), = callback.message.answers
        assert kwargs["reply_markup"].inline_keyboard[0][0].text == "Регион 8"
        assert await login_state.get_state() == auth.Login.region.state

    async def test_next_step_deletes_previous(self, login_state):
        deleted = []
        bot = SimpleNamespace(delete_message=AsyncMock(side_effect=lambda chat, mid: deleted.append((chat, mid))))

        class Sent(FakeMessage):
            def __init__(self, text="", message_id=0):
                super().__init__(text)
                self.message_id, self.bot, self.chat = message_id, bot, SimpleNamespace(id=7)
                self._next = message_id

            async def answer(self, text, **kwargs):
                self.answers.append((text, kwargs))
                self._next += 1
                return Sent(text, self._next)

        message = Sent(message_id=100)
        await auth._step(message, login_state, "шаг 1")
        assert deleted == []
        await auth._step(message, login_state, "шаг 2")
        assert deleted == [(7, 101)]
        await auth._drop_step(message, login_state)
        assert deleted == [(7, 101), (7, 102)]


class TestOtpDuringPasswordStep:
    async def test_code_goes_to_waiting_login_not_password_handler(self, login_state):
        await login_state.set_state(auth.Login.password)
        future = asyncio.get_running_loop().create_future()
        auth._PENDING_OTP[5] = future
        try:
            message = FakeMessage("123456")
            message.from_user = SimpleNamespace(id=5)
            await auth.receive_password(message, login_state, None, None)
            assert future.result() == "123456" and message.deleted
            assert await login_state.get_state() == auth.Login.password.state
        finally:
            auth._PENDING_OTP.pop(5, None)

    async def test_myschool_credentials_error_names_gosuslugi(self):
        from myschoolpy import exceptions as ms
        from app.netschool.errors import login_message, wrap
        text = login_message(wrap(ms.ESIAInvalidCredentials("Ошибка ЕСИА: Неверный пароль")))
        assert "Госуслуг" in text and "Сетевого" not in text


class TestMyschoolMessages:
    def test_unexpected_error_names_myschool(self):
        from app.netschool.errors import wrap
        assert "Моей школы" in wrap(ValueError("x"), myschool=True).user_message
        assert "Сетевого города" in wrap(ValueError("x")).user_message


class TestMyschoolTexts:
    def test_settings_hide_mail_and_api_for_myschool(self):
        from app.bot import keyboards
        from app.domain.models import ApiMode
        user = make_user()
        def texts(u):
            return [b.text for row in keyboards.settings_menu(u).inline_keyboard for b in row]
        assert any("почта" in t for t in texts(user))
        ms = replace(user, api_mode=ApiMode.MYSCHOOL)
        shown = texts(ms)
        assert not any("почта" in t for t in shown) and not any("API" in t for t in shown)
        assert any("Моей школы" in t for t in shown)

    async def test_changeapi_is_refused_for_myschool(self):
        from app.bot.handlers import settings as settings_handlers
        from app.domain.models import ApiMode
        user = replace(make_user(), api_mode=ApiMode.MYSCHOOL)
        message = FakeMessage()
        await settings_handlers.change_api(message, user, None)
        assert "Моей школы" in message.texts
