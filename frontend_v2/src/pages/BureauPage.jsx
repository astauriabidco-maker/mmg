import React,{useState} from 'react';
import {useSearchParams,Link,useNavigate} from 'react-router-dom';
import {useQuery} from '@tanstack/react-query';
import {Inbox,ClipboardList,CalendarDays,Factory,AlertTriangle,ClipboardCheck,Truck,Car,TrendingUp,FolderCheck,RefreshCw} from 'lucide-react';
import {useAuth} from '../context/AuthContext';
import api from '../services/api';
import logo from '../assets/mmg-make-metal.webp';
import WorkshopBureauDialog from '../components/WorkshopBureauDialog';
import BureauFile from '../components/BureauFile';
import WorkshopImportDialog from '../components/WorkshopImportDialog';
import {hasRemainder,workshopQueues,deliveryRows,fleetRows} from '../utils/bureauQueues';
import BureauPlanning from '../components/BureauPlanning';
import './bureau.css';

const entries=[
  ['import','Importer un chantier',Inbox,'PDF atelier'],
  ['review','Dossiers à valider',ClipboardList,'Brouillons à contrôler'],
  ['planning','Planning de fabrication',CalendarDays,'Dossiers par échéance'],
  ['tracking','Suivi des ateliers',Factory,'Dossiers en cours'],
  ['alerts','Alertes et blocages',AlertTriangle,'Dossiers à examiner'],
  ['quality','Contrôles et visas',ClipboardCheck,'Visas et reprises'],
  ['delivery','Livraisons et tournées',Truck,'Bons à suivre'],
  ['fleet','Parc automobile',Car,'Véhicules enregistrés'],
  ['performance','Productivité et rentabilité',TrendingUp,'Temps et rebuts'],
  ['finished','Chantiers terminés',FolderCheck,'Fin de fabrication']
];
const rank={red:0,orange:1,'':2};
const dispatch='/manager?view=workshop-dispatch';
const links={delivery:'/manager?view=logistics&logisticsMenu=ship',fleet:'/parc'};
function useSource(name,path,transform,enabled=true){
  const {user}=useAuth();
  return useQuery({queryKey:['bureau',user.username,name,path],enabled,gcTime:0,retry:false,
    refetchInterval:60000,queryFn:async({signal})=>transform((await api.get(path,{signal})).data)});
}
function queues(rows){
  const data=workshopQueues(rows);
  data.orders=new Map(rows.map(o=>[o.id,o]));
  data.byPosition=new Map(rows.flatMap(o=>(o.positions||[]).filter(p=>Number.isInteger(p.id)).map(p=>[p.id,o.id])));
  data.references = rows.map(({id,reference})=>({id,reference}));
  data.visuals = new Map(rows.map(o=>[o.id,{
    revision:o.revision,
    positions:new Map(o.positions.map(p=>[p.id,{
      visual_url:p.visual_url, details_visual_url:p.details_visual_url, operator_sheet:p.operator_sheet
    }]))
  }]));
  return data;
}
// Only the list carries the approved visual endpoints. Never use a raw import URL.
function withApprovedVisuals(order,visuals) {
  const snapshot = visuals?.get(order.id);
  const approved = snapshot?.revision === order.revision ? snapshot?.positions : null;
  return {...order,positions:order.positions.map(p=>({
    ...p,visual_url:null,details_visual_url:null,operator_sheet:null,...approved?.get(p.id)
  }))};
}
function state(q){return q.isError?'Indisponible':'Chargement…'}

export default function BureauPage(){
  const [params,setParams]=useSearchParams();
  const navigate=useNavigate();
  const [control,setControl]=useState(null);
  const [importing,setImporting]=useState(false);
  const file=params.get('dossier');
  const id=/^[1-9]\d*$/.test(file||'')?file:null;
  const workshop=useSource('orders','/v2/workshop/orders?bureau=true',queues);
  const delivery=useSource('delivery','/v2/logistics/queue',deliveryRows);
  const fleet=useSource('fleet','/fleet/office',fleetRows);
  const detail=useSource('file','/v2/workshop/orders/'+id+'?bureau=true',o=>o,!!id);
  const sources=[workshop,delivery,fleet,...(id?[detail]:[])];
  const drafts=[];
  if(delivery.data&&!delivery.isError&&workshop.data&&!workshop.isError){
    for(const o of workshop.data.orders.values()){
      if(!o.visa?.approved||o.visa.rework||o.positions.some(p=>p.technical_hold)||['DRAFT','CANCELLED'].includes(o.status))continue;
      if(hasRemainder(o,delivery.data))drafts.push({id:'draft-'+o.id,positionId:o.positions[0].id,
        title:o.reference,detail:'Livraisons à préparer · Brouillon à valider',tone:''});
    }
  }
  const tiles=entries.map(([key,title,Icon,label])=>{
    const source=key==='delivery'?delivery:key==='fleet'?fleet:workshop;
    const rows=source.isError?null:key==='delivery'?source.data?.filter(d=>d.active).concat(drafts):key==='fleet'?source.data:source.data?.[key];
    const sorted=rows && [...rows].sort((a,b)=>rank[a.tone]-rank[b.tone]);
    const urgent=sorted?.filter(r=>r.tone).length;
    return {key,title,Icon,label,rows:sorted,urgent,source};
  });
  const selected=tiles.find(t=>t.key===params.get('file')&&t.key!=='import');
  const alert=tiles.find(t=>t.key==='alerts').rows?.[0];
  const open=id=>setParams({...Object.fromEntries(params),dossier:String(id)});
  const back=()=>{const next=new URLSearchParams(params);next.delete('dossier');setParams(id&&selected?next:{});};
  const refresh=()=>sources.forEach(q=>q.refetch());
  return <div className="office-mmg">
    <header><img src={logo} alt="MMG"/><button onClick={()=>setParams({})}>Accueil Bureau</button>
      <Link to="/manager">Menu général</Link><button className="refresh" onClick={refresh} disabled={sources.some(s=>s.isFetching)}><RefreshCw size={18}/>Actualiser</button>
    </header>
    <main>
      <div className="bureau-row"><h1>{id?'Fiche chantier':selected?.title||'Piloter les chantiers'}</h1>
        {id||selected?<button onClick={back}>{id&&selected?'Retour à la liste':'Retour à l’accueil'}</button>:<Link to={dispatch}>Toutes les commandes</Link>}</div>
      {id ? detail.isError||!detail.data?<p role="status">{state(detail)}</p>:<BureauFile refresh={()=>Promise.all([delivery.refetch(),detail.refetch(),workshop.refetch()])} initialTab={selected?.key==='quality'?3:selected?.key==='delivery'?5:0} onControl={()=>setControl(detail.data)} key={id} order={withApprovedVisuals(detail.data,workshop.isError?null:workshop.data?.visuals)} deliveries={delivery.isError?null:delivery.data?.filter(d=>detail.data.positions.some(p=>Number.isInteger(d.positionId)&&p.id===d.positionId))} onOpen={()=>navigate(dispatch+'&bureauId='+id)}/>
      :selected && ['planning','tracking'].includes(selected.key) && selected.rows ?
        <BureauPlanning key={selected.key} rows={selected.rows} orders={workshop.data.orders}
          tracking={selected.key==='tracking'} open={open} refresh={()=>workshop.refetch()}/>
      :selected?<section className="bureau-panel">
        <div className="bureau-row"><h2>{selected.label} {selected.rows && '· '+selected.rows.length}</h2>
          <Link className="bureau-primary" to={links[selected.key]||dispatch}>{selected.key==='fleet'?'Gérer le parc':selected.key==='delivery'?'Ouvrir la logistique':'Commandes atelier'}</Link></div>
        {selected.key==='finished'&&<p>Fin en atelier uniquement. Livraison et réserves à vérifier séparément.</p>}
        {selected.key==='performance'&&<p>Les temps incluent les lots partagés. La marge nécessite les coûts réels et une commande commerciale liée.</p>}
        {!selected.rows?<p role="status">{state(selected.source)}</p>:!selected.rows.length?<p>Aucun élément dans cette liste.</p>:selected.rows.map(r=>
          <div className="bureau-row" key={r.id}><strong>{r.title}</strong><span className={r.tone}>{r.detail}</span>
            {selected.key==='delivery'&&!workshop.isError&&workshop.data?.byPosition.has(r.positionId)&&<button onClick={()=>open(workshop.data.byPosition.get(r.positionId))}>Voir le chantier</button>}
            {!links[selected.key]&&<button onClick={()=>open(r.id)}>Voir la fiche</button>}</div>)}
      </section>:<>
        {workshop.isError?<p role="alert">Dossiers atelier indisponibles. Vérifiez la connexion et les droits Bureau.</p>:alert&&<div className="bureau-banner">
          <strong>{alert.title}</strong><span>{alert.detail}</span><button onClick={()=>open(alert.id)}>Examiner le dossier</button>
        </div>}
        <div className="bureau-grid">{tiles.map(({key,title,Icon,label,rows,urgent,source})=>
          <button key={key} className="bureau-tile" onClick={()=>key==='import'?setImporting(true):setParams({file:key})}>
            <Icon/><strong>{key==='import'?'+':rows?.length??'—'}</strong><b>{title}</b>
            <small className={rows?.[0]?.tone}>{key==='import'?label:!rows?state(source):urgent?urgent+(urgent>1?' alertes':' alerte'):label}</small>
          </button>)}</div>
        <p>Les files peuvent contenir le même dossier. Les chantiers terminés indiquent la fin de fabrication.</p>
      </>}
    </main>
    {control && String(control.id)===id && <WorkshopBureauDialog key={id} order={control}
      onClose={()=>setControl(null)} onSaved={()=>Promise.all([workshop.refetch(),detail.refetch()])}/>}
    {importing&&<WorkshopImportDialog open initialMode="alu" orders={workshop.data?.references}
      onExisting={id=>{setImporting(false);setParams({dossier:String(id)})}} onClose={()=>setImporting(false)} onImported={order=>{
      setImporting(false);workshop.refetch();if(order?.id)setParams({file:'review',dossier:String(order.id)});
    }}/>}
  </div>;
}
