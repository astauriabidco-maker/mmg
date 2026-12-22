from io import BytesIO

from pypdf import PdfReader

from backend import models as m
from backend.core import security


def test_workshop_delivery(isolated_client):
    client, factory = isolated_client
    with factory() as db:
        for role in ["ADMIN", "OPERATOR"]:
            db.add(m.User(username="test-bl-"+role, pin_hash="unused", role=role, is_active=True))
        sale = m.SaleOrder(reference="V-TEST", client_name="Démo", client_address="Rue test", status="IN_PRODUCTION")
        batch = m.WorkshopBatch(reference="AT-DEMO", source_id="demo", payload_hash="demo",
                                created_by="demo", client_name="Démo", status="DONE")
        p = m.Order(reference="TEST-A1", position_reference="A1", workshop_batch=batch, quantity=3,
                    material=m.MaterialType.PVC, sale_order=sale)
        db.add(p)
        db.commit()
        bid = batch.id
        path = f"/v2/logistics/workshop/{bid}/{p.id}"

    def auth(role):
        token = security.create_access_token({"sub": "test-bl-"+role, "role": role})
        return {"Authorization": "Bearer "+token}

    headers = auth("ADMIN")
    assert client.get(path, headers=headers).status_code == 409
    with factory() as db:
        db.get(m.WorkshopBatch, bid).bureau_review = {"workshop_visa": {"approved": True}}
        db.commit()
    assert client.get(path, headers=auth("OPERATOR")).status_code == 403
    preview = client.get(path, headers=headers)
    assert preview.status_code == 200, preview.text
    data = preview.json()
    assert data["delivery_address"] == "Rue test"
    with factory() as db:
        assert db.query(m.DeliveryNote).count() == 0
    assert client.post(path, headers=headers, json=dict(data, expected_revision=20)).status_code == 409
    assert client.post(path, headers=headers, json=dict(data, delivery_address=" ")).status_code == 422
    assert client.post(path, headers=auth("OPERATOR"), json=data).status_code == 403
    result = client.post(path, headers=headers, json=dict(data, delivery_address="Adresse corrigée"))
    assert result.status_code == 201, result.text
    assert client.post(path, headers=headers, json=data).status_code == 409
    nid = result.json()["note_id"]
    pdf = f"/v2/pdf/delivery-note/{nid}"
    assert client.get(pdf, headers=auth("OPERATOR")).status_code == 403
    content = client.get(pdf, headers=headers)
    assert content.content.startswith(b"%PDF")
    text = PdfReader(BytesIO(content.content)).pages[0].extract_text()
    assert all(value in text for value in ("AT-DEMO", "A1", "PVC", "Adresse corrigée", "Quantité"))
    assert "sortie stock" not in text
    assert client.get("/v2/logistics/queue", headers=auth("OPERATOR")).status_code == 403
    item = client.get("/v2/logistics/queue", headers=headers).json()["items"][0]
    assert item["next_action"] == "ASSIGN_ROUTE" and item["note_id"] == nid
    with factory() as db:
        note = db.query(m.DeliveryNote).one()
        assert note.delivery_address == "Adresse corrigée" and note.status == "READY"
        assert not note.route_id and not note.signed_at
        db.get(m.WorkshopBatch, bid).bureau_review = {}
        db.commit()
    route = dict(driver_name="Test", vehicle="Test", planned_date="2027-01-21T00:00:00", note_ids=[nid])
    assert client.post("/v2/logistics/routes", headers=headers, json=route).status_code == 409
    assert client.post(f"/v2/logistics/notes/{nid}/deliver", headers=headers).status_code == 409
