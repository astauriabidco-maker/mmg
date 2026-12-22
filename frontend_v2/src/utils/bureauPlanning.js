import {dueInDays,isBlocked,isClosed,isRunning,orderSignals,workshopDay} from './workshopSignals';

export const workshopName = code => code === 'VOLET_ROULANT' ? 'Volet roulant' : code;
export const dateLabel = value => value ? value.slice(0,10).split('-').reverse().join('/') : 'Sans date';
export const plural = (n,word) => n+' '+word+(n>1?'s':'');

export function planRows(entries, orders, material, search, day=workshopDay()) {
  const result=[];
  const term=search.trim().toLocaleLowerCase('fr');
  for(const entry of entries){
    const order=orders.get(entry.id);
    if(!order) continue;
    const positions=order.positions.filter(p=>!material || p.material===material)
      .map(p=>({...p,operations:p.operations.filter(t=>!t.delivery && t.status!=='CANCELLED')}));
    if(!positions.length || ![entry.title,'AT-'+entry.id,...positions.map(p=>p.reference)]
        .some(v=>String(v).toLocaleLowerCase('fr').includes(term))) continue;
    const tasks=positions.flatMap(p=>p.operations.map(t=>({
      ...t,material:p.material,position:p.reference,held:!!(p.technical_hold||t.technical_hold),
      blocked:!!(p.technical_hold||t.technical_hold||isBlocked(t.status)),
    })));
    const remaining=tasks.filter(t=>!isClosed(t.status));
    const days=dueInDays(order.due_date,day);
    const held=positions.filter(p=>p.technical_hold||p.operations.some(t=>t.technical_hold)).length;
    const incidents=remaining.filter(t=>isBlocked(t.status)).length;
    const reasons=[];
    if(held) reasons.push(plural(held,'retenue'));
    if(incidents) reasons.push(plural(incidents,'incident'));
    const signals=orderSignals({...order,positions},day);
    const risk=signals.filter(s=>['risk','overrun'].includes(s.key));
    reasons.push(...risk.map(s=>s.label));
    if(order.visa?.approved) reasons.push('Visa obtenu');
    if(order.visa?.rework) reasons.push('Reprise');
    if(order.status==='AWAITING_VISA' && !order.visa?.rework) reasons.push('Visa requis');
    result.push({...entry,order,remaining,days,reasons,held,incidents,
      materials:[...new Set(positions.map(p=>workshopName(p.material)))].join(' · '),
      late:days!==null && days<0 && !order.visa?.approved,
      soon:(days===0||days===1) && !order.visa?.approved,
      blocked:!!(held||incidents),total:tasks.length,done:tasks.length-remaining.length,
      scraps:tasks.reduce((n,t)=>n+(t.scrap_quantity||0),0),
    });
  }
  return result.sort((a,b)=>(a.days??Infinity)-(b.days??Infinity) ||
    Number(b.blocked)-Number(a.blocked) || b.order.priority-a.order.priority || a.id-b.id);
}

// A station counts each outstanding operation once, including a split assignment.
// Available pieces are meaningful only within that station.
export function stationLoads(rows){
  const stations=new Map();
  for(const row of rows) for(const task of row.remaining){
    const key=task.material+'-'+(task.station||task.station_name);
    if(!stations.has(key)) stations.set(key,{key,name:task.station_name||task.station,material:task.material,
      jobs:[],ready:0,blocked:0,running:0});
    const group=stations.get(key);
    group.jobs.push({row,task});
    if(task.blocked) group.blocked++;
    else {
      if(isRunning(task.status)||task.machine_running) group.running++;
      group.ready+=Math.max(0,Math.min(task.available_quantity||0,task.quantity-task.completed_quantity));
    }
  }
  return [...stations.values()].sort((a,b)=>b.blocked-a.blocked||b.jobs.length-a.jobs.length||a.name.localeCompare(b.name,'fr'));
}
