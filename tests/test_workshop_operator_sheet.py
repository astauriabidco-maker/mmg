"""Approved operator sheets must stay on their position and assigned session."""
from copy import deepcopy

import fitz
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.security import get_current_user, get_pvc_dispatch_user, get_workshop_operator_user
from backend.database import get_db
from backend.routers.v2_workshop import router
from backend.services import workshop_execution as workshop
from backend.services import workshop_operator_sheets as sheets
from test_workshop_execution import ADMIN, ALICE, BOB, assign, db, payload, released


def test_publish_crop_permissions_revision_and_withdrawal(db, monkeypatch, tmp_path):
    source = tmp_path / "synthetic.pdf"
    with fitz.open() as pdf:
        for reference in ("P1", "P2"):
            page = pdf.new_page(width=400, height=400)
            page.insert_text((25, 30), f"Pos. {reference}, Quantité: 1")
            page.insert_text((30, 50), "CLIENT SYNTHETIQUE")
            page.draw_rect((55, 85, 235, 280), color=(0, 0, 0))
        pdf.save(source)

    monkeypatch.setattr(sheets, "resolve_preview", lambda _id: {"source_path": str(source)})
    data = payload(bureau_review={"positions": [{"reference": "P1", "checks": {"atelier_text": True}}]})
    order = released(db, data)
    position = order["positions"][0]
    batch = workshop.batch_by_id(db, order["id"])
    batch.bureau_review = {"review": {"positions": [{"reference": "P1", "checks": {"atelier_text": True}}]}}
    db.commit()
    assign(db, position["operations"][0])
    before = workshop.get_workshop_order(db, order["id"], ADMIN, bureau=True)
    identity = [ADMIN]
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    for dependency in (get_current_user, get_pvc_dispatch_user, get_workshop_operator_user):
        app.dependency_overrides[dependency] = lambda: identity[0]
    client = TestClient(app)
    endpoint = f'/v2/workshop/orders/{order["id"]}/positions/{position["id"]}/operator-sheet'
    region = {"x0": 50, "y0": 80, "x1": 250, "y1": 290}
    draft = {"page": 1, "views": {part: region for part in ("front", "vertical", "horizontal")}}
    publication = {"expected_revision": before["revision"], "confirmed_safe": True,
                   "sheet": {**draft, "specs": {"glazing": "Double vitrage fictif"}}}

    identity[0] = ALICE
    assert client.post(endpoint + "/preview/front", json=draft).status_code == 403
    assert client.patch(endpoint, json=publication).status_code == 403
    identity[0] = ADMIN
    assert client.post(endpoint + "/preview/front", json={**draft, "page": 2}).status_code == 422
    invalid = deepcopy(draft)
    invalid["views"]["front"]["y0"] = 20
    invalid["views"]["front"]["x0"] = 15
    assert client.post(endpoint + "/preview/front", json=invalid).status_code == 422
    image = client.post(endpoint + "/preview/front", json=draft)
    assert image.status_code == 200 and image.content.startswith(b"\x89PNG")
    assert client.patch(endpoint, json={**publication, "confirmed_safe": False}).status_code == 422
    published = client.patch(endpoint, json=publication)
    assert published.status_code == 200, published.text
    assert client.patch(endpoint, json=publication).status_code == 409
    active = workshop.list_tasks(db, ALICE)[0]
    assert active["operator_sheet"]["specs"]["glazing"] == "Double vitrage fictif"
    urls = active["operator_sheet"]["views"]
    assert set(urls) == {"front", "vertical", "horizontal"}
    assert "page" not in active["operator_sheet"]
    identity[0] = BOB
    assert client.get(urls["front"]).status_code == 403
    identity[0] = ALICE
    assert all(client.get(url).status_code == 200 for url in urls.values())
    assert client.get(urls["front"]).content == image.content
    assert active["quantity"] == position["quantity"] and active["completed_quantity"] == 0
    identity[0] = ADMIN
    assert client.patch(endpoint, json={"expected_revision": published.json()["revision"], "sheet": None}).status_code == 200
    assert "operator_sheet" not in workshop.list_tasks(db, ALICE)[0]
    assert client.get(urls["front"]).status_code == 404
