import pytest
from datetime import datetime
from backend import models as m
from backend.core import security
from backend.fleet_schema import Vehicle

def auth(role='ADMIN',username='dispatcher'):
 return {'Authorization':'Bearer '+security.create_access_token({'sub':username,'role':role})}
def seed(factory):
 with factory() as db:
  a=m.User(username='dispatcher',role='ADMIN',pin_hash='unused',is_active=True)
  d=m.User(username='driver_test',role='DRIVER',first_name='Conducteur',last_name='Fictif',pin_hash='synthetic-only',is_active=True,invitation_status='ACTIVE',pin_must_change=False,access_mode='PIN')
  other=m.User(username='other_test',role='DRIVER',pin_hash='synthetic-only',is_active=True,invitation_status='ACTIVE',pin_must_change=False,access_mode='PIN')
  res=m.PlanningResource(code='TEST-VEHICLE',name='Fourgon test',resource_type='VEHICLE',status='ACTIVE',is_active=True)
  db.add_all([a,d,other,res]);db.flush()
  v=Vehicle(resource_id=res.id,plate='ZZ001TEST',status='available',data={'name':'Fourgon test','insurance':'2099-12-31','drivers':[d.id],'km':12000,'fuel':80})
  n=m.DeliveryNote(reference='BL-TEST-1',client_name='Client fictif',status='READY',delivery_address='Adresse fictive',contact_phone='0100000000')
  db.add_all([v,n]);db.commit();return v.id,d.id,other.id,n.id,res.id
def payload(v,d,n,day='2090-05-12'):
 return dict(driver_name='forged',vehicle='forged',fleet_vehicle_id=v,driver_user_id=d,planned_date=day+'T00:00:00',note_ids=[n])
def test_options_and_real_route(isolated_client):
 c,f=isolated_client;v,d,_,n,_=seed(f)
 p=c.get('/v2/logistics/dispatch-options?planned_date=2090-05-12',headers=auth());assert p.status_code==200,p.text
 option=p.json()['vehicles'][0];assert option['available'] and option['drivers'][0]['id']==d
 created=c.post('/v2/logistics/routes',json=payload(v,d,n),headers=auth());assert created.status_code==200,created.text
 assert created.json()['vehicle']=='Fourgon test · ZZ001TEST';assert created.json()['driver_name']=='Conducteur Fictif · driver_test'
 assert not c.get('/v2/logistics/dispatch-options?planned_date=2090-05-12',headers=auth()).json()['vehicles'][0]['available']
 assert c.get('/v2/logistics/dispatch-options?planned_date=2090-05-13',headers=auth()).json()['vehicles'][0]['available']
def test_unauthorized_driver_and_partial_ids(isolated_client):
 c,f=isolated_client;v,d,other,n,_=seed(f)
 assert c.post('/v2/logistics/routes',json=payload(v,other,n),headers=auth()).status_code==422
 p=payload(v,d,n);p.pop('driver_user_id');assert c.post('/v2/logistics/routes',json=p,headers=auth()).status_code==422
 with f() as db:assert db.query(m.DeliveryRoute).count()==0 and db.get(m.DeliveryNote,n).status=='READY'
@pytest.mark.parametrize('kind',['maintenance','insurance','resource','absence','driver_pin'])
def test_unavailability(isolated_client,kind):
 c,f=isolated_client;v,d,_,n,res=seed(f)
 with f() as db:
  vehicle=db.get(Vehicle,v)
  if kind=='maintenance':vehicle.status='maintenance'
  if kind=='insurance':vehicle.data={**vehicle.data,'insurance':'2089-12-31'}
  if kind=='resource':db.get(m.PlanningResource,res).is_active=False
  if kind=='absence':db.add(m.PlanningResourceUnavailability(resource_id=res,start_at=datetime(2090,5,12,12),end_at=datetime(2090,5,12,13),reason='Test',created_by='dispatcher'))
  if kind=='driver_pin':db.get(m.User,d).pin_must_change=True
  db.commit()
 response=c.post('/v2/logistics/routes',json=payload(v,d,n),headers=auth());assert response.status_code in (409,422),response.text
@pytest.mark.parametrize('status,day',[('PLANNED','2090-05-12'),('IN_TRANSIT','2089-01-01')])
def test_driver_conflict_across_vehicles(isolated_client,status,day):
 c,f=isolated_client;v,d,_,n,_=seed(f)
 with f() as db:
  db.add(m.DeliveryRoute(reference='TOUR-EXISTANTE',vehicle='Autre véhicule',driver_name='Conducteur Fictif · driver_test',planned_date=datetime.fromisoformat(day),status=status));db.commit()
 assert c.post('/v2/logistics/routes',json=payload(v,d,n),headers=auth()).status_code==409
@pytest.mark.parametrize('role',['SALES','OPERATOR','DRIVER','SUPER_ADMIN'])
def test_options_permissions_preserved(isolated_client,role):
 c,f=isolated_client;seed(f)
 with f() as db:db.add(m.User(username='test_role',role=role,pin_hash='unused',is_active=True));db.commit()
 assert c.get('/v2/logistics/dispatch-options?planned_date=2090-05-12',headers=auth(role,'test_role')).status_code==403

def test_legacy_route_and_completed_conflicts(isolated_client):
 c,f=isolated_client;v,d,_,n,_=seed(f)
 with f() as db:db.add(m.DeliveryRoute(reference='OLD',driver_name='Conducteur Fictif',vehicle='Fourgon test',planned_date=datetime(2090,5,12),status='COMPLETED'));db.commit()
 p=payload(v,d,n);p.pop('fleet_vehicle_id');p.pop('driver_user_id');p.update(driver_name='Ancien chauffeur',vehicle='Ancien véhicule')
 assert c.post('/v2/logistics/routes',json=p,headers=auth()).status_code==200
 with f() as db:assert db.query(m.DeliveryRoute).filter_by(reference='OLD').one().vehicle=='Fourgon test'

def test_route_lifecycle_and_current_availability(isolated_client):
 c,f=isolated_client;v,d,_,n,_=seed(f)
 assert c.get('/v2/logistics/dispatch-options?planned_date=2090-05-12',headers=auth()).json()['vehicles'][0]['available']
 with f() as db:db.get(Vehicle,v).status='maintenance';db.commit()
 assert c.post('/v2/logistics/routes',json=payload(v,d,n),headers=auth()).status_code==409
 with f() as db:db.get(Vehicle,v).status='available';db.commit()
 created=c.post('/v2/logistics/routes',json=payload(v,d,n),headers=auth());assert created.status_code==200
 route_id=created.json()['id']
 from backend.services import workshop_dispatch_auto as auto
 from unittest.mock import patch
 assert c.post(f'/v2/logistics/routes/{route_id}/start',headers=auth()).status_code==409
 with f() as db:
  r=db.get(m.DeliveryRoute,route_id)
  assert auto.job(db,r).assignee_id==d
  with patch.object(auto,'today',return_value=r.planned_date.date()):
   auto.depart(db,r,db.get(Vehicle,v),db.get(m.User,d))
  db.commit()
  assert auto.job(db,r).status=='IN_PROGRESS'
  auto.returned(db,r.id)
  db.commit()
  assert auto.job(db,r).status=='COMPLETED'
 assert c.post(f'/v2/logistics/routes/{route_id}/start',headers=auth()).status_code==409
 assert c.post(f'/v2/logistics/notes/{n}/deliver',headers=auth()).status_code==200
 with f() as db:assert db.get(m.DeliveryRoute,route_id).status=='COMPLETED'

def test_renamed_vehicle_and_driver_still_conflict(isolated_client):
 from backend.fleet_schema import Change
 c,f=isolated_client;v,d,_,n,_=seed(f)
 with f() as db:
  db.add(Change(vehicle_id=v,actor='dispatcher',at=datetime(2089,1,1),snapshot={'name':'Fourgon ancien','plate':'OLD001'}))
  db.add(m.DeliveryRoute(reference='HISTORIQUE',vehicle='Fourgon ancien · OLD001',driver_name='Ancien nom · driver_test',planned_date=datetime(2090,5,12),status='PLANNED'));db.commit()
 option=c.get('/v2/logistics/dispatch-options?planned_date=2090-05-12',headers=auth()).json()['vehicles'][0]
 assert not option['available'] and not option['drivers'][0]['available']

def test_orphan_return_queue_keeps_details(isolated_client):
 c,f=isolated_client;v,d,_,n,_=seed(f)
 with f() as db:
  note=db.get(m.DeliveryNote,n);note.status='RETURNED';note.delivery_notes='Colis endommagé fictif';db.commit()
 response=c.get('/v2/logistics/queue',headers=auth());assert response.status_code==200
 item=next(x for x in response.json()['items'] if x['note_id']==n)
 assert item['route_id'] is None and item['status']=='RETURNED' and item['delivery_notes']=='Colis endommagé fictif'


def test_slots_and_reschedule(isolated_client):
 c,f=isolated_client;v,d,_,n,_=seed(f)
 def create(a,b,bl):
  return c.post('/v2/logistics/routes',headers=auth(),json=dict(payload(v,d,bl),start_minute=a,end_minute=b))
 assert create(720,720,n).status_code==422
 assert create(720,None,n).status_code==422
 first=create(480,720,n)
 assert first.status_code==200,first.text
 with f() as db:
  note=m.DeliveryNote(reference="BL-TEST-2",client_name="Client fictif",delivery_address="Adresse",status="READY")
  db.add(note);db.commit();n2=note.id
 assert create(719,900,n2).status_code==409
 second=create(720,900,n2)
 assert second.status_code==200,second.text
 url=f"/v2/logistics/routes/{second.json()['id']}/reschedule"
 p=dict(payload(v,d,n2),start_minute=840,end_minute=930)
 assert c.post(url,json={**p,'start_minute':600},headers=auth()).status_code==409
 assert c.post(url,json=p,headers=auth()).status_code==200
 assert c.post(url,json=p,headers=auth()).status_code==409
 with f() as db:
  db.get(Vehicle,v).status='maintenance';db.commit()
 assert c.post(f"/v2/logistics/routes/{first.json()['id']}/start",headers=auth()).status_code==409
