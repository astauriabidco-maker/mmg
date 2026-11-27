"""Quantity-safe workshop tracking, deliberately independent of stock consumption.

All mutations lock the batch before its positions/tasks. The revision CAS also
protects SQLite (where SELECT FOR UPDATE is ignored). Callers own commit/rollback;
only the public import helper commits, so import confirmations are atomic.
"""
import hashlib
import json
import math
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload, selectinload

from .. import models as m
from ..core.security import roles_have_permission
from ..core.time import utcnow
from .workshop_bureau import bureau_blockers, technical_snapshot


def fail(detail, status=409):
    raise HTTPException(status, detail)


def value(v):
    return v.value if hasattr(v, "value") else v


def iso(v):
    return v.isoformat() + "Z" if v else None


def digest(payload):
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=False, default=str, allow_nan=False).encode()).hexdigest()


def actor(db, current_user):
    user = db.query(m.User).filter_by(username=current_user.get("sub"), is_active=True).first()
    if not user:
        fail("Utilisateur inactif ou inconnu", 403)
    return user


def permitted(db, user, code):
    # Do not trust stale permission/station claims from a PIN/JWT session.
    return roles_have_permission(db, user.role_names, code)


def require(db, user, *codes):
    if not any(permitted(db, user, code) for code in codes):
        fail("Permission requise: " + " ou ".join(codes), 403)


def dispatcher(db, user):
    return any(permitted(db, user, p) for p in ("PROD_EDIT", "planning:assign", "SALES_EDIT"))


def station_codes(user):
    return {s.code for s in user.stations}


def own_task(user, task):
    # An explicitly assigned operator takes precedence over a team label.
    return (user.id in {member.user_id for member in task.workshop_members} or
            (task.assigned_to == user.username if task.assigned_to else
             bool(task.team and user.team == task.team)))


def batch_by_id(db, batch_id, lock=False):
    query = db.query(m.WorkshopBatch).filter_by(id=batch_id)
    if lock:
        query = query.populate_existing().with_for_update()
    batch = query.first()
    if not batch:
        fail("Dossier atelier introuvable", 404)
    return batch


def touch(db, batch, expected=None, username=None):
    revision = batch.revision
    if expected is not None and expected != revision:
        fail("Révision obsolète, rechargez le dossier")
    result = db.execute(update(m.WorkshopBatch).where(
        m.WorkshopBatch.id == batch.id, m.WorkshopBatch.revision == revision,
    ).values(revision=revision + 1).execution_options(synchronize_session=False))
    if result.rowcount != 1:
        fail("Dossier modifié simultanément, rechargez")
    db.refresh(batch)
    batch.updated_at = utcnow()
    batch.updated_by = username


def _load_execution_snapshot(db, position_ids):
    """Load one consistent set of counters for a dashboard refresh."""
    tasks = (
        db.query(m.Planning)
        .options(joinedload(m.Planning.order).joinedload(m.Order.workshop_batch),
                 selectinload(m.Planning.workshop_members))
        .filter(m.Planning.order_id.in_(position_ids), m.Planning.workshop_sequence.isnot(None))
        .order_by(m.Planning.workshop_sequence)
        .all()
    )
    by_position = {}
    for task in tasks:
        by_position.setdefault(task.order_id, []).append(task)
    sessions = db.query(m.WorkshopSession).filter(m.WorkshopSession.task_id.in_([task.id for task in tasks])).all()
    by_task = {}
    for session in sessions:
        by_task.setdefault(session.task_id, []).append(session)
    cycles = db.query(m.WorkshopMachineCycle).filter(m.WorkshopMachineCycle.task_id.in_([task.id for task in tasks])).all()
    by_machine_task = {}
    for cycle in cycles:
        by_machine_task.setdefault(cycle.task_id, []).append(cycle)
    reviews = db.query(m.WorkshopEvent).filter(
        m.WorkshopEvent.task_id.in_([task.id for task in tasks]),
        m.WorkshopEvent.action.in_(["timer-stop", "complete"])).order_by(m.WorkshopEvent.id).all()
    scraps = {}
    for event in reviews:
        if event.action == "complete" and event.response.get("scrap_report"):
            scraps.setdefault(event.task_id, []).append(event.response["scrap_report"])
    stations = db.query(m.Station).filter(m.Station.code.in_({task.station for task in tasks})).all()
    users = db.query(m.User.id, m.User.username).filter(m.User.id.in_(
        {session.user_id for session in sessions} | {cycle.user_id for cycle in cycles} |
        {member.user_id for task in tasks for member in task.workshop_members})).all()
    return {
        "scrap_reports": scraps,
        "timer_reviews": {event.task_id: event.response["timer_review"] for event in reviews if event.action == "timer-stop"},
        "operations": by_position,
        "sessions": by_task,
        "machine_cycles": by_machine_task,
        "stations": {station.code: station for station in stations},
        "users": {user.id: user.username for user in users},
    }


def operations(db, position_id, snapshot=None):
    if snapshot is not None:
        return snapshot["operations"].get(position_id, [])
    return db.query(m.Planning).filter(m.Planning.order_id == position_id,
        m.Planning.workshop_sequence.isnot(None)).order_by(m.Planning.workshop_sequence).all()


def available_quantity(db, task, snapshot=None):
    if snapshot is not None:
        previous = next((operation for operation in reversed(operations(db, task.order_id, snapshot))
                         if operation.workshop_sequence < task.workshop_sequence), None)
    else:
        previous = db.query(m.Planning).filter(
            m.Planning.order_id == task.order_id,
            m.Planning.workshop_sequence < task.workshop_sequence,
        ).order_by(m.Planning.workshop_sequence.desc()).first()
    upstream = previous.completed_quantity if previous else task.order.quantity
    return max(0, upstream - task.completed_quantity)


def serialize_task(db, task, now=None, snapshot=None):
    now = now or utcnow()
    sessions = (snapshot["sessions"].get(task.id, []) if snapshot is not None
                else db.query(m.WorkshopSession).filter_by(task_id=task.id).all())
    seconds = sum(s.total_seconds if s.ended_at else
                  max(0, int((now - s.started_at).total_seconds())) for s in sessions)
    active = next((s for s in sessions if s.ended_at is None and s.active_task_id == task.id), None)
    def username(user_id):
        return (snapshot["users"].get(user_id) if snapshot is not None else db.get(m.User, user_id).username)
    operator_times = []
    for user_id in sorted({s.user_id for s in sessions}):
        own_sessions = [s for s in sessions if s.user_id == user_id]
        operator_times.append({"username": username(user_id),
            "active_seconds": sum(s.total_seconds if s.ended_at else
                max(0, int((now - s.started_at).total_seconds())) for s in own_sessions),
            "running": any(s.ended_at is None for s in own_sessions)})
    cycles = (snapshot["machine_cycles"].get(task.id, []) if snapshot is not None
              else db.query(m.WorkshopMachineCycle).filter_by(task_id=task.id).all())
    machine = next((c for c in cycles if c.ended_at is None), None)
    machine_seconds = sum(c.total_seconds if c.ended_at else
                          max(0, int((now - c.started_at).total_seconds())) for c in cycles)
    machine_operator = ((snapshot["users"].get(machine.user_id) if snapshot is not None
                         else db.get(m.User, machine.user_id).username) if machine else None)
    station = (snapshot["stations"].get(task.station) if snapshot is not None
               else db.query(m.Station).filter_by(code=task.station).first())
    available = available_quantity(db, task, snapshot)
    active_operator = None
    if active:
        active_operator = (snapshot["users"].get(active.user_id) if snapshot is not None
                           else db.get(m.User, active.user_id).username)
    status = value(task.status)
    batch = task.order.workshop_batch
    state = ("block" if batch.status == "DRAFT" or status == "ISSUE" or
             (not available and status != "DONE") else
             "partial" if 0 < task.completed_quantity < task.order.quantity else "ready")
    # Continuous wall-clock presence, never cumulative person-time: helpers have
    # their own start. Alerts do not silently alter recorded work or quantities.
    estimate = float(task.estimated_minutes or 0)
    human_limit = min(14400, max(1800, int(estimate * 120))) if estimate > 0 else 7200
    monitors = [{"kind": "operator", "username": username(s.user_id),
                 "started_at": iso(s.started_at),
                 "due_at": iso(s.started_at + timedelta(seconds=human_limit)),
                 "threshold_seconds": human_limit} for s in sessions if s.ended_at is None]
    if machine:
        monitors.append({"kind": "machine", "username": machine_operator,
                         "machine_name": machine.machine_key, "started_at": iso(machine.started_at),
                         "due_at": iso(machine.started_at + timedelta(hours=4)), "threshold_seconds": 14400})
    if snapshot is not None:
        review = snapshot["timer_reviews"].get(task.id)
    else:
        event = db.query(m.WorkshopEvent).filter_by(task_id=task.id, action="timer-stop").order_by(m.WorkshopEvent.id.desc()).first()
        review = event.response.get("timer_review") if event else None
    reports = (snapshot["scrap_reports"].get(task.id, []) if snapshot is not None else
        [event.response["scrap_report"] for event in db.query(m.WorkshopEvent).filter_by(task_id=task.id, action="complete").order_by(m.WorkshopEvent.id).all() if event.response.get("scrap_report")])
    return {"id": task.id, "station": task.station,
            "scrap_quantity": sum(report["quantity"] for report in reports),
            "last_scrap": reports[-1] if reports else None,
            "remaining_quantity": max(0, task.order.quantity - task.completed_quantity),
            "timer_monitors": monitors, "timer_review": review,
            "station_name": station.display_name if station else task.station,
            "status": status, "assigned_to": task.assigned_to, "team": task.team,
            "priority": task.priority, "quantity": task.order.quantity,
            "completed_quantity": task.completed_quantity, "available_quantity": available,
            "active_seconds": seconds, "estimated_minutes": task.estimated_minutes,
            "autonomous_allowed": bool(task.autonomous_allowed),
            "machine_seconds": machine_seconds, "machine_running": machine is not None,
            "machine_name": machine.machine_key if machine else None,
            "machine_operator": machine_operator,
            "machine_started_at": iso(machine.started_at) if machine else None,
            "issue_notes": task.issue_notes, "state": state,
            "started_at": iso(active.started_at) if active else None,
            "active_operator": active_operator,
            "participant_usernames": [username(member.user_id) for member in task.workshop_members],
            "active_operators": [{"username": username(s.user_id), "responsible": s.active_task_id == task.id}
                                 for s in sessions if s.ended_at is None],
            "operator_times": operator_times,
            "server_time": iso(now)}


def bureau_position_spec(batch, reference):
    review = (batch.bureau_review or {}).get("review") or {}
    row = next((row for row in review.get("positions", []) if row["reference"] == reference), {})
    return {key: row.get(key, "") for key in ("opening", "technical_document", "accessory_preparation", "resolution")}


def serialize_workshop_order(db, batch, snapshot=None):
    now = utcnow()
    if snapshot is None:
        snapshot = _load_execution_snapshot(db, [position.id for position in batch.positions])
    positions = []
    for p in sorted(batch.positions, key=lambda p: p.id):
        positions.append({"id": p.id, "reference": p.position_reference,
            "bureau_spec": bureau_position_spec(batch, p.position_reference),
            "position_type": p.position_type or "FABRICATION",
            "description": p.description, "quantity": p.quantity,
            "width": p.width, "height": p.height, "material": value(p.material),
            "color": p.color, "system_type": p.system_type, "visual_url": p.visual_url,
            "source_page": p.source_page, "notes": p.notes,
            "operations": [serialize_task(db, task, now, snapshot) for task in operations(db, p.id, snapshot)]})
    tasks = [t for p in positions for t in p["operations"]]
    return {"id": batch.id, "source_id": batch.source_id, "reference": batch.reference, "client_name": batch.client_name,
            "bureau_control_required": bool(batch.bureau_control_required),
            "bureau_review": batch.bureau_review,
            "bureau_blockers": bureau_blockers(batch.reference, batch.client_name, positions, batch.bureau_review) if batch.bureau_control_required else [],
            "status": batch.status, "priority": batch.priority, "due_date": iso(batch.due_date),
            "notes": batch.notes, "revision": batch.revision, "positions": positions,
            "created_at": iso(batch.created_at), "created_by": batch.created_by,
            "updated_at": iso(batch.updated_at), "updated_by": batch.updated_by,
            "active_seconds": sum(t["active_seconds"] for t in tasks),
            "machine_seconds": sum(t["machine_seconds"] for t in tasks),
            "state": "block" if batch.status == "DRAFT" or any(t["status"] == "ISSUE" for t in tasks)
                     else "partial" if any(t["completed_quantity"] for t in tasks) and batch.status != "DONE"
                     else "ready"}


def get_workshop_order(db, id, current_user):
    user = actor(db, current_user)
    require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    if not dispatcher(db, user):
        fail("Accès bureau ou répartition requis", 403)
    return serialize_workshop_order(db, batch_by_id(db, id))


def list_orders(db, current_user):
    user = actor(db, current_user)
    require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    if not dispatcher(db, user):
        fail("Accès bureau ou répartition requis", 403)
    batches = (db.query(m.WorkshopBatch).options(selectinload(m.WorkshopBatch.positions))
               .order_by(m.WorkshopBatch.id.desc()).all())
    snapshot = _load_execution_snapshot(db, [position.id for batch in batches for position in batch.positions])
    return [serialize_workshop_order(db, batch, snapshot) for batch in batches]


def list_tasks(db, current_user, mine=True):
    user = actor(db, current_user)
    require(db, user, "PROD_VIEW")
    restricted = mine or not dispatcher(db, user)
    tasks = db.query(m.Planning).join(m.Order).join(m.WorkshopBatch).options(
        joinedload(m.Planning.order).joinedload(m.Order.workshop_batch), selectinload(m.Planning.workshop_members)
    ).filter(
        m.Planning.workshop_sequence.isnot(None), m.WorkshopBatch.status != "DRAFT"
    ).order_by(m.Planning.priority.desc(), m.Planning.id).all()
    if restricted:
        allowed_stations = station_codes(user)
        tasks = [task for task in tasks if own_task(user, task) and task.station in allowed_stations]
    snapshot = _load_execution_snapshot(db, list({task.order_id for task in tasks}))
    now = utcnow()
    result = []
    for task in tasks:
        p = task.order
        result.append({**serialize_task(db, task, now, snapshot), "order_id": p.batch_id,
            "order_reference": p.workshop_batch.reference, "position_id": p.id,
            "position_reference": p.position_reference, "description": p.description,
            "bureau_spec": bureau_position_spec(p.workshop_batch, p.position_reference),
            "width": p.width, "height": p.height, "material": value(p.material),
            "color": p.color, "visual_url": p.visual_url, "notes": p.notes,
            "system_type": p.system_type, "source_page": p.source_page,
            "position_type": p.position_type or "FABRICATION",
            "order_notes": p.workshop_batch.notes,
            "order_priority": p.workshop_batch.priority,
            "due_date": iso(p.workshop_batch.due_date), "revision": p.workshop_batch.revision,
            "updated_by": p.workshop_batch.updated_by,
            "updated_at": iso(p.workshop_batch.updated_at)})
    return result


def resources(db, current_user):
    user = actor(db, current_user)
    require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    users = db.query(m.User).filter_by(is_active=True).all() if dispatcher(db, user) else [user]
    users = [u for u in users if permitted(db, u, "planning:start")]
    stations = db.query(m.Station).order_by(m.Station.order_index, m.Station.id).all()
    if not dispatcher(db, user):
        stations = [s for s in stations if s.code in station_codes(user)]
    return {"stations": [{"code": s.code, "display_name": s.display_name,
             "material": value(s.material), "order_index": s.order_index} for s in stations],
            "operators": [{"username": u.username,
                "full_name": " ".join(filter(None, [u.first_name, u.last_name])) or u.username,
                "stations": sorted(station_codes(u))} for u in users],
            "teams": sorted({u.team for u in users if u.team})}


def parse_date(v):
    if not v:
        return None
    if isinstance(v, datetime):
        d = v
    elif isinstance(v, date):
        d = datetime.combine(v, datetime.min.time())
    else:
        try:
            d = datetime.fromisoformat(v.replace("Z", "+00:00"))
        except (ValueError, TypeError):
            fail("Date invalide", 422)
    return d.astimezone(timezone.utc).replace(tzinfo=None) if d.tzinfo else d


def create_workshop_order(db, payload, current_user):
    """Accept only a server-confirmed import dict; source/visual ownership is the importer's responsibility."""
    user = actor(db, current_user)
    require(db, user, "PROD_EDIT", "SALES_EDIT")
    source = payload.get("source_id")
    if not isinstance(source, str) or not source.strip() or len(source) > 256:
        fail("source_id serveur requis", 422)
    fingerprint = digest(payload)
    existing = db.query(m.WorkshopBatch).filter_by(source_id=source).first()
    if existing:
        if existing.payload_hash != fingerprint:
            fail("Cet import a déjà été confirmé avec un autre contenu")
        return serialize_workshop_order(db, existing)
    positions = payload.get("positions")
    if not isinstance(positions, list) or not positions or len(positions) > 1000:
        fail("Positions requises (maximum 1000)", 422)
    reference = payload.get("reference")
    if not isinstance(reference, str) or not reference.strip():
        fail("Référence requise", 422)
    reference = reference.strip().upper()
    duplicate_reference = db.query(m.WorkshopBatch).filter_by(reference=reference).first()
    if duplicate_reference:
        fail("Référence déjà importée : nouvelle version à examiner par le bureau ou le chef")
    priority = payload.get("priority", 25)
    if isinstance(priority, bool) or not isinstance(priority, int) or not 0 <= priority <= 100:
        fail("Priorité invalide", 422)
    normalized = []
    references = set()
    for p in positions:
        qty = p.get("quantity")
        if isinstance(qty, bool) or not isinstance(qty, int) or not 1 <= qty <= 1000000:
            fail("Quantité entière strictement positive requise", 422)
        material = p.get("material")
        if material not in ("PVC", "ALU"):
            fail("Matériau explicite PVC ou ALU requis", 422)
        w, h = p.get("width"), p.get("height")
        position_type = p.get("position_type", "FABRICATION")
        if position_type not in ("FABRICATION", "ACCESSORY"):
            fail("Type de position inconnu", 422)
        if (w is None) != (h is None) or any(
            isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x) or x <= 0
            for x in (w, h) if x is not None
        ):
            fail("Dimensions positives explicites ou toutes deux absentes pour un accessoire", 422)
        ref = p.get("reference")
        if not isinstance(ref, str) or not ref.strip() or ref in references:
            fail("Référence de position requise et unique", 422)
        references.add(ref)
        stations = db.query(m.Station).filter(m.Station.material == material).order_by(
            m.Station.order_index, m.Station.id).all()
        if not stations:
            fail("Aucun parcours configuré pour ce matériau", 422)
        if position_type == "ACCESSORY":
            stations = [s for s in stations if s.code == material + "_DEBIT"]
            if not stations:
                fail("Poste Débit de préparation accessoire non configuré", 422)
        normalized.append((p, stations))
    batch = m.WorkshopBatch(reference=reference, client_name=payload.get("client_name"),
        source_id=source, payload_hash=fingerprint, status="DRAFT", priority=priority,
        notes=payload.get("notes"), due_date=parse_date(payload.get("due_date")),
        revision=1, created_by=user.username, updated_by=user.username,
        bureau_control_required=payload.get("bureau_control_required", False),
        bureau_review={"source": payload.get("bureau_source", {}), "review": payload.get("bureau_review"),
                       "by": user.username, "at": iso(utcnow())} if payload.get("bureau_control_required") else None)
    db.add(batch)
    try:
        db.flush()
        for p, stations in normalized:
            position = m.Order(reference="WS-" + uuid4().hex, batch_id=batch.id,
                position_reference=p["reference"], description=p.get("description"),
                position_type=p.get("position_type", "FABRICATION"),
                quantity=p["quantity"], width=p.get("width"), height=p.get("height"),
                material=p["material"], color=p.get("color"), system_type=p.get("system_type"),
                visual_url=p.get("visual_url"), source_page=p.get("source_page"), notes=p.get("notes"))
            db.add(position)
            db.flush()
            for index, station in enumerate(stations):
                db.add(m.Planning(order_id=position.id, station=station.code,
                    workshop_sequence=index, priority=priority, completed_quantity=0,
                    workshop_quantity=position.quantity,
                    status=m.PlanningStatus.PENDING))
        if batch.bureau_control_required:
            db.flush()
            envelope = dict(batch.bureau_review)
            checked_positions = serialize_workshop_order(db, batch)["positions"]
            envelope["snapshot"] = technical_snapshot(checked_positions)
            envelope["validated_positions"] = [{key: p.get(key) for key in ("reference", "quantity", "width", "height", "material", "position_type", "system_type", "color", "notes", "visual_url")} for p in checked_positions]
            batch.bureau_review = envelope
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = db.query(m.WorkshopBatch).filter_by(source_id=source).first()
        if existing and existing.payload_hash == fingerprint:
            return serialize_workshop_order(db, existing)
        fail("Confirmation concurrente ou référence déjà importée : nouvelle version à examiner par le bureau ou le chef")
    return serialize_workshop_order(db, batch)


def update_order(db, batch_id, payload, current_user):
    user = actor(db, current_user)
    require(db, user, "PROD_EDIT", "planning:assign", "SALES_EDIT")
    batch = batch_by_id(db, batch_id, lock=True)
    before = {"revision": batch.revision, "priority": batch.priority,
              "notes": batch.notes, "due_date": iso(batch.due_date)}
    touch(db, batch, payload["expected_revision"], username=user.username)
    for key in ("priority", "notes", "due_date"):
        if key in payload:
            setattr(batch, key, parse_date(payload[key]) if key == "due_date" else payload[key])
    db.flush()
    # Preserve the previous bureau instructions even once operators have started.
    first = next(iter(batch.positions), None)
    task = next(iter(operations(db, first.id)), None) if first else None
    if task:
        db.add(m.WorkshopEvent(request_id="bureau-" + uuid4().hex,
            task_id=task.id, user_id=user.id, action="bureau-update", payload_hash=digest(payload),
            response={"before": before, "after": {"revision": batch.revision,
                "priority": batch.priority, "notes": batch.notes, "due_date": iso(batch.due_date)},
                "by": user.username, "at": iso(batch.updated_at)}))
        db.flush()
    return serialize_workshop_order(db, batch)


def release_order(db, batch_id, current_user):
    user = actor(db, current_user)
    require(db, user, "PROD_EDIT", "SALES_EDIT")
    batch = batch_by_id(db, batch_id, lock=True)
    if batch.status == "DRAFT":
        if batch.bureau_control_required:
            serialized = serialize_workshop_order(db, batch)
            blockers = serialized["bureau_blockers"]
            if blockers:
                fail("Contrôle bureau incomplet : " + " ; ".join(blockers), 422)
            if batch.bureau_review.get("snapshot") != technical_snapshot(serialized["positions"]):
                fail("Dossier technique modifié depuis le contrôle bureau : nouvelle validation requise", 409)
        for p in batch.positions:
            if (p.position_type or "FABRICATION") == "FABRICATION" and (
                not p.width or not p.height or p.width <= 0 or p.height <= 0
            ):
                fail("Dimensions de fabrication à qualifier avant diffusion", 422)
        touch(db, batch, username=user.username)
        batch.status = "TO_ASSIGN"
        db.flush()
    return serialize_workshop_order(db, batch)


def locked_task(db, task_id):
    task = db.query(m.Planning).join(m.Order).filter(m.Planning.id == task_id,
        m.Order.batch_id.isnot(None), m.Planning.workshop_sequence.isnot(None)).first()
    if not task:
        fail("Opération atelier introuvable", 404)
    batch = batch_by_id(db, task.order.batch_id, lock=True)
    task = db.query(m.Planning).filter_by(id=task_id).populate_existing().with_for_update().one()
    if batch.status == "DRAFT":
        fail("Validation bureau et diffusion du dossier requises")
    return task, batch


def assign_task(db, task_id, payload, current_user):
    user = actor(db, current_user)
    require(db, user, "planning:assign", "PROD_EDIT")
    task, batch = locked_task(db, task_id)
    if value(task.status) in ("IN_PROGRESS", "DONE"):
        fail("Opération active ou terminée : affectation verrouillée")
    target = payload.get("assigned_to", task.assigned_to)
    team = payload.get("team", task.team)
    if target:
        operator = db.query(m.User).filter_by(username=target, is_active=True).first()
        if not operator or task.station not in station_codes(operator) or not permitted(db, operator, "planning:start"):
            fail("Opérateur non autorisé sur ce poste", 422)
        if team and operator.team != team:
            fail("Opérateur extérieur à l'équipe", 422)
    if team:
        members = db.query(m.User).filter_by(team=team, is_active=True).all()
        if not any(task.station in station_codes(u) and permitted(db, u, "planning:start") for u in members):
            fail("Équipe inconnue ou sans opérateur autorisé sur ce poste", 422)
    if "participant_usernames" in payload:
        names = payload["participant_usernames"]
        if (not isinstance(names, list) or len(names) > 20 or
                any(not isinstance(name, str) or not name.strip() or len(name) > 200 for name in names) or
                len(set(names)) != len(names)):
            fail("Liste de participants invalide (20 maximum, sans doublon)", 422)
        participants = db.query(m.User).filter(m.User.username.in_(names), m.User.is_active.is_(True)).all()
        if names and (not target or target in names):
            fail("Choisissez un responsable distinct des participants", 422)
        if len(participants) != len(names) or any(task.station not in station_codes(u) or
                not permitted(db, u, "planning:start") for u in participants):
            fail("Participant inactif ou non habilité sur ce poste", 422)
    elif task.workshop_members and (not target or any(
            db.get(m.User, member.user_id).username == target for member in task.workshop_members)):
        fail("Conservez un responsable distinct des participants", 422)
    touch(db, batch, username=user.username)
    if "autonomous_allowed" in payload and not isinstance(payload["autonomous_allowed"], bool):
        fail("Autorisation cycle autonome invalide", 422)
    for key in ("assigned_to", "team", "priority", "estimated_minutes", "autonomous_allowed"):
        if key in payload:
            setattr(task, key, payload[key])
    if "participant_usernames" in payload:
        existing_ids = {member.user_id for member in task.workshop_members}
        wanted_ids = {u.id for u in participants}
        task.workshop_members[:] = [member for member in task.workshop_members if member.user_id in wanted_ids]
        task.workshop_members.extend(m.WorkshopTaskMember(user_id=uid) for uid in wanted_ids - existing_ids)
    db.flush()
    return serialize_task(db, task)


def open_operator_session(db, task, user, now, responsible):
    if db.query(m.WorkshopSession).filter_by(active_user_id=user.id).first():
        fail("Cet opérateur a déjà une session active sur une autre opération")
    log = m.ProductionLog(order_id=task.order_id, station=task.station,
        material=value(task.order.material), operator_name=user.username, start_time=now)
    db.add(log)
    db.flush()
    db.add(m.WorkshopSession(task_id=task.id, active_task_id=task.id if responsible else None,
        user_id=user.id, active_user_id=user.id, production_log_id=log.id, started_at=now, total_seconds=0))


def close_operator_session(db, session, now, reason=None):
    session.ended_at = now
    session.active_task_id = None
    session.active_user_id = None
    session.total_seconds = max(0, int((now - session.started_at).total_seconds()))
    session.reason = reason
    log = db.get(m.ProductionLog, session.production_log_id)
    log.end_time = now
    log.duration_seconds = session.total_seconds


def execute_task(db, task_id, action, payload, current_user):
    user = actor(db, current_user)
    permission = {"start": "planning:start", "pause": "planning:pause",
                  "complete": "planning:stop", "issue": "planning:report_issue",
                  "machine-start": "planning:start", "machine-stop": "planning:stop",
                  "join": "planning:start", "leave": "planning:pause"}.get(action)
    if not permission:
        fail("Action inconnue", 422)
    require(db, user, permission)
    task, batch = locked_task(db, task_id)
    if task.station not in station_codes(user) or not own_task(user, task):
        fail("Opération non affectée à cet opérateur ou poste non autorisé", 403)
    request_id = payload.get("request_id")
    if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 128:
        fail("request_id requis (1 à 128 caractères)", 422)
    fingerprint = digest({"action": action, "task_id": task_id, "user_id": user.id, "payload": payload})
    event = db.query(m.WorkshopEvent).filter_by(request_id=request_id).first()
    if event:
        if event.payload_hash != fingerprint:
            fail("request_id déjà utilisé pour une autre action")
        return event.response
    touch(db, batch, username=user.username)
    now = utcnow()
    session = db.query(m.WorkshopSession).filter_by(active_task_id=task.id).first()
    machine = db.query(m.WorkshopMachineCycle).filter_by(active_task_id=task.id).first()
    helpers = db.query(m.WorkshopSession).filter_by(task_id=task.id, ended_at=None, active_task_id=None).all()
    status = value(task.status)
    if action == "join":
        if machine or not session or status != "IN_PROGRESS" or session.user_id == user.id:
            fail("Un responsable doit être en cours sur cette tâche avant de la rejoindre")
        if user.id not in {member.user_id for member in task.workshop_members}:
            fail("Participation non affectée par le chef d’atelier", 403)
        open_operator_session(db, task, user, now, responsible=False)
    elif action == "leave":
        own = next((s for s in helpers if s.user_id == user.id), None)
        reason = payload.get("reason")
        if not own or not session or status != "IN_PROGRESS":
            fail("Participation active requise")
        if not isinstance(reason, str) or not reason.strip():
            fail("Motif requis", 422)
        close_operator_session(db, own, now, reason)
    elif action == "machine-stop":
        if not machine or machine.user_id != user.id or session or status != "IN_PROGRESS":
            fail("Cycle machine actif nominatif requis")
        machine.ended_at = now
        machine.total_seconds = max(0, int((now - machine.started_at).total_seconds()))
        machine.active_task_id = None
        machine.active_machine_key = None
        # Stopping a machine never declares pieces or charges operator time.
        task.status = m.PlanningStatus.PAUSED
    elif machine:
        fail("Terminez le cycle machine avant de reprendre le travail ou déclarer une quantité")
    elif action == "start":
        if session or status not in ("PENDING", "PAUSED"):
            fail("Cette opération ne peut pas démarrer")
        if task.workshop_members and task.assigned_to != user.username:
            fail("Seul le responsable affecté peut démarrer cette tâche collective", 403)
        if available_quantity(db, task) <= 0:
            fail("Aucune quantité disponible au poste amont")
        open_operator_session(db, task, user, now, responsible=True)
        task.status = m.PlanningStatus.IN_PROGRESS
        task.issue_notes = None
        batch.status = "IN_PROGRESS"
    else:
        if not session or status != "IN_PROGRESS" or session.user_id != user.id:
            fail("Session active nominative requise")
        reason = payload.get("reason")
        if action in ("pause", "issue") and (not isinstance(reason, str) or not reason.strip()):
            fail("Motif requis", 422)
        if action == "machine-start":
            if helpers:
                fail("Les participants doivent quitter la tâche avant le cycle autonome")
            name = payload.get("machine_name")
            if not task.autonomous_allowed:
                fail("Cycle autonome non autorisé par le chef d’atelier", 403)
            if not isinstance(name, str) or not name.strip() or len(name) > 120:
                fail("Identifiant machine requis (1 à 120 caractères)", 422)
            key = " ".join(name.split()).upper()
            if len(key) > 120:
                fail("Identifiant machine normalisé trop long", 422)
            if db.query(m.WorkshopMachineCycle).filter_by(active_machine_key=key).first():
                fail("Cette machine a déjà un cycle en cours")
            db.add(m.WorkshopMachineCycle(task_id=task.id, active_task_id=task.id,
                user_id=user.id, machine_key=key, active_machine_key=key,
                started_at=now, total_seconds=0))
            # The operator session closes below, but the task keeps running autonomously.
        elif action == "complete":
            quantity, scrap = payload.get("quantity"), payload.get("scrap_quantity", 0)
            if any(isinstance(n, bool) or not isinstance(n, int) or n < 0 for n in (quantity, scrap)) or quantity + scrap <= 0:
                fail("Pièces bonnes et rebuts : entiers positifs ou nuls, au moins une pièce déclarée", 422)
            if quantity + scrap > available_quantity(db, task):
                fail("Pièces bonnes et rebuts supérieurs à la quantité disponible")
            if scrap:
                reason = payload.get("scrap_reason")
                if not isinstance(reason, str) or not reason.strip() or len(reason) > 4000:
                    fail("Motif de rebut requis", 422)
                reason = reason.strip()
                task.issue_notes = f"{scrap} rebut(s) déclaré(s) par {user.username} : {reason}. Contrôle chef requis avant reprise."
            task.completed_quantity += quantity
            task.status = (m.PlanningStatus.ISSUE if scrap else
                m.PlanningStatus.DONE if task.completed_quantity == task.order.quantity else m.PlanningStatus.PAUSED)
        else:
            task.status = m.PlanningStatus.ISSUE if action == "issue" else m.PlanningStatus.PAUSED
            if action == "issue":
                task.issue_notes = reason
        for active_session in [session, *helpers]:
            close_operator_session(db, active_session, now, reason)
    db.flush()
    all_tasks = db.query(m.Planning).join(m.Order).filter(m.Order.batch_id == batch.id).all()
    if all_tasks and all(value(t.status) == "DONE" for t in all_tasks):
        batch.status = "DONE"
    response = serialize_task(db, task, now)
    if action == "complete" and payload.get("scrap_quantity", 0):
        report = {"quantity": payload["scrap_quantity"], "reason": payload["scrap_reason"].strip(),
                  "by": user.username, "at": iso(now)}
        response["scrap_report"] = report
        response["last_scrap"] = report
        response["scrap_quantity"] += report["quantity"]
    db.add(m.WorkshopEvent(request_id=request_id, task_id=task.id, user_id=user.id,
        action=action, payload_hash=fingerprint, response=response))
    db.flush()
    return response


def unblock_task(db, task_id, payload, current_user):
    user = actor(db, current_user)
    require(db, user, "planning:unblock", "PROD_EDIT")
    task, batch = locked_task(db, task_id)
    request_id = payload.get("request_id")
    reason = payload.get("reason")
    if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 128:
        fail("request_id requis (1 à 128 caractères)", 422)
    if not isinstance(reason, str) or not reason.strip():
        fail("Motif de déblocage requis", 422)
    fingerprint = digest({"action": "unblock", "task_id": task_id, "user_id": user.id, "payload": payload})
    existing = db.query(m.WorkshopEvent).filter_by(request_id=request_id).first()
    if existing:
        if existing.payload_hash != fingerprint:
            fail("request_id déjà utilisé pour une autre action")
        return existing.response
    if value(task.status) != "ISSUE" or db.query(m.WorkshopSession).filter_by(active_task_id=task.id).first():
        fail("Seule une opération bloquée sans session active peut être débloquée")
    touch(db, batch, username=user.username)
    task.status = m.PlanningStatus.PAUSED
    task.issue_notes = (task.issue_notes or "") + "\nDébloqué par " + user.username + ": " + reason
    db.flush()
    response = serialize_task(db, task)
    db.add(m.WorkshopEvent(request_id=request_id, task_id=task.id, user_id=user.id,
        action="unblock", payload_hash=fingerprint, response=response))
    db.flush()
    return response


def stop_forgotten_timer(db, task_id, payload, current_user):
    """Chief stops recording now; never retroactively deletes time or counts pieces."""
    user = actor(db, current_user)
    require(db, user, "PROD_EDIT", "planning:assign")
    task, batch = locked_task(db, task_id)
    request_id, reason = payload.get("request_id"), payload.get("reason")
    if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 128:
        fail("request_id requis", 422)
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 4000:
        fail("Motif de vérification requis", 422)
    fingerprint = digest({"action": "timer-stop", "task_id": task_id, "user_id": user.id, "payload": payload})
    existing = db.query(m.WorkshopEvent).filter_by(request_id=request_id).first()
    if existing:
        if existing.payload_hash != fingerprint:
            fail("request_id déjà utilisé pour une autre action")
        return existing.response
    sessions = db.query(m.WorkshopSession).filter_by(task_id=task.id, ended_at=None).all()
    machine = db.query(m.WorkshopMachineCycle).filter_by(active_task_id=task.id).first()
    if value(task.status) != "IN_PROGRESS" or not (sessions or machine):
        fail("Aucun chronomètre actif à vérifier")
    touch(db, batch, username=user.username)
    now = utcnow()
    for session in sessions:
        close_operator_session(db, session, now, reason.strip())
    if machine:
        machine.ended_at = now
        machine.total_seconds = max(0, int((now - machine.started_at).total_seconds()))
        machine.active_task_id = None
        machine.active_machine_key = None
    task.status = m.PlanningStatus.PAUSED
    db.flush()
    response = serialize_task(db, task, now)
    response["timer_review"] = {"by": user.username, "at": iso(now), "reason": reason.strip(),
                                "operator_sessions": len(sessions), "machine_stopped": bool(machine)}
    db.add(m.WorkshopEvent(request_id=request_id, task_id=task.id, user_id=user.id,
                          action="timer-stop", payload_hash=fingerprint, response=response))
    db.flush()
    return response


def review_bureau_order(db, batch_id, payload, current_user):
    user = actor(db, current_user)
    require(db, user, "PROD_EDIT", "SALES_EDIT")
    batch = batch_by_id(db, batch_id, lock=True)
    if batch.status != "DRAFT":
        fail("Le contrôle bureau doit précéder la diffusion : dossier déjà transmis")
    if not batch.positions:
        fail("Aucune position à contrôler", 422)
    touch(db, batch, payload["expected_revision"], username=user.username)
    updates = payload.get("position_specs")
    if updates is not None:
        by_id = {position.id: position for position in batch.positions}
        if len(updates) != len(by_id) or {row["id"] for row in updates} != set(by_id):
            fail("Corriger toutes les positions du brouillon, sans ajout ni suppression", 422)
        for row in updates:
            position = by_id[row["id"]]
            if (row["width"] is None) != (row["height"] is None):
                fail("Largeur et hauteur doivent être renseignées ensemble", 422)
            if position.position_type != "ACCESSORY" and not row["width"]:
                fail("Dimensions de fabrication requises", 422)
            for key in ("quantity", "width", "height", "color", "system_type", "notes"):
                setattr(position, key, row[key])
            for task in operations(db, position.id):
                if task.completed_quantity or value(task.status) != "PENDING":
                    fail("Opération déjà engagée : correction de brouillon interdite")
                task.workshop_quantity = position.quantity
        db.flush()
    before = batch.bureau_review or {}
    envelope = {"source": before.get("source", {}), "review": payload["review"],
                "by": user.username, "at": iso(utcnow())}
    snapshot = serialize_workshop_order(db, batch)["positions"]
    envelope["snapshot"] = technical_snapshot(snapshot)
    envelope["validated_positions"] = [{key: p.get(key) for key in ("reference", "quantity", "width", "height", "material", "position_type", "system_type", "color", "notes", "visual_url")} for p in snapshot]
    batch.bureau_review = envelope
    batch.bureau_control_required = True
    first_task = operations(db, batch.positions[0].id)[0]
    db.add(m.WorkshopEvent(request_id="bureau-review-" + uuid4().hex, task_id=first_task.id,
        user_id=user.id, action="bureau-review", payload_hash=digest(payload),
        response={"before": before, "after": envelope, "batch_id": batch.id}))
    db.flush()
    return serialize_workshop_order(db, batch)
