from test_workshop_execution import db, ADMIN, ALICE, create, workshop, models
from backend.services.station_retirement import retire, REPLACEMENTS
from backend.seed_stations import DEFAULT_STATIONS
from fastapi import HTTPException
import pytest


def test_retire_six(db):
    for code, name, mat, idx in DEFAULT_STATIONS:
        if code not in REPLACEMENTS:
            continue
        s=db.query(models.Station).filter_by(code=code).first()
        if s:
            s.display_name=name
        else:
            db.add(models.Station(code=code,display_name=name,material=mat,order_index=idx))
    for code in set(REPLACEMENTS.values()):
        db.add(models.Station(code=code,display_name=code,material=code.split('_')[0],order_index=25))
    db.commit()
    with pytest.raises(HTTPException):
        retire(db, ['PVC_DEBIT'], 'bureau')
    retire(db, list(REPLACEMENTS), 'bureau')
    db.commit()
    assert db.query(models.Station).filter(models.Station.archived_at.isnot(None)).count()==6
    assert 'PVC_SOUDURE' not in [t['station'] for t in create(db)['positions'][0]['operations']]


def test_preview_and_apply(db):
    result=create(db)
    batch=db.get(models.WorkshopBatch,result['id'])
    batch.status="TO_ASSIGN"
    p=batch.positions[0]
    db.add(models.Station(code="PVC_PREPARATION", material="PVC", display_name="Préparation",order_index=1))
    db.add(models.Station(code="PVC_SAV", material="PVC", display_name="SAV",order_index=60))
    db.query(models.Station).filter_by(code="PVC_SOUDURE").one().archived_at=workshop.utcnow()
    db.commit()
    target={p.id:["PVC_PREPARATION","PVC_DEBIT"]}
    with pytest.raises(HTTPException):
        workshop.apply_current_route(db,batch.id,batch.revision,target,ALICE)
    with pytest.raises(HTTPException):
        workshop.apply_current_route(db,batch.id,batch.revision,target,{**ADMIN,"kiosk":True})
    first=workshop.operations(db,p.id)[0]
    first.assigned_to="alice"
    db.commit()
    with pytest.raises(HTTPException):
        workshop.apply_current_route(db,batch.id,batch.revision,target,ADMIN)
    first.assigned_to=None
    db.commit()
    with pytest.raises(HTTPException):
        workshop.apply_current_route(db,batch.id,batch.revision-1,target,ADMIN)
    db.rollback()
    assert workshop.apply_current_route(db,batch.id,batch.revision,target,ADMIN)["updated"]==1
    db.commit()
    steps=workshop.operations(db,p.id)
    assert [s.station for s in steps]==target[p.id] and steps[1].id==first.id
    assert db.query(models.WorkshopEvent).filter_by(action="bureau-route").count()==1
    assert all(t.completed_quantity==0 for t in steps)


@pytest.mark.parametrize('mat,role,name', [('PVC','WORKSHOP_PVC_PLIAGE_LEAD','alice'), ('ALU','WORKSHOP_ALU_LEAD','alu')])
def test_preparation_from_office_to_operator(db,mat,role,name):
    from test_workshop_execution import payload, released
    station=models.Station(code=mat+'_PREPARATION',display_name='Préparation',material=mat,order_index=1)
    db.add_all([station,models.Station(code=mat+'_SAV',display_name='SAV',material=mat,order_index=70),
                models.User(username='lead',role=role,is_active=True)])
    operator=db.query(models.User).filter_by(username=name).one()
    operator.stations.append(station)
    db.commit()
    data=payload()
    data['positions'][0]['material']=mat
    released(db,data)
    leader={'sub':'lead'}
    order=workshop.list_orders(db,leader)[0]
    tasks=order['positions'][0]['operations']
    assert tasks[0]['station']==mat+'_PREPARATION'
    assert all(t['station']!=mat+'_SAV' for t in tasks)
    workshop.assign_task(db,tasks[0]['id'],{'assigned_to':name,'expected_revision':order['revision']},leader)
    db.commit()
    mine=workshop.list_tasks(db,{'sub':name})
    assert len(mine)==1 and mine[0]['station_name']=='Préparation' and not mine[0]['completed_quantity']
    assert not db.query(models.WorkshopSession).count()

