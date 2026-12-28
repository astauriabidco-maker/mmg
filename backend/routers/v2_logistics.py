from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from sqlalchemy.exc import IntegrityError
from ..services.workshop_delivery import delivered_ids, remaining
from ..services import workshop_execution as workshop, workshop_supervision as supervision
from ..services.document_issuer import current_issuer
from sqlalchemy.orm import Session, joinedload
from typing import List, Optional
from datetime import datetime, date
import os

from ..database import get_db
from .. import models, schemas
from ..core import security, uploads
from ..core.time import utcnow
from ..services.delivery_details import populate_delivery_details

def logistics_access(current=Depends(security.get_current_user), db: Session = Depends(get_db)):
    user = workshop.actor(db, current)
    if current.get("kiosk") or user.role in {"OPERATOR", "DEBIT_OPERATOR", "QUALITY_CONTROLLER", "WORKSHOP_LEAD"}:
        raise HTTPException(403, "Accès logistique interdit depuis l’atelier")
    return user


router = APIRouter(
    prefix="/v2/logistics",
    tags=["logistics"],
    dependencies=[Depends(logistics_access)],
)

FINAL_NOTE_STATUSES = {"DELIVERED", "RETURNED", "CANCELLED"}


def _serialize_queue_item(note: models.DeliveryNote) -> dict:
    route = note.route
    status = note.status or "READY"
    blockers: list[str] = []
    signals: list[str] = []
    today = utcnow().date()

    if not (note.delivery_address or "").strip():
        blockers.append("ADDRESS_MISSING")
    if not (note.contact_phone or "").strip():
        signals.append("CONTACT_MISSING")
    if route:
        signals.append(f"ROUTE_{route.status or 'UNKNOWN'}")
        if (
            route.planned_date
            and route.planned_date.date() < today
            and status not in FINAL_NOTE_STATUSES
        ):
            blockers.append("LATE_DELIVERY")
    elif not (note.workshop_manifest or {}).get("pickup"):
        signals.append("NEEDS_ROUTE")

    if status in {"ISSUE", "RETURNED"}:
        next_action = "HANDLE_ISSUE"
        priority = "CRITICAL"
    elif blockers:
        next_action = "COMPLETE_DELIVERY_INFO"
        priority = "CRITICAL"
    elif status == "READY":
        next_action = "ASSIGN_ROUTE"
        priority = "URGENT"
    elif status == "ASSIGNED":
        next_action = "START_ROUTE"
        priority = "TO_PLAN"
    elif status == "IN_TRANSIT":
        next_action = "COLLECT_SIGNATURE"
        priority = "URGENT"
    elif status == "DELIVERED" and not note.signed_at and not (note.workshop_manifest or {}).get("receipt"):
        next_action = "ARCHIVE_PROOF"
        priority = "TO_PLAN"
    else:
        next_action = "CLOSE"
        priority = "DONE"

    if note.signed_at:
        signals.append("SIGNED")

    return {
        "note_id": note.id,
        "pickup": (note.workshop_manifest or {}).get("pickup"),
        "receipt": (note.workshop_manifest or {}).get("receipt"),
        "workshop_lines": (note.workshop_manifest or {}).get("lines"),
        "reference": note.reference,
        "client_name": note.client_name,
        "delivery_address": note.delivery_address,
        "contact_phone": note.contact_phone,
        "delivery_notes": note.delivery_notes,
        "status": status,
        "route_id": route.id if route else None,
        "route_reference": route.reference if route else None,
        "route_status": route.status if route else None,
        "planned_date": route.planned_date.isoformat() if route and route.planned_date else None,
        "driver_name": route.driver_name if route else None,
        "sale_order_id": note.sale_order_id,
        "order_id": note.order_id,
        "signed_at": note.signed_at.isoformat() if note.signed_at else None,
        "signature_path": note.signature_path,
        "next_action": next_action,
        "priority": priority,
        "blockers": blockers,
        "signals": signals,
    }


def _queue_sort_key(item: dict) -> tuple[int, str]:
    priority_rank = {
        "CRITICAL": 0,
        "URGENT": 1,
        "TO_PLAN": 2,
        "DONE": 3,
    }
    return priority_rank.get(item["priority"], 9), item.get("reference") or ""


def generate_route_ref(db: Session):
    year = utcnow().year
    count = db.query(models.DeliveryRoute).filter(models.DeliveryRoute.reference.like(f"ROUTE-{year}-%")).count()
    return f"ROUTE-{year}-{count + 1:04d}"

@router.get("/routes", response_model=List[schemas.DeliveryRouteResponse])
def get_routes(db: Session = Depends(get_db), user=Depends(logistics_access)):
    rows = db.query(models.DeliveryRoute)
    if user.role == "DRIVER":
        rows = rows.filter_by(driver_user_id=user.id)
    return rows.order_by(models.DeliveryRoute.planned_date.asc()).all()


@router.get("/queue")
def get_logistics_queue(db: Session = Depends(get_db)):
    notes = (
        db.query(models.DeliveryNote)
        .options(joinedload(models.DeliveryNote.route))
        .order_by(models.DeliveryNote.id.desc())
        .all()
    )
    routes = db.query(models.DeliveryRoute).all()
    items = sorted((_serialize_queue_item(note) for note in notes), key=_queue_sort_key)
    summary = {
        "total_notes": len(items),
        "ready_count": sum(1 for item in items if item["status"] == "READY"),
        "assigned_count": sum(1 for item in items if item["status"] == "ASSIGNED"),
        "in_transit_count": sum(1 for item in items if item["status"] == "IN_TRANSIT"),
        "delivered_count": sum(1 for item in items if item["status"] == "DELIVERED"),
        "issue_count": sum(1 for item in items if item["status"] in {"ISSUE", "RETURNED"}),
        "blocked_count": sum(1 for item in items if item["blockers"]),
        "needs_route_count": sum(1 for item in items if item["next_action"] == "ASSIGN_ROUTE"),
        "proof_missing_count": sum(1 for item in items if item["next_action"] == "ARCHIVE_PROOF"),
        "planned_routes": sum(1 for route in routes if route.status == "PLANNED"),
        "in_transit_routes": sum(1 for route in routes if route.status == "IN_TRANSIT"),
        "completed_routes": sum(1 for route in routes if route.status == "COMPLETED"),
    }
    return {
        "summary": summary,
        "items": items,
    }

@router.get("/dispatch-options")
def dispatch_options(planned_date: date, start_minute: Optional[int] = None, end_minute: Optional[int] = None, exclude_route_id: Optional[int] = None, db: Session = Depends(get_db), role: str = Depends(security.get_current_user_role)):
    if role not in ["ADMIN", "MANAGER"]:
        raise HTTPException(403, "Non autorisé")
    from ..services.logistics_fleet import candidates
    return candidates(db, planned_date, start_minute, end_minute, exclude_route_id)


@router.post("/routes", response_model=schemas.DeliveryRouteResponse)
def create_route(route: schemas.DeliveryRouteCreate, db: Session = Depends(get_db), role: str = Depends(security.get_current_user_role)):
    if role not in ["ADMIN", "MANAGER"]:
        raise HTTPException(status_code=403, detail="Non autorisé")

    if not route.driver_name.strip() or not route.vehicle.strip() or not route.note_ids:
        raise HTTPException(400, "Chauffeur, véhicule, date et au moins un BL sont requis.")
    driver_name, vehicle = route.driver_name, route.vehicle
    if any(x is not None for x in (route.fleet_vehicle_id, route.driver_user_id, route.start_minute, route.end_minute)):
        if route.fleet_vehicle_id is None or route.driver_user_id is None:
            raise HTTPException(422, "Sélectionnez le véhicule et son conducteur.")
        from ..services.logistics_fleet import selected
        driver_name, vehicle = selected(db, route.fleet_vehicle_id, route.driver_user_id, route.planned_date.date(), route.start_minute, route.end_minute)
    notes = db.query(models.DeliveryNote).filter(models.DeliveryNote.id.in_(route.note_ids)).with_for_update().all()
    if len(notes) != len(set(route.note_ids)):
        raise HTTPException(404, "Un BL sélectionné est introuvable.")
    for note in sorted(notes, key=lambda n: n.order_id or 0):
        check_workshop_note(db, note)
    if any(note.status != "READY" or note.route_id for note in notes):
        raise HTTPException(409, "Un BL sélectionné est déjà affecté ou n'est plus prêt.")
    if any(not (note.delivery_address or "").strip() for note in notes):
        raise HTTPException(400, "Complétez l'adresse de livraison de chaque BL avant de planifier.")

    if any(n.workshop_manifest for n in notes) and not route.fleet_vehicle_id:
        raise HTTPException(409, "Choisissez un véhicule MMG Auto ou un enlèvement externe.")
    new_route = models.DeliveryRoute(
        reference=generate_route_ref(db),
        driver_name=driver_name,
        vehicle=vehicle,
        planned_date=route.planned_date,
        fleet_vehicle_id=route.fleet_vehicle_id, driver_user_id=route.driver_user_id,
        start_minute=route.start_minute, end_minute=route.end_minute,
        status="PLANNED"
    )
    db.add(new_route)
    db.flush()

    # Assign notes
    if route.note_ids:
        for note in notes:
            note.route_id = new_route.id
            note.status = "ASSIGNED"
            
    if new_route.driver_user_id:
        from ..services.workshop_dispatch_auto import plan
        plan(db, new_route)
    db.commit()
    db.refresh(new_route)
    return new_route

@router.get("/notes/ready", response_model=List[schemas.DeliveryNoteResponse])
def get_ready_notes(db: Session = Depends(get_db)):
    return db.query(models.DeliveryNote).filter(models.DeliveryNote.status == "READY").all()


@router.patch("/notes/{note_id}", response_model=schemas.DeliveryNoteResponse)
def update_note(note_id: int, payload: schemas.DeliveryNoteUpdate, db: Session = Depends(get_db), role: str = Depends(security.get_current_user_role)):
    if role not in {"ADMIN", "MANAGER"}:
        raise HTTPException(403, "Non autorisé")
    note = db.get(models.DeliveryNote, note_id)
    if not note:
        raise HTTPException(404, "BL non trouvé")
    if note.status not in {"READY", "ASSIGNED"}:
        raise HTTPException(409, "Les coordonnées ne sont plus modifiables après le départ.")
    if payload.restore_from_source:
        populate_delivery_details(db, note)
    for field in ("delivery_address", "contact_phone"):
        if field in payload.model_fields_set:
            setattr(note, field, (getattr(payload, field) or "").strip() or None)
    db.commit()
    db.refresh(note)
    return note

@router.post("/notes/{note_id}/deliver", response_model=schemas.DeliveryNoteResponse)
def mark_delivered(note_id: int, user=Depends(logistics_access), payload: Optional[schemas.DeliveryConfirmRequest] = None, db: Session = Depends(get_db)):
    # Serialize confirmation and protect the first signature from concurrent submissions.
    note = db.query(models.DeliveryNote).filter(models.DeliveryNote.id == note_id).with_for_update().first()
    if not note:
        raise HTTPException(404, "BL non trouvé")
        
    if user.role == "DRIVER" and (not note.route or note.route.driver_user_id != user.id):
        raise HTTPException(403, "Tournée non attribuée.")
    check_workshop_note(db, note)
    if note.status in FINAL_NOTE_STATUSES:
        raise HTTPException(409, "Bon déjà clôturé.")
    if note.workshop_manifest and (note.status != "IN_TRANSIT" or not note.route_id):
        raise HTTPException(409, "La tournée doit être en cours.")
    if note.workshop_manifest and not (payload and payload.signature_image):
        raise HTTPException(422, "Signature du destinataire requise.")
    populate_delivery_details(db, note)
    note.status = "DELIVERED"
    note.signed_at = utcnow()
    
    # Persiste la signature client (base64) sous uploads/delivery/ — même
    # pipeline allowlisté/borné que les autres uploads (backend/core/uploads.py).
    if payload and payload.signature_image:
        content, extension = uploads.decode_base64_upload(payload.signature_image)
        directory = os.path.join("uploads", "delivery")
        os.makedirs(directory, exist_ok=True)
        filename = uploads.generate_safe_filename(extension, prefix="sig_")
        file_path = os.path.join(directory, filename)
        with open(file_path, "wb") as signature_file:
            signature_file.write(content)
        note.signature_path = file_path.replace(os.sep, "/")
    
    # Check if route is fully delivered
    if note.route_id:
        db.flush()
        route = db.query(models.DeliveryRoute).filter(models.DeliveryRoute.id == note.route_id).with_for_update().first()
        if route:
            all_delivered = all(n.status == "DELIVERED" for n in route.notes)
            if all_delivered:
                route.status = "COMPLETED"

    finish_sale(db, note)
    db.commit()
    db.refresh(note)
    return note


def finish_sale(db, note):
    if note.sale_order_id:
        db.flush()
        orders = db.query(models.Order).filter(models.Order.sale_order_id == note.sale_order_id).all()
        delivered_order_ids = delivered_ids(db, note.sale_order_id, orders)
        if orders and all(order.id in delivered_order_ids for order in orders):
            sale = db.get(models.SaleOrder, note.sale_order_id)
            if sale and sale.status != "CANCELLED":
                sale.status = "DELIVERED"
                

@router.post("/routes/{route_id}/reschedule", response_model=schemas.DeliveryRouteResponse)
def reschedule(route_id: int, change: schemas.DeliveryRouteCreate, db: Session = Depends(get_db),
               role: str = Depends(security.get_current_user_role)):
    if role not in ["ADMIN", "MANAGER"]:
        raise HTTPException(403, "Non autorisé")
    route = db.query(models.DeliveryRoute).filter_by(id=route_id).with_for_update().first()
    if not route or route.status != "PLANNED" or change.revision != (route.revision or 0):
        raise HTTPException(409, "Tournée modifiée ou démarrée. Actualisez le planning.")
    if not change.fleet_vehicle_id or not change.driver_user_id or change.start_minute is None:
        raise HTTPException(422, "Véhicule, chauffeur et horaires requis.")
    if sorted(change.note_ids) != sorted(note.id for note in route.notes):
        raise HTTPException(409, "Les bons de cette tournée ont changé.")
    from ..services.logistics_fleet import selected
    route.driver_name, route.vehicle = selected(db, change.fleet_vehicle_id, change.driver_user_id,
        change.planned_date.date(), change.start_minute, change.end_minute, route.id)
    route.fleet_vehicle_id, route.driver_user_id = change.fleet_vehicle_id, change.driver_user_id
    route.planned_date = change.planned_date
    route.start_minute, route.end_minute = change.start_minute, change.end_minute
    from ..services.workshop_dispatch_auto import plan
    for note in route.notes:
        check_workshop_note(db, note)
    plan(db, route)
    route.revision = (route.revision or 0) + 1
    db.commit()
    db.refresh(route)
    return route


@router.post("/routes/{route_id}/start")
def start_route(route_id: int, db: Session = Depends(get_db)):
    route = db.query(models.DeliveryRoute).filter(models.DeliveryRoute.id == route_id).with_for_update().first()
    if not route:
        raise HTTPException(404, "Tournée non trouvée")
    for note in sorted(route.notes, key=lambda n: n.order_id or 0):
        check_workshop_note(db, note)
    if route.status != "PLANNED":
        raise HTTPException(409, "Tournée déjà démarrée ou clôturée.")
    if route.fleet_vehicle_id is not None:
        from ..services.workshop_dispatch_auto import job
        if job(db, route):
            raise HTTPException(409, "Le conducteur doit signer le départ de cette tournée sur MMG Auto.")
        from ..services.logistics_fleet import selected
        selected(db, route.fleet_vehicle_id, route.driver_user_id, route.planned_date.date(),
                 route.start_minute, route.end_minute, route.id, departing=True)
    route.status = "IN_TRANSIT"
    for note in route.notes:
        if note.status == "ASSIGNED":
            note.status = "IN_TRANSIT"
    db.commit()
    return {"status": "success"}


class WorkshopNote(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    quantities: dict[int, StrictInt] = Field(min_length=1)
    expected_revision: StrictInt = Field(ge=1)
    client_name: str = Field(min_length=1, max_length=180)
    delivery_address: str = Field(min_length=1, max_length=450)
    contact_phone: str = Field(default="", max_length=50)


def check_release(db, batch, requested=None):
    if (batch.bureau_review or {}).get("delivery_closure"):
        raise HTTPException(409, "Dossier clôturé sans livraison.")
    from ..services.workshop_subcontract import pending_position_ids
    allowed = supervision.approved_position_ids(db, batch) - pending_position_ids(db, batch)
    allowed -= {p.id for p in batch.positions if workshop.position_technical_hold(p)}
    if batch.status in {"DRAFT", "CANCELLED"} or not allowed or (requested and not requested <= allowed):
        raise HTTPException(409, "Visa atelier valide requis pour chaque position, sans reprise ni retenue technique.")
    return allowed


def check_workshop_note(db, note):
    manifest = note.workshop_manifest or {}
    if manifest or note.reference.startswith("BL-AT-"):
        ids = {line["id"] for line in manifest.get("lines", [])} or {note.order_id}
        if not note.order or not note.order.batch_id or note.order_id not in ids:
            raise HTTPException(409, "Bon sans position correspondante.")
        check_release(db, workshop.batch_by_id(db, note.order.batch_id, lock=True), ids)


class Receipt(BaseModel):
    proof: str = Field(min_length=3, max_length=160)


@router.post("/notes/{note_id}/external/{step}")
def pickup(note_id: int, step: str, receipt: Receipt, db: Session = Depends(get_db),
           user=Depends(logistics_access)):
    if user.role not in {"ADMIN", "MANAGER"}:
        raise HTTPException(403, "Réservé au Bureau")
    proof = receipt.proof.strip()
    if len(proof) < 3 or step not in ("pickup", "receipt"):
        raise HTTPException(422, "Indiquez la référence du justificatif.")
    note = db.query(models.DeliveryNote).filter_by(id=note_id).with_for_update().first()
    if not note or not note.workshop_manifest or note.route_id:
        raise HTTPException(409, "Ce bon ne peut pas être remis à un transporteur externe.")
    check_workshop_note(db, note)
    prior = note.workshop_manifest.get("pickup")
    if step == "pickup":
        if prior or note.status != "READY":
            raise HTTPException(409, "Ce bon n’est plus disponible.")
        note.status = "IN_TRANSIT"
    elif not prior or note.status != "IN_TRANSIT":
        raise HTTPException(409, "Enlèvement non confirmé ou bon déjà livré.")
    note.workshop_manifest = {**note.workshop_manifest,
        step: dict(by=user.username, at=utcnow().isoformat(), proof=proof)}
    if step == "receipt":
        note.status = "DELIVERED"
        finish_sale(db, note)
    db.commit()
    return {"status": note.status}


def prepare_note(db, user, batch_id, lock=False):
    if user.role not in {"ADMIN", "MANAGER"}:
        raise HTTPException(403, "Réservé au Bureau")
    workshop.require(db, user, "SALES_EDIT")
    batch = workshop.batch_by_id(db, batch_id, lock=lock)
    allowed = check_release(db, batch)
    positions = {p.id: p for p in batch.positions}
    notes = db.query(models.DeliveryNote).filter(
        models.DeliveryNote.order_id.in_(positions.keys()),
        models.DeliveryNote.status != "CANCELLED").order_by(models.DeliveryNote.id.desc()).all()
    lines = [r for r in remaining(batch, notes) if r["id"] in allowed]
    if not lines:
        raise HTTPException(409, "Toutes les quantités figurent déjà sur un bon.")
    sources = []
    for p in positions.values():
        candidate = models.DeliveryNote(order_id=p.id, sale_order_id=p.sale_order_id)
        populate_delivery_details(db, candidate)
        sources.append(candidate)
    sales = {n.sale_order_id for n in sources}
    if len(sales) != 1:
        raise HTTPException(409, "Plusieurs commandes commerciales liées. Vérifiez le dossier.")
    sale_id = sales.pop()
    if sale_id:
        sale = db.get(models.SaleOrder, sale_id)
        if not sale or sale.status == "CANCELLED":
            raise HTTPException(409, "Commande commerciale absente ou annulée.")
        if db.query(models.DeliveryNote).filter_by(sale_order_id=sale_id, order_id=None).filter(
                models.DeliveryNote.status != "CANCELLED").first():
            raise HTTPException(409, "Un bon global existe pour cette commande.")
    def common(field):
        values = {getattr(n, field) for n in sources if getattr(n, field)}
        return values.pop() if len(values) == 1 else None
    previous = notes[0] if notes else None
    note = models.DeliveryNote(sale_order_id=sale_id, status="DRAFT",
        client_name=(previous and previous.client_name) or batch.client_name or
                    (sale_id and sale.client_name) or positions[lines[0]["id"]].client_name,
        delivery_address=(previous and previous.delivery_address) or common("delivery_address"),
        contact_phone=(previous and previous.contact_phone) or common("contact_phone"))
    note.workshop_manifest = dict(batch_id=batch.id, reference=batch.reference, lines=lines)
    return batch, note


class CloseWithoutDelivery(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_revision: StrictInt = Field(ge=1)
    reason: str = Field(min_length=1, max_length=500)


@router.post("/workshop/{batch_id}/close-without-delivery")
def close_without_delivery(batch_id: int, payload: CloseWithoutDelivery, db: Session = Depends(get_db),
                           user=Depends(logistics_access)):
    batch, draft = prepare_note(db, user, batch_id, lock=True)
    review = batch.bureau_review or {}
    visa = supervision.approval(batch)
    if (batch.status != "DONE" or not visa.get("approved") or visa.get("rework")
            or len(draft.workshop_manifest["lines"]) != len(batch.positions)):
        raise HTTPException(409, "Le visa complet du dossier est requis.")
    ids = [p.id for p in batch.positions]
    if db.query(models.DeliveryNote).filter(models.DeliveryNote.order_id.in_(ids),
                                             models.DeliveryNote.status != "CANCELLED").first():
        raise HTTPException(409, "Un bon existe déjà pour ce dossier.")
    if batch.revision != payload.expected_revision:
        raise HTTPException(409, "Dossier modifié. Actualisez avant de clôturer.")
    workshop.touch(db, batch, payload.expected_revision, username=user.username)
    closure = dict(reason=payload.reason, by=user.username, at=utcnow().isoformat(),
                   revision=batch.revision)
    batch.bureau_review = {**review, "delivery_closure": closure}
    db.commit()
    return closure


@router.get("/workshop/{batch_id}")
def preview_workshop_note(batch_id: int, db: Session = Depends(get_db), user=Depends(logistics_access)):
    batch, note = prepare_note(db, user, batch_id)
    return dict(expected_revision=batch.revision, client_name=note.client_name or "",
                delivery_address=note.delivery_address or "", contact_phone=note.contact_phone or "",
                lines=note.workshop_manifest["lines"])


def select_lines(note, quantities):
    rows = note.workshop_manifest["lines"]
    if (set(quantities) != {r["id"] for r in rows} or
            any(not 0 <= quantities[r["id"]] <= r["quantity"] for r in rows)
            or not any(quantities.values())):
        raise HTTPException(409, "Vérifiez les quantités restantes et sélectionnez au moins une pièce.")
    selected = [dict(r, quantity=quantities[r["id"]]) for r in rows if quantities[r["id"]]]
    note.workshop_manifest = {**note.workshop_manifest, "lines": selected}
    note.order_id = selected[0]["id"]


@router.post("/workshop/{batch_id}", status_code=201)
def create_workshop_note(batch_id: int, payload: WorkshopNote, db: Session = Depends(get_db),
                         user=Depends(logistics_access)):
    batch, note = prepare_note(db, user, batch_id, lock=True)
    select_lines(note, payload.quantities)
    workshop.touch(db, batch, payload.expected_revision, username=user.username)
    note.reference = f"BL-AT-{batch.id}-G{batch.revision}"
    note.status = "READY"
    note.workshop_manifest.update(validated_by=user.username, validated_at=utcnow().isoformat())
    note.issuer_snapshot = current_issuer(db)
    note.client_name = payload.client_name
    note.delivery_address = payload.delivery_address
    note.contact_phone = payload.contact_phone or None
    db.add(note)
    try:
        db.flush()
        result = dict(note_id=note.id, reference=note.reference)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Création en conflit. Actualisez les bons de livraison.")
    return result


class WorkshopPreview(WorkshopNote):
    client_name: str = Field(max_length=180)
    delivery_address: str = Field(max_length=450)


@router.post("/workshop/{batch_id}/preview")
def workshop_preview_pdf(batch_id: int, payload: WorkshopPreview, db: Session = Depends(get_db),
                         user=Depends(logistics_access)):
    from .v2_pdf import render_delivery_note
    batch, note = prepare_note(db, user, batch_id)
    if batch.revision != payload.expected_revision:
        raise HTTPException(409, "Actualisez le dossier.")
    select_lines(note, payload.quantities)
    note.reference = f"BROUILLON-AT-{batch.id}"
    note.issuer_snapshot = current_issuer(db)
    note.client_name = payload.client_name
    note.delivery_address = payload.delivery_address
    note.contact_phone = payload.contact_phone
    return render_delivery_note(note, db)
