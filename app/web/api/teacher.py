"""Классный журнал учителя."""

from __future__ import annotations

from aiohttp import web

from ...context import AppContext
from ...domain.models import User
from ...netschool.teacher_journal import TeacherJournalConflict
from .base import _cached, context, current_user, json_error, routes


def _positive(query: web.MultiDictProxy[str], name: str) -> int | None:
    try:
        value = int(query[name])
    except (KeyError, TypeError, ValueError):
        return None
    return value if value > 0 else None


@routes.get("/api/teacher/journal/filter")
async def teacher_journal_filter(request: web.Request) -> web.Response:
    """Справочник классов, предметов и периодов учительского журнала."""
    async def produce(app: AppContext, user: User):
        return await app.diary.fetch_teacher_journal_filter(user)

    return await _cached(request, "teacher:journal:filter:v3", produce)


@routes.get("/api/teacher/journal")
async def teacher_journal(request: web.Request) -> web.Response:
    """Один read-only снимок журнала выбранного класса, предмета и периода."""
    values = {name: _positive(request.query, name)
              for name in ("class_id", "subject_group_id", "term_id", "year_id")}
    if any(value is None for value in values.values()):
        return json_error("Укажите класс, предмет, период и учебный год")
    try:
        grade = int(request.query.get("grade", "-1"))
    except ValueError:
        return json_error("Некорректная параллель")
    grade = grade if grade >= -1 else -1

    is_iup = request.query.get("iup") in ("1", "true")

    async def produce(app: AppContext, user: User):
        return await app.diary.fetch_teacher_journal(
            user, class_id=values["class_id"], subject_group_id=values["subject_group_id"],
            term_id=values["term_id"], year_id=values["year_id"], grade=grade, is_iup=is_iup,
        )

    section = "teacher:journal:" + ":".join(str(values[name]) for name in values) + f":{grade}:{int(is_iup)}"
    return await _cached(request, section, produce, fresh_seconds=60)


@routes.post("/api/teacher/journal/mark")
async def teacher_journal_mark(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except ValueError:
        return json_error("Некорректный запрос")
    ids = ("class_id", "subject_group_id", "term_id", "year_id",
           "meeting_id", "assignment_id", "student_id")
    if not isinstance(body, dict) or any(
        type(body.get(key)) is not int or body[key] <= 0 for key in ids
    ):
        return json_error("Укажите класс, урок, задание и ученика")
    mark, previous = body.get("mark"), body.get("previous")
    if (type(mark) is not int or mark not in range(1, 6)
            or "previous" not in body
            or (previous is not None and (type(previous) is not int or previous not in range(1, 6)))):
        return json_error("Оценка должна быть числом от 1 до 5")
    app, user = context(request), current_user(request)
    try:
        await app.diary.save_teacher_mark(user, **{key: body[key] for key in ids},
                                          mark=mark, previous=previous)
    except TeacherJournalConflict as exc:
        return json_error(str(exc), status=409)
    return web.json_response({"ok": True})


@routes.post("/api/teacher/journal/column")
async def teacher_journal_column(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except ValueError:
        return json_error("Некорректный запрос")
    ids = ("class_id", "subject_group_id", "term_id", "year_id", "meeting_id")
    if not isinstance(body, dict) or any(
        type(body.get(key)) is not int or body[key] <= 0 for key in ids
    ):
        return json_error("Укажите класс, предмет, период и урок")
    weight = body.get("weight")
    if type(weight) is not int or weight <= 0:
        return json_error("Вес должен быть положительным целым числом")
    assignment_id = body.get("assignment_id")
    name = body.get("name")
    if assignment_id is None:
        if not isinstance(name, str) or not name.strip():
            return json_error("Укажите название контрольной")
        name = name.strip()
    elif type(assignment_id) is not int or assignment_id <= 0:
        return json_error("Некорректный идентификатор колонки")
    try:
        saved_id = await context(request).diary.save_teacher_column(
            current_user(request), **{key: body[key] for key in ids},
            weight=weight, name=name, assignment_id=assignment_id,
        )
    except TeacherJournalConflict as exc:
        return json_error(str(exc), status=409)
    return web.json_response({"ok": True, "data": {"id": saved_id}})


@routes.post("/api/teacher/journal/totals")
async def teacher_journal_totals(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except ValueError:
        return json_error("Некорректный запрос")
    ids = ("class_id", "subject_group_id", "term_id", "year_id")
    if not isinstance(body, dict) or any(type(body.get(key)) is not int or body[key] <= 0 for key in ids):
        return json_error("Укажите класс, предмет, период и учебный год")
    rows = body.get("marks")
    if not isinstance(rows, list) or not rows:
        return json_error("Выберите оценки для сохранения")
    marks = {}
    for row in rows:
        if not isinstance(row, dict):
            return json_error("Некорректная оценка")
        student_id, mark = row.get("studentId"), row.get("mark")
        if (type(student_id) is not int or student_id <= 0 or student_id in marks
                or type(mark) is not int or mark not in range(2, 6)):
            return json_error("Укажите ученика и оценку от 2 до 5")
        marks[student_id] = mark
    try:
        await context(request).diary.save_teacher_totals(
            current_user(request), **{key: body[key] for key in ids}, marks=marks,
        )
    except TeacherJournalConflict as exc:
        return json_error(str(exc), status=409)
    return web.json_response({"ok": True})
