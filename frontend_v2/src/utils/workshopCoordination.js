import { isBlocked, isClosed, isRunning } from './workshopSignals.js';
import { canAssignTogether, relayOwner } from './workshopRelay.js';

export function coordinationRows(orders) {
    return orders.filter(order => !['DRAFT', 'CANCELLED', 'DONE', 'COMPLETED'].includes(order.status)).flatMap(order =>
        (order.positions || []).flatMap(position => (position.operations || []).map(task => ({order,position,task}))));
}
export function positionSummary(order) {
    const positions = order.positions || [];
    const tasks = positions.flatMap(position => position.operations || []);
    const open = tasks.filter(task => !isClosed(task.status));
    return {positions:positions.length, quantity:positions.reduce((sum,p)=>sum+Number(p.quantity || 0),0),
        operations:tasks.length, open:open.length, unassigned:open.filter(canAssignTogether).length,
        assigned:open.filter(task=>Boolean(relayOwner(task))).length,
        running:open.filter(task=>isRunning(task.status)||task.machine_running).length,
        blocked:open.filter(task=>isBlocked(task.status)).length};
}
export function teamRows(orders, operators, team='ALL') {
    const rows=coordinationRows(orders).filter(row=>!isClosed(row.task.status)&&(team==='ALL'||row.task.team===team));
    return operators.map(operator=>{
        const assigned=rows.filter(({task})=>task.assigned_to===operator.username || task.participant_usernames?.includes(operator.username));
        const active=assigned.filter(({task})=>(task.active_operators || []).some(person=>person.username===operator.username) ||
            (isRunning(task.status)&&task.assigned_to===operator.username&&!task.active_operators?.length&&!task.machine_running));
        return {...operator,assigned,active,blocked:assigned.filter(({task})=>isBlocked(task.status))};
    }).filter(row=>team==='ALL'||row.assigned.length);
}
export function assignmentFingerprint(task) {
    return JSON.stringify([task.assigned_to||'',task.team||'',task.priority??0,task.estimated_minutes??'',
        Boolean(task.autonomous_allowed),[...(task.participant_usernames || [])].sort()]);
}

export const coordinationPriority = value => ({0:'Basse',25:'Normale',50:'Haute',100:'Urgente'}[value] ?? (value==null?'Non renseignée':`Niveau ${value}`));


export function tasksByOrder(rows) {
 const groups=new Map();
 for(const row of rows) {
  if(!groups.has(row.order.id))groups.set(row.order.id,{order:row.order,rows:[]});
  groups.get(row.order.id).rows.push(row);
 }
 return [...groups.values()];
}
