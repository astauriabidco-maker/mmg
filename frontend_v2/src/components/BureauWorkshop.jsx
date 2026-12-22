import React from 'react';
import {Activity,CalendarDays,Users,AlertOctagon,ClipboardCheck,ArrowLeft,ChevronRight,Search,RefreshCw} from 'lucide-react';
import {planRows,workshopName,dateLabel} from '../utils/bureauPlanning';
import {userHasPermission} from '../utils/roleNavigation';

const colors={ALU:'#0879b0',PVC:'#00887f',ACIER:'#7057b5',VOLET_ROULANT:'#ba6000',PLIAGE:'#43789a'};
const date=new Intl.DateTimeFormat('fr-FR',{dateStyle:'full',timeZone:'Europe/Paris'});
const unassigned=t=>!t.assigned_to&&!t.assigned_display_name&&!t.team&&!t.quantity_shares?.length;
const canOrganize=r=>['TO_ASSIGN','ASSIGNED','IN_PROGRESS'].includes(r.order.status);
const matches=(o,q)=>[o.reference,'AT-'+o.id,o.atelier_reference,o.client_name,o.commercial_reference,
  ...o.positions.map(p=>p.reference)].some(v=>v&&String(v).toLowerCase().includes(q.trim().toLowerCase()));

export default function BureauWorkshop({user,workshop,params,setParams,navigate,dispatch,logo}){
  const all=params.get('file')==='all';
  const data=workshop.isError?null:workshop.data;
  const material=params.get('atelier')||'';
  const search=params.get('q')||'';
  const update=change=>setParams({...Object.fromEntries(params),page:'1',...change},{replace:true});
  const orders=data?.orders||new Map();
  const candidates=all?[...orders.values()].map(o=>({id:o.id,title:o.reference||'AT-'+o.id})):data?.tracking||[];
  const materials=[...new Set(candidates.flatMap(r=>orders.get(r.id).positions.map(p=>p.material)).filter(Boolean))].sort();
  const rows=planRows(candidates,orders,material,'').filter(r=>matches(r.order,search));
  const quality=new Map(data?.quality.map(r=>[r.id,r.detail]));
  const planning=new Set(data?.planning.map(r=>r.id));
  const assign=r=>canOrganize(r)&&r.remaining.some(unassigned);
  const tabs=[
    ['planning','Planning',CalendarDays,rows.filter(r=>planning.has(r.id))],
    ['assign','Affectations',Users,rows.filter(assign)],
    ['live','Suivi en direct',Activity,rows],
    ['blocked','Blocages',AlertOctagon,rows.filter(r=>r.blocked)],
    ['quality','Contrôles et visas',ClipboardCheck,rows.filter(r=>quality.has(r.id))]
  ];
  const [mode,title,,list]=all?['all','Tous les dossiers',null,rows]:tabs.find(t=>t[0]===params.get('vue'))||tabs[2];
  const sort=params.get('ordre')||'urgent';
  const deadline=r=>r.late&&planning.has(r.id);
  const scope=mode==='live'&&params.get('retard')==='1'?list.filter(deadline):[...list];
  if(sort==='urgent')scope.sort((a,b)=>Number(deadline(b))-Number(deadline(a))||Number(b.blocked)-Number(a.blocked));
  if(sort==='progress')scope.sort((a,b)=>b.done/(b.total||1)-a.done/(a.total||1));
  const pages=Math.max(1,Math.ceil(scope.length/5));
  const page=Math.min(pages,Math.max(1,parseInt(params.get('page'),10)||1));
  const permitted=userHasPermission(user,'planning:assign');
  const open=(r,tab=0)=>setParams({...Object.fromEntries(params),dossier:String(r.id),tab:String(tab)});
  const byId=(r,file)=>setParams({file,q:'AT-'+r.id,from:'workshop',originView:mode,originQuery:search,originPage:String(page),atelier:material});
  function line(r){
    const status=r.order.status;
    const closed={CANCELLED:'Annulé',DRAFT:'À valider',DONE:'Terminé',DELIVERED:'Livré',READY:'Prêt'}[status];
    const held=r.blocked&&!closed;
    const needs=assign(r)&&permitted;
    const late=r.late&&planning.has(r.id);
    const issue=held||late;
    const state=closed||(held?(r.held?'Validation technique':'Blocage atelier'):quality.get(r.id)||
      (late?'Échéance dépassée':r.order.visa?.approved?'Visa obtenu':assign(r)?'À affecter':'En fabrication'));
    const [label,action]=mode==='live'?['Ouvrir',()=>open(r,1)]:mode==='planning'?['Planifier',()=>byId(r,'planning')]:
      mode==='assign'&&needs?['Affecter',()=>navigate(dispatch+'&affecter='+r.id)]:
      held?['Examiner',()=>open(r,r.held?3:1)]:quality.has(r.id)?['Contrôler',()=>open(r,3)]:
      needs?['Affecter',()=>navigate(dispatch+'&affecter='+r.id)]:['Voir la fiche',()=>open(r)];
    return <div key={r.id} className="line" style={{'--tone':colors[material||r.order.positions[0]?.material]||'#43789a',
      '--alert':issue?(held?'#a52527':'#964100'):quality.has(r.id)?'#6041a4':'#075d9d'}}>
      <b>{r.materials||'—'}</b>
      <button className="reference" onClick={()=>open(r,mode==='live'?1:0)}>{r.title}</button>
      <div className="meter">{r.total?Math.round(r.done*100/r.total)+' % · ':''}{r.done} / {r.total}<progress aria-label={'Opérations terminées '+r.title} max={r.total||1} value={r.done}/></div>
      <span className="date">{dateLabel(r.order.due_date)}{late&&<small style={{display:'block',color:'#a52527'}}>Retard · {-r.days} j</small>}</span>
      <em>{state}{held&&<small>{r.held?r.held+' en attente':r.incidents+(r.incidents>1?' incidents':' incident')}</small>}</em>
      <button onClick={action}>{label}<ChevronRight/></button>
    </div>;
  }
  return <div className="bh">
    <header><img src={logo} alt="MMG"/><strong>{all?'Bureau':'Production'}</strong>
      <label><Search/><input aria-label="Rechercher un chantier" type="search" placeholder="Client, référence ou position…" value={search}
        onChange={e=>update({q:e.target.value})}/></label>
      <button aria-label="Actualiser" disabled={workshop.isFetching} onClick={()=>workshop.refetch()}><RefreshCw/></button>
      <button className="primary" onClick={()=>setParams({})}><ArrowLeft/>Mon Bureau</button>
    </header>
    <main className="bw">
      <div className="top"><div><h1>{all?'Tous les dossiers':'Atelier & Production'}</h1><p>{date.format(new Date())}</p></div>
        <div className="quick">
          {permitted&&!all&&<button className="all" onClick={()=>navigate(dispatch+'&activite=PLIAGE')}>Coupe et pliage</button>}
          <button className="all" onClick={()=>setParams({file:all?'workshop':'all'})}>{all?'Atelier & Production':'Tous les dossiers'}</button>
        </div></div>
      {!all&&<nav aria-label="Actions de fabrication">{tabs.map(([key,label,Icon,items])=>
        <button key={key} className={key===mode?'primary':key==='blocked'?'danger':''} aria-pressed={key===mode}
          onClick={()=>update({vue:key,retard:'0'})}><Icon/><span>{label}</span><i>{data?items.length:'—'}</i></button>)}</nav>}
      <div className="dash"><h2>{all?'Chantiers':title}</h2>
        <div className="quick">
          {mode==='live'&&<button className={params.get('retard')==='1'?'primary':'all'} aria-pressed={params.get('retard')==='1'} onClick={()=>update({retard:params.get('retard')==='1'?'0':'1'})}>En retard · {list.filter(deadline).length}</button>}
          <select aria-label="Ordre des chantiers" value={sort} onChange={e=>update({ordre:e.target.value})}>
            <option value="urgent">Urgences</option><option value="date">Fin atelier</option><option value="progress">Avancement</option>
          </select>
          {pages>1&&<div className="pager"><button aria-label="Page précédente" disabled={page===1} onClick={()=>update({page:String(page-1)})}>‹</button>
            {page}/{pages}<button aria-label="Page suivante" disabled={page===pages} onClick={()=>update({page:String(page+1)})}>›</button></div>}
          <select aria-label="Choisir un atelier" value={material} onChange={e=>update({atelier:e.target.value})}>
            <option value="">Tous les ateliers</option>{materials.map(m=><option key={m} value={m}>{workshopName(m)}</option>)}
          </select>
        </div>
      </div>
      <div className="board">
        <div className="line heading"><span>Atelier</span><span>Chantier</span><span>Opérations terminées</span><span>Fin atelier</span><span>Situation</span><span>Action</span></div>
        {scope.slice((page-1)*5,page*5).map(line)}
        {!scope.length&&<p role="status">{workshop.isError?'Dossiers indisponibles':data?'Aucun chantier dans cette sélection.':'Chargement…'}</p>}
      </div>
    </main>
  </div>;
}

