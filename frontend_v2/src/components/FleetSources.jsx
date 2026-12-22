import FleetJournal from './FleetJournal';
import React, { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Clock, FileText, Link2, CheckCircle, RefreshCw } from 'lucide-react';
import api from '../services/api';
import './fleet-sources.css';

const euros = n => (n/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'});
function hours(ms) {
  const s = Math.floor(ms/1000);
  if(s<3600)return Math.floor(s/60)+' min'+(s%60?' '+s%60+' s':'');
  return Math.floor(s/3600)+' h '+String(Math.floor(s/60)%60).padStart(2,'0')+' min'+(s%60?' '+s%60+' s':'');
}
function SourceList({kind, vehicle, month}) {
  const labor = kind === 'activity';
  const [picked, pick] = useState(null);
  const [search, find] = useState('');
  const url = '/fleet/office/'+vehicle.id+'/sources/'+kind;
  const query = useQuery({ queryKey:['fleet-links',vehicle.id,kind,month],gcTime:0,retry:false,
    queryFn:async()=> (await api.get(url,{params:{month:month+'-01'}})).data });
  const bind = useMutation({mutationFn: id => api.post(url,{source_id:id,month:month+'-01'}),
    onSuccess:async()=>{pick(null);find('');await query.refetch();},
    onError:()=>{pick(null);query.refetch();}});
  const rows = query.isError?[]:query.data||[];
  const linked = rows.filter(r=>r.linked);
  const free = rows.filter(r=>!r.linked && [r.name,r.person,r.reference].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const value = r=>labor?r.elapsed_ms:r.amount_cents;
  const format = labor?hours:euros;
  const total = linked.reduce((sum,r)=>sum+value(r),0);
  const pending = rows.find(r=>!r.linked&&r.id===picked);
  const row = r=><div key={r.id} className="fs-entry">
    <div><b>{r.name}</b><small>{r.day.split('-').reverse().join('/')} · {labor?r.person:r.reference} · Nº {r.id}</small></div>
    <strong>{format(value(r))}</strong>
    {r.linked?<span className="fs-done"><CheckCircle/> Liée</span>:
      <button type="button" disabled={bind.isPending} onClick={()=>{bind.reset();pick(r.id);}}><Link2/> Rattacher</button>}
  </div>;
  return <article>
    <div className="fs-band"><div>{labor?<Clock/>:<FileText/>}{labor?'AUTRES · Temps interne':'Achats · Factures fournisseurs'}</div>
    <strong>{query.isError||query.isPending?'—':format(total)}</strong>
    <small>{labor?'Temps actif des tâches terminées, hors pauses':'Montants enregistrés dans Achats, hors annulations'}</small></div>
    {query.isError?<p role="alert">{query.error?.response?.status===403?'Accès réservé aux personnes habilitées.':'Lecture impossible.'} <button type="button" onClick={()=>query.refetch()}><RefreshCw/> Réessayer</button></p>:query.isPending?<p>Chargement…</p>:<>
      <h3>{labor?'Tâches rattachées':'Factures rattachées'} · {linked.length}</h3>
      {linked.length?linked.map(row):<p>Aucun rattachement sur ce mois.</p>}
      {bind.isError&&<p role="alert">{typeof bind.error?.response?.data?.detail==='string'?bind.error.response.data.detail:'Échec du rattachement. Vérifiez la liste.'}</p>}
      {bind.isSuccess&&<p role="status">Rattachement enregistré.</p>}
      {pending?<div className="fs-confirm">
        <h3>Confirmer pour {vehicle.name} · {vehicle.plate} ?</h3>
        <p>{pending.name} · {labor?pending.person:pending.reference} · {format(value(pending))}</p>
        <p>{labor?'Le temps de cette tâche sera attribué à ce véhicule.':'La facture entière sera attribuée à ce véhicule. Le paiement reste inchangé.'}</p>
        <button type="button" className="fs-submit" disabled={bind.isPending} onClick={()=>bind.mutate(pending.id)}>Confirmer</button>
        <button type="button" disabled={bind.isPending} onClick={()=>pick(null)}>Annuler</button>
      </div>:<>
        <h3>{labor?'Interventions terminées':'Factures disponibles'} · {free.length}</h3>
        <input type="search" aria-label={labor?'Tâche ou salarié':'Fournisseur ou référence'} placeholder={labor?'Tâche ou salarié':'Fournisseur ou référence'} value={search} onChange={e=>find(e.target.value)}/>
        {free.length?free.map(row):<p>Aucun résultat disponible.</p>}
      </>}
    </>}
  </article>
}
export default function FleetSources({vehicle,initialMonth,history=[]}){
  const [month,change] = useState(initialMonth||new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',timeZone:'Europe/Paris'}).format(new Date()));
  const invoices=useQuery({queryKey:['fleet-links',vehicle.id,'invoice',month],gcTime:0,retry:false,
    queryFn:async()=>(await api.get('/fleet/office/'+vehicle.id+'/sources/invoice',{params:{month:month+'-01'}})).data});
  const bills=invoices.isError?null:invoices.data?.filter(x=>x.linked).reduce((sum,x)=>sum+x.amount_cents,0);
  return <section className="fleet-sources">
    <div className="fs-top"><h2>Entretien et réparations</h2><b>{vehicle.name} · {vehicle.plate}</b>
      <input type="month" aria-label="Mois" value={month} onChange={e=>{if(/^\d{4}-\d{2}$/.test(e.target.value))change(e.target.value)}}/></div>
    <FleetJournal key={vehicle.id+month} {...{vehicle,month,history,bills}}/>
    <div className="fs-columns">{['activity','invoice'].map(kind=><SourceList key={vehicle.id+kind+month} {...{kind,vehicle,month}}/>)}</div>
    <p>Chaque tâche ou facture est rattachée à un seul véhicule. Les heures ne sont pas converties en euros.</p>
  </section>
}

