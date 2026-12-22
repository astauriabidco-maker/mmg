"""Fleet selection for dispatch; keep legacy route display snapshots readable.

No schema migration: identities are checked at submission, then the existing
vehicle/driver text columns retain human-readable snapshots. Historical names
are matched conservatively for conflict warnings (not identity-based ACLs).
"""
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

def candidates(db, day):
    start = datetime.combine(day, time.min)
    end = start + timedelta(days=1)
    routes = db.query(m.DeliveryRoute).filter(m.DeliveryRoute.status.in_(ACTIVE),
        or_(m.DeliveryRoute.status == "IN_TRANSIT",
            (m.DeliveryRoute.planned_date >= start) & (m.DeliveryRoute.planned_date < end))).all()
    users = db.query(m.User).order_by(m.User.username).all()
    result = []
    for v in db.query(Vehicle).order_by(Vehicle.id).all():
        resource = db.get(m.PlanningResource, v.resource_id)
        reasons = []
        if v.status != "available": reasons.append("Véhicule non disponible dans le parc")
        if not resource or not resource.is_active or resource.status != "ACTIVE" or resource.resource_type != "VEHICLE":
            reasons.append("Ressource véhicule inactive")
        if not v.data.get("insurance") or v.data["insurance"] < day.isoformat():
            reasons.append("Assurance non valide à cette date")
        if db.query(m.PlanningResourceUnavailability).filter(
            m.PlanningResourceUnavailability.resource_id == v.resource_id,
            m.PlanningResourceUnavailability.start_at < end,
            m.PlanningResourceUnavailability.end_at > start).first():
            reasons.append("Indisponibilité planifiée ce jour")
        vehicle_names = {vehicle_label(v), v.data["name"], v.plate}
        for change in db.query(Change).filter(Change.vehicle_id == v.id):
            snapshot = change.snapshot or {}
            if snapshot.get('name'): vehicle_names.add(snapshot['name'])
            if snapshot.get('plate'): vehicle_names.add(snapshot['plate'])
            if snapshot.get('name') and snapshot.get('plate'):
                vehicle_names.add(f"{snapshot['name']} · {snapshot['plate']}")
        conflict = [x.reference for x in routes if x.vehicle in vehicle_names]
        if conflict: reasons.append("Déjà affecté : " + ", ".join(conflict))
        drivers = []
        for u in users:
            if u.id not in v.data.get("drivers", []) or not eligible(u): continue
            names = {driver_label(u), label(u), u.username}
            busy = [x.reference for x in routes if x.driver_name in names or (x.driver_name or '').rsplit(' · ', 1)[-1] == u.username]
            drivers.append(dict(id=u.id, name=label(u), username=u.username,
                available=not busy, reason=("Déjà affecté : " + ", ".join(busy)) if busy else ""))
        result.append(dict(id=v.id, name=v.data["name"], plate=v.plate,
            available=not reasons, reason=" · ".join(reasons), drivers=drivers))
    return dict(date=day.isoformat(), vehicles=result,
        planning_rule="Une tournée active par véhicule et conducteur sur la journée ; les tournées en cours restent occupantes.",
        identity_scope="Les identifiants sont vérifiés à la création ; les tournées conservent leurs libellés historiques.")

def selected(db, vehicle_id, driver_id, day):
    # Lock common fleet resource so concurrent dispatches cannot both reserve it.
    v = db.query(Vehicle).filter(Vehicle.id == vehicle_id).with_for_update().first()
    u = db.query(m.User).filter(m.User.id == driver_id).with_for_update().first()
    if not v or not u: raise HTTPException(422, "Sélectionnez un véhicule et un conducteur existants.")
    options = candidates(db, day)
    item = next(x for x in options["vehicles"] if x["id"] == v.id)
    if not item["available"]: raise HTTPException(409, item["reason"])
    person = next((x for x in item["drivers"] if x["id"] == u.id), None)
    if not person: raise HTTPException(422, "Ce conducteur n’est pas autorisé pour ce véhicule ou son PIN est inactif.")
    if not person["available"]: raise HTTPException(409, person["reason"])
    return driver_label(u), vehicle_label(v)
