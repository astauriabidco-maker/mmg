"""Tie a vehicle inspection to one dispatch and one internal time record."""
from datetime import datetime
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from .. import models as m
from ..core.time import utcnow
from . import workshop_internal_activities as internal

CATEGORY = "DELIVERY_MMG"


def job(db, route):
    return db.query(internal.Activity).filter_by(
        category=CATEGORY, activity_type=str(route.id)).with_for_update().one_or_none()


def plan(db, route):
    activity = job(db, route)
    if not activity:
        activity = internal.Activity(category=CATEGORY, activity_type=str(route.id),
            status="PENDING", revision=1, elapsed_ms=0, created_at=utcnow())
        db.add(activity)
    else:
        if activity.status != "PENDING":
            raise HTTPException(409, "Tournée déjà engagée.")
        activity.revision += 1
    activity.assignee_id = route.driver_user_id
    activity.title = "Livraison MMG · " + route.reference
    def clock(minutes):
        return f"{minutes // 60:02}:{minutes % 60:02}"
    slot = route.planned_date.strftime("%d/%m/%Y")
    if route.start_minute is not None:
        slot += f" · {clock(route.start_minute)} – {clock(route.end_minute)}"
    activity.instructions = f"{slot} · {route.vehicle} · {len(route.notes)} BL. Départ et retour sur MMG Auto."


def today():
    return datetime.now(ZoneInfo("Europe/Paris")).date()


def options(db, vehicle, driver):
    rows = db.query(m.DeliveryRoute).filter_by(fleet_vehicle_id=vehicle.id,
        driver_user_id=driver.id, status="PLANNED").all()
    return [dict(id=r.id, label=a.instructions, reference=r.reference) for r in rows
            if r.planned_date.date() == today() and (a := job(db, r))]


def depart(db, route, vehicle, driver):
    from ..routers.v2_logistics import check_workshop_note
    from .logistics_fleet import selected
    if (not route or route.status != "PLANNED" or route.driver_user_id != driver.id
        or route.fleet_vehicle_id != vehicle.id or route.planned_date.date() != today()
        or not route.notes or any(n.status != "ASSIGNED" for n in route.notes)):
        raise HTTPException(409, "Tournée indisponible. Vérifiez le planning avec le Bureau.")
    selected(db, vehicle.id, driver.id, today(), route.start_minute, route.end_minute, route.id)
    activity = job(db, route)
    if not activity or activity.assignee_id != driver.id or activity.status != "PENDING":
        raise HTTPException(409, "Mission indisponible.")
    internal.execution.quality.check_free(db, driver.username)
    if (db.query(internal.Activity).filter_by(running_user_id=driver.id).first()
        or db.query(m.WorkshopSession).filter_by(active_user_id=driver.id).first()):
        raise HTTPException(409, "Mettez en pause le travail en cours avant de partir.")
    for note in sorted(route.notes, key=lambda n: n.order_id or 0):
        check_workshop_note(db, note)
        note.status = "IN_TRANSIT"
    route.status = "IN_TRANSIT"
    activity.active_since = utcnow()
    activity.running_user_id = driver.id
    activity.status = "IN_PROGRESS"
    activity.revision += 1


def returned(db, route_id):
    route = db.get(m.DeliveryRoute, route_id)
    activity = job(db, route)
    if activity and activity.status == "IN_PROGRESS":
        now = utcnow()
        activity.elapsed_ms += max(0, int((now - activity.active_since).total_seconds() * 1000))
        activity.active_since = activity.running_user_id = None
        activity.status = "COMPLETED"
        activity.completed_at = now
        activity.revision += 1
