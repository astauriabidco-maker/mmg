from datetime import datetime, timedelta
import importlib.util
import os
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from backend import models as m
from backend.core.security import get_current_user
from backend.database import get_db
from backend.routers import v2_config, workshop_internal_activities, workshop_kiosk
from backend.services import workshop_internal_activities as activity
from test_workshop_execution import ALICE, action, assign, db, reject, released  # noqa: F401


PATH = "/v2/workshop/internal-activities"
CREATE = {
    "category": "handling", "activity_type": "unloading",
    "title": "RECETTE - Décharger et ranger 6 palettes fictives",
    "instructions": "Zone réception de recette.", "estimated_minutes": 30,
}


@pytest.fixture
def client(db):
    app = FastAPI()
    app.include_router(workshop_internal_activities.router)
    app.include_router(workshop_kiosk.router)
    app.include_router(v2_config.router)
    app.dependency_overrides[get_db] = lambda: db

    def identity(request: Request):
        return {"sub": request.headers["x-actor"]}

    app.dependency_overrides[get_current_user] = identity
    return TestClient(app)


def as_user(username):
    return {"x-actor": username}


OFFICE = as_user("bureau")
WORKER = as_user("alice")
OTHER = as_user("bob")


def send(client, verb, path, headers, payload, expected=200, request_id=None):
    response = client.request(verb, PATH + path, headers=headers,
                              json={**payload, "request_id": request_id or str(uuid4())})
    assert response.status_code == expected, response.text
    return response.json()


def assigned(client, db, **fields):
    task = send(client, "POST", "", OFFICE, {**CREATE, **fields}, expected=201)
    worker = db.query(m.User).filter_by(username="alice").one()
    return send(client, "PATCH", f"/{task['id']}/assignment", OFFICE,
                {"revision": task["revision"], "operator_id": worker.id})


def test_catalog_assignment_clock_blockage_and_completion_without_orders(client, db, monkeypatch):
    clock = [datetime(2026, 12, 13, 9)]
    monkeypatch.setattr(activity, "utcnow", lambda: clock[0])
    catalog = client.get(PATH + "/catalog", headers=OFFICE)
    assert catalog.status_code == 200 and len(catalog.json()["categories"]) == 8
    handling = next(item for item in catalog.json()["categories"] if item["code"] == "handling")
    assert {"loading", "unloading"} < {item["code"] for item in handling["types"]}
    assert client.get(PATH + "/catalog", headers=WORKER).status_code == 403
    assert client.get(PATH + "?mine=false", headers=WORKER).status_code == 403
    send(client, "POST", "", OFFICE, {**CREATE, "activity_type": "maintenance"}, expected=422)
    send(client, "POST", "", OFFICE, {**CREATE, "order_id": 661}, expected=422)

    worker_id = db.query(m.User).filter_by(username="alice").one().id
    assert worker_id not in {user["id"] for user in client.get("/workshop-kiosk/operators?workshop=AUTRES").json()}
    task = assigned(client, db)
    route = f"/{task['id']}"
    assert worker_id in {user["id"] for user in client.get("/workshop-kiosk/operators?workshop=AUTRES").json()}
    assert client.get(PATH, headers=OTHER).json() == []
    send(client, "POST", route + "/start", OTHER, {"revision": task["revision"]}, expected=403)
    started = send(client, "POST", route + "/start", WORKER, {"revision": task["revision"]})
    access_route = f"/v2/config/users/{worker_id}/operator-access"
    assert client.patch(access_route, headers=OFFICE, json={"is_active": False}).status_code == 409
    clock[0] += timedelta(seconds=12, milliseconds=500)
    paused = send(client, "POST", route + "/pause", WORKER, {"revision": started["revision"], "reason": "Pause de recette"})
    assert paused["elapsed_seconds"] == 12
    clock[0] += timedelta(seconds=30)
    restarted = send(client, "POST", route + "/start", WORKER, {"revision": paused["revision"]})
    clock[0] += timedelta(seconds=3, milliseconds=600)
    blocked = send(client, "POST", route + "/block", WORKER, {"revision": restarted["revision"], "reason": "Palettes fictives manquantes"})
    assert blocked["elapsed_seconds"] == 16 and blocked["status"] == "BLOCKED"
    send(client, "POST", route + "/unblock", WORKER, {"revision": blocked["revision"], "reason": "Vérifié"}, expected=403)
    resumed = send(client, "POST", route + "/unblock", OFFICE, {"revision": blocked["revision"], "reason": "Vérifié"})
    send(client, "POST", route + "/start", WORKER, {"revision": paused["revision"]}, expected=409)
    running = send(client, "POST", route + "/start", WORKER, {"revision": resumed["revision"]})
    clock[0] += timedelta(seconds=8)
    final_request = str(uuid4())
    done = send(client, "POST", route + "/complete", WORKER, {"revision": running["revision"]}, request_id=final_request)
    assert done["elapsed_seconds"] == 24 and done["status"] == "COMPLETED"
    clock[0] += timedelta(minutes=10)
    assert send(client, "POST", route + "/complete", WORKER, {"revision": running["revision"]}, request_id=final_request) == done
    assert client.get(PATH + "?mine=false", headers=OFFICE).json() == [done]
    assert worker_id not in {user["id"] for user in client.get("/workshop-kiosk/operators?workshop=AUTRES").json()}
    assert client.patch(access_route, headers=OFFICE, json={"is_active": False}).status_code == 200
    assert db.query(m.WorkshopInternalActivityEvent).count() == 9
    for model in (m.WorkshopBatch, m.Order, m.Planning, m.ProductionLog):
        assert db.query(model).count() == 0


def test_an_operator_cannot_charge_two_chronometers(client, db):
    production = released(db)["positions"][0]["operations"][0]
    assign(db, production)
    task = assigned(client, db)
    another = assigned(client, db, title="Deuxième activité de recette")
    route = f"/{task['id']}"
    action(db, production, "start", "prod-start")
    send(client, "POST", route + "/start", WORKER, {"revision": task["revision"]}, expected=409)
    action(db, production, "pause", "prod-pause", reason="Pause de recette")
    running = send(client, "POST", route + "/start", WORKER, {"revision": task["revision"]})
    reject(db, lambda: action(db, production, "start", "prod-resume"))
    send(client, "POST", f"/{another['id']}/start", WORKER, {"revision": another["revision"]}, expected=409)
    send(client, "POST", route + "/complete", WORKER, {"revision": running["revision"]})
    assert action(db, production, "start", "prod-resume-again", who=ALICE)["status"] == "IN_PROGRESS"


def test_repeated_create_and_stale_assignment(client, db):
    key = str(uuid4())
    first = send(client, "POST", "", OFFICE, CREATE, expected=201, request_id=key)
    assert send(client, "POST", "", OFFICE, CREATE, expected=201, request_id=key) == first
    send(client, "POST", "", OFFICE, {**CREATE, "title": "Modifiée"}, expected=409, request_id=key)
    worker_id = db.query(m.User).filter_by(username="alice").one().id
    route = f"/{first['id']}/assignment"
    send(client, "PATCH", route, OFFICE, {"revision": first["revision"], "operator_id": worker_id})
    send(client, "PATCH", route, OFFICE, {"revision": first["revision"], "operator_id": worker_id}, expected=409)


def test_internal_activity_postgresql_migration():
    host = os.environ.get("MMG_INTERNAL_PG_HOST")
    if not host:
        pytest.skip("PostgreSQL éphémère non fourni")
    engine = sa.create_engine(sa.URL.create("postgresql+psycopg2", database="postgres",
        host=host, port=55473))
    file = Path(__file__).resolve().parents[1] / "backend/alembic/versions/q5f9a3b7c021_add_workshop_internal_activities.py"
    spec = importlib.util.spec_from_file_location("internal_activity_migration", file)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE SCHEMA recipe_internal")
        conn.exec_driver_sql("SET LOCAL search_path TO recipe_internal")
        conn.exec_driver_sql("CREATE TABLE users (id INTEGER PRIMARY KEY)")
        conn.exec_driver_sql("CREATE TABLE orders (id INTEGER PRIMARY KEY)")
        conn.exec_driver_sql("INSERT INTO orders VALUES (661)")
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()
        assert conn.exec_driver_sql("SELECT id FROM orders").scalar() == 661
        assert {fk["referred_table"] for fk in sa.inspect(conn).get_foreign_keys("workshop_internal_activities")} == {"users"}
        with pytest.raises(sa.exc.IntegrityError), conn.begin_nested():
            conn.exec_driver_sql(
                "INSERT INTO workshop_internal_activities "
                "(category,activity_type,title,instructions,status,elapsed_ms,created_at,revision) "
                "VALUES ('handling','unloading','Fictif','','IN_PROGRESS',0,now(),1)"
            )
        with Operations.context(MigrationContext.configure(conn)):
            migration.downgrade()
        assert conn.exec_driver_sql("SELECT id FROM orders").scalar() == 661
    engine.dispose()
