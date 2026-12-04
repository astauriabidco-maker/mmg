import test from 'node:test';
import assert from 'node:assert/strict';
import { operationSignals, orderSignals, urgencyClass, workshopDay } from '../src/utils/workshopSignals.js';
const day = workshopDay(new Date('2026-12-04T12:00:00Z'));
const task = { status: 'PENDING', priority: 100, quantity: 10, completed_quantity: 2, available_quantity: 8, due_date: '2026-12-05' };

test('urgence orange, puis risque rouge selon échéance et avancement', () => {
    assert.match(urgencyClass(operationSignals(task, task, day)), /orange/);
    const due = { ...task, due_date: '2026-12-04' };
    assert.ok(operationSignals(due, due, day).some(s => s.key === 'risk'));
    assert.match(urgencyClass(operationSignals(due, due, day)), /red/);
    const advanced = { ...due, completed_quantity: 5 };
    assert.ok(!operationSignals(advanced, advanced, day).some(s => s.key === 'risk'));
    assert.match(urgencyClass(operationSignals(advanced, advanced, day)), /orange/);
});
test('retard rouge, terminé sans alerte, données inconnues sans faux risque', () => {
    for (const due_date of [null, 'date-invalide']) {
        const row = { ...task, due_date };
        assert.ok(!operationSignals(row, row, day).some(s => s.key === 'risk'));
    }
    const late = { ...task, due_date: '2026-12-03' };
    assert.match(urgencyClass(operationSignals(late, late, day)), /red/);
    const done = { ...late, status: 'DONE' };
    assert.deepEqual(operationSignals(done, done, day).map(s => s.key), ['done']);
});
test('le risque est identique au bureau et au poste', () => {
    const order = { status: 'IN_PROGRESS', priority: 100, due_date: '2026-12-04', positions: [{ operations: [task] }] };
    assert.ok(orderSignals(order, day).some(s => s.key === 'risk'));
});
