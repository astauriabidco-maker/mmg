import pytest
from fastapi import HTTPException
from test_workshop_execution import ADMIN, ALICE, db, workshop, models, released, assign, action


def setup_order(db, start=False):
    data=released(db)
    p=data["positions"][0]
    task=p["operations"][0]
    assign(db,task,participant_usernames=["bob"])
    if start:
        action(db,task,"start","route-start")
    for idx,code in [(1,"PVC_PREPARATION"),(15,"PVC_RENFORT"),(99,"PVC_SAV")]:
        db.add(models.Station(code=code,material="PVC",display_name=code,order_index=idx))
    db.commit()
    return data["id"],p["id"],task["id"]


def view(db, oid):
    result=workshop.get_workshop_order(db,oid,ADMIN,bureau=True)
    return result["revision"],result["positions"][0]


@pytest.mark.parametrize("start",[False,True])
def test_keep_assignment_and_frozen_prefix(db,start):
    oid,pid,tid=setup_order(db,start)
    revision,p=view(db,oid)
    target=["PVC_DEBIT","PVC_RENFORT","PVC_SOUDURE"]
    if not start:
        target.insert(0,"PVC_PREPARATION")
    assert p["route_candidate"],p["route_reason"]
    assert p["route_target"]==target
    assert p["route_frozen"]==int(start)
    original=db.get(models.Planning,tid)
    before=(original.status,original.assigned_to,[m.user_id for m in original.workshop_members])
    with pytest.raises(HTTPException):
        workshop.apply_current_route(db,oid,revision,{pid:target},ADMIN,{pid:"invalid"})
    workshop.apply_current_route(db,oid,revision,{pid:target},ADMIN,{pid:p["route_confirmation"]})
    db.commit()
    tasks=workshop.operations(db,pid)
    assert [t.station for t in tasks]==target
    kept=tasks[int(not start)]
    assert kept.id==tid and (kept.status,kept.assigned_to,[m.user_id for m in kept.workshop_members])==before
    assert db.query(models.WorkshopSession).count()==int(start)
    assert not view(db,oid)[1]["route_candidate"]
    assert workshop.available_quantity(db,kept)==(3 if start else 0)


def test_protected_positions(db):
    oid,pid,tid=setup_order(db)
    task=db.get(models.Planning,tid)
    station=db.query(models.Station).filter_by(code="PVC_DEBIT").one()
    station.archived_at=workshop.utcnow()
    db.commit()
    assert not view(db,oid)[1]["route_candidate"]
    station.archived_at=None
    task.status=models.PlanningStatus.ISSUE
    db.commit()
    assert not view(db,oid)[1]["route_candidate"]
    for t in workshop.operations(db,pid):
        t.status=models.PlanningStatus.DONE
        t.completed_quantity=3
    db.commit()
    assert not view(db,oid)[1]["route_candidate"]


def test_replace_pending_only_and_recheck_assignment(db):
    oid,pid,tid=setup_order(db,True)
    old=db.query(models.Station).filter_by(code="PVC_SOUDURE").one()
    old.archived_at=workshop.utcnow()
    db.add(models.Station(code="PVC_SOUDURE_BAVURE",display_name="Soudure / Bavure",material="PVC",order_index=20))
    db.commit()
    rev,p=view(db,oid)
    assert p["route_target"]==["PVC_DEBIT","PVC_RENFORT","PVC_SOUDURE_BAVURE"]
    first=db.get(models.Planning,tid)
    last=workshop.operations(db,pid)[1]
    last.assigned_to="alice"
    db.commit()
    with pytest.raises(HTTPException):
        workshop.apply_current_route(db,oid,rev,{pid:p["route_target"]},ADMIN,{pid:p["route_confirmation"]})
    assert not view(db,oid)[1]["route_candidate"]
    last.assigned_to=None
    db.commit()
    workshop.apply_current_route(db,oid,rev,{pid:p["route_target"]},ADMIN,{pid:p["route_confirmation"]})
    db.commit()
    assert [t.station for t in workshop.operations(db,pid)]==p["route_target"]
    assert db.query(models.WorkshopSession).filter_by(active_task_id=tid).one()
    assert first.workshop_sequence==0 and first.assigned_to=="alice"

