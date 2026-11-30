from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text


def test_workshop_migration_preserves_existing_position_and_planning(tmp_path, monkeypatch):
    database_url = "sqlite:///" + str(tmp_path / "migration-only.db")
    monkeypatch.setenv("DATABASE_URL", database_url)
    root = Path(__file__).resolve().parents[1]
    config = Config(str(root / "backend" / "alembic.ini"))
    config.set_main_option("script_location", str(root / "backend" / "alembic"))
    command.upgrade(config, "c2e6f8a01439")
    engine = create_engine(database_url)
    with engine.begin() as connection:
        connection.execute(text(
            "INSERT INTO orders (id, reference, width, height, material, quantity) "
            "VALUES (991, 'LEGACY-FICTIF-991', 800, 1200, 'PVC', 2)"
        ))
        connection.execute(text(
            "INSERT INTO planning (id, order_id, station, priority, status, created_at) "
            "VALUES (991, 991, 'PVC_DEBIT', 1, 'PENDING', '2026-01-01 10:00:00')"
        ))
    engine.dispose()

    command.upgrade(config, "d3f7a9c2e641")
    engine = create_engine(database_url)
    try:
        assert "workshop_sessions" in inspect(engine).get_table_names()
        with engine.connect() as connection:
            assert connection.execute(text("SELECT reference FROM orders WHERE id=991")).scalar_one() == "LEGACY-FICTIF-991"
            row = connection.execute(text(
                "SELECT completed_quantity, workshop_sequence FROM planning WHERE id=991"
            )).one()
            assert tuple(row) == (0, None)
    finally:
        engine.dispose()

    command.upgrade(config, "e4a8b2c6d910")
    engine = create_engine(database_url)
    try:
        assert "workshop_machine_cycles" in inspect(engine).get_table_names()
        with engine.connect() as connection:
            assert connection.execute(text("SELECT autonomous_allowed FROM planning WHERE id=991")).scalar_one() == 0
            assert connection.execute(text("SELECT reference FROM orders WHERE id=991")).scalar_one() == "LEGACY-FICTIF-991"
            assert connection.execute(text("SELECT COUNT(*) FROM workshop_machine_cycles")).scalar_one() == 0
    finally:
        engine.dispose()

    command.upgrade(config, "f5b9c3d7e021")
    engine = create_engine(database_url)
    try:
        assert "workshop_task_members" in inspect(engine).get_table_names()
        with engine.connect() as connection:
            assert connection.execute(text("SELECT COUNT(*) FROM workshop_task_members")).scalar_one() == 0
            assert connection.execute(text("SELECT reference FROM orders WHERE id=991")).scalar_one() == "LEGACY-FICTIF-991"
    finally:
        engine.dispose()

    command.upgrade(config, "g6c0d4e8f132")
    engine = create_engine(database_url)
    try:
        columns = {column["name"] for column in inspect(engine).get_columns("workshop_batches")}
        assert {"bureau_control_required", "bureau_review"} <= columns
        with engine.connect() as connection:
            assert connection.execute(text("SELECT reference FROM orders WHERE id=991")).scalar_one() == "LEGACY-FICTIF-991"
    finally:
        engine.dispose()

    command.upgrade(config, "h7d1e5f9a243")
    engine = create_engine(database_url)
    try:
        assert "workshop_technical_documents" in inspect(engine).get_table_names()
        with engine.connect() as connection:
            assert connection.execute(text("SELECT COUNT(*) FROM workshop_technical_documents")).scalar_one() == 0
            assert connection.execute(text("SELECT reference FROM orders WHERE id=991")).scalar_one() == "LEGACY-FICTIF-991"
    finally:
        engine.dispose()
