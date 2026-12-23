import io, base64, secrets
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image,ImageDraw
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from backend import models as m
from backend.routers import fleet as f
from backend.core import security
from backend.database import get_db
import pytest

def bitmap(fmt):
    im=Image.new("RGB",(150,80),"white")
    ImageDraw.Draw(im).line((20,20,90,75),fill="black",width=4)
    buf=io.BytesIO()
    im.save(buf,fmt)
    return "data:image/"+fmt.lower()+";base64,"+base64.b64encode(buf.getvalue()).decode()

def setup():
    engine=create_engine("sqlite://",poolclass=StaticPool,connect_args={"check_same_thread":False})
    m.Base.metadata.create_all(engine)
    session=sessionmaker(bind=engine,autoflush=False)
    pin=str(secrets.randbelow(9000)+1000)
    with session() as db:
        db.add_all([m.User(username="Test",pin_hash=security.get_password_hash(pin),role="OPERATOR"),
                    m.User(username="Bureau",role="ADMIN")])
        db.commit()
    app=FastAPI()
    app.include_router(f.router)
    def database():
        with session() as db:
            yield db
    app.dependency_overrides[get_db]=database
    return app,pin

def auth(role="ADMIN"):
    token=security.create_access_token({"role":role,"sub":"Bureau" if role=="ADMIN" else "Test"})
    return {"Authorization":"Bearer "+token}

vehicle=dict(name="Fourgon test",plate="ZZ-999-XX",km=123,fuel=75,status="available",
    drivers=[1],insurance="2099-01-01",note="Essai")
report=dict(confirm_departure=True,km=124,fuel=65,signature=bitmap("PNG"),checks=[True]*5,note="",reason="Garage",photos={})

@pytest.fixture()
def pair():
    app,pin=setup()
    with TestClient(app) as c:
        assert c.post("/fleet/vehicles",json=vehicle,headers=auth()).is_success
        yield c,pin

def login(c,pin,kind="start"):
    r=c.post("/fleet/login",json=dict(vehicle_id=1,user_id=1,kind=kind,pin=pin))
    assert r.is_success,r.text[:130]
    return {"X-Fleet-Token":r.json()["secret"]},{"X-Photo-Token":r.json()["token"]}

def photos(c,h):
    for slot in ("avant","arriere","gauche","droite","compteur"):
        r=c.post("/fleet/photo-session",headers=h,json=dict(slot=slot,image=bitmap("JPEG")))
        assert r.is_success
    return r.json()["photos"]

def test_cycle(pair):
    c,pin=pair
    a,p=login(c,pin)
    b,q=login(c,pin)
    assert c.post("/fleet/confirm",headers=a,json=report).status_code==409
    s=photos(c,p)
    assert c.get("/fleet/photos/1",headers=q).status_code==404
    assert c.get("/fleet/photos/1",headers=p).is_success
    assert c.post("/fleet/confirm",headers=p,json=report).status_code>=400
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=s,signature="")).status_code==422
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=s)).json()["status"]=="out"
    assert c.get("/fleet/photo-session",headers=p).status_code==410
    assert c.get("/fleet/photo-session",headers=q).status_code==403
    assert c.post("/fleet/confirm",headers=a,json=report).status_code==410
    assert c.get("/fleet/photos/1",headers=auth()).is_success
    assert c.get("/fleet/photos/1",headers=auth("OPERATOR")).status_code==403
    a,p=login(c,pin,"return")
    s=photos(c,p)
    assert c.post("/fleet/confirm",headers=a,json=dict(report,km=10,photos=s)).status_code==409
    assert c.post("/fleet/confirm",headers=a,json=dict(report,km=250,photos=s,checks=[False]+[True]*4,note="Rayure")).json()["status"]=="available"
    history=c.get("/fleet/office",headers=auth()).json()["trips"]
    assert len(history)==1 and history[0]["arrival"]["km"]==250

def test_rights(pair):
    c,pin=pair
    assert c.get("/fleet/office").status_code==401
    assert c.get("/fleet/office",headers=auth("OPERATOR")).status_code==403
    assert c.post("/fleet/vehicles",json=vehicle,headers=auth()).status_code==409
    a,p=login(c,pin)
    assert c.post("/fleet/cancel",headers=a).is_success
    assert c.get("/fleet/photo-session",headers=p).status_code==410
    assert c.post("/fleet/vehicles",json=dict(vehicle,id=1,revision=1,insurance="2001-01-01"),headers=auth()).is_success
    assert c.get("/fleet/vehicles").json()[0]["status"]=="blocked"
    assert not c.get("/fleet/drivers?vehicle_id=1&kind=start").json()

def test_migration():
    import importlib.util
    from pathlib import Path
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    path=Path(__file__).resolve().parents[1]/"backend/alembic/versions/v1a9f4b81230_fleet.py"
    spec=importlib.util.spec_from_file_location("fleet_v1",path)
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    from sqlalchemy import inspect
    with create_engine("sqlite://").begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            mod.upgrade()
            assert len(inspect(conn).get_table_names())==4
            mod.downgrade()
            assert not inspect(conn).get_table_names()

def test_incident(pair):
    c,pin=pair
    a,p=login(c,pin)
    data=dict(report,checks=[True]*4+[False],note="Équipement absent",severe=True)
    assert c.post("/fleet/confirm",headers=a,json=data).json()=={"kind":"incident","status":"blocked"}
    assert not c.get("/fleet/drivers?vehicle_id=1&kind=start").json()

def test_retake_and_clean_return(pair):
    c,pin=pair
    a,p=login(c,pin)
    s=photos(c,p)
    new=c.post("/fleet/photo-session",headers=p,json=dict(slot="compteur",image=bitmap("JPEG"))).json()["photos"]
    assert s["compteur"]!=new["compteur"]
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=s)).status_code==409
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=new)).is_success
    a,p=login(c,pin,"return")
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=photos(c,p))).json()["status"]=="available"

def test_no_office_from_driver_and_revoke(pair):
    c,pin=pair
    assert c.post("/fleet/vehicles",json=vehicle,headers=auth("OPERATOR")).status_code==403
    a,p=login(c,pin)
    assert c.post("/fleet/vehicles",json=dict(vehicle,id=1,revision=1,drivers=[]),headers=auth()).is_success
    assert c.get("/fleet/photo-session",headers=p).status_code==403
    assert c.get("/fleet/drivers?vehicle_id=1&kind=start").json()==[]
    assert c.post("/fleet/confirm",headers=a,json=report).status_code==403


def test_managed_workshop_pin_requires_explicit_vehicle_permission(pair):
    c, pin = pair
    with next_session(c) as db:
        u = db.get(m.User, 1)
        u.pin_must_change = True
        db.add(m.User(username="NotAssigned", role="OPERATOR", pin_must_change=True,
                      pin_hash=security.get_password_hash(pin)))
        db.commit()
    assert c.get("/fleet/drivers?vehicle_id=1&kind=start").json() == [{"name":"Test","id":1}]
    assert c.post("/fleet/login", json=dict(vehicle_id=1,user_id=3,kind="start",pin=pin)).status_code==403
    a,p = login(c,pin)
    with next_session(c) as db:
        u = db.get(m.User, 1)
        assert u.pin_must_change
        u.is_active = False
        db.commit()
    assert c.get("/fleet/photo-session",headers=p).status_code==403


from contextlib import contextmanager
def next_session(client):
    return contextmanager(client.app.dependency_overrides[get_db])()


@pytest.mark.parametrize("role,mode,invited",[
    ("OPERATOR","EMAIL","ACTIVE"), ("OPERATOR","PIN","PENDING"), ("ADMIN","PIN","ACTIVE")
])
def test_no_pin_fallback_for_office_credentials(role,mode,invited):
    with create_engine("sqlite://").connect() as conn:
        m.Base.metadata.create_all(conn)
        with sessionmaker(bind=conn)() as db:
            u=m.User(username="Unusable",role=role,access_mode=mode,invitation_status=invited,
                     pin_must_change=True,pin_hash=security.get_password_hash(secrets.token_hex(8)))
            db.add(u)
            db.flush()
            assert not f.eligible(u)


def optional(c,p,slot):
    r=c.post("/fleet/photo-session",headers=p,json=dict(slot=slot,image=bitmap("JPEG")))
    assert r.is_success
    return r.json()["photos"]


@pytest.mark.parametrize("kind",["start","return"])
@pytest.mark.parametrize("slot",["dommage","complement"])
def test_optional_photo(pair,kind,slot):
    c,pin=pair
    a,p=login(c,pin)
    if kind=="return":
        assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=photos(c,p))).is_success
        a,p=login(c,pin,"return")
    photos(c,p)
    shots=optional(c,p,slot)
    data=dict(report,photos=shots)
    if slot=="dommage":
        assert c.post("/fleet/confirm",headers=a,json=data).status_code==409
        data["note"]="Rayure"
    result=c.post("/fleet/confirm",headers=a,json=data).json()
    expected={"start":"out","return":"available"}
    assert result["status"]==expected[kind]


def test_extra_never_replaces_required_or_cancels_anomaly(pair):
    c,pin=pair
    a,p=login(c,pin)
    for slot in ("avant","arriere","gauche","droite"):
        optional(c,p,slot)
    before=optional(c,p,"dommage")
    after=optional(c,p,"complement")
    assert len(after)==5 and "dommage" not in after
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=before,note="Rayure")).status_code==409
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=after)).status_code==409
    data=dict(report,photos=after,checks=[False]+[True]*4,note="Choc")
    assert c.post("/fleet/confirm",headers=a,json=data).status_code==409
    data["photos"]=optional(c,p,"compteur")
    assert c.post("/fleet/confirm",headers=a,json=dict(data,confirm_departure=False)).status_code==409
    assert c.post("/fleet/confirm",headers=a,json=data).json()["status"]=="out"


@pytest.mark.parametrize("severe",[False,True])
def test_review_before_release(pair,severe):
    c,pin=pair
    a,p=login(c,pin)
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=photos(c,p))).is_success
    a,p=login(c,pin,"return")
    arrival=dict(report,photos=photos(c,p),checks=[False]+[True]*4,note="Rayure",severe=severe)
    result=c.post("/fleet/confirm",headers=a,json=arrival)
    assert result.json()["status"]==("blocked" if severe else "available")
    assert c.get("/fleet/office/revisions",headers=auth("OPERATOR")).status_code==403
    def office():
        return c.get("/fleet/office",headers=auth()).json()
    def update(**kw):
        return c.post("/fleet/vehicles",json={**office()["vehicles"][0],**kw},headers=auth())
    assert office()["vehicles"][0]["pending_review"]
    if not severe:
        assert c.get("/fleet/drivers?vehicle_id=1&kind=start").json()
        assert update(note="modification").is_success
        assert office()["vehicles"][0]["damage"]=="Rayure"
        assert update(status="blocked").is_success
    assert update(status="available",review_note="  ").status_code==422
    assert update(status="maintenance").is_success
    assert update(status="available").status_code==422
    assert not c.get("/fleet/drivers?vehicle_id=1&kind=start").json()
    assert update(status="available",review_note="Contrôle effectué").is_success
    view=office()
    assert view["changes"][0]["resolved_damage"]=="Rayure"
    assert view["changes"][0]["review_note"]=="Contrôle effectué"
    assert not view["vehicles"][0]["pending_review"]
    assert "review_note" not in view["vehicles"][0]
    assert c.get("/fleet/office/revisions",headers=auth()).json()==[[1,view["vehicles"][0]["revision"]]]
    login(c,pin)


def test_severe_incident_during_trip(pair):
    c,pin=pair
    a,p=login(c,pin)
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=photos(c,p))).is_success
    a,p=login(c,pin,"incident")
    assert c.post("/fleet/confirm",headers=a,json=dict(report,note="Pneu",severe=True)).json()["status"]=="out"
    item=c.get("/fleet/office",headers=auth()).json()["vehicles"][0]
    assert item["pending_review"] and item["damage"]=="Pneu"
    assert c.post("/fleet/vehicles",json=dict(item,status="available",review_note="Test"),headers=auth()).status_code==409
    a,p=login(c,pin,"return")
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=photos(c,p))).json()["status"]=="blocked"


def test_office_hold_and_alert(pair):
    c,pin=pair
    a,p=login(c,pin,"incident")
    assert c.post("/fleet/confirm",headers=a,json=dict(report,note="Rayure")).json()["status"]=="available"
    a,p=login(c,pin)
    def item():
        return c.get("/fleet/office",headers=auth()).json()["vehicles"][0]
    assert item()["pending_review"]
    rev=dict(revision=item()["revision"])
    path="/fleet/vehicles/1/hold"
    assert c.post(path,headers=auth("OPERATOR"),json=rev).status_code==403
    assert c.post(path,headers=auth(),json=rev).is_success
    assert c.post(path,headers=auth(),json=rev).status_code==409
    assert c.post("/fleet/confirm",headers=a,json=report).status_code==403
    assert not c.get("/fleet/drivers?vehicle_id=1&kind=start").json()
    assert c.post("/fleet/vehicles",headers=auth(),json=dict(item(),status="available",review_note="Vérifié")).is_success
    assert not item()["pending_review"]


def test_hold_does_not_interrupt_return(pair):
    c,pin=pair
    a,p=login(c,pin)
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=photos(c,p))).is_success
    a,p=login(c,pin,"return")
    shots=photos(c,p)
    rev=c.get("/fleet/office",headers=auth()).json()["vehicles"][0]["revision"]
    assert c.post("/fleet/vehicles/1/hold",headers=auth(),json=dict(revision=rev)).is_success
    assert c.post("/fleet/confirm",headers=a,json=dict(report,photos=shots)).json()["status"]=="blocked"


def test_close_without_hold(pair):
    c,pin=pair
    a,p=login(c,pin,"incident")
    assert c.post("/fleet/confirm",headers=a,json=dict(report,note="Rayure")).is_success
    v=c.get("/fleet/office",headers=auth()).json()["vehicles"][0]
    assert c.post("/fleet/vehicles",headers=auth(),json=dict(v,review_note="Constat")).is_success
    dashboard=c.get("/fleet/office",headers=auth()).json()
    assert not dashboard["vehicles"][0]["pending_review"]
    assert dashboard["changes"][0]["review_action"]=="close"
    login(c,pin)

def test_mmg_dispatch_two_stops_one_timer(pair, monkeypatch, tmp_path):
    from backend.services import workshop_dispatch_auto as auto
    from datetime import datetime
    monkeypatch.chdir(tmp_path)
    c, pin = pair
    with next_session(c) as db:
        route = m.DeliveryRoute(reference='REC-TOUR', driver_name='Test', vehicle='Fourgon test',
            planned_date=datetime.combine(auto.today(), datetime.min.time()), fleet_vehicle_id=1,
            driver_user_id=1, status='PLANNED')
        db.add(route)
        db.flush()
        for i in [1,2]:
            db.add(m.DeliveryNote(reference=f'BL-DEMO-{i}',client_name='Client fictif',status='ASSIGNED',
                                  delivery_address='Rue fictive',route_id=route.id))
        db.flush()
        auto.plan(db,route)
        db.commit()
        assert 'Rue fictive' not in auto.job(db,route).instructions
    a,p=login(c,pin)
    result=c.post('/fleet/confirm',headers=a,json=dict(report,photos=photos(c,p),reason='Livraison',route_id=1))
    assert result.status_code==200,result.text[:100]
    a,p=login(c,pin,'return')
    sig=dict(signature=bitmap('PNG'))
    assert c.post('/fleet/stops/3',headers=a,json=sig).status_code==403
    for i in [1,2]:
        received=c.post(f'/fleet/stops/{i}',headers=a,json=sig)
        assert received.status_code==200,received.text[:110]
        assert c.post(f'/fleet/stops/{i}',headers=a,json=sig).status_code==403
    assert c.post('/fleet/confirm',headers=a,json=dict(report,photos=photos(c,p),km=140)).is_success
    with next_session(c) as db:
        assert db.get(m.DeliveryRoute,1).status=='COMPLETED'
        assert db.query(m.WorkshopInternalActivity).one().status=='COMPLETED'
        assert all(n.signature_path for n in db.query(m.DeliveryNote).all())
