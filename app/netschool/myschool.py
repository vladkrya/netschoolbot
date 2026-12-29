"""«Госуслуги Моя школа» как источник дневника.

Библиотека `myschoolpy` отдаёт уроки, оценки и задания по неделям; здесь они
собираются в те же `DiaryDay`, с которыми работают слежение, бот и мини-приложение.
Итоговые оценки и учебные периоды тоже приводятся к общей форме API.

Идентификаторы учеников там строки (UUID), а у пользователя бота
`selected_student_id` — число. Поэтому учеником считается номер в списке
`students()` (с единицы); список отсортирован по id и не меняется, пока не
привязали другого ребёнка.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import hashlib
import ipaddress
import re
import socket
from collections import defaultdict
from typing import Any

import httpx

from ..domain.models import School, Student, User
from ..domain.periods import PERIOD_KEYS
from .mapping import _mark_code
from ..domain.records import ABSENCE_LABELS, Attachment, DiaryDay, HomeworkRecord, Lesson, MarkRecord
from .errors import NetSchoolError, Reason

MYSCHOOL_URL = "https://www.gosuslugi.ru/api/myschool"
MYSCHOOL_NAME = "Госуслуги Моя школа"

MAX_MATERIAL_BYTES = 50 * 1024 * 1024
MATERIAL_TIMEOUT_S = 90
# Окно, в котором ищем файл, когда процесс перезапустился и ссылок в памяти нет.
LOOKUP_DAYS_BACK, LOOKUP_DAYS_FORWARD = 90, 60
LINKS_LIMIT = 5000

HOMEWORK_TYPE = "Домашнее задание"
DEFAULT_WORK = "Оценка"


# Файлы заданий в «Моей школе» — ссылки, а бот и мини-приложение называют вложение
# числом. Число считается из ссылки, а ссылки по числу помнятся здесь: качать можно
# только то, что API отдал самому ученику.
_LINKS: dict[tuple[tuple[int, str], int], str] = {}


def material_id(url: str) -> int:
    """Стабильное число для ссылки на файл (помещается в безопасное для JS целое)."""
    digest = hashlib.blake2b(url.encode(), digest_size=7).digest()
    return int.from_bytes(digest, "big") & (2 ** 53 - 1)


def _remember(owner: tuple[int, str], url: str) -> int:
    if len(_LINKS) >= LINKS_LIMIT:
        for key in list(_LINKS)[: LINKS_LIMIT // 2]:
            del _LINKS[key]
    file_id = material_id(url)
    _LINKS[owner, file_id] = url
    return file_id


def myschool_school() -> School:
    return School(url=MYSCHOOL_URL, name=MYSCHOOL_NAME)


def new_client(proxy: str | None = None) -> Any:
    from myschoolpy import MySchool

    # Продлевать cookies незачем: сессия — bearer-токен, им управляет пул.
    return MySchool(proxy=proxy, keepalive_interval=None)


async def list_students(client: Any) -> list[Any]:
    """Ученики аккаунта: сам ученик или, для родителя, его дети."""
    from myschoolpy import exceptions as ms

    for role in ("student", "parent"):
        try:
            found = await client.students(role=role)
        except (ms.NotFound, ms.AccessDenied):
            continue
        if found:
            return sorted(found, key=lambda s: s.id)
    return []


def to_domain_students(students: list[Any]) -> tuple[Student, ...]:
    return tuple(Student(id=i, name=s.full_name) for i, s in enumerate(students, 1))


def pick_student(students: list[Any], user: User) -> Any:
    if not students:
        raise NetSchoolError(Reason.UNKNOWN, "В «Моей школе» нет учеников для этого аккаунта")
    index = (user.selected_student_id or 1) - 1
    return students[index] if 0 <= index < len(students) else students[0]


async def fetch_days(client: Any, user: User, start: dt.date, end: dt.date) -> list[DiaryDay]:
    student = pick_student(await list_students(client), user)
    lessons = await client.lessons(student, start, end)
    marks = await client.marks(student, start, end)
    homeworks = await client.homeworks(student, start, end)
    return build_days(lessons, marks, homeworks, owner=(user.telegram_id, str(student.id)))


# Коды period_type_value из официального приложения «Моя школа».
_PERIOD_TYPES = {1: ("q", "четверть"), 3: ("t", "триместр"), 4: ("h", "полугодие")}


def _period_key(mark: Any) -> str | None:
    kind = _PERIOD_TYPES.get(mark.period_type_value)
    if kind is None:
        return None
    key = f"{kind[0]}{mark.period_num}"
    return key if key in PERIOD_KEYS else None


async def fetch_totals(client: Any, user: User, school_year_id: int | None = None) -> dict[str, dict[str, Any]]:
    student = pick_student(await list_students(client), user)
    year = school_year_id if school_year_id is not None else await client.current_year()
    periods = await client.period_marks(student, year)
    annual = await client.year_marks(student, year)
    result: dict[str, dict[str, Any]] = {}
    for group in periods:
        for item in group.periods:
            key = _period_key(item)
            mark = _mark_code(item.fact)
            name = item.subject_name.strip()
            if key and name and mark:
                totals = result.setdefault(name, {"terms": {}, "year": "", "final": ""})
                totals["terms"][key] = {"mark": mark, "average": None}
    for item in annual:
        year_mark, final_mark = _mark_code(item.fact), _mark_code(item.final_fact)
        name = item.subject_name.strip()
        if name and (year_mark or final_mark):
            totals = result.setdefault(name, {"terms": {}, "year": "", "final": ""})
            totals["year"] = year_mark or totals["year"]
            totals["final"] = final_mark or totals["final"]
    return result


async def fetch_terms(client: Any, user: User, school_year_id: int | None = None) -> list[dict[str, Any]]:
    student = pick_student(await list_students(client), user)
    groups = await client.period_marks(student, school_year_id)
    terms: dict[str, dict[str, Any]] = {}
    for group in groups:
        for item in group.periods:
            key = _period_key(item)
            if key and item.period_start_date and item.period_end_date:
                terms[key] = {
                    "name": f"{item.period_num} {_PERIOD_TYPES[item.period_type_value][1]}",
                    "startDate": item.period_start_date.isoformat(),
                    "endDate": item.period_end_date.isoformat(),
                }
    return list(terms.values())


def _hhmm(value: dt.datetime | None) -> str:
    return value.strftime("%H:%M") if value else ""


def _int(value: Any, default: int = 1) -> int:
    try:
        return max(1, round(float(value)))
    except (TypeError, ValueError):
        return default


def _absence(lesson: Any) -> str:
    """Convert datamart attendance codes using their accompanying description."""
    code = _mark_code(lesson.skip_type).upper()
    if code in ABSENCE_LABELS:
        return code
    description = (lesson.skip_description or "").strip().lower()
    if description.startswith(("присутств", "посетил", "явка")):
        return ""
    if "опозда" in description:
        return "ОП"
    if "освобожд" in description:
        return "ОСВ"
    if "болезн" in description or "болел" in description:
        return "Б"
    if "неуваж" in description or "без уваж" in description or "без причины" in description:
        return "НП"
    if "уваж" in description:
        return "УП"
    if code.isdecimal():
        # Коды витрины сверены с отметками того же ученика в СГО.
        return {"0": "", "1": "УП", "3": "Б"}.get(code, "Н")
    if description and any(word in description for word in ("пропуск", "отсутств", "неявка")):
        return "Н"
    return code


def build_days(
    lessons: list[Any], marks: list[Any], homeworks: list[Any], *, owner: tuple[int, str] | None = None,
) -> list[DiaryDay]:
    """Уроки, оценки и задания → дни дневника."""
    days: dict[dt.date, DiaryDay] = {}

    def day_of(date: dt.date) -> DiaryDay:
        return days.setdefault(date, DiaryDay(day=date))

    numbers: dict[str, int] = {}
    per_day: dict[dt.date, dict[tuple, list[Any]]] = defaultdict(dict)
    for lesson in sorted((item for item in lessons if item.start), key=lambda item: item.start):
        slot = (lesson.start, lesson.end, lesson.subject_name)
        per_day[lesson.start.date()].setdefault(slot, []).append(lesson)
    for slots in per_day.values():
        for number, variants in enumerate(slots.values(), 1):
            for lesson in variants:
                numbers[lesson.id] = number

    mark_records: dict[dt.date, list[MarkRecord]] = defaultdict(list)
    seen: dict[tuple, int] = defaultdict(int)
    seen_mark_ids: set[str] = set()
    for mark in sorted(marks, key=lambda m: (m.date or dt.date.min, m.id, m.lesson_id not in numbers)):
        value = str(mark.value).strip() if mark.value is not None else ""
        if not mark.date or not value or (mark.id and mark.id in seen_mark_ids):
            continue
        if mark.id:
            seen_mark_ids.add(mark.id)
        kind = (mark.work_type or DEFAULT_WORK).strip()
        content = (mark.work_name or "").strip()
        key = (mark.date, mark.subject_name, kind, content)
        index = seen[key]
        seen[key] += 1
        record = MarkRecord(
            subject=mark.subject_name,
            date=mark.date,
            assignment_type=kind,
            content=content,
            mark=value,
            weight=_int(mark.weight),
            comment=(mark.comment or "").strip(),
            lesson_number=numbers.get(mark.lesson_id or ""),
            assignment_index=index,
            published_at=mark.created,
        )
        mark_records[mark.date].append(record)
        day_of(mark.date).marks.append(record)

    homework_records: list[HomeworkRecord] = []
    seen_homework: set[str] = set()
    for item in sorted(homeworks, key=lambda h: (h.plan_ready_date or dt.date.min, h.id)):
        if not item.plan_ready_date:
            continue
        record = HomeworkRecord(
            subject=item.subject_name,
            due_date=item.plan_ready_date,
            assignment_type=HOMEWORK_TYPE,
            text=re.sub(r"\s+", " ", item.description or "").strip(),
            lesson_number=numbers.get(item.ready_lesson_id or ""),
            attachments=tuple(_attachments(item.materials, owner)),
            external_id=item.id,
            # Пустой комментарий: карточки задания в «Моей школе» нет, спрашивать нечего.
            comment="",
        )
        # Datamart отдаёт одно задание несколькими строками (по числу выдач).
        if record.identity in seen_homework:
            continue
        seen_homework.add(record.identity)
        homework_records.append(record)
        day_of(item.plan_ready_date).homework.append(record)

    for date, slots in per_day.items():
        day = day_of(date)
        # Витрина может вернуть несколько строк одного урока. Сохраняем
        # привязки оценок и заданий ко всем его идентификаторам.
        for number, variants in enumerate(slots.values(), 1):
            lesson = variants[0]
            day.lessons.append(Lesson(
                number=number,
                subject=lesson.subject_name,
                start=_hhmm(lesson.start),
                end=_hhmm(lesson.end),
                room=next((item.room.strip() for item in variants if item.room and item.room.strip()), ""),
                teacher=next((item.teacher for item in variants if item.teacher), ""),
                topic=next((item.theme.strip() for item in variants if item.theme and item.theme.strip()), ""),
                absence=next((code for item in variants if (code := _absence(item))), ""),
                marks=tuple(
                    m for m in mark_records.get(date, ())
                    if m.subject == lesson.subject_name and m.lesson_number == number
                ),
                homework=tuple(
                    h for h in homework_records
                    if h.due_date == date and h.subject == lesson.subject_name and h.lesson_number == number
                ),
            ))
    return sorted(days.values(), key=lambda d: d.day)


def _attachments(materials: list[Any], owner: tuple[int, str] | None) -> list[Attachment]:
    items = []
    for material in materials or []:
        if isinstance(material, dict):
            name = material.get("title") or material.get("name") or material.get("link")
            link = material.get("link") or material.get("url") or ""
        else:
            name, link = str(material), ""
        if not name:
            continue
        file_id = None
        if isinstance(link, str) and link.startswith("https://"):
            file_id = _remember(owner, link) if owner is not None else material_id(link)
        items.append(Attachment(id=file_id, name=str(name)))
    return items


async def _public_material_address(url: httpx.URL) -> str:
    if url.scheme != "https" or not url.host or url.userinfo or url.port not in (None, 443):
        raise NetSchoolError(Reason.UNKNOWN, "Недопустимый адрес материала.")
    records = await asyncio.get_running_loop().getaddrinfo(
        url.raw_host.decode("ascii"), 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP,
    )
    addresses = [ipaddress.ip_address(record[4][0]) for record in records]
    if not addresses or any(
        not address.is_global or address.is_multicast or address.is_reserved for address in addresses
    ):
        raise NetSchoolError(Reason.UNKNOWN, "Недопустимый адрес материала.")
    return str(addresses[0])


async def download_material(client: Any, user: User, attachment_id: int) -> bytes:
    """Файл из дневника выбранного ученика."""
    student = pick_student(await list_students(client), user)
    key = (user.telegram_id, str(student.id)), attachment_id
    link = _LINKS.get(key)
    if link is None:
        today = dt.date.today()
        homeworks = await client.homeworks(
            student, today - dt.timedelta(days=LOOKUP_DAYS_BACK), today + dt.timedelta(days=LOOKUP_DAYS_FORWARD),
        )
        for item in homeworks:
            _attachments(item.materials, key[0])
        link = _LINKS.get(key)
    if link is None:
        raise NetSchoolError(Reason.UNKNOWN, "Файл не найден среди заданий «Моей школы».")

    try:
        async with asyncio.timeout(MATERIAL_TIMEOUT_S):
            return await _download_public_material(httpx.URL(link))
    except (httpx.TransportError, httpx.InvalidURL, OSError, TimeoutError) as exc:
        raise NetSchoolError(Reason.SERVER_UNAVAILABLE, "Сервер школы не отдал файл. Попробуйте позже.") from exc


async def _download_public_material(url: httpx.URL) -> bytes:
    # Подключаемся к проверенному IP, сохраняя имя хоста для Host и TLS.
    # Повторное DNS-разрешение между проверкой и соединением не требуется.
    limits = httpx.Limits(max_keepalive_connections=0)
    async with httpx.AsyncClient(trust_env=False, limits=limits, timeout=MATERIAL_TIMEOUT_S) as http:
        for _ in range(6):
            address = await _public_material_address(url)
            hostname = url.raw_host.decode("ascii")
            async with http.stream(
                "GET", url.copy_with(host=address), headers={"Host": url.netloc.decode("ascii")},
                extensions={"sni_hostname": hostname}, follow_redirects=False,
            ) as response:
                if response.has_redirect_location:
                    url = url.join(response.headers["Location"])
                    continue
                if response.status_code != 200:
                    raise NetSchoolError(Reason.UNKNOWN, "Не удалось скачать файл из «Моей школы».")
                chunks, size = [], 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > MAX_MATERIAL_BYTES:
                        raise NetSchoolError(Reason.UNKNOWN, "Файл слишком большой.")
                    chunks.append(chunk)
                return b"".join(chunks)
    raise NetSchoolError(Reason.UNKNOWN, "Слишком много перенаправлений при скачивании материала.")
