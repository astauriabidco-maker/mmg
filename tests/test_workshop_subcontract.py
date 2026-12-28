"""In-memory checks, including real dispatch permissions and shared quantity calculations."""
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import models as m
from backend.core import security
from backend.database import get_db
from backend.routers import workshop_subcontract
from backend.services import workshop_subcontract as sub, workshop_execution as w
from test_workshop_execution import db, released, action, assign, payload, reject  # noqa: F401


def test_partial_return_rework_and_visibility(db, monkeypatch):
    from datetime import date
    monkeypatch.setattr(sub, "workshop_date", lambda: date(2032, 4, 4))
    app = FastAPI()
    app.include_router(workshop_subcontract.router)
    app.dependency_overrides[get_db] = lambda: db
    api = TestClient(app)
    supplier = m.Supplier(name="Fournisseur synthétique", is_active=True, supplier_status="ACTIVE")
    db.add(supplier)
    db.commit()
    order = released(db, payload(positions=[{**payload()["positions"][0], "quantity":6}]))
    batch = db.get(m.WorkshopBatch, order["id"])
    p = order["positions"][0]
    before, after = p["operations"]
    assign(db, before)
    action(db, before, "start", "prepare")
    action(db, before, "complete", "ready", quantity=6)
    assign(db, after)
    url = f"/v2/workshop/orders/{batch.id}/subcontract"
    actor = {"sub":"bureau"}
    app.dependency_overrides[security.get_workshop_dispatch_user] = lambda: actor

    def send(op, status=200, **values):
        data = {"action":op, "request_id":str(uuid4()), "expected_revision":batch.revision, **values}
        result = api.post(url, json=data)
        assert result.status_code == status, result.text
        return result.json()

    actor["sub"] = "alice"
    assert api.get(url).status_code == 403
    actor["sub"] = "bureau"
    request = dict(service="Peinture époxy",specification="RAL 7016",lines=[dict(task_id=after["id"],quantity=6)])
    send("request",422,**{**request,"lines":request["lines"]*2})
    send("request",409,expected_revision=batch.revision+1,**request)
    job = send("request",**request)
    assert sub.pending_position_ids(db,batch) == {p["id"]}
    reject(db, lambda: action(db,after,"start","premature"))
    send("send",422,job_id=job["id"],document="SORTIE")
    send("approve",422,job_id=job["id"],supplier_id=supplier.id,expected="2032-04-03",cost_ht="230.00")
    send("approve",job_id=job["id"],supplier_id=supplier.id,expected="2032-04-04",cost_ht="230.00")
    monkeypatch.setattr(sub, "workshop_date", lambda: date(2032, 4, 5))
    send("send",422,job_id=job["id"],document="SORTIE")
    send("send",job_id=job["id"],document="SORTIE",expected="2032-04-05")
    line = api.get(url).json()["jobs"][0]["lines"][0]
    movement = dict(job_id=job["id"],line_id=line["id"])
    key = dict(**movement,request_id=str(uuid4()),quantity=5,document="BON 1",expected_revision=batch.revision)
    assert send("receive",**key) == send("receive",**key)
    send("receive",409,**movement,quantity=1,document="bon 1")
    send("accept",422,**movement,quantity=6)
    send("accept",**movement,quantity=4)
    send("reject",**movement,quantity=1,note="Défaut peinture")
    send("rework",**movement,quantity=1,note="À reprendre")
    task = db.get(m.Planning, after["id"])
    snapshot = w._load_execution_snapshot(db,[p["id"]])
    assert w.available_quantity(db,task) == w.available_quantity(db,task,snapshot) == 4
    assert w.next_operation(db,db.get(m.Planning,before["id"]),snapshot)["available_quantity"] == 4
    action(db,after,"start","start-four")
    reject(db,lambda:action(db,after,"complete","too-many",quantity=5))
    action(db,after,"complete","four",quantity=4)
    assert w.available_quantity(db,task) == 0
    monkeypatch.setattr(sub, "workshop_date", lambda: date(2032, 4, 6))
    send("resend",422,**movement,quantity=1,document="RETOUR-1")
    send("resend",**movement,quantity=1,document="RETOUR-1",expected="2032-04-07")
    send("receive",**movement,quantity=2,document="BON 2")
    send("accept",**movement,quantity=2)
    assert sub.pending_position_ids(db,batch) == set()
    assert w.available_quantity(db,task) == 2
    receipt = api.get(url).json()["jobs"][0]
    assert receipt["state"] == "DONE" and receipt["cost_ht"] == "230.00"
    assert receipt["lines"][0]["accepted"] == 6
    send("accept",422,**movement,quantity=1)


def test_lead_can_request_but_not_approve(db):
    app = FastAPI()
    app.include_router(workshop_subcontract.router)
    app.dependency_overrides[get_db] = lambda: db
    actor = {"sub":"chef-alu", "kiosk":True}
    app.dependency_overrides[security.get_workshop_dispatch_user] = lambda: actor
    api = TestClient(app)
    db.add(m.User(username="chef-alu",role=security.ALU_LEAD_ROLE,access_mode="PIN",
                  pin_hash="synthetic",is_active=True,stations=[db.query(m.Station).filter_by(code="ALU_DEBIT").one()]))
    db.add(m.Supplier(name="Prestataire fictif",supplier_status="ACTIVE",is_active=True))
    db.commit()
    pos = payload()["positions"][0]
    order = released(db,payload(positions=[pos,{**pos,"reference":"P2","material":"ALU"}]))
    url = f"/v2/workshop/orders/{order['id']}/subcontract"
    data = api.get(url).json()
    assert not data["office"] and "suppliers" not in data and {row["material"] for row in data["choices"]} == {"ALU"}
    request = dict(action="request",service="Cintrage",specification="Rayon 25 mm",expected_revision=data["revision"])
    def request_for(op):
        return api.post(url,json={**request,"request_id":str(uuid4()),"lines":[{"task_id":op["id"],"quantity":1}]})
    assert request_for(order["positions"][0]["operations"][0]).status_code == 422
    result = request_for(data["choices"][0])
    assert result.status_code == 200,result.text
    decision = dict(action="approve",job_id=result.json()["id"],supplier_id=db.query(m.Supplier).first().id,
                    cost_ht="220.00",expected="2032-03-01",request_id=str(uuid4()),expected_revision=data["revision"]+1)
    assert api.post(url,json=decision).status_code == 403
    actor.clear()
    actor["sub"]="bureau"
    assert api.post(url,json=decision).status_code == 200
    actor.update(sub="chef-alu", kiosk=True)
    job = api.get(url).json()["jobs"][0]
    assert "supplier" not in job and "cost_ht" not in job
    assert "Prestataire fictif" not in str(job) and "CLIENT SYNTHETIQUE" not in str(job)
