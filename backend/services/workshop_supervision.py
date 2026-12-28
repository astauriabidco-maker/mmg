"""Workshop decisions under the batch lock. Counts and clock entries stay immutable."""
import re
from .. import models as m
from ..core import security
from . import workshop_execution as w

WAITING = "AWAITING_VISA"
CHECKS = {"quality", "packing", "instructions"}


def delivery(code, label=""):
    # PVC packing precedes the visa. Legacy delivery tasks still require it.
    if (code or "").strip().upper() == "PVC_PREP_ENL_LIVRAISON":
        return False
    return bool(re.search(r"(?:^|[^A-Z])(LIVRAISON|DELIVERY|LIV)(?:$|[^A-Z])",
                          f"{code} {label}".upper()))


def approval(batch):
    return (batch.bureau_review or {}).get("workshop_visa") or {}


def set_approval(batch, data):
    batch.bureau_review = {**(batch.bureau_review or {}), "workshop_visa": data}


def _records(batch):
    """Existing whole-order visas cover their original positions without a migration."""
    visa = approval(batch)
    if "position_visas" in visa:
        return dict(visa["position_visas"])
    if visa.get("approved"):
        return {str(p.id): {k: visa[k] for k in ("at", "by", "revision", "checks", "note") if k in visa}
                for p in batch.positions}
    return {}


def approved_position_ids(db, batch):
    records = _records(batch)
    return {p.id for p in batch.positions if str(p.id) in records and not w.position_technical_hold(p)}


def _state(batch, records, pending=None):
    data = {"position_visas": records, "approved": bool(batch.positions) and not pending and
            all(str(p.id) in records for p in batch.positions)}
    if pending:
        data["rework"] = pending
    if data["approved"]:
        latest = max(records.values(), key=lambda row: row.get("revision") or 0)
        data.update({k: latest[k] for k in ("by", "at", "revision", "note", "checks") if k in latest})
    return data


def _rules(batch, positions):
    rules = (batch.bureau_review or {}).get("quality_checks")
    if not rules:
        return rules
    materials = {w.value(p.material) for p in positions}
    all_materials = {w.value(p.material) for p in batch.positions} & set(w.quality.DEFAULTS)
    if len(all_materials) <= 1:
        return rules
    return [r for r in rules if any(r["id"].startswith(m + "-") for m in materials)]


def visible_approval(batch, positions):
    visa = approval(batch)
    if not visa or len(positions) == len(batch.positions):
        return visa
    ids = {str(p.id) for p in positions}
    records = {k: v for k, v in _records(batch).items() if k in ids}
    local = {"position_visas": records, "approved": bool(ids) and ids <= records.keys()}
    if local["approved"]:
        local.update(max(records.values(), key=lambda row: row.get("revision") or 0))
    job = visa.get("rework")
    if job and job.get("material") in {w.value(p.material) for p in positions}:
        local["rework"] = job
    return local


def require_visa(db, task):
    if task.order_id not in approved_position_ids(db, task.order.workshop_batch):
        station = db.query(m.Station).filter_by(code=task.station).first()
        if delivery(task.station, station.display_name if station else ""):
            w.fail("Livraison verrouillée. Visa du chef ou du Bureau requis.")


def before_revision(db, batch, position_ids=None):
    visa = approval(batch)
    records = _records(batch)
    if not records:
        return
    touched = set(position_ids) if position_ids is not None else {p.id for p in batch.positions}
    affected = touched & {int(k) for k in records}
    if not affected:
        return
    if delivery_started(db, batch, affected):
        w.fail("Livraison engagée. Modification des positions déjà expédiées impossible.")
    for pid in affected:
        records.pop(str(pid))
    data = _state(batch, records, visa.get("rework"))
    set_approval(batch, data)
    if batch.status == "DONE" or visa.get("approved"):
        batch.status = WAITING


def tasks_for(db, batch):
    return db.query(m.Planning).join(m.Order).filter(
        m.Order.batch_id == batch.id, m.Planning.workshop_sequence.isnot(None)
    ).order_by(m.Planning.id).all()


def delivery_codes(db):
    return {code for code, label in db.query(m.Station.code, m.Station.display_name)
            if delivery(code, label)}


def delivery_started(db, batch, position_ids=None):
    ids = {p.id for p in batch.positions}
    selected = ids if position_ids is None else ids.intersection(position_ids)
    if not selected:
        return False
    codes = delivery_codes(db)
    if any(t.order_id in selected and t.station in codes and
           (t.completed_quantity or w.value(t.status) == "IN_PROGRESS") for t in tasks_for(db, batch)):
        return True
    sale_ids = {p.sale_order_id for p in batch.positions if p.id in selected and p.sale_order_id}
    note = m.DeliveryNote
    matches = note.order_id.in_(ids)
    if sale_ids:
        matches = matches | (note.order_id.is_(None) & note.sale_order_id.in_(sale_ids))
    for item in db.query(note).filter(matches, note.status != "CANCELLED"):
        if (item.status not in {"IN_TRANSIT", "DELIVERED", "RETURNED", "ISSUE"}
                and not (item.route and item.route.status in {"IN_PROGRESS", "IN_TRANSIT", "COMPLETED"})):
            continue
        lines = (item.workshop_manifest or {}).get("lines")
        if lines:
            if any(row.get("id") in selected for row in lines):
                return True
        elif item.order_id is None or item.order_id in selected:
            return True
    return False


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
    if action != "approve" and payload.get("position_ids") is not None:
        w.fail("La liste des positions est réservée à l’apposition du visa.", 422)
    if action in ("approve", "rework", "corrected"):
        from .workshop_subcontract import pending_position_ids
        tasks = tasks_for(db, batch)
        records = _records(batch)
        pending = approval(batch).get("rework")
        scope = w.production_scope(user)
        visible_ids = {t.order_id for t in visible}
        codes = delivery_codes(db)
        positions = {p.id: p for p in batch.positions}
        if action == "corrected":
            if not pending or not note:
                w.fail("Indiquez la correction apportée", 422)
            if pending.get("state") not in (None, "SUBMITTED"):
                w.fail("Attendez le retour de l’opérateur avant de vérifier la reprise")
            chosen = [t for t in visible if t.id in pending["task_ids"]]
            if len(chosen) != len(pending["task_ids"]):
                w.fail("Reprise hors de votre atelier", 403)
            result.update(positions=pending["positions"], stations=pending["stations"],
                          task_ids=pending["task_ids"])
            pending = None
        else:
            if action == "approve":
                if ids:
                    w.fail("Le visa porte sur des positions et non sur des opérations.", 422)
                requested = payload.get("position_ids")
                if requested is None:
                    requested = sorted(visible_ids)
                if not requested or len(set(requested)) != len(requested):
                    w.fail("Choisissez chaque position une seule fois.", 422)
                selected = set(requested)
            else:
                if not chosen or not note or any(t.station in codes for t in chosen):
                    w.fail("Précisez le poste de fabrication, les positions et le motif", 422)
                selected = {t.order_id for t in chosen}
            if not selected <= visible_ids:
                w.fail("Position inaccessible", 403)
            rows = [t for t in tasks if t.order_id in selected]
            visible_task_ids = {t.id for t in visible}
            if any(t.id not in visible_task_ids for t in rows):
                w.fail("Opération hors atelier", 403)
            if len({w.value(positions[i].material) for i in selected}) != 1:
                w.fail("Visez un atelier à la fois.", 422)
            if any(str(i) in records for i in selected):
                w.fail("Une position est déjà visée.")
            if pending and (action == "rework" or any(t.id in pending["task_ids"] for t in rows)):
                w.fail("Vérifiez la reprise demandée avant de viser ces positions.")
            if not ready(rows, codes) or selected != {t.order_id for t in rows if t.station not in codes}:
                w.fail("Visa impossible. Vérifiez la fabrication et les blocages.")
            if selected & pending_position_ids(db, batch):
                w.fail("Sous-traitance en attente de retour conforme.")
            if action == "approve":
                bureau = not scope
                if bureau and (user.role not in {"ADMIN", "MANAGER"} or current_user.get("kiosk")):
                    w.fail("Visa réservé au chef de l’atelier ou au Bureau", 403)
                if bureau and not note:
                    w.fail("Indiquez pourquoi le Bureau remplace le chef d’atelier.", 422)
                chosen = [t for t in rows if t.station not in codes]
                group = [positions[i] for i in sorted(selected)]
                result.update(position_ids=sorted(selected), bureau=bureau,
                              material=w.value(group[0].material),
                              positions=[w.atelier_position(p)["reference"] for p in group])
                w.quality.validate_checks(batch, payload, result, rules=_rules(batch, group))
                for i in selected:
                    records[str(i)] = {k: result[k] for k in
                                       ("by", "at", "revision", "note", "checks", "material", "bureau")}
            else:
                result["position_ids"] = sorted(selected)
                w.quality.assign(db, chosen, payload, result)
                pending = dict(result)
        data = _state(batch, records, pending)
        w.touch(db, batch, username=user.username)
        set_approval(batch, data)
        if data["approved"]:
            batch.status = "DONE" if all(w.value(t.status) == "DONE" for t in tasks) else "IN_PROGRESS"
        elif ready(tasks, codes):
            batch.status = WAITING
        else:
            batch.status = "IN_PROGRESS"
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
