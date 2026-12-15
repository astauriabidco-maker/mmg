"""Synthetic production objectives: permissions, dates and quantity attribution."""
from datetime import date, datetime
import pytest
from fastapi import HTTPException
from test_workshop_execution import db, released, assign, action, ADMIN, ALICE, BOB
from backend import models as m
from backend.services import workshop_execution as execution, workshop_goals as goals


def goal(db, order, **changes):
    data = dict(request_id="goal-1", label="Portes et ensembles fictifs", operator="alice",
                station="PVC_DEBIT", position_ids=[order["positions"][0]["id"]],
                target_quantity=3, starts_on=date(2026, 12, 4), period="day")
    data.update(changes)
    result = goals.create(db, data, ADMIN)
    db.commit()
    return result


def test_goal_progress_credit_and_idempotence(db, monkeypatch):
    monkeypatch.setattr(execution, "utcnow", lambda: datetime(2026, 12, 4, 12))
    order = released(db)
    task = order["positions"][0]["operations"][0]
    assign(db, task, participant_usernames=["bob"])
    first = goal(db, order)
    assert goal(db, order) == first
    action(db, task, "start", "start-1")
    action(db, task, "join", "join-1", who=BOB)
    action(db, task, "complete", "done-1", quantity=1)
    action(db, task, "complete", "done-1", quantity=1)
    row = goals.list_goals(db, ALICE)[0]
    assert row["completed_quantity"] == 1
    assert row["percent"] == 33
    assert goals.list_goals(db, BOB) == []
    assign(db, task, username="bob", participant_usernames=[])
    action(db, task, "start", "start-2", who=BOB)
    action(db, task, "complete", "done-2", who=BOB, quantity=1)
    assert goals.list_goals(db, ALICE)[0]["completed_quantity"] == 1


def test_scrap_is_excluded_and_archive_preserves_history(db, monkeypatch):
    monkeypatch.setattr(execution, "utcnow", lambda: datetime(2026, 12, 4, 12))
    order = released(db)
    task = order["positions"][0]["operations"][0]
    assign(db, task)
    goal_id = goal(db, order)
    action(db, task, "start", "start")
    action(db, task, "complete", "complete", quantity=1, scrap_quantity=1, scrap_reason="Défaut fictif")
    assert goals.list_goals(db, ALICE)[0]["completed_quantity"] == 1
    with pytest.raises(HTTPException) as exc:
        goals.archive(db, goal_id, ALICE)
    assert exc.value.status_code == 403
    goals.archive(db, goal_id, ADMIN)
    db.commit()
    assert goals.list_goals(db, ALICE)[0]["archived"]


def test_paris_day_boundaries_and_preperiod_production(db, monkeypatch):
    clock = [datetime(2026, 12, 3, 22, 59)]
    monkeypatch.setattr(execution, "utcnow", lambda: clock[0])
    order = released(db)
    task = order["positions"][0]["operations"][0]
    assign(db, task)
    action(db, task, "start", "early-start")
    action(db, task, "complete", "early-done", quantity=1)
    goal(db, order)
    clock[0] = datetime(2026, 12, 3, 23, 0)
    action(db, task, "start", "in-start")
    action(db, task, "complete", "in-done", quantity=1)
    clock[0] = datetime(2026, 12, 4, 23, 0)
    action(db, task, "start", "late-start")
    action(db, task, "complete", "late-done", quantity=1)
    assert goals.list_goals(db, ALICE)[0]["completed_quantity"] == 1


def test_permissions_habilitations_overlap_and_week(db):
    order = released(db)
    with pytest.raises(HTTPException) as exc:
        goals.create(db, {}, ALICE)
    assert exc.value.status_code == 403
    with pytest.raises(HTTPException) as exc:
        goal(db, order, operator="alu")
    assert exc.value.status_code == 422
    db.rollback()
    goal(db, order, period="week")
    assert goals.list_goals(db, ADMIN)[0]["ends_on"] == "2026-12-10"
    with pytest.raises(HTTPException) as exc:
        goal(db, order, request_id="overlap")
    assert exc.value.status_code == 409
    db.rollback()
    with pytest.raises(HTTPException):
        goal(db, order, request_id="invalid", position_ids=[99999])


def test_api_validates_and_shares_without_operator_write_access(db):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.routers.v2_workshop import router
    from backend.database import get_db
    from backend.core.security import get_current_user, get_pvc_dispatch_user, get_workshop_operator_user
    order = released(db)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: ADMIN
    body = dict(request_id="api-goal", label="Garde-corps fictifs", operator="alice",
                station="PVC_DEBIT", position_ids=[order["positions"][0]["id"]],
                target_quantity=4, starts_on="2026-12-04", period="week")
    with TestClient(app) as client:
        assert client.post("/v2/workshop/production-goals", json={**body, "target_quantity": True}).status_code == 422
        result = client.post("/v2/workshop/production-goals", json=body)
        assert result.status_code == 201
        assert client.post("/v2/workshop/production-goals", json=body).json() == result.json()
        app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: ALICE
        rows = client.get("/v2/workshop/production-goals").json()
        assert rows[0]["label"] == "Garde-corps fictifs"
        assert rows[0]["ends_on"] == "2026-12-10"
        assert client.post("/v2/workshop/production-goals", json=body).status_code == 403
        goal_id = result.json()["id"]
        assert client.post(f"/v2/workshop/production-goals/{goal_id}/archive").status_code == 403
        app.dependency_overrides[get_workshop_operator_user] = app.dependency_overrides[get_pvc_dispatch_user] = app.dependency_overrides[get_current_user] = lambda: BOB
        assert client.get("/v2/workshop/production-goals").json() == []
