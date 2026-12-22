import React,{useState} from 'react';
import {Factory,Package,Briefcase,ShoppingCart,Landmark,Menu,Search,ArrowRight,Plus,ChevronRight,ChevronDown,RefreshCw,AlertOctagon,CalendarClock,ClipboardCheck,Truck,FolderOpen} from 'lucide-react';
import {userHasPermission} from '../utils/roleNavigation';
import {dueInDays} from '../utils/workshopSignals';
import {planRows} from '../utils/bureauPlanning';
import './bureau-home.css';

const shops=[['ALU','ALU'],['PVC','PVC'],['ACIER','Acier'],['VOLET_ROULANT','Volet roulant'],['PLIAGE','Pliage']];
const labels=['Priorités','Blocages','Retards','Visas et reprises','BL à préparer'];
const dateFormat=new Intl.DateTimeFormat('fr-FR',{dateStyle:'full',timeZone:'Europe/Paris'});

function Production({source}){
  const [period,choose]=useState('days');
  const rows=source.data?.[period]||[];
  const max=Math.max(1,...rows.map(r=>Math.max(r.quantity,r.target||0)));
  const sum=k=>rows.reduce((s,r)=>s+(r[k]||0),0);
  const target=sum('target');
  return <section className="trend"><div className="bar"><h2>Production</h2>
    <select aria-label="Période" value={period} onChange={e=>choose(e.target.value)}>
      <option value="days">7 jours ouvrés</option><option value="weeks">4 semaines closes</option>
    </select></div>
    {!rows.length||source.isError?<p role="status">{source.isError?'Production indisponible':'Chargement…'}</p>:<>
      <div className="legend"><span>Pièces bonnes par poste</span>{target>0&&<span id="goal">Objectif</span>}</div>
      <figure aria-label="Pièces bonnes déclarées par poste, tous ateliers">
        {rows.map(({start,quantity,target,credited},i)=>{
          const label=start.slice(5).split('-').reverse().join('/');
          const title=(period==='weeks'?'Semaine du ':'')+label+' · '+quantity+' pièces bonnes'+(target?' · Sur objectif '+credited+' / '+target:'');
          return <React.Fragment key={start}>
            <div className="column" title={title} aria-label={title} role="img" style={{height:quantity/max*90+'%'}}>
              <b>{quantity}</b><small>{label}</small>
            </div>
            {target>0&&<div className="goal-line" style={{bottom:target/max*90+'%',left:i/rows.length*100+'%',width:100/rows.length+'%'}}/>}
          </React.Fragment>;
        })}
      </figure>
      <div className="total" aria-live="polite"><strong>Total · {sum('quantity')}</strong>
        <span>{target?'Sur objectif · '+sum('credited')+' / '+target:'Sans objectif sur ces périodes'}</span></div>
    </>}
  </section>;
}

export default function BureauHome({user,workshop,production,tiles,drafts,refresh,busy,navigate,dispatch,setParams,onImport,logo}){
  const pref='bureau.dashboard.'+user.username;
  const [visible,show]=useState(()=>{try{return localStorage.getItem(pref)!=='off'}catch{return true}});
  const [filter,select]=useState(0);
  const [term,search]=useState('');
  const [page,go]=useState(0);
  const toggle=value=>{show(value);try{localStorage.setItem(pref,value?'on':'off')}catch{/* Private browsing */}};
  const name=user.display_name||user.username;
  const data=workshop.isError?null:workshop.data;
  const plans=material=>data?planRows(data.tracking,data.orders,material,''):[];
  const rows=plans('');
  const delivery=tiles.find(t=>t.key==='delivery');
  const [more,setMore]=useState(false);
  const allow=p=>userHasPermission(user,p);
  const shortcuts=[
    ['stock','Stocks et inventaires',Package,'STOCK_VIEW','stock&stockMenu=management-home'],
    ['crm','Commerce et CRM',Briefcase,'SALES_VIEW','crm'],
    ['purchases','Achats et réceptions',ShoppingCart,'PURCHASES_VIEW','purchases'],
    ['finance','Finance et comptabilité',Landmark,'ACC_VIEW','accounting']
  ].map(([key,title,Icon,permission,view])=>({key,title,Icon,view,enabled:allow(permission)}));
  const modules=['import','review','workshop','alerts','stock','crm','purchases','delivery','fleet','finance']
    .map(key=>key==='workshop'?{key,title:'Atelier & Production',Icon:Factory}:
      shortcuts.find(s=>s.key===key)||tiles.find(t=>t.key===key));

  const upcoming=(delivery.rows||[]).filter(r=>r.planned&&(dueInDays(r.planned)??-1)>=0&&
    !['DELIVERED','RETURNED'].includes(r.status)).sort((a,b)=>a.planned.localeCompare(b.planned));
  const actions=[
    ...rows.filter(r=>r.blocked).map(r=>[1,r,AlertOctagon,r.held?'Validation technique':'Blocage atelier','Examiner',{dossier:String(r.id),tab:r.held?'3':'1'}]),
    ...rows.filter(r=>r.late).map(r=>[2,r,CalendarClock,'Retard de '+(-r.days)+' j',
      data.planning.some(p=>p.id===r.id)?'Planifier':'Examiner',
      data.planning.some(p=>p.id===r.id)?{file:'planning',q:'AT-'+r.id}:{dossier:String(r.id)}]),
    ...(data?.quality||[]).map(r=>[3,r,ClipboardCheck,r.detail,'Contrôler',{file:'quality',dossier:String(r.id)}]),
    ...drafts.map(r=>[4,r,Truck,'Bon de livraison','Préparer',{file:'delivery',dossier:String(data.byPosition.get(r.positionId))}])
  ];
  const filtered=actions.filter(([type,r,,title])=>(!filter||type===filter)&&
    [r.title,title,r.materials,r.detail,'AT-'+r.id].join(' ').toLowerCase().includes(term.trim().toLowerCase()));
  const pages=Math.max(1,Math.ceil(filtered.length/4));
  const index=Math.min(page,pages-1);
  return <div className="bh">
    <header><button className="menu" onClick={()=>setMore(!more)} aria-expanded={more} aria-label="Menu général"><Menu/></button>
      <img alt="MMG Make Metal" src={logo}/><strong>Bureau</strong>
      <label><Search/><input type="search" placeholder="Rechercher dans les priorités…" aria-label="Rechercher dans les priorités"
        value={term} onChange={e=>{search(e.target.value);go(0);select(0);if(!visible)toggle(true)}}/></label>
      <button onClick={refresh} aria-label="Actualiser" disabled={busy}><RefreshCw/></button>
      <button className="user" onClick={()=>setMore(!more)} title="Menu général"><b>{name.slice(0,2).toUpperCase()}</b>{name}<ChevronRight/></button>
    </header>
    {more&&<div className="bh-menu">
      {tiles.filter(t=>['planning','tracking','quality','performance','finished'].includes(t.key)).map(t=>
        <button key={t.key} onClick={()=>setParams({file:t.key})}>{t.title}</button>)}
      <button onClick={()=>navigate(dispatch)}>Commandes atelier</button>
      <button onClick={()=>navigate('/manager?view=config')}>Paramètres et accès</button>
      <button onClick={()=>navigate('/manager')}>Menu complet</button>
      <button onClick={()=>setMore(false)}>Fermer</button>
    </div>}
    <main>
      <div className="top"><div><h1>Mon bureau</h1><p>{dateFormat.format(new Date())}</p></div>
        <button className="all" onClick={()=>setParams({file:"all"})}><FolderOpen/> Tous les dossiers <ArrowRight/></button></div>
      <nav aria-label="Modules du Bureau">{modules.map(({key,title,Icon,label,rows,urgent,source,view,enabled})=>
        <button key={key} className={'bureau-tile '+(key==='import'?'primary':key==='alerts'?'danger':'')}
          disabled={enabled===false} title={enabled===false?'Accès non autorisé':(label||title)+(urgent?' · '+urgent+' en alerte':'')} onClick={()=>view?navigate('/manager?view='+view):key==='import'?onImport():setParams({file:key})}>
          <Icon/><span>{title}</span><i>{key==='import'?<Plus/>:enabled===false?<small>Accès limité</small>:!source?<ArrowRight/>:source.isError?<small>Indisponible</small>:<strong>{rows?.length??'—'}</strong>}</i>
        </button>)}</nav>
      <div className="dash"><h2>Vue d’ensemble</h2><button className="all more-links" aria-expanded={more} onClick={()=>setMore(!more)}>Autres modules <ChevronDown/></button>{upcoming.length>0&&<button className="all next-delivery" onClick={()=>setParams({file:'delivery',tri:'date'})}>
        <Truck/>Prochaine livraison · {upcoming[0].planned.slice(0,10).split('-').reverse().join('/')}</button>}
      <button className="all" id="toggle" aria-expanded={visible}
        onClick={()=>toggle(!visible)}><ChevronDown/>{visible?'Masquer':'Afficher'} le tableau de bord</button></div>
      {visible&&<div id="summary">
        <div className="kpis">{labels.map((label,i)=><button key={label} data-filter={i} aria-pressed={i===filter}
          onClick={()=>{select(i);go(0);search('')}}><b>{!data||(!delivery.rows&&(i===4||!i))?'—':actions.filter(([type])=>!i||i===type).length}</b>{label}</button>)}</div>
        <div className="panels">
          <section className="queue"><div className="bar"><h2>Actions prioritaires</h2>
            {pages>1&&<div className="pager"><button disabled={!index} aria-label="Précédent" onClick={()=>go(index-1)}>‹</button>
              {index+1}/{pages}<button disabled={index+1>=pages} aria-label="Suivant" onClick={()=>go(index+1)}>›</button></div>}</div>
            {!data?<p role="status">{workshop.isError?'Dossiers indisponibles':'Chargement…'}</p>:
              filtered.slice(index*4,index*4+4).map(([type,r,Icon,title,cta,params])=>
                <div className="item" key={type+'-'+r.id}>
                  <span className={'icon '+['','red','amber','purple','teal'][type]}><Icon/></span>
                  <div><strong>{title}</strong><button className="job-link" onClick={()=>setParams({dossier:params.dossier||String(r.id)})}>{r.title}</button></div>
                  <button onClick={()=>setParams(params)}>{cta}<ChevronRight/></button>
                </div>)}
            {data&&!filtered.length&&<p>{delivery.source.isError&&(!filter||filter===4)?'Livraisons indisponibles':'Aucune priorité à afficher.'}</p>}
          </section>
          <Production source={production}/>
          <section className="work"><div className="bar"><h2>Ateliers</h2><button className="all" onClick={()=>setParams({file:'workshop'})}>Suivi <ArrowRight/></button></div>
            <div className="meters"><small>Opérations terminées</small>{shops.map(([code,label])=>{
              const folding=code==='PLIAGE';
              const stats=folding?(production.isError?null:production.data?.folding):data&&plans(code).reduce(
                (a,r)=>({done:a.done+r.done,total:a.total+r.total}),{done:0,total:0});
              return <button key={code} disabled={folding&&!allow("planning:assign")} onClick={()=>folding?navigate(dispatch+'&activite=PLIAGE'):setParams({file:'workshop',atelier:code})}>
                {label}<progress value={stats?.done||0} max={stats?.total||1}/><b>{stats?.total?stats.done+' / '+stats.total:'—'}</b>
              </button>;
            })}</div>
          </section>
        </div>
      </div>}
    </main>
  </div>;
}
