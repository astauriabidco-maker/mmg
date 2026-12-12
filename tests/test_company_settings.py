import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from backend import models
from backend.core.security import create_access_token
from backend.database import get_db
from backend.routers.v2_config import router

PATH = "/v2/config/company-settings"


@pytest.fixture
def company_app(tmp_path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'company.sqlite'}")
    models.Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine)
    with session_factory.begin() as db:
        db.add_all(
            models.User(username=role.lower(), role=role)
            for role in ("ADMIN", "SUPER_ADMIN", "MANAGER", "OPERATOR")
        )

    def test_db():
        with session_factory() as db:
            yield db

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = test_db
    yield app, session_factory
    engine.dispose()


def auth(role):
    token = create_access_token({"sub": role.lower(), "role": role})
    return {"Authorization": f"Bearer {token}"}


def test_current_roles_control_access(company_app):
    app, session_factory = company_app
    client = TestClient(app)
    assert client.get(PATH).status_code == 401
    assert client.get(PATH, headers=auth("OPERATOR")).status_code == 403
    assert client.put(PATH, headers=auth("OPERATOR"), json={"revision": 0}).status_code == 403
    assert client.get(PATH, headers=auth("MANAGER")).json()["revision"] == 0
    assert client.put(PATH, headers=auth("MANAGER"), json={"revision": 0}).status_code == 403
    stale_token = auth("ADMIN")
    with session_factory.begin() as db:
        db.query(models.User).filter_by(username="admin").one().role = "MANAGER"
    assert client.get(PATH, headers=stale_token).status_code == 200
    assert client.put(PATH, headers=stale_token, json={"revision": 0}).status_code == 403


def test_persists_and_protects_other_admins_changes(company_app):
    app, session_factory = company_app
    editor = TestClient(app)
    before = editor.get(PATH, headers=auth("ADMIN")).json()
    assert before["revision"] == 0
    assert all(value is None for key, value in before.items() if key != "revision")

    payload = {
        "revision": 0,
        "company_name": "  Atelier de recette  ",
        "contact_email": "atelier@example.test",
        "default_currency": "EUR",
        "default_tax_rate": "12.34",
        "sales_terms": "Conditions fictives",
    }
    first = editor.put(PATH, headers=auth("ADMIN"), json=payload)
    assert first.status_code == 200, first.text
    saved = first.json()
    assert saved["revision"] == 1
    assert saved["company_name"] == "Atelier de recette"
    assert saved["default_tax_rate"] == "12.34"
    assert saved["updated_by"] == "admin"
    assert saved["updated_at"].endswith("+00:00")
    second_client = TestClient(app)
    assert second_client.get(PATH, headers=auth("MANAGER")).json() == saved
    assert second_client.put(PATH, headers=auth("SUPER_ADMIN"), json=payload).status_code == 409

    second = second_client.put(PATH, headers=auth("SUPER_ADMIN"), json={
        "revision": 1, "contact_email": None, "invoice_footer": "  Mention de recette  ",
    })
    assert second.status_code == 200, second.text
    assert second.json()["revision"] == 2
    assert second.json()["updated_by"] == "super_admin"
    assert second.json()["contact_email"] is None
    assert second.json()["invoice_footer"] == "Mention de recette"
    assert second.json()["company_name"] == saved["company_name"]
    assert second.json()["sales_terms"] == saved["sales_terms"]
    assert editor.put(PATH, headers=auth("ADMIN"), json={
        "revision": 1, "company_name": "Tentative obsolète",
    }).status_code == 409
    assert editor.get(PATH, headers=auth("ADMIN")).json() == second.json()
    with session_factory() as db:
        assert db.query(models.CompanySettings).count() == 1


@pytest.mark.parametrize("changes", [
    {"contact_email": "incorrect"},
    {"default_currency": "CAD"},
    {"default_tax_rate": "100.01"},
    {"default_tax_rate": "12.345"},
    {"company_name": "A" * 201},
    {"updated_by": "usurpation"},
    {"revision": -1},
])
def test_invalid_values_do_not_create_profile(company_app, changes):
    app, _ = company_app
    client = TestClient(app)
    assert client.put(PATH, headers=auth("ADMIN"), json={"revision": 0, **changes}).status_code == 422
    assert client.get(PATH, headers=auth("ADMIN")).json()["revision"] == 0


def test_migration_creates_empty_singleton_and_preserves_existing_data():
    filename = Path(__file__).resolve().parents[1] / "backend/alembic/versions/k0a4b8c2d576_add_company_settings.py"
    spec = importlib.util.spec_from_file_location("company_settings_migration", filename)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE old_example (value TEXT)")
        conn.exec_driver_sql("INSERT INTO old_example VALUES ('existant')")
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()
        assert conn.exec_driver_sql("SELECT count(*) FROM company_settings").scalar_one() == 0
        with pytest.raises(sa.exc.IntegrityError):
            conn.exec_driver_sql(
                "INSERT INTO company_settings (id, revision, updated_by, updated_at) "
                "VALUES (2, 1, 'recipe', CURRENT_TIMESTAMP)"
            )
        assert conn.exec_driver_sql("SELECT value FROM old_example").scalar_one() == "existant"
        with Operations.context(MigrationContext.configure(conn)):
            migration.downgrade()
        assert "company_settings" not in sa.inspect(conn).get_table_names()
        assert conn.exec_driver_sql("SELECT value FROM old_example").scalar_one() == "existant"
