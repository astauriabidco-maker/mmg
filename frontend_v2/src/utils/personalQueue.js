import { attentionRank, dueInDays, isBlocked, isClosed, isRunning, operationCanStart, operationSignals } from './workshopSignals';
import { stationLabel } from './workshopRelay';

export const workshopName = code => code === 'VOLET_ROULANT' ? 'Volet roulant' : code;
const sum = (positions, field) => positions.reduce((v,p) => v + Number(p[field] || 0), 0);
const own = (t, username) => t.active_operators?.some(p => p.username === username)
    || (Object.hasOwn(t,'active_operator') ? t.active_operator : t.active_username ?? t.assigned_to) === username;

function production(task, group, username, fetched, day) {
    const lot = task.active_lot;
    const share = task.my_quantity_share;
    const finished = isClosed(task.status) || share?.remaining_quantity === 0;
    const blocked = isBlocked(task.status) || task.technical_hold || task.visa_pending;
    const machine = Boolean(task.machine_running);
    const current = lot ? lot.operator === username
        : !machine && isRunning(task.status) && (task.split_assignment
            ? task.active_operators?.some(p=>p.username===username) : own(task,username));
    const participant = task.participant_usernames?.includes(username);
    const ready = !finished && !blocked && !machine && !lot && (share
        ? share.remaining_quantity > 0 && task.available_quantity > 0
        : participant ? isRunning(task.status) : operationCanStart(task));
    const signals = operationSignals(task,task,day);
    const phase = finished ? 'Terminée' : current ? 'En cours' : blocked ? 'Bloquée'
        : machine ? 'Cycle machine' : ready ? task.status === 'PAUSED' ? 'En pause' : 'Disponible' : 'En attente';
    const priority = task.priority == null && task.order_priority == null ? undefined
        : Math.max(task.priority ?? 0,task.order_priority ?? 0);
    const urgent = ready && (priority >= 100 || signals.some(s=>s.tone === 'critical'));
    const alert = ready && signals.some(s=>s.tone === 'warning');
    const material = (task.material || task.station?.split('_')[0] || 'Fabrication').replaceAll(' ', '_');
    const personal = share || task.operator_times?.find(p=>p.username===username);
    const cause = task.visa_pending ? 'Visa requis' : task.technical_hold ? 'Validation du Bureau requise'
        : task.issue_notes || task.block_release?.note;
    const note = [cause,task.bureau_spec?.instructions,task.order_notes].filter(Boolean).join(' · ');
    const title = stationLabel(task);
    const refs = group.map(row=>row.position_reference).join(', ');
    return {
        key: lot ? 'lot-'+lot.lot_id : 'poste-'+task.id, id: task.id, workshop: material, lot, group,
        title, reference: [task.order_reference, (lot ? 'Lot ' : 'Position ')+refs].filter(Boolean).join(' · '),
        status: urgent ? 'Urgente' : phase, tone: current ? 'active' : blocked || urgent ? 'danger'
            : alert || !ready ? 'wait' : 'ready',
        ready, current, finished, machine, note, fetched, share, priority,
        due:task.due_date, days:dueInDays(task.due_date,day) ?? Infinity, rank: attentionRank(signals),
        orderPriority: task.order_priority ?? task.priority, completed: share?.completed_quantity ?? sum(group,'completed_quantity'), quantity: share?.quantity ?? sum(group,'quantity'),
        seconds: lot?.elapsed_seconds ?? (machine ? task.machine_seconds : personal?.active_seconds ?? task.active_seconds),
    };
}

function activity(job, fetched) {
    const delivery = job.category === 'DELIVERY_MMG';
    const current = isRunning(job.status);
    const ready = !delivery && ['PENDING','PAUSED'].includes(job.status);
    const blocked = isBlocked(job.status);
    const finished = isClosed(job.status);
    return {
        key:'interne-'+job.id, id:job.id, internal:true, delivery,
        workshop: job.category === 'folding' ? 'PLIAGE' : 'AUTRES',
        title:delivery ? 'Livraison MMG' : job.station_label || job.type_label || job.category_label, reference:job.title,
        status:finished ? 'Terminée' : current ? 'En cours' : blocked ? 'Bloquée'
            : job.status === 'PAUSED' ? 'En pause' : delivery ? 'Planifiée' : ready ? 'Disponible' : 'En attente',
        tone:current ? 'active' : blocked ? 'danger' : ready ? 'ready' : 'wait',
        ready, current, finished, note:[job.reason,job.instructions].filter(Boolean).join(' · '),
        seconds:job.elapsed_seconds, estimated:job.estimated_minutes, fetched, rank:6, days:Infinity,
    };
}

// A production order, an internal activity and an active lot can have identical IDs.
export function personalRows(sources, username, day) {
    const rows = new Map();
    for (const {items, fetched, internal} of sources) {
        const groups = new Map();
        for (const task of items) {
            if (internal) {
                const row = activity(task,fetched);
                rows.set(row.key,row);
            } else if (task.active_lot) {
                const key = task.active_lot.lot_id;
                if (!groups.has(key)) groups.set(key,[]);
                groups.get(key).push(task);
            } else {
                const row = production(task,[task],username,fetched,day);
                rows.set(row.key,row);
            }
        }
        for (const group of groups.values()) {
            const anchor = group.find(t=>t.active_lot.anchor_task_id===t.id) ?? group[0];
            const row = production(anchor,group,username,fetched,day);
            rows.set(row.key,row);
        }
    }
    const bucket = row => row.current ? 0 : row.finished ? 3 : row.ready ? 1 : 2;
    return [...rows.values()].sort((a,b)=>bucket(a)-bucket(b) || a.rank-b.rank || a.days-b.days
        || (b.priority ?? 25)-(a.priority ?? 25) || a.key.localeCompare(b.key,'fr',{numeric:true}));
}
