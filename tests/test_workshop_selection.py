"""Transactional selection of discrete workshop tasks on a synthetic batch."""
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend import models as m
from backend.core.security import get_current_user, get_pvc_dispatch_user, get_workshop_operator_user
from backend.database import get_db
from backend.routers.v2_workshop import router
from backend.services import workshop_execution as service
from test_workshop_execution import ADMIN, ALICE, db, multi_order  # noqa: F401


def ids(order):
    return [task['id'] for p in order['positions'] for task in p['operations']]


def test_preview_then_assign_exact_selection(db):
    order = multi_order(db)
    tasks = ids(order)
    selected = [tasks[0], tasks[-1]]
    body = dict(material='PVC', assigned_to='alice', expected_revision=order['revision'], task_ids=selected)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    actor = ADMIN
    for dependency in (get_current_user, get_pvc_dispatch_user, get_workshop_operator_user):
        app.dependency_overrides[dependency] = lambda: actor
    url = f"/v2/workshop/orders/{order['id']}"
    with TestClient(app) as client:
        for bad in ([], [True], [tasks[0],tasks[0]]):
            assert client.patch(url+'/assign-selection', json={**body,'task_ids':bad}).status_code == 422
        preview = client.post(url+'/selection-preview', json=body)
        assert preview.status_code == 200, preview.text
        assert set(preview.json()['free_task_ids']) == set(selected)
        assert not any(db.get(m.Planning,k).assigned_to for k in tasks)
        actor = ALICE
        assert client.patch(url+'/assign-selection', json=body).status_code == 403
        actor = ADMIN
        result = client.patch(url+'/assign-selection', json=body)
        assert result.status_code == 200, result.text
        assert result.json()['revision'] == body['expected_revision'] + 1
        assert client.patch(url+'/assign-selection', json=body).status_code == 409
        assert [db.get(m.Planning,k).assigned_to for k in tasks] == ['alice',None,None,'alice']
        assert not db.query(m.WorkshopSession).count()


@pytest.mark.parametrize('case',['foreign','held','taken','blocked','mixed','ineligible','team'])
def test_reject_whole_selection(db,case):
    order = multi_order(db,mixed=case=='mixed')
    selected = ids(order)
    last = db.get(m.Planning,selected[-1])
    batch = db.get(m.WorkshopBatch,order['id'])
    if case=='foreign':
        selected.append(987654321)
    if case=='held':
        batch.bureau_review = {'review':{'positions':[{'reference':last.order.position_reference,
                                                        'technical_hold':{'reasons':['Test']}}]}}
    if case=='taken':
        last.assigned_to = 'bob'
    if case=='blocked':
        last.status = 'ISSUE'
    if case=='team':
        last.team = 'EQUIPE-A'
    if case=='ineligible':
        person = db.query(m.User).filter_by(username='alice').one()
        person.stations = [s for s in person.stations if s.code == 'PVC_DEBIT']
    db.commit()
    with pytest.raises(HTTPException):
        service.assign_order(db,order['id'],'alice',order['revision'],'PVC',ADMIN,task_ids=selected)
    assert batch.revision == order['revision']
    assert all(not db.get(m.Planning,k).assigned_to for k in selected[:-1])
    assert last.assigned_to == ('bob' if case=='taken' else None)
