"""Synthetic workshop execution tests. Never use an existing database or client PDF."""
from copy import deepcopy
from datetime import datetime, timedelta

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend import models
from backend.core.security import get_current_user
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
    action(db, first, "start", "resume")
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
    assert mine["order_notes"] == "Note urgente synthétique"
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
    assert workshop.get_workshop_order(db, order["id"], ADMIN)["status"] == "DONE"
    reject(db, lambda: action(db, first, "start", "rework"))
    assert db.query(models.StockMove).count() == 0


def test_http_schema_validation_and_postcommit_notification_failure(db, monkeypatch):
    order = released(db)
    first = order["positions"][0]["operations"][0]
    assign(db, first)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: ALICE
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
