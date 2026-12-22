import api from '../services/api';
import {openPdfWithFeedback} from '../services/pdf';
import React,{useState} from 'react';
import {Link} from 'react-router-dom';
import {useAuth} from '../context/AuthContext';
import {userHasPermission} from '../utils/roleNavigation';
import WorkshopPrivateDocument from './WorkshopPrivateDocument';
import WorkshopPositionCard,{workshopStatusLabel} from './WorkshopPositionCard';
import {workshopDay,workshopPriorityLabel} from '../utils/workshopSignals';

const sections=['Positions','Temps et affectations','Consignes','Contrôle','Documents','Livraisons'];
function duration(s) {
  if (!Number.isFinite(s)) return '—';
  return [Math.floor(s/3600), Math.floor(s/60)%60, Math.floor(s)%60].map(n => String(n).padStart(2,'0')).join(':');
}
function operators(t) {
  const shares = t.quantity_shares?.map(s => s.operator+' ('+s.completed_quantity+'/'+s.quantity+')');
  return shares?.length ? shares.join(', ') : [t.assigned_display_name || t.assigned_to, t.team, ...(t.participant_usernames || [])].filter(Boolean).join(' · ') || 'Sans affectation';
}

function DeliveryForm({order,available,refresh}) {
  const [draft,setDraft]=useState(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [choosing,setChoosing]=useState(false);
  const path=id=>'/v2/logistics/workshop/'+order.id+'/'+id;
  const position=available.find(p=>p.id===draft?.id);
  const stale=draft&&(!position||draft.expected_revision!==order.revision);
  function failed(e) {
    const detail=e.response?.data?.detail;
    setError(typeof detail==='string'?detail:'Vérifiez les bons existants et actualisez le dossier avant de réessayer.');
  }
  async function prepare(p) {
    setBusy(true);setError('');setMessage('');
    try {
      const {data}=await api.get(path(p.id));
      setDraft({...data,id:p.id});setChoosing(false);
    } catch(e){failed(e)} finally {setBusy(false)}
  }
  async function create(event) {
    event.preventDefault();
    if (busy||stale||!draft) return;
    setBusy(true);setError('');
    try {
      const {id,...payload}=draft;
      const {data}=await api.post(path(id),payload);
      setMessage(data.reference+' créé · À planifier');setDraft(null);
      await refresh();
    } catch(e){failed(e)} finally {setBusy(false)}
  }
  const field=(key,label,max,required=true)=><label>{label}
    <input required={required} maxLength={max} value={draft[key]||''} disabled={busy}
      onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>;
  return <section className="bl-prepare" aria-label="Préparation de livraison">
    {message&&<p role="status">{message}</p>}
    {error&&<p role="alert">{error}</p>}
    {!draft&&!choosing&&available.length>0&&<div className="bureau-row">
      <button className="bureau-primary" disabled={busy} onClick={()=>available.length===1?prepare(available[0]):setChoosing(true)}>Préparer un bon de livraison</button>
      <span>Un bon par position, pour toute sa quantité.</span>
    </div>}
    {choosing&&<><h3>Quelle position faut-il livrer ?</h3><div className="bureau-tabs">
      {available.map(p=><button key={p.id} disabled={busy} onClick={()=>prepare(p)}>{p.reference} · Qté {p.quantity} · {p.material}</button>)}
      <button disabled={busy} onClick={()=>{setChoosing(false);setError('')}}>Annuler</button></div></>}
    {draft&&<form onSubmit={create}>
      {stale?<p role="alert">La fiche a changé. Annulez puis vérifiez les bons existants.</p>:<>
        <h3>Bon de livraison · {order.reference} · Position {position.reference}</h3>
        <p>{[position.material,position.system_type,position.color,position.width&&position.height&&position.width+' × '+position.height+' mm','Quantité '+position.quantity].filter(Boolean).join(' · ')}</p>
        <div className="bl-fields">{field('client_name','Destinataire',180)}{field('delivery_address','Adresse de livraison',450)}{field('contact_phone','Téléphone (facultatif)',50,false)}</div>
        <p>Vérifiez l’adresse de livraison, qui peut différer de la facturation. Le bon sera ajouté aux livraisons à planifier.</p>
      </>}
      <div className="bureau-row">
        <button type="button" disabled={busy} onClick={()=>{setDraft(null);setError('')}}>Annuler</button>
        {!stale&&<button className="bureau-primary" disabled={busy||!draft.delivery_address?.trim()||!draft.client_name?.trim()} type="submit">Créer le bon de livraison</button>}
      </div>
    </form>}
  </section>;
}

export default function BureauFile({order,refresh,onOpen,deliveries,onControl,initialTab=0}) {
  const {user}=useAuth();
  const [tab,setTab]=useState(initialTab);
  const [second,setSecond]=useState(false);
  const [expanded,setExpanded]=useState(null);
  const positions=order.positions;
  const tasks=positions.flatMap(p=>p.operations.map(t=>({p,t})));
  const review=order.bureau_review;
  const visa=review?.workshop_visa || order.visa || {};
  const redo=visa.rework;
  const approved=!!visa.approved&&!redo;
  const quality=redo?({RUNNING:'Reprise en cours',SUBMITTED:'Reprise à vérifier'}[redo.state]||'Reprise demandée'):
    approved?'Visa accordé':order.status==='AWAITING_VISA'?'Visa requis':order.status==='DRAFT'?'Brouillon':'Sans visa';
  const issues=deliveries?.filter(d=>['ISSUE','RETURNED'].includes(d.status)).length;
  const missing=deliveries?.some(d=>d.status==='DELIVERED'&&(!d.proof||!d.signed));
  const shipping=!deliveries?'Indisponible':!deliveries.length?'Aucun bon lié':issues?'Incident ou retour':missing?'Preuve à vérifier':
    deliveries.filter(d=>d.status==='DELIVERED').length+' / '+deliveries.length+' bons livrés';
  const date=v=>v?.slice(0,10).split('-').reverse().join('/');
  const checks=review?.quality_checks||[];
  const sheet=Object.values(review?.source?.manufacturing_positions || {})[0];
  const held=positions.filter(p=>p.technical_hold);
  const notes=positions.filter(p=>p.notes||p.instructions);
  const pdf=/^[a-f0-9]{64}$/.test(order.source_id||'');
  return <section className="bureau-panel" aria-label="Fiche Bureau">
    <div className="bureau-row"><div><h2>{order.reference} · AT-{order.id}</h2>
      <p>{order.client_name || 'Client non renseigné'} · {workshopStatusLabel(order.status)} · Révision {order.revision}</p>
      <p>Fin atelier {order.due_date?.slice(0,10).split('-').reverse().join('/') || 'non renseignée'} · Priorité {workshopPriorityLabel(order.priority)}</p></div>
      {order.status==='DRAFT' ? <button className="bureau-primary" onClick={onControl}>3 sur 3 · Contrôle Bureau</button>
        : <button className="bureau-primary" onClick={onOpen}>Gérer le dossier</button>}</div>
    <div className="bureau-tabs">{sections.map((s,i)=><button key={s} aria-pressed={tab===i} data-attention={i===3?!!redo||order.status==='AWAITING_VISA':i===5&&!!(issues||missing)} onClick={()=>setTab(i)}>{s}{i===3&&<small>{quality}</small>}{i===5&&<small>{shipping}</small>}</button>)}</div>
    {tab===0 && positions.map(p=><React.Fragment key={p.id}><div className="bureau-row position-line">
      <strong>{p.reference}</strong><span>Qté {p.quantity}</span><span>{[p.material,p.system_type,p.color].filter(Boolean).join(' · ')}</span>
      <span>{p.width && p.height ? p.width+' × '+p.height+' mm' : 'Dimensions non précisées'}</span>
      <strong className="red">{p.technical_hold && "Blocage technique"}</strong>
      <button aria-expanded={expanded===p.id} onClick={()=>setExpanded(expanded===p.id?null:p.id)}>{expanded===p.id?'Refermer':p.visual_url?'Voir le croquis':'Caractéristiques'}</button>
    </div>{expanded===p.id && <WorkshopPositionCard position={p} order={order} day={workshopDay()} showOperations={false}/>}</React.Fragment>)}
    {tab===1 && <><p>Temps opérateur {duration(order.active_seconds)} · dont lots partagés {duration(order.shared_lot_seconds)} · Machine {duration(order.machine_seconds)}</p>
      {!tasks.length && <p>Aucune opération.</p>}{tasks.map(({p,t})=><div key={t.id} className="bureau-row">
        <strong>{p.reference} · {t.station_name || t.station}</strong><span>{operators(t)}</span><span>Réalisé {t.completed_quantity}/{t.quantity} · Rebuts {t.scrap_quantity}</span>
        <span>Hors lot {duration(t.active_seconds)}</span>{t.status==='ISSUE' && <strong className="red">Bloqué · {t.issue_notes || 'Motif à consulter'}</strong>}
      </div>)}</>}
    {tab===2 && <>{order.notes && <p>{order.notes}</p>}{!order.notes&&!notes.length&&<p>Aucune consigne renseignée.</p>}
      {notes.map(p=><div key={p.id} className="bureau-row"><strong>{p.reference}</strong><span style={{whiteSpace:'pre-wrap'}}>{[p.instructions,p.notes].filter(Boolean).join('\n')}</span></div>)}</>}
    {tab===3 && <div className="bf-detail">
      <div className="bureau-row"><h3>{quality}</h3>
        {order.status!=='DRAFT'&&<button className="bureau-primary" onClick={onOpen}>Ouvrir le dossier atelier</button>}</div>
      {redo&&<><p><strong>{redo.positions?.join(', ')} · {redo.stations?.join(', ')}</strong> {redo.quantity && ' · Quantité par position '+redo.quantity} {redo.operator && ' · '+redo.operator}</p>
        <p>Motif · {redo.note}</p>{redo.correction&&<p>Correction signalée · {redo.correction}</p>}</>}
      {(approved||redo)&&<p>{[(redo||visa).by,date((redo||visa).at),approved&&visa.note].filter(Boolean).join(' · ')}</p>}
      {checks.length>0&&<ul>{checks.map(c=><li key={c.id}><b>{c.label}</b>
        {approved?(visa.checks?.includes(c.id)?'✓ Validé':'Non coché'):(c.required?'Obligatoire':'Facultatif')}{c.photo?' · Photo requise':''}</li>)}</ul>}
      <p>{order.bureau_blockers?.length || 0} point(s) de contrôle en attente · {held.length} position(s) sous blocage technique</p>
      {order.bureau_blockers?.map((b,i)=><p key={i}>{b}</p>)}
      {held.map(p=><div className="bureau-row" key={p.id}><strong>{p.reference}</strong>{p.technical_hold.reasons?.join(' · ')}</div>)}
      <div className="bureau-tabs"><button onClick={()=>setTab(5)}>Consulter les livraisons</button></div>
    </div>}
    {tab===5 && <div className="bf-detail">
      <div className="bureau-row"><h3>{shipping}</h3><button onClick={()=>setTab(3)}>Contrôle · {quality}</button>
        <Link className="bureau-primary" to="/manager?view=logistics&logisticsMenu=ship">Ouvrir la logistique</Link></div>
      {!approved&&<p className="orange">Visa atelier à vérifier avant toute expédition.</p>}
      {approved&&!held.length&&deliveries&&['ADMIN','MANAGER'].includes(user.role)&&
        <DeliveryForm order={order} refresh={refresh} available={positions.filter(p=>p.quantity>0&&!deliveries.some(d=>d.positionId===p.id))}/>}
      {!deliveries?<p>Logistique indisponible.</p>:deliveries.length?deliveries.map(d=><div key={d.id} className="bureau-row">
        <strong>{d.title}<br/>Position {positions.find(p=>p.id===d.positionId)?.reference}</strong>
        <span className={d.tone}><b>{{READY:'Prêt',ASSIGNED:'Planifié',IN_TRANSIT:'En route',DELIVERED:'Livré',ISSUE:'Incident',RETURNED:'Retour'}[d.status]||'À vérifier'}</b><br/>{d.detail}</span>
        <span>{date(d.planned)||'Date à préciser'}<br/>{d.driver||'Chauffeur à préciser'}</span>
        <span>{d.signed?'Signé le '+date(d.signed):'Signature non datée'}<br/>{d.proof?'Justificatif référencé':'Justificatif absent'}</span>
        {d.title?.startsWith('BL-AT-')&&<button onClick={()=>openPdfWithFeedback('/v2/pdf/delivery-note/'+d.id)}>Voir le PDF</button>}
        {Number.isInteger(d.saleId)&&userHasPermission(user,'SALES_VIEW')&&<Link to={'/sales/'+d.saleId}>Commande commerciale</Link>}
      </div>):<p>Aucun bon de livraison directement lié aux positions de ce dossier. Vérifiez les bons existants en logistique.</p>}
      {!!deliveries?.length&&<p>Seuls les bons liés aux positions figurent ici. Vérifiez les réserves et les justificatifs dans la logistique avant clôture.</p>}
    </div>}
    {tab===4 && (pdf ? <>{sheet && <div className="bureau-tabs">
      <button aria-pressed={!second} onClick={()=>setSecond(false)}>{sheet.layout==='pvc-proges'?'Croquis':'Plan d’affaire'}</button>
      <button aria-pressed={second} onClick={()=>setSecond(true)}>{sheet.layout==='pvc-proges'?'Fiche de fabrication':'Bon d’atelier'}</button>
    </div>}<WorkshopPrivateDocument key={String(second)} sourceId={order.source_id} workshopTicket={!!sheet && second}/></> : <p>Aucun PDF source consultable.</p>)}
  </section>;
}
