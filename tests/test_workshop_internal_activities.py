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
from backend.core import security
from backend.core.security import get_current_user, get_internal_activity_user
from backend.database import get_db
from backend.main import login_for_access_token
from backend.routers import v2_config, v2_stock, v2_workshop, workshop_internal_activities, workshop_kiosk
from backend.services import workshop_internal_activities as activity
from test_workshop_execution import ALICE, action, assign, create, db, payload, reject, released  # noqa: F401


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
    app.dependency_overrides[get_internal_activity_user] = identity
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
    assert catalog.status_code == 200 and len(catalog.json()["categories"]) == 9
    handling = next(item for item in catalog.json()["categories"] if item["code"] == "handling")
    assert {"loading", "unloading"} < {item["code"] for item in handling["types"]}
    assert client.get(PATH + "/catalog", headers=WORKER).status_code == 403
    assert client.get(PATH + "?mine=false", headers=WORKER).status_code == 403
    send(client, "POST", "", OFFICE, {**CREATE, "activity_type": "maintenance"}, expected=422)
    send(client, "POST", "", OFFICE, {**CREATE, "order_id": 661}, expected=422)

    worker_id = db.query(m.User).filter_by(username="alice").one().id
    assert worker_id in {user["id"] for user in client.get("/workshop-kiosk/operators?workshop=AUTRES").json()}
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
    assert worker_id in {user["id"] for user in client.get("/workshop-kiosk/operators?workshop=AUTRES").json()}
    assert client.patch(access_route, headers=OFFICE, json={"is_active": False}).status_code == 200
    assert db.query(m.WorkshopInternalActivityEvent).count() == 9
    for model in (m.WorkshopBatch, m.Order, m.Planning, m.ProductionLog):
        assert db.query(model).count() == 0


def test_vehicle_maintenance_is_an_internal_activity_of_autres(client, db):
    catalog = client.get(PATH + "/catalog?workshop=AUTRES", headers=OFFICE).json()
    vehicles = next(category for category in catalog["categories"] if category["code"] == "vehicles")
    assert vehicles["label"] == "Entretien et réparations des véhicules"
    assert {item["code"] for item in vehicles["types"]} == {"maintenance", "repair", "tyres", "roadworthiness", "garage"}
    pliage = client.get(PATH + "/catalog?workshop=PLIAGE", headers=OFFICE).json()
    assert all(category["code"] != "vehicles" for category in pliage["categories"])

    task = assigned(client, db, category="vehicles", activity_type="repair", title="Panne fictive · utilitaire de recette")
    assert task["category_label"] == vehicles["label"]
    assert task["type_label"] == "Réparation ou dépannage"
    assert client.get(PATH + "?mine=true&workshop=AUTRES", headers=WORKER).json() == [task]

    route = f"/{task['id']}"
    started = send(client, "POST", route + "/start", WORKER, {"revision": task["revision"]})
    completed = send(client, "POST", route + "/complete", WORKER, {"revision": started["revision"]})
    assert completed["status"] == "COMPLETED"
    assert db.query(m.Order).count() == 0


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


def test_pliage_lead_can_manage_only_pliage_for_qualified_operators(db):
    app = FastAPI()
    for router in (v2_config.router, v2_stock.router, v2_workshop.router,
                   workshop_internal_activities.router, workshop_kiosk.router):
        app.include_router(router)
    app.add_api_route("/token", login_for_access_token, methods=["POST"])
    app.dependency_overrides[get_db] = lambda: db
    api = TestClient(app)

    def bearer(username, role):
        return {"Authorization": "Bearer " + security.create_access_token({"sub": username, "role": role})}

    admin = bearer("bureau", "ADMIN")
    worker = bearer("alice", "OPERATOR")
    station = m.Station(code=security.PLIAGE_STATION_CODE, display_name="Pliage", material="AUTRES", order_index=10)
    db.add_all([station, m.Role(name=security.PLIAGE_LEAD_ROLE),
                m.Station(code=security.PLIAGE_CUTTING_STATION_CODE, display_name="Coupe", material="AUTRES", order_index=5)])
    alice = db.query(m.User).filter_by(username="alice").one()
    bob = db.query(m.User).filter_by(username="bob").one()
    alice.stations.append(station)
    db.commit()

    account = {"username": "momo-recette", "first_name": "MOMO", "role": security.PLIAGE_LEAD_ROLE,
               "access_mode": "EMAIL", "pin": "recette-synthetique", "send_invite": False,
               "station_codes": [security.PLIAGE_STATION_CODE]}
    for extra in ({"station_codes": ["PVC_DEBIT"]}, {"access_mode": "PIN", "pin": "4321"},
                  {"additional_roles": ["OPERATOR"]}):
        assert api.post("/v2/config/users", headers=admin, json={**account, **extra}).status_code == 400
        db.rollback()
    create_lead = api.post("/v2/config/users", headers=admin, json=account)
    assert create_lead.status_code == 200, create_lead.text
    lead_id = create_lead.json()["user"]["id"]
    login = api.post("/token", data={"username": account["username"], "password": account["pin"]})
    assert login.status_code == 200, login.text
    assert login.json()["permissions"] == []
    assert login.json()["stations"] == [security.PLIAGE_STATION_CODE]
    lead = {"Authorization": "Bearer " + login.json()["access_token"]}
    for guarded in ("/v2/workshop/orders", "/v2/stock/products", "/v2/config/users"):
        assert api.get(guarded, headers=lead).status_code == 403
    assert api.get("/v2/config/users", headers=bearer(account["username"], "ADMIN")).status_code == 401
    assert api.put(f"/v2/config/users/{lead_id}", headers=admin,
                   json={"station_codes": [security.PLIAGE_STATION_CODE, "PVC_DEBIT"]}).status_code == 400
    db.rollback()
    assert api.put(f"/v2/config/users/{alice.id}", headers=admin,
                   json={"additional_roles": [security.PLIAGE_LEAD_ROLE]}).status_code == 400
    db.rollback()
    assert "MOMO" not in {record["display_name"] for record in
                          api.get("/workshop-kiosk/operators?workshop=AUTRES").json()}

    result = api.get(PATH + "/catalog", headers=lead)
    assert result.status_code == 200
    assert [category["code"] for category in result.json()["categories"]] == ["folding"]
    assert [item["id"] for item in result.json()["operators"]] == [alice.id]
    handling = send(api, "POST", "", admin, CREATE, expected=201)
    send(api, "POST", "", lead, CREATE, expected=403)
    cutting_request = {**CREATE, "category": "folding", "activity_type": "cutting"}
    send(api, "POST", "", lead, cutting_request, expected=403)
    assert [option["code"] for option in result.json()["categories"][0]["types"]] == ["folding"]
    send(api, "PATCH", f"/{handling['id']}/assignment", lead,
         {"revision": handling["revision"], "operator_id": alice.id}, expected=404)

    folding = send(api, "POST", "", lead,
                   {**CREATE, "category": "folding", "activity_type": "folding", "title": "Lot de pliage fictif"},
                   expected=201)
    route = f"/{folding['id']}"
    send(api, "PATCH", route + "/assignment", lead, {"revision": folding["revision"], "operator_id": bob.id}, expected=422)
    assigned_folding = send(api, "PATCH", route + "/assignment", lead,
                            {"revision": folding["revision"], "operator_id": alice.id})
    assert api.get(PATH + "?mine=false", headers=lead).json() == [assigned_folding]
    assert len(api.get(PATH + "?mine=false", headers=admin).json()) == 2
    assert api.get(PATH + "?mine=false&workshop=PLIAGE", headers=admin).json() == [assigned_folding]
    assert api.get(PATH + "?mine=false&workshop=AUTRES", headers=admin).json() == [handling]
    assert [row["code"] for row in api.get(PATH + "/catalog?workshop=PLIAGE", headers=admin).json()["categories"]] == ["folding"]
    assert "folding" not in {row["code"] for row in api.get(PATH + "/catalog?workshop=AUTRES", headers=admin).json()["categories"]}
    assert api.get(PATH + "?mine=false&workshop=AUTRES", headers=lead).json() == []
    send(api, "POST", route + "/start", lead, {"revision": assigned_folding["revision"]}, expected=403)
    started = send(api, "POST", route + "/start", worker, {"revision": assigned_folding["revision"]})
    blocked = send(api, "POST", route + "/block", worker, {"revision": started["revision"], "reason": "Outil absent"})
    assert send(api, "POST", route + "/unblock", lead,
                {"revision": blocked["revision"], "reason": "Outil en place"})["status"] == "PAUSED"

    access_route = f"/v2/config/users/{lead_id}/operator-access"
    assert api.patch(access_route, headers=admin, json={"is_active": False}).status_code == 200
    assert api.get(PATH + "?mine=false", headers=lead).status_code == 401
    assert api.patch(access_route, headers=admin, json={"is_active": True}).status_code == 200
    db.get(m.User, lead_id).stations = []
    db.commit()
    assert api.get(PATH + "?mine=false", headers=lead).status_code == 403


def test_pvc_pliage_lead_sees_only_pvc_positions_and_can_assign(db):
    app = FastAPI()
    for router in (v2_config.router, v2_stock.router, v2_workshop.router, workshop_internal_activities.router):
        app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    api = TestClient(app)

    def bearer(username, role):
        return {"Authorization": "Bearer " + security.create_access_token({"sub": username, "role": role})}

    admin = bearer("bureau", "ADMIN")
    db.add_all([
        m.Role(name=security.PVC_PLIAGE_LEAD_ROLE),
        m.Station(code=security.PLIAGE_STATION_CODE, display_name="Pliage", material="AUTRES", order_index=10),
    ])
    db.commit()
    account = {"username": "momo-recette", "first_name": "MOMO", "role": security.PVC_PLIAGE_LEAD_ROLE,
               "access_mode": "EMAIL", "pin": "recette-synthetique", "send_invite": False,
               "station_codes": [security.PLIAGE_STATION_CODE]}
    response = api.post("/v2/config/users", headers=admin, json=account)
    assert response.status_code == 200, response.text
    lead = bearer(account["username"], account["role"])

    pvc = payload()["positions"][0]
    alu = {**pvc, "reference": "ALU réservé", "material": "ALU"}
    mixed = released(db, payload(source_id="mixed", reference="RECETTE-MIXTE", positions=[pvc, alu]))
    other = released(db, payload(source_id="alu", reference="RECETTE-ALU", positions=[alu]))
    create(db, payload(source_id="draft", reference="RECETTE-PVC-BROUILLON"))
    db.commit()
    pvc_id = next(item for item in mixed["positions"] if item["material"] == "PVC")["id"]
    alu_id = next(item for item in mixed["positions"] if item["material"] == "ALU")["id"]
    pvc_task = db.query(m.Planning).filter_by(order_id=pvc_id, station="PVC_DEBIT").one()
    alu_task = db.query(m.Planning).filter_by(order_id=alu_id, station="ALU_DEBIT").one()

    orders = api.get("/v2/workshop/orders", headers=lead)
    assert orders.status_code == 200, orders.text
    assert [entry["reference"] for entry in orders.json()] == ["RECETTE-MIXTE"]
    assert [position["id"] for position in orders.json()[0]["positions"]] == [pvc_id]
    assert "client_name" not in orders.json()[0]
    resources = api.get("/v2/workshop/resources", headers=lead).json()
    assert resources["pvc_responsibles"] == ["MOMO"]
    assert {u["username"] for u in resources["operators"]} == {"alice", "bob"}
    assert all(station["material"] == "PVC" for station in resources["stations"])
    assert api.get("/v2/workshop/resources", headers=admin).json()["pvc_responsibles"] == ["MOMO"]
    for forbidden in ("/v2/stock/products", "/v2/workshop/orders?bureau=true", "/v2/workshop/tasks",
                      f"/v2/workshop/orders/{other['id']}"):
        assert api.get(forbidden, headers=lead).status_code == 403
    assert api.get(f"/v2/workshop/positions/{alu_id}/visual", headers=lead).status_code == 404

    catalog = api.get(PATH + "/catalog", headers=lead).json()
    assert [category["code"] for category in catalog["categories"]] == ["folding"]
    send(api, "POST", "", lead, CREATE, expected=403)
    send(api, "POST", "", lead,
         {**CREATE, "category": "folding", "activity_type": "folding", "title": "Lot de pliage fictif"}, expected=201)

    revision = orders.json()[0]["revision"]
    assignment = {"assigned_to": "alice", "expected_revision": revision, "material": "PVC"}
    preview = f"/v2/workshop/orders/{mixed['id']}/assignment-preview"
    assert api.post(preview, headers=lead, json={**assignment, "material": "ALL"}).status_code == 403
    assert api.post(f"/v2/workshop/orders/{other['id']}/assignment-preview", headers=lead,
                    json=assignment).status_code == 404
    assert api.patch(f"/v2/workshop/tasks/{alu_task.id}/assign", headers=lead, json={"assigned_to": "alu"}).status_code == 404
    assert api.patch(f"/v2/workshop/positions/{alu_id}/assign", headers=lead,
                     json={"assigned_to": "alu", "expected_revision": revision}).status_code == 404
    lot = {"task_ids": [alu_task.id], "assigned_to": "alu", "station": "ALU_DEBIT", "expected_revision": revision}
    assert api.post(f"/v2/workshop/orders/{mixed['id']}/station-assignment-preview", headers=lead, json=lot).status_code == 403
    positive_plan = api.post(preview, headers=lead, json=assignment)
    assert positive_plan.status_code == 200 and positive_plan.json()["can_assign"], positive_plan.text
    assert {row["material"] for row in positive_plan.json()["rows"]} == {"PVC"}
    pvc_lot = {**lot, "task_ids": [pvc_task.id], "assigned_to": "alice", "station": "PVC_DEBIT"}
    assert api.post(f"/v2/workshop/orders/{mixed['id']}/station-assignment-preview", headers=lead,
                    json=pvc_lot).status_code == 200
    ok = api.patch(f"/v2/workshop/tasks/{pvc_task.id}/assign", headers=lead, json={"assigned_to": "alice"})
    assert ok.status_code == 200, ok.text
    assert ok.json()["assigned_to"] == "alice"
    assert db.get(m.Planning, alu_task.id).assigned_to is None


def test_single_account_assigns_and_runs_own_pvc_and_folding_tasks(db):
    app = FastAPI()
    for router in (v2_config.router, v2_stock.router, v2_workshop.router,
                   workshop_internal_activities.router, workshop_kiosk.router):
        app.include_router(router)
    app.add_api_route("/token", login_for_access_token, methods=["POST"])
    app.dependency_overrides[get_db] = lambda: db
    api = TestClient(app, client=("single-workshop-account-test", 54321))

    def bearer(token):
        return {"Authorization": f"Bearer {token}"}

    admin = bearer(security.create_access_token({"sub": "bureau", "role": "ADMIN"}))
    worker = bearer(security.create_access_token({"sub": "alice", "role": "OPERATOR"}))
    station = m.Station(code=security.PLIAGE_STATION_CODE, display_name="Pliage", material="AUTRES", order_index=10)
    db.add_all([station, m.Role(name=security.PVC_PLIAGE_LEAD_ROLE)])
    db.commit()

    username = "recette-chef-operateur"
    password = "mot-de-passe-de-recette-uniquement"
    pin = "4891"
    result = api.post("/v2/config/users", headers=admin, json={
        "username": username, "first_name": "MOMO", "role": security.PVC_PLIAGE_LEAD_ROLE,
        "access_mode": "EMAIL", "pin": password, "send_invite": False,
        "station_codes": [security.PLIAGE_STATION_CODE],
    })
    assert result.status_code == 200, result.text
    user_id = result.json()["user"]["id"]
    access_route = f"/v2/config/users/{user_id}/supervisor-operator-access"
    configure = {"operator_pin": pin, "pvc_station_codes": ["PVC_DEBIT"]}
    assert api.patch(access_route, headers=worker, json=configure).status_code == 403
    assert api.patch(access_route, headers=admin, json={**configure, "pvc_station_codes": ["ALU_DEBIT"]}).status_code == 422

    configured = api.patch(access_route, headers=admin, json=configure)
    assert configured.status_code == 200, configured.text
    assert configured.json()["workshop_operator_enabled"] is True
    assert "workshop_operator_pin_hash" not in configured.json()
    assert {item["code"] for item in configured.json()["stations"]} == {"PVC_DEBIT", station.code}
    enable_cutting = {"pvc_station_codes": ["PVC_DEBIT"], "pliage_cutting": True}
    assert api.patch(access_route, headers=worker, json=enable_cutting).status_code == 403
    assert api.patch(access_route, headers=admin, json=enable_cutting).status_code == 422
    db.add(m.Station(code=security.PLIAGE_CUTTING_STATION_CODE, display_name="Coupe", material="AUTRES", order_index=5))
    db.commit()
    with_cutting = api.patch(access_route, headers=admin, json=enable_cutting)
    assert with_cutting.status_code == 200, with_cutting.text
    assert {item["code"] for item in with_cutting.json()["stations"]} == {"PVC_DEBIT", station.code, security.PLIAGE_CUTTING_STATION_CODE}
    legacy_update = api.patch(access_route, headers=admin, json={"pvc_station_codes": ["PVC_DEBIT"]})
    assert {item["code"] for item in legacy_update.json()["stations"]} == {"PVC_DEBIT", station.code, security.PLIAGE_CUTTING_STATION_CODE}
    for shop in ("PVC", "PLIAGE", "AUTRES"):
        assert {"id": user_id, "display_name": "MOMO"} in api.get(f"/workshop-kiosk/operators?workshop={shop}").json()
    for shop in ("ALU",):
        assert all(item["id"] != user_id for item in api.get(f"/workshop-kiosk/operators?workshop={shop}").json())

    assert api.post("/token", data={"username": username, "password": pin}).status_code == 400
    assert api.post("/workshop-kiosk/token", json={"pin": pin}).status_code == 401
    session = api.post("/workshop-kiosk/token", json={"operator_id": user_id, "pin": pin})
    assert session.status_code == 200, session.text
    assert session.json()["username"] == username
    operator = bearer(session.json()["access_token"])
    password_login = api.post("/token", data={"username": username, "password": password})
    assert password_login.status_code == 200, password_login.text
    assert password_login.json()["workshop_operator_enabled"] is True
    assert password_login.json()["permissions"] == []
    chief = bearer(password_login.json()["access_token"])
    assert session.json()["workshop_assignment"] is True
    legacy_session = bearer(security.create_access_token(
        {"sub": username, "role": security.PVC_PLIAGE_LEAD_ROLE, "kiosk": True},
        credential_hash=db.get(m.User, user_id).workshop_operator_pin_hash,
    ))
    for url in ("/v2/workshop/orders", "/v2/workshop/resources", PATH + "/catalog", PATH + "?mine=false"):
        assert api.get(url, headers=legacy_session).status_code == 403
        assert api.get(url, headers=operator).status_code == 200
    assert api.get("/v2/workshop/orders?bureau=true", headers=operator).status_code == 403
    assert api.get("/v2/stock/products", headers=operator).status_code == 403
    assert api.get("/v2/config/users", headers=operator).status_code == 403

    positions = [payload()["positions"][0], {**payload()["positions"][0], "reference": "P2"}]
    order = released(db, payload(source_id="single-chief-operator", positions=positions))
    target, other = (position["operations"][0]["id"] for position in order["positions"])
    self_assignment = f"/v2/workshop/tasks/{target}/assign"
    assert api.patch(self_assignment, headers=legacy_session, json={"assigned_to": username}).status_code == 403
    assigned = api.patch(self_assignment, headers=operator, json={"assigned_to": username})
    assert assigned.status_code == 200 and assigned.json()["assigned_to"] == username, assigned.text
    assert api.patch(f"/v2/workshop/tasks/{other}/assign", headers=chief, json={"assigned_to": "alice"}).status_code == 200
    for headers in (chief, operator):
        assert [row["id"] for row in api.get("/v2/workshop/tasks?mine=false", headers=headers).json()] == [target]
    assert api.post(f"/v2/workshop/tasks/{other}/start", headers=operator, json={"request_id": "other-start"}).status_code == 403

    started = api.post(f"/v2/workshop/tasks/{target}/start", headers=operator, json={"request_id": "self-start"})
    assert started.status_code == 200 and started.json()["active_operator"] == username, started.text
    assert api.patch(access_route, headers=admin, json={}).status_code == 409
    completed = api.post(f"/v2/workshop/tasks/{target}/complete", headers=operator,
                         json={"request_id": "self-complete", "quantity": 3})
    assert completed.status_code == 200 and completed.json()["completed_quantity"] == 3, completed.text

    folding = send(api, "POST", "", operator, {**CREATE, "category": "folding", "activity_type": "folding",
                                          "title": "Pliage synthétique"}, expected=201)
    route = f"/{folding['id']}"
    send(api, "PATCH", route + "/assignment", legacy_session, {"revision": folding["revision"], "operator_id": user_id}, expected=403)
    assigned_folding = send(api, "PATCH", route + "/assignment", operator, {"revision": folding["revision"], "operator_id": user_id})
    assert api.get(PATH, headers=operator).json() == [assigned_folding]
    assert api.get(PATH + "?workshop=PLIAGE", headers=operator).json() == [assigned_folding]
    assert api.get(PATH + "?workshop=AUTRES", headers=operator).json() == []
    assert any(item["id"] == user_id for item in api.get("/workshop-kiosk/operators?workshop=PLIAGE").json())
    assert any(item["id"] == user_id for item in api.get("/workshop-kiosk/operators?workshop=AUTRES").json())
    remove = route + "/unassign"
    request = {"revision": assigned_folding["revision"]}
    send(api, "POST", remove, legacy_session, request, expected=403)
    send(api, "POST", remove, worker, request, expected=403)
    send(api, "POST", remove, operator, {"revision": 1}, expected=409)
    key = str(uuid4())
    freed = send(api, "POST", remove, operator, request, request_id=key)
    assert freed["assignee_id"] is None and freed["assignee"] is None
    assert freed["status"] == "PENDING" and freed["elapsed_seconds"] == 0
    assert freed["revision"] == assigned_folding["revision"] + 1
    assert api.get(PATH + "?workshop=PLIAGE", headers=operator).json() == []
    assert send(api, "POST", remove, operator, request, request_id=key) == freed
    send(api, "POST", remove, operator, {"revision": freed["revision"]}, expected=409)
    assigned_folding = send(api, "PATCH", route + "/assignment", operator,
                            {"revision": freed["revision"], "operator_id": user_id})
    running = send(api, "POST", route + "/start", operator, {"revision": assigned_folding["revision"]})
    send(api, "POST", remove, operator, {"revision": running["revision"]}, expected=409)
    assert running["status"] == "IN_PROGRESS" and running["assignee_id"] == user_id
    assert api.patch(access_route, headers=admin, json={}).status_code == 409
    finished = send(api, "POST", route + "/complete", operator, {"revision": running["revision"]})
    assert finished["status"] == "COMPLETED"
    assert db.query(m.User).filter_by(username=username).count() == 1

    assert api.patch(access_route, headers=admin, json={}).status_code == 200
    assert api.get("/v2/workshop/tasks", headers=operator).status_code == 401
    assert api.get("/v2/workshop/orders", headers=operator).status_code == 401
    assert api.get("/v2/workshop/orders", headers=chief).status_code == 200
    assert api.get("/v2/workshop/tasks", headers=chief).status_code == 403


def test_unassign_does_not_change_autres(client, db):
    item = assigned(client, db)
    send(client, "POST", f"/{item['id']}/unassign", OFFICE, {"revision": item["revision"]}, expected=403)
    assert client.get(PATH + "?mine=true&workshop=AUTRES", headers=WORKER).json() == [item]


def test_pliage_cutting_is_a_separate_station_and_uses_its_own_eligibility(client, db):
    cutting = m.Station(code=security.PLIAGE_CUTTING_STATION_CODE, display_name="Coupe", material="AUTRES", order_index=5)
    folding = m.Station(code=security.PLIAGE_STATION_CODE, display_name="Pliage", material="AUTRES", order_index=10)
    db.add_all([cutting, folding])
    alice = db.query(m.User).filter_by(username="alice").one()
    bob = db.query(m.User).filter_by(username="bob").one()
    alice.stations.append(cutting)
    bob.stations.append(folding)
    db.commit()

    catalog = client.get(PATH + "/catalog?workshop=PLIAGE", headers=OFFICE).json()
    assert catalog["categories"] == [{"code": "folding", "label": "PLIAGE", "types": [
        {"code": "cutting", "label": "Coupe"}, {"code": "folding", "label": "Pliage"},
    ]}]
    assert not any(c["code"] == "folding" for c in client.get(PATH + "/catalog?workshop=AUTRES", headers=OFFICE).json()["categories"])
    roster = client.get("/workshop-kiosk/operators?workshop=PLIAGE").json()
    assert {row["id"] for row in roster} == {alice.id, bob.id}
    assert alice.id in {row["id"] for row in client.get("/workshop-kiosk/operators?workshop=AUTRES").json()}

    item = send(client, "POST", "", OFFICE, {
        **CREATE, "category": "folding", "activity_type": "cutting", "title": "Coupe de recette",
    }, expected=201)
    assert (item["station_code"], item["station_label"]) == (cutting.code, "Coupe")
    route = f"/{item['id']}"
    send(client, "PATCH", route + "/assignment", OFFICE, {"operator_id": bob.id, "revision": 1}, expected=422)
    assigned_item = send(client, "PATCH", route + "/assignment", OFFICE, {"operator_id": alice.id, "revision": 1})
    assert client.get(PATH + "?mine=true&workshop=AUTRES", headers=WORKER).json() == []
    assert client.get(PATH + "?mine=true&workshop=PLIAGE", headers=WORKER).json() == [assigned_item]
    freed = send(client, "POST", route + "/unassign", OFFICE, {"revision": assigned_item["revision"]})
    assert freed["assignee_id"] is None and freed["station_code"] == cutting.code
    assert client.get(PATH + "?mine=true&workshop=PLIAGE", headers=WORKER).json() == []
    assigned_item = send(client, "PATCH", route + "/assignment", OFFICE,
                         {"operator_id": alice.id, "revision": freed["revision"]})
    started = send(client, "POST", route + "/start", WORKER, {"revision": assigned_item["revision"]})
    completed = send(client, "POST", route + "/complete", WORKER, {"revision": started["revision"]})
    assert completed["status"] == "COMPLETED"


def check_personal_autres(api, admin, pairs):
    from uuid import uuid4
    path = "/v2/workshop/internal-activities"
    for uid, headers in pairs:
        roster = api.get(path + "/catalog?workshop=AUTRES", headers=admin).json()["operators"]
        assert any(row["id"] == uid and not row["pliage_only"] for row in roster)
        body = {"category":"handling", "activity_type":"unloading", "title":"Test interne", "request_id":str(uuid4())}
        assert api.post(path, headers=headers, json=body).status_code == 403
        job = api.post(path, headers=admin, json=body).json()
        uri = path + "/" + str(job["id"])
        assign = {"operator_id":uid, "request_id":str(uuid4()), "revision":1}
        assert api.patch(uri + "/assignment", headers=headers, json=assign).status_code in (403,404)
        assert api.patch(uri + "/assignment", headers=admin, json=assign).status_code == 200
        team = api.get(path+"?mine=false&workshop=AUTRES", headers=headers)
        assert team.status_code == 403 or (team.status_code == 200 and team.json() == [])
        for other_uid, other_headers in pairs:
            if other_uid != uid:
                assert api.post(uri+"/start", headers=other_headers, json={"request_id":str(uuid4()), "revision":2}).status_code in (403,404)
        assert [r["id"] for r in api.get(path+"?mine=true&workshop=AUTRES", headers=headers).json()] == [job["id"]]
        for rev, action in enumerate(("start","block"), 2):
            assert api.post(uri+"/"+action, headers=headers, json={"request_id":str(uuid4()),"reason":"Contrôle", "revision":rev}).status_code == 200
        unblock = {"request_id":str(uuid4()),"reason":"Contrôle", "revision":4}
        assert api.post(uri+"/unblock", headers=headers, json=unblock).status_code in (403,404)
        assert api.post(uri+"/unblock", headers=admin, json=unblock).status_code == 200
        for rev, action in enumerate(("start","complete"), 5):
            assert api.post(uri+"/"+action, headers=headers, json={"request_id":str(uuid4()),"revision":rev}).status_code == 200

