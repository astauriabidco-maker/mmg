import { isBlocked, isClosed, isRunning } from './workshopSignals.js';
import { canAssignTogether, relayOwner, stationLabel } from './workshopRelay.js';

export function coordinationRows(orders) {
    return orders.filter(order => !['DRAFT', 'CANCELLED', 'DONE', 'COMPLETED'].includes(order.status)).flatMap(order =>
        (order.positions || []).flatMap(position => (position.operations || []).map(task => ({order,position,task}))));
}
// A technical clearance applies to a position, not every station in its route.
export function workshopBlocks(rows) {
    const seen = new Set();
    const bureau = [], atelier = [];
    for (const row of rows) {
        const { position, task } = row;
        if (isClosed(task.status)) continue;
        const hold = position.technical_hold || task.technical_hold;
        if (hold && !seen.has(position)) {
            seen.add(position);
            bureau.push({...row, hold});
        }
        if (!hold && isBlocked(task.status)) atelier.push(row);
    }
    return { bureau, atelier };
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
        const assigned=rows.filter(({task})=>task.assigned_to===operator.username || task.participant_usernames?.includes(operator.username) || task.quantity_shares?.some(share=>share.operator===operator.username && share.remaining_quantity>0));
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


export function orderGuidance(order) {
 const summary=positionSummary(order);
 const candidates=(order.positions||[]).flatMap(position=>(position.operations||[]).map(task=>({position,task})));
 const base={summary,targetPositionId:null};
 if(order.status==='DRAFT')return {...base,kind:'bureau',rank:5,label:'En attente du bureau',action:'Contrôle bureau requis'};
 if(['CANCELLED','DONE','COMPLETED'].includes(order.status))return {...base,kind:'history',rank:6,label:order.status==='CANCELLED'?'Commande annulée':'Commande terminée',action:'Consulter la répartition'};
 if(order.status==='AWAITING_VISA' && !summary.blocked)return {...base,kind:'visa',rank:1,label:({ASSIGNED:'Reprise affectée',RUNNING:'Reprise en cours'}[order.visa?.rework?.state] || (order.visa?.rework?'Reprise à vérifier':'Visa requis')),action:'Visa avant livraison'};
 if(summary.blocked) return {...base,kind:'blocked',rank:0,label:summary.blocked===1?'Un blocage à traiter':summary.blocked+' blocages à traiter',action:'Voir le blocage',targetPositionId:candidates.find(row=>isBlocked(row.task.status))?.position.id};
 if(summary.unassigned)return {...base,kind:'assign',rank:1,label:summary.unassigned===1?'Un poste reste à attribuer':summary.unassigned+' postes restent à attribuer',action:summary.unassigned===1?assignmentAction(candidates.filter(row=>canAssignTogether(row.task)).map(row=>row.task)):'Organiser cette commande',targetPositionId:candidates.find(row=>canAssignTogether(row.task))?.position.id};
 if(!summary.operations)return {...base,kind:'check',rank:2,label:'Aucun poste défini · à vérifier',action:'Consulter la répartition'};
 if(summary.running)return {...base,kind:'running',rank:3,label:'Travail en cours',action:'Consulter la répartition'};
 return {...base,kind:'organized',rank:4,label:summary.open?'Affectations en place':'Opérations terminées',action:'Consulter la répartition'};
}

export function sortCoordinationOrders(orders) {
 return orders.map((order,index)=>({order,index,guidance:orderGuidance(order)})).sort((a,b)=>
  a.guidance.rank-b.guidance.rank ||
  Number(b.order.priority||0)-Number(a.order.priority||0) ||
  String(a.order.due_date||'9999').localeCompare(String(b.order.due_date||'9999')) ||
  a.index-b.index).map(row=>row.order);
}


export function assignmentAction(tasks) {
 if(tasks.length!==1)return 'Affecter les postes libres';
 const label=stationLabel(tasks[0])||'poste';
 const stage=label.replace(/\s+(PVC|ALU|ALUMINIUM|ACIER)$/i,'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
 const names={ASSEMBLAGE:'l’assemblage',DEBIT:'le débit',SOUDURE:'la soudure',VITRAGE:'le vitrage',CONTROLE:'le contrôle',EMBALLAGE:'l’emballage'};
 return names[stage]?'Attribuer '+names[stage]:'Attribuer le poste : '+label;
}

export const workshopMaterials = [
    { code: 'PVC', label: 'PVC' },
    { code: 'ALU', label: 'Aluminium' },
    { code: 'ACIER', label: 'Acier' },
    { code: 'VOLET_ROULANT', label: 'Volet roulant' },
];

export function workshopForStations(stations = [], catalog = []) {
    const workshops = [...workshopMaterials.map(({code}) => code), 'PLIAGE', 'AUTRES'];
    const materials = stations.map(station => {
        const code = typeof station === 'string' ? station : station?.code;
        const material = station?.material ?? catalog.find(entry => entry.code === code)?.material;
        if ((material === 'AUTRES' || !material) && (code === 'AUTRES_PLIAGE' || code === 'PLIAGE_COUPE')) return 'PLIAGE';
        return material || workshops.find(workshop => code?.startsWith(workshop + '_'));
    });
    const [material] = materials;
    return workshops.includes(material) && materials.every(value => value === material) ? material : null;
}

export const workshopCodeLabel = code => code?.replaceAll('_', ' ');

export function positionsForWorkshop(order,material='ALL') {
 return (order.positions||[]).filter(position=>material==='ALL'||position.material===material);
}
export function materialsForOrder(order) {
 return workshopMaterials.map(({ code }) => code).filter(material=>(order.positions||[]).some(position=>position.material===material));
}
export function ordersForWorkshop(orders,material='ALL') {
 return orders.filter(order=>material==='ALL'||positionsForWorkshop(order,material).length>0);
}
export const workshopLabel=order=>order.commercial_reference||order.reference;
export const workshopColumns=[{key:'bureau',label:'À contrôler au bureau'},{key:'assign',label:'À répartir'},{key:'assigned',label:'Affectées'},{key:'running',label:'En cours'},{key:'blocked',label:'Blocages'},{key:'visa',label:'À viser'},{key:'done',label:'Terminées'},{key:'cancelled',label:'Annulées'}];
export function workshopColumn(order) {
 if(order.status==='DRAFT')return 'bureau';if(order.status==='CANCELLED')return 'cancelled';if(['DONE','COMPLETED'].includes(order.status))return 'done';
 const tasks=(order.positions||[]).flatMap(position=>position.operations||[]);
 if(tasks.some(task=>isBlocked(task.status)||task.technical_hold))return 'blocked';
 if(order.status==='AWAITING_VISA')return 'visa';
 if(tasks.some(task=>isRunning(task.status)||task.machine_running))return 'running';
 if(tasks.some(canAssignTogether))return 'assign';
 if(['DONE','COMPLETED'].includes(order.status)||tasks.length&&tasks.every(task=>isClosed(task.status)))return 'done';
 if(tasks.some(task=>!isClosed(task.status)&&relayOwner(task)))return 'assigned';
 return 'assign';
}
