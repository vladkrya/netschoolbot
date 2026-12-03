"""Ретро-сайт (app/web/retro.py): страница и ответы в форме сервера netschool-retro."""

import datetime as dt
from types import SimpleNamespace

from app.netschool.errors import NetSchoolError, Reason
from app.web import retro
from tests.test_web import BASE, client, token  # noqa: F401 — фикстуры
from tests.test_bot_handlers import app as app_context  # noqa: F401 — фикстура


def use_client(monkeypatch, app_context, fake):
    async def with_session(user, call):
        return await call(fake)
    monkeypatch.setattr(app_context.diary, "with_client", with_session, raising=False)


class FakeClient:
    current_student = SimpleNamespace(name="Иванов Иван", group_name="7А")

    async def diary(self, start, end):
        lesson = SimpleNamespace(
            day=start, start=dt.time(8, 30), end=dt.time(9, 10), number=1, subject="Алгебра",
            room="12", teacher="Петрова Анна Сергеевна", topic="Дроби", absence="",
            is_distance=False, is_elective=False,
            assignments=[SimpleNamespace(id=5, kind="Контрольная работа", content="Вариант 1",
                                         mark_text="", mark=5, deadline=start, weight=3,
                                         comment="Хорошая работа", description="Повторить <b>правило</b>",
                                         published_at=dt.datetime.combine(start, dt.time(8, 30)),
                                         mark_set_at=dt.datetime.combine(start, dt.time(9, 15)))],
        )
        return SimpleNamespace(schedule=[SimpleNamespace(lessons=[lesson])], class_name="", term_name="1 четверть")


async def test_page_renders_their_markup(client):
    response = await client.get(f"{BASE}/retro?demo=1")
    text = await response.text()
    assert response.status == 200
    assert "Котики делают" in text and 'id="grid"' in text
    assert "/retro/bridge.js" in text and "/retro/settings.js" in text
    assert '"demo": true' in text
    assert 'data-retro-settings' in text
    assert 'id="retroSettings"' in text and 'id="retroLock"' in text
    assert "/retro/settings.js" in text
    assert "/retro/app.js" not in text
    page, settings = text.split('<dialog id="retroSettings"', 1)
    assert 'data-retro-settings aria-haspopup="dialog"' in page
    assert "data-retro-exit" not in page
    assert "Вернуть обычный дизайн" in settings
    assert 'id="retroScheduleView"' in settings and 'id="retroPhoto"' in settings
    assert '<a href="#home" data-view="calendar">Главная</a>' in text
    assert 'id="view-calendar"' in text
    for removed in ("schedule", "links", "guestbook"):
        assert f'href="#{removed}"' not in text
        assert f'id="view-{removed}"' not in text


async def test_legacy_retro_link_moves_token_into_cookie(client, token):
    response = await client.get(f"{BASE}/retro", params={"token": token}, allow_redirects=False)
    assert response.status == 302
    assert response.headers["Location"] == f"{BASE}/retro"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    assert response.cookies["netschool_token"].value == token
    assert response.cookies["netschool_token"]["httponly"]

    page = await client.get(response.headers["Location"])
    assert page.status == 200
    assert "?token=" not in await page.text()
    assert (await client.get(f"{BASE}/api/prefs")).status == 200


async def test_week_in_their_shape(client, token, app_context, monkeypatch):
    use_client(monkeypatch, app_context, FakeClient())
    response = await client.get(f"{BASE}/api/retro/week?start=2026-10-21", headers={"X-Netschool-Token": token})
    week = await response.json()
    assert week["start"] == "2026-10-19" and week["end"] == "2026-10-24"
    assert week["class"] == "7А" and week["source"] == "diary"
    lesson = week["lessons"][0]
    assert lesson["start"] == "08:30" and lesson["teacher"] == "Петрова А.С."
    assert lesson["assignments"] == [{"id": 5, "kind": "Контрольная работа", "content": "Вариант 1",
                                      "mark": "5", "due": "2026-10-19", "weight": 3,
                                      "mark_comment": "Хорошая работа", "assignment_comment": "Повторить правило",
                                      "published_at": "2026-10-19T08:30:00", "marked_at": "2026-10-19T09:15:00"}]


async def test_me_and_errors_as_detail(client, token, app_context, monkeypatch):
    use_client(monkeypatch, app_context, FakeClient())
    response = await client.get(f"{BASE}/api/retro/me", headers={"X-Netschool-Token": token})
    assert await response.json() == {"name": "Иванов Иван", "class": "7А", "mode": "web"}

    async def broken(user, call):
        raise NetSchoolError(Reason.AUTH, "Войдите заново")
    monkeypatch.setattr(app_context.diary, "with_client", broken, raising=False)
    response = await client.get(f"{BASE}/api/retro/me", headers={"X-Netschool-Token": token})
    assert response.status == 401
    assert "detail" in await response.json()


async def test_reports_need_mobile_api(client, token, app_context, monkeypatch):
    use_client(monkeypatch, app_context, FakeClient())
    response = await client.get(f"{BASE}/api/retro/reports/totals", headers={"X-Netschool-Token": token})
    assert response.status == 501


async def test_requires_authentication(client):
    response = await client.get(f"{BASE}/api/retro/week")
    assert response.status == 401


async def test_guestbook_post_reply_delete(client, token, monkeypatch):
    monkeypatch.setattr(retro, "MIN_FILL", 0)
    monkeypatch.setattr(retro, "COOLDOWN", 0)
    headers = {"X-Netschool-Token": token}
    url = f"{BASE}/api/retro/guestbook"
    book = await (await client.get(url, headers=headers)).json()
    assert book["entries"] == [] and book["can_post"] is True
    response = await client.post(url, headers=headers, json={"name": "Ваня", "text": "Привет!", "token": book["token"]})
    first = await response.json()
    assert response.status == 200 and first["mine"] is True
    # Токен формы одноразовый.
    response = await client.post(url, headers=headers, json={"name": "Ваня", "text": "Ещё", "token": book["token"]})
    assert response.status == 400
    book = await (await client.get(url, headers=headers)).json()
    response = await client.post(url, headers=headers, json={
        "name": "Ваня", "text": "Ответ", "parent": first["id"], "token": book["token"]})
    assert (await response.json())["parent"] == first["id"]
    # Ссылки и ловушка для ботов отклоняются.
    book = await (await client.get(url, headers=headers)).json()
    response = await client.post(url, headers=headers, json={"name": "Ваня", "text": "https://x.ru", "token": book["token"]})
    assert response.status == 400
    response = await client.post(url, headers=headers, json={"name": "a", "text": "b", "token": "x", "website": "1"})
    assert response.status == 400
    response = await client.delete(f"{url}/{first['id']}", headers=headers)
    assert response.status == 200
    book = await (await client.get(url, headers=headers)).json()
    assert book["entries"] == []  # ветка ушла вместе с ответом


async def test_retro_pref_is_validated(client, token):
    url = f"{BASE}/api/prefs"
    response = await client.post(url, params={"token": token}, json={"retro": "on"})
    assert (await response.json())["data"]["retro"] == "on"
    response = await client.post(url, params={"token": token}, json={"retro": True})
    assert (await response.json())["ok"] is False


async def test_retro_is_not_enabled_by_default(client, token):
    response = await client.get(f"{BASE}/api/prefs", params={"token": token})
    prefs = (await response.json())["data"]
    assert prefs.get("retro", "off") == "off"


async def test_retro_pin_guards_data_and_supports_unlock_and_change(client, token):
    headers = {"X-Netschool-Token": token}
    response = await client.post(f"{BASE}/api/lock/pin", headers=headers, json={"pin": "1234"})
    assert response.status == 200
    assert (await client.get(f"{BASE}/api/retro/guestbook", headers=headers)).status == 423
    assert (await client.get(f"{BASE}/api/lock/status", headers=headers)).status == 200
    response = await client.post(f"{BASE}/api/lock/unlock", headers=headers, json={"pin": "0000"})
    assert response.status == 403
    response = await client.post(f"{BASE}/api/lock/unlock", headers=headers, json={"pin": "1234"})
    headers["X-Netschool-Unlock"] = (await response.json())["data"]["unlock"]
    assert (await client.get(f"{BASE}/api/retro/guestbook", headers=headers)).status == 200
    response = await client.post(f"{BASE}/api/lock/pin", headers=headers, json={"pin": "5678", "current": "1234"})
    assert response.status == 200
    assert (await client.get(f"{BASE}/api/retro/guestbook", headers=headers)).status == 423
    headers["X-Netschool-Unlock"] = (await response.json())["data"]["unlock"]
    assert (await client.get(f"{BASE}/api/retro/guestbook", headers=headers)).status == 200
    await client.post(f"{BASE}/api/lock/logout", headers=headers, json={})
    assert (await client.get(f"{BASE}/api/retro/guestbook", headers=headers)).status == 423
