"""Quantity-safe workshop tracking, deliberately independent of stock consumption.

All mutations lock the batch before its positions/tasks. The revision CAS also
protects SQLite (where SELECT FOR UPDATE is ignored). Callers own commit/rollback;
only the public import helper commits, so import confirmations are atomic.
"""
from contextvars import ContextVar
import hashlib
import json
import math
import re
import unicodedata
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload, selectinload

from .. import models as m
from ..core import security
from ..core.security import roles_have_permission
from ..core.time import utcnow
from .workshop_bureau import assess_exceptions, bureau_blockers, completed_exception_review, technical_snapshot
from . import workshop_supervision as supervision, workshop_quality as quality
from .workshop_materials import WORKSHOP_MATERIALS
from .workshop_route_plan import plan_route
from . import workshop_subcontract as subcontract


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


def operator_permitted(db, user, code):
    if user.role in security.SCOPED_WORKSHOP_ROLES:
        return code in security.supervisor_operator_permissions(db, user)
    return permitted(db, user, code)


def require_operator(db, user, *codes):
    if not any(operator_permitted(db, user, code) for code in codes):
        fail("Permission requise: " + " ou ".join(codes), 403)


def require(db, user, *codes):
    if not any(permitted(db, user, code) for code in codes):
        fail("Permission requise: " + " ou ".join(codes), 403)


def dispatcher(db, user):
    return any(permitted(db, user, p) for p in ("PROD_EDIT", "planning:assign", "SALES_EDIT"))


def station_codes(user):
    return {s.code for s in user.stations}


def pvc_lead(user):
    return user.role == security.PVC_PLIAGE_LEAD_ROLE


# The optional workshop selector is local to one request. It grants no rights.
requested_workshop = ContextVar("requested_workshop", default=None)


def production_scope(user):
    if requested_workshop.get() == "VOLET_ROULANT":
        if not security.manages_shutters(user):
            fail("Atelier VOLET ROULANT non autorisé.", 403)
        return "VOLET_ROULANT"
    return security.PRODUCTION_SUPERVISOR_MATERIALS.get(user.role)


def require_assignment(db, user):
    if not production_scope(user):
        require(db, user, "planning:assign", "PROD_EDIT")


def workshop_station_codes(db, material):
    return {code for (code,) in db.query(m.Station.code).filter_by(material=m.StationRange(material))}


def task_in_workshop(task, material, stations):
    return value(task.order.material) == material and task.station in stations


def position_in_workshop(position, material):
    return value(position.material) == material and position.workshop_batch.status not in ("DRAFT", "CANCELLED")


def require_workshop_batch(batch, material):
    if not any(position_in_workshop(position, material) for position in batch.positions):
        fail("Dossier atelier introuvable", 404)


def is_workshop_operator(db, user, material):
    return ((user.role == "OPERATOR" or security.scoped_workshop_operator(user))
            and operator_permitted(db, user, "planning:start")
            and any(value(s.material) == material for s in user.stations))


def has_quantity_shares(task):
    return any(member.allocated_quantity is not None for member in task.workshop_members)


def own_task(user, task):
    # An explicitly assigned operator takes precedence over a team label.
    return (user.id in {member.user_id for member in task.workshop_members} or
            (task.assigned_to == user.username if task.assigned_to else
             bool(task.team and user.team == task.team)))


def can_work_task(user, task):
    scope = production_scope(user)
    return (task.station in station_codes(user) and own_task(user, task)
            and (not scope or value(task.order.material) == scope))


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
        m.WorkshopEvent.action.in_(["timer-stop", "complete", "issue", "block", "lot-issue", "start", "pause", "lot-start"])).order_by(m.WorkshopEvent.id).all()
    incidents = {}
    scraps = {}
    for event in reviews:
        if event.action == "lot-issue":
            for entry in event.response.get("positions", []):
                if entry.get("status") == "ISSUE":
                    incidents[entry["id"]] = event
        elif event.action in ("issue", "block") or event.response.get("scrap_report"):
            incidents[event.task_id] = event
        if event.action == "complete" and event.response.get("scrap_report"):
            scraps.setdefault(event.task_id, []).append(event.response["scrap_report"])
    stations = db.query(m.Station).order_by(m.Station.order_index, m.Station.id).all()
    assignees = {task.assigned_to for task in tasks if task.assigned_to}
    users = db.query(m.User.id, m.User.username, m.User.first_name, m.User.last_name).filter(m.User.id.in_(
        {session.user_id for session in sessions} | {cycle.user_id for cycle in cycles} |
        {event.user_id for event in incidents.values()} |
        {member.user_id for task in tasks for member in task.workshop_members}) |
        m.User.username.in_(assignees)).all()
    usernames = {user.id: user.username for user in users}
    from .workshop_lots import lot_snapshot
    lots, shared_sessions, lot_times = lot_snapshot(db, [task.id for task in tasks])
    return {
        "subcontract": subcontract.withheld_by_task(db, [t.id for t in tasks]),
        "active_lots": lots, "shared_sessions": shared_sessions, "lot_times": lot_times,
        "route_events": {key for key, in db.query(m.WorkshopEvent.task_id).filter(
            m.WorkshopEvent.task_id.in_([t.id for t in tasks])).distinct()},
        "worked_ids": {e.task_id for e in reviews},
        "incidents": {key: {"by": usernames.get(row.user_id), "at": iso(row.created_at)}
                      for key, row in incidents.items()},
        "scrap_reports": scraps,
        "timer_reviews": {event.task_id: event.response["timer_review"] for event in reviews if event.action == "timer-stop"},
        "operations": by_position,
        "sessions": by_task,
        "machine_cycles": by_machine_task,
        "stations": {station.code: station for station in stations},
        "users": usernames,
        "assignee_names": {user.username: " ".join(filter(None, [user.first_name, user.last_name])).strip()
                           for user in users if user.username in assignees},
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
    return max(0, upstream - task.completed_quantity - subcontract.withheld(db, task, snapshot))


def next_operation(db, task, snapshot):
    if snapshot is None:
        following = db.query(m.Planning).filter(
            m.Planning.order_id == task.order_id,
            m.Planning.workshop_sequence > task.workshop_sequence,
        ).order_by(m.Planning.workshop_sequence).first()
    else:
        following = next((operation for operation in operations(db, task.order_id, snapshot)
                          if operation.workshop_sequence > task.workshop_sequence), None)
    if following is None:
        return None
    station = (snapshot["stations"].get(following.station) if snapshot is not None
               else db.query(m.Station).filter_by(code=following.station).first())
    return {
        "id": following.id,
        "station_name": station.display_name if station else historical_station(following.station),
        "assigned_to": following.assigned_to,
        "team": following.team,
        "status": value(following.status),
        **({"split_assignment": True} if has_quantity_shares(following) else {}),
        "available_quantity": available_quantity(db, following, snapshot),
    }


def serialize_task(db, task, now=None, snapshot=None):
    now = now or utcnow()
    sessions = (snapshot["sessions"].get(task.id, []) if snapshot is not None
                else db.query(m.WorkshopSession).filter_by(task_id=task.id).all())
    from .workshop_lots import lot_snapshot
    lots, shared_sessions, lot_times = ((snapshot.get("active_lots", {}), snapshot.get("shared_sessions", set()), snapshot.get("lot_times", {})) if snapshot is not None else lot_snapshot(db, [t.id for t in db.query(m.Planning).join(m.Order).filter(m.Order.batch_id == task.order.batch_id).all()]))
    timed_sessions = [s for s in sessions if s.id not in shared_sessions]
    seconds = sum(s.total_seconds if s.ended_at else
                  max(0, int((now - s.started_at).total_seconds())) for s in timed_sessions)
    split = has_quantity_shares(task)
    active = next((s for s in sessions if s.ended_at is None and (split or s.active_task_id == task.id)), None)

    def username(user_id):
        return (snapshot["users"].get(user_id) if snapshot is not None else db.get(m.User, user_id).username)
    operator_times = []
    for user_id in sorted({s.user_id for s in timed_sessions}):
        own_sessions = [s for s in timed_sessions if s.user_id == user_id]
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
    is_delivery = supervision.delivery(task.station, station.display_name if station else "")
    visa_pending = is_delivery and task.order_id not in supervision.approved_position_ids(db, task.order.workshop_batch) and value(task.status) != "DONE"
    available = 0 if visa_pending else available_quantity(db, task, snapshot)
    active_operator = None
    if active:
        active_operator = (snapshot["users"].get(active.user_id) if snapshot is not None
                           else db.get(m.User, active.user_id).username)
    status = value(task.status)
    batch = task.order.workshop_batch
    technical_hold = position_technical_hold(task.order)
    state = ("block" if batch.status == "DRAFT" or status == "ISSUE" or technical_hold or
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
    times_by_operator = {row["username"]: row for row in operator_times}
    shares = []
    for member in sorted(task.workshop_members, key=lambda member: member.user_id):
        if member.allocated_quantity is None:
            continue
        operator = username(member.user_id)
        time = times_by_operator.get(operator, {})
        shares.append({
            "operator": operator,
            "quantity": member.allocated_quantity,
            "completed_quantity": member.completed_quantity,
            "scrap_quantity": member.scrap_quantity,
            "remaining_quantity": member.allocated_quantity - member.completed_quantity,
            "active_seconds": time.get("active_seconds", 0),
            "running": time.get("running", False),
        })
    return {"id": task.id, "station": task.station,
            "delivery": is_delivery, "visa_pending": visa_pending,
            "split_assignment": split, "quantity_shares": shares,
            "active_lot": lots.get(task.id), "lot_times": lot_times.get(task.id, []),
            "scrap_quantity": sum(report["quantity"] for report in reports),
            "last_scrap": reports[-1] if reports else None,
            "remaining_quantity": max(0, task.order.quantity - task.completed_quantity),
            "timer_monitors": monitors, "timer_review": review,
            "station_name": station.display_name if station else historical_station(task.station),
            "status": status, "assigned_to": task.assigned_to, "team": task.team,
            "priority": task.priority, "quantity": task.order.quantity,
            "completed_quantity": task.completed_quantity, "available_quantity": available,
            **({"subcontract_pending": held} if (held := subcontract.withheld(db, task, snapshot)) else {}),
            "next_operation": next_operation(db, task, snapshot),
            "active_seconds": seconds, "estimated_minutes": task.estimated_minutes,
            "autonomous_allowed": bool(task.autonomous_allowed),
            "machine_seconds": machine_seconds, "machine_running": machine is not None,
            "machine_name": machine.machine_key if machine else None,
            "machine_operator": machine_operator,
            "machine_started_at": iso(machine.started_at) if machine else None,
            "incident": snapshot.get("incidents", {}).get(task.id) if snapshot and status == "ISSUE" else None,
            "issue_notes": task.issue_notes, "state": state,
            **({"technical_hold": technical_hold} if technical_hold else {}),
            "started_at": iso(active.started_at) if active else None,
            "active_operator": active_operator,
            "participant_usernames": [username(member.user_id) for member in task.workshop_members if member.allocated_quantity is None],
            "active_operators": [{"username": username(s.user_id), "responsible": s.active_task_id == task.id}
                                 for s in sessions if s.ended_at is None],
            "operator_times": operator_times,
            "server_time": iso(now)}


def bureau_position_review(batch, reference):
    review = (batch.bureau_review or {}).get("review") or {}
    return next((row for row in review.get("positions", []) if row["reference"] == reference), {})


def position_technical_hold(position):
    return bureau_position_review(position.workshop_batch, position.position_reference).get("technical_hold")


def require_technical_clearance(task):
    if position_technical_hold(task.order):
        fail("Position en attente de validation technique du Bureau : " + task.order.position_reference)


def bureau_position_spec(batch, reference):
    row = bureau_position_review(batch, reference)
    return {key: row.get(key, "") for key in ("opening", "technical_document", "accessory_preparation", "resolution")}


def atelier_visual_source(position):
    batch = position.workshop_batch
    if not batch.source_id or not position.visual_url:
        return None
    prefix = f"/v2/workshop-imports/{batch.source_id}/visual/"
    index = position.visual_url.removeprefix(prefix)
    if index == position.visual_url or not index.isdecimal():
        return None
    return batch.source_id, int(index)


def atelier_visual_selection(position, *, detail=False):
    batch = position.workshop_batch
    source = atelier_visual_source(position)
    if batch.status == "DRAFT" or source is None:
        return None
    row = bureau_position_review(batch, position.position_reference)
    crop = row.get("atelier_crop")
    if crop is None:
        crop = row.get("atelier_auto_crop")
    if detail:
        if batch.status == "CANCELLED" or crop is None:
            return None
        crop = row.get("atelier_detail_crop")
    return (*source, crop) if crop is not None else None


def position_instructions(position):
    source = (position.workshop_batch.bureau_review or {}).get("source") or {}
    return (source.get("instructions") or {}).get(position.position_reference)


def approved_operator_sheet(position):
    batch = position.workshop_batch
    if batch.status in ("DRAFT", "CANCELLED") or not batch.source_id:
        return None
    row = bureau_position_review(batch, position.position_reference)
    if row.get("checks", {}).get("atelier_text") is not True:
        return None
    return row.get("operator_sheet")


def atelier_position(position):
    batch = position.workshop_batch
    row = bureau_position_review(batch, position.position_reference)
    labels_checked = batch.status != "DRAFT" and row.get("checks", {}).get("atelier_text") is True
    selection = atelier_visual_selection(position)
    visual_url = None
    detail_selection = atelier_visual_selection(position, detail=True)
    details_visual_url = None
    if selection:
        revision = digest(selection[2])[:12]
        visual_url = f"/v2/workshop/positions/{position.id}/visual?v={revision}"
    if detail_selection:
        revision = digest(detail_selection[2])[:12]
        details_visual_url = f"/v2/workshop/positions/{position.id}/visual?detail=true&v={revision}"
    sheet = approved_operator_sheet(position)
    operator_sheet = None
    if sheet:
        revision = digest(sheet)[:12]
        operator_sheet = {"specs": sheet["specs"], "views": {
            part: f"/v2/workshop/positions/{position.id}/visual?part={part}&v={revision}"
            for part in sheet["views"]
        }}
        if sheet.get("pvc"):
            operator_sheet["pvc"] = sheet["pvc"]
        if sheet.get("manufacturing"):
            operator_sheet["manufacturing"] = sheet["manufacturing"]
    return {
        **({"operator_sheet": operator_sheet} if operator_sheet else {}),
        **({"technical_hold": row["technical_hold"]} if row.get("technical_hold") else {}),
        "reference": (position.position_reference if labels_checked and not contains_client_identity(position.position_reference, batch) else None) or f"POS-{position.id}",
        "system_type": position.system_type if labels_checked else None,
        "color": position.color if labels_checked else None,
        "bureau_spec": ({**{key: row.get(key, "") for key in ("opening", "accessory_preparation")},
                         **({"instructions": position_instructions(position)} if position_instructions(position) else {})}
                        if labels_checked else {}),
        "visual_url": visual_url,
        **({"details_visual_url": details_visual_url} if details_visual_url else {}),
    }


def is_optional_sav(code):
    return code.upper().endswith("_SAV") or code.upper() == "SAV"


def route_candidate(snapshot, tasks):
    return bool(tasks) and all(
        value(t.status) == "PENDING" and not t.completed_quantity and
        not t.assigned_to and not t.team and not t.workshop_members and
        not any(getattr(t, key, None) for key in ('scheduled_start','scheduled_end','issue_notes','estimated_minutes','autonomous_allowed')) and
        not snapshot["sessions"].get(t.id) and not snapshot["machine_cycles"].get(t.id) and
        not snapshot["lot_times"].get(t.id) and not snapshot["active_lots"].get(t.id) and
        t.id not in snapshot["worked_ids"] for t in tasks
    )


def configured_route(snapshot, position, tasks):
    material = value(position.material)
    if position.position_type == "ACCESSORY" or material not in WORKSHOP_MATERIALS:
        return {}
    stations = [s for s in snapshot["stations"].values() if value(s.material) == material and not getattr(s, "archived_at", None) and not supervision.delivery(s.code, s.display_name)]
    configured = [{"code": s.code, "name": s.display_name, "optional": is_optional_sav(s.code)} for s in stations]
    return {"configured_route": configured,
            "route_changed": [s.code for s in stations if not is_optional_sav(s.code)] != [t.station for t in tasks]}


def bureau_route(batch, snapshot, position):
    tasks = snapshot["operations"].get(position.id, [])
    if any(t.id in snapshot.get("subcontract", {}) for t in tasks):
        return {"route_candidate": False, "route_reason": "Sous-traitance en cours."}
    route = configured_route(snapshot, position, tasks)
    return plan_route(batch, tasks, snapshot, route.get("configured_route", []),
                      position.id in supervision.approved_position_ids(None, batch), supervision.delivery, digest)


def historical_station(code):
    label = (code or "").partition("_")[2]
    return {"CONTROLE": "Contrôle", "EMBALLAGE": "Emballage", "SOUDURE": "Soudure",
            "VITRAGE": "Vitrage", "LIVRAISON_ENLEVEMENT": "Livraison / Enlèvement"}.get(label, code)


def shipping_progress(db, batch, positions):
    """Minimal counts, only on the supervisor's visible positions."""
    totals = {}
    if supervision.approval(batch):
        ids = [p.id for p in batch.positions]
        for n in db.query(m.DeliveryNote).filter(m.DeliveryNote.order_id.in_(ids),
                                                m.DeliveryNote.status != "CANCELLED"):
            manifest = n.workshop_manifest or {}
            for line in manifest.get("lines", []):
                if line["id"] in positions:
                    mode = "Enlèvement externe" if manifest.get("pickup") else "Livraison MMG" if n.route_id else "Bon préparé"
                    key = (mode, n.status)
                    totals[key] = totals.get(key, 0) + line["quantity"]
    return [dict(mode=m, status=s, quantity=q) for (m, s), q in totals.items()]


def atelier_order(db, batch, snapshot=None, position_rows=None):
    position_rows = batch.positions if position_rows is None else position_rows
    if snapshot is None:
        snapshot = _load_execution_snapshot(db, [p.id for p in position_rows])
    order = serialize_workshop_order(db, batch, snapshot, position_rows=position_rows)
    positions = {position.id: position for position in position_rows}
    technical_positions = [
        {**{key: entry[key] for key in ("id", "position_type", "quantity", "width", "height", "material", "operations", "configured_route", "route_changed") if key in entry},
         **atelier_position(positions[entry["id"]])}
        for entry in order["positions"]
    ]
    public_keys = ("id", "status", "priority", "due_date", "revision", "updated_at", "updated_by",
                   "active_seconds", "shared_lot_seconds", "machine_seconds", "state", "bureau_control_required")
    visa = supervision.visible_approval(batch, position_rows)
    return {"quality_checks": supervision._rules(batch, position_rows),
            "visa": visa, "whole_order": len(position_rows) == len(batch.positions),
            **{key: order[key] for key in public_keys}, "reference": workshop_reference(batch), "internal_reference": f"AT-{batch.id}",
            "shipping": shipping_progress(db, batch, positions),
            "positions": technical_positions, "bureau_blocker_count": len(order["bureau_blockers"]),
            "has_source_visuals": any(atelier_visual_source(position) for position in position_rows)}


def serialize_workshop_order(db, batch, snapshot=None, position_rows=None):
    now = utcnow()
    position_rows = batch.positions if position_rows is None else position_rows
    if snapshot is None:
        snapshot = _load_execution_snapshot(db, [position.id for position in position_rows])
    positions = []
    for p in sorted(position_rows, key=lambda p: p.id):
        positions.append({"id": p.id, "reference": p.position_reference,
            "bureau_spec": bureau_position_spec(batch, p.position_reference),
            "position_type": p.position_type or "FABRICATION",
            "description": p.description, "quantity": p.quantity,
            "width": p.width, "height": p.height, "material": value(p.material),
            "color": p.color, "system_type": p.system_type, "visual_url": p.visual_url,
            "source_page": p.source_page, "notes": p.notes, "instructions": position_instructions(p),
            **({"technical_hold": hold} if (hold := position_technical_hold(p)) else {}),
            **bureau_route(batch, snapshot, p),
            **configured_route(snapshot, p, operations(db, p.id, snapshot)),
            "operations": [serialize_task(db, task, now, snapshot) for task in operations(db, p.id, snapshot)]})
        # Display only the people already assigned to visible operations. Eligibility stays separate.
        for operation in positions[-1]["operations"]:
            display = snapshot["assignee_names"].get(operation["assigned_to"])
            if display:
                operation["assigned_display_name"] = display
    tasks = [t for p in positions for t in p["operations"]]
    return {"id": batch.id, "source_id": batch.source_id, "reference": batch.reference, "client_name": batch.client_name,
            "bureau_control_required": bool(batch.bureau_control_required),
            "bureau_review": batch.bureau_review,
            "bureau_blockers": bureau_blockers(batch.reference, batch.client_name, positions, batch.bureau_review) if batch.bureau_control_required else [],
            "status": batch.status, "priority": batch.priority, "due_date": iso(batch.due_date),
            "notes": batch.notes, "revision": batch.revision, "positions": positions,
            "created_at": iso(batch.created_at), "created_by": batch.created_by,
            "updated_at": iso(batch.updated_at), "updated_by": batch.updated_by,
            "active_seconds": sum(t["active_seconds"] for t in tasks) + sum({entry["lot_id"]: entry["seconds"] for t in tasks for entry in t.get("lot_times", [])}.values()),
            "shared_lot_seconds": sum({entry["lot_id"]: entry["seconds"] for t in tasks for entry in t.get("lot_times", [])}.values()),
            "machine_seconds": sum(t["machine_seconds"] for t in tasks),
            "state": "block" if batch.status == "DRAFT" or any(t["status"] == "ISSUE" for t in tasks)
                     else "partial" if any(t["completed_quantity"] for t in tasks) and batch.status != "DONE"
                     else "ready"}


def contains_client_identity(text, batch):
    normalise = lambda value: "".join(char for char in unicodedata.normalize("NFKD", value or "").casefold() if char.isalnum() and not unicodedata.combining(char))
    words = [normalise(word) for word in re.split(r"\W+", batch.client_name or "")]
    tokens = {normalise(word) for word in re.split(r"\W+", text or "")}
    generic = {"societe", "society", "client", "company", "sarl", "sas", "sasu", "eurl", "ltd", "sa", "co", "inc", "llc", "ii", "iii", "iv"}
    compact = normalise(text)
    return any(word and word not in generic and ((len(word)>=3 or any(ord(char)>127 for char in word)) and word in compact or word in tokens) for word in words)


def workshop_reference(batch):
    reference = (batch.reference or "").strip()
    return f"AT-{batch.id}" if not reference or contains_client_identity(reference, batch) else reference


def coordination_identity(db, user, batch, order):
    # The workshop receives the quote number, including multi-role users in atelier mode.
    order.pop("client_name", None)
    order["reference"] = workshop_reference(batch)
    order["internal_reference"] = f"AT-{batch.id}"
    return order


def get_workshop_order(db, id, current_user, bureau=False):
    user = actor(db, current_user)
    require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    if not dispatcher(db, user):
        fail("Accès bureau ou répartition requis", 403)
    batch = batch_by_id(db, id)
    if bureau:
        require(db, user, "SALES_EDIT")
        return serialize_workshop_order(db, batch)
    return coordination_identity(db, user, batch, atelier_order(db, batch))


def load_exception_assessment(order, review):
    from .workshop_pdf_import import bureau_source_facts, resolve_preview
    if not order["source_id"]:
        fail("Le PDF source est nécessaire pour le contrôle par exception.", 422)
    source = resolve_preview(order["source_id"])
    return assess_exceptions(order, bureau_source_facts(source), review)


def get_exception_assessment(db, batch_id, current_user):
    order = get_workshop_order(db, batch_id, current_user, bureau=True)
    if order["status"] != "DRAFT":
        fail("Ce dossier est déjà transmis.", 409)
    return load_exception_assessment(order, (order["bureau_review"] or {}).get("review") or {})


def list_scoped_orders(db, material):
    batches = (db.query(m.WorkshopBatch)
               .filter(m.WorkshopBatch.status.notin_(("DRAFT", "CANCELLED")),
                       m.WorkshopBatch.positions.any(m.Order.material == m.MaterialType(material)))
               .options(selectinload(m.WorkshopBatch.positions)).order_by(m.WorkshopBatch.id.desc()).all())
    positions = {batch.id: [p for p in batch.positions if value(p.material) == material] for batch in batches}
    snapshot = _load_execution_snapshot(db, [p.id for rows in positions.values() for p in rows])
    stations = workshop_station_codes(db, material)
    snapshot["operations"] = {key: [task for task in tasks if task.station in stations]
                              for key, tasks in snapshot["operations"].items()}
    allowed_ids = {task.id for tasks in snapshot["operations"].values() for task in tasks}
    snapshot["active_lots"] = {key: {**lot, "task_ids": [task_id for task_id in lot["task_ids"] if task_id in allowed_ids],
                                     "anchor_task_id": lot["anchor_task_id"] if lot["anchor_task_id"] in allowed_ids else key}
                               for key, lot in snapshot["active_lots"].items() if key in allowed_ids}
    orders = []
    for batch in batches:
        order = atelier_order(db, batch, snapshot, position_rows=positions[batch.id])
        tasks = [task for position in order["positions"] for task in position["operations"]]
        if tasks:
            if order["visa"].get("approved") and all(t["status"] == "DONE" for t in tasks):
                order["status"] = "DONE"
            elif batch.status == supervision.WAITING or (not order["visa"].get("approved") and
                    any(p["operations"] and all(t.get("delivery") or t["status"] == "DONE"
                        for t in p["operations"]) and str(p["id"]) not in order["visa"].get("position_visas", {})
                        for p in order["positions"])):
                order["status"] = supervision.WAITING
            elif all(task["status"] == "DONE" for task in tasks):
                order["status"] = batch.status
            elif any(task["status"] == "IN_PROGRESS" or task["completed_quantity"] for task in tasks):
                order["status"] = "IN_PROGRESS"
            else:
                order["status"] = "ASSIGNED" if all(task["assigned_to"] or task["team"] for task in tasks) else "TO_ASSIGN"
        orders.append(order)
    return orders


def list_orders(db, current_user, bureau=False):
    user = actor(db, current_user)
    scope = production_scope(user)
    if scope:
        if bureau:
            fail(f"Cet accès est réservé à l’atelier {scope}.", 403)
        return list_scoped_orders(db, scope)
    require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    if not dispatcher(db, user):
        fail("Accès bureau ou répartition requis", 403)
    if bureau:
        require(db, user, "SALES_EDIT")
    batches = (db.query(m.WorkshopBatch).options(selectinload(m.WorkshopBatch.positions))
               .order_by(m.WorkshopBatch.id.desc()).all())
    snapshot = _load_execution_snapshot(db, [position.id for batch in batches for position in batch.positions])
    orders = []
    for batch in batches:
        order = atelier_order(db, batch, snapshot)
        if bureau:
            # Commercial identity stays in the explicitly authorized office view.
            order.update(reference=batch.reference, atelier_reference=f"AT-{batch.id}",
                         client_name=batch.client_name,
                         closed_without_delivery=bool((batch.bureau_review or {}).get("delivery_closure")),
                         technical_revision=(batch.bureau_review or {}).get("technical_revision"))
            office_positions = {position.id: position for position in batch.positions}
            for entry in order["positions"]:
                position = office_positions[entry["id"]]
                entry.update(**bureau_route(batch, snapshot, position),
                             reference=position.position_reference, system_type=position.system_type,
                             color=position.color, bureau_spec=bureau_position_spec(batch, position.position_reference))
        elif not bureau:
            coordination_identity(db, user, batch, order)
        orders.append(order)
    return orders


def _operator_block_releases(db, tasks, user):
    split = {}
    for task in tasks:
        status = value(task.status)
        if status not in ("PAUSED", "IN_PROGRESS"):
            continue
        shared = has_quantity_shares(task)
        # Ordinary operations clear the incident marker on start, including for non-anchor lot positions.
        if shared or (status == "PAUSED" and task.issue_notes):
            split[task.id] = shared
    if not split:
        return {}

    events = db.query(m.WorkshopEvent).filter(
        m.WorkshopEvent.task_id.in_(list(split)),
        m.WorkshopEvent.action.in_(("block", "issue", "complete", "unblock", "start")),
    ).order_by(m.WorkshopEvent.id).all()
    scraps = {}
    releases = {}
    for event in events:
        task_id = event.task_id
        if event.action == "unblock":
            reporter_id, quantity = scraps.pop(task_id, (None, 0))
            releases[task_id] = {"id": event.id,
                "rework_quantity": quantity if not split[task_id] or reporter_id == user.id else 0}
        elif event.action in ("block", "issue"):
            scraps.pop(task_id, None)
            releases.pop(task_id, None)
        elif event.action == "complete":
            scrap = event.response.get("scrap_report")
            if scrap:
                scraps[task_id] = (event.user_id, scrap["quantity"])
                releases.pop(task_id, None)
        elif not split[task_id] or event.user_id == user.id:
            releases.pop(task_id, None)
    return releases


def list_tasks(db, current_user, mine=True):
    user = actor(db, current_user)
    require_operator(db, user, "PROD_VIEW")
    restricted = mine or not dispatcher(db, user) or bool(production_scope(user))
    tasks = db.query(m.Planning).join(m.Order).join(m.WorkshopBatch).options(
        joinedload(m.Planning.order).joinedload(m.Order.workshop_batch), selectinload(m.Planning.workshop_members)
    ).filter(
        m.Planning.workshop_sequence.isnot(None), m.WorkshopBatch.status != "DRAFT"
    ).order_by(m.Planning.priority.desc(), m.Planning.id).all()
    if restricted:
        tasks = [task for task in tasks if can_work_task(user, task)]
    releases = _operator_block_releases(db, tasks, user) if restricted else {}
    snapshot = _load_execution_snapshot(db, list({task.order_id for task in tasks}))
    now = utcnow()
    result = []
    for task in tasks:
        p = task.order
        position = atelier_position(p)
        serialized = serialize_task(db, task, now, snapshot)
        if (serialized.get("technical_hold") or serialized.get("visa_pending")) and serialized["status"] != "CANCELLED":
            serialized["status"] = "ISSUE"
        if restricted:
            shares = serialized.pop("quantity_shares")
            share = next((row for row in shares if row["operator"] == user.username), None)
            serialized["my_quantity_share"] = share
            release = releases.get(task.id)
            remaining = share["remaining_quantity"] if share else serialized["remaining_quantity"]
            if release and remaining > 0 and (not serialized["split_assignment"] or share):
                serialized["block_release"] = {**release, "rework_quantity": min(remaining, release["rework_quantity"])}
        result.append({**serialized, **configured_route(snapshot, p, operations(db, p.id, snapshot)), "order_id": p.batch_id,
            "order_reference": workshop_reference(p.workshop_batch), "internal_order_reference": f"AT-{p.batch_id}", "position_id": p.id,
            "position_reference": position.pop("reference"), **position,
            "width": p.width, "height": p.height, "material": value(p.material),
            "position_type": p.position_type or "FABRICATION",
            "order_priority": p.workshop_batch.priority,
            "due_date": iso(p.workshop_batch.due_date), "revision": p.workshop_batch.revision,
            "updated_by": p.workshop_batch.updated_by,
            "updated_at": iso(p.workshop_batch.updated_at)})
    return result


def resources(db, current_user):
    user = actor(db, current_user)
    scoped = production_scope(user)
    if not scoped:
        require(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    is_dispatcher = bool(scoped) or dispatcher(db, user)
    users = db.query(m.User).filter_by(is_active=True).options(selectinload(m.User.stations)).all() if is_dispatcher else [user]
    lead_names = [" ".join(filter(None, [u.first_name, u.last_name])) or u.username for u in users
                  if pvc_lead(u) and security.valid_pliage_scope(u)] if is_dispatcher and scoped in (None, "PVC") else []
    users = [u for u in users if is_workshop_operator(db, u, scoped)] if scoped else [u for u in users if operator_permitted(db, u, "planning:start")]
    stations = db.query(m.Station).order_by(m.Station.order_index, m.Station.id).all()
    if scoped:
        stations = [s for s in stations if value(s.material) == scoped]
    elif not is_dispatcher:
        stations = [s for s in stations if s.code in station_codes(user)]
    stations = [s for s in stations if not s.archived_at]
    allowed_stations = {s.code for s in stations}
    return {"stations": [{"code": s.code, "display_name": s.display_name,
             "material": value(s.material), "order_index": s.order_index} for s in stations],
            "operators": [{"username": u.username,
                "full_name": " ".join(filter(None, [u.first_name, u.last_name])) or u.username,
                "stations": sorted(station_codes(u).intersection(allowed_stations) if scoped else station_codes(u))} for u in users],
            "teams": sorted({u.team for u in users if u.team}), "pvc_responsibles": sorted(set(lead_names))}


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
    require(db, user, "SALES_EDIT")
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
        if material not in WORKSHOP_MATERIALS:
            fail("Matériau ou atelier explicitement confirmé requis", 422)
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
        stations = [s for s in stations if not s.archived_at and not is_optional_sav(s.code) and not supervision.delivery(s.code, s.display_name)]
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
    require(db, user, "SALES_EDIT")
    batch = batch_by_id(db, batch_id, lock=True)
    before = {"revision": batch.revision, "priority": batch.priority,
              "notes": batch.notes, "due_date": iso(batch.due_date)}
    touch(db, batch, payload["expected_revision"], username=user.username)
    supervision.before_revision(db, batch)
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
    return atelier_order(db, batch)


def release_order(db, batch_id, current_user):
    user = actor(db, current_user)
    require(db, user, "PROD_EDIT", "SALES_EDIT")
    batch = batch_by_id(db, batch_id, lock=True)
    if batch.status == "DRAFT":
        if batch.bureau_control_required:
            require(db, user, "SALES_EDIT")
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
        quality.freeze(db, batch)
        batch.status = "TO_ASSIGN"
        db.flush()
    return atelier_order(db, batch)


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


def assign_position(db, position_id, username, expected_revision, current_user):
    user = actor(db, current_user)
    require_assignment(db, user)
    scoped = production_scope(user)
    position = db.query(m.Order).filter(m.Order.id == position_id, m.Order.batch_id.isnot(None)).first()
    if not position or (scoped and not position_in_workshop(position, scoped)):
        fail("Position atelier introuvable", 404)
    batch = batch_by_id(db, position.batch_id, lock=True)
    if batch.status not in ("TO_ASSIGN", "ASSIGNED", "IN_PROGRESS"):
        fail("La position doit appartenir à un dossier diffusé et ouvert")
    if batch.revision != expected_revision:
        fail("Le dossier a changé. Vérifiez les postes avant de relancer l’affectation.")

    operator = db.query(m.User).filter_by(username=username, is_active=True).first()
    if not operator or not operator_permitted(db, operator, "planning:start"):
        fail("Opérateur inactif ou non autorisé à démarrer une opération", 422)
    eligible_stations = station_codes(operator)
    if scoped:
        if not is_workshop_operator(db, operator, scoped):
            fail(f"Opérateur non habilité en {scoped}", 422)
        eligible_stations &= workshop_station_codes(db, scoped)
    tasks = db.query(m.Planning).filter(
        m.Planning.order_id == position.id, m.Planning.workshop_sequence.isnot(None),
    ).order_by(m.Planning.workshop_sequence).populate_existing().with_for_update().all()
    # Existing individual and team assignments stay with the assigned crew.
    eligible = [task for task in tasks if task.station in eligible_stations
                and value(task.status) in ("PENDING", "PAUSED")
                and not (task.assigned_to or task.team or task.workshop_members)]
    if not eligible:
        fail("Aucun poste libre et habilité pour cet opérateur", 422)
    touch(db, batch, expected_revision, username=user.username)
    for task in eligible:
        task.assigned_to = operator.username
    db.flush()
    return {"assigned_task_ids": [task.id for task in eligible], "revision": batch.revision}



def order_assignment_plan(db, batch_id, username, expected_revision, material, current_user, lock=False, *, task_ids=None):
    user = actor(db, current_user)
    require_assignment(db, user)
    scoped = production_scope(user)
    if scoped and material != scoped:
        fail(f"Affectation réservée à l’atelier {scoped}", 403)
    if material != "ALL" and material not in WORKSHOP_MATERIALS:
        fail("Périmètre atelier invalide", 422)
    batch = batch_by_id(db, batch_id, lock=lock)
    if scoped:
        require_workshop_batch(batch, scoped)
    if batch.status not in ("TO_ASSIGN", "ASSIGNED", "IN_PROGRESS"):
        fail("Le dossier doit être diffusé et ouvert")
    if batch.revision != expected_revision:
        fail("Le dossier a changé. Rechargez avant de confirmer l’affectation.")
    operator = db.query(m.User).filter_by(username=username, is_active=True).first()
    if not operator or not operator_permitted(db, operator, "planning:start"):
        fail("Opérateur inactif ou non autorisé à démarrer une opération", 422)
    positions = [position for position in batch.positions if material == "ALL" or value(position.material) == material]
    if not positions:
        fail("Aucune position dans cet atelier pour cette commande", 404 if scoped else 422)
    query = db.query(m.Planning).filter(m.Planning.order_id.in_([p.id for p in positions]),
        m.Planning.workshop_sequence.isnot(None)).order_by(m.Planning.order_id, m.Planning.workshop_sequence)
    if lock:
        query = query.populate_existing().with_for_update()
    tasks = query.all()
    if scoped:
        if not is_workshop_operator(db, operator, scoped):
            fail(f"Opérateur non habilité en {scoped}", 422)
        stations = workshop_station_codes(db, scoped)
        tasks = [task for task in tasks if task.station in stations]
    if task_ids is not None:
        # Never silently widen, trim or partly apply a selection from the grid.
        selected = set(task_ids)
        if not selected or len(selected) != len(task_ids) or material == "ALL":
            fail("Sélection invalide", 422)
        all_ids = [task.id for task in tasks]
        tasks = [task for task in tasks if task.id in selected]
        if len(tasks) != len(selected):
            fail("Sélection hors de ce dossier ou de cet atelier", 404)
        from .workshop_lots import lot_snapshot
        active, _, _ = lot_snapshot(db, all_ids)
        if (selected.intersection(active) or db.query(m.WorkshopSession).filter(
                m.WorkshopSession.task_id.in_(selected), m.WorkshopSession.ended_at.is_(None)).first()
                or db.query(m.WorkshopMachineCycle).filter(
                m.WorkshopMachineCycle.active_task_id.in_(selected)).first()):
            fail("Une tâche est déjà active. Vérifiez la sélection.")
    by_id = {position.id: position for position in positions}
    allowed = station_codes(operator)
    station_names = {station.code: station.display_name for station in db.query(m.Station).filter(m.Station.code.in_({task.station for task in tasks})).all()}
    rows, free, preserved, incompatible = [], [], [], []
    for task in tasks:
        position = by_id[task.order_id]
        available = value(task.status) in ("PENDING", "PAUSED") and not (task.assigned_to or task.team or task.workshop_members)
        if task_ids is not None:
            require_technical_clearance(task)
            if not available:
                fail("Une tâche sélectionnée n’est plus libre. Vérifiez la répartition.")
        if not available:
            decision, reason = "PRESERVED", "Affectation ou état conservé"
            preserved.append(task.id)
        elif task.station not in allowed:
            decision, reason = "INCOMPATIBLE", "Habilitation manquante"
            incompatible.append(task.id)
        else:
            decision, reason = "FREE", "Poste libre à attribuer"
            free.append(task.id)
        rows.append({"task_id": task.id, "position_id": position.id,
            "position_reference": atelier_position(position)["reference"], "material": value(position.material),
            "station": task.station, "station_name": station_names.get(task.station, task.station), "assigned_to": task.assigned_to, "team": task.team,
            "status": value(task.status), "decision": decision, "reason": reason})
    plan = {"order_id": batch.id, "reference": workshop_reference(batch), "revision": batch.revision,
        "material": material, "assigned_to": username, "free_task_ids": free,
        "preserved_task_ids": preserved, "incompatible_task_ids": incompatible,
        "can_assign": bool(free) and not incompatible, "rows": rows}
    return plan, batch, tasks, user


def preview_order_assignment(db, batch_id, username, expected_revision, material, current_user):
    return order_assignment_plan(db, batch_id, username, expected_revision, material, current_user)[0]


def assign_order(db, batch_id, username, expected_revision, material, current_user, *, task_ids=None):
    plan, batch, tasks, user = order_assignment_plan(
        db, batch_id, username, expected_revision, material, current_user, lock=True, task_ids=task_ids)
    if plan["incompatible_task_ids"]:
        fail("Aucune affectation enregistrée : l’opérateur n’est pas habilité sur tous les postes libres du périmètre.", 422)
    if not plan["free_task_ids"]:
        fail("Aucun poste libre à attribuer dans ce périmètre", 422)
    # Validate the complete plan before the single revision CAS and any task write.
    touch(db, batch, expected_revision, username=user.username)
    candidates = set(plan["free_task_ids"])
    for task in tasks:
        if task.id in candidates:
            task.assigned_to = username
    db.flush()
    return {**plan, "assigned_task_ids": plan["free_task_ids"], "revision": batch.revision}


def assign_task(db, task_id, payload, current_user, *, supervised=False):
    user = actor(db, current_user)
    if not supervised:
        require_assignment(db, user)
    scoped = production_scope(user)
    if scoped:
        stations = workshop_station_codes(db, scoped)
        candidate = db.get(m.Planning, task_id)
        if candidate is None or candidate.order is None or not task_in_workshop(candidate, scoped, stations) or not (
            candidate.order.workshop_batch and position_in_workshop(candidate.order, scoped)
        ):
            fail("Opération atelier introuvable", 404)
    task, batch = locked_task(db, task_id)
    if scoped and (not task_in_workshop(task, scoped, stations) or batch.status not in ("TO_ASSIGN", "ASSIGNED", "IN_PROGRESS", supervision.WAITING)):
        fail(f"Opération atelier fermée ou hors {scoped}", 404)
    if value(task.status) in ("IN_PROGRESS", "DONE"):
        fail("Opération active ou terminée : affectation verrouillée")
    if has_quantity_shares(task):
        fail("Utilisez la répartition des pièces pour modifier les opérateurs de ce poste.")
    target = payload.get("assigned_to", task.assigned_to)
    team = payload.get("team", task.team)
    if target:
        operator = db.query(m.User).filter_by(username=target, is_active=True).first()
        if not operator or task.station not in station_codes(operator) or not operator_permitted(db, operator, "planning:start"):
            fail("Opérateur non autorisé sur ce poste", 422)
        if scoped and not is_workshop_operator(db, operator, scoped):
            fail(f"Opérateur non habilité en {scoped}", 422)
        if team and operator.team != team:
            fail("Opérateur extérieur à l'équipe", 422)
    if team:
        members = db.query(m.User).filter_by(team=team, is_active=True).all()
        if not any(task.station in station_codes(u) and operator_permitted(db, u, "planning:start") for u in members):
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
                not permitted(db, u, "planning:start") or (scoped and not is_workshop_operator(db, u, scoped))
                for u in participants):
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
    operator = db.query(m.User).filter_by(id=user.id).populate_existing().with_for_update().one()
    if not operator.is_active:
        fail("Utilisateur inactif ou inconnu", 403)
    if production_scope(operator) and (
            not operator_permitted(db, operator, "planning:start") or not can_work_task(operator, task)):
        fail("Opération non affectée à cet opérateur ou poste non autorisé", 403)
    quality.check_free(db, user.username)
    if db.query(m.WorkshopInternalActivity).filter_by(running_user_id=user.id).first():
        fail("Cet opérateur a déjà un chronomètre actif sur une activité interne")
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
    require_operator(db, user, permission)
    task, batch = locked_task(db, task_id)
    from .workshop_lots import active_lot
    if active_lot(db, task.id):
        fail("Cette position appartient à un lot actif. Utilisez les actions du lot.")
    if not can_work_task(user, task):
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
    require_technical_clearance(task)
    if action in ("start", "join", "machine-start"):
        supervision.require_visa(db, task)
    touch(db, batch, username=user.username)
    now = utcnow()
    if has_quantity_shares(task):
        from .workshop_shares import perform_action
        perform_action(db, task, batch, user, action, payload, now)
        return _record_execution(db, task, batch, user, action, payload, fingerprint, now)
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
    return _record_execution(db, task, batch, user, action, payload, fingerprint, now)


def _record_execution(db, task, batch, user, action, payload, fingerprint, now):
    db.flush()
    if action == "complete":
        supervision.after_production(db, batch)
    response = serialize_task(db, task, now)
    if action == "complete":
        # Store the delta and attribution with the idempotent completion event.
        # A later reassignment must never move somebody else's production.
        response["production_report"] = {
            "quantity": payload["quantity"], "scrap_quantity": payload.get("scrap_quantity", 0),
            "operator": user.username, "position_id": task.order_id,
            "station": task.station, "at": iso(now),
        }
    if action == "complete" and payload.get("scrap_quantity", 0):
        report = {"quantity": payload["scrap_quantity"], "reason": payload["scrap_reason"].strip(),
                  "by": user.username, "at": iso(now)}
        response["scrap_report"] = report
        response["last_scrap"] = report
        response["scrap_quantity"] += report["quantity"]
    db.add(m.WorkshopEvent(request_id=payload["request_id"], task_id=task.id, user_id=user.id,
        action=action, payload_hash=fingerprint, response=response, created_at=now))
    db.flush()
    return response


def block_task(db, task_id, payload, current_user):
    """Chief holds an idle operation; never stops clocks or declares production."""
    user = actor(db, current_user)
    require(db, user, "planning:unblock", "PROD_EDIT")
    task, batch = locked_task(db, task_id)
    request_id, reason = payload.get("request_id"), payload.get("reason")
    if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 128:
        fail("request_id requis (1 à 128 caractères)", 422)
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 4000:
        fail("Motif de blocage requis (4000 caractères maximum)", 422)
    fingerprint = digest({"action": "block", "task_id": task_id, "user_id": user.id, "payload": payload})
    existing = db.query(m.WorkshopEvent).filter_by(request_id=request_id).first()
    if existing:
        if existing.payload_hash != fingerprint:
            fail("request_id déjà utilisé pour une autre action")
        return existing.response
    require_technical_clearance(task)
    if (value(task.status) not in ("PENDING", "PAUSED") or
            db.query(m.WorkshopSession).filter_by(task_id=task.id, ended_at=None).first() or
            db.query(m.WorkshopMachineCycle).filter_by(task_id=task.id, ended_at=None).first()):
        fail("Seule une opération à démarrer ou en pause, sans travail ni cycle actif, peut être bloquée ici. Faites d’abord mettre la tâche en pause ou signaler le blocage par l’opérateur.")
    touch(db, batch, username=user.username)
    task.status = m.PlanningStatus.ISSUE
    task.issue_notes = reason.strip()
    db.flush()
    response = serialize_task(db, task)
    db.add(m.WorkshopEvent(request_id=request_id, task_id=task.id, user_id=user.id,
        action="block", payload_hash=fingerprint, response=response))
    db.flush()
    return response


def unblock_task(db, task_id, payload, current_user, *, supervised=False):
    user = actor(db, current_user)
    if not supervised:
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
    require_technical_clearance(task)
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


def stop_forgotten_timer(db, task_id, payload, current_user, *, supervised=False):
    """Chief stops recording now; never retroactively deletes time or counts pieces."""
    user = actor(db, current_user)
    if not supervised:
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
    from .workshop_lots import active_lot
    lot = active_lot(db, task.id)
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
    if lot:
        for member in db.query(m.Planning).filter(m.Planning.id.in_(lot["task_ids"])).populate_existing().with_for_update().all():
            member.status = m.PlanningStatus.PAUSED
    db.flush()
    response = serialize_task(db, task, now)
    response["timer_review"] = {"by": user.username, "at": iso(now), "reason": reason.strip(),
                                "operator_sessions": len(sessions), "machine_stopped": bool(machine)}
    db.add(m.WorkshopEvent(request_id=request_id, task_id=task.id, user_id=user.id,
                          action="timer-stop", payload_hash=fingerprint, response=response))
    db.flush()
    return response


def review_bureau_order(db, batch_id, payload, current_user, *, by_exceptions=False):
    user = actor(db, current_user)
    require(db, user, "SALES_EDIT")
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
    order = serialize_workshop_order(db, batch)
    snapshot = order["positions"]
    review = payload["review"]
    evidence = {}
    if by_exceptions:
        assessment = load_exception_assessment(order, review)
        from .workshop_bureau import proges_pending
        issues = proges_pending(assessment, review) + assessment["document_issues"] + [f"{row['reference']} : {issue}" for row in assessment["positions"] for issue in row["issues"]]
        if issues:
            fail("Contrôle bureau incomplet : " + " · ".join(issues), 422)
        review = completed_exception_review(assessment, review)
        manufacturing = before.get("source", {}).get("manufacturing_positions", {})
        if manufacturing:
            from .workshop_operator_sheets import checked_page, checked_region, safe_content, source_for
            proges = {item["reference"]: item["proges"] for item in assessment["positions"] if item.get("proges")}
            alerts = {item["reference"]: item.get("technical_alerts", []) for item in assessment["positions"]}
            import fitz
            by_ref = {position.position_reference: position for position in batch.positions}
            for row in review["positions"]:
                position = by_ref[row["reference"]]
                sheet = manufacturing.get(position.position_reference)
                if not sheet:
                    continue
                source_path, allowed = source_for(position, sheet)
                with fitz.open(source_path) as pdf:
                    page = checked_page(pdf, position, sheet)
                    for region in sheet["views"].values():
                        checked_region(page, batch, region, allowed)
                if not safe_content(row.get("resolution", ""), batch):
                    fail("Rédigez une décision technique sans données client ou commerciales.", 422)
                if row.get("defer_technical_validation"):
                    row["technical_hold"] = {"reasons": [
                        alert["message"] for alert in alerts[row["reference"]]
                        if safe_content(alert["message"], batch)
                    ] or ["Alerte du bon d’atelier à vérifier par le Bureau."]}
                if sheet.get("layout") == "pvc-proges":
                    data = proges.get(row["reference"])
                    if not data or not safe_content(row["opening"], batch):
                        fail("Vérifiez le repère et le sens d’ouverture PVC sans données client.", 422)
                    sheet = {**sheet, "specs": {**sheet["specs"], "opening": row["opening"]},
                             "manufacturing": {**sheet["manufacturing"], "opening_side": row["opening"],
                                               "handle_height_mm": data["height"]}}
                row["operator_sheet"] = {**sheet, "manufacturing": {
                    **sheet["manufacturing"], "bureau_decision": row.get("resolution", "")
                }}
        evidence = {"mode": "exceptions-v1", "source_id": batch.source_id, "assessment": assessment}
    envelope = {"source": before.get("source", {}), "review": review,
                "by": user.username, "at": iso(utcnow()), **evidence}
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


def clear_position_technical_hold(db, position_id, payload, current_user):
    from .workshop_operator_sheets import safe_content

    user = actor(db, current_user)
    if user.role in security.SCOPED_WORKSHOP_ROLES:
        fail("Validation technique réservée au Bureau", 403)
    require(db, user, "SALES_EDIT")
    position = db.get(m.Order, position_id)
    if not position or position.batch_id is None:
        fail("Position atelier introuvable", 404)
    batch = batch_by_id(db, position.batch_id, lock=True)
    if batch.status not in ("TO_ASSIGN", "ASSIGNED", "IN_PROGRESS"):
        fail("La validation technique est réservée aux dossiers transmis et ouverts")
    decision = payload["decision"].strip()
    if not decision or not safe_content(decision, batch):
        fail("Renseignez une décision technique sans données client ou commerciales.", 422)
    envelope = json.loads(json.dumps(batch.bureau_review or {}))
    row = next((entry for entry in envelope.get("review", {}).get("positions", [])
                if entry["reference"] == position.position_reference), None)
    if not row or not row.get("technical_hold"):
        fail("Cette position n’est pas en attente de validation technique.")
    tasks = operations(db, position.id)
    if not tasks:
        fail("Aucune opération atelier pour cette position.")
    hold = row.pop("technical_hold")
    row.pop("defer_technical_validation", None)
    row["resolution"] = decision
    sheet = row["operator_sheet"]
    sheet["manufacturing"]["bureau_decision"] = decision
    touch(db, batch, payload["expected_revision"], username=user.username)
    batch.bureau_review = envelope
    receipt = {"position_id": position.id, "reference": position.position_reference,
               "revision": batch.revision, "decision": decision,
               "by": user.username, "at": iso(utcnow())}
    db.add(m.WorkshopEvent(request_id="technical-clearance-" + uuid4().hex,
        task_id=tasks[0].id, user_id=user.id, action="technical-clearance",
        payload_hash=digest(payload), response={**receipt, "previous_hold": hold}))
    db.flush()
    return receipt


def review_released_visuals(db, batch_id, payload, current_user):
    user = actor(db, current_user)
    require(db, user, "SALES_EDIT")
    batch = batch_by_id(db, batch_id, lock=True)
    if batch.status == "DRAFT":
        fail("Utilisez le contrôle bureau du brouillon", 409)
    by_id = {position.id: position for position in batch.positions}
    requested = payload["selections"]
    ids = {row["position_id"] for row in requested}
    if len(ids) != len(requested) or not ids <= by_id.keys():
        fail("Positions inconnues ou répétées", 422)
    envelope = dict(batch.bureau_review or {})
    review = dict(envelope.get("review") or {})
    rows = {row["reference"]: dict(row) for row in review.get("positions", [])}
    previous, changes = {}, {}
    for item in requested:
        position = by_id[item["position_id"]]
        ref = position.position_reference
        if not ({"crop", "detail_crop"} & item.keys()):
            fail("Indiquez le visuel à modifier.", 422)
        if any(item.get(key) is not None for key in ("crop", "detail_crop")) and not atelier_visual_source(position):
            fail("Aucun visuel PDF source pour cette position", 422)
        row = rows.setdefault(ref, {"reference": ref, "checks": {}})
        previous[ref] = {key: row.get(key) for key in ("atelier_crop", "atelier_detail_crop")}
        if "crop" in item:
            row["atelier_crop"] = item["crop"]
            row.pop("atelier_auto_crop", None)
        if "detail_crop" in item:
            if item["detail_crop"] is not None and (not (row.get("atelier_crop") or row.get("atelier_auto_crop")) or batch.status == "CANCELLED"):
                fail("Validez d’abord un croquis principal pour cette position.", 422)
            row["atelier_detail_crop"] = item["detail_crop"]
        if "crop" in item and item["crop"] is None:
            row.pop("atelier_detail_crop", None)
        changes[ref] = {key: row.get(key) for key in ("atelier_crop", "atelier_detail_crop")}
    touch(db, batch, payload["expected_revision"], username=user.username)
    review["positions"] = list(rows.values())
    batch.bureau_review = {**envelope, "review": review}
    supervision.before_revision(db, batch, ids)
    first_task = next((task for position in batch.positions for task in operations(db, position.id)), None)
    if first_task:
        db.add(m.WorkshopEvent(request_id="atelier-visual-" + uuid4().hex, task_id=first_task.id,
            user_id=user.id, action="atelier-visual-review", payload_hash=digest(payload),
            response={"before": previous, "after": changes, "by": user.username, "at": iso(utcnow())}))
    db.flush()
    return serialize_workshop_order(db, batch)


def revise_transmitted_openings(db, batch_id, payload, current_user):
    """Reopen an unstarted, transmitted dossier; never approve or release it."""
    user = actor(db, current_user)
    require(db, user, "SALES_EDIT")
    batch = batch_by_id(db, batch_id, lock=True)
    if batch.status != "TO_ASSIGN":
        fail("Révision réservée aux dossiers transmis encore à répartir, avant tout travail atelier")
    reason = payload["reason"].strip()
    if db.query(subcontract.Job.id).filter(subcontract.Job.batch_id == batch.id,
                                                subcontract.Job.state != "REFUSED").first():
        fail("Une prestation externe est rattachée à ce dossier.")
    if len(reason) < 10:
        fail("Précisez le motif de la révision technique", 422)
    by_id = {position.id: position for position in batch.positions}
    requested = payload["positions"]
    ids = [row["position_id"] for row in requested]
    if not ids or len(ids) != len(set(ids)) or not set(ids) <= by_id.keys():
        fail("Positions inconnues ou répétées", 422)
    tasks = [task for position in batch.positions for task in operations(db, position.id)]
    task_ids = [task.id for task in tasks]
    if not task_ids or any(value(task.status) != "PENDING" or task.completed_quantity
                           for task in tasks):
        fail("Travail atelier déjà engagé : révision technique non disponible")
    if (db.query(m.WorkshopSession).filter(m.WorkshopSession.task_id.in_(task_ids)).first() or
            db.query(m.WorkshopMachineCycle).filter(m.WorkshopMachineCycle.task_id.in_(task_ids)).first()):
        fail("Historique atelier présent : révision technique non disponible")
    before = json.loads(json.dumps(batch.bureau_review or {}))
    envelope = json.loads(json.dumps(before))
    review = envelope.setdefault("review", {})
    rows = {row["reference"]: row for row in review.get("positions", [])}
    changes = []
    for item in requested:
        position = by_id[item["position_id"]]
        if (position.position_type or "FABRICATION") != "FABRICATION" or not item["opening"].strip():
            fail("Une ouverture renseignée est requise pour une position de fabrication", 422)
        row = rows.setdefault(position.position_reference, {"reference": position.position_reference, "checks": {}})
        opening = item["opening"].strip()
        if opening == row.get("opening", ""):
            continue
        changes.append({"position_id": position.id, "reference": position.position_reference,
                        "before": row.get("opening", ""), "after": opening})
        row["opening"] = opening
        row["checks"] = {**row.get("checks", {}), "opening": False, "atelier_text": False}
    if not changes:
        fail("Aucune modification technique à enregistrer", 422)
    old_revision = batch.revision
    touch(db, batch, payload["expected_revision"], username=user.username)
    review["positions"] = list(rows.values())
    review["document"] = {**review.get("document", {}), "authorized": False, "version_checked": False,
                          "counts_checked": False}
    envelope.pop("snapshot", None)
    envelope.pop("validated_positions", None)
    envelope["technical_revision"] = {"reason": reason, "by": user.username, "at": iso(utcnow()),
                                      "previous_revision": old_revision, "changes": changes}
    batch.bureau_review = envelope
    batch.bureau_control_required = True
    batch.status = "DRAFT"
    db.add(m.WorkshopEvent(request_id="technical-revision-" + uuid4().hex, task_id=tasks[0].id,
        user_id=user.id, action="technical-revision", payload_hash=digest(payload),
        response={"before": before, "after": envelope, "previous_status": "TO_ASSIGN", "status": "DRAFT",
                  "previous_revision": old_revision, "revision": batch.revision}))
    db.flush()
    return serialize_workshop_order(db, batch)

def apply_current_route(db, order_id, revision, positions, current_user, confirmations=None):
    user = actor(db, current_user)
    if current_user.get("kiosk") or production_scope(user):
        fail("Accès Bureau requis", 403)
    require(db, user, "SALES_EDIT")
    require(db, user, "PROD_EDIT")
    batch = batch_by_id(db, order_id, lock=True)
    if batch.status not in ("DRAFT", "TO_ASSIGN", "ASSIGNED", "IN_PROGRESS") or supervision.approval(batch).get("approved"):
        fail("Dossier clôturé ou en attente de visa.")
    selected = {p.id: p for p in batch.positions if p.id in positions}
    if not selected or len(selected) != len(positions) or len({value(p.material) for p in selected.values()}) != 1:
        fail("Positions non reconnues.")
    db.query(m.Station).order_by(m.Station.id).with_for_update().all()
    db.query(m.Planning).filter(m.Planning.order_id.in_(list(selected))).with_for_update().all()
    snap = _load_execution_snapshot(db, list(selected))
    plans = []
    for key, p in selected.items():
        tasks = operations(db, key, snap)
        route = configured_route(snap, p, tasks)
        plan = bureau_route(batch, snap, p)
        codes = plan.get("route_target")
        confirmed = ((confirmations or {}).get(key) == plan.get("route_confirmation")
                     if confirmations is not None else route_candidate(snap, tasks))
        if (value(p.material) not in WORKSHOP_MATERIALS or not codes or not route["route_changed"]
                or codes != positions[key] or not confirmed
                or not any(not supervision.delivery(code) for code in codes)):
            fail("Parcours ou état modifié. Actualisez le dossier.")
        obsolete = [t for t in tasks if t.station not in codes]
        if obsolete and db.query(m.WorkshopEvent.id).filter(m.WorkshopEvent.task_id.in_([t.id for t in obsolete])).first():
            fail("Une opération à remplacer possède un historique.")
        plans.append((p, tasks, codes, obsolete, plan["route_frozen"]))
    touch(db, batch, revision, user.username)
    for p, tasks, codes, obsolete, frozen in plans:
        before = [{"id": t.id, "code": t.station, "priority": t.priority} for t in tasks]
        keep = {t.station:t for t in tasks if t.station in codes}
        for t in tasks[frozen:]:
            t.workshop_sequence = None
        db.flush()
        for i, code in enumerate(codes[frozen:], start=frozen):
            t = keep.get(code)
            if t is None:
                t = m.Planning(order_id=p.id, station=code, priority=batch.priority, completed_quantity=0,
                               workshop_quantity=p.quantity, status=m.PlanningStatus.PENDING)
                db.add(t)
                keep[code] = t
            t.workshop_sequence = i
        db.flush()
        for t in obsolete:
            db.delete(t)
        db.add(m.WorkshopEvent(request_id="route-"+uuid4().hex, task_id=keep[codes[frozen]].id,
              user_id=user.id, action="bureau-route", payload_hash=digest(codes),
              response={"before":before, "after":codes, "position":p.position_reference,
                        "revision":batch.revision, "by":user.username}))
    db.flush()
    return {"updated":len(plans), "revision":batch.revision}

