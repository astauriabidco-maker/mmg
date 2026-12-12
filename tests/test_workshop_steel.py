import importlib.util
import os
from pathlib import Path

import fitz
import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from backend import models, schemas
from backend.core.security import get_current_user
from backend.database import get_db
from backend.routers import v2_workshop, v2_workshop_imports
from backend.routers.workshop_kiosk import operator_workshops, Workshop
from backend.services.workshop_pdf_import import parse_workshop_pdf
from test_workshop_execution import db, payload, reject, create  # noqa: F401
from test_workshop_pdf_import import pdf_bytes

STEEL_PDF = """Devis : MMG99000001-REC-ACIER
Client : CLIENT FICTIF ATELIER
Position : A1 Quantite : 2
Materiau : Acier
Article : Cadre fixe de recette
Largeur : 900 mm
Hauteur : 1100 mm
Systeme : Gamme de recette
Couleur : RAL 7016
"""


def pilot_pdf():
    with fitz.open() as document:
        page = document.new_page(width=595, height=842)
        page.insert_text((40, 48), "DOCUMENT FICTIF - RECETTE TESTBED - NE PAS FABRIQUER", fontsize=10)
        page.insert_text((40, 83), STEEL_PDF, fontsize=11)
        page.draw_rect(fitz.Rect(65, 212, 188, 360), width=2)
        page.draw_rect(fitz.Rect(71, 218, 182, 354), width=0.8)
        return document.tobytes()


def test_explicit_steel_on_position_does_not_change_other_materials():
    positions = parse_workshop_pdf(pdf_bytes(
        "Position : P1 Quantite : 1\nFenetre PVC avec renfort acier\n900 x 1100 mm\n"
        "Position : A1 Quantite : 1\nMatiere : Acier\nPorte 920 x 2000 mm\n"
        "Position : M1 Quantite : 1\nCadre 950 x 1200 mm\n"
    ))["positions"]
    assert [position["material"] for position in positions] == ["PVC", "ACIER", None]
    assert parse_workshop_pdf(pilot_pdf())["positions"][0]["material"] == "ACIER"


def test_steel_requires_its_own_workshop_route(db):
    data = payload()
    data["positions"][0]["material"] = "ACIER"
    reject(db, lambda: create(db, data), 422)
    assert db.query(models.Order).count() == 0
    assert "ACIER" not in schemas.OrderCreate.model_json_schema()["properties"]["material"]["enum"]


def test_steel_pdf_flows_from_bureau_to_chief_and_operator(db, monkeypatch, tmp_path):
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "source-private"))
    stations = [
        models.Station(code="ACIER_DEBIT", display_name="Débit ACIER", material="ACIER", order_index=10),
        models.Station(code="ACIER_ASSEMBLAGE", display_name="Assemblage / soudure ACIER", material="ACIER", order_index=20),
        models.Station(code="ACIER_CONTROLE", display_name="Contrôle ACIER", material="ACIER", order_index=30),
    ]
    db.add_all(stations)
    operator = db.query(models.User).filter_by(username="alice").one()
    operator.stations = stations
    chief_role = models.Role(name="WORKSHOP_LEAD", permissions=[
        models.Permission(code=code) for code in ("planning:assign", "planning:unblock")
    ])
    view_permission = db.query(models.Permission).filter_by(code="PROD_VIEW").one()
    chief_role.permissions.append(view_permission)
    db.add(models.User(username="chef-recette", role=chief_role.name, is_active=True))
    db.add(chief_role)
    db.commit()

    app = FastAPI()
    app.include_router(v2_workshop.router)
    app.include_router(v2_workshop_imports.router)
    app.dependency_overrides[get_db] = lambda: db

    def identity(request: Request):
        return {"sub": request.headers["x-actor"]}

    app.dependency_overrides[get_current_user] = identity
    client = TestClient(app)
    office = {"x-actor": "bureau"}
    chief = {"x-actor": "chef-recette"}
    worker = {"x-actor": "alice"}
    def success(response, status=200):
        assert response.status_code == status, response.text
        return response.json()

    preview = success(client.post("/v2/workshop-imports/preview", headers=office, files={
        "file": ("dossier-fictif-acier.pdf", pilot_pdf(), "application/pdf"),
    }))
    position = preview["positions"][0]
    assert position["material"] == "ACIER"
    draft = success(client.post("/v2/workshop-imports/confirm", headers=office, json={
        "reference": preview["reference"],
        "client_name": preview["client_name"],
        "source_id": preview["source_id"],
        "positions": [position],
    }), 201)
    order_path = f"/v2/workshop/orders/{draft['id']}"
    assert success(client.get("/v2/workshop/tasks", headers=worker)) == []
    reason = {"reference": position["reference"], "opening": "Cadre fixe, vue de face",
        "technical_document": "Plan de recette page 1", "atelier_crop": {"left": 0, "top": 0, "right": 0, "bottom": 0}}
    payload_transmit = {"expected_revision": draft["revision"], "review": {"positions": [reason]}, "authorized_and_visuals_checked": True}
    released = success(client.post(order_path + "/bureau-transmit", headers=office, json=payload_transmit))
    plan_body = {"assigned_to": "alice", "expected_revision": released["revision"], "material": "ACIER"}
    plan = success(client.post(order_path + "/assignment-preview", headers=chief, json=plan_body))
    assert [row["station"] for row in plan["rows"]] == [station.code for station in stations]
    assert plan["can_assign"] and len(plan["free_task_ids"]) == 3
    success(client.patch(order_path + "/assign", headers=chief, json=plan_body))
    assigned = success(client.get("/v2/workshop/tasks", headers=worker))
    assert len(assigned) == 3 and {task["material"] for task in assigned} == {"ACIER"}
    assert operator_workshops(operator) == {Workshop.ACIER}
    ids = {task["station"]: task["id"] for task in assigned}
    first = f"/v2/workshop/tasks/{ids['ACIER_DEBIT']}"
    next_task = f"/v2/workshop/tasks/{ids['ACIER_ASSEMBLAGE']}"
    final_task = f"/v2/workshop/tasks/{ids['ACIER_CONTROLE']}"

    assert client.post(next_task + "/start", headers=worker, json={"request_id": "early-start"}).status_code == 409
    success(client.post(first + "/start", headers=worker, json={"request_id": "start-debit"}))
    assert success(client.post(first + "/issue", headers=worker, json={
        "request_id": "issue-debit", "reason": "Écart fictif pendant la recette",
    }))["status"] == "ISSUE"
    assert client.post(first + "/unblock", headers=worker, json={
        "request_id": "operator-denied", "reason": "Tentative",
    }).status_code == 403
    assert success(client.post(first + "/unblock", headers=chief, json={
        "request_id": "chief-unblock", "reason": "Contrôle de recette effectué",
    }))["status"] == "PAUSED"
    success(client.post(first + "/start", headers=worker, json={"request_id": "restart-debit"}))
    for index, route in enumerate((first, next_task, final_task)):
        if index:
            success(client.post(route + "/start", headers=worker, json={"request_id": f"start-{index}"}))
        report = {"request_id": f"steel-complete-{index}", "quantity": 2}
        completion = success(client.post(route + "/complete", headers=worker, json=report))
        assert completion["completed_quantity"] == 2
        assert success(client.post(route + "/complete", headers=worker, json=report)) == completion
    final_order = success(client.get(order_path, headers=chief))
    assert final_order["status"] == "DONE"


def test_order_material_enum_upgrade_is_additive_on_postgres():
    host = os.environ.get("MMG_STEEL_PG_HOST")
    if not host:
        pytest.skip("PostgreSQL éphémère non fourni pour la migration ACIER")
    engine = sa.create_engine(sa.URL.create("postgresql+psycopg2", database="postgres",
        query={"host": host, "port": "55472"}))
    filename = Path(__file__).resolve().parents[1] / "backend/alembic/versions/n3d7e1f5a809_allow_steel_workshop_orders.py"
    spec = importlib.util.spec_from_file_location("workshop_steel_migration", filename)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE SCHEMA recipe_steel")
        conn.exec_driver_sql("SET LOCAL search_path TO recipe_steel")
        conn.exec_driver_sql("CREATE TYPE materialtype AS ENUM ('PVC', 'ALU', 'UNKNOWN')")
        conn.exec_driver_sql("CREATE TABLE orders (id int PRIMARY KEY, material materialtype)")
        conn.exec_driver_sql("INSERT INTO orders VALUES (1, 'PVC')")
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()
    with engine.begin() as conn:
        conn.exec_driver_sql("SET LOCAL search_path TO recipe_steel")
        conn.exec_driver_sql("INSERT INTO orders VALUES (2, 'ACIER')")
        assert conn.exec_driver_sql("SELECT id, material::text FROM orders ORDER BY id").all() == [(1, "PVC"), (2, "ACIER")]
        with Operations.context(MigrationContext.configure(conn)), pytest.raises(RuntimeError, match="relire les dossiers ACIER"):
            migration.downgrade()
    engine.dispose()
