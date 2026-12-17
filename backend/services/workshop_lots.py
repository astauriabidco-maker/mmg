"""Station lots: one human clock, explicit per-position production, no schema change."""
from . import workshop_execution as w

m = w.m


def ids_from(payload):
    ids = payload.get("task_ids")
    if (not isinstance(ids, list) or not 1 <= len(ids) <= 200 or
            any(type(n) is not int or n <= 0 for n in ids) or len(set(ids)) != len(ids)):
        w.fail("Choisissez de 1 à 200 opérations distinctes du même poste", 422)
    return sorted(ids)


def replay(db, user, action, payload):
    rid = payload.get("request_id")
    if not isinstance(rid, str) or not rid.strip() or len(rid) > 128:
        w.fail("request_id requis (1 à 128 caractères)", 422)
    fingerprint = w.digest({"action": action, "user": user.id, "payload": payload})
    event = db.query(m.WorkshopEvent).filter_by(request_id=rid).first()
    if event and (event.user_id != user.id or event.payload_hash != fingerprint):
        w.fail("request_id déjà utilisé pour une autre action")
    return fingerprint, event.response if event else None


def remember(db, user, action, payload, fingerprint, anchor, response):
    db.add(m.WorkshopEvent(request_id=payload["request_id"], task_id=anchor,
        user_id=user.id, action=action, payload_hash=fingerprint, response=response))
    db.flush()
    return response


def lot_snapshot(db, task_ids):
    # Existing immutable events identify shared-clock sessions, including after reload.
    sessions = db.query(m.WorkshopSession).filter(m.WorkshopSession.task_id.in_(task_ids)).all()
    by_id = {session.id: session for session in sessions}
    events = db.query(m.WorkshopEvent).filter(
        m.WorkshopEvent.task_id.in_(task_ids), m.WorkshopEvent.action == "lot-start"
    ).order_by(m.WorkshopEvent.id).all()
    active, shared, history = {}, set(), {}
    now = w.utcnow()
    for event in events:
        data = event.response
        session = by_id.get(data.get("session_id"))
        if not session:
            continue
        shared.add(session.id)
        seconds = session.total_seconds if session.ended_at else max(0, int((now-session.started_at).total_seconds()))
        for task_id in data["task_ids"]:
            history.setdefault(task_id, []).append({"lot_id": data["lot_id"], "seconds": seconds,
                "operator": data["operator"], "shared": True})
            if session.ended_at is None:
                active[task_id] = {**data, "elapsed_seconds": seconds, "time_scope": "LOT"}
    return active, shared, history


def active_lots(db):
    # Targeted to open sessions; a closed session can never resurrect an old lot.
    sessions = db.query(m.WorkshopSession).filter(m.WorkshopSession.ended_at.is_(None)).all()
    by_id = {session.id: session for session in sessions}
    if not by_id:
        return {}
    events = db.query(m.WorkshopEvent).filter(
        m.WorkshopEvent.task_id.in_([session.task_id for session in sessions]),
        m.WorkshopEvent.action == "lot-start").order_by(m.WorkshopEvent.id.desc()).all()
    result = {}
    for event in events:
        session = by_id.get(event.response.get("session_id"))
        if session and session.task_id == event.task_id and session.user_id == event.user_id:
            for task_id in event.response["task_ids"]:
                result.setdefault(task_id, event.response)
    return result


def active_lot(db, task_id):
    return active_lots(db).get(task_id)


def assignment_plan(db, batch_id, payload, current_user, lock=False):
    user = w.actor(db, current_user)
    w.require_assignment(db, user)
    scope = w.production_scope(user)
    batch = w.batch_by_id(db, batch_id, lock=lock)
    if scope:
        w.require_workshop_batch(batch, scope)
        if payload.get("station") not in w.workshop_station_codes(db, scope):
            w.fail(f"Affectation par lot réservée à l’atelier {scope}", 403)
    if batch.status not in ("TO_ASSIGN", "ASSIGNED", "IN_PROGRESS"):
        w.fail("Le chantier doit être diffusé et ouvert")
    if batch.revision != payload.get("expected_revision"):
        w.fail("Le dossier a changé. Rechargez la répartition.")
    ids = ids_from(payload)
    tasks = db.query(m.Planning).options(w.joinedload(m.Planning.order).joinedload(m.Order.workshop_batch), w.selectinload(m.Planning.workshop_members)).filter(m.Planning.id.in_(ids)).order_by(m.Planning.id)
    if lock:
        # PostgreSQL can lock the tasks, while the related rows are outer-joined.
        tasks = tasks.populate_existing().with_for_update(of=m.Planning)
    tasks = tasks.all()
    station = payload.get("station")
    if len(tasks) != len(ids) or any(t.order is None or t.workshop_sequence is None or t.order.batch_id != batch.id or t.station != station for t in tasks):
        w.fail("Toutes les positions doivent appartenir au même chantier et au même poste", 422)
    if scope:
        stations = w.workshop_station_codes(db, scope)
        if any(not w.task_in_workshop(task, scope, stations) for task in tasks):
            w.fail(f"Affectation par lot réservée à l’atelier {scope}", 403)
    operator = db.query(m.User).filter_by(username=payload.get("assigned_to"), is_active=True).first()
    if not operator or station not in w.station_codes(operator) or not w.operator_permitted(db, operator, "planning:start") or (
        scope and not w.is_workshop_operator(db, operator, scope)
    ):
        w.fail("Opérateur inactif ou non habilité sur ce poste", 422)
    rows, free = [], []
    active = active_lots(db)
    for task in tasks:
        preserved = (task.assigned_to or task.team or task.workshop_members or
            w.value(task.status) not in ("PENDING", "PAUSED") or active.get(task.id))
        if not preserved:
            free.append(task.id)
        rows.append({"task_id": task.id, "position_reference": w.atelier_position(task.order)["reference"],
            "assigned_to": task.assigned_to, "status": w.value(task.status),
            "decision": "PRESERVED" if preserved else "FREE"})
    return {"order_id": batch.id, "revision": batch.revision, "station": station,
        "assigned_to": operator.username, "rows": rows, "free_task_ids": free,
        "preserved_task_ids": [t.id for t in tasks if t.id not in free],
        "can_assign": bool(free)}, batch, tasks, user


def assign(db, batch_id, payload, current_user):
    user = w.actor(db, current_user)
    w.require_assignment(db, user)
    scope = w.production_scope(user)
    batch = w.batch_by_id(db, batch_id, lock=True)
    if scope:
        w.require_workshop_batch(batch, scope)
    fingerprint, old = replay(db, user, "station-assign", {**payload, "order_id": batch_id})
    if old is not None:
        if scope:
            tasks = db.query(m.Planning).filter(m.Planning.id.in_(ids_from(payload))).all()
            stations = w.workshop_station_codes(db, scope)
            if len(tasks) != len(ids_from(payload)) or any(not w.task_in_workshop(task, scope, stations) for task in tasks):
                w.fail(f"Affectation par lot réservée à l’atelier {scope}", 403)
        return old
    plan, batch, tasks, user = assignment_plan(db, batch_id, payload, current_user, lock=True)
    if not plan["free_task_ids"]:
        w.fail("Aucune opération libre dans cette sélection ; affectations existantes conservées", 422)
    w.touch(db, batch, payload["expected_revision"], username=user.username)
    for task in tasks:
        if task.id in plan["free_task_ids"]:
            task.assigned_to = payload["assigned_to"]
    db.flush()
    response = {**plan, "revision": batch.revision, "assigned_task_ids": plan["free_task_ids"]}
    return remember(db, user, "station-assign", {**payload, "order_id": batch_id}, fingerprint,
        plan["free_task_ids"][0], response)


def start(db, payload, current_user):
    ids = ids_from(payload)
    user = w.actor(db, current_user)
    w.require_operator(db, user, "planning:start")
    anchor, batch = w.locked_task(db, ids[0])
    fingerprint, old = replay(db, user, "lot-start", payload)
    if old is not None:
        return old
    tasks = db.query(m.Planning).options(w.joinedload(m.Planning.order).joinedload(m.Order.workshop_batch), w.selectinload(m.Planning.workshop_members)).filter(m.Planning.id.in_(ids)).order_by(m.Planning.id).populate_existing().with_for_update(of=m.Planning).all()
    if len(tasks) != len(ids) or any(t.order is None or t.workshop_sequence is None or t.order.batch_id != batch.id or t.station != anchor.station for t in tasks):
        w.fail("Un lot regroupe uniquement les positions d’un chantier au même poste", 422)
    snapshot = w._load_execution_snapshot(db, [task.order_id for task in tasks])
    active = active_lots(db)
    machine_tasks = {row[0] for row in db.query(m.WorkshopMachineCycle.active_task_id).filter(m.WorkshopMachineCycle.active_task_id.in_(ids)).all()}
    for task in tasks:
        if not w.can_work_task(user, task):
            w.fail("Position non affectée à cet opérateur ou poste non autorisé", 403)
        w.require_technical_clearance(task)
        if task.workshop_members:
            w.fail("Conservez le parcours collectif pour les opérations avec participants", 422)
        if w.value(task.status) not in ("PENDING", "PAUSED") or active.get(task.id):
            w.fail("Une position est déjà en cours, bloquée ou terminée")
        if w.available_quantity(db, task, snapshot) <= 0:
            w.fail("Une position attend les pièces du poste amont")
        if task.id in machine_tasks:
            w.fail("Un cycle machine est déjà actif")
    w.touch(db, batch, username=user.username)
    now = w.utcnow()
    w.open_operator_session(db, anchor, user, now, responsible=True)
    for task in tasks:
        task.status = m.PlanningStatus.IN_PROGRESS
        task.issue_notes = None
    batch.status = "IN_PROGRESS"
    db.flush()
    session = db.query(m.WorkshopSession).filter_by(active_task_id=anchor.id).one()
    response = {"lot_id": payload["request_id"], "anchor_task_id": anchor.id, "task_ids": ids,
        "order_id": batch.id, "station": anchor.station, "operator": user.username,
        "session_id": session.id, "started_at": w.iso(now)}
    return remember(db, user, "lot-start", payload, fingerprint, anchor.id, response)


def finish(db, anchor_id, action, payload, current_user):
    user = w.actor(db, current_user)
    w.require_operator(db, user, {"report": "planning:stop", "pause": "planning:pause", "issue": "planning:report_issue"}[action])
    anchor, batch = w.locked_task(db, anchor_id)
    body = {**payload, "anchor_task_id": anchor_id}
    fingerprint, old = replay(db, user, "lot-"+action, body)
    if old is not None:
        return old
    lot = active_lot(db, anchor.id)
    if not lot or lot["anchor_task_id"] != anchor.id or lot["lot_id"] != payload.get("lot_id") or lot["operator"] != user.username:
        w.fail("Lot actif nominatif requis", 403)
    tasks = db.query(m.Planning).filter(m.Planning.id.in_(lot["task_ids"])).order_by(m.Planning.id).populate_existing().with_for_update().all()
    for task in tasks:
        if not w.can_work_task(user, task) or w.value(task.status) != "IN_PROGRESS":
            w.fail("Le lot a changé. Rechargez avant de déclarer.", 409)
    session = db.get(m.WorkshopSession, lot["session_id"])
    if not session or session.ended_at is not None:
        w.fail("Session du lot déjà fermée")
    rows = payload.get("rows", [])
    reports = {}
    if action == "report":
        if not isinstance(rows, list) or len(rows) != len(tasks):
            w.fail("Une ligne de résultat est requise pour chaque position", 422)
        for row in rows:
            if not isinstance(row, dict):
                w.fail("Résultat de position invalide", 422)
            tid, quantity, scrap = row.get("task_id"), row.get("quantity"), row.get("scrap_quantity", 0)
            if type(tid) is not int or tid not in lot["task_ids"] or tid in reports:
                w.fail("Position dupliquée ou extérieure au lot", 422)
            if any(type(n) is not int or n < 0 for n in (quantity, scrap)):
                w.fail("Quantités entières positives ou nulles requises", 422)
            task = next(t for t in tasks if t.id == tid)
            if quantity + scrap > w.available_quantity(db, task):
                w.fail("Quantité supérieure au disponible pour une position")
            if scrap and (not isinstance(row.get("scrap_reason"), str) or not row["scrap_reason"].strip() or len(row["scrap_reason"]) > 4000):
                w.fail("Motif du rebut requis pour la position", 422)
            reports[tid] = row
        if not any(row["quantity"] + row.get("scrap_quantity", 0) > 0 for row in reports.values()):
            w.fail("Déclarez au moins une pièce ou mettez le lot en pause", 422)
    else:
        reason = payload.get("reason")
        if not isinstance(reason, str) or not reason.strip() or len(reason) > 4000:
            w.fail("Motif requis", 422)
        if action == "issue" and payload.get("task_id") not in lot["task_ids"]:
            w.fail("Choisissez la position bloquée", 422)
    w.touch(db, batch, username=user.username)
    now = w.utcnow()
    w.close_operator_session(db, session, now, "Lot : "+action)
    for task in tasks:
        task.status = m.PlanningStatus.PAUSED
        if action == "report":
            row = reports[task.id]; quantity, scrap = row["quantity"], row.get("scrap_quantity", 0)
            task.completed_quantity += quantity
            task.status = m.PlanningStatus.ISSUE if scrap else m.PlanningStatus.DONE if task.completed_quantity == task.order.quantity else m.PlanningStatus.PAUSED
            if quantity + scrap:
                report = {"quantity": quantity, "scrap_quantity": scrap, "operator": user.username,
                    "position_id": task.order_id, "station": task.station, "at": w.iso(now), "lot_id": lot["lot_id"]}
                response = {"production_report": report, "completed_quantity": task.completed_quantity, "quantity": task.order.quantity, "status": w.value(task.status)}
                if scrap:
                    task.issue_notes = f"{scrap} rebut(s) : {row['scrap_reason'].strip()}. Contrôle chef requis avant reprise."
                    response["scrap_report"] = {"quantity": scrap, "reason": row["scrap_reason"].strip(), "by": user.username, "at": w.iso(now)}
                db.add(m.WorkshopEvent(request_id="lot-row-"+w.digest([payload["request_id"],task.id]),
                    task_id=task.id, user_id=user.id, action="complete",
                    payload_hash=w.digest(row), response=response, created_at=now))
        elif action == "issue" and task.id == payload["task_id"]:
            task.status = m.PlanningStatus.ISSUE
            task.issue_notes = payload["reason"].strip()
    db.flush()
    all_tasks = db.query(m.Planning).join(m.Order).filter(m.Order.batch_id == batch.id).all()
    if all_tasks and all(w.value(t.status) == "DONE" for t in all_tasks):
        batch.status = "DONE"
    snapshot = w._load_execution_snapshot(db, [task.order_id for task in tasks])
    response = {"lot_id": lot["lot_id"], "task_ids": lot["task_ids"], "action": action,
        "shared_seconds": session.total_seconds, "positions": [w.serialize_task(db, t, now, snapshot) for t in tasks]}
    return remember(db, user, "lot-"+action, body, fingerprint, anchor.id, response)
