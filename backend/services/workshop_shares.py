"""Independent production shares for operators on the same position and station."""

from . import workshop_execution as execution
from .workshop_lots import remember, replay

models = execution.m


def assign_quantities(db, task_id, payload, current_user):
    user = execution.actor(db, current_user)
    execution.require(db, user, "planning:assign", "PROD_EDIT")
    task, batch = execution.locked_task(db, task_id)
    event_payload = {**payload, "task_id": task.id}
    fingerprint, previous = replay(db, user, "allocate-quantity", event_payload)
    if previous is not None:
        return previous

    if batch.status not in ("TO_ASSIGN", "ASSIGNED", "IN_PROGRESS") or execution.value(task.status) not in ("PENDING", "PAUSED"):
        execution.fail("La répartition est possible uniquement sur une opération ouverte et sans travail en cours.")
    if db.query(models.WorkshopSession).filter_by(task_id=task.id, ended_at=None).first():
        execution.fail("Mettez en pause les chronomètres avant de modifier la répartition.")
    if db.query(models.WorkshopMachineCycle).filter_by(active_task_id=task.id).first():
        execution.fail("Terminez le cycle machine avant de répartir les pièces.")

    rows = payload["shares"]
    requested = {row["operator"]: row["quantity"] for row in rows}
    if not requested or len(requested) != len(rows):
        execution.fail("Choisissez des opérateurs distincts.", 422)
    if len(requested) < 2 and not execution.has_quantity_shares(task):
        execution.fail("Choisissez au moins deux opérateurs pour répartir les pièces.", 422)
    if sum(requested.values()) > execution.available_quantity(db, task):
        execution.fail("Le total à répartir dépasse le nombre de pièces disponibles à ce poste.", 422)

    operators = db.query(models.User).filter(models.User.username.in_(requested), models.User.is_active.is_(True)).all()
    if len(operators) != len(requested) or any(
        task.station not in execution.station_codes(operator) or not execution.operator_permitted(db, operator, "planning:start")
        for operator in operators
    ):
        execution.fail("Tous les opérateurs doivent être actifs et habilités à ce poste.", 422)

    execution.touch(db, batch, payload["expected_revision"], username=user.username)
    new_quantities = {operator.id: requested[operator.username] for operator in operators}
    for member in list(task.workshop_members):
        remaining = new_quantities.pop(member.user_id, 0)
        if remaining or member.completed_quantity or member.scrap_quantity:
            member.allocated_quantity = member.completed_quantity + remaining
        else:
            task.workshop_members.remove(member)
    task.workshop_members.extend(
        models.WorkshopTaskMember(user_id=operator_id, allocated_quantity=quantity)
        for operator_id, quantity in new_quantities.items()
    )
    task.assigned_to = None
    task.team = None
    task.autonomous_allowed = False
    db.flush()
    result = execution.serialize_task(db, task)
    return remember(db, user, "allocate-quantity", event_payload, fingerprint, task.id, result)


def perform_action(db, task, batch, user, action, payload, now):
    member = next((row for row in task.workshop_members if row.user_id == user.id), None)
    if member is None or member.allocated_quantity is None:
        execution.fail("Aucune part n’est affectée à cet opérateur.", 403)
    if action not in ("start", "pause", "complete", "issue"):
        execution.fail("Utilisez les actions de votre part de production.", 422)

    status = execution.value(task.status)
    sessions = db.query(models.WorkshopSession).filter_by(task_id=task.id, ended_at=None).all()
    own_session = next((session for session in sessions if session.user_id == user.id), None)
    available = min(member.allocated_quantity - member.completed_quantity, execution.available_quantity(db, task))
    if action == "start":
        if own_session or status not in ("PENDING", "PAUSED", "IN_PROGRESS") or available <= 0:
            execution.fail("Votre part ne peut pas démarrer ou aucune pièce n’est disponible pour elle.")
        execution.open_operator_session(db, task, user, now, responsible=False)
        task.status = models.PlanningStatus.IN_PROGRESS
        task.issue_notes = None
        batch.status = "IN_PROGRESS"
        return

    if own_session is None or status != "IN_PROGRESS":
        execution.fail("Votre chronomètre doit être actif pour cette action.")

    reason = payload.get("reason")
    scrap = 0
    if action == "complete":
        quantity = payload.get("quantity")
        scrap = payload.get("scrap_quantity", 0)
        if any(type(n) is not int or n < 0 for n in (quantity, scrap)) or quantity + scrap <= 0:
            execution.fail("Déclarez au moins une pièce bonne ou un rebut.", 422)
        if quantity + scrap > available:
            execution.fail("La déclaration dépasse votre part ou le nombre de pièces disponibles.")
        if scrap:
            reason = payload.get("scrap_reason")
            if not isinstance(reason, str) or not reason.strip() or len(reason) > 4000:
                execution.fail("Motif de rebut requis.", 422)
            task.issue_notes = f"{scrap} rebut(s) déclaré(s) par {user.username} : {reason.strip()}. Contrôle chef requis avant reprise."
        member.completed_quantity += quantity
        member.scrap_quantity += scrap
        task.completed_quantity += quantity
    elif not isinstance(reason, str) or not reason.strip() or len(reason) > 4000:
        execution.fail("Motif requis.", 422)

    blocked = action == "issue" or scrap > 0
    if action == "issue":
        task.issue_notes = reason.strip()
    if blocked:
        for session in sessions:
            execution.close_operator_session(db, session, now, reason.strip())
        task.status = models.PlanningStatus.ISSUE
    else:
        execution.close_operator_session(db, own_session, now, reason)
        if task.completed_quantity == task.order.quantity:
            task.status = models.PlanningStatus.DONE
        else:
            task.status = models.PlanningStatus.IN_PROGRESS if len(sessions) > 1 else models.PlanningStatus.PAUSED
