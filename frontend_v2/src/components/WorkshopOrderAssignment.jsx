import React,{useEffect,useState} from 'react';
import {useMutation} from '@tanstack/react-query';
import api from '../services/api';
import Button from './ui/Button';
import Alert from './ui/Alert';
import {materialsForOrder,workshopLabel,workshopCodeLabel} from '../utils/workshopCoordination';

export default function WorkshopOrderAssignment({order,operators,disabled,onSaved,onDirtyChange,materialScope='ALL',guided=false}) {
 const [username,setUsername]=useState('');const [materialFilter,setMaterial]=useState('ALL');const material=materialScope==='ALL'?materialFilter:materialScope;const [plan,setPlan]=useState(null);
 const [notice,setNotice]=useState('');const [uncertain,setUncertain]=useState(false);
 const preview=useMutation({mutationFn:async()=> (await api.post('/v2/workshop/orders/'+order.id+'/assignment-preview',{assigned_to:username,expected_revision:order.revision,material})).data,onSuccess:setPlan});
 const assignment=useMutation({mutationFn:async()=> (await api.patch('/v2/workshop/orders/'+order.id+'/assign',{assigned_to:username,expected_revision:plan.revision,material:plan.material})).data,
  onSuccess:async data=>{setUncertain(false);setUsername('');setPlan(null);setNotice(data.assigned_task_ids.length+' poste(s) libre(s) attribué(s). Les autres affectations sont conservées.');await onSaved();},
  onError:error=>{if(!error.response||error.response.status>=500)setUncertain(true);}});
 const busy=preview.isPending||assignment.isPending;const stale=plan&&plan.revision!==order.revision;
 useEffect(()=>{onDirtyChange?.(Boolean(username),busy||uncertain);},[username,busy,uncertain,onDirtyChange]);
 function reset(){setUsername('');setPlan(null);preview.reset();assignment.reset();setNotice('');}
 function changed(action){action();setPlan(null);preview.reset();assignment.reset();setNotice('');}
 const error=assignment.error||preview.error;const detail=error?.response?.data?.detail;
 const form = <form aria-label="Affectation de la commande entière" onSubmit={event=>{event.preventDefault();if(!disabled&&!busy&&!uncertain&&username)preview.mutate();}}>
  <h4>{workshopLabel(order)}</h4><p>Attribue les postes encore libres au même opérateur. Les affectations existantes, les postes actifs et les quantités sont conservés. Aucun démarrage automatique.</p>
  <fieldset disabled={disabled||busy||uncertain}><label>Opérateur de la commande<select value={username} onChange={event=>changed(()=>setUsername(event.target.value))}><option value="">Choisir un opérateur</option>{operators.map(operator=><option key={operator.username} value={operator.username}>{operator.full_name||operator.username}</option>)}</select></label>
  {materialScope === 'ALL' ? <label>Périmètre d’affectation<select value={material} onChange={event=>changed(()=>setMaterial(event.target.value))}><option value="ALL">Commande entière · tous les ateliers</option>{materialsForOrder(order).map(value=><option key={value} value={value}>Uniquement l’atelier {workshopCodeLabel(value)}</option>)}</select></label> : <p>Affectation limitée à l’atelier {workshopCodeLabel(materialScope)}.</p>}</fieldset>
  {materialScope === 'ALL' && <p className="mmg-coordination-secondary">Ce périmètre est indépendant du filtre d’affichage par atelier.</p>}
  <div className="mmg-workshop-controls"><Button type="submit" variant="secondary" disabled={disabled||busy||uncertain||!username}>Vérifier la répartition</Button><Button type="button" variant="quiet" disabled={busy||uncertain||!username} onClick={reset}>Annuler les choix de commande</Button></div>
  {plan&&<section aria-label="Aperçu de la commande entière"><p>{plan.free_task_ids.length} poste(s) à attribuer · {plan.preserved_task_ids.length} conservé(s) · {plan.incompatible_task_ids.length} incompatible(s)</p><ul>{plan.rows.map(row=><li key={row.task_id}><strong>Position {row.position_reference} · {workshopCodeLabel(row.material)} · {row.station_name||row.station}</strong><span>{row.reason}{row.assigned_to?' · '+row.assigned_to:row.team?' · '+row.team:''}</span></li>)}</ul>{!plan.can_assign&&<Alert tone="warning">{plan.incompatible_task_ids.length?'Cet opérateur ne peut pas prendre tous les postes libres du périmètre. Aucune affectation ne sera enregistrée.':'Aucun poste libre à attribuer dans ce périmètre.'}</Alert>}
   {stale&&<Alert tone="warning">La commande a changé. Vérifiez à nouveau la répartition.</Alert>}
   <Button type="button" variant="primary" disabled={disabled||busy||uncertain||stale||!plan.can_assign} onClick={()=>assignment.mutate()}>Confirmer l’affectation des postes libres</Button></section>}
  {uncertain&&<Alert tone="warning">Résultat non confirmé. Rechargez la page pour vérifier les affectations ; l’enregistrement ne sera pas rejoué.</Alert>}
  {uncertain&&<Button type="button" variant="secondary" onClick={()=>window.location.reload()}>Recharger la page et vérifier les affectations</Button>}
  {error&&<Alert tone="error">{typeof detail==='string'?detail:'Vérification impossible. Réessayez sans modifier les affectations existantes.'}</Alert>}
  {notice&&<p role="status">{notice}</p>}
 </form>;
 if(guided)return <div className="mmg-order-assignment mmg-chief-order-assignment">{form}</div>;
 return <details className="mmg-order-assignment"><summary>Confier cette commande à un opérateur</summary>{form}</details>;
}
