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
        db.add(m.Order(reference="TEST-B2", position_reference="B2", workshop_batch=batch, quantity=2,
                       material=m.MaterialType.PVC, sale_order=sale))
        db.add(p)
        db.commit()
        bid = batch.id
        path = f"/v2/logistics/workshop/{bid}"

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
    lines = data.pop("lines")
    assert len(lines) == 2
    with factory() as db:
        db.get(m.WorkshopBatch, bid).bureau_review = {"workshop_visa": {"position_visas": {str(lines[0]["id"]): {"by":"test"}}}}
        db.commit()
    assert client.get(path, headers=headers).json()["lines"] == lines[:1]
    with factory() as db:
        db.get(m.WorkshopBatch, bid).bureau_review = {"workshop_visa": {"approved": True}}
        db.commit()
    data["quantities"] = {r["id"]: r["quantity"] for r in lines}
    raw = client.post(path + "/preview", headers=headers, json=data)
    assert raw.status_code == 200
    preview_text = PdfReader(BytesIO(raw.content)).pages[0].extract_text()
    assert all(t in preview_text for t in ("Brouillon", "A1", "B2"))
    assert data["delivery_address"] == "Rue test"
    with factory() as db:
        assert db.query(m.DeliveryNote).count() == 0
    assert client.post(path, headers=headers, json=dict(data, expected_revision=20)).status_code == 409
    assert client.post(path, headers=headers, json=dict(data, delivery_address=" ")).status_code == 422
    assert client.post(path, headers=auth("OPERATOR"), json=data).status_code == 403
    data["quantities"][lines[0]["id"]] += 1
    assert client.post(path, headers=headers, json=data).status_code == 409
    data["quantities"][lines[0]["id"]] = 1
    result = client.post(path, headers=headers, json=dict(data, delivery_address="Adresse corrigée"))
    assert result.status_code == 201, result.text
    assert client.post(path, headers=headers, json=data).status_code == 409
    assert client.post(path+"/close-without-delivery", headers=headers,
                       json=dict(expected_revision=data["expected_revision"]+1,reason="Test")).status_code == 409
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
    rest = client.get(path, headers=headers).json()
    assert rest["delivery_address"] == "Adresse corrigée"
    remaining = rest.pop("lines")
    assert len(remaining) == 1 and remaining[0]["quantity"] == lines[0]["quantity"] - 1
    rest["quantities"] = {remaining[0]["id"]: remaining[0]["quantity"]}
    assert client.post(path, headers=headers, json=rest).status_code == 201
    assert client.get(path, headers=headers).status_code == 409
    with factory() as db:
        db.get(m.WorkshopBatch, bid).bureau_review = {}
        db.commit()
    route = dict(driver_name="Test", vehicle="Test", planned_date="2027-01-21T00:00:00", note_ids=[nid])
    assert client.post("/v2/logistics/routes", headers=headers, json=route).status_code == 409
    assert client.post(f"/v2/logistics/notes/{nid}/deliver", headers=headers).status_code == 409

    with factory() as db:
        db.get(m.WorkshopBatch, bid).bureau_review = {"workshop_visa": {"approved": True}}
        db.commit()
        last = db.query(m.DeliveryNote).order_by(m.DeliveryNote.id.desc()).first().id
    for note_id in (nid, last):
        url = f"/v2/logistics/notes/{note_id}/external/"
        assert client.post(url+"receipt", headers=headers, json={"proof": "reçu test"}).status_code == 409
        assert client.post(url+"pickup", headers=auth("OPERATOR"), json={"proof": "reçu test"}).status_code == 403
        assert client.post(url+"pickup", headers=headers, json={"proof": "test externe"}).json()["status"] == "IN_TRANSIT"
        assert client.post(url+"pickup", headers=headers, json={"proof": "reçu test"}).status_code == 409
        assert client.post(url+"receipt", headers=headers, json={"proof": "reçu test"}).json()["status"] == "DELIVERED"
        with factory() as db:
            assert db.query(m.SaleOrder).filter_by(reference="V-TEST").one().status == (
                "DELIVERED" if note_id == last else "IN_PRODUCTION")


def test_close_without_delivery(isolated_client):
    client, factory = isolated_client
    with factory() as db:
        db.add(m.User(username="test-close", role="ADMIN", is_active=True))
        batch = m.WorkshopBatch(reference="AT-CLOSE", source_id="close", payload_hash="close",
                                created_by="demo", client_name="Démo", status="DONE")
        db.add(m.Order(reference="TEST-C1", position_reference="C1", workshop_batch=batch, quantity=1,
                       material=m.MaterialType.PVC))
        db.commit()
        bid = batch.id
        rev = batch.revision
    path = f"/v2/logistics/workshop/{bid}"
    endpoint = path + "/close-without-delivery"
    def auth(**kw):
        return {"Authorization": "Bearer " + security.create_access_token(dict(sub="test-close",role="ADMIN",**kw))}
    headers = auth()
    data = dict(reason="Simulation",expected_revision=rev)
    assert client.post(endpoint,headers=headers,json=data).status_code == 409
    review = {"workshop_visa":{"approved":True,"by":"chief"},"source":{"page":1}}
    with factory() as db:
        db.get(m.WorkshopBatch,bid).bureau_review = review
        db.commit()
    assert client.post(endpoint,headers=auth(kiosk=True),json=data).status_code == 403
    assert client.post(endpoint,headers=headers,json=dict(data,reason="  ")).status_code == 422
    assert client.post(endpoint,headers=headers,json=dict(data,expected_revision=rev+1)).status_code == 409
    assert client.get(path,headers=headers).status_code == 200
    r = client.post(endpoint,headers=headers,json=data)
    assert r.status_code == 200, r.text
    assert r.json()["by"] == "test-close" and r.json()["reason"] == "Simulation"
    assert client.post(endpoint,headers=headers,json=data).status_code == 409
    assert client.get(path,headers=headers).status_code == 409
    with factory() as db:
        batch = db.get(m.WorkshopBatch,bid)
        assert batch.status == "DONE" and batch.revision == rev+1
        assert batch.bureau_review == {**review,"delivery_closure":r.json()}
        assert not db.query(m.DeliveryNote).count()
