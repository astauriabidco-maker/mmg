import {isClosed, orderSignals, workshopDay, workshopPriorityLabel} from './workshopSignals';

export function workshopQueues(orders) {
  const q = {review:[], planning:[], tracking:[], alerts:[], quality:[], performance:[], finished:[]};
  const day = workshopDay();
  for (const o of orders) {
    if (o.status === 'CANCELLED') continue;
    const add = (key, detail, tone = '') => q[key].push({id:o.id,title:o.reference || o.atelier_reference,detail,tone});
    const positions = o.positions.map(p => ({...p, operations:p.operations.filter(t => !t.delivery)}));
    const ops = positions.flatMap(p => p.operations);
    const held = positions.filter(p => p.technical_hold || p.operations.some(t => t.technical_hold)).length;
    const summary = positions.length + (positions.length === 1 ? ' position' : ' positions');
    if (o.status === 'DRAFT') {
      const n = o.bureau_blocker_count;
      add('review', summary + (n ? ' · Points à corriger  ' + n : ' · À valider'), n ? 'orange' : '');
      if (n) add('alerts', 'Contrôle Bureau · Points à corriger  ' + n, 'orange');
      continue;
    }
    const scraps = ops.reduce((sum,t) => sum + t.scrap_quantity, 0);
    const done = ops.filter(t => t.status === 'DONE').length;
    const progress = done + '/' + ops.length + ' opérations de fabrication terminées';
    if (o.active_seconds || scraps || done || ops.some(t => t.completed_quantity > 0) || o.machine_seconds) {
      add('performance', progress + ' · Temps dossier ' + Math.floor(o.active_seconds/60) + ' min ' + o.active_seconds%60 + ' s · Rebuts ' + scraps);
    }
    if (isClosed(o.status)) {
      add('finished', summary + (o.closed_without_delivery ? ' · Clôturé sans livraison' : o.visa?.approved ? ' · Visa obtenu' : ' · Visa à vérifier'));
      continue;
    }
    if (o.visa?.approved) {
      add('tracking', 'Visa obtenu · Suite logistique à vérifier');
      continue;
    }
    if (Object.keys(o.visa?.position_visas||{}).length) add('tracking','Visa partiel · Préparer la livraison des positions visées');
    const rework = o.visa?.rework;
    const signals = orderSignals({...o,positions},day).filter(s => ['late','today','tomorrow','priority','blocked','risk','overrun'].includes(s.key));
    const reasons = new Set(signals.map(s => s.label));
    if (held) reasons.add('Retenue technique · ' + held + ' sur ' + positions.length);
    const tone = held || signals.some(s => s.tone === 'critical') ? 'red' : reasons.size ? 'orange' : '';
    if (reasons.size) add('alerts', [...reasons].join(' · '), tone);
    if (o.status === 'AWAITING_VISA' || rework) add('quality', !rework ? 'Visa requis' : rework.state === 'SUBMITTED' ? 'Reprise à vérifier' : 'Reprise demandée', tone);
    else add('planning', (o.due_date?.slice(0,10).split('-').reverse().join('/') || 'Sans échéance') + ' · ' + workshopPriorityLabel(o.priority) + ' · ' + summary, tone);
    add('tracking', progress, tone);
  }
  return q;
}

export function deliveryRows(payload) {
  const actions = {CLOSE:'Clôture à vérifier',HANDLE_ISSUE:'Anomalie à traiter',COMPLETE_DELIVERY_INFO:'Informations à compléter',
    ASSIGN_ROUTE:'À planifier', START_ROUTE:'Tournée à démarrer',COLLECT_SIGNATURE:'En livraison',ARCHIVE_PROOF:'Preuve à vérifier'};
  return payload.items.filter(n => n.status !== 'CANCELLED')
    .map(n => {
      const flags = [];
      if (n.blockers?.includes('LATE_DELIVERY')) flags.push('En retard');
      if (n.blockers?.includes('ADDRESS_MISSING')) flags.push('Adresse manquante');
      if (n.status === 'DELIVERED' && !n.receipt && !n.signature_path) flags.push('Signature non jointe');
      if (n.status === 'RETURNED') flags.push('Retour');
      return {id:n.note_id,saleId:n.sale_order_id,lines:n.workshop_lines,positionId:n.order_id,status:n.status,planned:n.planned_date,driver:n.driver_name,signed:n.signed_at,receipt:n.receipt,pickup:n.pickup,proof:!!(n.receipt||n.signature_path),active:n.next_action !== "CLOSE" || (n.status === "DELIVERED" && !n.signature_path),title:n.reference,
        detail:[actions[n.next_action],...flags,n.route_reference].filter(Boolean).join(' · ') || n.status,
        tone:n.priority === 'CRITICAL' || flags.length ? 'red' : n.priority === 'URGENT' || n.next_action === 'ARCHIVE_PROOF' ? 'orange' : ''};
    });
}

export function fleetRows(payload) {
  const states = {available:'Déclaré disponible',maintenance:'Entretien',blocked:'Indisponible',review:'À vérifier',out:'En sortie',incident:'Incident'};
  return payload.vehicles.map(v => {
    const hold = v.office_hold || v.unsafe;
    const alert = hold && v.status === 'out' ? 'Indisponible au retour' : v.pending_review ? 'Signalement à traiter' : '';
    return {id:v.id,title:[v.name,v.plate].filter(Boolean).join(' · '),
      detail:[states[v.status] || v.status,alert].filter(Boolean).join(' · '),
      tone:hold || ['blocked','incident'].includes(v.status) ? 'red' : v.pending_review || v.status === 'review' ? 'orange' : ''};
  });
}

export function hasRemainder(order,notes) {
  if(order.closed_without_delivery || order.bureau_review?.delivery_closure) return false;
  const used=new Map();
  for(const note of notes){
    if(note.lines?.length)for(const l of note.lines)used.set(l.id,(used.get(l.id)||0)+l.quantity);
    else used.set(note.positionId,Infinity);
  }
  return order.positions.some(p=>p.quantity>(used.get(p.id)||0));
}
