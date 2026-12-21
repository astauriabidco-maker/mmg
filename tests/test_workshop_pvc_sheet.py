"""PVC must bind to its own croquis, without exposing anyone else's drawing."""
import fitz
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.security import get_current_user, get_pvc_dispatch_user, get_workshop_operator_user
from backend.database import get_db
from backend.routers.v2_workshop import router
from backend.services import workshop_execution as workshop
from backend.services import workshop_operator_sheets as sheets
from test_workshop_execution import ADMIN, ALICE, BOB, assign, db, payload, released


def test_pvc_sheet_uses_only_bound_source_drawing_and_shares_cut_data(db, monkeypatch, tmp_path):
    source = tmp_path / "synthetic.pdf"
    with fitz.open() as pdf:
        page = pdf.new_page(width=400, height=400)
        page.draw_rect((50, 180, 240, 280), color=(0, 0, 0))
        page.draw_rect((50, 30, 240, 140), color=(0, 0, 0))
        pdf.save(source)

    monkeypatch.setattr(sheets, "resolve_preview", lambda _id: {"source_path": str(source)})
    monkeypatch.setattr(sheets, "bureau_source_facts", lambda _resolved: {"positions": {"P1": {
        "crop": {"page": 0, "rect": [50, 180, 240, 280], "format": "croquis-proges"},
    }}})
    order = released(db, payload())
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
    front = {"x0": 52, "y0": 183, "x1": 239, "y1": 279}
    draft = {"layout": "pvc", "page": 1, "views": {"front": front}}
    wrong = {"x0": 52, "y0": 33, "x1": 239, "y1": 139}
    cut = {"reference": "P-TEST", "designation": "Dormant fictif", "color": "B",
           "quantity": 2, "length": "925,0", "angles": "45° / 45°", "marker": "T"}
    pvc = {"cuts": [cut], "fittings": [{"reference": "V-TEST", "designation": "Vis fictive",
                                       "color": "B", "quantity": 1, "unit": "pièce"}]}
    assert client.post(endpoint + "/preview/front", json={**draft, "views": {"front": wrong}}).status_code == 422
    assert client.post(endpoint + "/preview/front", json={**draft, "page": 2}).status_code == 422
    assert client.post(endpoint + "/preview/front", json={**draft, "views": {"front": front, "vertical": front}}).status_code == 422
    assert client.post(endpoint + "/preview/vertical", json=draft).status_code == 404
    image = client.post(endpoint + "/preview/front", json=draft)
    assert image.status_code == 200 and image.content.startswith(b"\x89PNG")
    request = {"expected_revision": before["revision"], "confirmed_safe": True,
               "sheet": dict(draft, specs={"finish": "Blanc"}, pvc=pvc)}
    denied = dict(pvc, cuts=[dict(cut, designation="CLIENT SYNTHETIQUE")])
    assert client.patch(endpoint, json={**request, "sheet": dict(request["sheet"], pvc=denied)}).status_code == 422
    result = client.patch(endpoint, json=request)
    assert result.status_code == 200, result.text
    assigned = workshop.list_tasks(db, ALICE)[0]
    active = assigned["operator_sheet"]
    assert assigned["quantity"] == position["quantity"] and assigned["completed_quantity"] == 0
    assert active["pvc"]["cuts"] == [cut] and set(active["views"]) == {"front"}
    assert "page" not in active and "layout" not in active
    identity[0] = BOB
    assert client.get(active["views"]["front"]).status_code == 403
    identity[0] = ALICE
    assert client.get(active["views"]["front"]).content == image.content
