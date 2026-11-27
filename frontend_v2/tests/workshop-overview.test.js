import test from 'node:test';
import assert from 'node:assert/strict';
import { workshopOverview, productionSummary } from '../src/utils/workshopOverview.js';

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
