"""Office-owned targets; credit production to the declaring operator once."""
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
from .. import models as m
from ..core.time import utcnow
from . import workshop_execution as execution

PARIS = ZoneInfo("Europe/Paris")


def office(db, current_user):
    user = execution.actor(db, current_user)
    execution.require(db, user, "SALES_EDIT")
    return user


def create(db, payload, current_user):
    user = office(db, current_user)
    data = dict(payload)
    start = data["starts_on"]
    end = start + timedelta(days=6 if data.pop("period") == "week" else 0)
    operator = db.query(m.User).filter_by(username=data.pop("operator"), is_active=True).first()
    if not operator or not execution.permitted(db, operator, "planning:start"):
        execution.fail("Opérateur actif habilité requis", 422)
    station = data["station"]
    if station not in execution.station_codes(operator):
        execution.fail("L’opérateur n’est pas habilité à ce poste", 422)
    ids = sorted(set(data["position_ids"]))
    tasks = db.query(m.Planning).join(m.Order).filter(
        m.Order.id.in_(ids), m.Order.batch_id.isnot(None),
        m.Planning.station == station, m.Planning.workshop_sequence.isnot(None)).all()
    if {t.order_id for t in tasks} != set(ids):
        execution.fail("Chaque position doit posséder une opération à ce poste", 422)
    data.update(operator_id=operator.id, position_ids=ids, ends_on=end)
    previous = db.query(m.WorkshopProductionGoal).filter_by(request_id=data["request_id"]).first()
    if previous:
        if any(getattr(previous, key) != val for key, val in data.items()) or previous.created_by != user.username:
            execution.fail("Cette demande a déjà été utilisée avec un autre objectif")
        return previous.id
    db.query(m.User).filter_by(id=operator.id).with_for_update().one()
    overlaps = db.query(m.WorkshopProductionGoal).filter(
        m.WorkshopProductionGoal.operator_id == operator.id,
        m.WorkshopProductionGoal.station == station,
        m.WorkshopProductionGoal.archived.is_(False),
        m.WorkshopProductionGoal.starts_on <= end,
        m.WorkshopProductionGoal.ends_on >= start).all()
    if any(set(g.position_ids) & set(ids) for g in overlaps):
        execution.fail("Un objectif couvre déjà ces ouvrages, ce poste et cette période")
    goal = m.WorkshopProductionGoal(**data, created_by=user.username)
    db.add(goal)
    db.flush()
    return goal.id


def archive(db, goal_id, current_user):
    office(db, current_user)
    goal = db.get(m.WorkshopProductionGoal, goal_id)
    if not goal:
        execution.fail("Objectif introuvable", 404)
    goal.archived = True
    db.flush()
    return {"id": goal.id, "archived": True}


def list_goals(db, current_user):
    user = execution.actor(db, current_user)
    execution.require_operator(db, user, "PROD_VIEW", "SALES_EDIT", "planning:assign", "PROD_EDIT")
    query = db.query(m.WorkshopProductionGoal)
    if not execution.dispatcher(db, user):
        query = query.filter(m.WorkshopProductionGoal.operator_id == user.id)
    goals = query.order_by(m.WorkshopProductionGoal.starts_on.desc(), m.WorkshopProductionGoal.id.desc()).all()
    if not goals:
        return []
    users = {u.id: u for u in db.query(m.User).filter(m.User.id.in_({g.operator_id for g in goals})).all()}
    position_ids = {pid for goal in goals for pid in goal.position_ids}
    # Older events contain cumulative snapshots. Derive deltas BEFORE filtering
    # periods and operators, so pre-period work and reassignments aren't counted.
    events = db.query(m.WorkshopEvent, m.Planning).join(
        m.Planning, m.Planning.id == m.WorkshopEvent.task_id).filter(
        m.Planning.order_id.in_(position_ids), m.WorkshopEvent.action == "complete").order_by(m.WorkshopEvent.id).all()
    counters, reports = {}, []
    for event, task in events:
        response = event.response or {}
        cumulative = int(response.get("completed_quantity", 0))
        delta = max(0, cumulative - counters.get(task.id, 0))
        counters[task.id] = cumulative
        report = response.get("production_report")
        reports.append((event, task, int(report["quantity"]) if report else delta))
    today = utcnow().replace(tzinfo=timezone.utc).astimezone(PARIS).date()
    result = []
    for goal in goals:
        operator = users[goal.operator_id]
        start = datetime.combine(goal.starts_on, time.min, PARIS).astimezone(timezone.utc).replace(tzinfo=None)
        stop = datetime.combine(goal.ends_on + timedelta(days=1), time.min, PARIS).astimezone(timezone.utc).replace(tzinfo=None)
        done = sum(qty for event, task, qty in reports if event.user_id == goal.operator_id
                   and task.station == goal.station and task.order_id in goal.position_ids
                   and start <= event.created_at < stop)
        state = ("complete" if done >= goal.target_quantity else
                 "upcoming" if today < goal.starts_on else
                 "late" if today > goal.ends_on else "active")
        result.append({"id": goal.id, "label": goal.label, "operator": operator.username,
            "operator_name": " ".join(filter(None, [operator.first_name, operator.last_name])) or operator.username,
            "station": goal.station, "position_ids": goal.position_ids,
            "target_quantity": goal.target_quantity, "completed_quantity": done,
            "remaining_quantity": max(0, goal.target_quantity - done),
            "percent": done * 100 // goal.target_quantity,
            "starts_on": goal.starts_on.isoformat(), "ends_on": goal.ends_on.isoformat(),
            "archived": goal.archived, "state": state})
    return result


def office_production(db, current_user):
    """Good units at each station. Targets cover only the exact jobs and dates assigned."""
    from .workshop_supervision import delivery_codes
    office(db, current_user)
    today = utcnow().replace(tzinfo=timezone.utc).astimezone(PARIS).date()
    days = [today - timedelta(days=i) for i in range(12)]
    days = [day for day in days if day.weekday() < 5][:7][::-1]
    monday = today - timedelta(days=today.weekday())
    weeks = [monday - timedelta(weeks=i) for i in range(4, 0, -1)]
    start = datetime.combine(weeks[0], time.min, PARIS).astimezone(timezone.utc).replace(tzinfo=None)
    Event = m.WorkshopEvent
    active = db.query(Event.task_id).filter(Event.action == "complete", Event.created_at >= start)
    records = db.query(Event, m.Planning.station, m.Planning.order_id).join(
        m.Planning, Event.task_id == m.Planning.id).join(m.Order, m.Order.id == m.Planning.order_id).join(
        m.WorkshopBatch, m.WorkshopBatch.id == m.Order.batch_id).filter(
        Event.action == "complete", Event.task_id.in_(active), m.WorkshopBatch.status != "CANCELLED",
        m.Planning.workshop_sequence.isnot(None)).order_by(Event.id)
    excluded = delivery_codes(db)
    goals = db.query(m.WorkshopProductionGoal).filter(
        m.WorkshopProductionGoal.archived.is_(False), m.WorkshopProductionGoal.ends_on >= weeks[0],
        m.WorkshopProductionGoal.starts_on <= today).all()
    targets = {}
    credits = set()
    for goal in goals:
        if goal.station in excluded:
            continue
        key = (goal.starts_on, goal.ends_on)
        targets[key] = targets.get(key, 0) + goal.target_quantity
        for pid in goal.position_ids:
            credits.add((key, goal.operator_id, goal.station, pid))
    periods = [(day, day) for day in days] + [(day, day + timedelta(days=6)) for day in weeks]
    result = {key: dict(start=key[0].isoformat(), quantity=0, target=targets.get(key), credited=0)
              for key in periods}
    counters = {}
    for event, station, pid in records.yield_per(500):
        if station in excluded:
            continue
        response = event.response or {}
        total = int(response.get("completed_quantity") or 0)
        delta = max(0, total - counters.get(event.task_id, 0))
        counters[event.task_id] = total
        if event.created_at < start:
            continue
        quantity = int((response.get("production_report") or {}).get("quantity", delta))
        day = event.created_at.replace(tzinfo=timezone.utc).astimezone(PARIS).date()
        week = day - timedelta(days=day.weekday())
        for key in ((day, day), (week, week + timedelta(days=6))):
            if key in result:
                result[key]["quantity"] += quantity
                if (key, event.user_id, station, pid) in credits:
                    result[key]["credited"] += quantity
    folding = db.query(m.WorkshopInternalActivity.status).filter_by(category="folding").all()
    return dict(days=list(result.values())[:7], weeks=list(result.values())[7:],
                folding=dict(total=len(folding), done=sum(status == "COMPLETED" for status, in folding)))
