import React,{useEffect,useState} from 'react';
import {useMutation} from '@tanstack/react-query';
import api from '../services/api';
import Button from './ui/Button';
import Alert from './ui/Alert';
import './workshop-lots.css';

export default function WorkshopStationAssignment({order,operators,disabled,onSaved,onDirtyChange,guided=false}) {
 const [station,setStation]=useState(''),[operator,setOperator]=useState(''),[picked,setPicked]=useState([]),[plan,setPlan]=useState(null),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false);
 const [command,setCommand]=useState(null);
 const tasks=(order.positions||[]).flatMap(p=>(p.operations||[]).map(t=>({...t,position:p})));
 const stations=[...new Map(tasks.map(t=>[t.station,t.station_name||t.station])).entries()];
 const eligible=operators.filter(u=>(u.stations||[]).some(s=>(typeof s==='string'?s:s.code)===station));
 const candidates=tasks.filter(t=>t.station===station);
 const free=t=>['PENDING','PAUSED'].includes(t.status)&&!t.assigned_to&&!t.team&&!(t.participant_usernames||[]).length&&!t.active_lot;
 const busyPreview=useMutation({mutationFn:async body=>(await api.post('/v2/workshop/orders/'+order.id+'/station-assignment-preview',body)).data,onSuccess:setPlan});
 const save=useMutation({mutationFn:async body=>(await api.patch('/v2/workshop/orders/'+order.id+'/station-assignment',body)).data,onSuccess:async data=>{setCommand(null);setUncertain(false);setOperator('');setPicked([]);setPlan(null);setNotice(data.assigned_task_ids.length+' position(s) attribuée(s) à ce poste. Les autres affectations sont conservées.');await onSaved();},onError:e=>{setUncertain(!e.response||e.response.status>=500||[408,429].includes(e.response.status));}});
 const busy=busyPreview.isPending||save.isPending,stale=plan&&plan.revision!==order.revision;
 useEffect(()=>{onDirtyChange?.(Boolean(operator||picked.length),busy||uncertain);},[station,operator,picked.length,busy,uncertain,onDirtyChange]);
 const invalidate=()=>{setPlan(null);setNotice('');busyPreview.reset();save.reset();setCommand(null);};
 const body={station,assigned_to:operator,task_ids:picked,expected_revision:order.revision};
 const error=save.error||busyPreview.error;const detail=error?.response?.data?.detail;
 const operatorLabel = eligible.find(person => person.username === operator);
 const stationLabel = stations.find(([code]) => code === station)?.[1];
 const form = <form className={guided ? 'mmg-chief-lot-form' : undefined} aria-label="Affectation par poste du chantier" onSubmit={e=>{e.preventDefault();busyPreview.mutate(body);}}>
   <div className={guided ? 'mmg-chief-lot-choices' : 'contents'} hidden={guided && Boolean(plan)}>
   {guided ? <p>Choisissez le poste, l’opérateur puis les positions à lui confier.</p> :
    <p>Choisissez une position, plusieurs positions ou tout le chantier pour ce poste. Les affectations existantes sont conservées.</p>}
   <div className="workshop-lot-controls"><label>Poste du lot<select aria-label="Poste du lot" required disabled={disabled||busy||uncertain} value={station} onChange={e=>{invalidate();setStation(e.target.value);setOperator('');setPicked([]);}}><option value="">Choisir un poste</option>{stations.map(([code,label])=><option key={code} value={code}>{label}</option>)}</select></label>
   <label>Opérateur du poste<select aria-label="Opérateur du poste" required disabled={disabled||busy||uncertain||!station} value={operator} onChange={e=>{invalidate();setOperator(e.target.value);}}><option value="">Choisir un opérateur</option>{eligible.map(u=><option key={u.username} value={u.username}>{u.display_name||u.full_name||u.username}</option>)}</select></label></div>
   {station&&<fieldset disabled={disabled||busy||uncertain}><legend>Positions de ce poste</legend><Button type="button" variant="secondary" onClick={()=>{invalidate();setPicked(candidates.filter(free).map(t=>t.id));}}>Sélectionner toutes les positions libres</Button>
    <div className="workshop-lot-choices">{candidates.map(t=><label key={t.id}><input type="checkbox" disabled={!free(t)} checked={picked.includes(t.id)} onChange={e=>{invalidate();setPicked(ids=>e.target.checked?[...ids,t.id]:ids.filter(id=>id!==t.id));}}/><span>Position {t.position.reference} · {t.position.quantity} pièce(s){!free(t)&&' · Affectation ou état conservé'}</span></label>)}</div>
   </fieldset>}
   {guided && station && !eligible.length && <p>Aucun opérateur habilité pour ce poste.</p>}
   <Button type="submit" variant={guided && !plan ? 'primary' : 'secondary'} disabled={disabled||busy||uncertain||!operator||!picked.length}>Vérifier cette affectation</Button>
   </div>
   {plan&&<section aria-label="Vérification de l’affectation au poste" className={guided ? 'mmg-chief-lot-review' : undefined}>
    {guided && operatorLabel && <p className="mmg-chief-confirm-summary">
     {plan.free_task_ids.length} {plan.free_task_ids.length === 1 ? 'position' : 'positions'} · {stationLabel} → {operatorLabel.display_name || operatorLabel.full_name || operatorLabel.username}
    </p>}<p>{plan.free_task_ids.length} position(s) libre(s) · {plan.preserved_task_ids.length} conservée(s).</p>{plan.rows.map(row=><p key={row.task_id}>Position {row.position_reference} : {row.decision==='FREE'?'à attribuer':'conservée'}</p>)}
    {stale&&<Alert tone="warning">Le chantier a changé. Vérifiez à nouveau avant de confirmer.</Alert>}
    <div className={guided ? 'mmg-chief-confirm-actions' : 'contents'}>
     <Button type="button" disabled={disabled||busy||uncertain||stale||!plan.can_assign} onClick={()=>{const next={...body,expected_revision:plan.revision,request_id:crypto.randomUUID()};setCommand(next);save.mutate(next);}}>Confirmer l’affectation à ce poste</Button>
     {guided && <Button type="button" variant="secondary" disabled={busy||uncertain} onClick={invalidate}>Modifier mes choix</Button>}
    </div>
   </section>}
   {uncertain&&<Alert tone="warning"><p>Résultat non confirmé. Vérifiez et réessayez la même demande pour éviter une seconde affectation.</p><Button type="button" variant="secondary" disabled={busy} onClick={()=>save.mutate(command)}>Vérifier la même affectation</Button></Alert>}
   {error&&<Alert tone="error">{typeof detail==='string'?detail:'Affectation non confirmée. Rechargez la liste avant de réessayer.'}</Alert>}
   {notice&&<p role="status">{notice}</p>}
  </form>;
 return guided ? form : <details className="workshop-station-assignment"><summary>Affecter des positions à un même poste</summary>{form}</details>;
}
