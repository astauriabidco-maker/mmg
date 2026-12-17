"""PIN sign-in for operators and explicitly configured workshop supervisors."""
from datetime import timedelta
from enum import Enum
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, selectinload
from .. import database, models
from ..core import security
from ..core.rate_limit import LoginRateLimiter

router = APIRouter(prefix="/workshop-kiosk", tags=["Workshop kiosk"])
kiosk_rate_limiter = LoginRateLimiter(max_failures=5, window_seconds=60, block_seconds=600)


class Workshop(str, Enum):
    ALU = "ALU"
    PVC = "PVC"
    ACIER = "ACIER"
    VOLET_ROULANT = "VOLET_ROULANT"
    PLIAGE = "PLIAGE"
    AUTRES = "AUTRES"


def station_workshop(station):
    if security.is_pliage_workshop_station(station):
        return Workshop.PLIAGE
    code = (station.code or "").upper().replace("-", "_").replace(" ", "_")
    for workshop in Workshop:
        if workshop is not Workshop.PLIAGE and (code == workshop.value or code.startswith(f"{workshop.value}_")):
            return workshop
    if code == "VR" or code.startswith("VR_"):
        return Workshop.VOLET_ROULANT
    try:
        return Workshop(station.material)
    except ValueError:
        return Workshop.AUTRES


def operator_workshops(user):
    return {station_workshop(station) for station in user.stations} or {Workshop.AUTRES}

class KioskCredentials(BaseModel):
    operator_id: int | None = Field(default=None, gt=0, strict=True)
    pin: str = Field(min_length=4, max_length=4, pattern=r"^[0-9]{4}$", repr=False)

def eligible_operator(user):
    return security.scoped_alu_kiosk_user(user) or security.scoped_workshop_operator(user) or (user.role == "OPERATOR" and user.is_active
            and set(user.role_names).issubset({"OPERATOR", "DEBIT_OPERATOR"})
            and user.access_mode in ("PIN", "HYBRID")
            and user.invitation_status == "ACTIVE" and bool(user.pin_hash))


def operator_permissions(db, user):
    if security.scoped_alu_kiosk_user(user):
        return ["PROD_VIEW"]
    permissions = (security.supervisor_operator_permissions(db, user) if security.scoped_workshop_operator(user)
                   else security.get_permissions_for_roles(db, user.role_names))
    return permissions if "PROD_VIEW" in permissions and "*" not in permissions else None


@router.get("/operators")
def kiosk_operators(response: Response, db: Session = Depends(database.get_db), workshop: Workshop | None = None):
    # Shared welcome exposes names only, never hashes, contact details or grants.
    response.headers["Cache-Control"] = "no-store"
    query = db.query(models.User).filter(models.User.role.in_(["OPERATOR", security.PVC_PLIAGE_LEAD_ROLE, security.ALU_LEAD_ROLE]), models.User.is_active.is_(True))
    if workshop is not None:
        query = query.options(selectinload(models.User.stations))
    users = [user for user in query.all() if eligible_operator(user) and operator_permissions(db, user)]
    labels = {user.id: " ".join(part.strip() for part in (user.first_name, user.last_name) if part and part.strip()) or user.username for user in users}
    counts = {}
    for label in labels.values():
        counts[label.casefold()] = counts.get(label.casefold(), 0) + 1
    internal_assignees = set()
    if workshop is Workshop.AUTRES:
        activity = models.WorkshopInternalActivity
        internal_assignees = {operator_id for (operator_id,) in db.query(activity.assignee_id).filter(
            activity.assignee_id.isnot(None), activity.status != "COMPLETED", activity.category != "folding",
        ).distinct()}
    result = [{"id": user.id, "display_name": labels[user.id] if counts[labels[user.id].casefold()] == 1 else f"{labels[user.id]} ({user.username})"}
              for user in users if workshop is None or workshop in operator_workshops(user) or user.id in internal_assignees]
    return sorted(result, key=lambda item: (item["display_name"].casefold(), item["id"]))


@router.post("/token")
def kiosk_token(credentials: KioskCredentials, request: Request, response: Response,
                db: Session = Depends(database.get_db)):
    # Use the socket peer, never a caller-controlled forwarded-IP header.
    key = (request.client.host if request.client else "unknown", "workshop-kiosk")
    remaining = kiosk_rate_limiter.check_blocked(key)
    if remaining:
        raise HTTPException(429, "Trop de tentatives. Réessayez plus tard.", headers={"Retry-After": str(remaining)})
    query = db.query(models.User).filter(models.User.role.in_(["OPERATOR", security.PVC_PLIAGE_LEAD_ROLE, security.ALU_LEAD_ROLE]), models.User.is_active.is_(True))
    if credentials.operator_id is not None:
        query = query.filter(models.User.id == credentials.operator_id)
    # Compatibility for terminals not yet refreshed during rollout; ambiguous PINs stay denied.
    candidates = query.all()
    supervisor_key = None
    if credentials.operator_id is not None and candidates and candidates[0].role in security.SCOPED_WORKSHOP_ROLES:
        supervisor_key = ("workshop-supervisor", str(credentials.operator_id))
        remaining = kiosk_rate_limiter.check_blocked(supervisor_key)
        if remaining:
            raise HTTPException(429, "Trop de tentatives. Réessayez plus tard.", headers={"Retry-After": str(remaining)})
    matches = []
    for user in candidates:
        if not eligible_operator(user):
            continue
        scoped = security.scoped_workshop_operator(user)
        if user.role in security.SCOPED_WORKSHOP_ROLES and credentials.operator_id is None:
            continue
        pin_hash = user.workshop_operator_pin_hash if scoped else user.pin_hash
        try:
            matched = bool(pin_hash) and security.verify_password(credentials.pin, pin_hash)
        except (ValueError, TypeError):
            matched = False
        if matched:
            matches.append(user)
    # Never choose the first account when legacy PINs collide. No identity disclosure.
    if len(matches) != 1:
        kiosk_rate_limiter.record_failure(key)
        if supervisor_key is not None:
            kiosk_rate_limiter.record_failure(supervisor_key)
        raise HTTPException(401, "Accès impossible avec ce PIN. Vérifiez-le ou contactez le responsable.")
    user = matches[0]
    permissions = operator_permissions(db, user)
    if permissions is None:
        kiosk_rate_limiter.record_failure(key)
        raise HTTPException(401, "Accès impossible avec ce PIN. Vérifiez-le ou contactez le responsable.")
    kiosk_rate_limiter.reset(key)
    if supervisor_key is not None:
        kiosk_rate_limiter.reset(supervisor_key)
    stations = [station.code for station in user.stations]
    scoped = security.scoped_workshop_operator(user)
    pin_hash = user.workshop_operator_pin_hash if scoped else user.pin_hash
    assignment = scoped or security.scoped_alu_kiosk_user(user)
    token = security.create_access_token(
        {"sub": user.username, "role": user.role, "roles": user.role_names, "stations": stations,
         "permissions": [] if assignment else permissions, "kiosk": True, "workshop_assignment": assignment},
        expires_delta=timedelta(minutes=30), credential_hash=pin_hash,
    )
    response.headers["Cache-Control"] = "no-store"
    return {"access_token": token, "token_type": "bearer", "username": user.username,
            "display_name": user.first_name or user.username, "role": user.role, "roles": user.role_names,
            "stations": stations, "permissions": permissions, "supervisor_operator": scoped,
            "workshop_assignment": assignment}
