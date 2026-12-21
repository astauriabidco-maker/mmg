const DAY = 86_400_000;
const workshopCalendar = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
});
const finishedStatuses = new Set(['DONE', 'COMPLETED', 'CANCELLED']);
const blockedStatuses = new Set(['ISSUE', 'BLOCKED']);

const signal = (key, label, tone) => ({ key, label, tone });

const workflow = {
    AWAITING_VISA: signal('visa','Visa requis','warning'),
    DRAFT: signal('draft', 'À valider au bureau', 'neutral'),
    TO_ASSIGN: signal('assign', 'À répartir', 'neutral'),
    ASSIGNED: signal('assigned', 'Affectée', 'neutral'),
    IN_PROGRESS: signal('running', 'En cours', 'info'),
    RUNNING: signal('running', 'En cours', 'info'),
    PAUSED: signal('paused', 'En pause', 'warning'),
    ISSUE: signal('blocked', 'Bloquée', 'critical'),
    BLOCKED: signal('blocked', 'Bloquée', 'critical'),
    DONE: signal('done', 'Terminée', 'complete'),
    COMPLETED: signal('done', 'Terminée', 'complete'),
    CANCELLED: signal('cancelled', 'Annulée', 'neutral'),
};

export const isClosed = status => finishedStatuses.has(status);
export const isBlocked = status => blockedStatuses.has(status);
export const isRunning = status => status === 'IN_PROGRESS' || status === 'RUNNING';
export const isPriority = value => Number(value) >= 50;
export const workshopPriorityLabel = value => ({ 0: 'Basse', 25: 'Normale', 50: 'Haute', 100: 'Urgente' }[value] ?? (value == null ? 'Non renseignée' : String(value)));

function dayNumber(key) {
    const time = Date.parse(`${key}T00:00:00Z`);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== key) return null;
    return time / DAY;
}

export function workshopDay(now = new Date()) {
    const parts = Object.fromEntries(workshopCalendar.formatToParts(now).map(({ type, value }) => [type, value]));
    return dayNumber(`${parts.year}-${parts.month}-${parts.day}`);
}

export function dueInDays(dueDate, day = workshopDay()) {
    if (typeof dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(dueDate)) return null;
    if (dueDate.length > 10 && !Number.isFinite(Date.parse(dueDate))) return null;
    const deadline = dayNumber(dueDate.slice(0, 10));
    return deadline === null ? null : deadline - day;
}

function deadlineSignal(days) {
    if (days === null) return null;
    if (days < 0) return signal('late', 'En retard', 'critical');
    if (days === 0) return signal('today', 'Échéance aujourd’hui', 'warning');
    if (days === 1) return signal('tomorrow', 'Échéance demain', 'warning');
    return null;
}

function prioritySignal(priority) {
    if (!isPriority(priority)) return null;
    return signal('priority', Number(priority) >= 100 ? 'Urgente' : 'Prioritaire', 'warning');
}

export function isOverEstimate(task) {
    const estimate = Number(task.estimated_minutes);
    const actual = Number(task.active_seconds);
    return !isClosed(task.status) && Number.isFinite(estimate) && estimate > 0 &&
        Number.isFinite(actual) && actual > estimate * 60;
}

export function waitsForUpstream(task) {
    return ['PENDING', 'READY', 'ASSIGNED', 'WAITING'].includes(task.status) &&
        !task.machine_running && task.available_quantity != null && Number(task.available_quantity) === 0;
}

export function operationCanStart(task) {
    return ['PENDING', 'READY', 'ASSIGNED', 'PAUSED'].includes(task.status) &&
        !task.machine_running && Number(task.available_quantity) > 0;
}

function operationPhase(task) {
    if (isClosed(task.status)) return workflow[task.status];
    if (isBlocked(task.status)) return signal('blocked', 'Bloquée', 'critical');
    if (task.machine_running) return signal('machine', 'Cycle machine', 'info');
    if (waitsForUpstream(task)) return signal('upstream', 'En attente amont', 'warning');
    if (operationCanStart(task) && task.status !== 'PAUSED') {
        return task.assigned_to || task.team
            ? signal('ready', 'Prête à démarrer', 'neutral')
            : signal('assign', 'À affecter', 'neutral');
    }
    return workflow[task.status] || signal('waiting', 'En attente', 'neutral');
}

// Calendar-day rules match the bureau's date-only deadline. No invented
// hourly precision or working-hour forecast when those data aren't available.
export function progressDeadlineSignal(task, order = task, day = workshopDay()) {
    if (isClosed(task.status)) return null;
    const priority = Math.max(task.priority || 0, order.order_priority ?? order.priority ?? 0);
    const quantity = Number(task.quantity);
    const done = Number(task.completed_quantity || 0);
    if (isPriority(priority) && dueInDays(order.due_date, day) === 0 &&
        quantity > 0 && done < quantity / 2) {
        return signal('risk', 'Risque de retard · moins de 50 % à échéance', 'critical');
    }
    return null;
}

export function urgencyClass(signals) {
    if (signals.some(item => item.tone === 'critical')) return 'border-red-400 bg-red-50';
    if (signals.some(item => ['warning', 'priority'].includes(item.tone))) return 'border-orange-400 bg-orange-50';
    return 'border-slate-200 bg-white';
}

export function operationSignals(task, order = task, day = workshopDay()) {
    const phase = operationPhase(task);
    if (isClosed(task.status)) return [phase];
    if (order.status === 'DRAFT') return [signal('draft', 'Après validation du dossier', 'neutral')];
    if (order !== task && isClosed(order.status)) return [workflow[order.status]];
    const priority = Math.max(task.priority || 0, order.order_priority ?? order.priority ?? 0);
    return [phase, deadlineSignal(dueInDays(order.due_date, day)),
        progressDeadlineSignal(task, order, day),
        isOverEstimate(task) ? signal('overrun', 'Estimation dépassée', 'critical') : null,
        prioritySignal(priority)].filter(Boolean);
}

export function orderSignals(order, day = workshopDay()) {
    const phase = workflow[order.status] || signal('waiting', 'En attente', 'neutral');
    if (order.status === 'DRAFT' || isClosed(order.status)) return [phase];
    const operations = (order.positions || []).flatMap(position => position.operations || []);
    return [phase, deadlineSignal(dueInDays(order.due_date, day)),
        operations.some(task => progressDeadlineSignal(task, order, day)) ? signal('risk', 'Opération prioritaire à risque de retard', 'critical') : null,
        operations.some(task => isBlocked(task.status)) ? signal('blocked', 'Opération bloquée', 'critical') : null,
        operations.some(isOverEstimate) ? signal('overrun', 'Estimation dépassée', 'critical') : null,
        prioritySignal(order.priority)].filter(Boolean);
}

export function attentionRank(signals) {
    const keys = signals.map(item => item.key);
    if (keys.includes('blocked')) return 0;
    if (keys.includes('late') || keys.includes('risk')) return 1;
    if (keys.includes('overrun')) return 2;
    if (keys.includes('today')) return 3;
    if (keys.includes('priority')) return 4;
    if (keys.includes('tomorrow')) return 5;
    if (keys.includes('done') || keys.includes('cancelled')) return 7;
    return 6;
}

export function sortByAttention(rows, describe, day) {
    return rows.map(row => ({
        row,
        rank: attentionRank(describe(row)),
        days: dueInDays(row.due_date, day) ?? Infinity,
        priority: Math.max(row.order_priority || 0, row.priority || 0),
    })).sort((a, b) => a.rank - b.rank || a.days - b.days || b.priority - a.priority)
        .map(({ row }) => row);
}

export function stationSignals(station) {
    const badges = [];
    if (station.blocked) badges.push(signal('blocked', `${station.blocked} bloquée(s)`, 'critical'));
    if (station.lateOrders) badges.push(signal('late', `${station.lateOrders} dossier(s) en retard`, 'critical'));
    if (station.overEstimate) badges.push(signal('overrun', `${station.overEstimate} estimation(s) dépassée(s)`, 'critical'));
    if (station.priorityOrders) badges.push(signal('priority', `${station.priorityOrders} dossier(s) prioritaire(s)`, 'priority'));
    if (station.running) badges.push(signal('running', 'En activité', 'info'));
    if (station.machines) badges.push(signal('machine', 'Cycle machine', 'info'));
    if (!station.running && !station.machines) {
        if (!station.count) badges.push(signal('idle', 'Inoccupé · sans file', 'neutral'));
        else if (station.ready > station.toAssign) badges.push(signal('ready', 'Inoccupé · travail prêt', 'neutral'));
        else if (station.toAssign) badges.push(signal('assign', 'Inoccupé · à affecter', 'warning'));
        else if (station.waiting) badges.push(signal('upstream', 'Inoccupé · attente amont', 'warning'));
        else badges.push(signal('idle', 'Inoccupé', 'neutral'));
    }
    return badges;
}
