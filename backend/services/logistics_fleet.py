"""Dispatch by Paris-local minutes. Untimed legacy reservations occupy the entire day."""
from zoneinfo import ZoneInfo
from datetime import timezone
from datetime import datetime, time, timedelta
from fastapi import HTTPException
from sqlalchemy import or_
from .. import models as m
from ..fleet_schema import Vehicle, Change
from ..routers.fleet import eligible, label

ACTIVE = ("PLANNED", "IN_TRANSIT")

def vehicle_label(v):
    return f"{v.data['name']} · {v.plate}"

def driver_label(u):
    return f"{label(u)} · {u.username}"

def candidates(db, day, start_minute=None, end_minute=None, exclude_route_id=None, departing_driver=None):
    if (start_minute is not None or end_minute is not None) and not (
            type(start_minute) is int and type(end_minute) is int and 0 <= start_minute < end_minute <= 1440):
        raise HTTPException(422, "Précisez un départ et une fin postérieure le même jour.")
    start = datetime.combine(day, time.min)
    end = start + timedelta(days=1)
    routes = db.query(m.DeliveryRoute).filter(m.DeliveryRoute.status.in_(ACTIVE),
        or_(m.DeliveryRoute.status == "IN_TRANSIT",
            (m.DeliveryRoute.planned_date >= start) & (m.DeliveryRoute.planned_date < end))).all()
    # Keep an in-progress trip occupied, including overdue returns.
    routes = [r for r in routes if r.id != exclude_route_id and (
        start_minute is None or r.start_minute is None or r.end_minute is None
        or r.status == "IN_TRANSIT"
        or (r.start_minute < end_minute and r.end_minute > start_minute))]
    def utc_boundary(minute):
        local = (start + timedelta(minutes=minute)).replace(tzinfo=ZoneInfo("Europe/Paris"))
        utc = local.astimezone(timezone.utc)
        if utc.astimezone(local.tzinfo) != local or local.utcoffset() != local.replace(fold=1).utcoffset():
            raise HTTPException(422, "Heure de changement d’heure ambiguë ou inexistante.")
        return utc.replace(tzinfo=None)
    window_start, window_end = utc_boundary(start_minute or 0), utc_boundary(end_minute or 1440)
    users = db.query(m.User).order_by(m.User.username).all()
    result = []
    for v in db.query(Vehicle).order_by(Vehicle.id).all():
        resource = db.get(m.PlanningResource, v.resource_id)
        reasons = []
        own_checkout = (departing_driver is not None and v.status == "out"
                        and v.data.get("owner") == departing_driver)
        if (v.status != "available" and not own_checkout) or v.data.get("office_hold") or v.data.get("unsafe"):
            reasons.append("Véhicule non disponible dans le parc")
        if not resource or not resource.is_active or resource.status != "ACTIVE" or resource.resource_type != "VEHICLE":
            reasons.append("Ressource véhicule inactive")
        if not v.data.get("insurance") or v.data["insurance"] < day.isoformat():
            reasons.append("Assurance non valide à cette date")
        if db.query(m.PlanningResourceUnavailability).filter(
            m.PlanningResourceUnavailability.resource_id == v.resource_id,
            m.PlanningResourceUnavailability.start_at < window_end,
            m.PlanningResourceUnavailability.end_at > window_start).first():
            reasons.append("Indisponibilité sur ce créneau")
        vehicle_names = {vehicle_label(v), v.data["name"], v.plate}
        for change in db.query(Change).filter(Change.vehicle_id == v.id):
            snapshot = change.snapshot or {}
            if snapshot.get('name'): vehicle_names.add(snapshot['name'])
            if snapshot.get('plate'): vehicle_names.add(snapshot['plate'])
            if snapshot.get('name') and snapshot.get('plate'):
                vehicle_names.add(f"{snapshot['name']} · {snapshot['plate']}")
        conflict = [x.reference for x in routes if x.fleet_vehicle_id == v.id or (x.fleet_vehicle_id is None and x.vehicle in vehicle_names)]
        if conflict: reasons.append("Déjà affecté : " + ", ".join(conflict))
        drivers = []
        for u in users:
            if u.id not in v.data.get("drivers", []) or not eligible(u): continue
            names = {driver_label(u), label(u), u.username}
            busy = [x.reference for x in routes if x.driver_user_id == u.id or (x.driver_user_id is None and (x.driver_name in names or (x.driver_name or '').rsplit(' · ', 1)[-1] == u.username))]
            drivers.append(dict(id=u.id, name=label(u), username=u.username,
                available=not busy, reason=("Déjà affecté : " + ", ".join(busy)) if busy else ""))
        result.append(dict(id=v.id, name=v.data["name"], plate=v.plate,
            suspended=(v.status not in ("available","out") or bool(v.data.get("office_hold") or v.data.get("unsafe"))),
            available=not reasons, reason=" · ".join(reasons), drivers=drivers))
    return dict(date=day.isoformat(), vehicles=result,
        planning_rule="Une tournée active par véhicule et conducteur par créneau, les tournées en cours restent occupantes.",
        identity_scope="Les identifiants sont vérifiés à la création ; les tournées conservent leurs libellés historiques.")

def selected(db, vehicle_id, driver_id, day, start_minute=None, end_minute=None, exclude_route_id=None, departing=False):
    # Lock common fleet resource so concurrent dispatches cannot both reserve it.
    v = db.query(Vehicle).filter(Vehicle.id == vehicle_id).with_for_update().first()
    u = db.query(m.User).filter(m.User.id == driver_id).with_for_update().first()
    if not v or not u: raise HTTPException(422, "Sélectionnez un véhicule et un conducteur existants.")
    options = candidates(db, day, start_minute, end_minute, exclude_route_id, driver_id if departing else None)
    item = next(x for x in options["vehicles"] if x["id"] == v.id)
    if not item["available"]: raise HTTPException(409, item["reason"])
    person = next((x for x in item["drivers"] if x["id"] == u.id), None)
    if not person: raise HTTPException(422, "Ce conducteur n’est pas autorisé pour ce véhicule ou son PIN est inactif.")
    if not person["available"]: raise HTTPException(409, person["reason"])
    return driver_label(u), vehicle_label(v)
