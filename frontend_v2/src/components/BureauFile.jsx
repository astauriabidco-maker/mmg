import WorkshopSubcontract from './WorkshopSubcontract';
import BureauMatrix from './BureauMatrix';
import {hasRemainder} from '../utils/bureauQueues';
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

function CloseWithoutDelivery({order,refresh}) {
  const [revision,setRevision]=useState(null);
  const [reason,setReason]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  if(revision===null)return <button type="button" onClick={()=>setRevision(order.revision)}>Clôturer sans livraison</button>;
  async function close(){
    if(!reason.trim()||busy||revision!==order.revision)return;
    setBusy(true);
    try{
      await api.post('/v2/logistics/workshop/'+order.id+'/close-without-delivery',
        {expected_revision:revision,reason:reason.trim()});
      await refresh();
    }catch(e){
      const detail=e.response?.data?.detail;
      setError(typeof detail==='string'?detail:'Clôture non confirmée. Actualisez le dossier.');
    }finally{setBusy(false)}
  }
  return <section className="bureau-panel" aria-label="Clôturer sans livraison">
    <h3>Clôturer sans livraison · {order.reference}</h3>
    <p>Le dossier quittera la file des livraisons. Le visa et l’historique seront conservés. Aucun bon ne pourra être créé.</p>
    <label>Motif obligatoire
      <textarea required maxLength={500} rows={3} style={{display:'block',width:'100%',padding:12}}
        disabled={busy} value={reason} onChange={e=>setReason(e.target.value)}/>
    </label>
    {revision!==order.revision && <p role="alert">Dossier modifié. Annulez puis vérifiez la nouvelle révision.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="bureau-row">
      <button disabled={busy} onClick={()=>{setRevision(null);setReason('');setError('')}}>Annuler</button>
      <button className="bureau-primary" disabled={busy||!reason.trim()||revision!==order.revision} onClick={close}>Confirmer la clôture sans livraison</button>
    </div>
  </section>;
}

function DeliveryForm({order,refresh,deliveriesExist}) {
  const [draft,setDraft]=useState(null);
  const [partial,setPartial]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [done,setDone]=useState('');
  const [page,setPage]=useState(0);
  const path='/v2/logistics/workshop/'+order.id;
  React.useEffect(()=>{
    const abort=new AbortController();
    api.get(path,{signal:abort.signal}).then(({data})=>{
      if(!abort.signal.aborted)setDraft({...data,quantities:Object.fromEntries(data.lines.map(r=>[r.id,r.quantity]))});
    }).catch(e=>{if(!abort.signal.aborted)setError(e.response?.data?.detail||'Brouillon indisponible.')});
    return ()=>abort.abort();
  },[path]);
  if(done)return <p role="status">{done} · À planifier</p>;
  if(!draft)return <p role="status">{error||'Préparation du bon…'}</p>;
  const {lines,...payload}=draft;
  const total=lines.reduce((n,r)=>n+r.quantity,0);
  const count=lines.reduce((n,r)=>n+Number(draft.quantities[r.id]),0);
  const invalid=order.revision!==draft.expected_revision||!count||lines.some(r=>{
    const v=draft.quantities[r.id];return !Number.isInteger(v)||v<0||v>r.quantity;
  });
  async function send(preview) {
    if(busy||invalid)return;
    setBusy(true);setError('');
    try {
      if(preview){
        const {data}=await api.post(path+'/preview',payload,{responseType:'blob'});
        const url=URL.createObjectURL(data);
        const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.click();
        setTimeout(()=>URL.revokeObjectURL(url),60000);
      }else{
        const {data}=await api.post(path,payload);
        setDone(data.reference+' créé');
        await refresh();
      }
    }catch(e){
      const detail=e.response?.data?.detail;
      setError(typeof detail==='string'?detail:'Vérifiez les bons existants et actualisez le dossier.');
    }finally{setBusy(false)}
  }
  const field=(key,label,max)=><label>{label}<input disabled={busy} maxLength={max} value={draft[key]||''}
    onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>;
  return <section className="bl-prepare" aria-label="Bon à valider">
    <div className="bl-box">
      <div className="bureau-row"><h3>Brouillon · {order.reference} · {count} / {total} pièces</h3>
        <button disabled={busy} onClick={()=>{
          if(partial)setDraft({...draft,quantities:Object.fromEntries(lines.map(r=>[r.id,r.quantity]))});
          setPartial(!partial);
        }}>{partial?'Reprendre toutes les quantités':'Préparer une livraison partielle'}</button>
      </div>
      <div className="bl-positions">{lines.slice(page*4,page*4+4).map(r=><div key={r.id} className="bl-line">
        <b>{r.reference}</b><span>{r.label}</span>
        {partial?<label>À livrer <input type="number" disabled={busy} min="0" max={r.quantity} step="1" aria-label={'Quantité '+r.reference}
          value={draft.quantities[r.id]} onChange={e=>setDraft({...draft,quantities:{...draft.quantities,[r.id]:e.target.value===''?'':Number(e.target.value)}})}/> / {r.quantity}</label>:<b>Qté {r.quantity}</b>}
      </div>)}</div>
      {lines.length>4&&<div className="bureau-tabs"><button disabled={!page} onClick={()=>setPage(page-1)}>Précédent</button>
        {page+1} / {Math.ceil(lines.length/4)}<button disabled={(page+1)*4>=lines.length} onClick={()=>setPage(page+1)}>Suivant</button></div>}
      <div className="bl-fields">{field('client_name','Destinataire',180)}{field('delivery_address','Adresse de livraison',450)}{field('contact_phone','Téléphone (facultatif)',50)}</div>
      <p>{order.revision!==draft.expected_revision?'Dossier modifié. Fermez puis rouvrez Livraisons.':invalid?'Vérifiez les quantités de chaque page.':(total===count?(deliveriesExist?'Tout le reliquat sélectionné':'Toutes les pièces du bon sélectionnées'):(total-count)+(total-count===1?' pièce restante':' pièces restantes'))+' · Vérifiez le destinataire et l’adresse avant validation.'}</p>
      {error&&<p role="alert">{error}</p>}
      <div className="bureau-row">
        <button disabled={busy||invalid} onClick={()=>send(true)}>Afficher le PDF</button>
        <button className="bureau-primary" disabled={busy||invalid||!draft.delivery_address?.trim()||!draft.client_name?.trim()} onClick={()=>send(false)}>Valider le bon de livraison</button>
      </div>
    </div>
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
  const signedByPosition=visa.position_visas||{};
  const visaCount=Object.keys(signedByPosition).length;
  const redo=visa.rework;
  const approved=!!visa.approved&&!redo;
  const quality=redo?({RUNNING:'Reprise en cours',SUBMITTED:'Reprise à vérifier'}[redo.state]||'Reprise demandée'):
    approved?'Visa accordé':visaCount?'Visa partiel · '+visaCount+' / '+positions.length:order.status==='AWAITING_VISA'?'Visa requis':order.status==='DRAFT'?'Brouillon':'Sans visa';
  const issues=deliveries?.filter(d=>['ISSUE','RETURNED'].includes(d.status)).length;
  const missing=deliveries?.some(d=>d.status==='DELIVERED'&&(!d.proof||!d.signed&&!d.receipt));
  const readyPositions=positions.filter(p=>(approved||signedByPosition[p.id])&&!p.technical_hold);
  const covered=d=>d.lines?.length?d.lines.every(l=>readyPositions.some(p=>p.id===l.id)):approved;
  const pending=deliveries&&hasRemainder({...order,positions:readyPositions},deliveries);
  const closure=review?.delivery_closure;
  const shipping=closure?'Clôturé sans livraison':pending?(deliveries.length?'Reliquat à préparer':'Brouillon à valider'):!deliveries?'Indisponible':!deliveries.length?'Aucun bon lié':issues?'Incident ou retour':missing?'Preuve à vérifier':
    deliveries.filter(d=>d.status==='DELIVERED').length+' / '+deliveries.length+' bons livrés';
  const totalPieces=positions.reduce((n,p)=>n+p.quantity,0);
  const completed=deliveries?.filter(d=>d.status==='DELIVERED')||[];
  const known=deliveries && completed.every(d=>d.lines?.length);
  const delivered=positions.reduce((n,p)=>n+Math.min(p.quantity,completed.flatMap(d=>d.lines||[])
    .filter(l=>l.id===p.id).reduce((sum,l)=>sum+l.quantity,0)),0);
  const allDelivered=known && totalPieces>0 && delivered===totalPieces;
  const deliveryLabel=closure?'Clôturé sans livraison':issues?'Incident de livraison':!known?'Livraison à vérifier':
    allDelivered?'Livraison complète':delivered?'Livraison partielle':deliveries.length?'Livraison en attente':'Aucune livraison';
  const date=v=>v?.slice(0,10).split('-').reverse().join('/');
  const checks=review?.quality_checks||[];
  const sheet=Object.values(review?.source?.manufacturing_positions || {})[0];
  // After transmission only live holds apply, even if a draft decision remains.
  const deferred=new Set(order.status==='DRAFT'
    ? (review?.review?.positions || []).filter(r=>r.defer_technical_validation===true).map(r=>r.reference)
    : []);
  const held=positions.filter(p=>p.technical_hold || deferred.has(p.reference));
  const notes=positions.filter(p=>p.notes||p.instructions);
  const pdf=/^[a-f0-9]{64}$/.test(order.source_id||'');
  return <section className="bureau-panel" aria-label="Fiche Bureau">
    <div className="bureau-row"><div><h2>{order.reference} · AT-{order.id}</h2>
      <p>{order.client_name || 'Client non renseigné'} · {order.status==='DONE'?'Fabrication terminée':workshopStatusLabel(order.status)} · Révision {order.revision}</p>
      {(order.status==='DONE'||deliveries?.length>0) && <p aria-label="Suivi de livraison">
        <strong className={issues||missing?'red':allDelivered||closure?'':'orange'}>{deliveryLabel}</strong>
        {known && !closure && <> · {delivered} / {totalPieces} {totalPieces===1?'pièce livrée':'pièces livrées'}
          {!allDelivered && <> · {totalPieces-delivered} à livrer</>}</>}
        {missing && ' · Justificatif à vérifier'}
      </p>}
      <p>Fin atelier {order.due_date?.slice(0,10).split('-').reverse().join('/') || 'non renseignée'} · Priorité {workshopPriorityLabel(order.priority)}</p></div>
      {!['DRAFT','CANCELLED'].includes(order.status)&&<WorkshopSubcontract orderId={order.id} onChange={refresh}/>}
      {order.status==='DRAFT' ? <button className="bureau-primary" onClick={onControl}>3 sur 3 · Contrôle Bureau</button>
        : <button className="bureau-primary" onClick={onOpen}>Gérer le dossier</button>}</div>
    <div className="bureau-tabs">{sections.map((s,i)=><button key={s} aria-pressed={tab===i} data-attention={i===3?!!redo||order.status==='AWAITING_VISA':i===5&&!!(issues||missing)} onClick={()=>setTab(i)}>{s}{i===3&&<small>{quality}</small>}{i===5&&<small>{shipping}</small>}</button>)}</div>
    {tab===0 && positions.map(p=><React.Fragment key={p.id}><div className="bureau-row position-line">
      <strong>{p.reference}</strong><span>Qté {p.quantity}</span><span>{[p.material,p.system_type,p.color].filter(Boolean).join(' · ')}</span>
      <span>{p.width && p.height ? p.width+' × '+p.height+' mm' : 'Dimensions non précisées'}</span>
      <strong className="red">{held.includes(p) && "Blocage technique"}</strong>
      <button aria-expanded={expanded===p.id} onClick={()=>setExpanded(expanded===p.id?null:p.id)}>{expanded===p.id?'Refermer':p.visual_url?'Voir le croquis':'Caractéristiques'}</button>
    </div>{expanded===p.id && <WorkshopPositionCard position={p} order={order} day={workshopDay()} showOperations={false}/>}</React.Fragment>)}
    {tab===1 && <BureauMatrix order={order} duration={duration} operators={operators} manage={order.status==='DRAFT'?onControl:onOpen}
      position={p=>{setExpanded(p.id);setTab(0);}}><p>Temps opérateur {duration(order.active_seconds)} · dont lots partagés {duration(order.shared_lot_seconds)} · Machine {duration(order.machine_seconds)}</p>
      {!tasks.length && <p>Aucune opération.</p>}{tasks.map(({p,t})=><div key={t.id} className="bureau-row">
        <strong>{p.reference} · {t.station_name || t.station}</strong><span>{operators(t)}</span><span>Réalisé {t.completed_quantity}/{t.quantity} · Rebuts {t.scrap_quantity}</span>
        <span>Hors lot {duration(t.active_seconds)}</span>{t.status==='ISSUE' && <strong className="red">Bloqué · {t.issue_notes || 'Motif à consulter'}</strong>}
      </div>)}</BureauMatrix>}
    {tab===2 && <>{order.notes && <p>{order.notes}</p>}{!order.notes&&!notes.length&&<p>Aucune consigne renseignée.</p>}
      {notes.map(p=><div key={p.id} className="bureau-row"><strong>{p.reference}</strong><span style={{whiteSpace:'pre-wrap'}}>{[p.instructions,p.notes].filter(Boolean).join('\n')}</span></div>)}</>}
    {tab===3 && <div className="bf-detail">
      <div className="bureau-row"><h3>{quality}</h3>
        {order.status!=='DRAFT'&&<button className="bureau-primary" onClick={onOpen}>Ouvrir le dossier atelier</button>}</div>
      {redo&&<><p><strong>{redo.positions?.join(', ')} · {redo.stations?.join(', ')}</strong> {redo.quantity && ' · Quantité par position '+redo.quantity} {redo.operator && ' · '+redo.operator}</p>
        <p>Motif · {redo.note}</p>{redo.correction&&<p>Correction signalée · {redo.correction}</p>}</>}
      {visaCount>0&&positions.map(p=>{
        const signature=signedByPosition[p.id];
        return <div key={p.id} className="bureau-row"><strong>{p.reference} · {p.material}</strong>
          {signature?<div><strong>{signature.bureau?'Remplacement Bureau':'Visa atelier'} · {signature.by} · {date(signature.at)}</strong>
            <p>{signature.note}</p><small>{checks.filter(c=>signature.checks?.includes(c.id)).map(c=>c.label).join(' · ')}</small>
          </div>:<span>Visa en attente</span>}</div>;
      })}
      {(approved&&!visaCount||redo)&&<p>{[(redo||visa).by,date((redo||visa).at),approved&&visa.note].filter(Boolean).join(' · ')}</p>}
      {!visaCount&&checks.length>0&&<ul>{checks.map(c=><li key={c.id}><b>{c.label}</b>
        {approved?(visa.checks?.includes(c.id)?'✓ Validé':'Non coché'):(c.required?'Obligatoire':'Facultatif')}{c.photo?' · Photo requise':''}</li>)}</ul>}
      <p>{order.bureau_blockers?.length || 0} point(s) de contrôle en attente · {held.length} position(s) sous blocage technique</p>
      {held.map(p=><div className="bureau-row" key={p.id}>
        <strong className="red">{p.reference} · Blocage technique</strong>
        <span>{p.technical_hold?.reasons?.join(' · ') || 'Démarrage bloqué à la transmission, en attente de validation technique du Bureau.'}</span>
      </div>)}
      {order.bureau_blockers?.map((b,i)=><p key={i}>{b}</p>)}
      <div className="bureau-tabs"><button onClick={()=>setTab(5)}>Consulter les livraisons</button></div>
    </div>}
    {tab===5 && <div className="bf-detail">
      <div className="bureau-row bl-heading"><h3>{shipping}</h3><button onClick={()=>setTab(3)}>Contrôle · {quality}</button>
        <Link className="bureau-primary" to="/manager?view=logistics&logisticsMenu=ship">Ouvrir la logistique</Link></div>
      {!approved&&<p className="orange">Visa atelier à vérifier avant toute expédition.</p>}
      {pending&&['ADMIN','MANAGER'].includes(user.role)&&
        <DeliveryForm deliveriesExist={deliveries.length>0} key={deliveries.map(d=>d.id).join('-')} order={order} refresh={refresh}/>}
      {closure && <section role="status"><strong>Clôture par {closure.by} · Révision {closure.revision}</strong>
        <p>{new Date(/Z$|[+-]\d\d:\d\d$/.test(closure.at)?closure.at:closure.at+'Z').toLocaleString('fr-FR')} · {closure.reason}</p></section>}
      {pending && approved && order.status==='DONE' && !deliveries.length && ['ADMIN','MANAGER'].includes(user.role) &&
        <CloseWithoutDelivery order={order} refresh={refresh}/>}
      {!deliveries?<p>Logistique indisponible.</p>:deliveries.length?deliveries.map(d=><div key={d.id} className="bureau-row">
        <strong>{d.title}<br/>{d.lines?.length?d.lines.map(l=>l.reference+' × '+l.quantity).join(' · '):'Position '+positions.find(p=>p.id===d.positionId)?.reference}</strong>
        <span className={d.tone}><b>{{READY:'Prêt',ASSIGNED:'Planifié',IN_TRANSIT:'En route',DELIVERED:'Livré',ISSUE:'Incident',RETURNED:'Retour'}[d.status]||'À vérifier'}</b><br/>{d.detail}</span>
        <span>{date(d.planned)||'Date à préciser'}<br/>{d.pickup?'Enlèvement externe':d.driver||'Chauffeur à préciser'}</span>
        <span>{d.receipt?'Réception · '+d.receipt.proof:d.signed?'Signé le '+date(d.signed):'Signature non datée'}<br/>{d.proof?'Justificatif référencé':'Justificatif absent'}</span>
        {d.status==='READY'&&covered(d)&&<Link className="bureau-primary" to={'/manager?view=logistics&logisticsMenu=ship&bon='+d.id}>Planifier la livraison</Link>}
        {d.title?.startsWith('BL-AT-')&&(covered(d)||d.status==='DELIVERED')&&<button onClick={()=>openPdfWithFeedback('/v2/pdf/delivery-note/'+d.id)}>Voir le PDF</button>}
        {Number.isInteger(d.saleId)&&userHasPermission(user,'SALES_VIEW')&&<Link to={'/sales/'+d.saleId}>Commande commerciale</Link>}
      </div>):pending||closure?null:<p>Aucun bon de livraison directement lié aux positions de ce dossier. Vérifiez les bons existants en logistique.</p>}
      {!!deliveries?.length&&<p>Seuls les bons liés aux positions figurent ici. Vérifiez les réserves et les justificatifs dans la logistique avant clôture.</p>}
    </div>}
    {tab===4 && (pdf ? <>{sheet && <div className="bureau-tabs">
      <button aria-pressed={!second} onClick={()=>setSecond(false)}>{sheet.layout==='pvc-proges'?'Croquis':'Plan d’affaire'}</button>
      <button aria-pressed={second} onClick={()=>setSecond(true)}>{sheet.layout==='pvc-proges'?'Fiche de fabrication':'Bon d’atelier'}</button>
    </div>}<WorkshopPrivateDocument key={String(second)} sourceId={order.source_id} workshopTicket={!!sheet && second}/></> : <p>Aucun PDF source consultable.</p>)}
  </section>;
}

