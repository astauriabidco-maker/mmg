import importlib.util
import os
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.exc import DataError
from sqlalchemy.orm import Session

from backend import models, schemas
from backend.core.security import create_access_token
from backend.routers.workshop_kiosk import Workshop, station_workshop
from backend.seed_stations import seed_default_stations


def test_station_settings_support_empty_ranges_and_later_post_creation(isolated_client):
    client, sessions = isolated_client
    with sessions.begin() as db:
        db.add(models.User(username="range-admin", role="ADMIN"))
        seed_default_stations(db)
    token = create_access_token({"sub": "range-admin", "roles": ["ADMIN"], "role": "ADMIN"})
    headers = {"Authorization": f"Bearer {token}"}

    assert client.get("/v2/config/station-ranges").status_code == 401
    result = client.get("/v2/config/station-ranges", headers=headers)
    assert result.status_code == 200
    assert result.json() == [
        {"code": "PVC", "label": "PVC"},
        {"code": "ALU", "label": "ALU"},
        {"code": "ACIER", "label": "ACIER"},
        {"code": "VOLET_ROULANT", "label": "VOLET ROULANT"},
        {"code": "AUTRES", "label": "AUTRES"},
    ]

    stations = client.get("/v2/config/stations", headers=headers).json()
    assert stations
    assert {station["material"] for station in stations} == {"PVC", "ALU"}
    for index, code in enumerate(("ACIER", "VOLET_ROULANT", "AUTRES")):
        result = client.post("/v2/config/stations", headers=headers, json={
            "code": f"RECETTE-{index}", "display_name": f"Poste fictif {index}",
            "material": code, "order_index": 10,
        })
        assert result.status_code == 200, result.text
        assert result.json()["material"] == code
        with sessions() as db:
            station = db.get(models.Station, result.json()["id"])
            assert station_workshop(station) == Workshop(code)
    assert all(code not in schemas.OrderCreate.model_json_schema()["$defs"]["MaterialType"]["enum"]
               for code in ("ACIER", "VOLET_ROULANT", "AUTRES"))


def test_migration_separates_station_ranges_from_order_material_in_postgres():
    socket = os.environ.get("MMG_STATION_PG_SOCKET")
    if not socket:
        pytest.skip("PostgreSQL éphémère non fourni pour la migration des gammes")
    engine = sa.create_engine(sa.URL.create("postgresql+psycopg2", database="postgres",
        query={"host": socket, "port": "55471"}))
    filename = Path(__file__).resolve().parents[1] / "backend/alembic/versions/m2c6d0e4f798_extend_station_ranges.py"
    spec = importlib.util.spec_from_file_location("station_ranges_migration", filename)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TYPE materialtype AS ENUM ('PVC', 'ALU', 'UNKNOWN')")
        conn.exec_driver_sql("CREATE TABLE stations (id int PRIMARY KEY, code varchar, display_name varchar, material materialtype, order_index int)")
        conn.exec_driver_sql("CREATE TABLE orders (id int PRIMARY KEY, material materialtype)")
        conn.exec_driver_sql("INSERT INTO stations VALUES (1, 'PVC_A', 'Ancien PVC', 'PVC', 10), (2, 'ALU_A', 'Ancien ALU', 'ALU', 10), (3, 'X', 'Historique', 'UNKNOWN', 10)")
        conn.exec_driver_sql("INSERT INTO orders VALUES (1, 'PVC')")
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()
        assert conn.exec_driver_sql("SELECT id, material::text FROM stations ORDER BY id").all() == [
            (1, "PVC"), (2, "ALU"), (3, "UNKNOWN"),
        ]
        with Session(bind=conn) as db:
            assert db.scalars(sa.select(models.Station).where(models.Station.material == models.MaterialType.PVC)).one().code == "PVC_A"
            for index, station_range in enumerate(
                (models.StationRange.ACIER, models.StationRange.VOLET_ROULANT, models.StationRange.AUTRES), 4
            ):
                db.add(models.Station(id=index, code=f"R{index}", display_name="Recette", material=station_range))
            db.flush()
            assert db.get(models.Station, 5).material == models.StationRange.VOLET_ROULANT
            db.commit()
        assert conn.exec_driver_sql("SELECT material::text FROM orders").scalar_one() == "PVC"
        with pytest.raises(DataError), conn.begin_nested():
            conn.exec_driver_sql("INSERT INTO orders VALUES (2, 'ACIER')")
        with pytest.raises(DataError), conn.begin_nested():
            with Operations.context(MigrationContext.configure(conn)):
                migration.downgrade()
        assert conn.exec_driver_sql("SELECT count(*) FROM stations").scalar_one() == 6
        conn.exec_driver_sql("DELETE FROM stations WHERE id >= 4")
        with Operations.context(MigrationContext.configure(conn)):
            migration.downgrade()
        assert conn.exec_driver_sql("SELECT pg_typeof(material)::text FROM stations LIMIT 1").scalar_one() == "materialtype"
    engine.dispose()
