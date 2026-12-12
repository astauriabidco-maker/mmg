from datetime import timedelta
import importlib.util
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend import database, models
from backend.core import security
from backend.core.time import utcnow
from backend.main import app
from backend.routers import password_recovery as recovery

OLD_PASSWORD = "ancien-secret-fictif"
NEW_PASSWORD = "nouvelle phrase de recette"
REQUEST = "/password-reset/request"
CONFIRM = "/password-reset/confirm"


@pytest.fixture
def setup_recovery(monkeypatch):
    engine = sa.create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    models.Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, autoflush=False)
    recovery.request_limiter.reset_all()
    recovery.confirm_limiter.reset_all()
    monkeypatch.setattr(database, "SessionLocal", sessions)
    monkeypatch.setenv("FRONTEND_BASE_URL", "https://mmg-recette.example.test")
    monkeypatch.setattr(recovery.events, "_smtp_settings", lambda: {"configured": True})
    sent = []

    def send_mail(recipient, subject, text, html):
        sent.append((recipient, subject, text, html))
        return True

    monkeypatch.setattr(recovery.events, "_send_smtp_email", send_mail)
    shared = {
        "email": "bureau@example.test", "access_mode": "EMAIL", "role": "SALES",
        "pin_hash": security.get_password_hash(OLD_PASSWORD), "is_active": True,
    }
    with sessions.begin() as db:
        db.add_all([
            models.User(username="bureau-fictif", **shared),
            models.User(username="atelier-fictif", **(shared | {"role": "OPERATOR", "access_mode": "HYBRID"})),
            models.User(username="inactif-fictif", **(shared | {"is_active": False})),
            models.User(username="attente-fictif", **(shared | {"invitation_status": "PENDING"})),
            models.User(username="sans-email-fictif", **(shared | {"email": None})),
            models.User(username="plusieurs-boites", **(shared | {"email": "bureau@example.test, autre@example.test"})),
        ])
    client = TestClient(app)
    try:
        yield client, sessions, sent
    finally:
        client.close()
        engine.dispose()
        recovery.request_limiter.reset_all()
        recovery.confirm_limiter.reset_all()


def _get_token(client, sent):
    response = client.post(REQUEST, json={"username": "bureau-fictif"}, headers={"host": "unrelated.example.test"})
    assert response.status_code == 202
    link = next(line.rsplit(" ", 1)[-1] for line in sent[-1][2].splitlines() if "https://" in line)
    parsed = urlsplit(link)
    assert parsed.netloc == "mmg-recette.example.test"
    assert parsed.path == "/login"
    assert not parsed.query
    return parse_qs(parsed.fragment)["reinitialisation"][0]


def test_password_reset_changes_only_office_credential_and_revokes_sessions(setup_recovery):
    client, sessions, sent = setup_recovery
    old_login = client.post("/token", data={"username": "bureau-fictif", "password": OLD_PASSWORD})
    assert old_login.status_code == 200
    legacy = security.create_access_token({"sub": "bureau-fictif", "role": "SALES"})
    token = _get_token(client, sent)
    assert sent[0][0] == "bureau@example.test"
    assert client.post(REQUEST, json={"username": "bureau-fictif"}).status_code == 202
    assert len(sent) == 1
    with sessions() as db:
        user = db.query(models.User).filter_by(username="bureau-fictif").one()
        assert user.password_reset_digest and token.split(".")[1] not in user.password_reset_digest
        security.authenticate_token(legacy, db)
        assert security.verify_password(OLD_PASSWORD, user.pin_hash)
    accepted = client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD})
    assert accepted.status_code == 204
    assert client.post(CONFIRM, json={"token": token, "password": OLD_PASSWORD}).status_code == 400
    assert len(sent) == 2 and NEW_PASSWORD not in str(sent)
    with sessions() as db:
        user = db.query(models.User).filter_by(username="bureau-fictif").one()
        assert user.password_reset_digest is None and user.password_reset_at is not None
        assert user.role == "SALES" and user.email == "bureau@example.test"
        for previous_token in (legacy, old_login.json()["access_token"]):
            with pytest.raises(HTTPException) as rejected:
                security.authenticate_token(previous_token, db)
            assert rejected.value.status_code == 401
    assert client.post("/token", data={"username": "bureau-fictif", "password": OLD_PASSWORD}).status_code == 400
    new_login = client.post("/token", data={"username": "bureau-fictif", "password": NEW_PASSWORD})
    assert new_login.status_code == 200
    with sessions() as db:
        assert security.authenticate_token(new_login.json()["access_token"], db)["sub"] == "bureau-fictif"


def test_response_does_not_identify_account_and_rejects_non_bureau(setup_recovery):
    client, _, sent = setup_recovery
    for username in ("inexistant", "atelier-fictif", "inactif-fictif", "attente-fictif", "sans-email-fictif", "plusieurs-boites"):
        response = client.post(REQUEST, json={"username": username})
        assert (response.status_code, response.content, response.headers["cache-control"]) == (202, b"", "no-store")
    assert sent == []


@pytest.mark.parametrize("changed", ["expires", "email", "password"])
def test_invalidated_links_cannot_change_password(setup_recovery, changed):
    client, sessions, sent = setup_recovery
    token = _get_token(client, sent)
    with sessions.begin() as db:
        user = db.query(models.User).filter_by(username="bureau-fictif").one()
        if changed == "expires":
            user.password_reset_expires_at = utcnow() - timedelta(seconds=1)
        elif changed == "email":
            user.email = "autre-boite@example.test"
        else:
            user.pin_hash = security.get_password_hash("mot-de-passe-admin-fictif")
    result = client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD})
    assert result.status_code == 400
    assert len(sent) == 1


def test_smtp_failure_allows_retry_and_password_errors_do_not_echo_secret(setup_recovery, monkeypatch):
    client, sessions, sent = setup_recovery
    with monkeypatch.context() as temporary:
        temporary.setattr(recovery.events, "_send_smtp_email", lambda *args: False)
        assert client.post(REQUEST, json={"username": "bureau-fictif"}).status_code == 202
    with sessions() as db:
        user = db.query(models.User).filter_by(username="bureau-fictif").one()
        assert user.password_reset_digest is None
    token = _get_token(client, sent)
    response = client.post(CONFIRM, json={"token": token, "password": "trop-court"})
    assert response.status_code == 422
    assert "trop-court" not in response.text and token not in response.text
    assert client.post(CONFIRM, json={"token": token, "password": NEW_PASSWORD}).status_code == 204


def test_recovery_migration_preserves_existing_users():
    path = Path(__file__).parent.parent / "backend/alembic/versions/j9f3a7b1c465_add_password_recovery.py"
    spec = importlib.util.spec_from_file_location("password_recovery_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT)")
        connection.execute(sa.text("INSERT INTO users (username) VALUES ('existant')"))
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
            assert connection.exec_driver_sql(
                "SELECT username, password_reset_digest, password_reset_expires_at, password_reset_at FROM users"
            ).one() == ("existant", None, None, None)
            migration.downgrade()
        assert connection.exec_driver_sql("SELECT username FROM users").scalar() == "existant"
