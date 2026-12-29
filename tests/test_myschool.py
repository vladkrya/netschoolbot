"""«Госуслуги Моя школа» как источник дневника."""

import datetime as dt
from dataclasses import replace
from unittest.mock import AsyncMock

import pytest

from myschoolpy import exceptions as ms_errors
from myschoolpy import models as ms

from app.db.repositories import SessionRepository, UserRepository
from app.domain.models import ApiMode, Credentials, LoginType
from app.netschool.errors import NetSchoolError, Reason, classify
from app.netschool.myschool import MYSCHOOL_URL, build_days, myschool_school
from app.netschool.service import DiaryService
from app.netschool.session import SessionPool
from tests.test_session_pool import SETTINGS, make_user

DAY = dt.date(2026, 10, 28)

STUDENT_B = {"student_id": "bbb", "student_first_name": "Пётр", "student_last_name": "Иванов"}
STUDENT_A = {"student_id": "aaa", "student_first_name": "Иван", "student_last_name": "Иванов"}
LESSONS = [
    {"lesson_id": "l2", "subject_name": "Физика", "start_datetime": "2026-10-28 09:00:00.0",
     "end_datetime": "2026-10-28 09:45:00.0", "room": "12", "lastname": "Петрова",
     "firstname": "Анна", "patronymic": "Сергеевна", "theme": "Законы Ньютона"},
    {"lesson_id": "l1", "subject_name": "Алгебра", "start_datetime": "2026-10-28 08:00:00.0",
     "end_datetime": "2026-10-28 08:45:00.0", "type_value": "Б"},
]
MARKS = [
    {"marks_id": "m2", "subject_name": "Физика", "mark_value1": "4", "mark_date": "2026-10-28",
     "lesson_id": "l2", "work_type_description": "Контрольная", "work_name": "Динамика", "weight": 3.0},
    {"marks_id": "m3", "subject_name": "Физика", "mark_value1": "5", "mark_date": "2026-10-28",
     "lesson_id": "l2", "work_type_description": "Контрольная", "work_name": "Динамика", "weight": 3.0},
    {"marks_id": "m4", "subject_name": "Физика", "mark_value1": None, "mark_date": "2026-10-28"},
]
HOMEWORKS = [
    {"homeworks_id": "h1", "subject_name": "Физика", "description": "§12,\n упр. 3",
     "plan_ready_date": "2026-10-29 00:00:00.0", "ready_lesson_id": None},
    {"homeworks_id": "h2", "subject_name": "Физика", "description": "§13",
     "plan_ready_date": "2026-10-28", "ready_lesson_id": "l2"},
]


def parsed():
    return (
        [ms.Lesson.model_validate(x) for x in LESSONS],
        [ms.Mark.model_validate(x) for x in MARKS],
        [ms.Homework.model_validate(x) for x in HOMEWORKS],
    )


def test_build_days_numbers_lessons_by_time_and_links_records():
    days = build_days(*parsed())
    assert [d.day for d in days] == [DAY, dt.date(2026, 10, 29)]
    today = days[0]
    assert [(l.number, l.subject, l.start, l.end) for l in today.lessons] == [
        (1, "Алгебра", "08:00", "08:45"), (2, "Физика", "09:00", "09:45")]
    assert today.lessons[0].absence == "Б"
    physics = today.lessons[1]
    assert (physics.room, physics.teacher, physics.topic) == ("12", "Петрова Анна Сергеевна", "Законы Ньютона")
    assert [m.mark for m in physics.marks] == ["4", "5"]
    assert [h.text for h in physics.homework] == ["§13"]


def test_marks_get_distinct_identity_and_skip_empty_values():
    marks = build_days(*parsed())[0].marks
    assert [m.mark for m in marks] == ["4", "5"]  # без оценки (m4) не берём
    assert marks[0].identity != marks[1].identity
    assert marks[0].title == "Контрольная Динамика" and marks[0].weight == 3
    assert marks[0].lesson_number == 2


def test_duplicate_lesson_slots_keep_records_from_all_ids():
    lessons, marks, homeworks = parsed()
    duplicate = lessons[0].model_copy(update={"id": "l2b", "theme": ""})
    later = ms.Lesson.model_validate({**LESSONS[0], "lesson_id": "l3",
                                     "start_datetime": "2026-10-28 10:00:00.0",
                                     "end_datetime": "2026-10-28 10:45:00.0"})
    marks[0] = marks[0].model_copy(update={"lesson_id": "l2b"})
    homeworks[1] = homeworks[1].model_copy(update={"ready_lesson_id": "l2b"})
    day = build_days([duplicate, *lessons, lessons[0], later], marks, homeworks)[0]
    assert [(lesson.number, lesson.subject) for lesson in day.lessons] == [
        (1, "Алгебра"), (2, "Физика"), (3, "Физика"),
    ]
    physics = day.lessons[1]
    assert physics.topic == "Законы Ньютона"
    assert [mark.mark for mark in physics.marks] == ["4", "5"]
    assert [item.text for item in physics.homework] == ["§13"]


def test_duplicate_mark_ids_have_one_record_but_distinct_assignments_remain():
    lessons, marks, homeworks = parsed()
    duplicate = marks[0].model_copy(update={"lesson_id": None})
    days = build_days(lessons, [duplicate, *marks, marks[1]], homeworks)
    assert [mark.mark for mark in days[0].marks] == ["4", "5"]
    assert days[0].marks[0].lesson_number == 2


@pytest.mark.parametrize(("code", "description", "expected"), [
    ("3", "Пропуск по болезни", "Б"),
    ("1", "Без уважительной причины", "НП"),
    ("3", "Уважительная причина", "УП"),
    ("3", None, "Б"),
    ("1", None, "УП"),
    ("2", None, "Н"),
    ("0", "Присутствовал", ""),
])
def test_myschool_numeric_attendance_uses_readable_code(code, description, expected):
    lesson = ms.Lesson.model_validate({**LESSONS[0], "type_value": code,
                                     "skipping_description": description})
    assert build_days([lesson], [], [])[0].lessons[0].absence == expected


def test_homework_text_is_flattened_and_due_date_is_day():
    tomorrow = build_days(*parsed())[1]
    assert [(h.text, h.due_date, h.comment) for h in tomorrow.homework] == [
        ("§12, упр. 3", dt.date(2026, 10, 29), "")]


def test_library_parses_numeric_lesson_type_and_ignores_null_fields():
    # Живой ответ «Моей школы» иногда приходит с lesson_type=0 (числом) и
    # is_distant=null. Старая версия myschoolpy на этом падала целиком, и
    # человек видел общее «Не удалось получить данные».
    lesson = ms.Lesson.model_validate({
        "lesson_id": "l1", "lesson_type": 0, "is_distant": None,
    })
    assert lesson.lesson_type == "0"
    assert lesson.is_distant is False


def test_netschoolpy_does_not_ship_its_own_myschoolpy():
    # Оба пакета лежали в одном каталоге: установка netschoolpy 10.0.0
    # перезаписывала файлы myschoolpy старыми моделями.
    import importlib.metadata

    files = {str(item) for item in (importlib.metadata.distribution("netschoolpy").files or [])}
    assert not any(name.startswith("myschoolpy/") for name in files)


def test_classifies_myschool_errors():
    assert classify(ms_errors.SessionExpired("x")) is Reason.AUTH
    assert classify(ms_errors.InvalidCredentials("x")) is Reason.CREDENTIALS
    assert classify(ms_errors.ESIAInvalidCredentials("x")) is Reason.CREDENTIALS
    assert classify(ms_errors.MFAError("x")) is Reason.MFA
    assert classify(ms_errors.AccountLocked("x")) is Reason.RATE_LIMIT
    assert classify(ms_errors.ServerUnavailable("x")) is Reason.SERVER_UNAVAILABLE


# ── пул и сервис ────────────────────────────────────────────

class MySchool:  # имя важно: пул узнаёт клиента «Моей школы» по классу
    instances: list["MySchool"] = []

    def __init__(self, proxy=None):
        self.import_error: Exception | None = None
        self.imported: str | None = None
        self.closed = False
        self.calls = []
        MySchool.instances.append(self)

    async def import_session(self, payload):
        if self.import_error:
            raise self.import_error
        self.imported = payload

    def export_session(self):
        return '{"mode": "bearer", "access_token": "T"}'

    async def is_alive(self):
        return True

    async def students(self, role="student"):
        return [ms.Student.model_validate(STUDENT_B), ms.Student.model_validate(STUDENT_A)] if role == "student" else []

    async def lessons(self, student, start, end=None):
        self.calls.append(("lessons", student.id))
        return parsed()[0]

    async def marks(self, student, start, end=None):
        return parsed()[1]

    async def homeworks(self, student, start, end=None):
        return parsed()[2]

    async def current_year(self):
        return "2026"

    async def period_marks(self, student, year=None):
        self.calls.append(("period_marks", student.id, year))
        return [ms.PeriodMarks.model_validate({"class_id": "c", "academ_year": 2026, "periods": [
            {"period_id": "p1", "period_num": 1, "period_type_value": 1,
             "period_start_date": "2026-09-01", "period_end_date": "2026-10-25",
             "subject_name": "Физика", "fact": "5.0", "recent_plan": "4"},
            {"period_id": "p2", "period_num": 2, "period_type_value": 1,
             "subject_name": "Физика", "fact": None, "recent_plan": "5"},
            {"period_id": "p3", "period_num": 1, "period_type_value": 4,
             "subject_name": "История", "fact": "4.00"},
        ]})]

    async def year_marks(self, student, year=None):
        self.calls.append(("year_marks", student.id, year))
        return [ms.YearMark.model_validate({"class_id": "c", "subject_id": "s1",
                                           "subject_name": "Физика", "fact": "4.0", "final_fact": "5.0"})]

    async def close(self):
        self.closed = True


@pytest.fixture(autouse=True)
def reset():
    MySchool.instances.clear()
    yield


def myschool_user(**kwargs):
    base = make_user(url=MYSCHOOL_URL, api_mode=ApiMode.MYSCHOOL,
                     credentials=Credentials(login_type=LoginType.ESIA, remember=False), **kwargs)
    return replace(base, school=myschool_school())


async def service_for(db, user):
    await UserRepository(db).save(user)
    await SessionRepository(db).save(user.telegram_id, '{"mode": "bearer", "access_token": "T"}')
    pool = SessionPool(SETTINGS, SessionRepository(db), myschool_factory=lambda proxy: MySchool(proxy))
    return DiaryService(pool, UserRepository(db))


async def test_fetch_diary_reads_myschool_with_saved_token(db):
    user = myschool_user()
    service = await service_for(db, user)
    days = await service.fetch_period(user, DAY, DAY + dt.timedelta(days=1), today=DAY)
    client = MySchool.instances[0]
    assert client.imported == '{"mode": "bearer", "access_token": "T"}'
    assert client.calls == [("lessons", "aaa")]  # ученик №1 — первый по id, не по порядку ответа
    assert [m.mark for d in days for m in d.marks] == ["4", "5"]


async def test_fetch_official_marks_for_selected_myschool_student(db):
    user = myschool_user(selected_student_id=2)
    service = await service_for(db, user)
    assert await service.fetch_totals(user) == {
        "Физика": {"terms": {"q1": {"mark": "5", "average": None}}, "year": "4", "final": "5"},
        "История": {"terms": {"h1": {"mark": "4", "average": None}}, "year": "", "final": ""},
    }
    assert MySchool.instances[0].calls == [("period_marks", "bbb", "2026"), ("year_marks", "bbb", "2026")]
    assert await service.fetch_terms(user, school_year_id=2026) == [
        {"name": "1 четверть", "startDate": "2026-09-01", "endDate": "2026-10-25"},
    ]


async def test_fetch_diary_includes_sunday_of_last_requested_week():
    service = DiaryService(None, None)
    service.fetch_period = AsyncMock(return_value=[])
    user = myschool_user()
    await service.fetch_diary(user, weeks_back=0, weeks_forward=1, today=DAY)
    service.fetch_period.assert_awaited_once_with(
        user, dt.date(2026, 10, 26), dt.date(2026, 11, 8), today=DAY,
    )


async def test_sync_students_numbers_students_and_keeps_selection(db):
    user = myschool_user()
    service = await service_for(db, user)
    synced = await service.sync_students(user)
    assert [(s.id, s.name) for s in synced.available_students] == [
        (1, "Иванов Иван"), (2, "Иванов Пётр")]
    assert (synced.selected_student_id, synced.student_name) == (1, "Иванов Иван")

    second = await service.sync_students(replace(synced, selected_student_id=2))
    assert (second.selected_student_id, second.student_name) == (2, "Иванов Пётр")
    days = await service.fetch_period(second, DAY, DAY, today=DAY)
    assert MySchool.instances[0].calls[-1] == ("lessons", "bbb") and days


async def test_expired_token_asks_to_login_again(db):
    user = myschool_user()
    service = await service_for(db, user)
    original = MySchool.__init__

    def failing(self, proxy=None):
        original(self, proxy)
        self.import_error = ms_errors.SessionExpired("истёк")

    MySchool.__init__ = failing
    try:
        with pytest.raises(NetSchoolError) as caught:
            await service.fetch_period(user, DAY, DAY, today=DAY)
    finally:
        MySchool.__init__ = original
    assert caught.value.reason is Reason.AUTH and "/login" in caught.value.user_message
    assert await SessionRepository(db).load(user.telegram_id) is None


async def test_netschool_only_features_are_refused(db):
    user = myschool_user()
    service = await service_for(db, user)
    with pytest.raises(NetSchoolError) as caught:
        await service.fetch_mail(user)
    assert "«Моей школы»" in caught.value.user_message
    assert await service.fetch_recent_events(user) is None
    with pytest.raises(NetSchoolError):
        await service.switch_api(user, ApiMode.MOBILE)


class TestMaterials:
    LINK = "https://sgo.example.ru/webapi/attachments/abc"

    def _homework(self, materials):
        return ms.Homework.model_validate({
            "homeworks_id": "h", "subject_name": "Физика", "description": "",
            "plan_ready_date": "2026-10-23 00:00:00.0", "materials": materials})

    def test_material_gets_stable_id_and_link_is_remembered(self):
        from app.netschool import myschool
        material = {"name": "Презентация.pptx", "link": self.LINK, "id": "1_2"}
        (day,) = build_days([], [], [self._homework([material])], owner=(1, "aaa"))
        (attachment,) = day.homework[0].attachments
        assert attachment.name == "Презентация.pptx"
        assert attachment.id == myschool.material_id(self.LINK) < 2 ** 53
        assert myschool._LINKS[(1, "aaa"), attachment.id] == self.LINK

    def test_material_without_link_has_no_id(self):
        (day,) = build_days([], [], [self._homework([{"name": "Файл"}])])
        assert day.homework[0].attachments[0].id is None

    async def test_download_uses_remembered_link(self, monkeypatch):
        import httpx
        from app.netschool import myschool
        user = myschool_user()
        client = MySchool()
        file_id = myschool._remember((user.telegram_id, "aaa"), self.LINK)
        real = httpx.AsyncClient
        seen = []

        def handler(request):
            assert request.extensions["sni_hostname"] == "sgo.example.ru"
            seen.append((request.url.host, request.headers["Host"]))
            return httpx.Response(200, content=b"data")

        monkeypatch.setattr(httpx, "AsyncClient",
                            lambda **kw: real(transport=httpx.MockTransport(handler), **kw))

        async def resolve(url):
            assert str(url) == self.LINK
            return "8.8.8.8"

        monkeypatch.setattr(myschool, "_public_material_address", resolve)
        assert await myschool.download_material(client, user, file_id) == b"data"
        with pytest.raises(NetSchoolError, match="Файл не найден"):
            await myschool.download_material(client, replace(user, telegram_id=user.telegram_id + 1), file_id)
        with pytest.raises(NetSchoolError, match="Файл не найден"):
            await myschool.download_material(client, replace(user, selected_student_id=2), file_id)
        assert seen == [("8.8.8.8", "sgo.example.ru")]

    async def test_nonpublic_redirect_is_rejected_before_connect(self, monkeypatch):
        import asyncio
        import httpx
        from app.netschool import myschool

        resolved = []
        requested = []

        async def resolve(host, *args, **kwargs):
            resolved.append(host)
            address = "8.8.8.8" if host == "sgo.example.ru" else "10.0.0.1"
            return [(None, None, None, "", (address, 443))]

        def handler(request):
            requested.append(request.url.host)
            return httpx.Response(302, headers={"Location": "https://files.example.ru/material"})

        real = httpx.AsyncClient
        monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolve)
        monkeypatch.setattr(httpx, "AsyncClient",
                            lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
        with pytest.raises(NetSchoolError, match="Недопустимый адрес материала"):
            await myschool._download_public_material(httpx.URL(self.LINK))
        assert resolved == ["sgo.example.ru", "files.example.ru"]
        assert requested == ["8.8.8.8"]


def test_duplicate_homework_rows_collapse():
    row = {"homeworks_id": "h", "subject_name": "Физика", "description": "§1",
           "plan_ready_date": "2026-10-23 00:00:00.0"}
    items = [ms.Homework.model_validate(dict(row, homeworks_id=i)) for i in ("a", "b")]
    (day,) = build_days([], [], items)
    assert len(day.homework) == 1
