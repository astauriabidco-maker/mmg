"""Single-PIN workshop supervisors on synthetic orders only."""
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import models as m
from backend.core import security
from backend.database import get_db
from backend.routers import v2_config, v2_stock, v2_workshop, workshop_internal_activities, workshop_kiosk
from test_workshop_execution import db, payload, released  # noqa: F401


def test_restricted_leads_and_explicit_shutters(db):
    app = FastAPI()
    for module in (v2_config, v2_stock, v2_workshop, workshop_internal_activities, workshop_kiosk):
        app.include_router(module.router)
    app.dependency_overrides[get_db] = lambda: db
    api = TestClient(app)
    admin = {"Authorization": "Bearer " + security.create_access_token({"sub": "bureau", "role": "ADMIN"})}
    steel, shutter, folding, cutting = [
        m.Station(code=code, display_name=code, material=material, order_index=10)
        for code, material in [("ACIER_DEBIT", "ACIER"), ("VR_PREPA", "VOLET_ROULANT"),
                               ("AUTRES_PLIAGE", "AUTRES"), ("PLIAGE_COUPE", "AUTRES")]]
    multi = m.User(username="multi", role=security.PVC_PLIAGE_LEAD_ROLE, access_mode="EMAIL",
                   is_active=True, pin_hash="synthetic", stations=[folding])
    db.add_all([steel, shutter, folding, cutting, multi, m.Role(name=security.ACIER_LEAD_ROLE),
                m.Role(name=security.PVC_PLIAGE_LEAD_ROLE)])
    db.commit()
    data = {"username": "acier", "role": security.ACIER_LEAD_ROLE, "access_mode": "PIN",
            "pin": "4381", "send_invite": False, "station_codes": [steel.code]}
    for invalid in ({"station_codes": [steel.code, "PVC_DEBIT"]}, {"additional_roles": ["OPERATOR"]}):
        assert api.post("/v2/config/users", headers=admin, json={**data, **invalid}).status_code == 400
    result = api.post("/v2/config/users", headers=admin, json=data)
    assert result.status_code == 200
    steel_id = result.json()["user"]["id"]
    access = f"/v2/config/users/{multi.id}/supervisor-operator-access"
    pvc = {"pvc_station_codes": ["PVC_DEBIT"], "pliage_cutting": True}
    assert api.patch(access, headers=admin, json={**pvc, "operator_pin": "5274"}).status_code == 200

    def login(uid, pin):
        token = api.post("/workshop-kiosk/token", json={"operator_id": uid, "pin": pin}).json()
        assert token["workshop_assignment"] and token["supervisor_operator"]
        return {"Authorization": "Bearer " + token["access_token"]}

    one, many = login(steel_id, "4381"), login(multi.id, "5274")
    vr = {"atelier_chef": "VOLET_ROULANT"}
    root = "/v2/workshop"
    for headers in (one, many):
        assert api.get(root + "/orders", headers=headers, params=vr).status_code == 403
        assert api.get("/v2/stock/products", headers=headers).status_code == 403
        assert api.get("/v2/config/users", headers=headers).status_code == 403
    assert api.patch(access, headers=admin, json={**pvc, "volet_roulant": True}).status_code == 200
    assert api.patch(access, headers=admin, json=pvc).status_code == 200
    many = login(multi.id, "5274")
    for workshop in ("ALU", "PVC", "ACIER", "VOLET_ROULANT", "PLIAGE", "AUTRES"):
        users = api.get("/workshop-kiosk/operators", params={"workshop": workshop}).json()
        ids = {u["id"] for u in users}
        assert (steel_id in ids) == (workshop in ("ACIER", "AUTRES"))
        assert (multi.id in ids) == (workshop in ("PVC", "PLIAGE", "VOLET_ROULANT", "AUTRES"))
    activities = root + "/internal-activities"
    from test_workshop_internal_activities import check_personal_autres
    check_personal_autres(api, admin, [(steel_id, one), (multi.id, many)])
    from uuid import uuid4
    free = []
    for kind in ("cutting", "folding"):
        response = api.post(activities, headers=many, json={
            "request_id": str(uuid4()), "category":"folding", "activity_type":kind, "title":"Test " + kind})
        assert response.status_code == 201, response.text
        free.append({"id":response.json()["id"], "revision":1})
    body = {"operator_id":multi.id, "request_id":str(uuid4()), "tasks":free}
    assert api.patch(activities+"/folding-selection", headers=one, json=body).status_code == 403
    receipt = api.patch(activities+"/folding-selection", headers=many, json=body)
    assert receipt.status_code == 200, receipt.text
    mine = api.get(activities+"?mine=true&workshop=PLIAGE", headers=many).json()
    assert {job["id"] for job in mine if job["status"]=="PENDING"} == {row["id"] for row in free}
    for job in mine:
        assert api.post(activities+f"/{job['id']}/unassign", headers=many, json={
            "request_id": str(uuid4()), "revision":job["revision"]}).status_code == 200
    positions = [{**payload()["positions"][0], "material": material, "reference": material}
                 for material in ("PVC", "ALU", "ACIER", "VOLET_ROULANT")]
    released(db, payload(positions=positions))
    for username, headers, params, material in (("acier", one, {}, "ACIER"), ("multi", many, vr, "VOLET_ROULANT"),
                                                ("multi", many, {}, "PVC")):
        result = api.get(root + "/orders", headers=headers, params=params)
        assert result.status_code == 200
        positions = result.json()[0]["positions"]
        assert [p["material"] for p in positions] == [material]
        resources = api.get(root + "/resources", headers=headers, params=params).json()
        assert {s["material"] for s in resources["stations"]} == {material}
        assert username in {u["username"] for u in resources["operators"]}
        task_id = positions[0]["operations"][0]["id"]
        path = root + f"/tasks/{task_id}/assign"
        batch = result.json()[0]
        base = root + f"/orders/{batch['id']}"
        selection = {"assigned_to": username, "expected_revision": batch["revision"],
                     "material": material, "task_ids": [task_id]}
        check = api.post(base+"/selection-preview", headers=headers, params=params, json=selection)
        assert check.status_code == 200 and check.json()["free_task_ids"] == [task_id]
        receipt = api.patch(base+"/assign-selection", headers=headers, params=params, json=selection)
        assert receipt.status_code == 200 and receipt.json()["assigned_task_ids"] == [task_id]
        assert api.patch(path, headers=headers, params=params, json={"assigned_to": None}).status_code == 200
        assert api.patch(path, headers=headers, params=params, json={"assigned_to": username}).status_code == 200
        tasks = api.get(root + "/tasks?mine=true", headers=headers, params=params).json()
        assert [task["id"] for task in tasks] == [task_id]
        other = many if username == "acier" else one
        assert api.patch(path, headers=other, json={"assigned_to": None}).status_code == 404
        assert api.patch(path, headers=headers, params=params, json={"assigned_to": None}).status_code == 200
    assert api.patch(access, headers=admin, json={**pvc, "volet_roulant": False}).status_code == 200
    assert api.get(root + "/orders", headers=many, params=vr).status_code == 403
    assert api.get(root + "/orders", headers=many).status_code == 200
