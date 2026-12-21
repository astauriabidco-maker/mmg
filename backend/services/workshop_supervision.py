"""Workshop decisions under the batch lock. Counts and clock entries stay immutable."""
import re
from .. import models as m
from ..core import security
from . import workshop_execution as w

WAITING = "AWAITING_VISA"
CHECKS = {"quality", "packing", "instructions"}


def delivery(code, label=""):
    return bool(re.search(r"(?:^|[^A-Z])(LIVRAISON|DELIVERY|LIV)(?:$|[^A-Z])",
                          f"{code} {label}".upper()))


def approval(batch):
    return (batch.bureau_review or {}).get("workshop_visa") or {}


def set_approval(batch, data):
    batch.bureau_review = {**(batch.bureau_review or {}), "workshop_visa": data}


def require_visa(db, task):
    if not approval(task.order.workshop_batch).get("approved"):
        station = db.query(m.Station).filter_by(code=task.station).first()
        if delivery(task.station, station.display_name if station else ""):
            w.fail("Livraison verrouillée. Visa du chef ou du Bureau requis.")


def before_revision(db, batch):
    if not approval(batch).get("approved"):
        return
    if delivery_started(db, batch):
        w.fail("Livraison engagée. Modification du dossier visé impossible.")
    set_approval(batch, {})
    batch.status = WAITING


def tasks_for(db, batch):
    return db.query(m.Planning).join(m.Order).filter(
        m.Order.batch_id == batch.id, m.Planning.workshop_sequence.isnot(None)
    ).order_by(m.Planning.id).all()


def delivery_codes(db):
    return {code for code, label in db.query(m.Station.code, m.Station.display_name)
            if delivery(code, label)}


def delivery_started(db, batch):
    codes = delivery_codes(db)
    return any(t.station in codes and (t.completed_quantity or w.value(t.status) == "IN_PROGRESS")
               for t in tasks_for(db, batch))


def ready(tasks, codes):
    work = [t for t in tasks if t.station not in codes]
    return (bool(work) and all(w.value(t.status) == "DONE" and
            t.completed_quantity == t.order.quantity for t in work)
            and all(not w.position_technical_hold(t.order) and
                    w.value(t.status) not in ("IN_PROGRESS", "ISSUE") for t in tasks))


def after_production(db, batch):
    db.flush()
    tasks = tasks_for(db, batch)
    if not ready(tasks, delivery_codes(db)):
        return
    if not approval(batch).get("approved"):
        batch.status = WAITING
    elif all(w.value(t.status) == "DONE" for t in tasks):
        batch.status = "DONE"


def access(db, batch, user):
    scope = w.production_scope(user)
    if batch.status in ("DRAFT", "CANCELLED"):
        w.fail("Dossier non transmis ou annulé")
    tasks = tasks_for(db, batch)
    if scope:
        stations = w.workshop_station_codes(db, scope)
        tasks = [t for t in tasks if w.task_in_workshop(t, scope, stations)]
    else:
        if user.role in security.SCOPED_WORKSHOP_ROLES:
            w.fail("Atelier non autorisé", 403)
        w.require(db, user, "planning:assign", "PROD_EDIT", "SALES_EDIT")
    if not tasks:
        w.fail("Aucune opération accessible", 404)
    return tasks


def history(db, order_id, current_user):
    user = w.actor(db, current_user)
    batch = w.batch_by_id(db, order_id)
    tasks = access(db, batch, user)
    events = [event.response for event in db.query(m.WorkshopEvent).filter(
        m.WorkshopEvent.task_id.in_([t.id for t in tasks]),
        m.WorkshopEvent.action == "supervise").order_by(m.WorkshopEvent.id.desc()).all()]

    # Resolve only people recorded on accessible events, including former operators.
    def participants(event):
        return [event.get("by"), event.get("operator"), *(event.get("previous") or [])]

    logins = {login for event in events for login in participants(event) if login}
    names = {login: " ".join(filter(None, [first, last])).strip() or login
             for login, first, last in db.query(m.User.username, m.User.first_name, m.User.last_name)
             .filter(m.User.username.in_(logins))} if logins else {}
    return [dict(event, display_names={key: names[key] for key in participants(event) if key in names})
            for event in events]


def supervise(db, order_id, payload, current_user):
    user = w.actor(db, current_user)
    batch = w.batch_by_id(db, order_id, lock=True)
    visible = access(db, batch, user)
    fingerprint = w.digest({"order": order_id, "user": user.id, "data": payload})
    previous = db.query(m.WorkshopEvent).filter_by(request_id=payload["request_id"]).first()
    if previous:
        if previous.payload_hash != fingerprint:
            w.fail("Identifiant déjà utilisé")
        return previous.response
    if batch.revision != payload["expected_revision"]:
        w.fail("Dossier modifié. Rechargez avant de confirmer.")
    if batch.status == "DONE":
        w.fail("Chantier clôturé")
    action, note = payload["action"], (payload.get("note") or "").strip()
    from .workshop_operator_sheets import safe_content
    if note and not safe_content(note, batch):
        w.fail("Retirez les données client et commerciales de la note.", 422)
    ids = payload.get("task_ids") or []
    chosen = [t for t in visible if t.id in ids]
    if len(chosen) != len(ids):
        w.fail("Opération inaccessible ou en double", 403)
    result = {"by": user.username, "at": w.iso(w.utcnow()), "action": action,
              "note": note, "task_ids": ids, "positions": [w.atelier_position(t.order)["reference"] for t in chosen],
              "stations": [t.station for t in chosen]}
    if action in ("approve", "rework", "corrected"):
        tasks = tasks_for(db, batch)
        if len(visible) != len(tasks) or {t.order_id for t in tasks} != {p.id for p in batch.positions}:
            w.fail("Visa d’un chantier multi-ateliers réservé au Bureau", 403)
        if approval(batch).get("approved") or not ready(tasks, delivery_codes(db)):
            w.fail("Visa impossible. Vérifiez la fabrication et les blocages.")
        pending = approval(batch).get("rework")
        if action == "corrected":
            if pending and pending.get("state") not in (None, "SUBMITTED"):
                w.fail("Attendez le retour de l’opérateur avant de vérifier la reprise")
            if not pending or not note:
                w.fail("Indiquez la correction apportée", 422)
            data = {}
        elif pending:
            w.fail("Vérifiez la reprise demandée avant de viser le chantier.")
        elif action == "approve":
            w.quality.validate_checks(batch, payload, result)
            data = {k:v for k,v in result.items() if k != "photo"}
        else:
            codes = delivery_codes(db)
            if not chosen or not note or any(t.station in codes for t in chosen):
                w.fail("Précisez le poste de fabrication, les positions et le motif", 422)
            w.quality.assign(db, chosen, payload, result)
            data = {"rework": dict(result)}
        w.touch(db, batch, username=user.username)
        set_approval(batch, data)
        batch.status = ("DONE" if all(w.value(t.status) == "DONE" for t in tasks)
                        else "IN_PROGRESS") if action == "approve" else WAITING
    else:
        if not chosen or (action not in ("transfer", "remove") and len(chosen) != 1):
            w.fail("Sélection invalide", 422)
        if action in ("pause", "resolve", "hold", "send") and not note:
            w.fail("Indiquez le motif ou la solution", 422)
        if action in ("transfer", "remove") and len({t.station for t in chosen}) != 1:
            w.fail("Sélectionnez un seul poste à la fois", 422)
        target = payload.get("operator") if action == "transfer" else None
        if action == "transfer" and not target:
            w.fail("Opérateur requis", 422)
        result["previous"] = [t.assigned_to or t.team for t in chosen]
        result["operator"] = target
        for task in chosen:
            status = w.value(task.status)
            if action in ("remove", "transfer"):
                if status not in ("PAUSED", "PENDING", "ISSUE") or w.has_quantity_shares(task):
                    w.fail("Mettez en pause ou utilisez la répartition des pièces.")
                if db.query(m.WorkshopSession).filter_by(task_id=task.id, ended_at=None).first() or db.query(
                        m.WorkshopMachineCycle).filter_by(active_task_id=task.id).first():
                    w.fail("Un chronomètre est encore actif.")
                if not target and not (task.team or task.assigned_to or task.workshop_members):
                    w.fail("Tâche déjà sans opérateur")
                w.assign_task(db, task.id, {"assigned_to": target, "team": None,
                              "participant_usernames": []}, current_user, supervised=True)
            elif action == "pause":
                from .workshop_lots import active_lot
                if active_lot(db, task.id) or w.has_quantity_shares(task):
                    w.fail("Mettez en pause le lot ou les parts à la borne.")
                w.stop_forgotten_timer(db, task.id, {"request_id": "pause-" + fingerprint,
                                       "reason": note}, current_user, supervised=True)
            elif action == "resolve":
                w.unblock_task(db, task.id, {"request_id": "solve-" + fingerprint,
                               "reason": note}, current_user, supervised=True)
            elif action in ("send", "hold"):
                if status != "ISSUE" and not w.position_technical_hold(task.order):
                    w.fail("Aucun blocage actif")
                w.touch(db, batch, username=user.username)
                label = "Transmis au Bureau" if action == "send" else "En attente"
                task.issue_notes = (task.issue_notes or "") + f"\n{label} · {user.username} · {note}"
            else:
                w.fail("Décision inconnue", 422)
        db.flush()
    result["revision"] = batch.revision
    db.add(m.WorkshopEvent(request_id=payload["request_id"], task_id=(chosen or visible)[0].id,
           user_id=user.id, action="supervise", payload_hash=fingerprint, response=result))
    db.flush()
    return result
