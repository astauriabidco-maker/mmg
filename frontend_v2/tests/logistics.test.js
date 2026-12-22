import test from 'node:test';
import assert from 'node:assert/strict';
import { routePayload, logisticsError, mergeLogisticsNotes } from '../src/utils/logistics.js';

test('route sends an explicit midnight datetime, not a bare date', () => {
    const payload = routePayload({ driver_name: ' Recipe ', planned_date: '2026-10-21', note_ids: [2] });
    assert.equal(payload.planned_date, '2026-10-21T00:00:00');
    assert.equal(payload.driver_name, 'Recipe');
});
test('missing required values and API validation remain readable', () => {
    assert.throws(() => routePayload({ driver_name: 'A', planned_date: '', note_ids: [] }));
    assert.equal(logisticsError({ response: { data: { detail: [{ msg: 'Date invalide' }] } } }), 'Date invalide');
});

test('selected vehicle and driver identifiers must travel together', () => {
    assert.throws(() => routePayload({driver_name:'Test',vehicle:'Test',planned_date:'2090-05-12',note_ids:[1],fleet_vehicle_id:2}));
    const p = routePayload({driver_name:' Test ',vehicle:'Fourgon',planned_date:'2090-05-12',note_ids:[1],fleet_vehicle_id:2,driver_user_id:3});
    assert.equal(p.fleet_vehicle_id,2); assert.equal(p.driver_user_id,3);
});

test('orphan returns remain visible alongside ready and routed notes without duplication', () => {
    const returned = {note_id:3,reference:'BL-003',status:'RETURNED',delivery_notes:'Colis endommagé'};
    const notes = mergeLogisticsNotes([{id:1,reference:'BL-001',status:'READY'}], [{id:8,reference:'TOUR-8',notes:[{id:2,reference:'BL-002',status:'ASSIGNED'}]}], [returned,{note_id:2,reference:'BL-002',status:'ASSIGNED'}]);
    assert.equal(notes.length,3); assert.equal(notes[2].status,'RETURNED'); assert.equal(notes[2].delivery_notes,'Colis endommagé'); assert.equal(notes[1].route.id,8);
});
