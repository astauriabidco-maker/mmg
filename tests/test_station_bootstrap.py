from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from backend.models import Station
from backend.seed_stations import seed_default_stations, DEFAULT_STATIONS


def test_restart_preserves_custom_stations():
    engine = create_engine("sqlite://")
    Station.__table__.create(engine)
    with Session(engine) as db:
        assert seed_default_stations(db) == len(DEFAULT_STATIONS)
        db.commit()
        db.query(Station).filter(Station.code.in_(["PVC_SOUDURE", "ALU_EMBALLAGE"])).delete()
        db.add(Station(code="PVC_SOUDURE_BAVURE", material="PVC", display_name="Soudure / Bavure", order_index=30))
        db.commit()
        for _ in range(2):
            assert seed_default_stations(db) == 0
        assert db.query(Station).count() == len(DEFAULT_STATIONS) - 1
        assert db.query(Station).filter_by(code="PVC_SOUDURE_BAVURE").one().order_index == 30

