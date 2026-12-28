from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qs

import httpx
import pytest

from app.netschool.service import DiaryService
from app.netschool.teacher_journal import TeacherJournalConflict, mark_form


@pytest.fixture
def lesson():
    journal = {
        "students": [{"id": 1}, {"id": 2}],
        "assignments": [
            {"id": 10, "classMeetingId": 7}, {"id": 11, "classMeetingId": 7},
        ],
        "marks": [{"studentId": 2, "assignmentId": 11, "mark": 4}],
    }
    sheet = {
        "lesson": {"id": 17},
        "attendance": [{"studentId": 2, "reason": "Н"}],
        "assignments": [{"id": 10, "results": []}, {"id": 11, "results": [{"studentId": 2, "mark": 4}]}],
    }
    return journal, sheet


def test_grade_form_preserves_other_marks_and_attendance(lesson):
    form = mark_form(
        *lesson, class_id=5, subject_group_id=6, meeting_id=7,
        assignment_id=10, student_id=1, mark=5, previous=None,
    )
    request = httpx.Request("POST", "https://example.test", data=form)
    encoded = parse_qs(request.content.decode(), keep_blank_values=True)
    assert encoded["AID"] == ["10", "11"]
    assert encoded["G_10"] == ["5", ""]
    assert encoded["G_11"] == ["", "4"]
    assert encoded["M_10"] == ["1"]
    assert encoded["M_11"] == ["2"]
    assert encoded["Reason"] == ["", "Н"]
    assert encoded["SID"] == ["1", "2"]
    assert form["lessonId"] == 17


def test_grade_form_rejects_outdated_cell(lesson):
    with pytest.raises(TeacherJournalConflict, match="Оценка уже изменилась"):
        mark_form(
            *lesson, class_id=5, subject_group_id=6, meeting_id=7,
            assignment_id=11, student_id=2, mark=5, previous=3,
        )


def test_grade_form_rejects_disagreement_between_period_and_lesson(lesson):
    lesson[1]["assignments"][1]["results"][0]["mark"] = 3
    with pytest.raises(TeacherJournalConflict):
        mark_form(
            *lesson, class_id=5, subject_group_id=6, meeting_id=7,
            assignment_id=10, student_id=1, mark=5, previous=None,
        )


async def test_create_control_work_then_save_sheet_and_weight(lesson):
    journal, sheet = lesson
    journal["classMeeting"] = [{"id": 7}]
    assignment = {
        "id": 12, "cmId": 7, "subjectGroup": {"id": 6},
        "studentsAssignInfo": {"classAssign": True, "studentIds": None},
        "assignmentType": 4, "description": "", "assignmentName": "Контрольная",
        "isNotAssigned": False, "attachments": [{"attachmentGuid": "file"}],
    }
    client = SimpleNamespace(
        _authed_get=AsyncMock(side_effect=[
            httpx.Response(200, json={"journals": [journal]}),
            httpx.Response(200, json={"class": {"id": 5, "grade": 7}}),
            httpx.Response(200, json=sheet),
            httpx.Response(200, json=journal["students"]),
            httpx.Response(200, json={**assignment, "weight": 2}),
            httpx.Response(200, json={**assignment, "weight": 3}),
        ]),
        _authed_post=AsyncMock(side_effect=[
            httpx.Response(200, json={"message": None}), httpx.Response(204),
        ]),
        _http=SimpleNamespace(_send=AsyncMock(return_value=httpx.Response(200, json=12))),
    )

    @asynccontextmanager
    async def acquire_teacher(user):
        yield client

    service = DiaryService(SimpleNamespace(acquire_teacher=acquire_teacher), None)
    assert await service.save_teacher_column(
        None, class_id=5, subject_group_id=6, term_id=1, year_id=2,
        meeting_id=7, name="Контрольная", weight=3,
    ) == 12

    put = client._http._send.await_args
    assert put.args == ("PUT", "assignments")
    assert put.kwargs["json"]["assignTypeId"] == 4
    journal_write, weight_write = client._authed_post.await_args_list
    assert journal_write.args == ("grade/journal/edit",)
    assert journal_write.kwargs["data"]["G_11"] == ["", 4]
    assert journal_write.kwargs["data"]["Reason"] == ["", "Н"]
    assert weight_write.args == ("assignments",)
    assert weight_write.kwargs["json"]["weight"] == "3"
    assert weight_write.kwargs["json"]["attachmentGuids"] == ["file"]


async def test_save_teacher_totals_preserves_other_students():
    roster = [{"id": 1}, {"id": 2}]
    previous = [{"studentId": 2, "mark": 4, "subjectGroupId": 2, "termId": 3}]
    expected = [{"studentId": 1, "mark": 5}, {"studentId": 2, "mark": 4}]
    saved = [{**row, "subjectGroupId": 2, "termId": 3} for row in expected]
    client = SimpleNamespace(
        _authed_get=AsyncMock(side_effect=[
            SimpleNamespace(json=lambda: {"journals": [{"students": roster}]}),
            SimpleNamespace(json=lambda: roster),
            SimpleNamespace(json=lambda: previous),
            SimpleNamespace(json=lambda: roster),
            SimpleNamespace(json=lambda: saved),
        ]),
        _authed_post=AsyncMock(return_value=httpx.Response(200, request=httpx.Request("POST", "https://example.test"))),
    )

    @asynccontextmanager
    async def acquire(user):
        yield client

    service = DiaryService(SimpleNamespace(acquire_teacher=acquire), None)
    await service.save_teacher_totals(None, class_id=1, subject_group_id=2, term_id=3, year_id=4, marks={1: 5})
    assert [call.args[0] for call in client._authed_get.await_args_list] == [
        "grade/journal", "grade/studentList", "grade/journal/totals",
        "grade/studentList", "grade/journal/totals",
    ]
    client._authed_post.assert_awaited_once_with(
        "grade/journal/totals", params={"sgId": 2, "termId": 3}, json=expected,
    )


def test_totals_snapshot_rejects_missing_students():
    from app.netschool.teacher_journal import totals_snapshot

    with pytest.raises(TeacherJournalConflict):
        totals_snapshot([{"studentId": 1, "mark": 5}], {1, 2})


def test_totals_snapshot_sparse_period_preserves_special_marks():
    from app.netschool.teacher_journal import totals_snapshot

    rows = [{"studentId": 2, "subjectGroupId": 7, "termId": 4, "mark": -1}]
    assert totals_snapshot(rows, {1, 2}, subject_group_id=7, term_id=4) == {1: None, 2: -1}
    with pytest.raises(TeacherJournalConflict):
        totals_snapshot(rows, {1, 2}, subject_group_id=7, term_id=5)

async def test_teacher_journal_includes_saved_totals_from_the_school():
    from tests.test_repositories import make_user

    client = SimpleNamespace(_authed_get=AsyncMock(side_effect=[
        SimpleNamespace(json=lambda: {"journals": [{"students": [{"id": 1}, {"id": 2}]}]}),
        SimpleNamespace(json=lambda: [
            {"studentId": 2, "subjectGroupId": 2, "termId": 3, "mark": 4},
        ]),
    ]))

    @asynccontextmanager
    async def acquire(user):
        yield client

    service = DiaryService(SimpleNamespace(acquire_teacher=acquire, acquire=acquire), None)
    payload = await service.fetch_teacher_journal(make_user(), class_id=1, subject_group_id=2,
                                                  term_id=3, year_id=4)
    assert payload["journals"][0]["totalMarks"] == [{"studentId": 2, "mark": 4}]
    assert client._authed_get.await_args.args == ("grade/journal/totals",)
    assert client._authed_get.await_args.kwargs["params"] == {"sgId": 2, "termId": 3}
