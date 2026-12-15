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

def operator_id(sessions, name="operator-a"):
    with sessions() as db:
        return db.query(models.User).filter(models.User.username == name).one().id


def test_directory_is_minimal_active_and_not_cached(setup):
    client, sessions = setup
    add(sessions, first_name="Alice", last_name="Martin", email="private@example.invalid", phone="secret-test")
    add(sessions, "operator-b", first_name="Benoît", last_name="Durand")
    add(sessions, "inactive", is_active=False)
    add(sessions, "admin-test", role="ADMIN")
    add(sessions, "email-only", access_mode="EMAIL")
    add(sessions, "pending-test", invitation_status="PENDING")
    add(sessions, "no-pin", pin_hash=None)
    response = client.get("/workshop-kiosk/operators")
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert [row["display_name"] for row in response.json()] == ["Alice Martin", "Benoît Durand"]
    assert all(set(row) == {"id", "display_name"} for row in response.json())
    assert not any(word in response.text for word in ["pin_hash", "email", "permissions", "phone", "private@example", "admin-test"])


def test_directory_homonyms_are_distinguishable_and_fallback_uses_username(setup):
    client, sessions = setup
    add(sessions); add(sessions, "operator-b")
    add(sessions, "operator-c", first_name=None, last_name=None)
    labels = [row["display_name"] for row in client.get("/workshop-kiosk/operators").json()]
    assert len(set(labels)) == 3
    assert "Opérateur test (operator-a)" in labels and "Opérateur test (operator-b)" in labels
    assert "operator-c" in labels


def test_directory_excludes_privileged_secondary_role_and_missing_grant(setup):
    client, sessions = setup; add(sessions)
    with sessions() as db:
        role = models.Role(name="ADMIN"); db.add(role)
        user = db.query(models.User).one(); user.secondary_roles.append(role); db.commit()
    assert client.get("/workshop-kiosk/operators").json() == []
    with sessions() as db:
        user = db.query(models.User).one(); user.secondary_roles.clear()
        role = db.query(models.Role).filter(models.Role.name == "OPERATOR").one(); role.permissions.clear(); db.commit()
    assert client.get("/workshop-kiosk/operators").json() == []


def test_selected_account_uses_its_own_pin_only(setup):
    client, sessions = setup
    add(sessions); add(sessions, "operator-b", pin="5678")
    a, b = operator_id(sessions), operator_id(sessions, "operator-b")
    assert client.post("/workshop-kiosk/token", json={"operator_id": b, "pin": "1234"}).status_code == 401
    assert client.post("/workshop-kiosk/token", json={"operator_id": a, "pin": "5678"}).status_code == 401
    response = client.post("/workshop-kiosk/token", json={"operator_id": b, "pin": "5678"})
    assert response.status_code == 200 and response.json()["username"] == "operator-b"
    with sessions() as db:
        claims = security.authenticate_token(response.json()["access_token"], db)
        assert claims["sub"] == "operator-b" and claims["kiosk"] is True


def test_selected_account_disambiguates_shared_pin_but_legacy_remains_closed(setup):
    client, sessions = setup; add(sessions); add(sessions, "operator-b")
    for name in ["operator-a", "operator-b"]:
        response = client.post("/workshop-kiosk/token", json={"operator_id": operator_id(sessions, name), "pin": "1234"})
        assert response.status_code == 200 and response.json()["username"] == name
    assert client.post("/workshop-kiosk/token", json={"pin": "1234"}).status_code == 401


@pytest.mark.parametrize("options", [{"is_active": False}, {"role": "ADMIN"}, {"access_mode": "EMAIL"}, {"invitation_status": "PENDING"}])
def test_selection_does_not_bypass_ineligibility(setup, options):
    client, sessions = setup; add(sessions, **options)
    assert client.post("/workshop-kiosk/token", json={"operator_id": operator_id(sessions), "pin": "1234"}).status_code == 401


def test_changing_selection_does_not_reset_attempt_budget(setup):
    client, sessions = setup; add(sessions); add(sessions, "operator-b", pin="5678")
    for n in range(5):
        identifier = operator_id(sessions, "operator-a" if n % 2 else "operator-b")
        assert client.post("/workshop-kiosk/token", json={"operator_id": identifier, "pin": "9876"}).status_code == 401
    response = client.post("/workshop-kiosk/token", json={"operator_id": operator_id(sessions), "pin": "1234"})
    assert response.status_code == 429 and "Retry-After" in response.headers


@pytest.mark.parametrize("identifier", [0, -1, "1", True, {}])
def test_operator_selector_requires_positive_integer(setup, identifier):
    client, _ = setup
    assert client.post("/workshop-kiosk/token", json={"operator_id": identifier, "pin": "1234"}).status_code == 422


def test_unknown_selected_id_is_denied_without_identity_leak(setup):
    client, sessions = setup; add(sessions)
    response = client.post("/workshop-kiosk/token", json={"operator_id": 999999, "pin": "1234"})
    assert response.status_code == 401 and "operator-a" not in response.text


def test_directory_and_login_execute_no_database_writes(setup):
    from sqlalchemy import event
    client, sessions = setup; add(sessions)
    engine = sessions.kw["bind"]; writes = []
    def record(conn, cursor, statement, params, context, many):
        if statement.strip().split()[0].upper() in {"INSERT", "UPDATE", "DELETE"}:
            writes.append(statement)
    event.listen(engine, "before_cursor_execute", record)
    try:
        row = client.get("/workshop-kiosk/operators").json()[0]
        assert client.post("/workshop-kiosk/token", json={"operator_id": row["id"], "pin": "1234"}).status_code == 200
        assert writes == []
    finally:
        event.remove(engine, "before_cursor_execute", record)



def test_directory_filters_by_existing_station_without_changing_legacy_access(setup):
    client, sessions = setup
    for name in ("alu", "pvc", "steel", "shutters", "mixed", "general", "unassigned", "material", "folding"):
        add(sessions, name=name, first_name=name)
    with sessions() as db:
        profiles = {user.username: user for user in db.query(models.User).all()}
        stations = {
            "alu": models.Station(code="ALU_DEBIT"),
            "pvc": models.Station(code="PVC_SOUDURE"),
            "steel": models.Station(code="ACIER_DEBIT"),
            "shutters": models.Station(code="VOLET_ROULANT_MONTAGE", material=models.MaterialType.ALU),
            "general": models.Station(code="CONDITIONNEMENT"),
            "folding": models.Station(code=security.PLIAGE_STATION_CODE, material=models.StationRange.AUTRES),
            "material": models.Station(code="CORRECTION", material=models.MaterialType.PVC),
        }
        for name, station in stations.items():
            profiles[name].stations.append(station)
        profiles["mixed"].stations.extend([stations["alu"], stations["pvc"], stations["folding"]])
        db.commit()
    expected = {
        "ALU": ["alu", "mixed"], "PVC": ["material", "mixed", "pvc"],
        "ACIER": ["steel"], "VOLET_ROULANT": ["shutters"], "PLIAGE": ["folding", "mixed"],
        "AUTRES": ["general", "unassigned"],
    }
    for workshop, names in expected.items():
        response = client.get("/workshop-kiosk/operators", params={"workshop": workshop})
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        assert [row["display_name"] for row in response.json()] == names
        assert all(set(row) == {"id", "display_name"} for row in response.json())
    assert len(client.get("/workshop-kiosk/operators").json()) == 9
    assert client.get("/workshop-kiosk/operators", params={"workshop": "invalid"}).status_code == 422
