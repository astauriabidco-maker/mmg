"""Piece custody, quality control and Bureau-only commitments."""
from datetime import timezone
from decimal import Decimal
from zoneinfo import ZoneInfo
from sqlalchemy import func
from .. import models as m
from ..workshop_subcontract import Treatment as Job, TreatmentLine as Line, TreatmentEvent as Event
from ..core.time import utcnow
from . import workshop_execution as w, workshop_supervision as supervision


SERVICES = ("Peinture époxy", "Thermolaquage", "Anodisation", "Galvanisation",
            "Usinage externe", "Découpe laser", "Cintrage", "Traitement du vitrage",
            "Finition", "Autre prestation")
OFFICE = {"approve", "refuse", "send", "resend", "invoice"}
OPEN = ("REQUESTED", "APPROVED", "SENT")


def pending_position_ids(db, batch):
    return {pid for pid, in db.query(Line.position_id).join(Job).filter(
        Job.batch_id == batch.id, Job.state.in_(OPEN), Line.accepted < Line.quantity)}


def withheld_by_task(db, task_ids):
    if not task_ids:
        return {}
    return {tid: int(n) for tid, n in db.query(Line.task_id, func.sum(Line.quantity - Line.accepted))
            .join(Job).filter(Line.task_id.in_(task_ids), Job.state.in_(OPEN),
                              Line.accepted < Line.quantity).group_by(Line.task_id)}


def withheld(db, task, snapshot):
    if snapshot is not None and "subcontract" in snapshot:
        return snapshot["subcontract"].get(task.id, 0)
    return withheld_by_task(db, [task.id]).get(task.id, 0)


def authorize(db, identity, batch):
    user = w.actor(db, identity)
    scope = w.production_scope(user)
    if scope is None and (identity.get("kiosk") or user.role not in {"ADMIN", "SUPER_ADMIN", "MANAGER"}):
        w.fail("Accès Bureau ou responsable d’atelier requis.", 403)
    tasks = supervision.access(db, batch, user)
    return user, scope, {task.id: task for task in tasks}


def visible_jobs(db, batch, scope):
    query = db.query(Job).filter_by(batch_id=batch.id)
    return query.filter_by(material=scope) if scope else query


def lines(db, job):
    return db.query(Line).filter_by(job_id=job.id).order_by(Line.id).all()


def reference(position, scope):
    return w.atelier_position(position)["reference"] if scope else position.position_reference


def task_options(db, batch, tasks, scope):
    if batch.status not in ("TO_ASSIGN", "ASSIGNED", "IN_PROGRESS"):
        return []
    approved = supervision.approved_position_ids(db, batch)
    occupied = pending_position_ids(db, batch)
    delivery = supervision.delivery_codes(db)
    names = dict(db.query(m.Station.code, m.Station.display_name).all())
    return [{"id": t.id, "position_id": t.order_id, "position": reference(t.order, scope),
             "station": names.get(t.station) or t.station, "material": w.value(t.order.material),
             "quantity": t.order.quantity}
            for t in tasks.values() if t.station not in delivery and t.order_id not in approved | occupied
            and w.value(t.status) == "PENDING" and not t.completed_quantity
            and not w.position_technical_hold(t.order)]


def can_send(db, job, items, tasks):
    if job.state != "APPROVED":
        return False
    for line in items:
        task = tasks.get(line.task_id)
        if not task or w.position_technical_hold(task.order) or w.value(task.status) == "ISSUE":
            return False
        previous = [op for op in w.operations(db, task.order_id) if op.workshop_sequence < task.workshop_sequence]
        # Piece counts are fungible. Reserve the entire requested quantity before releasing any excess.
        if previous and previous[-1].completed_quantity < line.quantity + task.completed_quantity:
            return False
    return True


def workshop_date():
    return utcnow().replace(tzinfo=timezone.utc).astimezone(ZoneInfo("Europe/Paris")).date()


def view(db, batch, identity):
    _, scope, tasks = authorize(db, identity, batch)
    result = {"today": workshop_date(), "office": not scope, "revision": batch.revision, "order": f"AT-{batch.id}",
              "services": SERVICES, "choices": task_options(db, batch, tasks, scope), "jobs": []}
    if not scope:
        result["suppliers"] = [{"id": s.id, "name": s.name} for s in db.query(m.Supplier).filter_by(
            is_active=True, supplier_status="ACTIVE").order_by(m.Supplier.name)]
    for job in visible_jobs(db, batch, scope).order_by(Job.id.desc()):
        items = lines(db, job)
        snapshots = []
        for line in items:
            pos = db.get(m.Order, line.position_id)
            snapshots.append({"id": line.id, "position": reference(pos, scope), "station": line.station,
                              "quantity": line.quantity, "outside": line.outside, "inspection": line.inspection,
                              "accepted": line.accepted, "rejected": line.rejected, "rework": line.rework})
        history = [{"at": w.iso(e.at), "action": e.action, "line_id": e.line_id, "quantity": e.quantity,
                    "note": e.note, **({} if scope else {"by": e.actor, "document": e.document})}
                   for e in db.query(Event).filter_by(job_id=job.id).order_by(Event.id)
                   if not scope or e.action != "invoice"]
        row = {"id": job.id, "reference": f"ST-{job.id:05}", "material": job.material,
               "service": job.service, "specification": job.specification,
               "expected": job.expected, "state": job.state, "lines": snapshots, "history": history,
               "can_send": not scope and can_send(db, job, items, tasks)}
        if not scope and job.supplier_id:
            supplier = db.get(m.Supplier, job.supplier_id)
            row.update(supplier=supplier.name, cost_ht=str(job.cost_ht))
            if job.state == "DONE" and w.permitted(db, w.actor(db, identity), "purchases.invoice.manage"):
                invoices = db.query(m.SupplierInvoiceLine, m.SupplierInvoice).join(m.SupplierInvoice).filter(
                    m.SupplierInvoice.supplier == supplier.name, m.SupplierInvoice.status != "CANCELLED")
                if job.invoice_line_id:
                    invoices = invoices.filter(m.SupplierInvoiceLine.id == job.invoice_line_id)
                else:
                    invoices = invoices.filter(~m.SupplierInvoiceLine.id.in_(db.query(Job.invoice_line_id)
                                                .filter(Job.invoice_line_id.isnot(None))))
                row.update(invoice_line_id=job.invoice_line_id,
                           invoices=[{"id": line.id, "reference": inv.reference,
                                      "description": line.description, "amount": str(line.line_total),
                                      "purchase_id": inv.purchase_order_id} for line, inv in invoices])
        result["jobs"].append(row)
    return result

def need(ok, message):
    if not ok:
        w.fail(message, 422)


def validate_request(db, batch, tasks, scope, data):
    options = {t["id"]: t for t in task_options(db, batch, tasks, scope)}
    chosen = []
    for selection in data["lines"]:
        choice = options.get(selection["task_id"])
        need(choice and selection["quantity"] <= choice["quantity"],
             "Vérifiez le poste, la quantité, les retenues et les demandes en cours.")
        chosen.append(dict(choice, quantity=selection["quantity"]))
    need(len({c["position_id"] for c in chosen}) == len(chosen),
         "Sélectionnez un seul poste de reprise par position.")
    need(len({c["material"] for c in chosen}) == 1, "Choisissez un seul atelier par bon de sortie.")
    need(data["service"] in SERVICES, "Type de prestation inconnu.")
    return chosen


def link_invoice(db, job, user, invoice_line_id):
    w.require(db, user, "purchases.invoice.manage")
    need(job.state == "DONE" and not job.invoice_line_id, "Service non soldé ou déjà rapproché.")
    supplier = db.get(m.Supplier, job.supplier_id)
    row = db.query(m.SupplierInvoiceLine).join(m.SupplierInvoice).filter(
        m.SupplierInvoiceLine.id == invoice_line_id,
        m.SupplierInvoice.supplier == supplier.name,
        m.SupplierInvoice.status != "CANCELLED").with_for_update().first()
    need(row and not db.query(Job.id).filter_by(invoice_line_id=invoice_line_id).first(),
         "Ligne de facture absente ou déjà utilisée.")
    # Association only. Never duplicate a received quantity, invoice or stock movement.
    job.invoice_line_id = row.id


def move(job, item, data):
    count, action = data["quantity"], data["action"]
    source, target = {
        "receive": ("outside", "inspection"),
        "accept": ("inspection", "accepted"),
        "reject": ("inspection", "rejected"),
        "rework": ("rejected", "rework"),
        "resend": ("rework", "outside"),
    }[action]
    current = getattr(item, source)
    need(job.state == "SENT" and count <= current, "Quantité supérieure au solde disponible.")
    setattr(item, source, current - count)
    setattr(item, target, getattr(item, target) + count)


def change(db, batch_id, identity, data):
    from .workshop_operator_sheets import safe_content

    batch = w.batch_by_id(db, batch_id, lock=True)
    user, scope, tasks = authorize(db, identity, batch)
    action = data["action"]
    if scope and action in OFFICE:
        w.fail("Décision réservée au Bureau.", 403)
    fingerprint = w.digest({"body": data, "batch": batch.id, "actor": user.id, "workshop": scope})
    previous = db.query(Event).filter_by(request_id=data["request_id"]).first()
    if previous:
        if previous.fingerprint != fingerprint:
            w.fail("Identifiant de confirmation déjà utilisé.")
        return {"id": previous.job_id}
    if batch.status == "DONE" and action != "invoice":
        w.fail("Dossier clôturé.")
    for key in ("specification", "note"):
        if data.get(key):
            need(safe_content(data[key], batch), "Retirez les données client et commerciales.")
    w.touch(db, batch, data["expected_revision"], user.username)
    item = None
    document = (data.get("document") or "").strip().upper() or None
    if action == "request":
        chosen = validate_request(db, batch, tasks, scope, data)
        job = Job(batch_id=batch.id, material=chosen[0]["material"], service=data["service"],
                  specification=data["specification"], state="REQUESTED")
        db.add(job)
        db.flush()
        for row in chosen:
            db.add(Line(job_id=job.id, task_id=row["id"], position_id=row["position_id"],
                        station=row["station"], quantity=row["quantity"]))
    else:
        job = visible_jobs(db, batch, scope).filter_by(id=data["job_id"]).first()
        if not job:
            w.fail("Prestation introuvable.", 404)
        items = lines(db, job)
        if action in ("send", "resend"):
            expected = data.get("expected") or job.expected
            need(expected and expected >= workshop_date(),
                 "Le retour prévu doit être le jour de la sortie ou après. Actualisez la date.")
            job.expected = expected
        if action in ("approve", "refuse"):
            need(job.state == "REQUESTED", "Cette demande a déjà été traitée.")
            if action == "refuse":
                job.state = "REFUSED"
            else:
                supplier = db.get(m.Supplier, data["supplier_id"])
                need(supplier and supplier.is_active and supplier.supplier_status == "ACTIVE",
                     "Choisissez un prestataire actif.")
                job.supplier_id = supplier.id
                need(data["expected"] >= workshop_date(), "Le retour prévu ne peut pas être antérieur à aujourd’hui.")
                job.expected = data["expected"]
                job.cost_ht = Decimal(data["cost_ht"])
                job.state = "APPROVED"
        elif action == "invoice":
            link_invoice(db, job, user, data["invoice_line_id"])
        elif action == "send":
            need(can_send(db, job, items, tasks), "Attendez la validation et la disponibilité des pièces.")
            for line in items:
                line.outside = line.quantity
            job.state = "SENT"
        else:
            item = next((line for line in items if line.id == data["line_id"]), None)
            need(item, "Position inconnue sur ce bon.")
            if item.position_id in supervision.approved_position_ids(db, batch):
                w.fail("Position déjà visée.")
            if action == "resend" and w.position_technical_hold(tasks[item.task_id].order):
                w.fail("Retenue technique du Bureau active.")
            if document and db.query(Event.id).filter_by(job_id=job.id, line_id=item.id,
                                                         action=action, document=document).first():
                w.fail("Ce justificatif est déjà enregistré pour cette position.")
            move(job, item, data)
            if all(line.accepted == line.quantity for line in items):
                job.state = "DONE"
    db.add(Event(job_id=job.id, request_id=data["request_id"], fingerprint=fingerprint,
                 action=action, actor=user.username, at=utcnow(), document=document, note=data.get("note"),
                 line_id=item.id if item else None, quantity=data.get("quantity")))
    db.flush()
    return {"id": job.id}
