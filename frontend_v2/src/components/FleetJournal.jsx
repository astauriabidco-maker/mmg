import React, { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import api from '../services/api';

const money = n => (n/100).toLocaleString('fr-FR',{style:'currency',currency:'EUR'});
const localDay = value => new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'}).format(new Date(value));
const kinds = ['Entretien','Réparation','Carburant','Péage','Assurance','Autre'];
const display = d => d.split('-').reverse().join('/');

export default function FleetJournal({vehicle,month,history,bills}) {
  const url='/fleet/office/'+vehicle.id+'/entries';
  const [form,setForm]=useState(null);
  const [error,warn]=useState('');
  const [page,setPage]=useState(0);
  const q=useQuery({queryKey:['fleet-journal',vehicle.id,month],gcTime:0,retry:false,
    queryFn:async()=>(await api.get(url,{params:{month:month+'-01'}})).data});
  const save=useMutation({mutationFn:({path,body})=>api.post(url+path,body),
    onSuccess:async()=>{setForm(null);setPage(0);warn('');await q.refetch();},
    onError:e=>warn(typeof e.response?.data?.detail==='string'?e.response.data.detail:'Enregistrement impossible, vérifiez les données.')});
  if(q.isError)return <p role="alert">{q.error.response?.status===403?'Accès aux dépenses réservé aux personnes habilitées.':'Journal indisponible.'}</p>;
  if(!q.data)return <p>Chargement des interventions…</p>;
  const records=[...q.data].sort((a,b)=>a.state===b.state?(a.state==='PLANNED'?a.day.localeCompare(b.day):b.day.localeCompare(a.day)):Number(b.state==='PLANNED')-Number(a.state==='PLANNED'));
  const paid=records.filter(r=>r.state==='EXPENSE');
  const cents=paid.reduce((s,x)=>s+x.cents,0)+(bills||0);
  const distance=history.filter(t=>t.end && localDay(t.end).startsWith(month)&&t.arrival?.km!=null&&t.departure?.km!=null)
    .reduce((n,t)=>n+Math.max(0,t.arrival.km-t.departure.km),0);
  const now=localDay(Date.now());
  function open(type,entry){warn('');setForm({type,entry,id:crypto.randomUUID()});}
  function submit(e){
    e.preventDefault();
    const f=Object.fromEntries(new FormData(e.currentTarget));
    if(form.entry)save.mutate({path:'/'+form.entry.id+'/complete',body:{day:f.day,km:Number(f.km)}});
    else save.mutate({path:'',body:{...f,request_id:form.id,planned:form.type==='plan',cents:Math.round(Number(f.cents)*100)}});
  }
  async function download(r){
    try{
      const data=(await api.get(url+'/'+r.id+'/receipt',{responseType:'blob'})).data;
      const link=document.createElement('a');
      link.href=URL.createObjectURL(data);link.download='justificatif-'+r.id;
      const bytes=new Uint8Array(await data.slice(0,1).arrayBuffer());
      link.download+=bytes[0]===37?'.pdf':bytes[0]===137?'.png':'.jpg';
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    }catch{warn('Téléchargement impossible.');}
  }
  const planning=form?.type==='plan';
  return <div className="fj">
    <div className="fj-head">
      <div><small>Dépenses enregistrées</small><strong>{bills==null?'—':money(cents)}</strong></div>
      <div><small>Trajets restitués</small><strong>{distance.toLocaleString('fr-FR')} km</strong></div>
      <div><small>Coût par km</small><strong>{bills!=null&&distance?money(cents/distance):'—'}</strong></div>
      <button type="button" disabled={save.isPending} onClick={()=>open('plan')}>Planifier une intervention</button>
      <button type="button" className="fs-submit" disabled={save.isPending} onClick={()=>open('cost')}>Ajouter une dépense</button>
    </div>
    <p>Factures liées et frais hors factures du mois, divisés par les kilomètres des trajets restitués ce mois-ci. Devis et heures internes exclus.</p>
    {form&&<form key={form.id} onSubmit={submit}>
      <h3>{form.entry?'Terminer · '+form.entry.title:planning?'Planifier une intervention':'Dépense hors facture fournisseur'}</h3>
      <p>{planning?'Le rendez-vous ne suspend pas les départs. Utilisez la fiche du véhicule pour l’immobiliser.':'Rattachez les factures fournisseurs dans Achats ci-dessous, sans ressaisir leur montant.'}</p>
      <div className="fj-fields">
        <label>Date<input name="day" type="date" required min={planning?now:month+'-01'} max={planning?undefined:now.slice(0,7)===month?now:new Date(Date.UTC(+month.slice(0,4),+month.slice(5),0)).toISOString().slice(0,10)} defaultValue={planning||month===now.slice(0,7)?now:month+'-01'}/></label>
        {form.entry?<label>Kilométrage<input name="km" type="number" min="0" max="9999999" defaultValue={vehicle.km} required/></label>:<>
          <label>Catégorie<select name="kind">{kinds.slice(0,planning?2:6).map(k=><option key={k}>{k}</option>)}</select></label>
          <label>Libellé<input name="title" maxLength={120} required/></label>
          <label>Prestataire<input name="vendor" maxLength={120} required/></label>
          <label>{planning?'Devis':'Montant'} (€)<input name="cents" type="number" step=".01" min={planning?0:0.01} max="999999.99" required/></label>
          {!planning&&<label>Référence du ticket<input name="reference" maxLength={80} required/></label>}
        </>}
      </div>
      <button disabled={save.isPending}>Enregistrer</button> <button type="button" className="fo-secondary" disabled={save.isPending} onClick={()=>{setForm(null);warn('')}}>Annuler</button>
    </form>}
    {error&&<p role="alert">{error}</p>}
    <h3>Interventions prévues et journal du mois</h3>
    {!records.length&&<p>Aucune intervention ou dépense hors facture.</p>}
    {records.slice(page*4,page*4+4).map(r=><div className="fs-entry" key={r.id}>
      <div><b>{r.title}</b><small>{display(r.day)} · {r.vendor} · {r.kind} {r.reference}</small></div>
      {r.state==='DONE'?<b>Terminée · {r.km} km</b>:<b>{r.state==='PLANNED'?'Devis · ':''}{money(r.cents)}</b>}
      {r.state==='PLANNED'&&<button type="button" disabled={save.isPending} onClick={()=>open('close',r)}>Terminer</button>}
      {r.state==='EXPENSE'&&(r.has_file?<button type="button" onClick={()=>download(r)}>Justificatif</button>:<label className="fj-file">Joindre un ticket<input aria-label="Joindre le justificatif" type="file" accept=".jpeg,.jpg,.png,.pdf" disabled={save.isPending} onChange={e=>{
        const file=e.target.files[0];if(!file)return;
        if(file.size>4000000)return warn('Limite de 4 Mo.');
        save.mutate({path:'/'+r.id+'/receipt',body:file});
      }}/></label>)}
    </div>)}
    {records.length>4&&<div><button disabled={!page} onClick={()=>setPage(page-1)}>Précédent</button><button disabled={(page+1)*4>=records.length} onClick={()=>setPage(page+1)}>Suivant</button></div>}
  </div>
}

