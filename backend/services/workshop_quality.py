"""Quality rules are pinned at release. Corrective time never creates production pieces."""
import base64
import json
from datetime import datetime

from sqlalchemy import update

from .. import models as m
from ..core import security
from . import workshop_execution as w

CONFIG_ID = -23101
CATEGORY = "WORKSHOP_QUALITY_V1"
DEFAULTS = {
    "ALU": ["Dimensions et assemblage", "Ferrures et fonctionnement", "Vitrage et étanchéité"],
    "PVC": ["Soudures et renforts", "Drainage", "Quincaillerie et vitrage"],
    "ACIER": ["Soudures et dimensions", "Traitement de surface", "Finitions"],
    "VOLET_ROULANT": ["Motorisation", "Coulisses", "Fonctionnement"],
    "PLIAGE": ["Dimensions", "Angles et épaisseur", "Finitions"],
}


def settings(db):
    row = db.get(m.AppConfig, CONFIG_ID)
    if row:
        if row.category != CATEGORY:
            w.fail("Configuration qualité indisponible")
        return json.loads(row.value)
    return {"revision": 0, "catalog": {
        code: [dict(id=key, label=label, required=True, photo=False)
               for key, label in zip(("quality", "detail", "finish", "instructions", "packing"),
                                     labels + ["Consignes et étiquetage", "Protection et emballage"])]
        for code, labels in DEFAULTS.items()}}


def office(db, current_user, data=None):
    user = w.actor(db, current_user)
    if current_user.get("kiosk") or user.role in security.SCOPED_WORKSHOP_ROLES:
        w.fail("Réservé au Bureau", 403)
    w.require(db, user, "SALES_EDIT")
    old = settings(db)
    if data is None:
        return old
    if data["revision"] != old["revision"]:
        w.fail("Configuration modifiée. Rechargez les critères.")
    catalog = data["catalog"]
    if set(catalog) != set(DEFAULTS):
        w.fail("Les cinq ateliers sont nécessaires", 422)
    for rules in catalog.values():
        for rule in rules:
            rule["label"] = rule["label"].strip()
            if not rule["label"] or rule["photo"] and not rule["required"]:
                w.fail("Libellé ou preuve invalide", 422)
        if (not 1 <= len(rules) <= 16 or not any(r["required"] for r in rules)
                or len({r["id"] for r in rules}) != len(rules)
                or len({r["label"].casefold() for r in rules}) != len(rules)):
            w.fail("Contrôles en double ou liste invalide", 422)
    result = {"revision": old["revision"] + 1, "catalog": catalog}
    encoded = json.dumps(result)
    if not old["revision"]:
        db.add(m.AppConfig(id=CONFIG_ID, category=CATEGORY, value=encoded))
    elif db.execute(update(m.AppConfig).where(m.AppConfig.id == CONFIG_ID,
                    m.AppConfig.value == json.dumps(old)).values(value=encoded)).rowcount != 1:
        w.fail("Configuration modifiée simultanément")
    db.add(m.ChatterMessage(model_name=CATEGORY, record_id=result["revision"],
                            body=encoded, author=user.username))
    db.flush()
    return result


def freeze(db, batch):
    config = settings(db)
    codes = sorted({w.value(p.material) for p in batch.positions} & set(DEFAULTS))
    if not codes:
        return
    rules = [dict(r, id=code+"-"+r["id"], label=code+" · "+r["label"]) if len(codes)>1 else r
             for code in codes for r in config["catalog"][code]]
    batch.bureau_review = {**(batch.bureau_review or {}), "quality_checks": rules,
                           "quality_revision": config["revision"]}


def validate_checks(batch, payload, result, rules=None):
    if rules is None:
        rules = (batch.bureau_review or {}).get("quality_checks")
    if rules == []:
        w.fail("Aucun contrôle configuré pour cet atelier.", 422)
    required = {r["id"] for r in rules if r["required"]} if rules else w.supervision.CHECKS
    allowed = {r["id"] for r in rules} if rules else required
    marks = payload.get("checks") or []
    if not required <= set(marks) <= allowed or len(set(marks)) != len(marks):
        w.fail("Confirmez les contrôles obligatoires avant le visa", 422)
    if any(r["photo"] for r in rules or []):
        from io import BytesIO
        from PIL import Image
        photo = payload.get("photo") or ""
        try:
            if not photo.startswith("data:image/jpeg;base64,"):
                raise ValueError
            raw = base64.b64decode(photo.split(",")[1], validate=True)
            with Image.open(BytesIO(raw), formats=["JPEG"]) as image:
                if max(image.size) > 1200:
                    raise ValueError
                cleaned = BytesIO()
                image.convert("RGB").save(cleaned, format="JPEG", quality=85)
                result["photo"] = "data:image/jpeg;base64," + base64.b64encode(cleaned.getvalue()).decode()
        except Exception:
            w.fail("Une photo JPEG valide est obligatoire", 422)
    result.update(checks=sorted(marks), approved=True, revision=batch.revision + 1)


def eligible(db, user, tasks):
    return (user and user.is_active and tasks and w.operator_permitted(db, user, "planning:start")
            and all(t.station in w.station_codes(user) for t in tasks))


def assign(db, tasks, payload, result):
    worker = db.query(m.User).filter_by(username=payload.get("operator")).first()
    qty = payload.get("quantity") or 0
    if len({t.station for t in tasks}) != 1 or not eligible(db, worker, tasks):
        w.fail("Choisissez un opérateur habilité au poste", 422)
    if not 1 <= qty <= min(t.order.quantity for t in tasks):
        w.fail("Quantité de reprise invalide", 422)
    result.update(operator=worker.username, quantity=qty, state="ASSIGNED", seconds=0,
                  material=w.value(tasks[0].order.material))


def pending_for(db, username):
    for batch in db.query(m.WorkshopBatch).filter(m.WorkshopBatch.status.in_((w.supervision.WAITING, "IN_PROGRESS"))):
        job = w.supervision.approval(batch).get("rework") or {}
        if job.get("operator") == username and job.get("state"):
            yield batch, job


def check_free(db, username):
    if any(job["state"] == "RUNNING" for _, job in pending_for(db, username)):
        w.fail("Une reprise est en cours. Terminez-la avant de démarrer.")


def job_tasks(db, batch, job):
    return [t for t in w.supervision.tasks_for(db, batch) if t.id in job["task_ids"]]


def mine(db, current_user):
    user = w.actor(db, current_user)
    return [dict(job, order_id=batch.id, reference=w.workshop_reference(batch), revision=batch.revision)
            for batch, job in pending_for(db, user.username)
            if eligible(db, user, job_tasks(db, batch, job))]


def transition(db, order_id, payload, current_user):
    from .workshop_operator_sheets import safe_content
    batch = w.batch_by_id(db, order_id, lock=True)
    actor = w.actor(db, current_user)
    user = db.query(m.User).filter_by(id=actor.id).populate_existing().with_for_update().one()
    action = payload["action"]
    w.require_operator(db, user, "planning:start" if action=="start" else "planning:stop")
    fingerprint = w.digest({"rework":order_id, "user":user.id, "data":payload})
    previous = db.query(m.WorkshopEvent).filter_by(request_id=payload["request_id"]).first()
    if previous:
        if previous.payload_hash != fingerprint:
            w.fail("Identifiant déjà utilisé")
        return previous.response
    job = dict(w.supervision.approval(batch).get("rework") or {})
    if (batch.status not in (w.supervision.WAITING, "IN_PROGRESS") or job.get("operator") != user.username or
            not eligible(db, user, job_tasks(db, batch, job))):
        w.fail("Reprise inaccessible", 403)
    now = w.utcnow()
    if action == "start":
        if job.get("state") != "ASSIGNED":
            w.fail("Reprise déjà démarrée")
        check_free(db, user.username)
        if (db.query(m.WorkshopSession).filter_by(active_user_id=user.id).first() or
                db.query(m.WorkshopInternalActivity).filter_by(running_user_id=user.id).first()):
            w.fail("Un chronomètre est déjà en cours")
        job.update(state="RUNNING", started_at=w.iso(now))
    else:
        note = (payload.get("note") or "").strip()
        if job.get("state") != "RUNNING" or not note or not safe_content(note, batch):
            w.fail("Démarrez la reprise et décrivez la correction sans données client", 422)
        start = datetime.fromisoformat(job["started_at"].removesuffix("Z"))
        job.update(state="SUBMITTED", correction=note, ended_at=w.iso(now),
                   seconds=max(0, int((now-start).total_seconds())))
    w.touch(db, batch, payload["expected_revision"], user.username)
    w.supervision.set_approval(batch, {**w.supervision.approval(batch), "rework": job})
    result = dict(job, action="rework_"+action, by=user.username, at=w.iso(now),
                  revision=batch.revision, note=job.get("correction",job["note"]))
    db.add(m.WorkshopEvent(request_id=payload["request_id"], task_id=job["task_ids"][0],
           user_id=user.id, action="supervise", payload_hash=fingerprint, response=result))
    db.flush()
    return result
