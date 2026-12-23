import api from '../services/api';
import React,{useRef,useState} from 'react';

import './workshop-route.css';

export default function WorkshopRoute({positions,personal=false,bureau=false,order}){
  const [busy,lock]=useState(false);
  const [error,warn]=useState('');
  const dialog=useRef(null);
  const [picked,pick]=useState(null);
  const rows=positions.filter(p=>p.configured_route?.length && p.position_type!=='ACCESSORY');
  if(!rows.length)return null;
  const row=rows.find(p=>p.id===picked)||(bureau&&rows.find(p=>p.route_candidate&&p.route_changed))||rows[0];
  const changed=rows.some(p=>p.route_changed);
  const eligible=rows.filter(p=>p.material===row.material && p.route_changed && p.route_candidate && p.route_target && p.route_confirmation);
  const selected=row.route_frozen ? eligible.filter(p=>p.id===row.id) : eligible.filter(p=>!p.route_frozen);
  const preview=Boolean(bureau && row.route_target && row.route_candidate);
  const shown=preview ? row.route_target.map(code=>row.configured_route.find(s=>s.code===code)||{code,name:row.operations?.find(t=>t.station===code)?.station_name||code}).concat(row.configured_route.filter(s=>s.optional)) : row.configured_route;
  const atelier=row.material.replaceAll('_',' ');
  async function apply(){
    if(busy||!selected.length||!window.confirm("Mettre à jour uniquement les positions "+atelier+" "+selected.map(p=>p.reference).join(', ')+" du dossier "+order.reference+" ? Les retenues restent en place. Aucun démarrage."))return;
    lock(true);warn('');
    try{
      await api.post('/v2/workshop/orders/'+order.id+'/apply-route',{revision:order.revision,positions:Object.fromEntries(selected.map(p=>[p.id,p.route_target])),confirmations:Object.fromEntries(selected.map(p=>[p.id,p.route_confirmation]))});
      window.location.reload();
    }catch(e){warn(String(e.response?.data?.detail||"Échec de la mise à jour. Actualisez la fiche."));lock(false)}
  }
  const tasks=row.operations||[];
  const actual=new Set(tasks.map(t=>t.station));
  const configured=new Set(row.configured_route.map(t=>t.code));
  return <>
    <button className="wr-trigger" type="button" data-changed={changed} onClick={()=>dialog.current?.showModal()}>
      {changed?(bureau&&!rows.some(p=>p.route_candidate)?'Parcours conservé':'Gamme modifiée'):'Voir les postes'} · {atelier} ({row.configured_route.length})
    </button>
    <dialog className="wr-view" ref={dialog} aria-label="Postes de fabrication">
      <header><strong>Postes de fabrication · {atelier}</strong>
        <button type="button" onClick={()=>dialog.current.close()}>Fermer</button></header>
      {rows.length>1&&<label>Position <select value={row.id} disabled={busy} onChange={e=>{warn("");pick(rows[e.target.selectedIndex].id)}}>
        {rows.map(p=><option key={p.id} value={p.id}>{p.reference} · {p.material}{p.route_changed?(bureau?(p.route_candidate?(p.route_frozen?' · suite à valider':' · à actualiser'):' · conservée'):' · écart'):''}</option>)}
      </select></label>}
      <p>{row.route_changed?(bureau&&row.route_reason||'Cette position conserve des opérations de la gamme précédente.'):'Cette position suit la gamme actuelle.'}
      {personal?' Seules vos tâches affectées sont accessibles dans Mes fiches.':''}</p>
      {bureau&&changed&&<div className="wr-preview"><b>Aperçu {atelier} · aucune modification appliquée</b>
        <div>Positions à examiner · {eligible.map(p=>p.reference+(p.route_frozen?' (suite)':'')).join(', ')||'Aucune'}</div>
        {order&&preview&&selected.length>0&&<button type="button" disabled={busy} onClick={apply}>{row.route_frozen?'Valider la suite de '+row.reference:'Valider les positions non démarrées · '+selected.length+' · '+atelier}</button>}
        {error&&<p role="alert">{error}</p>}
        <div>{preview?(row.route_frozen?'Seule cette position sera actualisée.':'Les retenues du Bureau seront conservées.'):'Position conservée en l’état.'}</div>
      </div>}
      <div className="wr-lists">
        {!personal&&<section><h3>Opérations du dossier</h3><ol>{tasks.map(t=><li key={t.id}>{t.station_name||t.station} {!configured.has(t.station)&&<small>Ancien poste</small>}</li>)}</ol>
        {!tasks.length&&<p>Aucune opération visible.</p>}</section>}
        <section><h3>{preview?'Parcours proposé':'Gamme actuelle'} · {shown.length} postes</h3><ol>
          {shown.map((s,i)=><li key={s.code}>{s.name} {s.optional?<small>Sur demande</small>:preview&&i<row.route_frozen?<small>Conservé</small>:!personal&&!actual.has(s.code)&&<small>{preview?'Ajout':'Absent de la fiche'}</small>}{personal&&actual.has(s.code)&&<b> · Ma tâche</b>}</li>)}
        </ol></section>
      </div>
    </dialog>
  </>;
}

