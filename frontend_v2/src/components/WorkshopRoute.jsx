import React,{useRef,useState} from 'react';

import './workshop-route.css';

export default function WorkshopRoute({positions,personal=false,bureau=false}){
  const dialog=useRef(null);
  const [picked,pick]=useState(null);
  const rows=positions.filter(p=>p.configured_route?.length && p.position_type!=='ACCESSORY');
  if(!rows.length)return null;
  const row=rows.find(p=>p.id===picked)||rows[0];
  const changed=rows.some(p=>p.route_changed);
  const candidates=rows.filter(p=>p.route_changed && p.route_candidate);
  const tasks=row.operations||[];
  const actual=new Set(tasks.map(t=>t.station));
  const configured=new Set(row.configured_route.map(t=>t.code));
  return <>
    <button className="wr-trigger" type="button" data-changed={changed} onClick={()=>dialog.current?.showModal()}>
      {changed?'Gamme modifiée':'Voir les postes'} · {row.material} ({row.configured_route.length})
    </button>
    <dialog className="wr-view" ref={dialog} aria-label="Postes de fabrication">
      <header><strong>Postes de fabrication · {row.material}</strong>
        <button type="button" onClick={()=>dialog.current.close()}>Fermer</button></header>
      {rows.length>1&&<label>Position <select value={row.id} onChange={e=>pick(rows[e.target.selectedIndex].id)}>
        {rows.map(p=><option key={p.id} value={p.id}>{p.reference} · {p.material}{p.route_changed?' · écart':''}</option>)}
      </select></label>}
      <p>{row.route_changed?'Cette position conserve son parcours d’origine. La nouvelle gamme concerne les prochains dossiers.':'Cette position suit la gamme actuelle.'}
      {personal?' Seules vos tâches affectées sont accessibles dans Mes fiches.':''}</p>
      {bureau&&changed&&<div className="wr-preview"><b>Aperçu · aucune modification appliquée</b>
        <div>Positions sans démarrage ni affectation à examiner · {candidates.map(p=>p.reference).join(', ')||'Aucune'}</div>
        <div>{row.route_candidate&&row.route_changed?'Les retenues du Bureau seront conservées.':'Position conservée en l’état.'}</div>
      </div>}
      <div className="wr-lists">
        {!personal&&<section><h3>Opérations du dossier</h3><ol>{tasks.map(t=><li key={t.id}>{t.station_name||t.station} {!configured.has(t.station)&&<small>Ancien poste</small>}</li>)}</ol>
        {!tasks.length&&<p>Aucune opération visible.</p>}</section>}
        <section><h3>Gamme actuelle · {row.configured_route.length} postes</h3><ol>
          {row.configured_route.map(s=><li key={s.code}>{s.name} {s.optional?<small>Sur demande</small>:!personal&&!actual.has(s.code)&&<small>Absent de la fiche</small>}{personal&&actual.has(s.code)&&<b> · Ma tâche</b>}</li>)}
        </ol></section>
      </div>
    </dialog>
  </>;
}

