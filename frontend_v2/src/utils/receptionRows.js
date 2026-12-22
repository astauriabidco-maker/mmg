// A single row per dossier, including orders retained after transmission.
export function receptionRows(orders) {
  return orders.flatMap(o=>{
    if (['CANCELLED','DONE','COMPLETED'].includes(o.status)) return [];
    const draft=o.status==='DRAFT';
    const holds=o.positions.filter(p=>p.technical_hold||p.operations?.some(t=>t.technical_hold));
    if(!draft&&!holds.length)return [];
    const issues=o.bureau_blocker_count??o.bureau_blockers?.length;
    const stage=!draft?'held':issues>0?'fix':issues===0?'check':'resume';
    const reasons=holds.flatMap(p=>p.technical_hold?.reasons||[]).filter(Boolean);
    return [{
      id:o.id,title:o.reference||o.atelier_reference||'AT-'+o.id,client:o.client_name,
      stage,materials:[...new Set(o.positions.map(p=>p.material).filter(Boolean))],
      due:o.due_date,positions:o.positions.length,quantity:o.positions.reduce((a,p)=>a+Number(p.quantity||0),0),
      affected:holds.map(p=>p.reference),tone:!draft?'red':issues?'orange':'',
      detail:!draft?reasons[0]||'Décision technique requise':issues>0?
        issues+' point'+(issues>1?'s':'')+' de contrôle':issues===0?'Validation Bureau requise':'Reprendre le contrôle',
      search:[o.reference,o.atelier_reference,o.client_name,o.commercial_reference,'AT-'+o.id,...o.positions.map(p=>p.reference)].filter(Boolean).join(' ').toLowerCase()
    }];
  });
}

