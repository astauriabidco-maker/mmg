from types import SimpleNamespace as Row
from backend.services.workshop_execution import configured_route, historical_station


def test_route_changes_are_visible_without_modifying_history():
    p = Row(material='PVC', position_type='FABRICATION')
    steps = [Row(station='PVC_DEBIT'), Row(station='PVC_SOUDURE')]
    stations = {key: Row(code=key, display_name=key, material=key.split('_')[0])
                for key in ['PVC_PREPARATION', 'ALU_DEBIT', 'PVC_DEBIT']}
    snapshot = {'stations': stations}
    result = configured_route(snapshot, p, steps)
    assert result['route_changed']
    assert [s['code'] for s in result['configured_route']] == ['PVC_PREPARATION', 'PVC_DEBIT']
    assert steps[1].station == 'PVC_SOUDURE'
    assert historical_station(steps[1].station) == 'Soudure'
    assert not configured_route(snapshot, p, [Row(station='PVC_PREPARATION'), steps[0]])['route_changed']
    p.position_type = 'ACCESSORY'
    assert not configured_route(snapshot, p, steps)


def test_optional_sav_and_preview():
    from backend.services.workshop_execution import route_candidate, is_optional_sav
    p = Row(material='ALU', position_type='FABRICATION')
    t = Row(id=7, station='ALU_DEBIT', status='PENDING', completed_quantity=0,
            assigned_to=None, team=None, workshop_members=[])
    snap = dict(stations={key:Row(code=key, display_name=key, material='ALU')
                         for key in ['ALU_DEBIT','ALU_SAV']},
                sessions={}, machine_cycles={}, active_lots={}, lot_times={}, worked_ids=set())
    assert is_optional_sav('PVC_SAV') and not is_optional_sav('PVC_PREPARATION')
    assert not configured_route(snap,p,[t])['route_changed']
    assert configured_route(snap,p,[t])['configured_route'][1]['optional']
    assert route_candidate(snap,[t])
    for key in ('sessions','machine_cycles','active_lots','lot_times'):
        assert not route_candidate({**snap,key:{7:[1]}},[t])
    assert not route_candidate({**snap,'worked_ids':{7}},[t])
    t.assigned_to='demo'
    assert not route_candidate(snap,[t])

