import {
    attentionRank, dueInDays, isBlocked, isClosed, isOverEstimate, isPriority, isRunning,
    operationCanStart, operationSignals, sortByAttention, stationSignals, waitsForUpstream, workshopDay,
} from './workshopSignals.js';

export function workshopOverview(orders, now = new Date(), configuredStations = []) {
    const day = workshopDay(now);
    const live = orders.filter(order => !isClosed(order.status) && order.status !== 'DRAFT');
    const operations = live.flatMap(order => (order.positions || []).flatMap(position =>
        (position.operations || []).filter(task => !isClosed(task.status)).map(task => ({ ...task, order, position }))));
    const late = live.filter(order => (dueInDays(order.due_date, day) ?? 0) < 0)
        .sort((a, b) => a.due_date.localeCompare(b.due_date));
    const blocked = operations.filter(task => isBlocked(task.status));
    const machines = operations.filter(task => task.machine_running);
    const stationQueues = new Map(configuredStations.map(s => [s.code, {
        code: s.code, label: s.display_name || s.code, tasks: [],
    }]));
    for (const task of operations) {
        if (!task.station) continue;
        if (!stationQueues.has(task.station)) {
            stationQueues.set(task.station, { code: task.station, label: task.station_name || task.station, tasks: [] });
        }
        stationQueues.get(task.station).tasks.push(task);
    }
    const stations = [...stationQueues.values()].map(({ code, label, tasks }) => {
        const priorityOrders = new Set(tasks.filter(task => isPriority(Math.max(task.priority || 0, task.order.priority || 0))).map(task => task.order.id));
        const lateOrders = new Set(tasks.filter(task => (dueInDays(task.order.due_date, day) ?? 0) < 0).map(task => task.order.id));
        const ordered = sortByAttention(tasks.map(task => ({ ...task, due_date: task.order.due_date, order_priority: task.order.priority })),
            task => operationSignals(task, task.order, day), day);
        return {
            code, label, count: tasks.length,
            blocked: tasks.filter(task => isBlocked(task.status)).length,
            waiting: tasks.filter(waitsForUpstream).length,
            ready: tasks.filter(operationCanStart).length,
            toAssign: tasks.filter(task => operationCanStart(task) && !task.assigned_to && !task.team).length,
            running: tasks.filter(task => isRunning(task.status) && !task.machine_running).length,
            machines: tasks.filter(task => task.machine_running).length,
            overEstimate: tasks.filter(isOverEstimate).length,
            lateOrders: lateOrders.size,
            priorityOrders: priorityOrders.size,
            next: ordered.find(task => isBlocked(task.status) || operationCanStart(task) || isRunning(task.status) || task.machine_running) || ordered[0],
            remaining: tasks.reduce((n, task) => n + Math.max(0, Number(task.quantity ?? task.position.quantity) - Number(task.completed_quantity || 0)), 0),
            estimated: tasks.filter(task => task.estimated_minutes != null).reduce((n, task) => n + Number(task.estimated_minutes), 0),
            hasEstimate: tasks.some(task => task.estimated_minutes != null),
            missingEstimates: tasks.filter(task => task.estimated_minutes == null).length,
        };
    }).sort((a, b) => attentionRank(stationSignals(a)) - attentionRank(stationSignals(b)) || b.count - a.count || a.label.localeCompare(b.label));
    const timerAlerts = operations.flatMap(task => (task.timer_monitors || []).filter(timer => Date.parse(timer.due_at) <= now.getTime()).map(timer => ({ task, timer })));
    return { live, operations, late, blocked, machines, stations, timerAlerts };
}

export function productionSummary(task) {
    const good = Number(task.completed_quantity || 0);
    return { good, scrap: Number(task.scrap_quantity || 0), remaining: Math.max(0, Number(task.quantity || 0) - good) };
}
