"""Restricted Chef ALU on the production-workshop API with a fictitious in-memory database."""
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import models as m
from backend.core import security
from backend.database import get_db
from backend.routers import v2_config, v2_stock, v2_workshop, workshop_internal_activities, workshop_kiosk
from test_workshop_execution import create, db, payload, released  # noqa: F401


def test_alu_supervisor_can_assign_only_within_alu(db):
    app = FastAPI()
    for module in (v2_config, v2_stock, v2_workshop, workshop_internal_activities, workshop_kiosk):
        app.include_router(module.router)
    app.dependency_overrides[get_db] = lambda: db
    api = TestClient(app)
    admin = {"Authorization": "Bearer " + security.create_access_token({"sub": "bureau", "role": "ADMIN"})}
    db.add(m.Role(name=security.ALU_LEAD_ROLE))
    station = db.query(m.Station).filter_by(code="ALU_DEBIT").one()
    db.add_all([m.User(username=name, role="OPERATOR", is_active=True, stations=[station], pin_hash="synthetic")
                for name in ("sanathan", "yannick")])
    db.commit()

    account = {"username": "karan-recette", "first_name": "KARAN Recette", "role": security.ALU_LEAD_ROLE,
               "access_mode": "PIN", "pin": "4821", "send_invite": False, "station_codes": ["ALU_DEBIT"]}
    for invalid in ({"station_codes": ["ALU_DEBIT", "PVC_DEBIT"]}, {"additional_roles": ["OPERATOR"]},
                    {"access_mode": "EMAIL", "pin": "synthetic-password"}):
        response = api.post("/v2/config/users", headers=admin, json={**account, **invalid})
        assert response.status_code == 400
    result = api.post("/v2/config/users", headers=admin, json=account)
    assert result.status_code == 200
    user_id = result.json()["user"]["id"]

    for workshop in ("ALU", "PVC", "ACIER", "VOLET_ROULANT", "PLIAGE", "AUTRES"):
        users = api.get("/workshop-kiosk/operators", params={"workshop": workshop}).json()
        assert (user_id in {entry["id"] for entry in users}) is (workshop in ("ALU", "AUTRES"))
    token_response = api.post("/workshop-kiosk/token", json={"operator_id": user_id, "pin": account["pin"]})
    assert token_response.status_code == 200
    token = token_response.json()
    assert token["workshop_assignment"] is True and token["supervisor_operator"] is True
    assert set(token["permissions"]) == {"PROD_VIEW", "planning:start", "planning:pause", "planning:stop", "planning:report_issue"}
    lead = {"Authorization": "Bearer " + token["access_token"]}

    from test_workshop_internal_activities import check_personal_autres
    check_personal_autres(api, admin, [(user_id, lead)])
    pvc = payload()["positions"][0]
    alu = {**pvc, "reference": "ALU-1", "material": "ALU"}
    mixed = released(db, payload(source_id="mixed-alu", reference="RECETTE-MIXTE-ALU", positions=[pvc, alu]))
    released(db, payload(source_id="pvc-other", reference="RECETTE-PVC"))
    create(db, payload(source_id="alu-draft", reference="RECETTE-ALU-BROUILLON", positions=[alu]))
    db.commit()
    pvc_id = next(item["id"] for item in mixed["positions"] if item["material"] == "PVC")
    alu_id = next(item["id"] for item in mixed["positions"] if item["material"] == "ALU")
    pvc_task = db.query(m.Planning).filter_by(order_id=pvc_id, station="PVC_DEBIT").one()
    alu_task = db.query(m.Planning).filter_by(order_id=alu_id, station="ALU_DEBIT").one()

    response = api.get("/v2/workshop/orders", headers=lead)
    assert response.status_code == 200
    orders = response.json()
    assert [entry["reference"] for entry in orders] == ["RECETTE-MIXTE-ALU"]
    assert {position["id"] for position in orders[0]["positions"]} == {alu_id}
    assert "client_name" not in orders[0]
    response = api.get("/v2/workshop/resources", headers=lead)
    assert response.status_code == 200
    resources = response.json()
    assert {station["material"] for station in resources["stations"]} == {"ALU"}
    assert {"sanathan", "yannick"} <= {u["username"] for u in resources["operators"]}
    assert "karan-recette" in {u["username"] for u in resources["operators"]}
    assert {"alice", "bob"}.isdisjoint(u["username"] for u in resources["operators"])
    assert resources["pvc_responsibles"] == []

    for forbidden in ("/v2/stock/products", "/v2/config/users", "/v2/workshop/orders?bureau=true",
                      "/v2/workshop/internal-activities/catalog"):
        assert api.get(forbidden, headers=lead).status_code == 403
    assert api.get(f"/v2/workshop/positions/{pvc_id}/visual", headers=lead).status_code == 404
    assert api.patch(f"/v2/workshop/tasks/{pvc_task.id}/assign", headers=lead, json={"assigned_to": "alice"}).status_code == 404
    assert api.patch(f"/v2/workshop/tasks/{alu_task.id}/assign", headers=lead, json={"assigned_to": "alice"}).status_code == 422
    assignment = {"assigned_to": "sanathan", "expected_revision": orders[0]["revision"], "material": "ALU"}
    preview = f"/v2/workshop/orders/{mixed['id']}/assignment-preview"
    assert api.post(preview, headers=lead, json={**assignment, "material": "ALL"}).status_code == 403
    assert api.post(preview, headers=lead, json={**assignment, "material": "PVC"}).status_code == 403
    plan = api.post(preview, headers=lead, json=assignment)
    assert plan.status_code == 200 and plan.json()["can_assign"]
    assert {row["material"] for row in plan.json()["rows"]} == {"ALU"}
    lot = {"task_ids": [pvc_task.id], "assigned_to": "sanathan", "station": "PVC_DEBIT",
           "expected_revision": orders[0]["revision"]}
    assert api.post(f"/v2/workshop/orders/{mixed['id']}/station-assignment-preview", headers=lead, json=lot).status_code == 403
    assert api.get("/v2/workshop/tasks?mine=false", headers=lead).json() == []
    assert api.post(f"/v2/workshop/tasks/{alu_task.id}/start", headers=lead,
                    json={"request_id": "unassigned"}).status_code == 403
    assert api.post(f"/v2/workshop/tasks/{pvc_task.id}/start", headers=lead,
                    json={"request_id": "wrong-workshop"}).status_code == 403
    for target in ("sanathan", "yannick"):
        response = api.patch(f"/v2/workshop/tasks/{alu_task.id}/assign", headers=lead, json={"assigned_to": target})
        assert response.status_code == 200 and response.json()["assigned_to"] == target
    assert db.get(m.Planning, pvc_task.id).assigned_to is None

    assert api.get("/v2/workshop/tasks?mine=false", headers=lead).json() == []
    batch = api.get("/v2/workshop/orders", headers=lead).json()[0]
    base = f"/v2/workshop/orders/{batch['id']}"
    selection = {"assigned_to":"karan-recette", "expected_revision":batch["revision"],
                 "material":"ALU", "task_ids":[alu_task.id]}
    assert api.patch(base+"/assign-selection", headers=lead, json={**selection,"task_ids":[pvc_task.id]}).status_code == 404
    assert api.post(base+"/selection-preview", headers=lead, json=selection).status_code == 409
    assert db.get(m.Planning, alu_task.id).assigned_to == "yannick"
    assert api.patch(f"/v2/workshop/tasks/{alu_task.id}/assign", headers=lead, json={"assigned_to":None}).status_code == 200
    selection["expected_revision"] = api.get("/v2/workshop/orders", headers=lead).json()[0]["revision"]
    check = api.post(base+"/selection-preview", headers=lead, json=selection)
    assert check.status_code == 200 and check.json()["can_assign"], check.text
    receipt = api.patch(base+"/assign-selection", headers=lead, json=selection)
    assert receipt.status_code == 200 and receipt.json()["assigned_task_ids"] == [alu_task.id]
    assert api.patch(f"/v2/workshop/tasks/{alu_task.id}/assign", headers=lead, json={"assigned_to":None}).status_code == 200
    self_assignment = api.patch(f"/v2/workshop/tasks/{alu_task.id}/assign", headers=lead,
                                json={"assigned_to": "karan-recette"})
    assert self_assignment.status_code == 200 and self_assignment.json()["assigned_to"] == "karan-recette"
    assert [task["id"] for task in api.get("/v2/workshop/tasks?mine=false", headers=lead).json()] == [alu_task.id]
    started = api.post(f"/v2/workshop/tasks/{alu_task.id}/start", headers=lead, json={"request_id": "self-start"})
    assert started.status_code == 200 and started.json()["active_operator"] == "karan-recette"
    paused = api.post(f"/v2/workshop/tasks/{alu_task.id}/pause", headers=lead,
                      json={"request_id": "self-pause", "reason": "Fin de la recette fictive"})
    assert paused.status_code == 200 and paused.json()["status"] == "PAUSED"
