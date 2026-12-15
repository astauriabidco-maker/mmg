"""Internal workshop tasks and operator time outside fabrication."""

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .. import models as m
from ..core import security
from ..core.time import utcnow
from . import workshop_execution as execution

CATEGORIES = {
    "handling": ("Manutention et quai", {
        "loading": "Chargement", "unloading": "Déchargement", "moving": "Déplacement de marchandises",
    }),
    "supplies": ("Stock et approvisionnement interne", {
        "stocking": "Rangement du stock", "replenishment": "Réapprovisionnement des postes", "counting": "Inventaire",
    }),
    "cleaning": ("Nettoyage et rangement", {
        "housekeeping": "Nettoyage de l’atelier", "tidying": "Rangement et remise en ordre",
    }),
    "waste": ("Déchets et recyclage", {
        "sorting": "Tri des chutes et déchets", "collection": "Vidage des bacs et préparation de l’enlèvement",
    }),
    "equipment": ("Entretien et préparation des équipements", {
        "maintenance": "Entretien courant", "setup": "Préparation des équipements", "consumable": "Remplacement d’un consommable",
    }),
    "safety": ("Sécurité et contrôles d’atelier", {
        "inspection": "Vérification des protections", "circulation": "Contrôle des zones de circulation",
    }),
    "organisation": ("Organisation et formation", {
        "briefing": "Briefing et transmission des consignes", "training": "Accueil et formation",
    }),
    "other": ("Autre activité interne", {"other": "Activité à préciser"}),
    "folding": ("Pliage", {"folding": "Pliage de pièces"}),
}
OPERATOR_ACTIONS = {
    "start": "planning:start", "pause": "planning:pause",
    "block": "planning:report_issue", "complete": "planning:stop",
}
Activity = m.WorkshopInternalActivity
Event = m.WorkshopInternalActivityEvent


def operator_label(user):
    return " ".join(filter(None, [user.first_name, user.last_name])) or user.username


def eligible_operator(db, user):
    return bool(user and user.is_active and (user.role == "OPERATOR" or security.scoped_workshop_operator(user))
                and execution.operator_permitted(db, user, "PROD_VIEW")
                and execution.operator_permitted(db, user, "planning:start"))


def has_pliage_station(user):
    return any(security.is_pliage_station(station) for station in user.stations)


def pliage_available(db):
    return db.query(m.Station.id).filter_by(
        code=security.PLIAGE_STATION_CODE, material=m.StationRange.AUTRES,
    ).first() is not None


def catalog(db, user, workshop=None):
    scoped = user.role in security.SCOPED_WORKSHOP_ROLES
    if not scoped:
        execution.require(db, user, "planning:assign", "PROD_EDIT")
    has_pliage = scoped or pliage_available(db)
    operators = db.query(m.User).filter(m.User.role.in_(["OPERATOR", security.PVC_PLIAGE_LEAD_ROLE]),
                                       m.User.is_active.is_(True)).order_by(m.User.username).all()
    eligible = []
    for worker in operators:
        pliage = has_pliage_station(worker)
        if eligible_operator(db, worker) and (pliage or not scoped):
            eligible.append({"id": worker.id, "label": operator_label(worker), "username": worker.username,
                             "pliage": pliage, "pliage_only": security.scoped_workshop_operator(worker)})
    return {
        "categories": [
            {"code": code, "label": label, "types": [{"code": key, "label": text} for key, text in types.items()]}
            for code, (label, types) in CATEGORIES.items()
            if (code == "folding" and has_pliage and workshop != "AUTRES")
            or (code != "folding" and not scoped and workshop != "PLIAGE")
        ],
        "operators": eligible,
    }


def snapshot(activity, assignee, now):
    live_ms = max(0, int((now - activity.active_since).total_seconds() * 1000)) if activity.active_since else 0
    category, types = CATEGORIES[activity.category]
    return {
        "id": activity.id, "category": activity.category, "category_label": category,
        "type_label": types[activity.activity_type], "title": activity.title,
        "instructions": activity.instructions, "estimated_minutes": activity.estimated_minutes,
        "assignee_id": activity.assignee_id, "assignee": operator_label(assignee) if assignee else None,
        "status": activity.status, "elapsed_seconds": (activity.elapsed_ms + live_ms) // 1000,
        "reason": activity.reason, "completed_at": execution.iso(activity.completed_at),
        "created_at": execution.iso(activity.created_at), "revision": activity.revision,
    }


def listings(db, user, mine, workshop=None):
    scoped = user.role in security.SCOPED_WORKSHOP_ROLES
    if not scoped:
        if mine:
            execution.require(db, user, "PROD_VIEW")
        else:
            execution.require(db, user, "planning:assign", "PROD_EDIT")
    rows = (db.query(Activity, m.User).outerjoin(m.User, Activity.assignee_id == m.User.id)
            .order_by(Activity.created_at.desc(), Activity.id.desc()))
    if scoped or workshop == "PLIAGE":
        rows = rows.filter(Activity.category == "folding")
    if workshop == "AUTRES":
        rows = rows.filter(Activity.category != "folding")
    if mine:
        rows = rows.filter(Activity.assignee_id == user.id)
    now = utcnow()
    activities = rows.filter(Activity.status != "COMPLETED").all()
    completed = rows.filter(Activity.status == "COMPLETED").order_by(None).order_by(Activity.completed_at.desc(), Activity.id.desc()).limit(50).all()
    return [snapshot(activity, worker, now) for activity, worker in activities + completed]


def current_operator(db, user_id):
    return db.query(m.User).filter_by(id=user_id).populate_existing().with_for_update().one_or_none()


def prior_event(db, request_id, fingerprint):
    event = db.query(Event).filter_by(request_id=request_id).one_or_none()
    if event and event.fingerprint != fingerprint:
        execution.fail("Identifiant déjà utilisé pour une autre action.")
    return event


def perform(db, user, action, payload, activity_id=None):
    scoped = user.role in security.SCOPED_WORKSHOP_ROLES
    if scoped:
        if action in OPERATOR_ACTIONS:
            execution.require_operator(db, user, OPERATOR_ACTIONS[action])
        elif action == "create" and payload["category"] != "folding":
            execution.fail("Cette action ne relève pas du responsable Pliage.", 403)
    elif action in OPERATOR_ACTIONS:
        execution.require(db, user, "PROD_VIEW")
        execution.require(db, user, OPERATOR_ACTIONS[action])
    else:
        execution.require(db, user, "planning:assign", "PROD_EDIT")

    request_id = payload["request_id"]
    fingerprint = execution.digest({"action": action, "activity": activity_id, "actor": user.id, "payload": payload})
    if not scoped or action == "create":
        previous = prior_event(db, request_id, fingerprint)
        if previous:
            return previous.response
    now = utcnow()

    if action == "create":
        category = CATEGORIES.get(payload["category"])
        if payload["category"] == "folding" and not pliage_available(db):
            execution.fail("Le poste Pliage doit être configuré dans AUTRES.", 422)
        if not category or payload["activity_type"] not in category[1]:
            execution.fail("Choisissez un type qui appartient à la catégorie.", 422)
        activity = Activity(
            category=payload["category"], activity_type=payload["activity_type"], title=payload["title"],
            instructions=payload["instructions"], estimated_minutes=payload["estimated_minutes"],
            status="PENDING", revision=1, elapsed_ms=0, created_at=now,
        )
        db.add(activity)
        worker = None
    else:
        activities = db.query(Activity).filter_by(id=activity_id)
        if scoped:
            activities = activities.filter(Activity.category == "folding")
        activity = activities.populate_existing().with_for_update().one_or_none()
        if activity is None:
            execution.fail("Activité interne introuvable.", 404)
        if action in OPERATOR_ACTIONS and activity.assignee_id != user.id:
            execution.fail("Cette activité est affectée à un autre opérateur.", 403)
        previous = prior_event(db, request_id, fingerprint)
        if previous:
            return previous.response
        if activity.revision != payload["revision"]:
            execution.fail("L’activité a changé depuis votre dernière consultation.")
        worker = apply_transition(db, activity, user, action, payload, now)
        activity.revision += 1
    try:
        db.flush()
        result = snapshot(activity, worker, now)
        db.add(Event(activity_id=activity.id, request_id=request_id, fingerprint=fingerprint,
                     actor=user.username, action=action, created_at=now, response=result))
        db.commit()
    except IntegrityError:
        db.rollback()
        previous = prior_event(db, request_id, fingerprint)
        if previous:
            return previous.response
        raise
    return result


def apply_transition(db, activity, user, action, payload, now):
    if action == "assign":
        if activity.status != "PENDING":
            execution.fail("L’affectation se modifie avant le premier démarrage.")
        worker = current_operator(db, payload["operator_id"])
        if not eligible_operator(db, worker):
            execution.fail("L’opérateur sélectionné est inactif ou ne peut pas démarrer une tâche.", 422)
        if security.scoped_workshop_operator(worker) and activity.category != "folding":
            execution.fail("Ce chef d’atelier intervient uniquement au Pliage dans AUTRES.", 422)
        if activity.category == "folding" and not has_pliage_station(worker):
            execution.fail("Cet opérateur n’est pas habilité au poste Pliage.", 422)
        activity.assignee_id = worker.id
        return worker
    if action == "unblock":
        if activity.status != "BLOCKED":
            execution.fail("Cette activité ne présente pas de blocage à lever.")
        activity.status = "PAUSED"
        activity.reason = payload["reason"]
        return db.get(m.User, activity.assignee_id) if activity.assignee_id else None

    worker = current_operator(db, user.id)
    if not worker or not worker.is_active:
        execution.fail("Utilisateur inactif ou inconnu.", 403)
    if worker.role in security.SCOPED_WORKSHOP_ROLES:
        execution.require_operator(db, worker, OPERATOR_ACTIONS[action])
    if action == "start":
        if activity.status not in ("PENDING", "PAUSED"):
            execution.fail("Cette activité ne peut pas démarrer dans son état actuel.")
        if (db.scalar(select(Activity.id).filter_by(running_user_id=user.id))
                or db.scalar(select(m.WorkshopSession.id).filter_by(active_user_id=user.id))):
            execution.fail("Terminez ou mettez en pause votre chronomètre actif avant de démarrer.")
        activity.status = "IN_PROGRESS"
        activity.active_since = now
        activity.running_user_id = user.id
        activity.reason = None
    else:
        if activity.status != "IN_PROGRESS" or activity.running_user_id != user.id:
            execution.fail("Un chronomètre actif est nécessaire pour cette action.")
        activity.elapsed_ms += max(0, int((now - activity.active_since).total_seconds() * 1000))
        activity.active_since = None
        activity.running_user_id = None
        activity.status = {"pause": "PAUSED", "block": "BLOCKED", "complete": "COMPLETED"}[action]
        activity.reason = payload.get("reason")
        if action == "complete":
            activity.completed_at = now
    return worker
