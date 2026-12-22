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

export default function BureauFile({order,onOpen,deliveries,onControl}) {
  const {user}=useAuth();
  const [tab,setTab]=useState(0);
  const [second,setSecond]=useState(false);
  const [expanded,setExpanded]=useState(null);
  const positions=order.positions;
  const tasks=positions.flatMap(p=>p.operations.map(t=>({p,t})));
  const review=order.bureau_review;
  const visa=review?.workshop_visa;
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
    <div className="bureau-tabs">{sections.map((s,i)=><button key={s} aria-pressed={tab===i} onClick={()=>setTab(i)}>{s}</button>)}</div>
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
    {tab===3 && <><p>{visa?.rework?'Reprise demandée':visa?.action==='approve'?'Visa accordé par '+visa.by:'Aucun visa enregistré'}</p>
      <p>{order.bureau_blockers?.length || 0} point(s) de contrôle en attente · {held.length} position(s) sous blocage technique</p>
      {order.bureau_blockers?.map((b,i)=><p key={i}>{b}</p>)}
      {held.map(p=><div className="bureau-row" key={p.id}><strong>{p.reference}</strong>{p.technical_hold.reasons?.join(' · ')}</div>)}
    </>}
    {tab===5 && (!deliveries?<p>Logistique indisponible.</p>:deliveries.length?deliveries.map(d=><div key={d.id} className="bureau-row"><strong>{d.title}</strong><span>{d.detail}</span>{Number.isInteger(d.saleId)&&userHasPermission(user,'SALES_VIEW')&&<Link to={'/sales/'+d.saleId}>Commande commerciale</Link>}</div>):<p>Aucun bon de livraison directement lié aux positions de ce dossier. Vérifiez la logistique avant de conclure à une absence de livraison.</p>)}
    {tab===4 && (pdf ? <>{sheet && <div className="bureau-tabs">
      <button aria-pressed={!second} onClick={()=>setSecond(false)}>{sheet.layout==='pvc-proges'?'Croquis':'Plan d’affaire'}</button>
      <button aria-pressed={second} onClick={()=>setSecond(true)}>{sheet.layout==='pvc-proges'?'Fiche de fabrication':'Bon d’atelier'}</button>
    </div>}<WorkshopPrivateDocument key={String(second)} sourceId={order.source_id} workshopTicket={!!sheet && second}/></> : <p>Aucun PDF source consultable.</p>)}
  </section>;
}
