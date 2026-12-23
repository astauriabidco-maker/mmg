"""Synthetic workshop execution tests. Never use an existing database or client PDF."""
from copy import deepcopy
from datetime import datetime, timedelta

import fitz
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend import models
from backend.core.security import get_current_user, get_pvc_dispatch_user, get_workshop_operator_user
from backend.database import get_db
from backend.routers.v2_workshop import router
from backend.services import workshop_execution as workshop

ADMIN = {"sub": "bureau"}
ALICE = {"sub": "alice"}
BOB = {"sub": "bob"}


@pytest.fixture()
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    models.Base.metadata.create_all(engine)
    with sessionmaker(bind=engine, autoflush=False)() as session:
        stations = [models.Station(code="PVC_DEBIT", display_name="Débit fictif", material="PVC", order_index=10),
                    models.Station(code="PVC_SOUDURE", display_name="Soudure fictive", material="PVC", order_index=20),
                    models.Station(code="ALU_DEBIT", display_name="Débit ALU fictif", material="ALU", order_index=10)]
        permissions = [models.Permission(code=code) for code in (
            "PROD_VIEW", "planning:start", "planning:pause", "planning:stop", "planning:report_issue")]
        role = models.Role(name="OPERATOR", permissions=permissions)
        session.add_all(stations + [role])
        session.add_all([
            models.User(username="bureau", role="ADMIN", is_active=True, pin_hash="synthetic"),
            models.User(username="alice", role="OPERATOR", team="EQUIPE-A", is_active=True,
                        stations=stations[:2], pin_hash="synthetic"),
            models.User(username="bob", role="OPERATOR", team="EQUIPE-B", is_active=True,
                        stations=stations[:2], pin_hash="synthetic"),
            models.User(username="alu", role="OPERATOR", team="EQUIPE-A", is_active=True,
                        stations=stations[2:], pin_hash="synthetic"),
        ])
        session.commit()
        yield session
    engine.dispose()


def payload(**changes):
    result = {"source_id": "a" * 64, "reference": "FICTIF-001", "client_name": "CLIENT SYNTHETIQUE",
              "notes": "Note bureau fictive", "priority": 25, "positions": [{
                  "reference": "P1", "description": "Fabrication synthétique", "quantity": 3,
                  "material": "PVC", "width": 900, "height": 1100,
                  "position_type": "FABRICATION", "source_page": 1,
              }]}
    result.update(changes)
    return result


def create(db, data=None):
    return workshop.create_workshop_order(db, data or payload(), ADMIN)


def released(db, data=None):
    order = create(db, data)
    workshop.release_order(db, order["id"], ADMIN)
    db.commit()
    return order


def assign(db, task, username="alice", **kwargs):
    result = workshop.assign_task(db, task["id"], {"assigned_to": username, **kwargs}, ADMIN)
    db.commit()
    return result


def action(db, task, verb, request_id, who=ALICE, **kwargs):
    result = workshop.execute_task(db, task["id"], verb, {"request_id": request_id, **kwargs}, who)
    db.commit()
    return result


def reject(db, call, status=409):
    with pytest.raises(HTTPException) as exc:
        call()
    assert exc.value.status_code == status, exc.value.detail
    db.rollback()


def test_team_individual_clocks_single_quantity_and_idempotence(db, monkeypatch):
    clock = [datetime(2026, 11, 27, 12)]
    monkeypatch.setattr(workshop, "utcnow", lambda: clock[0])
    first = released(db)["positions"][0]["operations"][0]
    assign(db, first, participant_usernames=["bob"])
    assert [task["id"] for task in workshop.list_tasks(db, BOB)] == [first["id"]]
    reject(db, lambda: action(db, first, "join", "no-leader", who=BOB))
    reject(db, lambda: action(db, first, "start", "helper-start", who=BOB), 403)
    action(db, first, "start", "lead-start")
    clock[0] += timedelta(seconds=10)
    joined = action(db, first, "join", "bob-join", who=BOB)
    assert action(db, first, "join", "bob-join", who=BOB) == joined
    assert joined["active_operator"] == "alice"
    assert {p["username"] for p in joined["active_operators"]} == {"alice", "bob"}
    assert len(db.query(models.WorkshopSession).filter_by(ended_at=None).all()) == 2
    reject(db, lambda: action(db, first, "complete", "helper-count", who=BOB, quantity=3))
    reject(db, lambda: action(db, first, "pause", "helper-pause-all", who=BOB, reason="Test"))
    clock[0] += timedelta(seconds=20)
    done = action(db, first, "complete", "lead-count", quantity=3)
    assert done["completed_quantity"] == 3 and done["status"] == "DONE"
    assert done["active_seconds"] == 50  # Alice 30s + Bob 20s; 3 pieces, never 6.
    assert {row["username"]: row["active_seconds"] for row in done["operator_times"]} == {"alice": 30, "bob": 20}
    assert done["active_operators"] == []
    assert db.query(models.WorkshopSession).filter_by(ended_at=None).count() == 0
    assert action(db, first, "complete", "lead-count", quantity=3) == done
    db.expire_all()
    assert workshop.list_tasks(db, BOB)[0]["active_seconds"] == 50


def test_helper_leave_rejoin_and_global_busy_guard(db, monkeypatch):
    clock = [datetime(2026, 11, 27, 12)]
    monkeypatch.setattr(workshop, "utcnow", lambda: clock[0])
    first = released(db)["positions"][0]["operations"][0]
    other = released(db, payload(source_id="b" * 64, reference="FICTIF-EQUIPE"))["positions"][0]["operations"][0]
    assign(db, first, participant_usernames=["bob"])
    assign(db, other, "bob")
    action(db, first, "start", "lead")
    action(db, other, "start", "bob-other", who=BOB)
    reject(db, lambda: action(db, first, "join", "bob-busy", who=BOB))
    action(db, other, "pause", "bob-free", who=BOB, reason="Aide au vitrage")
    action(db, first, "join", "bob-join", who=BOB)
    reject(db, lambda: action(db, other, "start", "bob-double", who=BOB))
    reject(db, lambda: action(db, first, "leave", "empty-reason", who=BOB, reason=" "), 422)
    clock[0] += timedelta(seconds=10)
    left = action(db, first, "leave", "bob-leave", who=BOB, reason="Autre poste")
    assert left["active_operator"] == "alice" and left["status"] == "IN_PROGRESS"
    assert len(left["active_operators"]) == 1
    clock[0] += timedelta(seconds=5)
    action(db, first, "join", "bob-rejoin", who=BOB)
    clock[0] += timedelta(seconds=5)
    paused = action(db, first, "pause", "lead-pause", reason="Réglage commun")
    assert paused["status"] == "PAUSED" and paused["active_operators"] == []
    assert {row["username"]: row["active_seconds"] for row in paused["operator_times"]}["bob"] == 15
    action(db, other, "start", "bob-released-by-leader", who=BOB)


def test_team_machine_transition_requires_helpers_to_leave(db):
    first = released(db)["positions"][0]["operations"][0]
    assign(db, first, participant_usernames=["bob"], autonomous_allowed=True)
    action(db, first, "start", "lead-start")
    action(db, first, "join", "helper-join", who=BOB)
    reject(db, lambda: action(db, first, "machine-start", "crew-on-machine", machine_name="TEST"))
    action(db, first, "leave", "helper-leave", who=BOB, reason="Cycle automatique")
    action(db, first, "machine-start", "machine-ready", machine_name="TEST")
    reject(db, lambda: action(db, first, "join", "join-machine", who=BOB))
    action(db, first, "machine-stop", "machine-finished")
    action(db, first, "start", "control")
    action(db, first, "join", "help-control", who=BOB)
    result = action(db, first, "issue", "problem", reason="Défaut commun")
    assert result["status"] == "ISSUE" and result["active_operators"] == []


@pytest.mark.parametrize("participants", [["alice"], ["bob", "bob"], ["missing"], ["alu"], [" "], [None], "bob"])
def test_team_assignment_rejects_invalid_or_unqualified_helpers(db, participants):
    first = released(db)["positions"][0]["operations"][0]
    reject(db, lambda: assign(db, first, participant_usernames=participants), 422)


def test_only_dispatcher_can_assign_helpers_and_cannot_change_active_crew(db):
    first = released(db)["positions"][0]["operations"][0]
    reject(db, lambda: workshop.assign_task(db, first["id"], {"assigned_to": "alice", "participant_usernames": ["bob"]}, ALICE), 403)
    reject(db, lambda: assign(db, first, None, participant_usernames=["bob"]), 422)
    assign(db, first, participant_usernames=["bob"])
    action(db, first, "start", "lead")
    reject(db, lambda: assign(db, first, participant_usernames=[]))
    bob = db.query(models.User).filter_by(username="bob").one()
    bob.stations = []
    db.commit()
    reject(db, lambda: action(db, first, "join", "revoked-helper", who=BOB), 403)


def test_team_join_requires_explicit_assignment_not_just_same_team(db):
    first = released(db)["positions"][0]["operations"][0]
    bob = db.query(models.User).filter_by(username="bob").one()
    bob.team = "EQUIPE-A"
    db.commit()
    assign(db, first, None, team="EQUIPE-A")
    action(db, first, "start", "lead")
    reject(db, lambda: action(db, first, "join", "unassigned-helper", who=BOB), 403)


def test_team_http_membership_and_responsible_quantity_permissions(db):
    first = released(db)["positions"][0]["operations"][0]
    who = [ADMIN]
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: who[0]
    endpoint = f"/v2/workshop/tasks/{first['id']}"
    with TestClient(app) as client:
        response = client.patch(endpoint + "/assign", json={"assigned_to": "alice", "participant_usernames": ["bob"]})
        assert response.status_code == 200 and response.json()["participant_usernames"] == ["bob"]
        who[0] = ALICE
        assert client.post(endpoint + "/start", json={"request_id": "team-http-start"}).status_code == 200
        who[0] = BOB
        assert client.post(endpoint + "/join", json={"request_id": "team-http-join", "quantity": 3}).status_code == 422
        joined = client.post(endpoint + "/join", json={"request_id": "team-http-join"})
        assert joined.status_code == 200 and len(joined.json()["active_operators"]) == 2
        assert client.post(endpoint + "/complete", json={"request_id": "helper-http-count", "quantity": 3}).status_code == 409
        assert client.post(endpoint + "/leave", json={"request_id": "team-http-leave", "reason": "Aide terminée"}).status_code == 200
        who[0] = ALICE
        done = client.post(endpoint + "/complete", json={"request_id": "team-http-done", "quantity": 3})
        assert done.status_code == 200 and done.json()["completed_quantity"] == 3


def test_machine_cycle_releases_operator_without_double_counting(db, monkeypatch):
    clock = [datetime(2026, 11, 27, 10)]
    monkeypatch.setattr(workshop, "utcnow", lambda: clock[0])
    first_order = released(db)
    first = first_order["positions"][0]["operations"][0]
    other_order = released(db, payload(source_id="b" * 64, reference="FICTIF-PARALLELE"))
    other = other_order["positions"][0]["operations"][0]
    assign(db, first, autonomous_allowed=True)
    assign(db, other)
    action(db, first, "start", "human-start")
    clock[0] += timedelta(seconds=10)
    automated = action(db, first, "machine-start", "machine-start", machine_name="  soudeuse-01  ")
    assert automated["machine_running"] and automated["machine_name"] == "SOUDEUSE-01"
    assert automated["active_operator"] is None
    assert automated["machine_operator"] == "alice"
    assert automated["active_seconds"] == 10
    assert action(db, first, "machine-start", "machine-start", machine_name="  soudeuse-01  ") == automated
    assert db.query(models.WorkshopMachineCycle).count() == 1
    action(db, other, "start", "parallel-human")
    clock[0] += timedelta(seconds=30)
    current = workshop.serialize_task(db, db.get(models.Planning, first["id"]))
    assert current["active_seconds"] == 10 and current["machine_seconds"] == 30
    reject(db, lambda: action(db, first, "complete", "too-early-machine", quantity=1))
    stopped = action(db, first, "machine-stop", "machine-stop")
    assert stopped["status"] == "PAUSED" and stopped["completed_quantity"] == 0
    assert stopped["machine_seconds"] == 30 and stopped["active_seconds"] == 10
    assert action(db, first, "machine-stop", "machine-stop") == stopped
    # Finishing the autonomous cycle does not free or steal the other human task.
    reject(db, lambda: action(db, first, "start", "human-still-busy"))
    action(db, other, "pause", "pause-other", reason="Contrôle des pièces")
    action(db, first, "start", "human-control")
    clock[0] += timedelta(seconds=5)
    done = action(db, first, "complete", "finish-first", quantity=3)
    assert done["active_seconds"] == 15 and done["machine_seconds"] == 30
    assert done["completed_quantity"] == 3 and done["status"] == "DONE"
    db.expire_all()
    reloaded = workshop.list_tasks(db, ALICE)
    assert next(t for t in reloaded if t["id"] == first["id"])["machine_seconds"] == 30
    # Production logs remain human time only; machine time has its own ledger.
    task = db.get(models.Planning, first["id"])
    logs = db.query(models.ProductionLog).filter_by(order_id=task.order_id).all()
    assert sum(log.duration_seconds for log in logs) == 15


def test_machine_requires_dispatcher_authorization_and_active_owned_session(db):
    order = released(db)
    first = order["positions"][0]["operations"][0]
    assign(db, first)
    reject(db, lambda: action(db, first, "machine-start", "no-human", machine_name="TEST-01"))
    action(db, first, "start", "start-human")
    reject(db, lambda: action(db, first, "machine-start", "not-enabled", machine_name="TEST-01"), 403)
    reject(db, lambda: workshop.assign_task(db, first["id"], {"autonomous_allowed": True}, ALICE), 403)
    action(db, first, "pause", "pause-authorize", reason="Réglage")
    assign(db, first, autonomous_allowed=True)
    action(db, first, "start", "resume-authorized")
    action(db, first, "machine-start", "run-authorized", machine_name="TEST-01")
    reject(db, lambda: action(db, first, "machine-stop", "foreign-stop", who=BOB), 403)
    reject(db, lambda: action(db, first, "pause", "pause-machine", reason="Motif"))
    reject(db, lambda: workshop.assign_task(db, first["id"], {"assigned_to": "bob"}, ADMIN))


def test_machine_is_exclusive_across_orders_and_can_be_reused_after_stop(db):
    one = released(db)["positions"][0]["operations"][0]
    two = released(db, payload(source_id="c" * 64, reference="FICTIF-SECOND"))["positions"][0]["operations"][0]
    assign(db, one, autonomous_allowed=True)
    assign(db, two, autonomous_allowed=True)
    action(db, one, "start", "first-human")
    action(db, one, "machine-start", "first-machine", machine_name="test  01")
    action(db, two, "start", "second-human")
    reject(db, lambda: action(db, two, "machine-start", "occupied", machine_name=" TEST 01 "))
    assert db.query(models.WorkshopSession).filter_by(active_user_id=db.query(models.User).filter_by(username="alice").one().id).count() == 1
    action(db, one, "machine-stop", "free-machine")
    action(db, two, "machine-start", "reuse-machine", machine_name="TEST 01")
    assert db.query(models.WorkshopMachineCycle).filter(models.WorkshopMachineCycle.ended_at.is_(None)).count() == 1


def test_two_distinct_machine_cycles_can_run_for_one_operator(db):
    one = released(db)["positions"][0]["operations"][0]
    two = released(db, payload(source_id="d" * 64, reference="FICTIF-THIRD"))["positions"][0]["operations"][0]
    for task in (one, two):
        assign(db, task, autonomous_allowed=True)
        action(db, task, "start", f"human-{task['id']}")
        action(db, task, "machine-start", f"machine-{task['id']}", machine_name=f"TEST-{task['id']}")
    assert db.query(models.WorkshopSession).filter(models.WorkshopSession.ended_at.is_(None)).count() == 0
    assert db.query(models.WorkshopMachineCycle).filter(models.WorkshopMachineCycle.ended_at.is_(None)).count() == 2
    reject(db, lambda: action(db, one, "start", "manual-during-cycle"))


@pytest.mark.parametrize("name", ["", "   ", "x" * 121, None, 123])
def test_invalid_machine_identifier_does_not_close_human_session(db, name):
    first = released(db)["positions"][0]["operations"][0]
    assign(db, first, autonomous_allowed=True)
    action(db, first, "start", "human")
    reject(db, lambda: action(db, first, "machine-start", "invalid-machine", machine_name=name), 422)
    assert db.query(models.WorkshopSession).filter(models.WorkshopSession.ended_at.is_(None)).count() == 1


@pytest.mark.parametrize("collision", ["task", "machine"])
def test_database_guards_against_concurrent_machine_cycles(db, collision):
    first, second = released(db)["positions"][0]["operations"]
    user_id = db.query(models.User).filter_by(username="alice").one().id
    db.add(models.WorkshopMachineCycle(task_id=first["id"], active_task_id=first["id"],
        user_id=user_id, machine_key="TEST-01", active_machine_key="TEST-01"))
    db.commit()
    task_id = first["id"] if collision == "task" else second["id"]
    key = "TEST-02" if collision == "task" else "TEST-01"
    db.add(models.WorkshopMachineCycle(task_id=task_id, active_task_id=task_id,
        user_id=user_id, machine_key=key, active_machine_key=key))
    with pytest.raises(IntegrityError):
        db.flush()
    db.rollback()
    assert db.query(models.WorkshopMachineCycle).count() == 1


def test_machine_http_validation_idempotence_and_quantity_guard(db):
    first = released(db)["positions"][0]["operations"][0]
    assign(db, first, autonomous_allowed=True)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: ALICE
    endpoint = f"/v2/workshop/tasks/{first['id']}"
    with TestClient(app) as client:
        assert client.post(endpoint + "/start", json={"request_id": "http-human"}).status_code == 200
        for invalid in ("", "  ", "x" * 121, None, 23):
            assert client.post(endpoint + "/machine-start", json={"request_id": "bad", "machine_name": invalid}).status_code == 422
        body = {"request_id": "http-machine", "machine_name": "TEST-01"}
        started = client.post(endpoint + "/machine-start", json=body)
        assert started.status_code == 200 and started.json()["machine_running"]
        assert client.post(endpoint + "/machine-start", json=body).json() == started.json()
        assert client.post(endpoint + "/complete", json={"request_id": "no-count", "quantity": 3}).status_code == 409
        assert client.post(endpoint + "/machine-stop", json={"request_id": "http-stop"}).status_code == 200
        assert client.post(endpoint + "/start", json={"request_id": "http-control"}).status_code == 200
        assert client.post(endpoint + "/complete", json={"request_id": "http-done", "quantity": 3}).json()["status"] == "DONE"


def test_dashboard_refresh_queries_do_not_grow_per_position(db):
    create(db)
    statements = []

    def record_query(connection, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(db.bind, "before_cursor_execute", record_query)
    try:
        db.expire_all()
        assert len(workshop.list_orders(db, ADMIN)) == 1
        initial_queries = len(statements)
        data = payload(source_id="c" * 64, reference="FICTIF-MULTI")
        data["positions"] = [dict(data["positions"][0], reference=f"P{index}") for index in range(12)]
        create(db, data)
        db.expire_all()
        statements.clear()
        orders = workshop.list_orders(db, ADMIN)
        assert sum(len(order["positions"]) for order in orders) == 13
        assert len(statements) <= initial_queries + 2
    finally:
        event.remove(db.bind, "before_cursor_execute", record_query)


def test_import_idempotence_hash_and_reference_collision(db):
    original = payload(reference="  fictif-001  ")
    order = create(db, original)
    assert order["reference"] == "FICTIF-001"
    assert create(db, original)["id"] == order["id"]
    changed = deepcopy(original)
    changed["positions"][0]["quantity"] = 4
    reject(db, lambda: create(db, changed))
    reject(db, lambda: create(db, payload(source_id="b" * 64, reference="fictif-001")))
    assert db.query(models.WorkshopBatch).count() == 1
    assert db.query(models.Order).count() == 1


@pytest.mark.parametrize("quantity", [0, -1, 1.5, True, "3"])
def test_import_rejects_invalid_quantity_without_rows(db, quantity):
    data = payload()
    data["positions"][0]["quantity"] = quantity
    reject(db, lambda: create(db, data), 422)
    assert db.query(models.Order).count() == 0


def test_material_is_explicit_and_no_fallback(db):
    data = payload()
    data["positions"][0]["material"] = "UNKNOWN"
    reject(db, lambda: create(db, data), 422)


def test_draft_invisible_and_cannot_execute_or_assign(db):
    order = create(db)
    task = order["positions"][0]["operations"][0]
    assert workshop.list_tasks(db, ALICE) == []
    reject(db, lambda: workshop.assign_task(db, task["id"], {"assigned_to": "alice"}, ADMIN))
    reject(db, lambda: workshop.execute_task(db, task["id"], "start", {"request_id": "draft"}, ALICE))


def test_accessory_uses_only_debit_and_fabrication_requires_dimensions_at_release(db):
    data = payload()
    data["positions"][0].update(position_type="ACCESSORY", width=None, height=None,
                                description="Cornière fictive, longueur à qualifier")
    order = released(db, data)
    assert [t["station"] for t in order["positions"][0]["operations"]] == ["PVC_DEBIT"]
    unqualified = payload(source_id="b" * 64, reference="FICTIF-002")
    unqualified["positions"][0].update(width=None, height=None)
    draft = create(db, unqualified)
    reject(db, lambda: workshop.release_order(db, draft["id"], ADMIN), 422)


def test_partial_quantities_propagate_and_retries_do_not_duplicate(db):
    order = released(db)
    first, second = order["positions"][0]["operations"]
    assign(db, first)
    assign(db, second, "bob")
    reject(db, lambda: action(db, second, "start", "too-early", who=BOB))
    started = action(db, first, "start", "start-1")
    assert action(db, first, "start", "start-1") == started
    assert db.query(models.WorkshopSession).count() == 1
    complete = action(db, first, "complete", "partial-1", quantity=1)
    assert complete["status"] == "PAUSED"
    assert complete["completed_quantity"] == 1
    assert complete["available_quantity"] == 2
    assert action(db, first, "complete", "partial-1", quantity=1) == complete
    reject(db, lambda: action(db, first, "complete", "partial-1", quantity=2))
    second_row = db.get(models.Planning, second["id"])
    assert workshop.serialize_task(db, second_row)["available_quantity"] == 1
    action(db, second, "start", "start-2", who=BOB)
    reject(db, lambda: action(db, second, "complete", "overproduced", who=BOB, quantity=2))
    action(db, second, "complete", "complete-2", who=BOB, quantity=1)
    assert workshop.serialize_task(db, second_row)["available_quantity"] == 0
    assert db.query(models.WorkshopEvent).count() == 4
    assert db.query(models.ProductionLog).count() == 2
    assert db.query(models.StockMove).count() == 0


def test_elapsed_time_uses_total_seconds_over_days_and_open_session(db, monkeypatch):
    first = released(db)["positions"][0]["operations"][0]
    assign(db, first)
    baseline = datetime(2026, 1, 1, 10, 0)
    monkeypatch.setattr(workshop, "utcnow", lambda: baseline)
    action(db, first, "start", "start")
    later = baseline + timedelta(days=2, seconds=37)
    monkeypatch.setattr(workshop, "utcnow", lambda: later)
    row = db.get(models.Planning, first["id"])
    assert workshop.serialize_task(db, row)["active_seconds"] == 172837
    closed = action(db, first, "pause", "pause", reason="Pause fictive")
    assert closed["active_seconds"] == 172837
    session = db.query(models.WorkshopSession).one()
    assert session.total_seconds == 172837
    assert session.active_task_id is None and session.active_user_id is None
    log = db.query(models.ProductionLog).one()
    assert log.duration_seconds == 172837 and log.end_time == later
    assert closed["server_time"].endswith("Z")


def test_one_operator_cannot_run_two_tasks_but_two_operators_can(db):
    first, second = released(db)["positions"][0]["operations"]
    assign(db, first)
    assign(db, second)
    action(db, first, "start", "first")
    action(db, first, "complete", "partial", quantity=1)
    action(db, first, "start", "first-again")
    reject(db, lambda: action(db, second, "start", "parallel-same-user"))
    assign(db, second, "bob")
    action(db, second, "start", "parallel-other-user", who=BOB)
    assert db.query(models.WorkshopSession).filter(models.WorkshopSession.ended_at.is_(None)).count() == 2


def test_station_and_ownership_enforced_from_database_not_jwt(db):
    first = released(db)["positions"][0]["operations"][0]
    reject(db, lambda: assign(db, first, "alu"), 422)
    assign(db, first)
    reject(db, lambda: action(db, first, "start", "foreign", who=BOB), 403)
    alice = db.query(models.User).filter_by(username="alice").one()
    alice.stations = []
    db.commit()
    forged = {**ALICE, "stations": ["PVC_DEBIT"], "permissions": ["*"], "role": "ADMIN"}
    reject(db, lambda: action(db, first, "start", "revoked", who=forged), 403)
    assert workshop.list_tasks(db, forged) == []


def test_mine_team_requires_real_membership_and_station(db):
    first, second = released(db)["positions"][0]["operations"]
    workshop.assign_task(db, first["id"], {"team": "EQUIPE-A"}, ADMIN)
    db.commit()
    assign(db, second, "bob", team="EQUIPE-B")
    assert [t["id"] for t in workshop.list_tasks(db, ALICE)] == [first["id"]]
    assert [t["id"] for t in workshop.list_tasks(db, BOB)] == [second["id"]]
    assert workshop.list_tasks(db, {"sub": "alu", "team": "EQUIPE-A"}) == []
    assert [t["id"] for t in workshop.list_tasks(db, ALICE, mine=False)] == [first["id"]]
    reject(db, lambda: workshop.list_orders(db, ALICE), 403)
    reject(db, lambda: workshop.assign_task(db, first["id"], {"team": "INVENTEE"}, ADMIN), 422)


def test_issue_requires_explicit_chief_unblock_without_starting_session(db):
    first = released(db)["positions"][0]["operations"][0]
    assign(db, first)
    action(db, first, "start", "start")
    issue = action(db, first, "issue", "issue", reason="Défaut fictif")
    assert issue["status"] == "ISSUE"
    reject(db, lambda: action(db, first, "start", "illegal-resume"))
    reject(db, lambda: workshop.unblock_task(db, first["id"], {"request_id": "unblock", "reason": "Résolu"}, ALICE), 403)
    unblocked = workshop.unblock_task(db, first["id"], {"request_id": "unblock", "reason": "Contrôle chef fictif"}, ADMIN)
    db.commit()
    assert unblocked["status"] == "PAUSED" and unblocked["active_operator"] is None
    assert "Défaut fictif" in unblocked["issue_notes"]
    assert "Contrôle chef fictif" in unblocked["issue_notes"]
    assert workshop.unblock_task(db, first["id"], {"request_id": "unblock", "reason": "Contrôle chef fictif"}, ADMIN) == unblocked
    assert workshop.list_tasks(db, ALICE)[0]["block_release"]["rework_quantity"] == 0
    assert not db.query(models.WorkshopSession).filter_by(ended_at=None).count()
    action(db, first, "start", "resume")
    assert "block_release" not in workshop.list_tasks(db, ALICE)[0]
    assert db.query(models.WorkshopSession).count() == 2


def test_revision_notes_audit_and_bureau_permissions(db):
    first = released(db)["positions"][0]["operations"][0]
    assign(db, first)
    batch_id = db.get(models.Planning, first["id"]).order.batch_id
    before = workshop.get_workshop_order(db, batch_id, ADMIN)
    updated = workshop.update_order(db, batch_id, {"expected_revision": before["revision"],
        "priority": 100, "notes": "Note urgente synthétique", "due_date": "2026-12-01"}, ADMIN)
    db.commit()
    assert updated["updated_by"] == "bureau" and updated["revision"] == before["revision"] + 1
    reject(db, lambda: workshop.update_order(db, batch_id, {"expected_revision": before["revision"], "notes": "stale"}, ADMIN))
    mine = workshop.list_tasks(db, ALICE)[0]
    assert "order_notes" not in mine
    assert workshop.get_workshop_order(db, batch_id, ADMIN, bureau=True)["notes"] == "Note urgente synthétique"
    assert mine["order_priority"] == 100 and mine["priority"] == 25
    assert "client_name" not in mine
    assert mine["due_date"] == "2026-12-01T00:00:00Z"
    sales_role = models.Role(name="BUREAU_TEST", permissions=[models.Permission(code="SALES_EDIT")])
    db.add(sales_role)
    db.add(models.User(username="sales", role="BUREAU_TEST", pin_hash="synthetic", is_active=True))
    db.commit()
    assert workshop.list_orders(db, {"sub": "sales"})[0]["id"] == batch_id


def test_database_constraints_block_overproduction_and_duplicate_active_slots(db):
    first, second = released(db)["positions"][0]["operations"]
    row = db.get(models.Planning, first["id"])
    row.completed_quantity = 4
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    assign(db, first)
    action(db, first, "start", "active")
    alice = db.query(models.User).filter_by(username="alice").one()
    log = models.ProductionLog(order_id=row.order_id, station=second["station"],
                               material="PVC", operator_name="alice")
    db.add(log)
    db.flush()
    db.add(models.WorkshopSession(task_id=second["id"], active_task_id=second["id"],
        active_user_id=alice.id, user_id=alice.id, production_log_id=log.id,
        started_at=datetime(2026, 1, 1), total_seconds=0))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    assert db.query(models.WorkshopSession).count() == 1


def test_done_batch_and_no_rework_or_uncontrolled_reassignment(db):
    data = payload()
    data["positions"][0].update(position_type="ACCESSORY", quantity=1, width=None, height=None)
    order = released(db, data)
    first = order["positions"][0]["operations"][0]
    assign(db, first)
    action(db, first, "start", "start")
    reject(db, lambda: assign(db, first, "bob"))
    action(db, first, "complete", "complete", quantity=1)
    assert workshop.get_workshop_order(db, order["id"], ADMIN)["status"] == "AWAITING_VISA"
    reject(db, lambda: action(db, first, "start", "rework"))
    assert db.query(models.StockMove).count() == 0


def test_http_schema_validation_and_postcommit_notification_failure(db, monkeypatch):
    order = released(db)
    first = order["positions"][0]["operations"][0]
    assign(db, first)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: ALICE
    async def broken_notification(message):
        raise RuntimeError("Synthetic notification outage")
    monkeypatch.setattr("backend.routers.v2_workshop.manager.broadcast", broken_notification)
    with TestClient(app) as client:
        endpoint = f"/v2/workshop/tasks/{first['id']}"
        for invalid in (0, -1, 0.5, True, "2"):
            response = client.post(endpoint + "/complete", json={"quantity": invalid, "request_id": "invalid"})
            assert response.status_code == 422
        assert client.post(endpoint + "/start", json={"request_id": "http-start"}).status_code == 200
        assert client.post(endpoint + "/pause", json={"request_id": "pause", "reason": "  "}).status_code == 422
        assert client.post(endpoint + "/complete", json={"request_id": "http-complete", "quantity": 1}).status_code == 200
        assert client.post(endpoint + "/complete", json={"request_id": "http-complete", "quantity": 1}).status_code == 200
    assert db.get(models.Planning, first["id"]).completed_quantity == 1


def test_timer_monitors_use_continuous_individual_time_and_machine_clock(db, monkeypatch):
    clock = [datetime(2026, 11, 27, 8)]
    monkeypatch.setattr(workshop, 'utcnow', lambda: clock[0])
    first = released(db)['positions'][0]['operations'][0]
    assign(db, first, participant_usernames=['bob'], estimated_minutes=5, autonomous_allowed=True)
    action(db, first, 'start', 'timer-start')
    clock[0] += timedelta(minutes=29)
    action(db, first, 'join', 'timer-join', who=BOB)
    clock[0] += timedelta(minutes=2)
    task = workshop.list_tasks(db, ALICE)[0]
    timers = {t['username']: t for t in task['timer_monitors']}
    assert timers['alice']['threshold_seconds'] == 1800
    assert timers['alice']['due_at'] == '2026-11-27T08:30:00Z'
    assert timers['bob']['due_at'] == '2026-11-27T08:59:00Z'
    assert task['completed_quantity'] == 0  # Reading an alert never pauses or produces.
    action(db, first, 'leave', 'timer-leave', who=BOB, reason='Essai fictif')
    machine = action(db, first, 'machine-start', 'timer-machine', machine_name='FICTIF-01')
    assert len(machine['timer_monitors']) == 1
    assert machine['timer_monitors'][0]['kind'] == 'machine'
    assert machine['timer_monitors'][0]['threshold_seconds'] == 14400
    clock[0] += timedelta(hours=5)
    snapshot = workshop.list_tasks(db, ALICE)[0]
    assert snapshot['active_seconds'] == machine['active_seconds']
    assert snapshot['machine_seconds'] == 18000


@pytest.mark.parametrize('machine', [False, True])
def test_chief_timer_stop_is_audited_idempotent_and_never_changes_quantity(db, monkeypatch, machine):
    clock = [datetime(2026, 11, 27, 8)]
    monkeypatch.setattr(workshop, 'utcnow', lambda: clock[0])
    first = released(db)['positions'][0]['operations'][0]
    assign(db, first, participant_usernames=[] if machine else ['bob'], autonomous_allowed=machine)
    action(db, first, 'start', 'review-start')
    if machine:
        action(db, first, 'machine-start', 'review-machine', machine_name='FICTIF-01')
    else:
        action(db, first, 'join', 'review-helper', who=BOB)
    request = {'request_id': 'review-stop', 'reason': 'Chronomètre fictif oublié, vérifié par le chef'}
    reject(db, lambda: workshop.stop_forgotten_timer(db, first['id'], request, ALICE), 403)
    reject(db, lambda: workshop.stop_forgotten_timer(db, first['id'], {**request, 'reason': ' '}, ADMIN), 422)
    clock[0] += timedelta(hours=3)
    stopped = workshop.stop_forgotten_timer(db, first['id'], request, ADMIN)
    db.commit()
    assert stopped['status'] == 'PAUSED' and stopped['completed_quantity'] == 0
    assert stopped['timer_monitors'] == []
    assert stopped['machine_seconds'] == (10800 if machine else 0)
    assert stopped['active_seconds'] == (0 if machine else 21600)
    assert stopped['timer_review']['by'] == 'bureau'
    assert stopped['timer_review']['reason'] == request['reason']
    assert workshop.stop_forgotten_timer(db, first['id'], request, ADMIN) == stopped
    reject(db, lambda: workshop.stop_forgotten_timer(db, first['id'], {**request, 'reason': 'Autre'}, ADMIN))
    db.expire_all()
    assert workshop.list_tasks(db, ALICE)[0]['timer_review'] == stopped['timer_review']
    assert workshop.list_orders(db, ADMIN)[0]['positions'][0]['operations'][0]['timer_review'] == stopped['timer_review']
    assert db.query(models.WorkshopSession).filter_by(ended_at=None).count() == 0
    assert db.query(models.WorkshopMachineCycle).filter_by(ended_at=None).count() == 0
    reject(db, lambda: action(db, first, 'complete', 'without-resume', quantity=3))
    action(db, first, 'start', 'after-review')
    action(db, first, 'complete', 'after-review-count', quantity=3)
    assert db.query(models.WorkshopEvent).filter_by(action='timer-stop').count() == 1


def test_changes_during_work_keep_quantities_crew_and_revision_protection(db):
    first = released(db)['positions'][0]['operations'][0]
    assign(db, first)
    action(db, first, 'start', 'change-start')
    before = workshop.get_workshop_order(db, db.get(models.Planning, first['id']).order.batch_id, ADMIN)
    workshop.update_order(db, before['id'], {'expected_revision': before['revision'], 'notes': 'Nouvelle urgence fictive', 'priority': 100}, ADMIN)
    db.commit()
    reject(db, lambda: workshop.update_order(db, before['id'], {'expected_revision': before['revision'], 'notes': 'Écriture périmée'}, ADMIN))
    reject(db, lambda: assign(db, first, 'bob'))
    current = workshop.list_tasks(db, ALICE)[0]
    assert 'order_notes' not in current
    assert current['order_priority'] == 100 and current['completed_quantity'] == 0
    assert current['active_operator'] == 'alice'
    change = db.query(models.WorkshopEvent).filter_by(action='bureau-update').one()
    assert change.response['before']['notes'] == 'Note bureau fictive'
    assert change.response['after']['notes'] == 'Nouvelle urgence fictive'
    assert change.response['by'] == 'bureau'
    reject(db, lambda: action(db, first, 'complete', 'scrap-not-good', quantity=-1), 422)
    action(db, first, 'issue', 'scrap-issue', reason='Rebut fictif : contrôle chef requis, aucune pièce bonne déclarée')
    assert workshop.list_tasks(db, ALICE)[0]['completed_quantity'] == 0


@pytest.mark.parametrize('estimate, expected', [(None, 7200), (0, 7200), (1, 1800), (60, 7200), (999999, 14400)])
def test_timer_alert_threshold_is_bounded_not_a_production_limit(db, estimate, expected):
    first = released(db)['positions'][0]['operations'][0]
    assign(db, first, estimated_minutes=estimate)
    started = action(db, first, 'start', 'bounded-start')
    assert started['timer_monitors'][0]['threshold_seconds'] == expected
    assert started['status'] == 'IN_PROGRESS' and started['completed_quantity'] == 0


def test_timer_stop_http_schema_authorization_and_committed_retry(db):
    first = released(db)['positions'][0]['operations'][0]
    assign(db, first)
    action(db, first, 'start', 'http-review-start')
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    identity = [ALICE]
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: identity[0]
    endpoint = f"/v2/workshop/tasks/{first['id']}/timer-stop"
    with TestClient(app) as client:
        request = {'request_id': 'http-review-stop', 'reason': 'Essai fictif'}
        assert client.post(endpoint, json=request).status_code == 403
        identity[0] = ADMIN
        assert client.post(endpoint, json={**request, 'reason': ' '}).status_code == 422
        assert client.post(endpoint, json={**request, 'ended_at': '2020-01-01'}).status_code == 422
        first_response = client.post(endpoint, json=request)
        assert first_response.status_code == 200
        assert client.post(endpoint, json=request).json() == first_response.json()
        assert client.post(endpoint, json={**request, 'request_id': 'new-review'}).status_code == 409
    assert db.get(models.Planning, first['id']).completed_quantity == 0


def test_scrap_is_separate_blocks_rework_and_only_good_pieces_flow_downstream(db):
    first, second = released(db)['positions'][0]['operations']
    assign(db, first)
    assign(db, second, 'bob')
    action(db, first, 'start', 'quality-start')
    report = action(db, first, 'complete', 'quality-report', quantity=1, scrap_quantity=1, scrap_reason='Défaut fictif de coupe')
    assert report['status'] == 'ISSUE'
    assert report['completed_quantity'] == 1 and report['scrap_quantity'] == 1 and report['remaining_quantity'] == 2
    assert report['active_operators'] == []
    assert action(db, first, 'complete', 'quality-report', quantity=1, scrap_quantity=1, scrap_reason='Défaut fictif de coupe') == report
    db.expire_all()
    task = workshop.list_tasks(db, ALICE)[0]
    assert task['scrap_quantity'] == 1 and task['last_scrap']['reason'] == 'Défaut fictif de coupe'
    assert workshop.serialize_task(db, db.get(models.Planning, second['id']))['available_quantity'] == 1
    reject(db, lambda: action(db, first, 'start', 'quality-premature-rework'))
    workshop.unblock_task(db, first['id'], {'request_id': 'quality-review', 'reason': 'Chef : défaut contrôlé et remplacement fictif prêt'}, ADMIN)
    db.commit()
    action(db, first, 'start', 'quality-rework')
    done = action(db, first, 'complete', 'quality-good', quantity=2)
    assert done['completed_quantity'] == 3 and done['scrap_quantity'] == 1 and done['remaining_quantity'] == 0
    assert done['status'] == 'DONE'
    assert workshop.list_orders(db, ADMIN)[0]['positions'][0]['operations'][0]['scrap_quantity'] == 1
    assert db.query(models.StockMove).count() == 0


@pytest.mark.parametrize('quantity,scrap,reason,status', [
    (1, 3, 'Défaut fictif', 409), (0, 1, ' ', 422),
    (1, -1, 'Défaut fictif', 422), (1, True, 'Défaut fictif', 422),
    (0, 0, None, 422), (0, 0.5, 'Défaut fictif', 422),
])
def test_invalid_quality_report_never_changes_good_scrap_or_session(db, quantity, scrap, reason, status):
    first = released(db)['positions'][0]['operations'][0]
    assign(db, first)
    action(db, first, 'start', 'quality-invalid-start')
    reject(db, lambda: action(db, first, 'complete', 'quality-invalid', quantity=quantity, scrap_quantity=scrap, scrap_reason=reason), status)
    current = workshop.list_tasks(db, ALICE)[0]
    assert current['completed_quantity'] == current['scrap_quantity'] == 0
    assert current['active_operator'] == 'alice'
    assert db.query(models.WorkshopEvent).filter_by(action='complete').count() == 0


def test_scrap_only_http_report_needs_reason_and_survives_retry(db):
    first = released(db)['positions'][0]['operations'][0]
    assign(db, first)
    action(db, first, 'start', 'quality-http-start')
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: ALICE
    with TestClient(app) as client:
        endpoint = f"/v2/workshop/tasks/{first['id']}/complete"
        report = {'request_id': 'quality-http', 'quantity': 0, 'scrap_quantity': 1}
        assert client.post(endpoint, json=report).status_code == 422
        report['scrap_reason'] = 'Défaut fictif'
        result = client.post(endpoint, json=report)
        assert result.status_code == 200
        assert client.post(endpoint, json=report).json() == result.json()
        assert result.json()['completed_quantity'] == 0 and result.json()['remaining_quantity'] == 3
        assert result.json()['scrap_quantity'] == 1 and result.json()['status'] == 'ISSUE'


def bureau_payload():
    data = payload(bureau_control_required=True, bureau_source={'positions': {'P1': {'warnings': []}}, 'warnings': []})
    data['positions'][0].update(system_type='SYSTEME FICTIF', color='BLANC FICTIF')
    return data


def valid_bureau_review():
    return {'document': {'authorized': True, 'version_checked': True, 'counts_checked': True},
        'document_resolution': '', 'positions': [{'reference': 'P1',
            'checks': {key: True for key in ('quantity', 'dimensions', 'configuration', 'visual', 'opening', 'atelier_text')},
            'opening': 'Fictif OF droite, vue intérieure', 'technical_document': 'Plan fictif page 1',
            'accessory_preparation': '', 'resolution': ''}]}


def test_bureau_release_requires_explicit_complete_review_and_keeps_proof(db):
    batch = create(db, bureau_payload())
    assert batch['bureau_blockers']
    reject(db, lambda: workshop.release_order(db, batch['id'], ADMIN), 422)
    reject(db, lambda: workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': valid_bureau_review()}, ALICE), 403)
    saved = workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': valid_bureau_review()}, ADMIN)
    db.commit()
    assert saved['bureau_blockers'] == []
    assert saved['bureau_review']['by'] == 'bureau'
    assert db.query(models.WorkshopEvent).filter_by(action='bureau-review').count() == 1
    reject(db, lambda: workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': valid_bureau_review()}, ADMIN))
    released_order = workshop.release_order(db, batch['id'], ADMIN)
    db.commit()
    assert released_order['status'] == 'TO_ASSIGN'
    task = released_order['positions'][0]['operations'][0]
    assign(db, task)
    assert workshop.list_tasks(db, ALICE)[0]['bureau_spec']['opening'].startswith('Fictif')
    reject(db, lambda: workshop.review_bureau_order(db, batch['id'], {'expected_revision': released_order['revision'], 'review': valid_bureau_review()}, ADMIN))


@pytest.mark.parametrize('missing', ['authorized', 'counts_checked', 'visual', 'opening', 'technical_document'])
def test_incomplete_review_can_be_saved_but_never_released(db, missing):
    batch = create(db, bureau_payload())
    review = valid_bureau_review()
    if missing in review['document']: review['document'][missing] = False
    elif missing in review['positions'][0]['checks']: review['positions'][0]['checks'][missing] = False
    else: review['positions'][0][missing] = ''
    result = workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': review}, ADMIN)
    db.commit()
    assert result['bureau_blockers']
    reject(db, lambda: workshop.release_order(db, batch['id'], ADMIN), 422)
    assert db.get(models.WorkshopBatch, batch['id']).status == 'DRAFT'


def test_accessory_requires_preparation_not_fake_two_dimensional_section(db):
    data = bureau_payload()
    data['positions'][0].update(position_type='ACCESSORY', width=None, height=None)
    batch = create(db, data)
    review = valid_bureau_review()
    review['positions'][0]['checks']['accessories'] = True
    result = workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': review}, ADMIN)
    db.commit()
    assert any('longueurs' in error for error in result['bureau_blockers'])
    review['positions'][0]['accessory_preparation'] = 'FICTIF : 3 coupes de 500 mm pour 3 ouvrages P1'
    result = workshop.review_bureau_order(db, batch['id'], {'expected_revision': result['revision'], 'review': review}, ADMIN)
    db.commit()
    assert result['bureau_blockers'] == []


def test_correction_of_draft_fields_updates_operation_target_without_losing_checks(db):
    batch = create(db, bureau_payload()); pos = batch['positions'][0]
    specs = {key: pos.get(key) for key in ('id','quantity','width','height','system_type','color','notes')}
    specs.update(quantity=4, color='GRIS FICTIF')
    result = workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': valid_bureau_review(), 'position_specs': [specs]}, ADMIN)
    db.commit()
    assert result['positions'][0]['quantity'] == 4
    assert all(db.get(models.Planning, task['id']).workshop_quantity == 4 for task in result['positions'][0]['operations'])
    assert result['bureau_blockers'] == []


def test_bureau_review_retains_original_and_corrected_specs_and_rejects_outside_ids(db):
    batch = create(db, bureau_payload()); position = batch['positions'][0]
    specs = {key: position.get(key) for key in ('id','quantity','width','height','system_type','color','notes')}
    reject(db, lambda: workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': valid_bureau_review(), 'position_specs': [{**specs, 'id': 999999}]}, ADMIN), 422)
    result = workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': valid_bureau_review(), 'position_specs': [specs]}, ADMIN)
    db.commit()
    specs['notes'] = 'Nouvelle précision fictive'
    again = workshop.review_bureau_order(db, batch['id'], {'expected_revision': result['revision'], 'review': valid_bureau_review(), 'position_specs': [specs]}, ADMIN)
    db.commit()
    event = db.query(models.WorkshopEvent).filter_by(action='bureau-review').order_by(models.WorkshopEvent.id.desc()).first()
    assert event.response['before']['validated_positions'][0]['notes'] is None
    assert event.response['after']['validated_positions'][0]['notes'] == 'Nouvelle précision fictive'
    db.get(models.Order, position['id']).width = 901  # A stale approval cannot cover a different technical dossier.
    db.commit()
    reject(db, lambda: workshop.release_order(db, batch['id'], ADMIN), 409)


def test_bureau_schema_rejects_forged_attestation_and_extra_source_fields(db):
    batch = create(db, bureau_payload())
    app = FastAPI(); app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: ADMIN
    with TestClient(app) as client:
        endpoint = f"/v2/workshop/orders/{batch['id']}/bureau-review"
        review = valid_bureau_review()
        review['document']['authorized'] = 'true'
        assert client.post(endpoint, json={'expected_revision': batch['revision'], 'review': review}).status_code == 422
        review['document']['authorized'] = True
        review['by'] = 'faux-validateur'
        assert client.post(endpoint, json={'expected_revision': batch['revision'], 'review': review}).status_code == 422


def test_technical_pdf_approval_scope_versions_and_private_access(db):
    base = payload()
    base["positions"].append({**base["positions"][0], "reference": "P2"})
    order = create(db, base)
    left, right = order["positions"]
    other = create(db, payload(source_id="b" * 64, reference="FICTIF-002"))

    db.add(models.Role(name="TECHNICAL_OFFICE", permissions=[models.Permission(code="SALES_EDIT")]))
    db.add(models.User(username="bureau-fiches", role="TECHNICAL_OFFICE", is_active=True, pin_hash="synthetic"))
    db.commit()
    office = {"sub": "bureau-fiches"}

    with fitz.open() as pdf:
        page = pdf.new_page(width=510, height=700)
        page.insert_text((30, 30), "Recette technique fictive")
        page.insert_link({"kind": fitz.LINK_URI, "from": fitz.Rect(30, 20, 110, 40),
                          "uri": "https://example.invalid"})
        pdf.set_metadata({"author": "Métadonnée fictive à retirer"})
        pdf.embfile_add("interne.txt", b"preuve fictive masquee")
        original = pdf.tobytes()

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    identity = [office]
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: identity[0]

    def order_path(order_id):
        return f"/v2/workshop/orders/{order_id}/technical-documents"

    def position_path(position_id):
        return f"/v2/workshop/positions/{position_id}/technical-documents"

    path = order_path(order["id"])
    left_path = position_path(left["id"])
    right_path = position_path(right["id"])
    with TestClient(app) as client:
        def attach(title, version="1", position=None, pdf=original):
            form = {"title": title, "version": version}
            if position is not None:
                form["position_id"] = str(position)
            return client.post(path, data=form, files={"file": ("nom-source-prive.pdf", pdf, "application/pdf")})

        def approve(doc):
            return client.patch(f"{path}/{doc['id']}", json={"action": "approve", "confirmed_safe": True})

        assert attach("Hors dossier", position=other["positions"][0]["id"]).status_code == 422
        assert attach("Pas un PDF", pdf=b"Fichier fictif").status_code == 422
        attached = attach("Fiche de coupe", position=left["id"])
        assert attached.status_code == 201, attached.text
        cut = attached.json()
        assert cut["status"] == "PENDING"
        assert attach("Fiche de coupe", position=left["id"]).json()["id"] == cut["id"]
        shared = attach("Contrôle commun").json()
        pending = attach("Préparation en cours").json()

        assert client.patch(f"{path}/{cut['id']}", json={"action": "approve"}).status_code == 422
        preview = client.get(f"{path}/{cut['id']}")
        assert preview.status_code == 200
        assert "nom-source-prive" not in preview.headers["Content-Disposition"]
        with fitz.open(stream=preview.content, filetype="pdf") as sanitized:
            assert sanitized.page_count == 1 and sanitized[0].rect == fitz.Rect(0, 0, 510, 700)
            assert sanitized[0].get_images() and not sanitized[0].get_links()
            assert not sanitized.metadata.get("author") and sanitized.embfile_count() == 0
        assert approve(cut).json()["status"] == "APPROVED"
        assert approve(shared).json()["status"] == "APPROVED"

        identity[0] = ALICE
        assert client.get(left_path).status_code == 404
        assert client.get(f"{path}/{cut['id']}").status_code == 403
        assert attach("Fiche non autorisée").status_code == 403

        workshop.release_order(db, order["id"], ADMIN)
        assign(db, left["operations"][0], "alice")
        assign(db, right["operations"][0], "bob")
        assert {doc["id"] for doc in client.get(left_path).json()} == {cut["id"], shared["id"]}
        assert client.get(f"{left_path}/{pending['id']}").status_code == 404
        published = client.get(f"{left_path}/{cut['id']}")
        assert published.status_code == 200 and published.content == preview.content
        assert published.headers["Cache-Control"] == "private, no-store"
        assert client.get(right_path).status_code == 403

        identity[0] = BOB
        assert {doc["id"] for doc in client.get(right_path).json()} == {shared["id"]}
        assert client.get(f"{right_path}/{cut['id']}").status_code == 404
        assert client.patch(f"{path}/{shared['id']}", json={"action": "withdraw"}).status_code == 403

        identity[0] = office
        v2 = attach("Fiche de coupe", version="2", position=left["id"]).json()
        assert approve(v2).json()["status"] == "APPROVED"
        assert approve(v2).json()["status"] == "APPROVED"
        assert {doc["id"]: doc["status"] for doc in client.get(path).json()}[cut["id"]] == "WITHDRAWN"
        assert client.patch(f"{path}/{shared['id']}", json={"action": "withdraw"}).json()["status"] == "WITHDRAWN"

        identity[0] = ALICE
        assert {doc["id"] for doc in client.get(left_path).json()} == {v2["id"]}
        assert client.get(f"{left_path}/{cut['id']}").status_code == 404
        assert client.get(f"{left_path}/{shared['id']}").status_code == 404


def test_technical_sheet_from_source_keeps_selected_regions_private_until_approved(db, tmp_path, monkeypatch):
    from backend.services.workshop_pdf_import import create_preview

    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "source-private"))
    with fitz.open() as source:
        commercial = source.new_page()
        commercial.insert_text((25, 35), "CLIENT SYNTHETIQUE")
        commercial.insert_text((25, 95), "BAT D 1 Pce\\nPorte ALU 950 x 2100 mm\\nSysteme : Cortizo COR 70 INDUSTRIAL")
        annex = source.new_page()
        annex.insert_text((20, 43), "Pos. BAT D, Quantité: 1\\nSérie : Cortizo COR 70\\nVue extérieure")
        annex.draw_rect(fitz.Rect(30, 95, 220, 520), color=(0, 0, 1))
        annex.insert_text((315, 759), "Nom d'affaire : CLIENT SYNTHETIQUE")
        shared = source.new_page()
        shared.draw_rect(fitz.Rect(40, 70, 500, 650), color=(1, 0, 0))
        shared.insert_text((30, 760), "bureau@example.invalid")
        preview = create_preview(source.tobytes(), "bureau")

    order_payload = payload(source_id=preview["source_id"])
    order_payload["positions"][0]["reference"] = "BAT D"
    order = released(db, order_payload)
    position = order["positions"][0]
    assign(db, position["operations"][0], "alice")
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    identity = [ADMIN]
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: identity[0]
    office_path = f"/v2/workshop/orders/{order['id']}"
    docs_path = f"{office_path}/technical-documents"
    atelier_path = f"/v2/workshop/positions/{position['id']}/technical-documents"
    with TestClient(app) as client:
        source_response = client.get(f"{office_path}/technical-document-source")
        assert source_response.status_code == 200, source_response.text
        source_details = source_response.json()
        assert source_details["page_count"] == 3
        proposal, = source_details["suggestions"]
        assert proposal["position_id"] == position["id"] and proposal["annex"] and proposal["page"] == 2
        margins = {k: proposal[k] for k in ("left", "top", "right", "bottom")}
        prepared = {
            "title": "Plan et contrôle fictifs", "version": "1", "position_id": position["id"],
            "pages": [{"page": 2, **margins}, {"page": 3, "bottom": 20}],
        }
        create_path = f"{docs_path}/from-source"
        assert client.post(create_path, json={**prepared, "pages": [{"page": 1}]}).status_code == 422
        assert client.post(create_path, json={**prepared, "pages": [{"page": 3}]}).status_code == 422
        assert client.post(create_path, json={**prepared, "pages": [{"page": 4}]}).status_code == 422
        assert client.post(create_path, json={**prepared, "pages": [{"page": 2}, {"page": 2}]}).status_code == 422
        assert client.post(create_path, json={**prepared, "pages": [{"page": 2, "top": 50, "bottom": 50}]}).status_code == 422
        created = client.post(create_path, json=prepared)
        assert created.status_code == 201, created.text
        doc = created.json()
        assert client.post(create_path, json=prepared).json()["id"] == doc["id"]
        office_pdf = client.get(f"{docs_path}/{doc['id']}")
        with fitz.open(stream=office_pdf.content, filetype="pdf") as derived:
            assert derived.page_count == 2
            assert derived[0].rect.height < 720 and derived[1].rect.height < 700
            assert all(page.get_images() and not page.get_text() for page in derived)

        identity[0] = ALICE
        assert client.get(f"{office_path}/technical-document-source").status_code == 403
        assert client.post(create_path, json=prepared).status_code == 403
        assert client.get(atelier_path).json() == []
        identity[0] = ADMIN
        assert client.patch(f"{docs_path}/{doc['id']}", json={"action": "approve", "confirmed_safe": True}).status_code == 200
        identity[0] = ALICE
        assert client.get(atelier_path).json()[0]["id"] == doc["id"]
        assert client.get(f"{atelier_path}/{doc['id']}").content == office_pdf.content


@pytest.mark.parametrize("downstream", ["alice", "bob"], ids=["one-operator", "two-operators"])
def test_position_assignment_and_piece_handoff_http(db, downstream):
    order = released(db)
    position = order["positions"][0]
    first, second = position["operations"]
    who = [ADMIN]
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: who[0]
    with TestClient(app) as client:
        if downstream == "bob":
            assert client.patch(f"/v2/workshop/tasks/{second['id']}/assign",
                                json={"assigned_to": downstream}).status_code == 200
        batch = db.get(models.WorkshopBatch, order["id"])
        revision = batch.revision
        assigned = client.patch(f"/v2/workshop/positions/{position['id']}/assign",
                                json={"assigned_to": "alice", "expected_revision": revision})
        expected_ids = [first["id"], second["id"]] if downstream == "alice" else [first["id"]]
        assert assigned.json() == {"assigned_task_ids": expected_ids, "revision": revision + 1}

        def operator(name):
            who[0] = {"sub": name}
            response = client.get("/v2/workshop/tasks?mine=true")
            assert response.status_code == 200
            return {task["id"]: task for task in response.json()}

        def production(task, verb, request_id, **body):
            return client.post(f"/v2/workshop/tasks/{task['id']}/{verb}",
                               json={"request_id": request_id, **body})

        assert list(operator(downstream)) == (expected_ids if downstream == "alice" else [second["id"]])
        assert production(second, "start", "too-early").status_code == 409
        assert operator("alice")[first["id"]]["next_operation"]["assigned_to"] == downstream
        assert production(first, "start", "cut-1").status_code == 200
        partial = production(first, "complete", "cut-partial", quantity=2)
        assert partial.status_code == 200
        assert partial.json()["next_operation"] == {
            "id": second["id"], "station_name": "Soudure fictive", "assigned_to": downstream,
            "team": None, "status": "PENDING", "available_quantity": 2,
        }
        assert "CLIENT SYNTHETIQUE" not in partial.text
        assert operator(downstream)[second["id"]]["available_quantity"] == 2
        assert production(second, "start", "weld-1").status_code == 200
        assert production(second, "complete", "weld-over-limit", quantity=3).status_code == 409
        assert production(second, "complete", "weld-partial", quantity=2).status_code == 200
        assert operator("alice")[first["id"]]["next_operation"]["available_quantity"] == 0
        assert production(first, "start", "cut-2").status_code == 200
        assert production(first, "complete", "cut-last", quantity=1).json()["status"] == "DONE"
        assert operator(downstream)[second["id"]]["available_quantity"] == 1
        assert production(second, "start", "weld-2").status_code == 200
        assert production(second, "complete", "weld-last", quantity=1).json()["status"] == "DONE"
        assert db.get(models.WorkshopBatch, order["id"]).status == "AWAITING_VISA"
        logs = db.query(models.ProductionLog).all()
        assert [(log.station, log.operator_name) for log in logs] == [
            ("PVC_DEBIT", "alice"), ("PVC_SOUDURE", downstream),
            ("PVC_DEBIT", "alice"), ("PVC_SOUDURE", downstream),
        ]


def test_position_assignment_guards_revision_permission_and_qualification(db):
    order = released(db)
    position = order["positions"][0]
    first, second = position["operations"]
    batch = db.get(models.WorkshopBatch, order["id"])
    revision = batch.revision
    reject(db, lambda: workshop.assign_position(db, position["id"], "alice", revision, ALICE), 403)
    reject(db, lambda: workshop.assign_position(db, position["id"], "alice", revision - 1, ADMIN))
    reject(db, lambda: workshop.assign_position(db, position["id"], "alu", revision, ADMIN), 422)
    draft = create(db, payload(source_id="z" * 64, reference="FICTIF-BROUILLON"))
    reject(db, lambda: workshop.assign_position(db, draft["positions"][0]["id"], "alice", draft["revision"], ADMIN))
    assert db.get(models.WorkshopBatch, order["id"]).revision == revision
    assert db.get(models.Planning, first["id"]).assigned_to is None
    assert db.get(models.Planning, second["id"]).assigned_to is None

    workshop.assign_task(db, second["id"], {"team": "EQUIPE-B"}, ADMIN)
    db.commit()
    assert workshop.assign_position(db, position["id"], "alice", batch.revision, ADMIN)["assigned_task_ids"] == [first["id"]]
    db.commit()
    assert db.get(models.Planning, second["id"]).assigned_to is None
    assert db.get(models.Planning, second["id"]).team == "EQUIPE-B"


# Office handoff: synthetic identities and in-memory database only.
def _bureau_flow_identity(db, username, permission_codes):
    permissions = []
    for code in permission_codes:
        permission = db.query(models.Permission).filter_by(code=code).first()
        permissions.append(permission or models.Permission(code=code))
    role = models.Role(name="FLOW_" + username.upper(), permissions=permissions)
    user = models.User(username=username, role=role.name, is_active=True, pin_hash="synthetic")
    db.add_all([role, user]); db.commit()
    return {"sub": username}


def test_bureau_flow_private_list_is_explicit_and_preserves_shop_redaction(db):
    created = create(db)
    office = _bureau_flow_identity(db, "office_flow", ["SALES_EDIT"])
    public = workshop.list_orders(db, office)[0]
    private = workshop.list_orders(db, office, bureau=True)[0]
    assert public["reference"] == "FICTIF-001"
    assert public["internal_reference"] == f"AT-{created['id']}"
    assert "client_name" not in public and "notes" not in public
    assert private["reference"] == "FICTIF-001"
    assert private["atelier_reference"] == public["internal_reference"]
    assert private["client_name"] == "CLIENT SYNTHETIQUE"
    assert "notes" not in private and "description" not in private["positions"][0]


def test_bureau_flow_private_list_rejects_workshop_only_permission_and_forged_jwt(db):
    create(db)
    chief = _bureau_flow_identity(db, "chief_flow", ["PROD_VIEW", "planning:assign"])
    assert len(workshop.list_orders(db, chief)) == 1
    reject(db, lambda: workshop.list_orders(db, chief, bureau=True), 403)
    reject(db, lambda: workshop.list_orders(db, {**ALICE, "role":"ADMIN", "permissions":["*"]}, bureau=True), 403)


def test_bureau_flow_transmit_requires_no_operator_assignment(db):
    created = create(db)
    office = _bureau_flow_identity(db, "office_handoff", ["SALES_EDIT"])
    released_order = workshop.release_order(db, created["id"], office)
    db.commit()
    assert released_order["status"] == "TO_ASSIGN"
    assert all(t["assigned_to"] is None for p in released_order["positions"] for t in p["operations"])
    task = released_order["positions"][0]["operations"][0]
    reject(db, lambda: workshop.assign_task(db, task["id"], {"assigned_to":"alice"}, office), 403)
    assert workshop.list_tasks(db, ALICE) == []


def test_bureau_flow_http_flag_cannot_expose_private_identity_to_chief(db):
    create(db)
    chief = _bureau_flow_identity(db, "chief_http", ["PROD_VIEW", "planning:assign"])
    office = _bureau_flow_identity(db, "office_http", ["SALES_EDIT"])
    who = [chief]
    app = FastAPI(); app.include_router(router)
    def session():
        yield db
    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: who[0]
    with TestClient(app) as client:
        assert client.get('/v2/workshop/orders').status_code == 200
        assert client.get('/v2/workshop/orders?bureau=true').status_code == 403
        who[0] = office
        response = client.get('/v2/workshop/orders?bureau=true')
        assert response.status_code == 200
        assert response.json()[0]["client_name"] == "CLIENT SYNTHETIQUE"
        assert "client_name" not in client.get('/v2/workshop/orders').json()[0]


def test_position_instructions_are_private_until_explicit_atelier_text_validation(db):
    data = payload(bureau_control_required=True, bureau_source={"instructions":{"P1":"Ventilation synthétique à vérifier"}})
    data["positions"][0]["notes"] = "NOTE BUREAU PRIVEE"
    order = create(db, data)
    position = db.get(models.Order, order["positions"][0]["id"])
    batch = position.workshop_batch
    assert order["positions"][0]["instructions"] == "Ventilation synthétique à vérifier"
    assert "instructions" not in workshop.atelier_position(position)["bureau_spec"]
    # Synthetic validation fixture; no real user authorization or dossier changed.
    batch.status = "TO_ASSIGN"
    batch.bureau_review = {**batch.bureau_review, "review":{"positions":[{"reference":"P1","checks":{"atelier_text":True}}]}}
    safe = workshop.atelier_position(position)
    assert safe["bureau_spec"]["instructions"] == "Ventilation synthétique à vérifier"
    assert "NOTE BUREAU PRIVEE" not in str(safe)
    batch.bureau_review = {**batch.bureau_review, "review":{"positions":[{"reference":"P1","checks":{"atelier_text":False}}]}}
    assert "instructions" not in workshop.atelier_position(position)["bureau_spec"]


def test_instruction_changes_invalidate_technical_snapshot_but_legacy_hashes_stay_stable():
    import hashlib, json
    from backend.services.workshop_bureau import technical_snapshot
    row = {"reference":"P1","quantity":1,"width":10,"height":20,"material":"PVC"}
    keys=('reference','quantity','width','height','material','position_type','color','system_type','notes','visual_url')
    old = hashlib.sha256(json.dumps([{key:float(row[key]) if key in ('width','height') else row.get(key) for key in keys}],sort_keys=True,ensure_ascii=False,default=str).encode()).hexdigest()
    assert technical_snapshot([row]) == old
    assert technical_snapshot([{**row,"instructions":None}]) == old
    assert technical_snapshot([{**row,"instructions":"Version A"}]) != technical_snapshot([{**row,"instructions":"Version B"}])


# Synthetic regression coverage for post-transmission technical revisions.
def revision_ready(db):
    batch = create(db, bureau_payload())
    saved = workshop.review_bureau_order(db, batch['id'], {'expected_revision': batch['revision'], 'review': valid_bureau_review()}, ADMIN)
    order = workshop.release_order(db, saved['id'], ADMIN)
    db.commit()
    return workshop.get_workshop_order(db, order['id'], ADMIN, bureau=True)


def technical_change(order, **overrides):
    return {'expected_revision': order['revision'], 'reason': 'Correction explicite du sens selon document synthétique',
            'positions': [{'position_id': order['positions'][0]['id'], 'opening': 'Ouvrant à droite'}], **overrides}


def test_technical_revision_reopens_without_approval_preserves_data_and_audits(db):
    order = revision_ready(db)
    original = deepcopy(order)
    result = workshop.revise_transmitted_openings(db, order['id'], technical_change(order), ADMIN)
    db.commit()
    assert result['status'] == 'DRAFT' and result['revision'] == order['revision'] + 1
    assert result['positions'][0]['bureau_spec']['opening'] == 'Ouvrant à droite'
    for key in ('quantity', 'width', 'height', 'color', 'system_type', 'visual_url'):
        assert result['positions'][0][key] == original['positions'][0][key]
    for previous, current in zip(original['positions'][0]['operations'], result['positions'][0]['operations']):
        for key in ('id', 'station', 'status', 'quantity', 'completed_quantity', 'assigned_to', 'active_seconds', 'machine_seconds'):
            assert current[key] == previous[key]
    review = result['bureau_review']['review']
    assert review['document']['authorized'] is False
    assert review['positions'][0]['checks']['opening'] is False
    assert review['positions'][0]['checks']['atelier_text'] is False
    assert result['bureau_review']['source'] == original['bureau_review']['source']
    assert 'snapshot' not in result['bureau_review']
    event = db.query(models.WorkshopEvent).filter_by(action='technical-revision').one()
    assert event.response['before'] == original['bureau_review']
    assert event.response['after'] == result['bureau_review']
    reject(db, lambda: workshop.release_order(db, order['id'], ADMIN), 422)
    task = result['positions'][0]['operations'][0]
    reject(db, lambda: workshop.assign_task(db, task['id'], {'assigned_to': 'alice'}, ADMIN))


def test_technical_revision_rejects_operator_stale_duplicate_unknown_and_noop(db):
    order = revision_ready(db)
    reject(db, lambda: workshop.revise_transmitted_openings(db, order['id'], technical_change(order), ALICE), 403)
    reject(db, lambda: workshop.revise_transmitted_openings(db, order['id'], technical_change(order, expected_revision=order['revision']-1), ADMIN))
    changes = technical_change(order)['positions']
    reject(db, lambda: workshop.revise_transmitted_openings(db, order['id'], technical_change(order, positions=changes+changes), ADMIN), 422)
    reject(db, lambda: workshop.revise_transmitted_openings(db, order['id'], technical_change(order, positions=[{'position_id':999999, 'opening':'Droite'}]), ADMIN), 422)
    reject(db, lambda: workshop.revise_transmitted_openings(db, order['id'], technical_change(order, positions=[{'position_id':order['positions'][0]['id'], 'opening':order['positions'][0]['bureau_spec']['opening']}]), ADMIN), 422)
    assert db.get(models.WorkshopBatch, order['id']).revision == order['revision']
    assert db.query(models.WorkshopEvent).filter_by(action='technical-revision').count() == 0


@pytest.mark.parametrize('status', ['DRAFT', 'ASSIGNED', 'IN_PROGRESS', 'DONE', 'CANCELLED'])
def test_technical_revision_rejects_non_unstarted_transmitted_dossier(db, status):
    order = revision_ready(db)
    db.get(models.WorkshopBatch, order['id']).status = status
    db.commit()
    reject(db, lambda: workshop.revise_transmitted_openings(db, order['id'], technical_change(order), ADMIN))


def test_technical_revision_refuses_work_even_if_batch_status_is_stale(db):
    order = revision_ready(db)
    task = order['positions'][0]['operations'][0]
    assign(db, task)
    action(db, task, 'start', 'synthetic-start-before-revision')
    action(db, task, 'pause', 'synthetic-pause-before-revision', reason='Pause fictive')
    batch = db.get(models.WorkshopBatch, order['id']); batch.status = 'TO_ASSIGN'
    db.get(models.Planning, task['id']).status = models.PlanningStatus.PENDING
    db.commit()
    reject(db, lambda: workshop.revise_transmitted_openings(db, order['id'], technical_change(order, expected_revision=batch.revision), ADMIN))


def test_technical_revision_http_schema_auth_and_atomic_conflict(db):
    order = revision_ready(db)
    app = FastAPI(); app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: ADMIN
    with TestClient(app) as client:
        path = f"/v2/workshop/orders/{order['id']}/technical-revision"
        assert client.post(path, json={**technical_change(order), 'positions':[{'position_id': order['positions'][0]['id'], 'opening':'  '}]}).status_code == 422
        assert client.post(path, json={**technical_change(order), 'authorized':True}).status_code == 422
        response = client.post(path, json=technical_change(order))
        assert response.status_code == 200 and response.json()['status'] == 'DRAFT'
        assert client.post(path, json=technical_change(order)).status_code == 409
        assert db.query(models.WorkshopEvent).filter_by(action='technical-revision').count() == 1


def test_technical_revision_three_positions_keep_distinct_quantities(db):
    data = bureau_payload()
    data['positions'] = [{**data['positions'][0], 'reference':f'P{i}', 'quantity':i} for i in range(1,4)]
    data['bureau_source']['positions'] = {f'P{i}': {'warnings':[]} for i in range(1,4)}
    order = create(db, data)
    review = valid_bureau_review()
    review['positions'] = [{**deepcopy(review['positions'][0]), 'reference':f'P{i}'} for i in range(1,4)]
    workshop.review_bureau_order(db, order['id'], {'expected_revision':order['revision'],'review':review}, ADMIN)
    order = workshop.release_order(db, order['id'], ADMIN);db.commit()
    result=workshop.revise_transmitted_openings(db,order['id'],technical_change(order,positions=[{'position_id':p['id'],'opening':'Ouvrant à droite'} for p in order['positions']]),ADMIN)
    db.commit()
    assert [p['bureau_spec']['opening'] for p in result['positions']] == ['Ouvrant à droite']*3
    assert [p['quantity'] for p in result['positions']] == [1,2,3]
    assert result['status']=='DRAFT'
    assert len(result['bureau_review']['technical_revision']['changes'])==3


def test_technical_revision_office_list_keeps_references_but_chief_cannot_read_private_revision(db):
    order=revision_ready(db)
    changed=workshop.revise_transmitted_openings(db,order['id'],technical_change(order),ADMIN)
    db.commit()
    office=_bureau_flow_identity(db,'revision_office',['SALES_EDIT'])
    chief=_bureau_flow_identity(db,'revision_chief',['PROD_VIEW','planning:assign'])
    private=workshop.list_orders(db,office,bureau=True)[0]
    assert private['status']=='DRAFT'
    assert private['positions'][0]['reference']=='P1'
    assert private['positions'][0]['bureau_spec']['opening']=='Ouvrant à droite'
    assert private['technical_revision']==changed['bureau_review']['technical_revision']
    public=workshop.list_orders(db,chief)[0]
    assert public['positions'][0]['reference'].startswith('POS-')
    assert not public['positions'][0]['bureau_spec']
    assert 'technical_revision' not in public
    reject(db,lambda:workshop.list_orders(db,chief,bureau=True),403)


def test_chief_coordination_identity_is_narrow_and_db_authorized(db):
    created = create(db)
    permission = models.Permission(code="planning:assign")
    chief_role = models.Role(name="WORKSHOP_LEAD", permissions=[permission])
    chief = models.User(username="chief_identity", role="WORKSHOP_LEAD", is_active=True, pin_hash="synthetic")
    db.add_all([chief_role, chief]); db.commit()
    who = {"sub": chief.username}
    order = workshop.list_orders(db, who)[0]
    assert order["reference"] == "FICTIF-001"
    assert order["internal_reference"] == f"AT-{created['id']}"
    assert "commercial_reference" not in order
    assert "client_name" not in order
    assert "notes" not in order and "description" not in order["positions"][0]
    assert "client_name" not in workshop.atelier_order(db, db.get(models.WorkshopBatch, created["id"]))
    detail = workshop.get_workshop_order(db, created["id"], who)
    assert detail["reference"] == "FICTIF-001"
    assert "client_name" not in detail
    reject(db, lambda: workshop.list_orders(db, who, bureau=True), 403)

def test_coordination_identity_cannot_be_forged_or_kept_after_permission_removal(db):
    create(db)
    custom = _bureau_flow_identity(db, "custom_dispatch", ["PROD_VIEW", "planning:assign"])
    order = workshop.list_orders(db, {**custom, "roles":["WORKSHOP_LEAD"], "role":"WORKSHOP_LEAD"})[0]
    assert "client_name" not in order and "commercial_reference" not in order
    role = models.Role(name="WORKSHOP_LEAD", permissions=[db.query(models.Permission).filter_by(code="PROD_VIEW").one()])
    chief = models.User(username="chief_view_only", role="WORKSHOP_LEAD", is_active=True, pin_hash="synthetic")
    db.add_all([role,chief]); db.commit()
    # Read permission alone is insufficient even if a stale token claims assignment access.
    reject(db, lambda: workshop.list_orders(db, {"sub":chief.username,"permissions":["planning:assign"]}), 403)


def multi_order(db, mixed=False):
    data=payload()
    data['positions'].append({**data['positions'][0], 'reference':'P2', 'material':'ALU' if mixed else 'PVC'})
    created=released(db,data)
    return workshop.get_workshop_order(db,created['id'],ADMIN,bureau=True)


def test_order_preview_is_read_only_and_assigns_multiple_positions_once(db):
    order=multi_order(db);first=order['positions'][0]['operations'][0]
    assign(db,first,username='bob')
    batch=db.get(models.WorkshopBatch,order['id']);revision=batch.revision
    before={task.id:(task.assigned_to,task.completed_quantity,task.status) for task in db.query(models.Planning).all()}
    plan=workshop.preview_order_assignment(db,order['id'],'alice',revision,'ALL',ADMIN)
    assert plan['can_assign'] and len(plan['free_task_ids'])==3 and plan['preserved_task_ids']==[first['id']]
    assert batch.revision==revision and before=={task.id:(task.assigned_to,task.completed_quantity,task.status) for task in db.query(models.Planning).all()}
    result=workshop.assign_order(db,order['id'],'alice',revision,'ALL',ADMIN);db.commit()
    assert result['revision']==revision+1
    assert db.get(models.Planning,first['id']).assigned_to=='bob'
    assert all(db.get(models.Planning,id).assigned_to=='alice' for id in result['assigned_task_ids'])
    assert not db.query(models.WorkshopSession).count()
    assert all(task.completed_quantity==before[task.id][1] for task in db.query(models.Planning).all())


def test_entire_mixed_order_refuses_incompatible_without_partial_write(db):
    order=multi_order(db,mixed=True);batch=db.get(models.WorkshopBatch,order['id']);revision=batch.revision
    plan=workshop.preview_order_assignment(db,order['id'],'alice',revision,'ALL',ADMIN)
    assert not plan['can_assign'] and plan['incompatible_task_ids']
    with pytest.raises(HTTPException) as error:workshop.assign_order(db,order['id'],'alice',revision,'ALL',ADMIN)
    assert error.value.status_code==422
    # Inspect before rollback: no mutation can be hidden by the rejection helper.
    assert batch.revision==revision and all(task.assigned_to is None for task in db.query(models.Planning).all())
    pvc=workshop.assign_order(db,order['id'],'alice',revision,'PVC',ADMIN);db.commit()
    assert len(pvc['assigned_task_ids'])==2
    assert all(task.assigned_to is None for task in db.query(models.Planning).join(models.Order).filter(models.Order.material==models.MaterialType.ALU).all())
    alu=workshop.assign_order(db,order['id'],'alu',batch.revision,'ALU',ADMIN);db.commit()
    assert len(alu['assigned_task_ids'])==1


@pytest.mark.parametrize('status',['IN_PROGRESS','ISSUE','DONE'])
def test_order_assignment_preserves_noneditable_operations(db,status):
    order=multi_order(db);first=order['positions'][0]['operations'][0];task=db.get(models.Planning,first['id']);task.status=models.PlanningStatus(status);db.commit()
    revision=db.get(models.WorkshopBatch,order['id']).revision
    plan=workshop.preview_order_assignment(db,order['id'],'alice',revision,'ALL',ADMIN)
    assert first['id'] in plan['preserved_task_ids']
    workshop.assign_order(db,order['id'],'alice',revision,'ALL',ADMIN);db.commit()
    assert task.assigned_to is None and task.status==models.PlanningStatus(status)


def test_order_assignment_http_preview_schema_revision_and_replay(db):
    order=multi_order(db);app=FastAPI();app.include_router(router);app.dependency_overrides[get_db]=lambda:db;identity=[ADMIN];app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user]=lambda:identity[0]
    body={'assigned_to':'alice','expected_revision':order['revision'],'material':'ALL'}
    path=f"/v2/workshop/orders/{order['id']}"
    with TestClient(app) as client:
        assert client.post(path+'/assignment-preview',json={**body,'material':'WOOD'}).status_code==422
        assert client.post(path+'/assignment-preview',json=body).status_code==200
        assert db.get(models.WorkshopBatch,order['id']).revision==order['revision']
        identity[0]=ALICE
        assert client.patch(path+'/assign',json=body).status_code==403
        identity[0]=ADMIN
        response=client.patch(path+'/assign',json=body);assert response.status_code==200
        assert client.patch(path+'/assign',json=body).status_code==409
        assert db.get(models.WorkshopBatch,order['id']).revision==order['revision']+1


def test_quote_reference_is_shared_without_private_client_in_tasks_or_overview(db):
    order=released(db);first=order['positions'][0]['operations'][0];assign(db,first)
    task=workshop.list_tasks(db,ALICE)[0]
    assert task['order_reference']=='FICTIF-001' and task['internal_order_reference']==f"AT-{order['id']}"
    assert 'client_name' not in task and 'CLIENT SYNTHETIQUE' not in str(task)
    from backend.routers.v2_planning import _task_to_overview
    assert _task_to_overview(db.get(models.Planning,first['id']))['order_reference']=='FICTIF-001'
    office=workshop.get_workshop_order(db,order['id'],ADMIN,bureau=True)
    public=workshop.get_workshop_order(db,order['id'],ADMIN,bureau=False)
    assert office['client_name']=='CLIENT SYNTHETIQUE' and 'client_name' not in public
    assert 'CLIENT SYNTHETIQUE' not in str(public)


@pytest.mark.parametrize('reference',['', 'PVC990001-PRIVATEX'])
def test_missing_or_nominative_quote_uses_internal_fallback(db,reference):
    order=create(db);batch=db.get(models.WorkshopBatch,order['id']);batch.reference=reference;batch.client_name='Société PRIVATEX';db.commit()
    public=workshop.get_workshop_order(db,order['id'],ADMIN)
    assert public['reference']==f"AT-{order['id']}" and 'PRIVATEX' not in str(public)


@pytest.mark.parametrize('name',['LG','3M','华为','Établissement PRIVATEX'])
def test_technical_identity_guard_handles_short_and_unicode_names(db,name):
    order=create(db);batch=db.get(models.WorkshopBatch,order['id']);batch.client_name=name;batch.reference='PVC990001-'+name;db.commit()
    assert workshop.workshop_reference(batch)==f"AT-{order['id']}"


def test_published_technical_metadata_keeps_client_in_office_only(db):
    from backend.services import workshop_technical_documents as documents
    order=released(db);position=order['positions'][0];batch=db.get(models.WorkshopBatch,order['id']);batch.client_name='Société PRIVATEX'
    row=models.WorkshopTechnicalDocument(batch_id=batch.id,position_id=position['id'],title='Plan PRIVATEX',version='PRIVATEX',upload_key='synthetic-key',content=b'synthetic-test-content',uploaded_by='bureau',publication_slot='synthetic-slot')
    db.add(row);db.commit()
    public=documents.list_for_position(db,position['id'],ADMIN)[0]
    assert public['title']==f'Fiche technique {row.id}' and public['version']=='Version approuvée'
    assert documents.list_for_office(db,batch.id,ADMIN)[0]['title']=='Plan PRIVATEX'


def test_order_assignment_preserves_team_and_participants(db):
    order=multi_order(db);tasks=[task for position in order['positions'] for task in position['operations']]
    first=db.get(models.Planning,tasks[0]['id']);first.team='EQUIPE-A'
    second=db.get(models.Planning,tasks[1]['id']);second.assigned_to='bob'
    alice=db.query(models.User).filter_by(username='alice').one();second.workshop_members.append(models.WorkshopTaskMember(user_id=alice.id));db.commit()
    revision=db.get(models.WorkshopBatch,order['id']).revision
    result=workshop.assign_order(db,order['id'],'alice',revision,'ALL',ADMIN);db.commit()
    assert first.id in result['preserved_task_ids'] and second.id in result['preserved_task_ids']
    assert first.team=='EQUIPE-A' and first.assigned_to is None
    assert second.assigned_to=='bob' and [member.user_id for member in second.workshop_members]==[alice.id]


@pytest.mark.parametrize("paused", [False, True])
def test_chief_block_roundtrip_shared_state_counts_audit_and_replay(db, paused):
    order = released(db); task = order["positions"][0]["operations"][0]; assign(db, task)
    if paused:
        action(db, task, "start", "before-block-start")
        action(db, task, "pause", "before-block-pause", reason="Réglage fictif")
    before = workshop.serialize_task(db, db.get(models.Planning, task["id"]))
    body = {"request_id": "chief-block", "reason": " Contrôle fictif requis "}
    result = workshop.block_task(db, task["id"], body, ADMIN); db.commit()
    assert result["status"] == "ISSUE" and result["issue_notes"] == "Contrôle fictif requis"
    assert workshop.block_task(db, task["id"], body, ADMIN) == result
    db.commit()
    assert db.query(models.WorkshopEvent).filter_by(action="block").count() == 1
    assert workshop.list_tasks(db, ALICE)[0]["status"] == "ISSUE"
    assert workshop.get_workshop_order(db, order["id"], ADMIN)["positions"][0]["operations"][0]["issue_notes"] == result["issue_notes"]
    for key in ["completed_quantity", "quantity", "assigned_to", "active_seconds", "machine_seconds"]:
        assert result[key] == before[key]
    reject(db, lambda: action(db, task, "start", "blocked-cannot-start"))
    reject(db, lambda: workshop.block_task(db, task["id"], {**body,"reason":"Autre motif"}, ADMIN))
    lifted = workshop.unblock_task(db, task["id"], {"request_id":"chief-lift", "reason":"Contrôle fictif terminé"}, ADMIN); db.commit()
    assert lifted["status"] == "PAUSED" and lifted["active_operator"] is None
    assert "Contrôle fictif requis" in lifted["issue_notes"]


def test_chief_block_requires_supervision_and_a_reason(db):
    task = released(db)["positions"][0]["operations"][0]; assign(db, task)
    body = {"request_id":"hold", "reason":"Test"}
    reject(db, lambda: workshop.block_task(db, task["id"], body, ALICE), 403)
    for invalid in ["", " ", "x"*4001]:
        reject(db, lambda: workshop.block_task(db, task["id"], {**body,"reason":invalid}, ADMIN), 422)
    assert workshop.list_tasks(db, ALICE)[0]["status"] == "PENDING"


@pytest.mark.parametrize("state", ["human", "machine", "done"])
def test_chief_block_never_changes_active_work_or_completed_work(db, state):
    task = released(db)["positions"][0]["operations"][0];assign(db, task, autonomous_allowed=True)
    action(db, task, "start", "start-before-hold")
    if state == "machine": action(db, task, "machine-start", "machine-before-hold", machine_name="Machine fictive")
    if state == "done": action(db, task, "complete", "done-before-hold", quantity=3)
    before = workshop.serialize_task(db, db.get(models.Planning, task["id"]))
    reject(db, lambda: workshop.block_task(db, task["id"], {"request_id":"hold-active", "reason":"Test"}, ADMIN))
    after = workshop.serialize_task(db, db.get(models.Planning, task["id"]))
    assert after["status"] == before["status"] and after["completed_quantity"] == before["completed_quantity"]
    assert after["active_operator"] == before["active_operator"] and after["machine_running"] == before["machine_running"]


def test_chief_block_endpoint_is_shared_with_operator_tasks(db):
    task = released(db)["positions"][0]["operations"][0];assign(db, task)
    app=FastAPI();app.include_router(router);identity=[ADMIN]
    app.dependency_overrides[get_db]=lambda:db;app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user]=lambda:identity[0]
    with TestClient(app) as client:
        path=f"/v2/workshop/tasks/{task['id']}/block";body={"request_id":"http-block", "reason":"Blocage API fictif"}
        assert client.post(path,json={"request_id":"no-reason"}).status_code==422
        assert client.post(path,json=body).status_code==200
        identity[0]=ALICE
        rows=client.get('/v2/workshop/tasks').json()
        assert next(row for row in rows if row['id']==task['id'])['issue_notes']=='Blocage API fictif'
        assert client.post(path,json={**body,"request_id":"operator-hold"}).status_code==403

# Station lots: all data is synthetic and every write targets the in-memory fixture.
from backend.services import workshop_lots as lots

def lot_tasks(db, count=4, assignee="alice"):
    positions = [{**payload()["positions"][0], "reference": "P"+str(n+1), "quantity": 2} for n in range(count)]
    order = released(db, payload(positions=positions))
    selected = [position["operations"][0] for position in order["positions"]]
    if assignee:
        for task in selected:
            assign(db, task, assignee)
    return order, selected

def lot_start(db, tasks, rid="lot-start-test", who=ALICE):
    result = lots.start(db, {"task_ids": [t["id"] for t in tasks], "request_id": rid}, who)
    db.commit(); return result

def lot_finish(db, lot, verb, rid, who=ALICE, **body):
    result = lots.finish(db, lot["anchor_task_id"], verb, {"lot_id": lot["lot_id"], "request_id": rid, **body}, who)
    db.commit(); return result

def test_station_assignment_subset_preview_preserves_existing_and_quantities(db):
    order, tasks = lot_tasks(db, assignee=None)
    assign(db, tasks[0], "bob")
    batch = db.get(models.WorkshopBatch, order["id"])
    body = {"task_ids": [t["id"] for t in tasks], "station": "PVC_DEBIT", "assigned_to": "alice", "expected_revision": batch.revision}
    plan = lots.assignment_plan(db, order["id"], body, ADMIN)[0]
    assert plan["free_task_ids"] == [t["id"] for t in tasks[1:]]
    assert plan["preserved_task_ids"] == [tasks[0]["id"]]
    assert db.get(models.Planning, tasks[1]["id"]).assigned_to is None
    body["request_id"] = "assign-station-once"
    result = lots.assign(db, order["id"], body, ADMIN); db.commit()
    assert lots.assign(db, order["id"], body, ADMIN) == result; db.commit()
    assert db.get(models.Planning, tasks[0]["id"]).assigned_to == "bob"
    assert all(db.get(models.Planning, t["id"]).completed_quantity == 0 for t in tasks)
    assert all(db.get(models.Planning, t["id"]).assigned_to == "alice" for t in tasks[1:])
    assert all(op.assigned_to is None for op in db.query(models.Planning).filter(models.Planning.station=="PVC_SOUDURE"))
    reject(db, lambda: lots.assignment_plan(db, order["id"], body, ADMIN))

def test_station_lot_assignment_and_start_lock_only_planning(db):
    order, tasks = lot_tasks(db, count=2, assignee=None)
    task_ids = [task["id"] for task in tasks]
    assignment = {
        "task_ids": task_ids,
        "station": "PVC_DEBIT",
        "assigned_to": "alice",
        "expected_revision": db.get(models.WorkshopBatch, order["id"]).revision,
        "request_id": "assign-with-planning-lock",
    }
    joined_locks = []

    def capture_joined_locks(execution):
        sql = str(execution.statement.compile(dialect=postgresql.dialect()))
        if "FROM planning LEFT OUTER JOIN" in sql and "FOR UPDATE" in sql:
            joined_locks.append(sql.rstrip().splitlines()[-1])

    event.listen(db, "do_orm_execute", capture_joined_locks)
    try:
        assert lots.assign(db, order["id"], assignment, ADMIN)["assigned_task_ids"] == task_ids
        db.commit()
        assert lot_start(db, tasks)["task_ids"] == task_ids
    finally:
        event.remove(db, "do_orm_execute", capture_joined_locks)

    assert len(joined_locks) == 2
    assert all(clause.endswith("FOR UPDATE OF planning") for clause in joined_locks)


@pytest.mark.parametrize("kind", ["cross-station", "cross-order", "no-station-grant", "duplicate", "not-dispatcher"])
def test_station_assignment_rejects_bad_scope_without_writes(db, kind):
    order, tasks = lot_tasks(db, assignee=None)
    body = {"task_ids":[tasks[0]["id"]], "station":"PVC_DEBIT", "assigned_to":"alice", "expected_revision":db.get(models.WorkshopBatch,order["id"]).revision}
    who = ADMIN
    if kind == "cross-station": body["task_ids"].append(order["positions"][0]["operations"][1]["id"])
    if kind == "cross-order":
        other = released(db,payload(source_id="b"*64,reference="FICTIF-SECOND")); body["task_ids"].append(other["positions"][0]["operations"][0]["id"])
    if kind == "no-station-grant": body["assigned_to"]="alu"
    if kind == "duplicate": body["task_ids"]*=2
    if kind == "not-dispatcher": who=ALICE
    reject(db,lambda:lots.assignment_plan(db,order["id"],body,who),403 if kind=="not-dispatcher" else 422)
    assert all(db.get(models.Planning,t["id"]).assigned_to is None for t in tasks)

def test_lot_single_start_one_clock_idempotent_reload_and_partial_rows(db, monkeypatch):
    clock=[datetime(2026,12,11,12)]; monkeypatch.setattr(workshop,"utcnow",lambda:clock[0])
    order,tasks=lot_tasks(db)
    lot=lot_start(db,tasks)
    assert lot_start(db,tasks)==lot
    assert db.query(models.WorkshopSession).filter_by(ended_at=None).count()==1
    assert all(db.get(models.Planning,t["id"]).status==models.PlanningStatus.IN_PROGRESS for t in tasks)
    assert all(db.get(models.Planning,t["id"]).completed_quantity==0 for t in tasks)
    clock[0]+=timedelta(seconds=60)
    refreshed=workshop.list_tasks(db,ALICE)
    assert all(t["active_lot"]["lot_id"]==lot["lot_id"] for t in refreshed)
    assert sum(t["active_seconds"] for t in refreshed)==0  # time is shared, not fabricated per position
    assert workshop.list_orders(db,ADMIN)[0]["active_seconds"]==60
    assert workshop.list_orders(db,ADMIN)[0]["shared_lot_seconds"]==60
    reject(db,lambda:action(db,tasks[1],"start","individual-in-lot"))
    rows=[{"task_id":t["id"],"quantity":n%3,"scrap_quantity":0} for n,t in enumerate(tasks)]
    result=lot_finish(db,lot,"report","report-once",rows=rows)
    assert lot_finish(db,lot,"report","report-once",rows=rows)==result
    assert result["shared_seconds"]==60
    assert [db.get(models.Planning,t["id"]).completed_quantity for t in tasks]==[0,1,2,0]
    assert db.query(models.WorkshopSession).filter_by(ended_at=None).count()==0
    assert sum(log.duration_seconds for log in db.query(models.ProductionLog))==60
    assert workshop.list_orders(db,ADMIN)[0]["active_seconds"]==60
    assert all(t["active_lot"] is None for t in workshop.list_tasks(db,ALICE))
    assert db.get(models.WorkshopBatch,order["id"]).status!="DONE"
    assert db.query(models.WorkshopEvent).filter_by(action="complete").count()==2
    assert all(db.get(models.Planning,t["id"]).assigned_to=="alice" for t in tasks)

@pytest.mark.parametrize("bad", ["too-many","negative","foreign","duplicate","zero","malformed","missing","scrap-no-reason"])
def test_lot_report_is_atomic_and_refuses_invalid_position_rows(db,bad):
    order,tasks=lot_tasks(db);lot=lot_start(db,tasks)
    rows=[{"task_id":t["id"],"quantity":1} for t in tasks]
    if bad=="too-many": rows[-1]["quantity"]=3
    if bad=="negative": rows[-1]["quantity"]=-1
    if bad=="foreign": rows[-1]["task_id"]=999999
    if bad=="duplicate": rows[-1]["task_id"]=tasks[0]["id"]
    if bad=="zero":
        for row in rows: row["quantity"]=0
    if bad=="malformed": rows[-1]=1
    if bad=="missing": rows.pop()
    if bad=="scrap-no-reason": rows[-1]["scrap_quantity"]=1
    reject(db,lambda:lot_finish(db,lot,"report","bad-result",rows=rows),409 if bad=="too-many" else 422)
    assert all(db.get(models.Planning,t["id"]).completed_quantity==0 for t in tasks)
    assert db.query(models.WorkshopSession).filter_by(ended_at=None).count()==1
    assert db.query(models.WorkshopEvent).filter_by(action="complete").count()==0

def test_lot_pause_then_block_one_position_preserves_other_positions(db):
    _,tasks=lot_tasks(db);lot=lot_start(db,tasks)
    lot_finish(db,lot,"pause","lot-pause",reason="Changement d’outil")
    lot=lot_start(db,tasks,"lot-restart")
    lot_finish(db,lot,"issue","lot-issue",task_id=tasks[1]["id"],reason="Pièce manquante")
    assert [db.get(models.Planning,t["id"]).status for t in tasks]==[models.PlanningStatus.PAUSED,models.PlanningStatus.ISSUE,models.PlanningStatus.PAUSED,models.PlanningStatus.PAUSED]
    assert db.query(models.WorkshopSession).filter_by(ended_at=None).count()==0
    remaining=lot_start(db,[tasks[0],tasks[2],tasks[3]],"restart-unblocked")
    assert len(remaining["task_ids"])==3
    assert all(db.get(models.Planning,t["id"]).completed_quantity==0 for t in tasks)

def test_lot_scrap_requires_review_and_advances_only_good_quantity(db):
    _,tasks=lot_tasks(db);lot=lot_start(db,tasks)
    rows=[{"task_id":t["id"],"quantity":1} for t in tasks]
    rows[0].update(scrap_quantity=1,scrap_reason="Défaut fictif")
    lot_finish(db,lot,"report","lot-scrap",rows=rows)
    listed=workshop.list_tasks(db,ALICE)
    target=next(t for t in listed if t["id"]==tasks[0]["id"])
    assert target["scrap_quantity"]==1 and target["status"]=="ISSUE"
    next_task=db.query(models.Planning).filter_by(order_id=target["position_id"],station="PVC_SOUDURE").one()
    assert workshop.available_quantity(db,next_task)==1

@pytest.mark.parametrize("kind", ["other-operator","blocked","not-ready","helpers","active-elsewhere","cross-station","duplicate","read-only"])
def test_lot_start_enforces_existing_workshop_rules(db,kind):
    order,tasks=lot_tasks(db)
    who=ALICE;selected=tasks[:2]
    if kind=="other-operator": who=BOB
    if kind=="blocked": db.get(models.Planning,tasks[1]["id"]).status=models.PlanningStatus.ISSUE;db.commit()
    if kind=="not-ready": selected=[order["positions"][0]["operations"][1]];assign(db,selected[0])
    if kind=="helpers": assign(db,tasks[1],participant_usernames=["bob"])
    if kind=="active-elsewhere": action(db,tasks[-1],"start","other-active")
    if kind=="cross-station": selected.append(order["positions"][0]["operations"][1])
    if kind=="duplicate": selected=[tasks[0],tasks[0]]
    if kind=="read-only":
        role=db.query(models.Role).filter_by(name="OPERATOR").one();role.permissions=[p for p in role.permissions if p.code!="planning:start"];db.commit()
    reject(db,lambda:lot_start(db,selected,who=who),403 if kind in ["other-operator","read-only"] else 422 if kind in ["helpers","cross-station","duplicate"] else 409)
    assert all(db.get(models.Planning,t["id"]).completed_quantity==0 for t in tasks)

def test_chief_stops_whole_shared_clock_without_orphaned_positions(db):
    _,tasks=lot_tasks(db);lot=lot_start(db,tasks)
    result=workshop.stop_forgotten_timer(db,lot["anchor_task_id"],{"request_id":"chief-lot-stop","reason":"Vérification fictive"},ADMIN);db.commit()
    assert all(db.get(models.Planning,t["id"]).status==models.PlanningStatus.PAUSED for t in tasks)
    assert db.query(models.WorkshopSession).filter_by(ended_at=None).count()==0
    assert all(db.get(models.Planning,t["id"]).completed_quantity==0 for t in tasks)


def test_station_lots_http_strict_ids_and_committed_request_retry(db):
    _, tasks = lot_tasks(db)
    app = FastAPI(); app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: ALICE
    client = TestClient(app)
    assert client.post("/v2/workshop/task-lots/start",json={"request_id":"bad-http","task_ids":[True]}).status_code==422
    body={"request_id":"http-start-lot","task_ids":[t["id"] for t in tasks]}
    first=client.post("/v2/workshop/task-lots/start",json=body)
    assert first.status_code==200
    assert client.post("/v2/workshop/task-lots/start",json=body).json()==first.json()
    lot=first.json()
    report={"request_id":"http-lot-report","lot_id":lot["lot_id"],"rows":[{"task_id":t["id"],"quantity":1} for t in tasks]}
    url="/v2/workshop/task-lots/"+str(lot["anchor_task_id"])+"/report"
    result=client.post(url,json=report)
    assert result.status_code==200
    assert client.post(url,json=report).json()==result.json()
    assert all(db.get(models.Planning,t["id"]).completed_quantity==1 for t in tasks)


def test_lot_production_feeds_objectives_once_and_excludes_scrap(db,monkeypatch):
    from backend.services import workshop_goals as goals
    from datetime import date
    now=datetime(2026,12,11,12)
    monkeypatch.setattr(workshop,"utcnow",lambda:now);monkeypatch.setattr(goals,"utcnow",lambda:now)
    order,tasks=lot_tasks(db)
    goals.create(db,{"request_id":"lot-goal-test","label":"Objectif synthétique du lot","operator":"alice","station":"PVC_DEBIT","position_ids":[p["id"] for p in order["positions"]],"target_quantity":8,"starts_on":date(2026,12,11),"period":"day"},ADMIN);db.commit()
    lot=lot_start(db,tasks)
    rows=[{"task_id":task["id"],"quantity":1} for task in tasks];rows[0].update(scrap_quantity=1,scrap_reason="Défaut fictif")
    lot_finish(db,lot,"report","goal-report-once",rows=rows);lot_finish(db,lot,"report","goal-report-once",rows=rows)
    result=goals.list_goals(db,ALICE)[0]
    assert result["completed_quantity"]==4 and result["percent"]==50


def test_quantity_shares_two_operators_use_independent_clocks_and_counters(db, monkeypatch):
    now = [datetime(2026, 12, 14, 8)]
    monkeypatch.setattr(workshop, "utcnow", lambda: now[0])
    order = released(db, payload(positions=[{**payload()["positions"][0], "quantity": 10}]))
    task, following = order["positions"][0]["operations"][:2]
    endpoint = f"/v2/workshop/tasks/{task['id']}"
    identity = [ADMIN]
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: identity[0]
    body = {
        "request_id": "test-quantity-allocation",
        "expected_revision": db.get(models.WorkshopBatch, order["id"]).revision,
        "shares": [{"operator": "alice", "quantity": 6}, {"operator": "bob", "quantity": 4}],
    }

    with TestClient(app) as client:
        for bad in (
            [{"operator": "alice", "quantity": 7}, body["shares"][1]],
            [body["shares"][0], {"operator": "alice", "quantity": 4}],
            [body["shares"][0], {"operator": "alu", "quantity": 4}],
        ):
            assert client.patch(endpoint + "/quantity-shares", json={**body, "shares": bad}).status_code == 422
        result = client.patch(endpoint + "/quantity-shares", json=body)
        assert result.status_code == 200, result.json()
        assert client.patch(endpoint + "/quantity-shares", json=body).json() == result.json()
        shares = result.json()["quantity_shares"]
        assert [(part["operator"], part["quantity"]) for part in shares] == [("alice", 6), ("bob", 4)]
        assert client.patch(endpoint + "/assign", json={"assigned_to": "alice"}).status_code == 409

        identity[0] = ALICE
        own = next(row for row in client.get("/v2/workshop/tasks").json() if row["id"] == task["id"])
        assert own["my_quantity_share"]["quantity"] == 6 and "quantity_shares" not in own
        assert client.post(endpoint + "/start", json={"request_id": "test-alice-share-start"}).status_code == 200
        now[0] += timedelta(seconds=10)
        identity[0] = BOB
        assert client.post(endpoint + "/start", json={"request_id": "test-bob-share-start"}).status_code == 200
        assert db.query(models.WorkshopSession).filter_by(ended_at=None).count() == 2

        identity[0] = ALICE
        assert client.post(endpoint + "/complete", json={"request_id": "over-allocation", "quantity": 7}).status_code == 409
        now[0] += timedelta(seconds=20)
        report = {"request_id": "test-alice-share-complete", "quantity": 6}
        done = client.post(endpoint + "/complete", json=report)
        assert done.status_code == 200, done.json()
        assert client.post(endpoint + "/complete", json=report).json() == done.json()
        snapshot = done.json()
        assert snapshot["status"] == "IN_PROGRESS" and snapshot["completed_quantity"] == 6
        assert snapshot["production_report"]["operator"] == "alice"
        assert snapshot["next_operation"]["id"] == following["id"]
        assert snapshot["next_operation"]["available_quantity"] == 6
        assert [(share["active_seconds"], share["running"]) for share in snapshot["quantity_shares"]] == [(30, False), (20, True)]

        identity[0] = BOB
        own = next(row for row in client.get("/v2/workshop/tasks").json() if row["id"] == task["id"])
        assert own["my_quantity_share"]["remaining_quantity"] == 4
        report = {"request_id": "test-share-rebut", "quantity": 3, "scrap_quantity": 1, "scrap_reason": "Défaut fictif"}
        checked = client.post(endpoint + "/complete", json=report).json()
        assert checked["status"] == "ISSUE" and checked["completed_quantity"] == 9
        assert checked["next_operation"]["available_quantity"] == 9
        assert checked["quantity_shares"][-1]["scrap_quantity"] == 1
        assert db.query(models.WorkshopSession).filter_by(ended_at=None).count() == 0

        identity[0] = ADMIN
        assert client.post(endpoint + "/unblock", json={"request_id": "test-share-unblock", "reason": "Contrôle fictif"}).status_code == 200
        identity[0] = BOB
        assert client.post(endpoint + "/start", json={"request_id": "test-bob-share-resume"}).status_code == 200
        final = client.post(endpoint + "/complete", json={"request_id": "test-bob-share-finish", "quantity": 1}).json()
        assert final["status"] == "DONE" and final["completed_quantity"] == 10
        assert final["quantity_shares"][-1]["completed_quantity"] == 4
        assert final["next_operation"]["available_quantity"] == 10


def test_quantity_share_reallocation_keeps_past_output_and_checks_upstream(db):
    from backend.services.workshop_shares import assign_quantities

    order = released(db, payload(positions=[{**payload()["positions"][0], "quantity": 5}]))
    first, following = order["positions"][0]["operations"][:2]
    assign(db, first)
    action(db, first, "start", "upstream-start")
    action(db, first, "complete", "upstream-partial", quantity=3)

    def partition(request_id, shares):
        return {
            "request_id": request_id,
            "expected_revision": db.get(models.WorkshopBatch, order["id"]).revision,
            "shares": [{"operator": name, "quantity": count} for name, count in shares],
        }

    reject(db, lambda: assign_quantities(db, following["id"], partition("over-upstream", [("alice", 2), ("bob", 2)]), ADMIN), 422)
    initial = partition("first-allocation", [("alice", 2), ("bob", 1)])
    assign_quantities(db, following["id"], initial, ADMIN)
    db.commit()
    assert workshop.available_quantity(db, db.get(models.Planning, following["id"])) == 3
    action(db, following, "start", "start-downstream-share")
    rejects_active = partition("active-allocation", [("alice", 1), ("bob", 2)])
    reject(db, lambda: assign_quantities(db, following["id"], rejects_active, ADMIN))
    action(db, following, "complete", "single-good", quantity=1)
    reject(db, lambda: assign_quantities(db, following["id"], {**initial, "request_id": "new-stale", "shares": [{"operator": "bob", "quantity": 2}]}, ADMIN))
    revised = assign_quantities(db, following["id"], partition("remaining-allocation", [("bob", 2)]), ADMIN)
    db.commit()
    assert [(share["operator"], share["quantity"], share["completed_quantity"]) for share in revised["quantity_shares"]] == [
        ("alice", 1, 1), ("bob", 2, 0)
    ]
    assert revised["completed_quantity"] == 1
    reject(db, lambda: action(db, following, "start", "alice-has-no-pieces"))


def test_operator_release_rework_is_personal_and_clears_after_manual_restart(db):
    from backend.services.workshop_shares import assign_quantities

    order = released(db, payload(positions=[{**payload()["positions"][0], "quantity": 6}]))
    task = order["positions"][0]["operations"][0]
    assign_quantities(db, task["id"], {
        "request_id": "parts-for-unblock",
        "expected_revision": db.get(models.WorkshopBatch, order["id"]).revision,
        "shares": [{"operator": "alice", "quantity": 4}, {"operator": "bob", "quantity": 2}],
    }, ADMIN)
    db.commit()

    def operator_task(identity):
        return next(row for row in workshop.list_tasks(db, identity) if row["id"] == task["id"])

    action(db, task, "start", "start-before-release-alice", who=ALICE)
    action(db, task, "start", "start-before-release-bob", who=BOB)
    action(db, task, "complete", "quality-block", who=ALICE, quantity=2, scrap_quantity=1, scrap_reason="Défaut fictif")
    assert "block_release" not in operator_task(ALICE)
    first = {"request_id": "first-release", "reason": "Autorisation fictive de refaire la pièce"}
    workshop.unblock_task(db, task["id"], first, ADMIN)
    db.commit()
    assert db.query(models.WorkshopSession).filter_by(ended_at=None).count() == 0
    mine = operator_task(ALICE)["block_release"]
    assert mine["rework_quantity"] == 1
    assert operator_task(BOB)["block_release"] == {**mine, "rework_quantity": 0}
    assert operator_task(ALICE)["my_quantity_share"]["remaining_quantity"] == 2

    action(db, task, "start", "resume-other-share", who=BOB)
    assert "block_release" not in operator_task(BOB)
    assert operator_task(ALICE)["block_release"] == mine
    action(db, task, "start", "resume-own-share", who=ALICE)
    assert "block_release" not in operator_task(ALICE)

    action(db, task, "issue", "second-block-no-scrap", who=ALICE, reason="Matière manquante")
    workshop.unblock_task(db, task["id"], {"request_id": "second-release", "reason": "Matière reçue"}, ADMIN)
    db.commit()
    later = operator_task(ALICE)["block_release"]
    assert later["id"] != mine["id"] and later["rework_quantity"] == 0
    assert operator_task(ALICE)["scrap_quantity"] == 1


def decide(db, order, verb, who=ADMIN, **args):
    if verb == "approve" and who == ADMIN:
        args.setdefault("note", "Remplacement du chef absent")
    batch = db.get(models.WorkshopBatch, order["id"])
    body = {"request_id": "decision-" + str(batch.revision), "expected_revision": batch.revision,
            "action": verb, **args}
    response = workshop.supervision.supervise(db, batch.id, body, who)
    db.commit()
    assert workshop.supervision.supervise(db, batch.id, body, who) == response
    return response


def test_supervision_lead_and_office(db):
    order, tasks = lot_tasks(db, 2)
    db.add_all([models.User(username="chef", role="WORKSHOP_PVC_PLIAGE_LEAD", is_active=True),
                models.User(username="other", role="WORKSHOP_ALU_LEAD", is_active=True)])
    db.commit()
    chef = {"sub": "chef"}
    ids = [t["id"] for t in tasks]
    reject(db, lambda: decide(db, order, "remove", ALICE, task_ids=ids), 403)
    reject(db, lambda: decide(db, order, "remove", {"sub":"other"}, task_ids=ids), 404)
    reject(db, lambda: decide(db, order, "remove", chef, task_ids=ids, expected_revision=1))
    action(db, tasks[0], "start", "a")
    action(db, tasks[0], "complete", "b", quantity=1)
    action(db, tasks[0], "start", "c")
    reject(db, lambda: decide(db, order, "transfer", chef, task_ids=ids, operator="bob"))
    decide(db, order, "pause", chef, task_ids=ids[:1], note="Relève")
    decide(db, order, "remove", chef, task_ids=ids)
    decide(db, order, "transfer", ADMIN, task_ids=ids, operator="bob")
    first = db.get(models.Planning, ids[0])
    assert first.completed_quantity == 1 and first.assigned_to == "bob"
    assert db.query(models.WorkshopSession).filter_by(task_id=first.id).count() == 2
    workshop.block_task(db, first.id, {"request_id":"hold", "reason":"Profilé"}, ADMIN)
    db.commit()
    decide(db, order, "send", chef, task_ids=ids[:1], note="À vérifier")
    assert "À vérifier" in first.issue_notes
    decide(db, order, "transfer", chef, task_ids=ids[:1], operator="alice")
    assert first.status.value == "ISSUE"
    decide(db, order, "resolve", chef, task_ids=ids[:1], note="Profilé reçu")
    assert first.status.value == "PAUSED"
    assert len(workshop.supervision.history(db, order["id"], chef)) == 6


def test_visa_gate_delivery_and_rework(db):
    station = models.Station(code="PVC_LIV", display_name="Livraison PVC", material="PVC", order_index=30)
    alice = db.query(models.User).filter_by(username="alice").one()
    alice.stations.append(station)
    db.commit()
    # Reconstitute an existing order from before shipping moved to logistics.
    from unittest.mock import patch
    with patch.object(workshop.supervision, "delivery", return_value=False):
        order = released(db)
    cut, weld, ship = order["positions"][0]["operations"]
    checks = ["quality","packing","instructions","detail","finish"]
    for task in [cut,weld,ship]:
        assign(db,task)
    reject(db, lambda: decide(db,order,"approve",checks=checks))
    for task in [cut,weld]:
        action(db, task, "start", "start"+task["station"])
        action(db, task, "complete", "end"+task["station"], quantity=3)
    batch = db.get(models.WorkshopBatch, order["id"])
    assert batch.status == "AWAITING_VISA"
    reject(db, lambda: action(db,ship,"start","premature"))
    reject(db, lambda: decide(db,order,"approve",checks=checks[:2]),422)
    target = [weld["id"]]
    reject(db, lambda: decide(db,order,"rework",task_ids=target,note="Joint",quantity=4,operator="alice"),422)
    reject(db, lambda: decide(db,order,"rework",task_ids=target,note="Joint",quantity=1,operator="alu"),422)
    decide(db,order,"rework",task_ids=target,note="Contrôler le joint",operator="alice",quantity=1)
    assert workshop.quality.mine(db,ALICE)[0]["quantity"] == 1
    assert workshop.quality.mine(db,BOB) == []
    def repair(verb, actor=ALICE, note=""):
        body = dict(request_id="fix-"+verb, action=verb, expected_revision=batch.revision, note=note)
        response=workshop.quality.transition(db,batch.id,body,actor)
        db.commit()
        assert workshop.quality.transition(db,batch.id,body,actor) == response
        return response
    reject(db,lambda:repair("start",BOB),403)
    assert repair("start")["state"] == "RUNNING"
    reject(db,lambda:workshop.quality.check_free(db,"alice"))
    reject(db,lambda:decide(db,order,"corrected",note="Trop tôt"))
    reject(db,lambda:repair("submit"),422)
    assert repair("submit",note="Joint corrigé")["state"] == "SUBMITTED"
    assert db.get(models.Planning,weld["id"]).completed_quantity == 3
    reject(db, lambda: decide(db,order,"approve",checks=checks))
    decide(db,order,"corrected",note="Joint remplacé")
    decide(db,order,"approve",checks=checks)
    workshop.update_order(db,batch.id,{"expected_revision":batch.revision,"notes":"Nouvelle consigne"},ADMIN)
    db.commit()
    reject(db, lambda: action(db,ship,"start","premature2"))
    decide(db,order,"approve",checks=checks)
    action(db,ship,"start","delivery")
    action(db,ship,"complete","end",quantity=3)
    assert batch.status == "DONE"


def test_visa_last_lot_and_scoped_lead(db):
    data = payload()
    data["positions"] = [dict(data["positions"][0], reference=str(i), position_type="ACCESSORY") for i in range(2)]
    order = released(db,data)
    tasks = [p["operations"][0] for p in order["positions"]]
    for t in tasks:
        assign(db,t)
    lot = lot_start(db,tasks)
    lot_finish(db,lot,"report","all",rows=[{"task_id":t["id"], "quantity":3} for t in tasks])
    db.add(models.User(username="chef", role="WORKSHOP_PVC_PLIAGE_LEAD", is_active=True))
    db.commit()
    chef={"sub":"chef"}
    assert workshop.list_orders(db,chef)[0]["status"] == "AWAITING_VISA"
    decide(db,order,"approve",chef,checks=["quality","packing","instructions","detail","finish"])
    assert workshop.list_orders(db,chef)[0]["status"] == "DONE"


def test_visa_delivery_lot_requires_signoff(db):
    station = models.Station(code="SHIP", display_name="Livraison PVC", material="PVC", order_index=30)
    alice = db.query(models.User).filter_by(username="alice").one()
    alice.stations.append(station)
    db.commit()
    # Reconstitute an existing order from before shipping moved to logistics.
    from unittest.mock import patch
    with patch.object(workshop.supervision, "delivery", return_value=False):
        order, cuts = lot_tasks(db,2)
    for position in order["positions"]:
        for t in position["operations"][1:]:
            assign(db,t)
    for i in [0,1]:
        tasks=[p["operations"][i] for p in order["positions"]]
        lot=lot_start(db,tasks,"begin"+str(i))
        lot_finish(db,lot,"report","end"+str(i),rows=[{"task_id":t["id"],"quantity":2} for t in tasks])
    delivery=[p["operations"][2] for p in order["positions"]]
    with pytest.raises(HTTPException, match="Visa"):
        lot_start(db,delivery,"before-visa")
    db.rollback()
    decide(db,order,"approve",checks=["quality","packing","instructions","detail","finish"])
    lot=lot_start(db,delivery,"authorized")
    assert len(lot["task_ids"]) == 2


def test_supervision_api_authority_and_audit(db):
    from backend.core.security import get_workshop_dispatch_user
    order, tasks = lot_tasks(db, 2)
    app = FastAPI()
    app.include_router(router)
    identity = [ADMIN]
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_dispatch_user] = lambda: identity[0]
    path = f"/v2/workshop/orders/{order['id']}/supervision"
    body = {"action":"transfer", "operator":"bob", "request_id":"hand-off",
            "expected_revision":db.get(models.WorkshopBatch, order["id"]).revision,
            "task_ids":[task["id"] for task in tasks]}
    with TestClient(app) as client:
        identity[0] = ALICE
        assert client.get(path).status_code == 403
        assert client.post(path,json=body).status_code == 403
        identity[0] = ADMIN
        assert client.post(path,json={**body, "approved": True}).status_code == 422
        assert client.post(path,json=body).status_code == 200
        assert client.post(path,json=body).status_code == 200
        assigned = db.query(models.User).filter_by(username="bob").one()
        assigned.first_name, assigned.last_name, assigned.is_active = "Bob", "Recette", False
        former = db.query(models.User).filter_by(username="alice").one()
        former.first_name, former.last_name, former.is_active = "Alice", "Recette", False
        db.commit()
        rows = client.get(path).json()
        assert rows[0]["display_names"]["alice"] == "Alice Recette"
        assert "alu" not in rows[0]["display_names"]
        assert len(rows) == 1 and rows[0]["previous"] == ["alice", "alice"]
        assert rows[0]["operator"] == "bob"
        assert client.post(path,json={**body, "operator":"alice"}).status_code == 409
        workshop.block_task(db,tasks[0]["id"],{"reason":"Incident test","request_id":"alert"},ADMIN)
        db.commit()
        snapshot = workshop.list_orders(db, ADMIN)[0]["positions"][0]["operations"][0]
        assert snapshot["assigned_to"] == "bob"
        assert snapshot["assigned_display_name"] == "Bob Recette"
        assert snapshot["incident"]["by"] == "bureau" and snapshot["incident"]["at"]


def test_quality_settings_snapshot_and_evidence(db):
    import base64
    import fitz
    quality = workshop.quality
    reject(db, lambda: quality.office(db, ALICE), 403)
    reject(db, lambda: quality.office(db, dict(ADMIN,kiosk=True)), 403)
    initial = quality.office(db, ADMIN)
    assert len(initial["catalog"]) == 5
    initial["catalog"]["PVC"] = [dict(id="joint", label="Joint contrôlé", required=True, photo=True)]
    saved = quality.office(db, ADMIN, initial)
    db.commit()
    reject(db, lambda: quality.office(db, ADMIN, initial))
    order = released(db)
    saved["catalog"]["PVC"][0]["photo"] = False
    quality.office(db, ADMIN, saved)
    db.commit()
    snapshot = workshop.get_workshop_order(db,order["id"],ADMIN)
    assert snapshot["quality_checks"][0]["photo"]
    for task in order["positions"][0]["operations"]:
        assign(db,task)
        action(db,task,"start","qc-start-"+str(task["id"]))
        action(db,task,"complete","qc-end-"+str(task["id"]),quantity=3)
    reject(db,lambda:decide(db,order,"approve",checks=["joint"]),422)
    reject(db,lambda:decide(db,order,"approve",checks=["joint"],photo="not-an-image"),422)
    with fitz.open() as pdf:
        raw = pdf.new_page(width=32,height=32).get_pixmap().tobytes("jpg")
    photo = "data:image/jpeg;base64,"+base64.b64encode(raw).decode()
    assert decide(db,order,"approve",checks=["joint"],photo=photo)["photo"].startswith("data:image/jpeg")
    assert "photo" not in workshop.get_workshop_order(db,order["id"],ADMIN)["visa"]


def test_new_orders_exclude_delivery(db):
    db.add(models.Station(code="PVC_LIV", display_name="Livraison PVC", material="PVC", order_index=30))
    db.commit()
    assert "PVC_LIV" not in [t["station"] for t in released(db)["positions"][0]["operations"]]
