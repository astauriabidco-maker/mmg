import test from 'node:test';
import assert from 'node:assert/strict';
import { workshopOverview, productionSummary } from '../src/utils/workshopOverview.js';
import { dueInDays, operationSignals, orderSignals, sortByAttention, stationSignals, workshopDay } from '../src/utils/workshopSignals.js';

const makeOrder = (id, status, due_date, task = {}) => ({ id, reference: `SYN-${id}`, status, due_date,
    positions: [{ reference: 'P-SYN', quantity: 5, operations: [{ id: id * 10, station: 'PVC_DEBIT', station_name: 'Débit PVC', quantity: 5, completed_quantity: 2, status: 'PENDING', estimated_minutes: null, ...task }] }] });

test('chef : seuls les dossiers diffusés et ouverts comptent, échéance du jour non en retard', () => {
    const today = new Date(2026, 10, 27, 12);
    const result = workshopOverview([
        makeOrder(1, 'DRAFT', '2026-01-01'), makeOrder(2, 'DONE', '2026-01-01'),
        makeOrder(3, 'IN_PROGRESS', '2026-11-26T00:00:00Z', { status: 'ISSUE' }),
        makeOrder(4, 'TO_ASSIGN', '2026-11-27T00:00:00Z'), makeOrder(5, 'TO_ASSIGN', null),
    ], today);
    assert.deepEqual(result.late.map(order => order.id), [3]);
    assert.equal(result.operations.length, 3);
    assert.equal(result.blocked.length, 1);
    assert.equal(result.stations[0].remaining, 9); // Positions at this station, not a global piece total.
    assert.equal(result.stations[0].hasEstimate, false);
});

test('machines, blocages et présence humaine sont séparés ; estimation manquante explicite', () => {
    const result = workshopOverview([
        makeOrder(1, 'IN_PROGRESS', null, { status: 'IN_PROGRESS', machine_running: true, machine_name: 'SYN-01', estimated_minutes: 20 }),
        makeOrder(2, 'IN_PROGRESS', null, { status: 'IN_PROGRESS', available_quantity: 3 }),
        makeOrder(3, 'TO_ASSIGN', null, { available_quantity: 0, timer_monitors: [{ due_at: '2020-01-01T00:00:00Z' }] }),
    ]);
    assert.equal(result.machines.length, 1);
    assert.equal(result.stations[0].running, 1);
    assert.equal(result.stations[0].waiting, 1);
    assert.equal(result.stations[0].estimated, 20);
    assert.equal(result.stations[0].missingEstimates, 2);
    assert.equal(result.timerAlerts.length, 1);
});

test('rebuts cumulés distincts : seuls les bons réduisent le reste à produire', () => {
    assert.deepEqual(productionSummary({ quantity: 5, completed_quantity: 2, scrap_quantity: 4 }), { good: 2, scrap: 4, remaining: 3 });
    assert.deepEqual(productionSummary({ quantity: 5, completed_quantity: 5, scrap_quantity: 4 }), { good: 5, scrap: 4, remaining: 0 });
});


test('deux opérateurs en alerte sur la même opération comptent deux chronomètres', () => {
    const result = workshopOverview([makeOrder(1, 'IN_PROGRESS', null, { timer_monitors: [
        { kind: 'operator', username: 'a-synthetique', due_at: '2020-01-01T00:00:00Z' },
        { kind: 'operator', username: 'b-synthetique', due_at: '2020-01-01T00:00:00Z' },
    ] })]);
    assert.equal(result.timerAlerts.length, 2);
});

test('échéance au jour de Paris, échéance invalide ignorée et dossier terminé toujours bleu', () => {
    const day = workshopDay(new Date('2026-07-20T22:05:00Z'));
    assert.equal(dueInDays('2026-07-21T00:00:00Z', day), 0);
    assert.equal(dueInDays('2026-07-20', day), -1);
    assert.equal(dueInDays('2026-07-22', day), 1);
    assert.equal(dueInDays('2026-02-30', day), null);
    assert.equal(dueInDays(null, day), null);

    const high = { ...makeOrder(1, 'IN_PROGRESS', '2026-07-20'), priority: 100 };
    assert.deepEqual(orderSignals(high, day).map(({ key, tone }) => [key, tone]), [
        ['running', 'info'], ['late', 'critical'], ['priority', 'priority'],
    ]);
    assert.deepEqual(orderSignals({ ...high, status: 'DONE' }, day).map(({ key, tone }) => [key, tone]), [['done', 'complete']]);
    assert.deepEqual(orderSignals({ ...high, status: 'DRAFT' }, day).map(({ key }) => key), ['draft']);
});

test('tri de la file : blocage, retard, échéance du jour, priorité, puis historique', () => {
    const day = workshopDay(new Date('2026-11-27T12:00:00Z'));
    const tasks = [
        { id: 'done', status: 'COMPLETED', due_date: '2026-11-20', priority: 100 },
        { id: 'urgent', status: 'PENDING', priority: 100, available_quantity: 1 },
        { id: 'today', status: 'PENDING', due_date: '2026-11-27' },
        { id: 'late', status: 'READY', due_date: '2026-11-26' },
        { id: 'blocked', status: 'ISSUE', available_quantity: 0 },
    ];
    assert.deepEqual(sortByAttention(tasks, task => operationSignals(task, task, day), day).map(task => task.id),
        ['blocked', 'late', 'today', 'urgent', 'done']);
    assert.equal(operationSignals({ status: 'PENDING', available_quantity: null }, undefined, day)[0].key, 'waiting');
    assert.equal(operationSignals({ status: 'PENDING', available_quantity: 0 }, undefined, day)[0].key, 'upstream');
    assert.equal(operationSignals({ status: 'IN_PROGRESS', machine_running: true }, undefined, day)[0].key, 'machine');
});

test('postes configurés sans travail, attente amont, file à affecter et dépassement observé', () => {
    const stations = [
        { code: 'VIDE', display_name: 'Vide' }, { code: 'COUPE', display_name: 'Coupe' },
        { code: 'AMONT', display_name: 'Attente' }, { code: 'ATTRIBUTION', display_name: 'Attribution' },
        { code: 'MACHINE', display_name: 'Machine' },
    ];
    const day = new Date('2026-11-27T12:00:00Z');
    const late = makeOrder(1, 'IN_PROGRESS', '2026-11-26', { station: 'COUPE', status: 'IN_PROGRESS', active_seconds: 1500, estimated_minutes: 20 });
    late.positions.push(makeOrder(1, 'IN_PROGRESS', '2026-11-26', { id: 11, station: 'COUPE', available_quantity: 3 }).positions[0]);
    const result = workshopOverview([
        late,
        makeOrder(2, 'ASSIGNED', null, { station: 'AMONT', available_quantity: 0 }),
        makeOrder(3, 'ASSIGNED', null, { station: 'ATTRIBUTION', available_quantity: 3 }),
        makeOrder(4, 'IN_PROGRESS', null, { station: 'MACHINE', status: 'IN_PROGRESS', machine_running: true, active_seconds: 3000 }),
        makeOrder(5, 'DONE', '2026-11-26', { station: 'VIDE', status: 'DONE', active_seconds: 1500, estimated_minutes: 20 }),
    ], day, stations);
    const byCode = Object.fromEntries(result.stations.map(station => [station.code, station]));
    assert.equal(result.stations[0].code, 'COUPE');
    assert.equal(byCode.COUPE.lateOrders, 1);
    assert.equal(byCode.COUPE.overEstimate, 1);
    assert.equal(byCode.COUPE.next.order.id, 1);
    assert.deepEqual(stationSignals(byCode.VIDE).map(x => x.key), ['idle']);
    assert.deepEqual(stationSignals(byCode.AMONT).map(x => x.key), ['upstream']);
    assert.deepEqual(stationSignals(byCode.ATTRIBUTION).map(x => x.key), ['assign']);
    assert.deepEqual(stationSignals(byCode.MACHINE).map(x => x.key), ['machine']);
});
