import WorkshopRoute from './WorkshopRoute';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle, Lock, Clock, AlertTriangle, PlayCircle, PauseCircle, X } from 'lucide-react';
import { isClosed, isBlocked, isRunning, operationCanStart } from '../utils/workshopSignals';
import './bureau-matrix.css';

const phases = {
  done: ['Terminée', CheckCircle], live: ['En cours', PlayCircle], paused: ['Pause', PauseCircle],
  held: ['Retenue', Lock], locked: ['Verrouillée', Lock], blocked: ['Incident', AlertTriangle],
  ready: ['Disponible', ArrowRight], wait: ['Attente', Clock]
};
const station = t => t.station_name || t.station || 'Poste';
function buildRow(p, columns, draft) {
  const seen = new Map();
  const cells = new Map();
  let stopped = false;
  for (const t of p.operations.filter(x => !x.delivery && x.status !== 'CANCELLED')) {
    const name = station(t);
    const count = (seen.get(name) || 0) + 1;
    seen.set(name, count);
    const key = JSON.stringify([name,count]);
    const title = count === 1 ? name : name+' ('+count+')';
    columns.set(key,title);
    const hold = t.technical_hold || p.technical_hold;
    const phase = isClosed(t.status) ? 'done' : isBlocked(t.status) ? 'blocked' :
      hold ? (stopped ? 'locked' : 'held') : t.machine_running || isRunning(t.status) ? 'live' :
      t.status === 'PAUSED' ? 'paused' : !draft && operationCanStart(t) ? 'ready' : 'wait';
    if (phase === 'held') stopped = true;
    cells.set(key,{t,p,phase,hold,title});
  }
  return {p,cells};
}

function Detail({cell,operators,duration,close,position,manage}){
  const dialog=useRef(null);
  useEffect(()=>{
    const d=dialog.current;
    d.showModal();
    return ()=>d.close();
  },[]);
  const {p,t,phase,hold,title}=cell;
  const [label,Icon]=phases[phase];
  const reasons = p.technical_hold?.reasons || hold?.reasons || [];
  const instruction = [p.instructions,p.notes,t.instructions].filter(Boolean).join('\n');
  return <dialog ref={dialog} onCancel={close} aria-label="Détail du poste" className="bm-detail">
    <div className="bm-top"><h2>{p.reference} · {title}</h2><button aria-label="Fermer le détail" onClick={close}><X/></button></div>
    <div className={'bm-state '+phase}><Icon/>{t.machine_running && phase==='live'?'Cycle machine':label}</div>
    {hold&&<p className="red">Retenue Bureau · {reasons.join(' · ') || 'Voir le contrôle technique'}</p>}
    {isBlocked(t.status)&&<p className="red">{t.issue_notes || 'Motif à vérifier dans le dossier atelier'}</p>}
    <dl>{[
      ['Affectation',operators(t)],['Pièces bonnes',(t.completed_quantity??'—')+' / '+(t.quantity??'—')],
      ['Disponibles au poste',t.available_quantity],['Rebuts',t.scrap_quantity],['Temps hors lot',duration(t.active_seconds)],
      ['Temps machine',duration(t.machine_seconds)]
    ].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'—'}</dd></div>)}</dl>
    {instruction&&<p><b>Consignes</b><br/>{instruction}</p>}
    <div className="bm-top"><button onClick={()=>position(p)}>Fiche position</button><button className="chosen" onClick={manage}>Gérer le dossier</button></div>
  </dialog>;
}

export default function BureauMatrix({order,operators,duration,position,manage,children}){
  const [filter,setFilter]=useState('');
  const [focus,setFocus]=useState(null);
  const [page,setPage]=useState(0);
  const [cols,setCols]=useState(0);
  const [list,setList]=useState(false);
  const columns=new Map();
  const rows=order.positions.map(p=>buildRow(p,columns,order.status==='DRAFT'));
  const all=rows.flatMap(r=>[...r.cells.values()]);
  const active=focus!=null&&all.find(c=>c.t.id===focus);
  const count=key=>all.filter(c=>c.phase===key).length;
  const match=rows.filter(r=>!filter||[...r.cells.values()].some(c=>c.phase===filter));
  const pagination=(size,n,offset,fn,label)=>{
    const total=Math.max(1,Math.ceil(size/n));
    const at=Math.min(total-1,offset);
    return [at*n,total>1&&<div className="bm-pager">
      <button disabled={!at} aria-label={label+' précédents'} onClick={()=>fn(at-1)}>‹</button>
      {label} {at+1}/{total}
      <button disabled={at===total-1} aria-label={label+' suivants'} onClick={()=>fn(at+1)}>›</button></div>];
  };
  const [start,pages]=pagination(match.length,6,page,setPage,'Groupes de positions');
  const [first,groups]=pagination(columns.size,6,cols,setCols,'Postes');
  const visible=[...columns].slice(first,first+6);
  if(!all.length)return children;
  return <div className="bm">
    <div className="bm-top">
      <b>{count('done')} / {all.length} opérations de fabrication terminées</b>
      <span>Opérateur {duration(order.active_seconds)} · dont lots partagés {duration(order.shared_lot_seconds)} · Machine {duration(order.machine_seconds)}</span>
      <WorkshopRoute bureau order={order} positions={order.positions}/><button onClick={()=>setList(!list)}>{list?'Tableau des postes':'Liste détaillée'}</button>
    </div>
    {list ? children : <>
      <div className="bm-filters" aria-label="Filtrer les positions">
        {['','done','live','paused','held','blocked','ready','wait'].filter(k=>!k||count(k)||filter===k).map(k=>
          <button key={k} className={k} aria-pressed={filter===k} onClick={()=>{setFilter(k);setPage(0);setCols(0);}}>
            {k?phases[k][0]+' · '+count(k):'Tout voir'}</button>)}
      </div>
      {(pages||groups)&&<div className="bm-top">{pages}{groups}</div>}
      <div className="bm-grid" style={{'--n':visible.length}}>
        <div className="bm-head"><b>Position · Qté</b>{visible.map(([key,title])=><b key={key}>{title}</b>)}</div>
        {match.slice(start,start+6).map(({p,cells})=><div key={p.id} className="bm-row">
          <button className="bm-position" onClick={()=>position(p)}><b>{p.reference}</b><small>{p.material} · × {p.quantity}</small></button>
          {visible.map(([key,title])=>{
            const c=cells.get(key);
            if(!c)return <span key={key} className="bm-empty">—</span>;
            const {phase,t}=c;
            const [label,Icon]=phases[phase];
            const worker=t.assigned_display_name||t.assigned_to||t.team;
            return <button key={key} className={phase} aria-label={p.reference+' · '+title+' · '+label} onClick={()=>setFocus(t.id)}>
              <small className="bm-mobile">{title}</small>
              <span><Icon/>{phase!=='locked'&&label}</span>
              {phase==='held'?<small>Bureau</small>:phase!=='locked'&&phase!=='wait'&&<small>{t.completed_quantity??'—'} / {t.quantity??'—'}</small>}
              {worker&&['live','paused','blocked'].includes(phase)&&<small>{worker}</small>}
            </button>;
          })}
        </div>)}
      </div>
      {!match.length&&<p role="status">Aucune position dans cette sélection.</p>}
      <small>{match.length} / {rows.length} positions · Les cadenas gris indiquent les autres postes sous retenue.</small>
      {active&&<Detail {...{operators,duration,position,manage}} cell={active} close={()=>setFocus(null)}/>}
    </>}
  </div>;
}

