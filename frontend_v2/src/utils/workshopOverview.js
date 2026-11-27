const closed = status => ['DONE', 'COMPLETED', 'CANCELLED'].includes(status);
const todayKey = now => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

export function workshopOverview(orders, now = new Date()) {
    const live = orders.filter(order => !closed(order.status) && order.status !== 'DRAFT');
    const operations = live.flatMap(order => (order.positions || []).flatMap(position =>
        (position.operations || []).filter(task => !closed(task.status)).map(task => ({ ...task, order, position }))));
    const late = live.filter(order => order.due_date && !Number.isNaN(Date.parse(order.due_date)) && order.due_date.slice(0, 10) < todayKey(now))
        .sort((a, b) => a.due_date.localeCompare(b.due_date));
    const blocked = operations.filter(task => ['ISSUE', 'BLOCKED'].includes(task.status));
    const machines = operations.filter(task => task.machine_running);
    const stations = [...new Set(operations.map(task => task.station))].map(code => {
        const tasks = operations.filter(task => task.station === code);
        return { code, label: tasks[0].station_name || code, count: tasks.length,
            blocked: tasks.filter(task => ['ISSUE', 'BLOCKED'].includes(task.status)).length,
            waiting: tasks.filter(task => Number(task.available_quantity) === 0 && !['ISSUE', 'BLOCKED'].includes(task.status)).length,
            running: tasks.filter(task => task.status === 'IN_PROGRESS' && !task.machine_running).length,
            remaining: tasks.reduce((n, task) => n + Math.max(0, Number(task.quantity ?? task.position.quantity) - Number(task.completed_quantity || 0)), 0),
            estimated: tasks.filter(task => task.estimated_minutes != null).reduce((n, task) => n + Number(task.estimated_minutes), 0),
            hasEstimate: tasks.some(task => task.estimated_minutes != null),
            missingEstimates: tasks.filter(task => task.estimated_minutes == null).length,
        };
    }).sort((a, b) => b.blocked - a.blocked || b.count - a.count || a.label.localeCompare(b.label));
    const timerAlerts = operations.flatMap(task => (task.timer_monitors || []).filter(timer => Date.parse(timer.due_at) <= now.getTime()).map(timer => ({ task, timer })));
    return { live, operations, late, blocked, machines, stations, timerAlerts };
}

export function productionSummary(task) {
    const good = Number(task.completed_quantity || 0);
    return { good, scrap: Number(task.scrap_quantity || 0), remaining: Math.max(0, Number(task.quantity || 0) - good) };
}
