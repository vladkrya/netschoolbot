"""Serialize the SGO lesson sheet while preserving other cells."""

from typing import Any


class TeacherJournalConflict(Exception):
    pass


def mark_form(
    journal: dict[str, Any], lesson_sheet: dict[str, Any], *,
    class_id: int, subject_group_id: int, meeting_id: int,
    assignment_id: int | None = None, student_id: int | None = None,
    mark: int | None = None, previous: int | None = None,
) -> dict[str, Any]:
    conflict = "Журнал изменился или содержит неподдерживаемые оценки. Обновите его перед сохранением."
    students = [row["id"] for row in journal["students"]]
    assignments = lesson_sheet["assignments"]
    if not students or len(set(students)) != len(students):
        raise TeacherJournalConflict(conflict)
    if any(column.get("isNotAssigned") for column in assignments):
        raise TeacherJournalConflict(conflict)
    column_ids = [column["id"] for column in assignments]
    expected_columns = {
        row["id"] for row in journal["assignments"] if row["classMeetingId"] == meeting_id
    }
    if (set(column_ids) != expected_columns or len(column_ids) != len(expected_columns)
            or (assignment_id is not None
                and (assignment_id not in expected_columns or student_id not in students))):
        raise TeacherJournalConflict(conflict)
    marks = {}
    for row in journal["marks"]:
        if row["assignmentId"] not in expected_columns:
            continue
        key = row["assignmentId"], row["studentId"]
        value = row["mark"]
        if key in marks or key[1] not in students or str(value) not in ("1", "2", "3", "4", "5"):
            raise TeacherJournalConflict(conflict)
        marks[key] = int(value)
    required = {}
    for column in assignments:
        results = column["results"]
        column_marks = {sid: value for (cid, sid), value in marks.items() if cid == column["id"]}
        sheet_marks = {row["studentId"]: int(row["mark"]) for row in results
                       if row["mark"] not in (None, "")}
        if len({row["studentId"] for row in results}) != len(results):
            raise TeacherJournalConflict(conflict)
        required[column["id"]] = {row["studentId"] for row in results if row.get("duty")}
        if not required[column["id"]].issubset(students):
            raise TeacherJournalConflict(conflict)
        if sheet_marks != column_marks:
            raise TeacherJournalConflict(conflict)

    key = assignment_id, student_id
    if assignment_id is not None and marks.get(key) != previous:
        raise TeacherJournalConflict("Оценка уже изменилась. Обновите журнал.")
    reasons = {}
    for row in lesson_sheet["attendance"]:
        sid, reason = row["studentId"], row["reason"]
        if sid not in students or sid in reasons or not isinstance(reason, str):
            raise TeacherJournalConflict(conflict)
        reasons[sid] = reason

    lesson = lesson_sheet.get("lesson") or {}
    if assignment_id is not None:
        marks[key] = mark
    return {
        "AID": column_ids,
        **{f"G_{cid}": [marks.get((cid, sid), "") for sid in students] for cid in column_ids},
        **{f"M_{cid}": [sid for sid in students if sid in required[cid] or (cid, sid) in marks]
           for cid in column_ids},
        "DKRAID": [column["id"] for column in assignments if column.get("typeId") == 16],
        "Reason": [reasons.get(sid, "") for sid in students],
        "SID": students,
        "classId": class_id,
        "cmid": meeting_id,
        "grade": -1,
        "lessonId": lesson.get("id", -1),
        "saveJournal": 1,
        "sgid": subject_group_id,
    }


def assignment_weight_payload(assignment: dict[str, Any], *, weight: int,
                              class_id: int, meeting_id: int, group_id: int) -> dict[str, Any]:
    if assignment["cmId"] != meeting_id or assignment["subjectGroup"]["id"] != group_id:
        raise TeacherJournalConflict("Задание относится к другому уроку или предмету.")
    roster = assignment["studentsAssignInfo"]
    activity = assignment.get("activityDetails") or {}
    diagnostic = assignment.get("diagnosticAssignInfo") or {}
    variant = diagnostic.get("variant") or {}
    return {
        "id": assignment["id"], "assignTypeId": assignment["assignmentType"],
        "description": assignment["description"], "name": assignment["assignmentName"],
        "sgId": group_id, "weight": str(weight), "cmId": meeting_id,
        "issueCmId": assignment.get("issueCmId"), "isNotAssigned": assignment["isNotAssigned"],
        "classAssignment": int(bool(roster["classAssign"])),
        "students": [] if roster["classAssign"] else roster["studentIds"],
        "activityId": assignment.get("activityId"),
        "attachmentGuids": [row["attachmentGuid"] for row in (assignment.get("attachments") or [])],
        "classId": class_id, "grade": -1, "estimatedTime": assignment.get("estimatedTime"),
        **({"considerDKR": diagnostic.get("considerResults"), "variantId": variant.get("id"),
            "testPlanId": variant.get("testPlanId")} if diagnostic else {}),
        **({"startDate": activity.get("startdate"), "dueDate": activity.get("duedate")}
           if activity else {}),
    }


def totals_snapshot(payload, roster: set[int], *, subject_group_id: int | None = None,
                    term_id: int | None = None) -> dict[int, int | None]:
    """Read the sparse totals list returned by the school's totals endpoint.

    With a verified roster and period, omitted students have no saved mark.
    Preserve the original special marks (-1 through -5).
    """
    if not isinstance(payload, list):
        raise TeacherJournalConflict("Не удалось прочитать итоговые оценки.")
    sparse = subject_group_id is not None and term_id is not None
    result = {}
    for row in payload:
        if not isinstance(row, dict) or "mark" not in row:
            break
        student_id = row.get("studentId", row.get("id"))
        mark = row["mark"]
        if sparse and (row.get("subjectGroupId") != subject_group_id or row.get("termId") != term_id):
            raise TeacherJournalConflict("Обнаружены итоговые оценки из другой группы или периода.")
        if isinstance(mark, str) and mark in {str(n) for n in range(-5, 6) if n}:
            mark = int(mark)
        if mark == "":
            mark = None
        if (type(student_id) is not int or student_id not in roster or student_id in result
                or (mark is not None and (type(mark) is not int or mark == 0 or not -5 <= mark <= 5))):
            break
        result[student_id] = mark
    else:
        if sparse:
            return dict.fromkeys(sorted(roster)) | result
        if result.keys() == roster:
            return result
    raise TeacherJournalConflict("Не удалось прочитать все текущие итоговые оценки. Запись недоступна.")
