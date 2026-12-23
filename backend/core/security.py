from datetime import datetime, timedelta
from typing import Optional
import hashlib
import hmac
from jose import JWTError, jwt
from passlib.context import CryptContext

import os
from .time import utcnow

DEFAULT_SECRET_KEY = "09d25e094faa6ca2556c818166b7a9563b93f7099f6f0f4caa6cf63b88e8d3e7"
APP_ENV = os.environ.get("APP_ENV", "development").lower()
SECRET_KEY = os.environ.get("SECRET_KEY", DEFAULT_SECRET_KEY)
if APP_ENV == "production" and (SECRET_KEY == DEFAULT_SECRET_KEY or SECRET_KEY.startswith("CHANGE_ME")):
    raise RuntimeError("SECRET_KEY must be set to a unique value when APP_ENV=production")
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.environ.get("ACCESS_TOKEN_EXPIRE_MINUTES", "720"))

pwd_context = CryptContext(schemes=["pbkdf2_sha256"], deprecated="auto")

def verify_password(plain_password, hashed_password):
    return pwd_context.verify(plain_password, hashed_password)

def get_password_hash(password):
    return pwd_context.hash(password)

def _credential_version(credential_hash: str) -> str:
    return hmac.new(SECRET_KEY.encode(), f"access-credential:{credential_hash}".encode(), hashlib.sha256).hexdigest()

def create_access_token(data: dict, expires_delta: Optional[timedelta] = None, *, credential_hash: Optional[str] = None):
    to_encode = data.copy()
    if credential_hash:
        to_encode["cv"] = _credential_version(credential_hash)
    if expires_delta:
        expire = utcnow() + expires_delta
    else:
        expire = utcnow() + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session
from ..database import get_db
from .. import models

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="token")
PLIAGE_LEAD_ROLE = "WORKSHOP_PLIAGE_LEAD"
PVC_PLIAGE_LEAD_ROLE = "WORKSHOP_PVC_PLIAGE_LEAD"
ALU_LEAD_ROLE = "WORKSHOP_ALU_LEAD"
ACIER_LEAD_ROLE = "WORKSHOP_ACIER_LEAD"
PIN_LEAD_ROLES = frozenset({ALU_LEAD_ROLE, ACIER_LEAD_ROLE})
PLIAGE_SUPERVISOR_ROLES = frozenset({PLIAGE_LEAD_ROLE, PVC_PLIAGE_LEAD_ROLE})
PRODUCTION_SUPERVISOR_MATERIALS = {PVC_PLIAGE_LEAD_ROLE: "PVC", ALU_LEAD_ROLE: "ALU", ACIER_LEAD_ROLE: "ACIER"}
SCOPED_WORKSHOP_ROLES = PLIAGE_SUPERVISOR_ROLES | PIN_LEAD_ROLES
PLIAGE_STATION_CODE = "AUTRES_PLIAGE"
PLIAGE_CUTTING_STATION_CODE = "PLIAGE_COUPE"
SCOPED_OPERATOR_PERMISSIONS = frozenset({"PROD_VIEW", "planning:start", "planning:pause", "planning:stop", "planning:report_issue"})


def is_pliage_station(station):
    return station.code == PLIAGE_STATION_CODE and station.material == models.StationRange.AUTRES


def is_pliage_cutting_station(station):
    return station.code == PLIAGE_CUTTING_STATION_CODE and station.material == models.StationRange.AUTRES


def is_pliage_workshop_station(station):
    return is_pliage_station(station) or is_pliage_cutting_station(station)


def valid_pliage_scope(user):
    if user.role not in PLIAGE_SUPERVISOR_ROLES or user.secondary_roles:
        return False
    if sum(is_pliage_station(station) for station in user.stations) != 1:
        return False
    if not user.workshop_operator_enabled:
        return all(is_pliage_workshop_station(station) for station in user.stations)
    return (user.role == PVC_PLIAGE_LEAD_ROLE and user.access_mode == "EMAIL"
            and any(station.material == models.StationRange.PVC for station in user.stations)
            and all(is_pliage_workshop_station(station) or station.material in (
                models.StationRange.PVC, models.StationRange.VOLET_ROULANT,
            ) for station in user.stations))


def manages_shutters(user):
    return (user.role == PVC_PLIAGE_LEAD_ROLE and valid_pliage_scope(user)
            and any(s.material == models.StationRange.VOLET_ROULANT for s in user.stations))


def valid_workshop_scope(user):
    if user.role not in PIN_LEAD_ROLES:
        return valid_pliage_scope(user)
    material = PRODUCTION_SUPERVISOR_MATERIALS[user.role]
    return (
        not user.secondary_roles
        and not user.workshop_operator_enabled
        and user.access_mode == "PIN"
        and bool(user.stations)
        and (user.role != ALU_LEAD_ROLE or any(s.code == "ALU_DEBIT" for s in user.stations))
        and all(s.material == models.StationRange(material) for s in user.stations)
    )


def scoped_pin_lead(user):
    return (user.role in PIN_LEAD_ROLES and user.is_active
            and user.invitation_status == "ACTIVE" and bool(user.pin_hash)
            and valid_workshop_scope(user))


def scoped_workshop_operator(user):
    if user.role in PIN_LEAD_ROLES:
        return scoped_pin_lead(user)
    return (user.role == PVC_PLIAGE_LEAD_ROLE and user.is_active
            and user.invitation_status == "ACTIVE" and user.workshop_operator_enabled
            and valid_pliage_scope(user))


def kiosk_pin_hash(user):
    return user.workshop_operator_pin_hash if user.role == PVC_PLIAGE_LEAD_ROLE else user.pin_hash


def authenticate_token(token: str, db: Session, *, scoped_roles=(), allow_scoped_kiosk=False,
                       require_workshop_assignment=False) -> dict:
    """Décode le JWT et vérifie que l'utilisateur existe encore et est actif."""
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except JWTError:
        raise HTTPException(status_code=401, detail="Could not validate credentials")
    username: str = payload.get("sub")
    if username is None:
        raise HTTPException(status_code=401, detail="Could not validate credentials")
    user = db.query(models.User).filter(models.User.username == username).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="User not found or inactive")
    scoped_user = SCOPED_WORKSHOP_ROLES.intersection(user.role_names)
    scoped_token = SCOPED_WORKSHOP_ROLES.intersection([payload.get("role"), *(payload.get("roles") or [])])
    if scoped_user != scoped_token:
        raise HTTPException(401, "Session expirée après modification du profil")
    if scoped_user and payload.get("kiosk") is True:
        pin_hash = kiosk_pin_hash(user) if scoped_workshop_operator(user) else None
        if not pin_hash or not hmac.compare_digest(
            str(payload.get("cv", "")), _credential_version(pin_hash)
        ):
            raise HTTPException(401, "Session opérateur expirée")
        if not allow_scoped_kiosk or (require_workshop_assignment and payload.get("workshop_assignment") is not True):
            raise HTTPException(403, "Cette session ne donne pas accès aux affectations.")
    elif user.password_reset_at is not None and not hmac.compare_digest(
        str(payload.get("cv", "")), _credential_version(user.pin_hash)
    ):
        raise HTTPException(status_code=401, detail="Session expirée après réinitialisation")
    if payload.get("supervisor_kiosk"):
        raise HTTPException(401, "Reconnectez-vous à la borne avec votre PIN.")
    if scoped_user and (user.role not in scoped_roles or not valid_workshop_scope(user)):
        area = {PVC_PLIAGE_LEAD_ROLE: "PVC et PLIAGE", ALU_LEAD_ROLE: "ALU", ACIER_LEAD_ROLE: "ACIER"}.get(user.role, "PLIAGE")
        raise HTTPException(403, f"Accès réservé à {area}")
    return payload


def get_internal_activity_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    identity = authenticate_token(token, db, scoped_roles=SCOPED_WORKSHOP_ROLES, allow_scoped_kiosk=True)
    if identity.get("role") in PIN_LEAD_ROLES and not identity.get("kiosk"):
        raise HTTPException(403, "Utilisez votre PIN atelier.")
    return identity


def get_workshop_operator_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    return authenticate_token(token, db, scoped_roles=PRODUCTION_SUPERVISOR_MATERIALS, allow_scoped_kiosk=True)


def get_workshop_dispatch_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    return authenticate_token(token, db, scoped_roles=PRODUCTION_SUPERVISOR_MATERIALS,
                              allow_scoped_kiosk=True, require_workshop_assignment=True)


# Compatibility for callers of the original restricted dispatch dependency.
get_pvc_dispatch_user = get_workshop_dispatch_user


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    return authenticate_token(token, db)

def get_current_user_role(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    payload = get_current_user(token, db)
    role: str = payload.get("role")
    if role is None:
        raise HTTPException(status_code=401, detail="No role found in token")
    return role

def get_current_user_roles(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    payload = get_current_user(token, db)
    roles = payload.get("roles") or ([payload.get("role")] if payload.get("role") else [])
    roles = [role for role in roles if role]
    if not roles:
        raise HTTPException(status_code=401, detail="No role found in token")
    return roles

def require_roles(*allowed_roles: str):
    def dependency(roles: list[str] = Depends(get_current_user_roles)):
        if not any(role in allowed_roles for role in roles):
            raise HTTPException(status_code=403, detail="Privilèges insuffisants")
        return roles[0]
    return dependency

def user_has_permission(db: Session, role_name: str, permission_code: str) -> bool:
    if role_name in ["ADMIN", "SUPER_ADMIN"]:
        return True
    role = db.query(models.Role).filter(models.Role.name == role_name).first()
    if not role:
        return False
    return any(permission.code == permission_code for permission in role.permissions)

def roles_have_permission(db: Session, role_names: list[str], permission_code: str) -> bool:
    if any(role_name in ["ADMIN", "SUPER_ADMIN"] for role_name in role_names):
        return True
    roles = db.query(models.Role).filter(models.Role.name.in_(role_names)).all()
    return any(
        permission.code == permission_code
        for role in roles
        for permission in role.permissions
    )

def get_permissions_for_roles(db: Session, role_names: list[str]) -> list[str]:
    if SCOPED_WORKSHOP_ROLES.intersection(role_names):
        return []
    if any(role_name in ["ADMIN", "SUPER_ADMIN"] for role_name in role_names):
        return ["*"]
    roles = db.query(models.Role).filter(models.Role.name.in_(role_names)).all()
    codes = {
        permission.code
        for role in roles
        for permission in role.permissions
    }
    return sorted(codes)

def supervisor_operator_permissions(db: Session, user):
    if not scoped_workshop_operator(user):
        return []
    return sorted(SCOPED_OPERATOR_PERMISSIONS.intersection(get_permissions_for_roles(db, ["OPERATOR"])))


def assert_permission(db: Session, current_user: dict, permission_code: str):
    token_permissions = current_user.get("permissions") or []
    if "*" in token_permissions or permission_code in token_permissions:
        return
    role_names = current_user.get("roles") or ([current_user.get("role")] if current_user.get("role") else [])
    if not role_names:
        raise HTTPException(status_code=401, detail="No role found in token")
    if not roles_have_permission(db, role_names, permission_code):
        raise HTTPException(status_code=403, detail=f"Permission requise: {permission_code}")

def require_permissions(*permission_codes: str):
    def dependency(
        db: Session = Depends(get_db),
        current_user: dict = Depends(get_current_user),
    ):
        for permission_code in permission_codes:
            assert_permission(db, current_user, permission_code)
        return current_user
    return dependency
