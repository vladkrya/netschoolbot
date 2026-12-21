"""Изоляция школ, минимизация расписания и общие правки."""
import datetime as dt
import json
from dataclasses import replace
from types import SimpleNamespace

from app import moderation as mod
from app.domain.records import DiaryDay, HomeworkRecord, Lesson, MarkRecord
from tests.test_admin_screen import client, app_context  # noqa: F401
from tests.test_repositories import make_user


async def test_roles_announcements_and_partial_bells(client, app_context, users, monkeypatch):
    for user_id in range(1, 6):
        await users.save(make_user(user_id))
    headers = {i: {"X-Netschool-Token": await app_context.miniapp.issue_token(i)} for i in range(1, 6)}
    actor = await users.get(1)
    date = actor.today()
    year = mod.school_year(date)
    school = {"installation": "sgo.example.ru", "school_id": 17}
    eight = mod.Scope(*school.values(), year, "id:8", "8А")
    nine = mod.Scope(*school.values(), year, "id:9", "9Б")
    other = replace(eight, school_id=18)

    async def scope_for(app, user):
        return {2: eight, 3: eight, 4: nine, 5: other}.get(user.telegram_id)

    monkeypatch.setattr(mod, "scope_for", scope_for)
    root = "/mini/api/moderation"
    enable = {**school, "title": "Школа"}
    assert (await client.post(root + "/schools", headers=headers[2], json=enable)).status == 403
    assert (await client.post(root + "/schools", headers=headers[1], json=enable)).status == 200
    assert (await client.post(root + "/schools", headers=headers[1], json={**enable, "school_id": 18})).status == 200

    async def grant(identity, permissions, class_key=""):
        account_no = (await app_context.db.fetch_one(
            "SELECT account_no FROM users WHERE telegram_id=?", (identity,),
        ))["account_no"]
        return await client.post(root + "/roles", headers=headers[1], json={
            **school, "account_no": account_no, "permissions": permissions, "class_key": class_key,
        })

    assert (await grant(5, ["read"])).status == 400
    assert (await grant(2, ["bells"], eight.class_key)).status == 400
    assert (await grant(2, ["read", "lessons", "announce"], eight.class_key)).status == 200
    assert (await grant(4, ["read", "bells", "reports"])).status == 200

    physics = Lesson(3, "Физика", "10:30", "11:15", "12", teacher="Личное ФИО", topic="Личная тема")
    await mod.observe(app_context, eight, [DiaryDay(date, [physics])], date)
    await mod.observe(app_context, eight, [DiaryDay(date, [Lesson(3, "Английский", "10:30", "11:15", "16")])], date)
    await mod.observe(app_context, nine, [DiaryDay(date, [Lesson(4, "Химия", "11:25", "12:10", "14")])], date)
    dashboard = await client.get(root, headers=headers[2])
    data = (await dashboard.json())["data"]
    assert {lesson["subject"] for lesson in data["lessons"]} == {"Физика", "Английский"}
    assert {item["class_key"] for item in data["classes"]} == {eight.class_key}
    ten = replace(nine, class_key="name:10а", class_label="10А")
    await mod.observe(app_context, ten, [], date)
    school_dashboard = await client.get(root, headers=headers[4])
    school_data = (await school_dashboard.json())["data"]
    assert any(item["class_key"] == ten.class_key for item in school_data["classes"])
    assert all(lesson["class_key"] != ten.class_key for lesson in school_data["lessons"])
    assert "Личн" not in str(data)

    bells = {"kind": "bells", "date": date.isoformat(), "shift": 1, "limit": 3,
             "slots": {"3": ["10:00", "10:40"]}}
    assert (await client.post(root + "/changes", headers=headers[2], json=bells)).status == 403
    assert (await client.post(root + "/shift", headers=headers[1], json={**school, "class_key": eight.class_key, "shift": 1})).status == 200
    response = await client.post(root + "/changes", headers=headers[4], json=bells)
    assert response.status == 200
    bells_id = (await response.json())["data"]["id"]
    repeated = await client.post(root + "/changes", headers=headers[4], json=bells)
    assert (await repeated.json())["data"]["id"] == bells_id
    lesson = {"kind": "lesson", "date": date.isoformat(), "class_key": eight.class_key,
              "lesson_key": mod.lesson_key(mod.lesson_fields(physics)), "room": "42"}
    assert (await client.post(root + "/changes", headers=headers[2], json={**lesson, "class_key": nine.class_key})).status == 403
    assert (await client.post(root + "/changes", headers=headers[2], json=lesson)).status == 200
    assert (await client.post(root + "/changes", headers=headers[2],
                              json={"kind": "announce", "date": date.isoformat(), "text": "Всем"})).status == 403

    def day():
        return {"date": date.isoformat(), "lessons": [
            {**mod.lesson_fields(physics), "homework": ["Прочитать"], "marks": [5]},
            {**mod.lesson_fields(Lesson(4, "Химия", "11:25", "12:10", "14"))},
        ]}

    changes = await mod.changes_for(app_context, eight, date.isoformat(), date.isoformat())
    result = day()
    mod.apply_day(result, changes)
    assert result["lessons"][0]["room"] == "42"
    assert result["lessons"][0]["start"] == "10:00"
    assert result["lessons"][0]["marks"] == [5]
    assert result["lessons"][1]["moderation_cancelled"]
    bad_time = {**lesson, "start": "11:00", "end": "10:55"}
    assert (await client.post(root + "/changes", headers=headers[2], json=bad_time)).status == 400
    fixed_time = {**lesson, "number": 3, "start": "10:05", "end": "10:45"}
    assert (await client.post(root + "/changes", headers=headers[2], json=fixed_time)).status == 200
    result = day()
    mod.apply_day(result, await mod.changes_for(app_context, eight, date.isoformat(), date.isoformat()))
    assert result["lessons"][0]["number"] == 3
    assert result["lessons"][0]["time"] == "10:05–10:45"
    assert result["lessons"][0]["moderation_changed"]
    notice = next(item for item in result["moderation_notices"] if item.get("detail", "").endswith("10:05–10:45"))
    assert notice["title"] == "Физика · 3-й урок"
    assert notice["source"] == "Модератор класса в СГОшке"
    assert result["moderation_notices"][-1]["source"] == "Модератор школы в СГОшке"
    assert result["lessons"][0]["homework"] == ["Прочитать"]
    assert "author_id" not in str(result["moderation_notices"])
    unaffected = day()
    mod.apply_day(unaffected, await mod.changes_for(app_context, nine, date.isoformat(), date.isoformat()))
    assert unaffected == day()

    report = f"{root}/changes/{bells_id}/report"
    assert (await client.post(report, headers=headers[5], json={"reason": "time"})).status == 404
    assert (await client.post(report, headers=headers[3], json={"reason": "time"})).status == 200
    assert (await client.post(report, headers=headers[3], json={"reason": "time"})).status == 200
    assert (await app_context.db.fetch_one("SELECT count(*) AS n FROM moderation_reports"))["n"] == 1
    response = await client.get(root, headers=headers[4])
    history = (await response.json())["data"]["history"]
    reported = next(item for item in history if item["id"] == bells_id)
    assert reported["reports"] == [{"reason": "time", "count": 1}]
    public = {"kind": "announce", "date": date.isoformat(), "class_key": eight.class_key,
              "text": "Возьмите форму"}
    assert (await client.post(root + "/changes", headers=headers[2], json=public)).status == 200

    new_lesson = {"kind": "lesson", "action": "add", "date": date.isoformat(),
                  "end_date": (date + dt.timedelta(days=7)).isoformat(),
                  "class_key": eight.class_key, "number": 5, "room": "42",
                  "subject": "История", "start": "12:20", "end": "13:00"}
    assert (await client.post(root + "/changes", headers=headers[2], json=new_lesson)).status == 200
    following_week = (date + dt.timedelta(days=7)).isoformat()
    next_day = {"date": following_week, "lessons": []}
    mod.apply_day(next_day, await mod.changes_for(app_context, eight, following_week, following_week))
    assert next_day["lessons"][0]["subject"] == "История"
    next_day = {"date": (date + dt.timedelta(days=1)).isoformat(), "lessons": []}
    mod.apply_day(next_day, await mod.changes_for(app_context, eight, next_day["date"], next_day["date"]))
    assert next_day["lessons"] == []

    chemistry = Lesson(4, "Химия", "11:25", "12:10", "14")
    await mod.observe(app_context, eight, [DiaryDay(date, [physics, chemistry])], date)
    swap = {"kind": "lesson", "date": date.isoformat(), "class_key": eight.class_key,
            "lesson_key": mod.lesson_key(mod.lesson_fields(physics)),
            "swap_key": mod.lesson_key(mod.lesson_fields(chemistry)),
            "request_id": "e04d3c3e-83fb-4574-9c2c-08b2c5d311da"}

    async def publish_swap(payload):
        response = await client.post(root + "/changes", headers=headers[2], json=payload)
        assert response.status == 200
        return (await response.json())["data"]["id"]

    first = await publish_swap(swap)
    assert await publish_swap(swap) == first
    result = day()
    mod.apply_day(result, await mod.changes_for(app_context, eight, date.isoformat(), date.isoformat()))
    assert [(lesson["number"], lesson["subject"]) for lesson in result["lessons"][:2]] == [
        (3, "Химия"), (4, "Физика"),
    ]
    reverse = await publish_swap({**swap, "request_id": "1225b106-56e6-433c-a914-47a183963c6f"})
    assert reverse != first
    result = day()
    mod.apply_day(result, await mod.changes_for(app_context, eight, date.isoformat(), date.isoformat()))
    assert [(lesson["number"], lesson["subject"]) for lesson in result["lessons"][:2]] == [
        (3, "Физика"), (4, "Химия"),
    ]
    assert all(item.get("title") != "Изменился порядок уроков" for item in result["moderation_notices"])

    other_date = date + dt.timedelta(days=7)
    safety = Lesson(3, "ОБЗР", "10:30", "11:15", "15")
    await mod.observe(app_context, eight, [DiaryDay(other_date, [safety])], date)
    cross = {**swap, "swap_key": mod.lesson_key(mod.lesson_fields(safety)),
             "swap_date": other_date.isoformat(), "request_id": "afbce5cb-01e3-48cc-86e7-5f2d4d196893"}
    cross_id = await publish_swap(cross)
    assert await publish_swap(cross) == cross_id
    physics_mark = MarkRecord("Физика", date, "Ответ", "", "5")
    safety_mark = MarkRecord("ОБЗР", other_date, "Ответ", "", "4")
    physics_hw = HomeworkRecord("Физика", date, "ДЗ", "§ 1", assignment_id=11)
    safety_hw = HomeworkRecord("ОБЗР", other_date, "ДЗ", "§ 2", assignment_id=22)
    days = [
        DiaryDay(date, [replace(physics, marks=(physics_mark,), homework=(physics_hw,))],
                 [physics_mark], [physics_hw]),
        DiaryDay(other_date, [replace(safety, marks=(safety_mark,), homework=(safety_hw,))],
                 [safety_mark], [safety_hw]),
    ]

    async def fetch_days(user, **kwargs):
        today = kwargs.get("today", date)
        monday = today - dt.timedelta(days=today.weekday())
        return [day for day in days if monday <= day.day <= monday + dt.timedelta(days=6)]

    monkeypatch.setattr(app_context.diary, "fetch_diary", fetch_days)
    for week, value, subject, room, source_date, grade, hw in (
        (0, date, "ОБЗР", "42", other_date, "4", safety_hw),
        (1, other_date, "Физика", "15", date, "5", physics_hw),
    ):
        response = await client.get("/mini/api/diary", headers=headers[2],
                                    params={"week": str(week), "window": "current", "refresh": "1"})
        assert response.status == 200
        result = next(day for day in (await response.json())["data"]["days"] if day["date"] == value.isoformat())
        lesson = result["lessons"][0]
        assert lesson["subject"] == subject
        assert lesson["room"] == room
        assert lesson["number"] == 3
        assert lesson["marks"][0]["mark"] == grade
        assert lesson["marks"][0]["date"] == source_date.isoformat()
        assert lesson["marks"][0]["moderation_date"] == value.isoformat()
        assert lesson["homework"][0]["text"] == hw.text
        assert lesson["homework"][0]["key"] == hw.key
        assert lesson["homework"][0]["date"] == value.isoformat()
        assert lesson["homework"][0]["school_date"] == source_date.isoformat()
        assert result["marks"] == lesson["marks"]
        assert result["homework"] == lesson["homework"]
    app_context.diary.homework = [physics_hw, safety_hw]
    response = await client.get("/mini/api/homework", headers=headers[2])
    assert response.status == 200
    homework = (await response.json())["data"]["items"]
    assert {(item["id"], item["date"], item["school_date"]) for item in homework} == {
        (11, other_date.isoformat(), date.isoformat()),
        (22, date.isoformat(), other_date.isoformat()),
    }
    reverse_cross = await publish_swap({**cross, "request_id": "c1ff7bec-f884-47ec-9359-5d4cb3653506"})
    response = await client.get("/mini/api/diary", headers=headers[2], params={"week": "0", "window": "current"})
    result = next(day for day in (await response.json())["data"]["days"] if day["date"] == date.isoformat())
    lesson = result["lessons"][0]
    assert lesson["subject"] == "Физика"
    assert lesson["marks"][0]["mark"] == "5"
    assert "moderation_date" not in lesson["marks"][0]
    assert lesson["homework"][0]["id"] == 11
    assert "school_date" not in lesson["homework"][0]
    assert (await client.delete(f"{root}/changes/{reverse_cross}", headers=headers[2])).status == 200
    middle = date + dt.timedelta(days=1)
    assert not list(mod.dates_for({"date": date.isoformat(), "end_date": other_date.isoformat(),
                                  "payload": json.dumps({"cross_date_entries": [
                                      {"date": date.isoformat()}, {"date": other_date.isoformat()}]})},
                                 middle, middle))
    assert (await client.delete(f"{root}/changes/{cross_id}", headers=headers[2])).status == 200
    assert all(change["id"] != cross_id for change in
               await mod.changes_for(app_context, eight, date.isoformat(), other_date.isoformat()))

    with_rooms = await publish_swap({**cross, "swap_rooms": True,
                                     "request_id": "51ecd4d1-b92d-4c0a-bcf1-4de34060cd14"})
    for week, value, room in ((0, date, "15"), (1, other_date, "42")):
        response = await client.get("/mini/api/diary", headers=headers[2],
                                    params={"week": str(week), "window": "current"})
        assert response.status == 200
        result = next(day for day in (await response.json())["data"]["days"] if day["date"] == value.isoformat())
        assert result["lessons"][0]["room"] == room
    assert (await client.delete(f"{root}/changes/{with_rooms}", headers=headers[2])).status == 200

    assert (await grant(4, ["read"])).status == 200
    assert (await client.delete(f"{root}/changes/{bells_id}", headers=headers[4])).status == 403
    assert (await client.delete(f"{root}/changes/{bells_id}", headers=headers[1])).status == 200
    assert not [change for change in await mod.changes_for(app_context, eight, date.isoformat(), date.isoformat())
                if change["id"] == bells_id]


def test_legacy_cross_date_swap_keeps_slot_room():
    date = "2026-12-21"
    original = mod.lesson_fields(Lesson(3, "Физика", "10:30", "11:15", "42"))
    day = {"date": date, "lessons": [original.copy()]}
    payload = {"cross_date_entries": [
        {"date": date, "lesson_key": mod.lesson_key(original), "fields": {"subject": "ОБЗР", "room": "15"}},
        {"date": "2026-12-23", "lesson_key": "other", "fields": {"subject": "Физика", "room": "42"}},
    ], "summary": "Перестановка уроков"}
    mod.apply_day(day, [{"id": 1, "date": date, "end_date": "2026-12-23",
                         "kind": "lesson", "payload": json.dumps(payload)}])
    assert day["lessons"][0]["subject"] == "ОБЗР"
    assert day["lessons"][0]["room"] == "42"


def test_bells_only_change_specified_slots():
    date = "2025-10-03"
    rule = mod.validate_bells({"slots": {"2": ["09:00", "09:40"]}})
    day = {"date": date, "lessons": [
        {"number": 1, "start": "08:00", "end": "08:45"},
        {"number": 2, "start": "09:05", "end": "09:50"},
    ]}
    mod.apply_day(day, [{"id": 1, "date": date, "kind": "bells", "payload": json.dumps(rule)}])
    assert day["lessons"] == [
        {"number": 1, "start": "08:00", "end": "08:45"},
        {"number": 2, "start": "09:00", "end": "09:40", "time": "09:00–09:40", "moderation_changed": True},
    ]



async def test_diary_response_projects_bells_and_reuses_verified_scope(client, app_context, users, monkeypatch):
    user = await users.save(make_user(1, selected_student_id=23))
    date = user.today()
    scope = mod.Scope("sgo.example.ru", 17, mod.school_year(date), "name:8а", "8А")
    await app_context.db.execute(
        "INSERT INTO moderation_schools VALUES (?, ?, ?, 1)", (*scope.school, "Школа"),
    )

    async def init():
        return {"students": [{"studentId": 23, "className": "8А", "classId": 17}]}

    async def with_client(user, call):
        return await call(SimpleNamespace(_school_id=17, _student_id=23, diary_init=init))

    async def fetch_diary(user, **kwargs):
        return [DiaryDay(date, [Lesson(4, "Физика", "11:25", "12:10", "14", teacher="Учитель")])]

    monkeypatch.setattr(app_context.diary, "with_client", with_client, raising=False)
    monkeypatch.setattr(app_context.diary, "fetch_diary", fetch_diary)
    headers = {"X-Netschool-Token": await app_context.miniapp.issue_token(1)}
    result = await client.post("/mini/api/moderation/changes", headers=headers, json={
        "kind": "bells", "date": date.isoformat(), "limit": 3,
    })
    assert result.status == 200
    response = await client.get("/mini/api/diary", headers=headers)
    assert response.status == 200
    day = (await response.json())["data"]["days"][0]
    assert day["lessons"][0]["moderation_cancelled"]
    assert (day["lessons"][0]["start"], day["lessons"][0]["time"]) == ("", "Отменён")
    assert day["lessons"][0]["teacher"] == "Учитель"
    assert day["moderation_bells"]
    shared = await app_context.db.fetch_one("SELECT payload FROM moderation_lessons")
    assert set(json.loads(shared["payload"])) == {"number", "subject", "start", "end", "room"}
    retro_response = await client.get("/mini/api/retro/diary", params={"start": date.isoformat()}, headers=headers)
    assert retro_response.status == 200
    assert (await retro_response.json())["data"]["days"][0] == day

    cached = await app_context.cache.get(user.telegram_id, "diary:0")
    assert not cached[0]["days"][0]["lessons"][0].get("moderation_cancelled")

    async def unavailable(*args):
        raise AssertionError("Чтение готового дневника не должно заново запрашивать СГО")

    monkeypatch.setattr(app_context.diary, "with_client", unavailable)
    response = await client.get("/mini/api/diary", headers=headers)
    assert (await response.json())["data"]["days"][0]["moderation_bells"]
    notice_id = day["moderation_notices"][0]["id"]
    for _ in range(2):
        dismissal = await client.post("/mini/api/moderation/dismiss-notices", headers=headers, json={"ids": [notice_id]})
        assert dismissal.status == 200
    new_headers = {"X-Netschool-Token": await app_context.miniapp.issue_token(1)}
    response = await client.get("/mini/api/diary", headers=new_headers)
    day = (await response.json())["data"]["days"][0]
    assert day["moderation_notices"] == []
    assert day["lessons"][0]["moderation_cancelled"]


def test_cancellations_shift_later_lessons_into_earlier_slots():
    date = "2026-12-04"
    lessons = [
        {"number": number, "subject": subject, "room": "1", "start": f"{hour}:00", "end": f"{hour}:40"}
        for number, subject, hour in [(1, "История", "08"), (2, "Химия", "09"), (3, "Физика", "10"), (4, "Алгебра", "11")]
    ]
    changes = [
        {"id": number, "kind": "lesson", "date": date, "end_date": date, "payload": json.dumps({
            "lesson_key": mod.lesson_key(lessons[number - 1]), "fields": {}, "cancelled": True,
            "shift_after_cancel": shift, "summary": "Урок отменён",
        })}
        for number, shift in [(1, True), (2, False)]
    ]
    day = {"date": date, "lessons": lessons}
    mod.apply_day(day, changes)
    assert [(lesson["subject"], lesson["number"], lesson["start"]) for lesson in day["lessons"]
            if not lesson.get("moderation_cancelled")] == [("Физика", 1, "08:00"), ("Алгебра", 3, "10:00")]
    assert len(day["moderation_notices"]) == 2



async def test_parent_school_is_taken_from_selected_child(app_context, users, monkeypatch):
    user = await users.save(make_user(2, selected_student_id=42))
    client = SimpleNamespace(_school_id=17, _student_id=42, _user={"children": [{"id": 42}]})

    async def init():
        return {"students": [{"studentId": 42, "className": "8А"}, {"studentId": 43, "className": "9А"}]}

    async def use_client(user, call):
        return await call(client)

    client.diary_init = init
    monkeypatch.setattr(app_context.diary, "with_client", use_client, raising=False)
    assert await mod.scope_for(app_context, user, require_enabled=False) is None
    client._user["children"][0]["schoolId"] = 18
    scope = await mod.scope_for(app_context, user, require_enabled=False)
    assert scope.school_id == 18
    assert scope.class_key == "name:8а"


async def test_owner_can_grant_school_moderation_by_account_number(client, app_context, users, monkeypatch):
    owner = await users.save(make_user(1))
    target = await users.save(make_user(2))
    scope = mod.Scope("sgo.example.ru", 17, mod.school_year(owner.today()), "name:8а", "8А")

    async def resolve(app, user, *, require_enabled=True):
        assert user.telegram_id == target.telegram_id
        assert not require_enabled
        return scope

    monkeypatch.setattr(mod, "scope_for", resolve)
    account_no = (await app_context.db.fetch_one(
        "SELECT account_no FROM users WHERE telegram_id=?", (target.telegram_id,),
    ))["account_no"]
    path = "/mini/api/moderation/quick-grant"
    headers = {"X-Netschool-Token": await app_context.miniapp.issue_token(target.telegram_id)}
    assert (await client.post(path, headers=headers, json={"account_no": account_no})).status == 403
    headers["X-Netschool-Token"] = await app_context.miniapp.issue_token(owner.telegram_id)
    for _ in range(2):
        assert (await client.post(path, headers=headers, json={"account_no": account_no})).status == 200
    school_scope = replace(scope, class_key="")
    assert await mod.allowed(app_context, target.telegram_id, school_scope, "bells")
    assert not await mod.allowed(app_context, target.telegram_id, school_scope, "lessons")
    row = await app_context.db.fetch_one("SELECT count(*) AS total FROM moderation_roles")
    assert row["total"] == 1


async def test_thresholds_are_scoped_to_school_and_class(client, app_context, users, monkeypatch):
    for user_id in range(1, 7):
        await users.save(make_user(user_id))
    headers = {i: {"X-Netschool-Token": await app_context.miniapp.issue_token(i)} for i in range(1, 7)}
    owner = await users.get(1)
    school = {"installation": mod.installation(owner.school.url), "school_id": 17}
    first = mod.Scope(*school.values(), mod.school_year(owner.today()), "name:8а", "8А")
    second = replace(first, class_key="name:9б", class_label="9Б")
    another_school = replace(first, school_id=18)
    scopes = {1: first, 2: first, 3: first, 4: second, 5: another_school, 6: first}

    async def scope_for(app, user):
        return scopes[user.telegram_id]

    monkeypatch.setattr(mod, "scope_for", scope_for)
    root = "/mini/api/moderation"
    for school_id in (17, 18):
        response = await client.post(root + "/schools", headers=headers[1], json={
            **school, "school_id": school_id, "title": "Школа",
        })
        assert response.status == 200
    await mod.remember_class(app_context, first)
    await mod.remember_class(app_context, second)
    for user_id, rights in ((2, ["announce"]), (6, ["read"])):
        await app_context.db.execute("INSERT INTO moderation_roles VALUES (?, ?, ?, ?, ?, ?)", (
            user_id, *first.cohort, json.dumps(rights),
        ))

    async def save(user_id, class_key, values):
        return await client.post(root + "/thresholds", headers=headers[user_id], json={
            **school, "class_key": class_key, "thresholds": values,
        })

    async def effective(user_id):
        response = await client.get("/mini/api/prefs", headers=headers[user_id])
        return (await response.json())["shared_thresholds"]

    common = {"5": 4.6, "4": 3.6, "3": 2.6}
    own = {**common, "4": 3.8}
    assert (await save(1, "", common)).status == 200
    assert (await save(2, first.class_key, own)).status == 200
    assert (await save(2, "", own)).status == 403
    assert (await save(2, second.class_key, own)).status == 403
    assert (await save(6, first.class_key, own)).status == 403
    assert (await save(2, first.class_key, {**own, "4": 5})).status == 400
    assert await effective(3) == own
    assert await effective(4) == common
    assert await effective(5) is None
    assert (await save(2, first.class_key, None)).status == 200
    assert await effective(3) == common


def test_swaps_apply_to_current_slots_and_show_only_final_order():
    date = "2026-12-04"
    lessons = [
        {"number": number, "subject": subject, "room": "12", "start": start, "end": end}
        for number, subject, start, end in [
            (3, "Физика", "10:00", "10:45"),
            (4, "Химия", "11:00", "11:45"),
            (5, "История", "12:00", "12:45"),
            (8, "География", "15:00", "15:45"),
        ]
    ]
    by_number = {lesson["number"]: lesson for lesson in lessons}

    def swap(change_id, a, b):
        # Старые записи содержат номера и время из исходного расписания.
        entries = [
            {"lesson_key": mod.lesson_key(by_number[source]),
             "fields": {field: by_number[target][field] for field in ("number", "start", "end")}}
            for source, target in [(a, b), (b, a)]
        ]
        return {"id": change_id, "kind": "lesson", "date": date,
                "payload": json.dumps({"entries": entries, "summary": "Перестановка"})}

    changes = [swap(1, 3, 5), swap(2, 3, 8), swap(3, 8, 5), swap(4, 4, 5)]
    day = {"date": date, "lessons": [dict(lesson) for lesson in lessons]}
    mod.apply_day(day, changes)
    assert [(lesson["number"], lesson["subject"], lesson["start"]) for lesson in day["lessons"]] == [
        (3, "География", "10:00"), (4, "История", "11:00"),
        (5, "Химия", "12:00"), (8, "Физика", "15:00"),
    ]
    notification, = day["moderation_notices"]
    assert notification["id"] == 4
    assert notification["title"] == "Изменился порядок уроков"
    assert notification["detail"].splitlines() == [
        "3-й урок · География (был 8-м)",
        "4-й урок · История (был 5-м)",
        "5-й урок · Химия (был 4-м)",
        "8-й урок · Физика (был 3-м)",
    ]

    unchanged = {"date": date, "lessons": [dict(lesson) for lesson in lessons]}
    mod.apply_day(unchanged, [swap(1, 3, 5), swap(2, 5, 3)])
    assert unchanged == {"date": date, "lessons": lessons}

    incomplete = {"date": date, "lessons": [dict(lessons[0])]}
    mod.apply_day(incomplete, [swap(1, 3, 5)])
    assert incomplete == {"date": date, "lessons": [lessons[0]]}
