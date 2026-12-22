from test_workshop_execution import db, ADMIN, ALICE, create, workshop, models, payload
from fastapi import HTTPException
import pytest


@pytest.mark.parametrize("material", ["ACIER", "VOLET_ROULANT", "ALU", "PVC"])
def test_apply_by_workshop(db, material):
    if material in ("ACIER", "VOLET_ROULANT"):
        db.add(models.Station(code=material+"_BASE", material=material, display_name="Base", order_index=10))
    db.add(models.Station(code=material+"_SAV", material=material, display_name="SAV", order_index=90))
    db.commit()
    data=payload()
    data["positions"][0]["material"]=material
    batch=db.get(models.WorkshopBatch,create(db,data)["id"])
    p=batch.positions[0]
    before=workshop.operations(db,p.id)
    assert before and not any(op.station.endswith("_SAV") for op in before)
    db.add(models.Station(code=material+"_PREP", material=material, display_name="Préparation", order_index=1))
    db.commit()
    target={p.id:[material+"_PREP"]+[op.station for op in before]}
    def apply():
        return workshop.apply_current_route(db,batch.id,batch.revision,target,ADMIN)
    before[0].assigned_to="alice"
    db.commit()
    with pytest.raises(HTTPException):
        apply()
    before[0].assigned_to=None
    before[0].completed_quantity=1
    db.commit()
    with pytest.raises(HTTPException):
        apply()
    before[0].completed_quantity=0
    db.commit()
    assert apply()["updated"]==1
    db.commit()
    assert [op.station for op in workshop.operations(db,p.id)]==target[p.id]
    assert not db.query(models.WorkshopSession).count()


def test_station_coverage_admin_only(db):
    from backend.routers.v2_config import station_coverage
    with pytest.raises(HTTPException):
        station_coverage(db, ALICE)
    with pytest.raises(HTTPException):
        station_coverage(db, {**ADMIN, "kiosk": True})
    db.add(models.Station(code="PVC_SAV", material="PVC", display_name="SAV", order_index=99))
    db.query(models.User).filter_by(username="bob").one().is_active=False
    db.commit()
    assert station_coverage(db, ADMIN)["PVC"] == [{"username":"alice", "lead":False, "missing":["SAV"]}]
    assert len(db.query(models.User).filter_by(username="alice").one().stations)==2

