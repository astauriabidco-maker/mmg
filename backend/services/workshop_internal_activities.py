"""Internal workshop tasks and operator time outside fabrication."""

from uuid import uuid4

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
    "vehicles": ("Entretien et réparations des véhicules", {
        "maintenance": "Entretien courant et révision",
        "repair": "Réparation ou dépannage",
        "tyres": "Pneumatiques",
        "roadworthiness": "Contrôle technique",
        "garage": "Dépôt ou retrait au garage",
    }),
    "safety": ("Sécurité et contrôles d’atelier", {
        "inspection": "Vérification des protections", "circulation": "Contrôle des zones de circulation",
    }),
    "organisation": ("Organisation et formation", {
        "briefing": "Briefing et transmission des consignes", "training": "Accueil et formation",
    }),
    "other": ("Autre activité interne", {"other": "Activité à préciser"}),
    "folding": ("PLIAGE", {"cutting": "Coupe de pièces", "folding": "Pliage de pièces"}),
}
PLIAGE_POSTS = {
    "cutting": (security.PLIAGE_CUTTING_STATION_CODE, "Coupe", security.is_pliage_cutting_station),
    "folding": (security.PLIAGE_STATION_CODE, "Pliage", security.is_pliage_station),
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


def has_pliage_station(user, activity_type):
    matches_station = PLIAGE_POSTS[activity_type][2]
    return any(matches_station(station) for station in user.stations)


def configured_pliage_posts(db):
    codes = {post[0] for post in PLIAGE_POSTS.values()}
    return {code for (code,) in db.query(m.Station.code).filter(
        m.Station.material == m.StationRange.AUTRES, m.Station.code.in_(codes),
    )}


def catalog(db, user, workshop=None):
    scoped = user.role in security.SCOPED_WORKSHOP_ROLES
    if not scoped:
        execution.require(db, user, "planning:assign", "PROD_EDIT")
    configured_posts = configured_pliage_posts(db) if workshop != "AUTRES" else set()
    if scoped and not has_pliage_station(user, "cutting"):
        configured_posts.discard(security.PLIAGE_CUTTING_STATION_CODE)
    operators = db.query(m.User).filter(m.User.role.in_(["OPERATOR", *security.PRODUCTION_SUPERVISOR_MATERIALS]),
                                       m.User.is_active.is_(True)).order_by(m.User.username).all()
    eligible = []
    for worker in operators:
        pliage = has_pliage_station(worker, "folding")
        cutting = has_pliage_station(worker, "cutting")
        qualified_for_scope = (pliage and security.PLIAGE_STATION_CODE in configured_posts
                               or cutting and security.PLIAGE_CUTTING_STATION_CODE in configured_posts)
        if eligible_operator(db, worker) and (qualified_for_scope or not scoped):
            eligible.append({"id": worker.id, "label": operator_label(worker), "username": worker.username,
                             "pliage": pliage, "pliage_cutting": cutting,
                             "pliage_only": False})
    return {
        "categories": [
            {"code": code, "label": label, "types": [
                {"code": key, "label": PLIAGE_POSTS[key][1] if code == "folding" and workshop == "PLIAGE" else text}
                for key, text in types.items()
                if code != "folding" or PLIAGE_POSTS[key][0] in configured_posts
            ]}
            for code, (label, types) in CATEGORIES.items()
            if (code == "folding" and configured_posts)
            or (code != "folding" and not scoped and workshop != "PLIAGE")
        ],
        "operators": eligible,
    }


def snapshot(activity, assignee, now):
    live_ms = max(0, int((now - activity.active_since).total_seconds() * 1000)) if activity.active_since else 0
    if activity.category == "DELIVERY_MMG":
        category, types = "Livraison MMG", {activity.activity_type: "Tournée MMG Auto"}
    else:
        category, types = CATEGORIES[activity.category]
    post = PLIAGE_POSTS[activity.activity_type] if activity.category == "folding" else None
    return {
        "id": activity.id, "category": activity.category, "category_label": category,
        "type_label": types[activity.activity_type], "title": activity.title,
        **({"station_code": post[0], "station_label": post[1]} if post else {}),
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
    if user.role in security.PIN_LEAD_ROLES:
        if not mine:
            execution.fail("Affectation réservée au Bureau.", 403)
        rows = rows.filter(Activity.category != "folding")
    if workshop == "PLIAGE" or (scoped and not (mine and security.scoped_workshop_operator(user))):
        rows = rows.filter(Activity.category == "folding")
    if scoped and not has_pliage_station(user, "cutting"):
        rows = rows.filter((Activity.category != "folding") | (Activity.activity_type == "folding"))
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


def assign_folding(db, user, payload):
    """Assign only free folding jobs, keeping the audit trail and one commit for the selection."""
    if user.role not in security.PLIAGE_SUPERVISOR_ROLES or not security.valid_pliage_scope(user):
        execution.fail("Affectation réservée au responsable Pliage.", 403)
    tasks = payload["tasks"]
    revisions = {item["id"]: item["revision"] for item in tasks}
    if not tasks or len(revisions) != len(tasks):
        execution.fail("La sélection doit contenir des tâches distinctes.", 422)
    request_id = payload["request_id"]
    fingerprint = execution.digest({"action": "assign_folding", "actor": user.id, "payload": payload})
    jobs = db.query(Activity).filter(Activity.category == "folding", Activity.id.in_(revisions.keys())).order_by(
        Activity.id).populate_existing().with_for_update().all()
    if len(jobs) != len(tasks) or any(
        job.activity_type not in PLIAGE_POSTS or not has_pliage_station(user, job.activity_type) for job in jobs
    ):
        execution.fail("Tâche indisponible dans cet atelier.", 404)
    previous = prior_event(db, request_id, fingerprint)
    if previous:
        return {"assigned_ids": [job.id for job in jobs]}
    if any(job.status != "PENDING" or job.assignee_id is not None or job.revision != revisions[job.id] for job in jobs):
        execution.fail("Une tâche a changé ou a déjà été confiée. Vérifiez votre sélection.")
    worker = current_operator(db, payload["operator_id"])
    if not eligible_operator(db, worker) or not all(has_pliage_station(worker, job.activity_type) for job in jobs):
        execution.fail("Choisissez une personne habilitée à tous les postes sélectionnés.", 422)
    now = utcnow()
    for index, job in enumerate(jobs):
        job.assignee_id = worker.id
        job.revision += 1
        db.add(Event(activity_id=job.id, request_id=request_id if index == 0 else str(uuid4()),
                     fingerprint=fingerprint, actor=user.username, action="assign", created_at=now,
                     response=snapshot(job, worker, now)))
    db.commit()
    return {"assigned_ids": [job.id for job in jobs]}


def perform(db, user, action, payload, activity_id=None):
    scoped = user.role in security.SCOPED_WORKSHOP_ROLES
    if scoped:
        if user.role in security.PIN_LEAD_ROLES and action not in OPERATOR_ACTIONS:
            execution.fail("Affectation réservée au Bureau.", 403)
        if action in OPERATOR_ACTIONS:
            execution.require_operator(db, user, OPERATOR_ACTIONS[action])
        elif action == "create":
            if payload["category"] != "folding" or (
                payload["activity_type"] == "cutting" and not has_pliage_station(user, "cutting")
            ):
                execution.fail("Cette action ne relève pas des postes de ce responsable.", 403)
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
        if not category or payload["activity_type"] not in category[1]:
            execution.fail("Choisissez un type qui appartient à la catégorie.", 422)
        if payload["category"] == "folding":
            code, label, _ = PLIAGE_POSTS[payload["activity_type"]]
            if code not in configured_pliage_posts(db):
                execution.fail(f"Le poste {label} doit être configuré dans l’atelier PLIAGE.", 422)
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
            # AUTRES is personal execution only. Management stays scoped to PLIAGE.
            if action in OPERATOR_ACTIONS and security.scoped_workshop_operator(user):
                activities = activities.filter(Activity.assignee_id == user.id)
                if user.role in security.PIN_LEAD_ROLES:
                    activities = activities.filter(Activity.category != "folding")
            else:
                activities = activities.filter(Activity.category == "folding")
            if not has_pliage_station(user, "cutting"):
                activities = activities.filter((Activity.category != "folding") | (Activity.activity_type == "folding"))
        activity = activities.populate_existing().with_for_update().one_or_none()
        if activity is None:
            execution.fail("Activité interne introuvable.", 404)
        if activity.category == "DELIVERY_MMG":
            execution.fail("Mission pilotée depuis MMG Auto.")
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
    if action in ("assign", "unassign"):
        if activity.status != "PENDING":
            execution.fail("L’affectation se modifie avant le premier démarrage.")
        if action == "unassign":
            if activity.category != "folding":
                execution.fail("Retrait réservé à l’atelier PLIAGE.", 403)
            if activity.assignee_id is None:
                execution.fail("Cette tâche est déjà sans opérateur.")
            activity.assignee_id = None
            return None
        worker = current_operator(db, payload["operator_id"])
        if not eligible_operator(db, worker):
            execution.fail("L’opérateur sélectionné est inactif ou ne peut pas démarrer une tâche.", 422)
        if activity.category == "folding" and not has_pliage_station(worker, activity.activity_type):
            label = PLIAGE_POSTS[activity.activity_type][1]
            execution.fail(f"Cet opérateur n’est pas habilité au poste {label}.", 422)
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
        if activity.category == "folding" and activity.activity_type == "cutting" and not has_pliage_station(worker, "cutting"):
            execution.fail("L’accès au poste Coupe est nécessaire pour démarrer.", 403)
        if activity.status not in ("PENDING", "PAUSED"):
            execution.fail("Cette activité ne peut pas démarrer dans son état actuel.")
        execution.quality.check_free(db, user.username)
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
