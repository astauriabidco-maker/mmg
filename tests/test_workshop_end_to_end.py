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
        prod_edit = db.query(models.Permission).filter_by(code="PROD_EDIT").first()
        if prod_edit is None:
            prod_edit = models.Permission(code="PROD_EDIT")
        db.add(models.Role(name="CHEF_RECETTE", permissions=[prod_edit]))
        db.add(models.User(username="recipe-lead", role="CHEF_RECETTE", is_active=True, pin_hash="fictitious"))
        initial_moves = db.query(models.StockMove).count()
        db.commit()

    bureau = _headers("recipe-bureau", "ADMIN")
    cutter = _headers("recipe-cut", "OPERATOR")
    following = _headers("recipe-next", "OPERATOR")
    lead = _headers("recipe-lead", "CHEF_RECETTE")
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
    position.update(reference="FICTIF-01", description="Texte commercial privé, adresse fictive", quantity=3,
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
    visual_source = extracted["positions"][0]["visual_url"]
    crop = {"top": 20, "bottom": 10, "left": 5, "right": 5}
    crop_preview = client.post(visual_source + "/atelier-preview", json=crop, headers=bureau)
    assert crop_preview.status_code == 200
    assert client.post(visual_source + "/atelier-preview", json=crop, headers=cutter).status_code == 403
    assert client.get(visual_source, headers=cutter).status_code == 403
    assert client.get(visual_source, headers=lead).status_code == 403
    assert client.get(f"/v2/workshop/orders/{order['id']}?bureau=true", headers=lead).status_code == 403
    assert client.post(f"/v2/workshop/orders/{order['id']}/release", headers=bureau).status_code == 422
    base = f"/v2/workshop/orders/{order['id']}"
    assessed = client.get(base + "/bureau-assessment", headers=bureau)
    assert assessed.status_code == 200, assessed.text
    assert assessed.json()["positions"][0]["issues"]
    assert client.get(base + "/bureau-assessment", headers=lead).status_code == 403
    draft_review = {
        "expected_revision": order["revision"], "authorized_and_visuals_checked": False,
        "review": {"document_resolution": "Repère de recette modifié de 1 vers FICTIF-01.",
                   "positions": [{"reference": "FICTIF-01", "atelier_crop": crop,
                                  "technical_document": "Plan synthétique page 1",
                                  "resolution": "Quantités et cotes rapprochées pour la recette."}]},
    }
    assert client.post(base + "/bureau-transmit", headers=bureau, json=draft_review).status_code == 422
    draft_review["authorized_and_visuals_checked"] = True
    assert client.post(base + "/bureau-transmit", headers=bureau, json=draft_review).status_code == 422
    draft_review["review"]["positions"][0]["opening"] = "OF fictif, vue intérieure"
    released = client.post(base + "/bureau-transmit", headers=bureau, json=draft_review)
    assert released.status_code == 200, released.text
    assert released.json()["status"] == "TO_ASSIGN"
    private = client.get(base + "?bureau=true", headers=bureau).json()
    assert private["bureau_review"]["mode"] == "exceptions-v1"
    assert private["bureau_review"]["by"] == "recipe-bureau"
    tasks = order["positions"][0]["operations"]
    first, second = tasks[:2]
    for task, username in ((first, "recipe-cut"), (second, "recipe-next")):
        response = client.patch(f"/v2/workshop/tasks/{task['id']}/assign", headers=bureau,
                                json={"assigned_to": username, "priority": 50, "estimated_minutes": 20})
        assert response.status_code == 200, response.text
    mine = client.get("/v2/workshop/tasks?mine=true", headers=cutter)
    assert mine.status_code == 200
    task_view, = mine.json()
    assert task_view["id"] == first["id"]
    assert task_view["order_reference"] == order["reference"]
    assert task_view["internal_order_reference"] == f"AT-{order['id']}"
    assert "order_notes" not in task_view and "description" not in task_view and "source_page" not in task_view
    assert task_view["position_reference"] == f"POS-{task_view['position_id']}"
    assert client.get(task_view["visual_url"], headers=cutter).content == crop_preview.content
    assert client.get(task_view["visual_url"], headers=lead).content == crop_preview.content
    assert "details_visual_url" not in task_view
    position_url = f"/v2/workshop/positions/{task_view['position_id']}/visual"
    assert client.get(position_url + "?detail=true", headers=cutter).status_code == 404
    release_visuals = f"/v2/workshop/orders/{order['id']}/atelier-visuals"
    current_order = client.get(base + "?bureau=true", headers=bureau).json()
    detail_crop = {"left": 2, "top": 4, "right": 20, "bottom": 20}
    publish_details = {
        "expected_revision": current_order["revision"],
        "selections": [{"position_id": task_view["position_id"], "detail_crop": detail_crop}],
    }
    assert client.patch(release_visuals, headers=cutter, json=publish_details).status_code == 403
    result = client.patch(release_visuals, headers=bureau, json=publish_details)
    assert result.status_code == 200, result.text
    updated_task = client.get("/v2/workshop/tasks?mine=true", headers=cutter).json()[0]
    assert updated_task["visual_url"] == task_view["visual_url"]
    detail_url = updated_task["details_visual_url"]
    detail_response = client.get(detail_url, headers=cutter)
    assert detail_response.status_code == 200
    assert detail_response.headers["content-type"] == "image/png"
    assert detail_response.content != crop_preview.content
    assert client.get(detail_url).status_code in (401, 403)

    display = client.get("/v2/workshop/orders", headers=bureau)
    assert display.status_code == 200
    assert "CLIENT FICTIF ATELIER" not in display.text
    assert "Texte commercial privé" not in display.text
    office = client.get(f"/v2/workshop/orders/{order['id']}?bureau=true", headers=bureau)
    assert office.json()["client_name"] == "CLIENT FICTIF ATELIER"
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
    remove_visual = {"expected_revision": refreshed["revision"],
                     "selections": [{"position_id": task_view["position_id"], "crop": None}]}
    release_visuals = f"/v2/workshop/orders/{order['id']}/atelier-visuals"
    assert client.patch(release_visuals, headers=cutter, json=remove_visual).status_code == 403
    assert client.patch(release_visuals, headers=bureau, json=remove_visual).status_code == 200
    assert client.get(task_view["visual_url"], headers=cutter).status_code == 404
    assert client.get(detail_url, headers=cutter).status_code == 404
    assert client.get(visual_source, headers=bureau).status_code == 200
    with sessions() as db:
        assert db.query(models.StockMove).count() == initial_moves
