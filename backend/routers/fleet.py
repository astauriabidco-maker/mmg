"""Fleet office, dedicated PIN terminal and short-lived photo capabilities."""
import base64
import hashlib
import io
import re
import secrets
from datetime import datetime, timezone, timedelta, date
from typing import Literal
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, StrictBool, StrictInt
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError
from .. import models as m
from ..database import get_db
from ..core import security
from .workshop_kiosk import eligible_operator
from ..core.rate_limit import LoginRateLimiter
from ..fleet_schema import Vehicle, Control, Change, Photo

def no_cache(response: Response):
    response.headers["Cache-Control"] = "no-store"

router = APIRouter(prefix="/fleet", tags=["Parc automobile"], dependencies=[Depends(no_cache)])
limiter = LoginRateLimiter()
db_dep = Depends(get_db)

def now():
    return datetime.now(timezone.utc).replace(tzinfo=None)

def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()

def ensure(ok, text, code=409):
    if not ok:
        raise HTTPException(code, text)

def save(db):
    try:
        db.commit()
    except (IntegrityError, StaleDataError):
        db.rollback()
        raise HTTPException(409, "Doublon ou modification simultanée. Actualisez le parc.")

def office_user(user,db):
    current=db.query(m.User).filter_by(username=user["sub"],is_active=True).first()
    ensure(current and current.role==user.get("role"),"Session Bureau expirée.",403)
    ensure(user.get("role") in ("ADMIN","MANAGER","SUPER_ADMIN") and not user.get("kiosk"), "Accès Bureau requis", 403)
    return user["sub"]

def office(current=Depends(security.get_current_user),db=db_dep):
    return office_user(current,db)

def label(u):
    return " ".join(filter(None,[u.first_name,u.last_name])) or u.username

def eligible(u):
    if not u or not u.is_active or u.invitation_status != "ACTIVE":
        return False
    # Workshop PINs are managed by the Bureau. The office password change
    # marker stays set on these accounts even after the PIN is assigned.
    if u.role == "OPERATOR" or u.role in security.SCOPED_WORKSHOP_ROLES:
        return bool(eligible_operator(u) and security.kiosk_pin_hash(u))
    return bool(not u.pin_must_change and u.access_mode in ("PIN", "HYBRID") and u.pin_hash)

def public(v):
    return dict(id=v.id, name=v.data["name"], plate=v.plate, status=v.status,
                km=v.data["km"], fuel=v.data["fuel"])

def ready(db,v):
    r=db.get(m.PlanningResource,v.resource_id)
    day=datetime.now(ZoneInfo("Europe/Paris")).date().isoformat()
    unavailable=m.PlanningResourceUnavailability
    t=now()
    return (r and r.resource_type=="VEHICLE" and r.is_active and r.status=="ACTIVE"
            and v.data["insurance"]>=day and not db.query(unavailable).filter(
                unavailable.resource_id==r.id, unavailable.start_at<=t, unavailable.end_at>t).first())

def allowed(db,v,kind):
    if kind=="return":
        return [v.data.get("owner")] if v.status=="out" else []
    if kind=="start" and (v.status!="available" or not ready(db,v)):
        return []
    return v.data["drivers"]

@router.get("/vehicles")
def vehicles(db=db_dep):
    result=[]
    for v in db.query(Vehicle).order_by(Vehicle.id):
        d=public(v)
        if v.status=="available" and not ready(db,v):
            d["status"]="blocked"
        result.append(d)
    return result

Kind=Literal["start","return","incident"]

@router.get("/drivers")
def drivers(vehicle_id:int,kind:Kind,db=db_dep):
    v=db.get(Vehicle,vehicle_id)
    ensure(v,"Véhicule inconnu",404)
    return [dict(id=u.id,name=label(u)) for u in db.query(m.User).filter(
        m.User.id.in_(allowed(db,v,kind))).order_by(m.User.username) if eligible(u)]

def needs_review(v):
    return bool(v.data.get("damage") or v.data.get("pending_review") or
                v.status in ("incident","review"))


@router.get("/office/revisions")
def revisions(db=db_dep,actor=Depends(office)):
    return [[i,r] for i,r in db.query(Vehicle.id,Vehicle.revision).order_by(Vehicle.id)]


@router.get("/office")
def dashboard(db=db_dep,actor=Depends(office)):
    fleet=db.query(Vehicle).order_by(Vehicle.id).all()
    trips={}
    for c in db.query(Control).filter(Control.completed.isnot(None)).order_by(Control.id):
        if c.kind=="return":
            trips[c.departure_id].update(end=c.completed.isoformat()+"Z",arrival=c.payload)
        else:
            trips[c.id]=dict(id=c.id,vehicle_id=c.vehicle_id,driver=c.payload["driver"],
                reason=c.payload["reason"],start=c.completed.isoformat()+"Z",
                end=c.completed.isoformat()+"Z" if c.kind=="incident" else None,
                departure=c.payload,arrival=None)
    return dict(vehicles=[{**public(v),**v.data,"revision":v.revision,"pending_review":needs_review(v)} for v in fleet],
        users=[dict(id=u.id,name=label(u),pin=eligible(u)) for u in db.query(m.User).filter_by(is_active=True)],
        resources=[dict(id=r.id,name=r.name) for r in db.query(m.PlanningResource).filter_by(
            resource_type="VEHICLE",is_active=True) if r.id not in {v.resource_id for v in fleet}],
        changes=[dict(vehicle_id=c.vehicle_id,actor=c.actor,at=c.at.isoformat()+"Z",**c.snapshot)
            for c in db.query(Change).order_by(Change.id.desc())],
        trips=list(reversed(trips.values())))

class Reading(BaseModel):
    km: StrictInt=Field(ge=0,le=9999999)
    fuel: StrictInt=Field(ge=0,le=100)

class Form(Reading):
    id:int|None=None
    revision:int|None=None
    resource_id:int|None=None
    name:str=Field(max_length=90)
    plate:str=Field(max_length=24)
    status:Literal["available","maintenance","blocked","review","incident"]
    insurance:date
    service:date|Literal[""]=""
    note:str=Field(max_length=1000)
    review_note:str=Field(default="",max_length=1000)
    drivers:list[StrictInt]

@router.post("/vehicles")
def edit(f:Form,actor=Depends(office),db=db_dep):
    plate=re.sub(r"[ -]","",f.plate.upper())
    ensure(re.fullmatch("[A-Z0-9]{3,24}",plate) and f.name.strip(),"Nom ou immatriculation invalide",422)
    ensure(all(eligible(db.get(m.User,i)) for i in f.drivers),"Un conducteur n’a pas de PIN actif.",422)
    if f.id is not None:
        v=db.query(Vehicle).filter_by(id=f.id).with_for_update().first()
        ensure(v and v.status!="out" and v.revision==f.revision,"Fiche modifiée ou véhicule en déplacement.")
        ensure(f.km>=v.data["km"],"Le relevé ne peut pas diminuer.")
        r=db.get(m.PlanningResource,v.resource_id)
    else:
        if f.resource_id:
            r=db.get(m.PlanningResource,f.resource_id)
            ensure(r and r.resource_type=="VEHICLE" and r.is_active,"Ressource invalide")
        else:
            r=m.PlanningResource(name=f.name,code="PARC-"+secrets.token_hex(6),resource_type="VEHICLE")
            db.add(r)
            db.flush()
        v=Vehicle(resource_id=r.id)
        db.add(v)
    pending=f.id is not None and needs_review(v)
    release=pending and f.status=="available" and (
        v.status!="available" or bool(f.review_note.strip()))
    if f.id is not None and v.status=="blocked" and f.status=="available":
        release=True
    if release:
        ensure(f.review_note.strip(),"Indiquez le contrôle effectué avant la remise en service.",422)
    was_unavailable=v.status!="available"
    v.plate=plate
    v.status=f.status
    prior=v.data or {}
    v.data=f.model_dump(mode="json",exclude={"id","revision","plate","status","resource_id","review_note"})
    if not release and (pending or f.status=="blocked"):
        v.data["pending_review"]=True
    if prior.get("damage") and not release:
        v.data["damage"]=prior["damage"]
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409,"Véhicule ou ressource déjà enregistré.")
    snapshot={**v.data,**public(v)}
    if release:
        snapshot.update(review_action="close" if prior.get("damage") and not was_unavailable else "release",review_note=f.review_note.strip(),resolved_damage=prior.get("damage",""))
    db.add(Change(vehicle_id=v.id,actor=actor,at=now(),snapshot=snapshot))
    save(db)
    return public(v)

class Hold(BaseModel):
    revision: StrictInt


@router.post("/vehicles/{vehicle_id}/hold")
def hold(vehicle_id:int, request:Hold, actor=Depends(office), db=db_dep):
    # Lock in the same order as confirm. Preserve an ongoing return inspection.
    returns=db.query(Control).filter_by(vehicle_id=vehicle_id,kind="return",
        revision=request.revision,completed=None).with_for_update().all()
    v=db.query(Vehicle).filter_by(id=vehicle_id).with_for_update().first()
    ensure(v and v.revision==request.revision and v.status in ("out","available")
           and not v.data.get("office_hold"),"Fiche modifiée. Actualisez le parc.")
    if v.status=="out":
        v.data={**v.data,"office_hold":True}
        for c in returns:
            c.revision=v.revision+1
    else:
        v.status="blocked"
        v.data={**v.data,"pending_review":True}
    v.revision+=1
    db.add(Change(vehicle_id=v.id,actor=actor,at=now(),
        snapshot={**v.data,**public(v),"hold_action":True}))
    save(db)
    return public(v)


class Login(BaseModel):
    vehicle_id:int
    user_id:int
    kind:Kind
    pin:str=Field(pattern=r"^[0-9]{4}$",repr=False)

@router.post("/login")
def login(x:Login,request:Request,db=db_dep):
    keys=[("fleet",str(x.user_id)),("fleet-ip",request.client.host if request.client else "-")]
    ensure(not any(limiter.check_blocked(k) for k in keys),"Réessayez plus tard.",429)
    u=db.get(m.User,x.user_id)
    v=db.get(Vehicle,x.vehicle_id)
    if not (v and eligible(u) and u.id in allowed(db,v,x.kind)
            and security.verify_password(x.pin,security.kiosk_pin_hash(u))):
        for k in keys:
            limiter.record_failure(k)
        raise HTTPException(403,"PIN ou accès refusé.")
    limiter.reset(keys[0])
    expired=db.query(Control.id).filter(Control.completed.is_(None),Control.expires<now())
    db.query(Photo).filter(Photo.control_id.in_(expired)).delete(synchronize_session=False)
    db.query(Control).filter(Control.completed.is_(None),Control.expires<now()).delete(synchronize_session=False)
    secret,token=secrets.token_urlsafe(32),secrets.token_urlsafe(32)
    c=Control(vehicle_id=v.id,user_id=u.id,revision=v.revision,kind=x.kind,
        auth=digest(secret),camera=digest(token),expires=now()+timedelta(minutes=15))
    db.add(c)
    save(db)
    from ..services.workshop_dispatch_auto import options
    return dict(**public(v),stops=driver_stops(db,v,u.id) if x.kind=="return" else [],routes=options(db,v,u) if x.kind=="start" else [],secret=secret,token=token,driver=label(u),expires=c.expires.isoformat()+"Z",
        prior=v.data.get("damage",""),reason=v.data.get("reason","") if x.kind=="return" else "")

def driver_stops(db, vehicle, uid):
    route_id = vehicle.data.get("delivery_route")
    if not route_id or vehicle.status != "out" or vehicle.data.get("owner") != uid:
        return []
    route = db.query(m.DeliveryRoute).filter_by(id=route_id, fleet_vehicle_id=vehicle.id,
        status="IN_TRANSIT", driver_user_id=uid).first()
    if not route:
        return []
    return [dict(id=n.id, reference=n.reference, address=n.delivery_address,
                 lines=[dict(reference=l["reference"],quantity=l["quantity"])
                        for l in (n.workshop_manifest or {}).get("lines",[])])
            for n in route.notes if n.status=="IN_TRANSIT"]


class Handover(BaseModel):
    signature: str = Field(min_length=30,max_length=300000,repr=False)


@router.post("/stops/{note_id}")
def sign_stop(note_id:int, payload:Handover, x_fleet_token:str=Header(), db=db_dep):
    from .v2_logistics import mark_delivered
    from ..schemas import DeliveryConfirmRequest
    session,vehicle=active(db,x_fleet_token)
    ensure(session.kind=="return" and any(n["id"]==note_id for n in driver_stops(db,vehicle,session.user_id)),
           "Ce bon ne fait pas partie de votre tournée en cours.",403)
    body=DeliveryConfirmRequest(signature_image=payload.signature)
    mark_delivered(note_id=note_id, user=db.get(m.User,session.user_id), payload=body,db=db)
    return {"ok":True}


def active(db,key,phone=False):
    col=Control.camera if phone else Control.auth
    c=db.query(Control).filter(col==digest(key)).with_for_update().first()
    ensure(c and not c.completed and c.expires>now(),"Session expirée. Reconnectez-vous.",410)
    v=db.query(Vehicle).filter_by(id=c.vehicle_id).with_for_update().one()
    ensure(v.revision==c.revision and eligible(db.get(m.User,c.user_id))
           and c.user_id in allowed(db,v,c.kind),"Accès ou disponibilité modifiés.",403)
    return c,v

def pictures(db,c):
    return dict(db.query(Photo.slot,Photo.id).filter_by(control_id=c.id).all())

def clean(data,fmt):
    try:
        prefix,encoded=data.split(",",1)
        if prefix!="data:image/"+fmt.lower()+";base64":
            raise ValueError()
        with Image.open(io.BytesIO(base64.b64decode(encoded,validate=True))) as im:
            if im.format!=fmt or im.width*im.height>3600000:
                raise ValueError()
            im=ImageOps.exif_transpose(im)
            if fmt=="PNG":
                if im.width>1600 or im.height>650:
                    raise ValueError()
                bg=Image.new("RGBA",im.size,"white")
                bg.alpha_composite(im.convert("RGBA"))
                im=bg.convert("L")
                if im.getextrema()[0]>170 or im.getextrema()[1]<230:
                    raise ValueError()
            im=im.convert("RGB")
            im.info.clear()
            out=io.BytesIO()
            im.save(out,fmt,quality=85)
            return out.getvalue()
    except (OSError,ValueError,Image.DecompressionBombError):
        raise HTTPException(422,"Image invalide ou signature vide.")

REQUIRED_VIEWS = {"avant", "arriere", "gauche", "droite", "compteur"}
OPTIONAL_VIEWS = {"complement", "dommage"}

class Shot(BaseModel):
    slot:Literal["avant","arriere","gauche","droite","compteur","dommage","complement"]
    image:str=Field(max_length=880000)

@router.get("/photo-session")
def session(x_photo_token:str=Header(),db=db_dep):
    c,v=active(db,x_photo_token,True)
    return dict(name=v.data["name"],plate=v.plate,photos=pictures(db,c))

@router.post("/photo-session")
def upload(x:Shot,x_photo_token:str=Header(),db=db_dep):
    c,v=active(db,x_photo_token,True)
    # One optional view. A retake replaces the old classification as well.
    slots = OPTIONAL_VIEWS if x.slot in OPTIONAL_VIEWS else {x.slot}
    db.query(Photo).filter(Photo.control_id == c.id, Photo.slot.in_(slots)).delete()
    db.add(Photo(control_id=c.id,slot=x.slot,content=clean(x.image,"JPEG")))
    db.flush()
    result=dict(name=v.data["name"],plate=v.plate,photos=pictures(db,c))
    save(db)
    return result

@router.get("/photos/{pid}")
def image(pid:int,x_photo_token:str=Header(""),authorization:str=Header(""),db=db_dep):
    if x_photo_token:
        c,_=active(db,x_photo_token,True)
        p=db.query(Photo).filter_by(id=pid,control_id=c.id).first()
    else:
        office_user(security.authenticate_token(authorization.removeprefix("Bearer "),db),db)
        p=db.query(Photo).join(Control,Photo.control_id==Control.id).filter(
            Photo.id==pid,Control.completed.isnot(None)).first()
    ensure(p,"Photo indisponible",404)
    return Response(p.content,media_type="image/jpeg",headers={"Cache-Control":"no-store"})

@router.post("/cancel")
def cancel(x_fleet_token:str=Header(),db=db_dep):
    c=db.query(Control).filter_by(auth=digest(x_fleet_token)).with_for_update().first()
    if c and not c.completed:
        db.query(Photo).filter_by(control_id=c.id).delete()
        db.delete(c)
        save(db)
    return {"ok":True}

class Report(Reading):
    route_id:StrictInt|None=None
    reason:str=Field(max_length=150)
    checks:list[StrictBool]=Field(min_length=5,max_length=5)
    note:str=Field(max_length=800)
    signature:str=Field(max_length=300000,repr=False)
    severe:StrictBool=False
    confirm_departure:StrictBool=False
    photos:dict[str,int]

@router.post("/confirm")
def confirm(x:Report,x_fleet_token:str=Header(),db=db_dep):
    c,v=active(db,x_fleet_token)
    u=db.get(m.User,c.user_id)
    shots=pictures(db,c)
    ensure(x.photos==shots,"Photos modifiées. Vérifiez les photos puis signez à nouveau.")
    ensure(x.km>=v.data["km"],"Kilométrage inférieur au dernier relevé.")
    bad=not all(x.checks) or x.severe or c.kind=="incident" or "dommage" in shots
    ensure(not bad or x.note.strip(),"Décrivez le problème.")
    data=dict(v.data)
    kind=c.kind
    if kind=="start" and bad and not x.severe:
        ensure(x.confirm_departure,"Actualisez la borne pour confirmer le départ avec une anomalie.")
    if kind=="start" and x.severe:
        kind=c.kind="incident"
    ensure(kind=="incident" or REQUIRED_VIEWS.issubset(shots),"Les cinq vues sont nécessaires.")
    signature="data:image/png;base64,"+base64.b64encode(clean(x.signature,"PNG")).decode()
    reason=x.reason.strip()
    if kind=="start":
        ensure(reason,"Précisez le motif.")
        db.query(m.User).filter_by(id=u.id).with_for_update().one()
        ensure(not any(w.data.get("owner")==u.id for w in db.query(Vehicle).filter_by(status="out")),
               "Restituez d’abord votre véhicule en cours.")
        from ..services.workshop_dispatch_auto import depart, options
        if x.route_id is not None:
            route=db.query(m.DeliveryRoute).filter_by(id=x.route_id).with_for_update().first()
            depart(db, route, v, u)
            data["delivery_route"]=route.id
            reason="Livraison MMG · "+route.reference
        elif reason=="Livraison" and options(db,v,u):
            raise HTTPException(409,"Sélectionnez la tournée du jour.")
        v.status="out"
        data.update(owner=u.id,trip=c.id,reason=reason)
    elif kind=="return":
        if "delivery_route" in data:
            from ..services.workshop_dispatch_auto import returned
            returned(db,data.pop("delivery_route"))
        reason=data.pop("reason")
        c.departure_id=data.pop("trip")
        data.pop("owner")
        hold=data.pop("office_hold",False)
        v.status="blocked" if x.severe or data.get("unsafe") or hold else "available"
        if hold:
            data["pending_review"]=True
        data.pop("flag",None)
        data.pop("unsafe",None)
    else:
        reason="Incident"
        if v.status=="out":
            data.update(flag=True,unsafe=x.severe or data.get("unsafe",False))
        elif x.severe and v.status!="maintenance":
            v.status="blocked"
    if bad:
        data["damage"]=x.note.strip()
    if kind!="incident":
        data.update(km=x.km,fuel=x.fuel)
    v.data=data
    v.revision+=1
    c.completed=now()
    c.camera=c.auth=None
    c.payload=dict(km=x.km,fuel=x.fuel,checks=x.checks,note=x.note,reason=reason,driver=label(u),
        plate=v.plate,severe=x.severe,photos=list(shots.values()),views=shots,signature=signature)
    save(db)
    return dict(status=v.status,kind=kind)


# Maintenance: an explicit link prevents matching two vehicles by a similar name.
from ..fleet_links import FleetSource
from ..services import workshop_execution as execution


class FleetBinding(BaseModel):
    source_id: StrictInt
    month: date


def fleet_source_query(db, identity, vehicle_id, kind, month):
    actor = office_user(identity, db)
    security.assert_permission(db, identity, "SALES_EDIT")
    ensure(month.day == 1, "Sélectionnez le premier jour du mois.", 422)
    ensure(db.get(Vehicle, vehicle_id), "Véhicule introuvable.", 404)
    end = (month + timedelta(days=32)).replace(day=1)
    if kind == "activity":
        worker = db.query(m.User).filter_by(username=actor).one()
        execution.require(db, worker, "planning:assign", "PROD_EDIT")
        model, key = m.WorkshopInternalActivity, FleetSource.activity_id
        def boundary(day):
            return datetime.combine(day, datetime.min.time(), ZoneInfo("Europe/Paris")).astimezone(timezone.utc).replace(tzinfo=None)
        query = db.query(model).filter(model.status == "COMPLETED", model.category == "vehicles",
            model.completed_at >= boundary(month), model.completed_at < boundary(end))
    else:
        security.assert_permission(db, identity, "purchases.invoice.manage")
        model, key = m.SupplierInvoice, FleetSource.invoice_id
        query = db.query(model).filter(model.status.in_(("TO_PAY", "PARTIAL", "PAID")),
            model.issue_date >= datetime.combine(month, datetime.min.time()),
            model.issue_date < datetime.combine(end, datetime.min.time()), model.total_amount.isnot(None))
    return actor, query, model, key


@router.get("/office/{vehicle_id}/sources/{kind}")
def fleet_sources(vehicle_id: int, kind: Literal["activity", "invoice"], month: date,
                  identity=Depends(security.get_current_user), db=db_dep):
    _, query, model, key = fleet_source_query(db, identity, vehicle_id, kind, month)
    query = query.add_entity(FleetSource).outerjoin(FleetSource, key == model.id).filter(
        (FleetSource.id.is_(None)) | (FleetSource.vehicle_id == vehicle_id))
    results = []
    if kind == "activity":
        query = query.add_entity(m.User).outerjoin(m.User, m.User.id == model.assignee_id)
        for task, link, person in query.order_by(model.completed_at.desc()).all():
            results.append(dict(id=task.id, linked=bool(link), name=task.title,
                day=task.completed_at.replace(tzinfo=timezone.utc).astimezone(ZoneInfo("Europe/Paris")).date(),
                person=label(person) if person else "Salarié non renseigné", elapsed_ms=task.elapsed_ms))
    else:
        for bill, link in query.order_by(model.issue_date.desc()).all():
            results.append(dict(id=bill.id, linked=bool(link), name=bill.supplier,
                day=bill.issue_date.date(), reference=bill.supplier_reference or bill.reference,
                amount_cents=int(bill.total_amount * 100)))
    return results


@router.post("/office/{vehicle_id}/sources/{kind}")
def bind_fleet_source(vehicle_id: int, kind: Literal["activity", "invoice"], body: FleetBinding,
                      identity=Depends(security.get_current_user), db=db_dep):
    actor, query, model, key = fleet_source_query(db, identity, vehicle_id, kind, body.month)
    source = query.filter(model.id == body.source_id).with_for_update().first()
    ensure(source, "Source indisponible pour cette période. Actualisez la liste.", 409)
    ensure(not db.query(FleetSource.id).filter(key == source.id).first(),
           "Déjà rattaché à un véhicule. Actualisez la liste.", 409)
    if kind == "invoice":
        for ref in (source.supplier_reference, source.reference):
            if ref:
                ensure(not db.query(FleetEntry.id).filter_by(receipt_key=ref_key(source.supplier or "", ref)).first(),
                       "Ce justificatif est déjà enregistré comme dépense.")
    db.add(FleetSource(vehicle_id=vehicle_id, actor=actor, linked_at=now(), **{key.key: source.id}))
    save(db)
    return {"linked": True}


from uuid import UUID
from sqlalchemy.orm import defer
from ..fleet_links import FleetEntry


class EntryForm(BaseModel):
    request_id: UUID
    kind: Literal["Entretien", "Réparation", "Carburant", "Péage", "Assurance", "Autre"]
    title: str = Field(min_length=1, max_length=120)
    vendor: str = Field(min_length=1, max_length=120)
    day: date
    cents: StrictInt = Field(ge=0, le=99999999)
    planned: StrictBool
    reference: str = Field(default="", max_length=80)


def expense_auth(identity, db, vehicle_id):
    actor = office_user(identity, db)
    security.assert_permission(db, identity, "SALES_EDIT")
    security.assert_permission(db, identity, "purchases.invoice.manage")
    ensure(db.get(Vehicle, vehicle_id), "Véhicule introuvable.", 404)
    return actor


def ref_key(vendor, ref):
    return digest(' '.join(vendor.casefold().split())+'|'+''.join(ref.casefold().split()))


def check_receipt(db, vendor, ref):
    ensure(ref.strip(), "Indiquez le numéro du justificatif.", 422)
    key = ref_key(vendor, ref)
    rows = db.query(m.SupplierInvoice.supplier, m.SupplierInvoice.reference,
                    m.SupplierInvoice.supplier_reference).filter(m.SupplierInvoice.status != "CANCELLED")
    ensure(not any(key == ref_key(name or '', value) for name, a, b in rows for value in (a,b) if value),
           "Facture existante. Utilisez le rattachement depuis Achats.")
    return key


@router.get("/office/{vehicle_id}/entries")
def entries(vehicle_id: int, month: date, identity=Depends(security.get_current_user), db=db_dep):
    expense_auth(identity, db, vehicle_id)
    rows = db.query(FleetEntry, FleetEntry.attachment.isnot(None)).options(defer(FleetEntry.attachment)).filter(
        FleetEntry.vehicle_id == vehicle_id).order_by(FleetEntry.id.desc())
    return [dict(**row.data, id=row.id, state=row.state, has_file=has_file)
            for row, has_file in rows if row.state == "PLANNED" or row.data["day"][:7] == month.isoformat()[:7]]


@router.post("/office/{vehicle_id}/entries")
def create_entry(vehicle_id: int, form: EntryForm, identity=Depends(security.get_current_user), db=db_dep):
    actor = expense_auth(identity, db, vehicle_id)
    ensure(form.title.strip() and form.vendor.strip(), "Complétez la description et le prestataire.", 422)
    ensure(form.planned or form.day <= datetime.now(ZoneInfo("Europe/Paris")).date(), "Date future.", 422)
    key = None if form.planned else check_receipt(db, form.vendor, form.reference)
    db.add(FleetEntry(vehicle_id=vehicle_id, actor=actor, created_at=now(), request_id=str(form.request_id),
                      data=form.model_dump(mode="json",exclude={"request_id","planned"}),
                      state="PLANNED" if form.planned else "EXPENSE", receipt_key=key))
    save(db)
    return {"ok": True}


class CloseForm(BaseModel):
    day: date
    km: StrictInt = Field(ge=0, le=9999999)


@router.post("/office/{vehicle_id}/entries/{entry_id}/complete")
def finish_entry(vehicle_id:int, entry_id:int, form:CloseForm, identity=Depends(security.get_current_user), db=db_dep):
    actor = expense_auth(identity, db, vehicle_id)
    row = db.query(FleetEntry).filter_by(id=entry_id,vehicle_id=vehicle_id).with_for_update().first()
    ensure(row and row.state=="PLANNED","Intervention déjà terminée ou introuvable.")
    ensure(form.day<=datetime.now(ZoneInfo("Europe/Paris")).date(),"Date future.",422)
    row.data={**row.data,"planned_day":row.data["day"],"day":form.day.isoformat(),"km":form.km,"closed_by":actor}
    row.state="DONE"
    save(db)
    return {"ok":True}


@router.post("/office/{vehicle_id}/entries/{entry_id}/receipt")
async def attach_ticket(vehicle_id:int,entry_id:int,request:Request,identity=Depends(security.get_current_user),db=db_dep):
    expense_auth(identity,db,vehicle_id)
    content=bytearray()
    async for chunk in request.stream():
        ensure(len(content)+len(chunk)<=4000000,"Fichier trop volumineux (4 Mo maximum).",413)
        content.extend(chunk)
    ensure(content.startswith((b'%PDF-',b'\xff\xd8\xff',b'\x89PNG\r\n\x1a\n')),"Fichier PDF, JPEG ou PNG requis.",422)
    row=db.query(FleetEntry).filter_by(id=entry_id,vehicle_id=vehicle_id).with_for_update().first()
    ensure(row and row.state=="EXPENSE" and not row.attachment,"Justificatif déjà renseigné ou dépense absente.")
    row.attachment=bytes(content)
    save(db)
    return {"ok":True}


@router.get("/office/{vehicle_id}/entries/{entry_id}/receipt")
def receipt(vehicle_id:int,entry_id:int,identity=Depends(security.get_current_user),db=db_dep):
    expense_auth(identity,db,vehicle_id)
    row=db.query(FleetEntry).filter_by(id=entry_id,vehicle_id=vehicle_id).first()
    ensure(row and row.attachment,"Justificatif absent.",404)
    ext="pdf" if row.attachment.startswith(b"%PDF-") else "png" if row.attachment.startswith(b"\x89PNG") else "jpg"
    return Response(content=row.attachment,media_type="application/octet-stream",headers={
        "Content-Disposition":f'attachment; filename="justificatif-{entry_id}.{ext}"',
        "Cache-Control":"no-store","X-Content-Type-Options":"nosniff"})

