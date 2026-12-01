"""Команды администратора (TG_ADMIN_ID). Остальным они не отвечают."""

from __future__ import annotations

import html
import re
import time

from aiogram import Bot, Router
from aiogram.filters import Command, CommandObject
from aiogram.types import Message

from ...accounts import WEB_ID_BASE, has_telegram
from ...context import AppContext
from .common import reply

router = Router(name="admin")

DESIGNS = {"min": "min", "v3": "min (старое имя)", "new": "новый", "classic": "старый"}
LOGINS = {"telegram": "только Telegram", "both": "Telegram и почта", "email": "только почта"}
PLACES = {"telegram": "только в Telegram", "both": "в Telegram и в браузере", "browser": "только в браузере"}


def _is_admin(message: Message, app: AppContext) -> bool:
    admin = app.settings.telegram.admin_id
    return bool(admin) and message.from_user is not None and message.from_user.id == admin


def _num(n: int) -> str:
    """1234 → «1 234» (неразрывный пробел)."""
    return f"{n:,}".replace(",", "\u00a0")


def _pct(n: int, total: int) -> str:
    if not total:
        return "—"
    share = n * 100 / total
    return "&lt;1%" if 0 < share < 1 else f"{round(share)}%"


def _split(counts: dict[str, int], names: dict[str, str]) -> str:
    total = sum(counts.values())
    if not total:
        return "—"
    return ", ".join(f"{names.get(key, key)} {_num(n)} ({_pct(n, total)})"
                     for key, n in sorted(counts.items(), key=lambda item: -item[1]))


def _groups(counts: dict[str, dict[str, int]], names: dict[str, str], *, fresh: bool) -> list[str]:
    """Строки групп: число, доля от всех в разбивке и (fresh) новые за 7 дней."""
    total = sum(item["n"] for item in counts.values())
    lines = []
    for key, name in names.items():
        item = counts[key]
        line = f"• {name}: <b>{_num(item['n'])}</b> ({_pct(item['n'], total)})"
        if fresh:
            line += f" · +{_num(item['new'])}"
        lines.append(line)
    return lines


@router.message(Command("adminstats"))
async def admin_stats(message: Message, app: AppContext) -> None:
    if not _is_admin(message, app):
        return
    await reply(message, await stats_report(app))


async def stats_report(app: AppContext) -> str:
    """Сводка: пользователи, способ входа, где открывают приложение,
    активность, опрос. HTML Telegram — его же показывает «Администрирование»."""
    db = app.db
    now = time.time()
    users = await db.fetch_one("SELECT COUNT(*) AS n, SUM(enabled) AS on_ FROM users")
    push = await db.fetch_one("SELECT COUNT(DISTINCT telegram_id) AS n FROM push_subscriptions")
    audience = await app.miniapp.audience_stats(now, WEB_ID_BASE)
    login, email = audience["login"], audience["email"]
    total = users["n"]
    fresh = sum(item["new"] for item in login.values())

    lines = [
        "📊 <b>Статистика</b>",
        "",
        f"👥 <b>Пользователи: {_num(total)}</b>",
        f"• новых за 7 дней: +{_num(fresh)}",
        f"• проверяют оценки: {_num(users['on_'] or 0)} ({_pct(users['on_'] or 0, total)})",
        f"• с push в браузере: {_num(push['n'])}",
        "",
        "🔑 <b>Как входят</b> <i>(+ новые за 7 дней)</i>",
        *_groups(login, LOGINS, fresh=True),
        f"Почта привязана: {_num(email['linked'])}, подтверждена: {_num(email['verified'])}"
        f" ({_pct(email['verified'], email['linked'])})",
        "",
        "📱 <b>Где открывают веб-версию</b>",
    ]
    for period, title in (("all", "За всё время"), ("month", "За 30 дней")):
        places = audience["places"][period]
        opened = sum(item["n"] for item in places.values())
        lines.append(f"<u>{title}</u>: {_num(opened)}" + (" <i>(+ новые за 7 дней)</i>" if period == "all" else ""))
        if not opened:
            continue
        lines.extend(_groups(places, PLACES, fresh=period == "all"))
        pwa = sum(item["pwa"] for item in places.values())
        lines.append(f"Установленное приложение (экран «Домой»): {_num(pwa)}")

    lines.append("")
    day, week, month = await app.miniapp.active_account_counts(now)
    lines.append("📈 <b>Активные аккаунты</b> <i>(открывали приложение)</i>")
    lines.append(f"• за сутки {_num(day)}, за неделю {_num(week)}, за месяц {_num(month)}")
    spooky = []
    for label, days in (("сутки", 1), ("неделю", 7), ("месяц", 30)):
        stats = await app.miniapp.visit_stats(now - days * 86400)
        halloween = stats["halloween"]
        if sum(halloween.values()):
            spooky.append(f"за {label} {_num(sum(halloween.values()))} "
                          f"(в новом {_num(halloween.get('new', 0))}, в старом {_num(halloween.get('classic', 0))})")
    main_host = app.settings.web.public_url.split("//")[-1].lower()
    hosts = []
    for label, days in (("сутки", 1), ("неделю", 7), ("месяц", 30)):
        split = await app.miniapp.host_stats(now - days * 86400, main_host)
        hosts.append(f"за {label} {_num(split['new'])} / {_num(split['old'])}"
                     + (f" (на обоих {_num(split['both'])})" if split["both"] else ""))
    lines.append(f"• адрес {main_host} / прежние: " + ", ".join(hosts))
    lines.append(f"• дизайн за месяц: {_split(stats['design'], DESIGNS)}")
    if spooky:
        lines.append("")
        lines.append("🎃 <b>С хеллоуинским оформлением</b>")
        lines.extend(f"• {item}" for item in spooky)

    survey = await app.miniapp.survey_stats()
    if survey["shown"]:
        lines.append("")
        lines.append("💬 <b>Опрос «нравится ли приложение»</b>")
        lines.append(f"• показан: {_num(survey['shown'])}, ответили: {_num(survey['answered'])}"
                     f" ({_pct(survey['answered'], survey['shown'])}), отказались: {_num(survey['declined'])}")
        if survey["answered"]:
            lines.append(f"• средняя оценка: {survey['average']:.1f} из 10")
            lines.append("• оценки: " + ", ".join(f"{score} — {n}" for score, n in sorted(survey["scores"].items())))
    return "\n".join(lines)


WIDGET_MODES = {
    "main": "основной бот",
    "reserve": "резервный бот (NETSCHOOL_TG_LOGIN_BOT_TOKEN)",
    "off": "выключен",
}


async def widget_mode(app: AppContext) -> str:
    """main, reserve или off — какой бот сейчас у Login Widget."""
    from ...db.repositories import AppFlagRepository
    from ...web.account import WIDGET_OFF_FLAG, widget_bot_token

    if await AppFlagRepository(app.db).get(WIDGET_OFF_FLAG):
        return "off"
    return "main" if await widget_bot_token(app) == app.settings.telegram.bot_token else "reserve"


async def set_widget_mode(app: AppContext, mode: str) -> None:
    from ...db.repositories import AppFlagRepository
    from ...web.account import WIDGET_MAIN_FLAG, WIDGET_OFF_FLAG

    flags = AppFlagRepository(app.db)
    await flags.set(WIDGET_OFF_FLAG, mode == "off")
    await flags.set(WIDGET_MAIN_FLAG, mode == "main")


@router.message(Command("tgwidget"))
async def tg_widget(message: Message, command: CommandObject, app: AppContext) -> None:
    """Вход на сайт и привязка Telegram через Login Widget: какой бот или выключить.

    Домен привязывается в BotFather (/setdomain) к одному боту — переключать
    сюда нужно на тот, к которому он сейчас привязан.
    """
    if not _is_admin(message, app):
        return
    from ...web.account import widget_bot_token

    mode = (command.args or "").strip().lower()
    if mode in WIDGET_MODES:
        await set_widget_mode(app, mode)

    domain = app.settings.web.login_widget_domain
    token = await widget_bot_token(app)
    state = WIDGET_MODES[await widget_mode(app)]
    lines = [
        "🔑 <b>Вход на сайт и привязка Telegram</b>",
        "",
        f"Сейчас: <b>{state}</b>" + (f", бот id {token.partition(':')[0]}" if token else ""),
        f"Домен: <code>{domain}</code>" if domain else "Домен не задан — NETSCHOOL_TG_LOGIN_DOMAIN в .env, кнопки нет",
        "",
        "/tgwidget main — основной бот",
        "/tgwidget reserve — резервный бот",
        "/tgwidget off — выключить кнопку (и вход, и привязку)",
        "",
        "<i>Домен должен быть привязан в @BotFather (/setdomain) именно к выбранному боту.</i>",
    ]
    await reply(message, "\n".join(lines))


async def lookup_account(app: AppContext, raw: str, *, prefer_account: bool = False):
    raw = raw.strip()
    if raw.startswith("@") and re.fullmatch(r"@[A-Za-z0-9_]{1,32}", raw):
        return await app.db.fetch_one(
            "SELECT u.*, a.email FROM users u LEFT JOIN accounts a ON a.telegram_id = u.telegram_id "
            "WHERE u.telegram_username = ? COLLATE NOCASE", (raw[1:],))
    by_account = raw.startswith("#")
    by_telegram = raw.startswith("tg:")
    number = raw[3:] if by_telegram else raw.lstrip("#")
    if not number.isascii() or not number.isdigit() or not 0 < int(number) <= 2**63 - 1:
        raise ValueError("Укажите @username или число: Telegram ID; #10006 — номер аккаунта.")
    columns = ["account_no", "telegram_id"] if by_account or (prefer_account and not by_telegram) else ["telegram_id", "account_no"]
    if by_account or by_telegram:
        columns = columns[:1]
    for column in columns:
        row = await app.db.fetch_one(
            f"SELECT u.*, a.email FROM users u LEFT JOIN accounts a ON a.telegram_id = u.telegram_id WHERE u.{column} = ?",
            (int(number),))
        if row is not None:
            return row
    return None


async def refresh_identity(app: AppContext, bot: Bot, row):
    name, username = row["display_name"], row["telegram_username"]
    if has_telegram(row["telegram_id"]):
        try:
            chat = await bot.get_chat(row["telegram_id"])
            name, username = chat.full_name or name, chat.username or ""
            await app.users.remember_telegram_username(row["telegram_id"], username)
        except Exception:  # noqa: BLE001 — чат недоступен: показываем сохранённый профиль
            pass
    return name, username


@router.message(Command("id"))
async def find_account(message: Message, command: CommandObject, bot: Bot, app: AppContext) -> None:
    """Прежний /id 10006; также @username и tg:123 для Telegram ID без неоднозначности."""
    if not _is_admin(message, app):
        return
    raw = (command.args or "").strip()
    try:
        row = await lookup_account(app, raw, prefer_account=True)
    except ValueError as exc:
        await reply(message, str(exc))
        return
    if row is None:
        await reply(message, "Такого пользователя нет. По @username ищу только среди пользователей приложения; "
                    "ник сохраняется при обращении к боту или входе через Telegram.")
        return
    name, username = await refresh_identity(app, bot, row)
    if raw.startswith("@") and username.lower() != raw[1:].lower():
        await reply(message, "Этот username уже изменился. Повторите поиск с новым ником или Telegram ID.")
        return
    lines = [f"🔎 <b>Аккаунт {row['account_no']}</b>", ""]
    telegram_id = row["telegram_id"]
    if has_telegram(telegram_id):
        lines += [
            f"Имя в Telegram: {html.escape(name) if name else '—'}",
            f"Username: @{html.escape(username)}" if username else "Username: нет",
            f"Telegram ID: <code>{telegram_id}</code>",
        ]
    else:
        lines.append("Telegram не привязан — входит по почте.")
    if row["email"]:
        lines.append(f"Почта: {html.escape(row['email'])}")
    lines.append(f"Управление: <code>/user {telegram_id}</code>")
    await reply(message, "\n".join(lines))
