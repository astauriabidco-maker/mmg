"""Synthetic PIN-only access; every database is isolated in memory."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from backend import database, models
from backend.core import security
from backend.routers.workshop_kiosk import router, kiosk_rate_limiter

@pytest.fixture
def setup():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    models.Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    app = FastAPI(); app.include_router(router)
    def db_override():
        with sessions() as db: yield db
    app.dependency_overrides[database.get_db] = db_override
    kiosk_rate_limiter.reset_all()
    with sessions() as db:
        permission = models.Permission(code="PROD_VIEW", description="Production test")
        role = models.Role(name="OPERATOR", permissions=[permission]); db.add(role); db.commit()
    yield TestClient(app), sessions
    kiosk_rate_limiter.reset_all(); engine.dispose()

def add(sessions, name="operator-a", pin="1234", **kwargs):
    with sessions() as db:
        user = models.User(username=name, first_name="Opérateur test", role="OPERATOR", pin_hash=security.get_password_hash(pin), is_active=True, access_mode="PIN", invitation_status="ACTIVE")
        for key,value in kwargs.items(): setattr(user,key,value)
        db.add(user); db.commit()

def test_pin_identifies_operator_without_username_or_task_write(setup):
    client,sessions=setup; add(sessions)
    response=client.post("/workshop-kiosk/token",json={"pin":"1234"}); assert response.status_code==200
    data=response.json(); assert data["username"]=="operator-a" and data["permissions"]==["PROD_VIEW"]
    with sessions() as db:
        claims=security.authenticate_token(data["access_token"],db); assert claims["kiosk"] is True and claims["sub"]=="operator-a"
        assert db.query(models.User).one().last_login_at is None

@pytest.mark.parametrize("options",[{"is_active":False},{"access_mode":"EMAIL"},{"invitation_status":"PENDING"},{"role":"ADMIN"}])
def test_ineligible_account_has_no_pin_only_access(setup,options):
    client,sessions=setup; add(sessions,**options)
    assert client.post("/workshop-kiosk/token",json={"pin":"1234"}).status_code==401

def test_duplicate_pin_fails_closed_without_naming_accounts(setup):
    client,sessions=setup; add(sessions); add(sessions,"operator-b")
    response=client.post("/workshop-kiosk/token",json={"pin":"1234"}); assert response.status_code==401
    assert "operator-a" not in response.text and "operator-b" not in response.text

def test_admin_sharing_pin_cannot_be_selected(setup):
    client,sessions=setup; add(sessions); add(sessions,"admin-test",role="ADMIN")
    response=client.post("/workshop-kiosk/token",json={"pin":"1234"}); assert response.status_code==200 and response.json()["username"]=="operator-a"

def test_secondary_privilege_cannot_be_used_from_pin_only(setup):
    client,sessions=setup; add(sessions)
    with sessions() as db:
        extra=models.Role(name="ADMIN"); db.add(extra); user=db.query(models.User).one(); user.secondary_roles.append(extra); db.commit()
    assert client.post("/workshop-kiosk/token",json={"pin":"1234"}).status_code==401

def test_failed_attempts_share_ip_budget_without_username(setup):
    client,sessions=setup; add(sessions)
    for _ in range(5): assert client.post("/workshop-kiosk/token",json={"pin":"9876"}).status_code==401
    response=client.post("/workshop-kiosk/token",json={"pin":"1234"}); assert response.status_code==429 and int(response.headers["Retry-After"])>0

@pytest.mark.parametrize("pin",["12","12345","abcd"])
def test_only_four_numeric_digits_are_accepted(setup,pin):
    client,_=setup; assert client.post("/workshop-kiosk/token",json={"pin":pin}).status_code==422

def test_operator_keeps_existing_debit_role_and_permissions(setup):
    client,sessions=setup; add(sessions)
    with sessions() as db:
        extra_permission=models.Permission(code="planning:start",description="Start test")
        extra=models.Role(name="DEBIT_OPERATOR",permissions=[extra_permission]);db.add(extra)
        user=db.query(models.User).one();user.secondary_roles.append(extra);db.commit()
    response=client.post("/workshop-kiosk/token",json={"pin":"1234"});assert response.status_code==200
    data=response.json();assert set(data["roles"])=={"OPERATOR","DEBIT_OPERATOR"};assert set(data["permissions"])=={"PROD_VIEW","planning:start"}
    with sessions() as db:
        claims=security.authenticate_token(data["access_token"],db);assert set(claims["roles"])=={"OPERATOR","DEBIT_OPERATOR"}
        user=db.query(models.User).one();assert user.additional_roles==["DEBIT_OPERATOR"] and user.last_login_at is None

def test_shared_pin_remains_ambiguous_with_debit_secondary_role(setup):
    client,sessions=setup;add(sessions);add(sessions,"operator-b")
    with sessions() as db:
        extra=models.Role(name="DEBIT_OPERATOR");db.add(extra);user=db.query(models.User).filter(models.User.username=="operator-b").one();user.secondary_roles.append(extra);db.commit()
    assert client.post("/workshop-kiosk/token",json={"pin":"1234"}).status_code==401
