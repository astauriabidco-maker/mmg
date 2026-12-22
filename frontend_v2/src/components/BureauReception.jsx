import React from 'react';
import {FolderOpen,ClipboardList,Lock,ChevronRight} from 'lucide-react';
import {workshopName,dateLabel,plural} from '../utils/bureauPlanning';
import './bureau-reception.css';

const stages={held:['Sous retenue','Examiner'],fix:['À vérifier','Contrôler'],check:['À valider','Vérifier'],resume:['Brouillon','Reprendre']};
export default function BureauReception({rows,params,setParams,open}){
  const q=params.get('q')||'', shop=params.get('atelier')||'', status=params.get('etat')||'';
  const update=changes=>setParams({...Object.fromEntries(params),page:'1',...changes},{replace:true});
  const scopes=[['all','Tous les dossiers',FolderOpen,rows],['before','Avant transmission',ClipboardList,rows.filter(r=>r.stage!=='held')],
    ['held','Retenues en atelier',Lock,rows.filter(r=>r.stage==='held')]];
  const [scope,,,pool]=scopes.find(([id])=>id===params.get('scope'))||scopes[0];
  const matches=pool.filter(r=>(!shop||r.materials.includes(shop))&&(!status||status===r.stage)&&r.search.includes(q.trim().toLowerCase()));
  const pages=Math.max(1,Math.ceil(matches.length/6)), page=Math.max(1,Math.min(pages,parseInt(params.get('page'),10)||1));
  const options=[...new Set(rows.flatMap(r=>r.materials).concat(shop||[]))].sort();
  return <section className="br-inbox">
    <div className="br-groups">{scopes.map(([k,label,Icon,items])=><button key={k} className={k} aria-pressed={k===scope}
      onClick={()=>update({scope:k,etat:''})}><Icon/>{label}<b>{items.length}</b></button>)}</div>
    <div className="br-fields">
      <input aria-label="Rechercher un dossier" type="search" value={q} placeholder="Client, référence ou position…" onChange={e=>update({q:e.target.value})}/>
      <select aria-label="Atelier" value={shop} onChange={e=>update({atelier:e.target.value})}><option value="">Tous les ateliers</option>{options.map(m=><option key={m} value={m}>{workshopName(m)}</option>)}</select>
      <select aria-label="Statut du dossier" value={status} onChange={e=>update({etat:e.target.value})}><option value="">Tous les statuts</option>{Object.entries(stages).filter(([id])=>pool.some(r=>r.stage===id)||status===id).map(([id,[label]])=><option key={id} value={id}>{label}</option>)}</select>
    </div>
    <div className="br-grid">
      <div className="br-row br-heading">{['Chantier','Atelier','Statut','À faire','Fin atelier','Action'].map(t=><span key={t}>{t}</span>)}</div>
      {matches.slice((page-1)*6,page*6).map(r=><div className="br-row" key={r.id}>
        <strong>{r.title}<small>{r.client}</small></strong>
        <b>{r.materials.map(workshopName).join(' · ')||'À préciser'}</b>
        <span className={'br-tag '+r.stage}>{stages[r.stage][0]}</span>
        <div>{r.detail}<small>{r.stage==='held'?'Transmis · '+r.affected.join(', '):plural(r.positions,'position')+' · '+plural(r.quantity,'ouvrage')}</small></div>
        <span><span className="br-mobile">Fin atelier · </span>{dateLabel(r.due)}</span>
        <button aria-label={stages[r.stage][1]+' '+r.title} onClick={()=>open(r.id,r.stage==='held')}>{stages[r.stage][1]}<ChevronRight/></button>
      </div>)}
      {!matches.length&&<div className="br-empty">Aucun dossier dans cette sélection. <button onClick={()=>setParams({file:'review'})}>Tout afficher</button></div>}
    </div>
    <div className="br-footer"><span aria-live="polite">{plural(matches.length,'dossier')} · Après transmission, seules les retenues techniques restent ici.</span>
      {pages>1&&<><button disabled={page===1} onClick={()=>update({page:String(page-1)})}>Précédent</button><b>{page} / {pages}</b><button disabled={page===pages} onClick={()=>update({page:String(page+1)})}>Suivant</button></>}
    </div>
  </section>;
}

