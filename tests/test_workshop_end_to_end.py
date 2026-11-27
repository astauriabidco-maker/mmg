"""HTTP recipe using a generated PDF and disposable database only."""
from io import BytesIO

from reportlab.pdfgen import canvas

from backend import models
from backend.core.security import create_access_token, get_password_hash
from backend.seed_stations import seed_default_stations


def _headers(username, role):
    token = create_access_token({"sub": username, "role": role, "roles": [role]})
    return {"Authorization": "Bearer " + token}


def test_pdf_to_assigned_partial_production_without_stock_movement(isolated_client, monkeypatch, tmp_path):
    monkeypatch.setenv("WORKSHOP_IMPORT_DIR", str(tmp_path / "documents"))
    client, sessions = isolated_client
    with sessions() as db:
        # Seed the injected disposable DB explicitly: lifespan seeds use their
        # own bound SessionLocal and must never supply this recipe's fixtures.
        seed_default_stations(db)
        role = db.query(models.Role).filter_by(name="OPERATOR").first()
        if role is None:
            role = models.Role(name="OPERATOR")
            db.add(role)
        for code in ("PROD_VIEW", "planning:start", "planning:pause", "planning:stop", "planning:report_issue"):
            permission = db.query(models.Permission).filter_by(code=code).first()
            if permission is None:
                permission = models.Permission(code=code)
                db.add(permission)
            if permission not in role.permissions:
                role.permissions.append(permission)
        db.flush()
        stations = db.query(models.Station).filter(models.Station.material == "PVC").all()
        for username, role in (("recipe-bureau", "ADMIN"), ("recipe-cut", "OPERATOR"), ("recipe-next", "OPERATOR")):
            db.add(models.User(
                username=username, role=role, is_active=True, team="RECETTE",
                pin_hash=get_password_hash("fictitious-test-only"), stations=stations,
            ))
        initial_moves = db.query(models.StockMove).count()
        db.commit()

    bureau = _headers("recipe-bureau", "ADMIN")
    cutter = _headers("recipe-cut", "OPERATOR")
    following = _headers("recipe-next", "OPERATOR")
    document = BytesIO()
    pdf = canvas.Canvas(document)
    for y, text in (
        (800, "Commande : PVC99999999-RECETTE"),
        (775, "Client : CLIENT FICTIF ATELIER"),
        (730, "Position : 1 Quantite : 3"),
        (700, "Largeur : 900 mm Hauteur : 1100 mm"),
        (675, "Systeme : KOMMERLING 76 ADVANCED"),
        (650, "Fenetre PVC Couleur : Blanc"),
    ):
        pdf.drawString(40, y, text)
    pdf.save()

    preview = client.post(
        "/v2/workshop-imports/preview", headers=bureau,
        files={"file": ("synthetic-workshop.pdf", document.getvalue(), "application/pdf")},
    )
    assert preview.status_code == 200, preview.text
    extracted = preview.json()
    assert len(extracted["positions"]) == 1
    position = {key: value for key, value in extracted["positions"][0].items() if not key.startswith("_")}
    position.update(reference="FICTIF-01", description="Ouvrage de recette", quantity=3,
                    width=900, height=1100, material="PVC", position_type="FABRICATION",
                    color="BLANC FICTIF", system_type="PVC FICTIF")
    payload = {"source_id": extracted["source_id"], "reference": "PVC99999999-RECETTE",
               "client_name": "CLIENT FICTIF ATELIER", "positions": [position], "priority": 25}
    confirmed = client.post("/v2/workshop-imports/confirm", headers=bureau, json=payload)
    assert confirmed.status_code == 201, confirmed.text
    order = confirmed.json()
    duplicate = client.post("/v2/workshop-imports/confirm", headers=bureau, json=payload)
    assert duplicate.status_code in (200, 201), duplicate.text
    assert duplicate.json()["id"] == order["id"]
    assert client.post(f"/v2/workshop/orders/{order['id']}/release", headers=bureau).status_code == 422
    reviewed = client.post(f"/v2/workshop/orders/{order['id']}/bureau-review", headers=bureau, json={
        "expected_revision": order["revision"], "review": {
            "document": {"authorized": True, "version_checked": True, "counts_checked": True},
            "document_resolution": "Repère de recette corrigé explicitement de 1 vers FICTIF-01",
            "positions": [{"reference": "FICTIF-01", "checks": {key: True for key in
                ("quantity", "dimensions", "configuration", "visual", "opening")},
                "opening": "OF fictif, vue intérieure", "technical_document": "Plan synthétique page 1"}]}})
    assert reviewed.status_code == 200, reviewed.text
    assert reviewed.json()["bureau_blockers"] == []
    assert client.post(f"/v2/workshop/orders/{order['id']}/release", headers=bureau).status_code == 200
    tasks = order["positions"][0]["operations"]
    first, second = tasks[:2]
    for task, username in ((first, "recipe-cut"), (second, "recipe-next")):
        response = client.patch(f"/v2/workshop/tasks/{task['id']}/assign", headers=bureau,
                                json={"assigned_to": username, "priority": 50, "estimated_minutes": 20})
        assert response.status_code == 200, response.text
    mine = client.get("/v2/workshop/tasks?mine=true", headers=cutter)
    assert mine.status_code == 200
    assert {task["id"] for task in mine.json()} == {first["id"]}
    forbidden = client.post(f"/v2/workshop/tasks/{first['id']}/start", headers=following,
                            json={"request_id": "recipe-foreign-start"})
    assert forbidden.status_code == 403
    endpoint = f"/v2/workshop/tasks/{first['id']}"
    assert client.post(endpoint + "/start", headers=cutter, json={"request_id": "recipe-start"}).status_code == 200
    complete = {"quantity": 1, "request_id": "recipe-partial"}
    assert client.post(endpoint + "/complete", headers=cutter, json=complete).status_code == 200
    assert client.post(endpoint + "/complete", headers=cutter, json=complete).status_code == 200
    next_tasks = client.get("/v2/workshop/tasks?mine=true", headers=following).json()
    assert next_tasks[0]["available_quantity"] == 1
    assert client.post(f"/v2/workshop/tasks/{second['id']}/start", headers=following,
                       json={"request_id": "recipe-following-start"}).status_code == 200
    assert client.post(f"/v2/workshop/tasks/{second['id']}/complete", headers=following,
                       json={"quantity": 1, "request_id": "recipe-following-complete"}).status_code == 200
    legacy = client.post(f"/v2/planning/{first['id']}/stop", headers=bureau)
    assert legacy.status_code == 409
    refreshed = client.get(f"/v2/workshop/orders/{order['id']}", headers=bureau).json()
    assert refreshed["positions"][0]["operations"][0]["completed_quantity"] == 1
    with sessions() as db:
        assert db.query(models.StockMove).count() == initial_moves
