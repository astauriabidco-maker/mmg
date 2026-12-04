"""PIN-only operator access. No assignments, task sessions or production writes."""
from datetime import timedelta
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from .. import database, models
from ..core import security
from ..core.rate_limit import LoginRateLimiter

router = APIRouter(prefix="/workshop-kiosk", tags=["Workshop kiosk"])
kiosk_rate_limiter = LoginRateLimiter(max_failures=5, window_seconds=60, block_seconds=600)

class KioskCredentials(BaseModel):
    pin: str = Field(min_length=4, max_length=4, pattern=r"^[0-9]{4}$", repr=False)

@router.post("/token")
def kiosk_token(credentials: KioskCredentials, request: Request, db: Session = Depends(database.get_db)):
    # Use the socket peer, never a caller-controlled forwarded-IP header.
    key = (request.client.host if request.client else "unknown", "workshop-kiosk")
    remaining = kiosk_rate_limiter.check_blocked(key)
    if remaining:
        raise HTTPException(429, "Trop de tentatives. Réessayez plus tard.", headers={"Retry-After": str(remaining)})
    candidates = db.query(models.User).filter(models.User.role == "OPERATOR", models.User.is_active.is_(True)).all()
    matches = []
    for user in candidates:
        if not set(user.role_names).issubset({"OPERATOR", "DEBIT_OPERATOR"}) or user.access_mode not in ("PIN", "HYBRID") or user.invitation_status != "ACTIVE":
            continue
        try:
            matched = bool(user.pin_hash) and security.verify_password(credentials.pin, user.pin_hash)
        except (ValueError, TypeError):
            matched = False
        if matched:
            matches.append(user)
    # Never choose the first account when legacy PINs collide. No identity disclosure.
    if len(matches) != 1:
        kiosk_rate_limiter.record_failure(key)
        raise HTTPException(401, "Accès impossible avec ce PIN. Vérifiez-le ou contactez le responsable.")
    user = matches[0]
    permissions = security.get_permissions_for_roles(db, user.role_names)
    if "PROD_VIEW" not in permissions or "*" in permissions:
        kiosk_rate_limiter.record_failure(key)
        raise HTTPException(401, "Accès impossible avec ce PIN. Vérifiez-le ou contactez le responsable.")
    kiosk_rate_limiter.reset(key)
    stations = [station.code for station in user.stations]
    token = security.create_access_token({"sub": user.username, "role": user.role, "roles": user.role_names, "stations": stations, "permissions": permissions, "kiosk": True}, expires_delta=timedelta(minutes=30))
    return {"access_token": token, "token_type": "bearer", "username": user.username, "display_name": user.first_name or user.username, "role": user.role, "roles": user.role_names, "stations": stations, "permissions": permissions}
