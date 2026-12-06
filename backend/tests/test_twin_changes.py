"""Tests for the fixes and twin integration added in the upes-twin copy (see README "Changes")."""

from __future__ import annotations

import io

from app.config import Settings, to_campus_local
from app.services.optimization import optimize_classroom_allocation
from app.services.simulation import run_close_building, run_enrollment_growth
from tests.test_extended_api import bearer, campus_fixture_data


# ---------------------------------------------------------------- security

def test_dev_secret_is_random_not_a_published_constant():
    a, b = Settings(ENV="dev"), Settings(ENV="dev")
    assert a.SECRET_KEY != b.SECRET_KEY
    assert "development-only" not in a.SECRET_KEY


def test_students_cannot_fake_sensor_ticks(client, db_session):
    data = campus_fixture_data(db_session)
    resp = client.post("/telemetry/tick?inject_anomaly=true", headers=bearer(data["student_user"]))
    assert resp.status_code == 403


def test_csv_students_get_unique_passwords(client, db_session, admin_headers):
    campus_fixture_data(db_session)
    csv_text = (
        "roll_number,name,email,department_code,semester\n"
        "R-10,Asha,asha@example.test,COMP,1\n"
        "R-11,Ravi,ravi@example.test,COMP,1\n"
        "R-12,Bad,bad@example.test,NOPE,1\n"
    )
    resp = client.post(
        "/ingestion/csv?entity_type=students",
        files={"file": ("s.csv", io.BytesIO(csv_text.encode()), "text/csv")},
        headers=admin_headers,
    )
    body = resp.json()
    assert resp.status_code == 200
    assert body["imported"] == 2 and len(body["errors"]) == 1
    passwords = {c["temporary_password"] for c in body["credentials"]}
    assert len(passwords) == 2 and "student123" not in passwords
    login = client.post("/auth/login", data={"username": "asha@example.test",
                                             "password": body["credentials"][0]["temporary_password"]})
    assert login.status_code == 200


def test_change_password(client, db_session):
    data = campus_fixture_data(db_session)
    h = bearer(data["student_user"])
    wrong = client.post("/auth/change-password", json={"current_password": "nope", "new_password": "new-pass-123"}, headers=h)
    assert wrong.status_code == 403
    ok = client.post("/auth/change-password",
                     json={"current_password": "student-password", "new_password": "new-pass-123"}, headers=h)
    assert ok.status_code == 204
    assert client.post("/auth/login", data={"username": "student@example.test", "password": "new-pass-123"}).status_code == 200


def test_successful_logins_do_not_use_up_the_rate_limit(client, db_session):
    campus_fixture_data(db_session)
    for _ in range(15):
        r = client.post("/auth/login", data={"username": "student@example.test", "password": "student-password"})
        assert r.status_code == 200


def test_student_prediction_list_hides_lecture_rooms(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    assert client.post(f"/predictions/occupancy/{data['room'].id}?n_future=2", headers=admin_headers).status_code == 200
    assert client.get("/predictions", headers=admin_headers).json()["total"] == 2
    assert client.get("/predictions", headers=bearer(data["student_user"])).json()["total"] == 0


def test_recent_forecast_is_reused_not_retrained(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    url = f"/predictions/energy/{data['building'].id}?n_future=3"
    first = client.post(url, headers=admin_headers).json()
    second = client.post(url, headers=admin_headers).json()
    assert [p["id"] for p in first] == [p["id"] for p in second]
    assert client.get("/predictions", headers=admin_headers).json()["total"] == 3


# ---------------------------------------------------------------- bugs

def test_pagination_is_bounded(client, db_session, admin_headers):
    campus_fixture_data(db_session)
    assert client.get("/buildings?page_size=100000", headers=admin_headers).status_code == 422
    assert client.get("/buildings?page=0", headers=admin_headers).status_code == 422


def test_timetable_rejects_double_booking(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    clash = {
        "course_id": data["course"].id, "classroom_id": data["room"].id, "faculty_id": data["faculty"].id,
        "day_of_week": 0, "start_hour": 9, "end_hour": 11,
    }
    assert client.post("/timetable", json=clash, headers=admin_headers).status_code == 409
    clash.update(start_hour=10, end_hour=11)  # touching, not overlapping
    assert client.post("/timetable", json=clash, headers=admin_headers).status_code == 201


def test_bad_room_kind_is_a_422_not_a_500(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    resp = client.post("/classrooms", headers=admin_headers, json={
        "name": "X", "code": "X1", "building_id": data["building"].id, "kind": "cafeteria", "capacity": 10,
    })
    assert resp.status_code == 422


def test_simulation_rejects_boolean_percent(client, db_session, admin_headers):
    campus_fixture_data(db_session)
    resp = client.post("/simulations", headers=admin_headers, json={
        "name": "t", "simulation_type": "enrollment_growth", "parameters": {"percent": True},
    })
    assert resp.status_code == 422


def test_campus_time_is_ist():
    from datetime import datetime
    assert to_campus_local(datetime(2026, 12, 1, 10, 0)) == datetime(2026, 12, 1, 15, 30)


def test_optimizer_never_double_books_overlapping_slots():
    rooms = [{"id": 1, "capacity": 40, "kind": "classroom"}, {"id": 2, "capacity": 100, "kind": "classroom"}]
    slots = [  # 9-11 and 10-12 overlap but have different exact times
        {"id": 1, "course_id": 1, "classroom_id": 2, "enrollment": 30, "day_of_week": 0, "start_hour": 9, "end_hour": 11, "kind": "classroom"},
        {"id": 2, "course_id": 2, "classroom_id": 2, "enrollment": 35, "day_of_week": 0, "start_hour": 10, "end_hour": 12, "kind": "classroom"},
    ]
    result = optimize_classroom_allocation(slots, rooms)
    final = {s["id"]: s["classroom_id"] for s in slots}
    for ch in result["changes"]:
        final[ch["timetable_id"]] = ch["new_classroom_id"]
    assert final[1] != final[2]


def _sim_state():
    return {
        "buildings": [{"id": 1, "name": "A", "code": "A", "building_type": "academic"},
                      {"id": 2, "name": "B", "code": "B", "building_type": "academic"}],
        "classrooms": [
            {"id": 1, "name": "Lab A", "code": "LA", "building_id": 1, "kind": "lab", "capacity": 30},
            {"id": 2, "name": "Room B", "code": "RB", "building_id": 2, "kind": "classroom", "capacity": 60},
            {"id": 3, "name": "Small", "code": "SM", "building_id": 2, "kind": "classroom", "capacity": 10},
        ],
        "courses": [{"id": 1, "name": "C", "code": "C", "department_id": 1},
                    {"id": 2, "name": "D", "code": "D", "department_id": 1}],
        "enrollments": [{"student_id": i, "course_id": 1} for i in range(15)]
                       + [{"student_id": 100 + i, "course_id": 2} for i in range(12)],
        "timetable_slots": [
            {"id": 1, "course_id": 1, "classroom_id": 1, "faculty_id": 1, "day_of_week": 0, "start_hour": 9, "end_hour": 10},
            {"id": 2, "course_id": 2, "classroom_id": 3, "faculty_id": 2, "day_of_week": 1, "start_hour": 9, "end_hour": 10},
        ],
    }


def test_growth_rounds_up_and_separates_existing_overcapacity():
    result = run_enrollment_growth(_sim_state(), 5)
    assert result["deltas"]["enrollment_change"] == 2        # ceil(0.75) + ceil(0.6)
    assert result["baseline_metrics"]["overcapacity_slots"] == 1  # 12 students in a 10-seat room already
    assert result["deltas"]["new_overcapacity_slots"] == 0


def test_close_building_keeps_lab_sessions_in_labs():
    result = run_close_building(_sim_state(), 1)
    assert result["scenario_metrics"]["failed_relocations"] == 1  # only lab is in the closed building


# ---------------------------------------------------------------- twin link

def test_public_feed_needs_no_login_and_shows_only_linked_blocks(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    assert client.get("/public/twin").json()["buildings"] == []
    resp = client.patch(f"/buildings/{data['building'].id}", json={"twin_ref": "abc-123"}, headers=admin_headers)
    assert resp.status_code == 200 and resp.json()["twin_ref"] == "abc-123"
    from app.redis_client import cache_delete
    cache_delete("public:twin:v1")
    feed = client.get("/public/twin").json()
    assert feed["simulated"] is True
    [b] = feed["buildings"]
    assert b["twin_ref"] == "abc-123"
    assert [s["kind"] for s in b["public_spaces"]] == ["library"]  # the lecture room is not public


def test_twin_ref_must_be_unique(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    other = client.post("/buildings", headers=admin_headers, json={
        "name": "B", "code": "B2", "university_id": data["university"].id, "building_type": "lab", "twin_ref": "dup-1",
    })
    assert other.status_code == 201
    clash = client.patch(f"/buildings/{data['building'].id}", json={"twin_ref": "dup-1"}, headers=admin_headers)
    assert clash.status_code == 409


def test_health_is_503_when_database_is_down(client):
    from app.deps import get_db
    from app.main import app

    class Broken:
        def execute(self, *_a, **_k):
            raise RuntimeError("db down")

    app.dependency_overrides[get_db] = lambda: Broken()
    assert client.get("/health").status_code == 503



# ---------------------------------------------------------------- dashboard support

def test_faculty_and_student_lists_include_names(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    fac = client.get("/faculty", headers=admin_headers).json()["items"]
    stu = client.get("/students", headers=bearer(data["faculty_user"])).json()["items"]
    assert fac[0]["name"] == "Faculty" and stu[0]["name"] == "Student"


def test_course_attendance_for_the_teaching_faculty_only(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    url = f"/courses/{data['course'].id}/attendance"
    rows = client.get(url, headers=bearer(data["faculty_user"])).json()
    assert rows[0]["name"] == "Student" and rows[0]["percentage"] == 100.0
    assert client.get(url, headers=bearer(data["student_user"])).status_code == 403
    assert client.get(url, headers=admin_headers).status_code == 200
    other = client.post("/auth/users", headers=admin_headers, json={
        "email": "f2@example.test", "name": "Other", "password": "other-pass-1", "role": "faculty"})
    from app.models import Faculty, User
    u = db_session.get(User, other.json()["id"])
    db_session.add(Faculty(user_id=u.id, department_id=data["department"].id, employee_id="F-2", designation="Lecturer"))
    db_session.commit()
    assert client.get(url, headers=bearer(u)).status_code == 403



# ---------------------------------------------------------------- energy is admin / facility manager only

def test_energy_data_is_refused_to_students_and_faculty(client, db_session):
    data = campus_fixture_data(db_session)
    bid = data["building"].id
    for u in (data["student_user"], data["faculty_user"]):
        h = bearer(u)
        assert client.get("/twin/state", headers=h).status_code == 403
        assert client.get(f"/telemetry/energy?building_id={bid}", headers=h).status_code == 403
        assert client.post(f"/predictions/energy/{bid}?n_future=2", headers=h).status_code == 403


def test_energy_data_allowed_for_facility_manager(client, db_session):
    data = campus_fixture_data(db_session)
    from app.models import User, UserRole
    from app.security import hash_password
    fm = User(email="fm@example.test", name="FM", hashed_password=hash_password("fm-password"),
              role=UserRole.facility_manager, is_active=True)
    db_session.add(fm)
    db_session.commit()
    h = bearer(fm)
    assert client.get("/twin/state", headers=h).status_code == 200
    assert client.post(f"/predictions/energy/{data['building'].id}?n_future=2", headers=h).status_code == 200


def test_prediction_list_hides_energy_from_faculty(client, db_session, admin_headers):
    data = campus_fixture_data(db_session)
    client.post(f"/predictions/energy/{data['building'].id}?n_future=2", headers=admin_headers)
    client.post(f"/predictions/occupancy/{data['room'].id}?n_future=2", headers=admin_headers)
    items = client.get("/predictions", headers=bearer(data["faculty_user"])).json()["items"]
    assert items and all(p["metric"] != "energy" for p in items)
