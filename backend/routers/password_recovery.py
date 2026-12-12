"""Email password recovery for active Bureau accounts."""
import hashlib
import hmac
from html import escape
import json
import os
import re
import secrets
from datetime import timedelta
from email.errors import HeaderParseError
from email.headerregistry import Address
from urllib.parse import urlsplit, urlunsplit

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from .. import database
from ..core import events, security
from ..core.logger import logger
from ..core.rate_limit import LoginRateLimiter
from ..core.time import utcnow
from ..models import User
from .v2_config import PIN_ROLES

router = APIRouter(prefix="/password-reset", tags=["auth"])
RESET_EXPIRY = timedelta(minutes=30)
RESET_UNAVAILABLE = "Envoi momentanément indisponible. Contactez votre administrateur MMG."
INVALID_RESET = "Ce lien est invalide ou a expiré."
request_limiter = LoginRateLimiter(max_failures=20, window_seconds=600, block_seconds=600)
confirm_limiter = LoginRateLimiter(max_failures=20, window_seconds=600, block_seconds=600)


class RecoveryRequest(BaseModel):
    username: str = Field(min_length=1, max_length=150, repr=False)


class RecoveryConfirmation(BaseModel):
    token: SecretStr
    password: SecretStr


def _frontend_origin():
    configured_url = (os.environ.get("FRONTEND_BASE_URL") or os.environ.get("APP_BASE_URL") or "").strip()
    try:
        url = urlsplit(configured_url)
    except ValueError:
        return None
    local = os.environ.get("APP_ENV", "development").lower() != "production"
    if (
        not url.hostname or url.username is not None or url.password is not None
        or url.path not in ("", "/") or url.query or url.fragment
        or (url.scheme != "https" and not (local and url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}))
    ):
        return None
    return urlunsplit((url.scheme, url.netloc, "", "", ""))


def _eligible_user():
    return (
        User.is_active.is_(True),
        User.invitation_status == "ACTIVE",
        User.access_mode.in_(("EMAIL", "HYBRID")),
        User.role.not_in(PIN_ROLES),
        User.email.is_not(None),
        User.pin_hash.is_not(None),
    )


def _current_recovery_identity(user):
    return (
        User.id == user.id, User.email == user.email, User.pin_hash == user.pin_hash,
        User.access_mode == user.access_mode, User.role == user.role, *_eligible_user(),
    )


def _digest(user, secret):
    # A link becomes invalid if the login, credential, email or access profile changes.
    material = json.dumps([
        "mmg-password-recovery-v1", user.id, user.username, user.email, user.pin_hash,
        user.role, user.access_mode, secret,
    ]).encode()
    return hmac.new(security.SECRET_KEY.encode(), material, hashlib.sha256).hexdigest()


def _registered_mailbox(email):
    try:
        return Address(addr_spec=email.strip()).addr_spec
    except (ValueError, HeaderParseError):
        return None


def _send_email(recipient, subject, text, html):
    try:
        return events._send_smtp_email(recipient, subject, text, html)
    except Exception:
        logger.warning("password_recovery_mail_delivery_failed")
        return False


def _issue_link(username: str, origin: str) -> None:
    with database.SessionLocal() as db:
        user = db.scalar(select(User).where(User.username == username, *_eligible_user()))
        if user is None:
            return
        recipient = _registered_mailbox(user.email)
        if not recipient:
            return

        now = utcnow()
        if user.password_reset_expires_at and user.password_reset_expires_at > now:
            return

        secret = secrets.token_urlsafe(32)
        digest = _digest(user, secret)
        user_id = user.id
        reserved = db.execute(update(User).where(
            *_current_recovery_identity(user),
            User.username == username,
            or_(User.password_reset_expires_at.is_(None), User.password_reset_expires_at <= now),
        ).values(
            password_reset_digest=digest,
            password_reset_expires_at=now + RESET_EXPIRY,
        ).execution_options(synchronize_session=False)).rowcount
        db.commit()
        if reserved != 1:
            return

    link = f"{origin}/login#reinitialisation={user_id}.{secret}"
    text = (
        "Vous avez demandé un nouveau mot de passe pour votre compte Bureau MMG.\n"
        f"Ouvrez ce lien dans les 30 minutes : {link}\n"
        "Si vous n'êtes pas à l'origine de la demande, ignorez cet e-mail."
    )
    html = (
        "<p>Vous avez demandé un nouveau mot de passe pour votre compte Bureau MMG.</p>"
        f'<p><a href="{escape(link, quote=True)}">Choisir mon nouveau mot de passe</a></p>'
        "<p>Ce lien est valable 30 minutes. Si vous n'êtes pas à l'origine de la demande, ignorez cet e-mail.</p>"
    )
    if _send_email(recipient, "MMG · Réinitialisation de votre mot de passe", text, html):
        return

    with database.SessionLocal() as db:
        db.execute(update(User).where(
            User.id == user_id, User.password_reset_digest == digest,
        ).values(password_reset_digest=None, password_reset_expires_at=None))
        db.commit()


@router.post("/request", status_code=202)
def request_reset(payload: RecoveryRequest, request: Request, background_tasks: BackgroundTasks):
    origin = _frontend_origin()
    if not origin or events._smtp_settings() is None:
        raise HTTPException(503, RESET_UNAVAILABLE)

    key = (request.client.host if request.client else "unknown", "password-reset-request")
    if not request_limiter.check_blocked(key):
        request_limiter.record_failure(key)
        background_tasks.add_task(_issue_link, payload.username.strip(), origin)
    return Response(status_code=202, headers={"Cache-Control": "no-store"})


@router.post("/confirm", status_code=204)
def confirm_reset(
    payload: RecoveryConfirmation, request: Request, background_tasks: BackgroundTasks,
    db: Session = Depends(database.get_db),
):
    password = payload.password.get_secret_value()
    if not 12 <= len(password) <= 128 or not password.strip():
        raise HTTPException(422, "Choisissez un mot de passe de 12 à 128 caractères.")
    key = (request.client.host if request.client else "unknown", "password-reset-confirm")
    if confirm_limiter.check_blocked(key):
        raise HTTPException(429, "Trop de tentatives. Réessayez dans quelques minutes.")
    token = payload.token.get_secret_value()
    if not re.fullmatch(r"[1-9][0-9]{0,9}\.[A-Za-z0-9_-]{43}", token):
        confirm_limiter.record_failure(key)
        raise HTTPException(400, INVALID_RESET)
    user_id, secret = token.split(".", 1)
    if int(user_id) > 2_147_483_647:
        confirm_limiter.record_failure(key)
        raise HTTPException(400, INVALID_RESET)
    user = db.scalar(select(User).where(User.id == int(user_id), *_eligible_user()))
    if not (
        user and user.password_reset_digest and user.password_reset_expires_at
        and user.password_reset_expires_at > utcnow()
        and hmac.compare_digest(user.password_reset_digest, _digest(user, secret))
    ):
        confirm_limiter.record_failure(key)
        raise HTTPException(400, INVALID_RESET)

    new_hash = security.get_password_hash(password)
    now = utcnow()
    changed = db.execute(update(User).where(
        *_current_recovery_identity(user),
        User.username == user.username,
        User.password_reset_digest == user.password_reset_digest,
        User.password_reset_expires_at > now,
    ).values(
        pin_hash=new_hash, pin_must_change=False, password_reset_digest=None,
        password_reset_expires_at=None, password_reset_at=now,
    ).execution_options(synchronize_session=False)).rowcount
    if changed != 1:
        db.rollback()
        raise HTTPException(400, INVALID_RESET)

    recipient = _registered_mailbox(user.email)
    db.commit()
    background_tasks.add_task(
        _send_email, recipient, "MMG · Mot de passe modifié",
        "Votre mot de passe Bureau MMG a été modifié. Si vous n'avez pas fait ce changement, contactez votre administrateur MMG.",
        "<p>Votre mot de passe Bureau MMG a été modifié. Si vous n'avez pas fait ce changement, contactez votre administrateur MMG.</p>",
    )
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
