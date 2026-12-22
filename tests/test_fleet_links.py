from datetime import datetime
import pytest
from fastapi.testclient import TestClient
from backend.database import get_db
from backend import models as m
from backend.core import security
from test_fleet import setup, vehicle, auth


@pytest.mark.parametrize('kind', ['activity','invoice'])
def test_sources(kind):
    app,_=setup()
    with TestClient(app) as c:
        header={'Authorization':'Bearer '+security.create_access_token(dict(
            role='ADMIN',sub='Bureau',permissions=['SALES_EDIT','purchases.invoice.manage','PROD_EDIT']))}
        for plate in ('XX-01','XX-02'):
            assert c.post('/fleet/vehicles',json={**vehicle,'plate':plate,'name':plate},headers=header).is_success
        gen=app.dependency_overrides[get_db]()
        db=next(gen)
        now=datetime(2026,12,10)
        for id in (1,2):
            db.add(m.WorkshopInternalActivity(id=id,category='vehicles' if id==1 else 'handling',
                status='COMPLETED',assignee_id=1,activity_type='repair',title='Test',instructions='',
                created_at=now,completed_at=now,revision=1,elapsed_ms=4500000))
            db.add(m.SupplierInvoice(id=id,reference=f'TEST-{id}',issue_date=now,total_amount=33.20,
                supplier='Démo',status='PAID' if id==1 else 'CANCELLED'))
        db.commit()
        path='/fleet/office/1/sources/'+kind
        month={'month':'2026-12-01'}
        body={**month,'source_id':1}
        assert c.get(path,params=month,headers=auth('OPERATOR')).status_code==403
        assert c.post(path,json={**body,'source_id':2},headers=header).status_code==409
        assert c.post(path,json=body,headers=header).is_success
        assert c.post(path.replace('/1/', '/2/'),json=body,headers=header).status_code==409
        rows=c.get(path,params=month,headers=header).json()
        assert len(rows)==1 and rows[0]['linked']
        if kind=='invoice':
            assert rows[0]['amount_cents']==3320
            db.get(m.SupplierInvoice,1).status='CANCELLED'
            db.commit()
            assert c.get(path,params=month,headers=header).json()==[]
            assert db.query(m.SupplierPayment).count()==0
        else:
            assert rows[0]['elapsed_ms']==4500000
        gen.close()

def test_entries_and_document():
    app,_=setup()
    h={'Authorization':'Bearer '+security.create_access_token(dict(
        role='ADMIN',sub='Bureau',permissions=['SALES_EDIT','purchases.invoice.manage']))}
    with TestClient(app) as c:
        assert c.post('/fleet/vehicles',json=vehicle,headers=h).is_success
        url='/fleet/office/1/entries'
        data=dict(day='2024-01-12',planned=True,kind='Entretien',title='Pneus',vendor='Démo',
            request_id='e932b4e5-9bb4-46da-89cd-e6c20f04cf7e',cents=2000)
        assert c.post(url,json=data,headers=h).is_success
        assert c.post(url,json=data,headers=h).status_code==409
        done=dict(day='2024-01-13',km=120)
        assert c.post(url+'/1/complete',json=done,headers=h).is_success
        assert c.post(url+'/1/complete',json=done,headers=h).status_code==409
        data.update(planned=False,reference='Ticket A',request_id='e932b4e5-9bb4-46da-89cd-e6c20f04cf7f')
        assert c.post(url,json=data,headers=h).is_success
        data.update(request_id='e932b4e5-9bb4-46da-89cd-e6c20f04cf71')
        assert c.post(url,json=data,headers=h).status_code==409
        assert c.post(url+'/2/receipt',content=b'demo',headers=h).status_code==422
        assert c.post(url+'/2/receipt',content=b'%PDF-1.7 demo',headers=h).is_success
        assert c.get(url+'/2/receipt',headers=h).content==b'%PDF-1.7 demo'
        assert c.get(url+'/2/receipt',headers=auth('OPERATOR')).status_code==403
        rows=c.get(url,params={'month':'2024-01-01'},headers=h).json()
        assert rows[0]['has_file'] and rows[0]['state']=='EXPENSE' and rows[1]['state']=='DONE'

