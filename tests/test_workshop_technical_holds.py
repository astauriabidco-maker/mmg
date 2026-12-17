"""Six fictitious positions through the workshop HTTP routes."""
import fitz
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import models as m
from backend.core import security
from backend.database import get_db
from backend.routers import v2_config, v2_workshop, workshop_kiosk
from backend.services import workshop_execution as execution, workshop_operator_sheets as sheets
from test_workshop_execution import create, db, payload  # noqa: F401


def bearer(token):
    return {"Authorization": "Bearer " + token}


def test_bureau_controls_position_holds_without_hiding_the_order(db, tmp_path, monkeypatch):
    app = FastAPI()
    for module in (v2_config, v2_workshop, workshop_kiosk):
        app.include_router(module.router)
    app.dependency_overrides[get_db] = lambda: db
    api = TestClient(app)
    office = bearer(security.create_access_token({"sub": "bureau", "role": "ADMIN"}))
    operator = bearer(security.create_access_token({"sub": "alu", "role": "OPERATOR"}))
    db.add(m.Role(name=security.ALU_LEAD_ROLE))
    db.commit()
    account = api.post("/v2/config/users", headers=office, json={
        "username": "karan-recette", "first_name": "KARAN Recette", "role": security.ALU_LEAD_ROLE,
        "access_mode": "PIN", "pin": "4821", "send_invite": False, "station_codes": ["ALU_DEBIT"],
    })
    assert account.status_code == 200, account.text
    login = api.post("/workshop-kiosk/token", json={"operator_id": account.json()["user"]["id"], "pin": "4821"})
    assert login.status_code == 200, login.text
    karan = bearer(login.json()["access_token"])

    refs = ["001", "002", "003", "004", "005", "006"]
    flagged = {"002", "005", "006"}
    base = {**payload()["positions"][0], "material": "ALU", "system_type": "ALU fictif", "color": "RAL 7016"}
    positions = [{**base, "reference": ref, "source_page": page} for page, ref in enumerate(refs, 1)]
    warnings = {ref: [{"page": 1, "message": "Alerte mécanique fictive " + ref}] if ref in flagged else [] for ref in refs}
    facts = {"reference": "RECETTE-SIX-ALU", "warnings": [], "positions": {
        p["reference"]: {**p, "crop": {"page": p["source_page"] - 1}, "opening": "Vue extérieure",
                        "manufacturing": {"warnings": warnings[p["reference"]]}} for p in positions}}
    source_path = tmp_path / "recette-plan.pdf"
    with fitz.open() as pdf:
        pdf.new_page()
        pdf.save(source_path)
    # This route test isolates PDF geometry; PDF sanitization has its own integration tests.
    monkeypatch.setattr(sheets, "source_for", lambda position, sheet: (source_path, []))
    monkeypatch.setattr(sheets, "checked_page", lambda pdf, position, sheet: pdf[0])
    monkeypatch.setattr(sheets, "checked_region", lambda *args: None)
    from backend.services import workshop_pdf_import as imports
    monkeypatch.setattr(imports, "resolve_preview", lambda token: {})
    monkeypatch.setattr(imports, "bureau_source_facts", lambda source: facts)
    order = create(db, payload(reference=facts["reference"], positions=positions,
        bureau_control_required=True, bureau_source={"manufacturing_positions": {
            ref: {"layout": "alu-manufacturing", "specs": {}, "views": {}, "manufacturing": {"warnings": warnings[ref]}}
            for ref in refs}}))
    db.commit()
    order_url = f"/v2/workshop/orders/{order['id']}"
    data = {"expected_revision": order["revision"], "authorized_and_visuals_checked": True,
            "review": {"positions": []}}
    response = api.post(order_url + "/bureau-transmit", headers=office, json=data)
    assert response.status_code == 422 and "décision technique" in response.text.lower()
    data["review"]["positions"] = [
        {"reference": ref, "defer_technical_validation": True} for ref in sorted(flagged)]
    response = api.post(order_url + "/bureau-transmit", headers=office, json=data)
    assert response.status_code == 200, response.text
    orders = api.get("/v2/workshop/orders", headers=karan).json()
    assert len(orders) == 1
    received = orders[0]
    assert received["status"] == "TO_ASSIGN"
    assert [position["reference"] for position in received["positions"]] == refs
    assert {position["reference"] for position in received["positions"] if position.get("technical_hold")} == flagged
    assert "client_name" not in received
    by_ref = {position["reference"]: position for position in received["positions"]}
    tasks = {ref: position["operations"][0]["id"] for ref, position in by_ref.items()}
    response = api.patch(order_url + "/station-assignment", headers=karan, json={
        "expected_revision": received["revision"], "assigned_to": "alu", "station": "ALU_DEBIT",
        "task_ids": list(tasks.values()), "request_id": "assign-six",
    })
    assert response.status_code == 200, response.text
    revision = response.json()["revision"]

    for ref in sorted(flagged):
        start = api.post(f"/v2/workshop/tasks/{tasks[ref]}/start", headers=operator, json={"request_id": "solo-" + ref})
        assert start.status_code == 409 and "validation technique du Bureau" in start.text
        lot = api.post("/v2/workshop/task-lots/start", headers=operator,
                       json={"task_ids": [tasks["001"], tasks[ref]], "request_id": "lot-" + ref})
        assert lot.status_code == 409 and ref in lot.text
    assert db.query(m.WorkshopSession).count() == 0
    assert db.query(m.WorkshopEvent).filter_by(action="lot-start").count() == 0

    clearance_url = f"/v2/workshop/positions/{by_ref['002']['id']}/technical-clearance"
    decision = {"expected_revision": revision, "decision": "Contrôle technique fictif validé."}
    for actor in (karan, operator):
        assert api.post(clearance_url, headers=actor, json=decision).status_code == 403
    assert api.post(clearance_url, headers=office, json={**decision, "expected_revision": revision - 1}).status_code == 409
    assert api.post(clearance_url, headers=office, json=decision).status_code == 200
    updated = api.get("/v2/workshop/orders", headers=karan).json()[0]
    assert {p["reference"] for p in updated["positions"] if p.get("technical_hold")} == {"005", "006"}
    assert db.query(m.WorkshopSession).count() == 0
    event = db.query(m.WorkshopEvent).filter_by(action="technical-clearance").one()
    assert event.response["by"] == "bureau" and event.response["decision"] == decision["decision"]
    lot = api.post("/v2/workshop/task-lots/start", headers=operator,
                   json={"task_ids": [tasks["001"], tasks["002"]], "request_id": "cleared-lot"})
    assert lot.status_code == 200, lot.text
