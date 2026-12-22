import React,{useEffect,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {useQueryClient} from '@tanstack/react-query';
import {CalendarDays,Factory,ChevronLeft,ChevronRight} from 'lucide-react';
import {useAuth} from '../context/AuthContext';
import {userHasPermission} from '../utils/roleNavigation';
import {workshopPriorityLabel,isBlocked,isRunning} from '../utils/workshopSignals';
import {planRows,stationLoads,workshopName,dateLabel,plural} from '../utils/bureauPlanning';
import api from '../services/api';
import './bureau-planning.css';

const filters=[
  ['all','Tous',()=>true],['late','En retard',r=>r.late],['soon','Aujourd’hui et demain',r=>r.soon],
  ['blocked','Blocages',r=>r.blocked],['missing','Sans date',r=>r.days===null],
];

function ScheduleDialog({order,close,refresh}){
  const ref=useRef(null);
  const [priority,setPriority]=useState(order.priority);
  const initial=order.due_date?.slice(0,10)||'';
  const [date,setDate]=useState(initial);
  const [state,setState]=useState('');
  const client=useQueryClient();
  const busy=state==='busy';
  const changes={};
  if(priority!==order.priority) changes.priority=priority;
  if(date!==initial) changes.due_date=date||null;
  useEffect(()=>{ref.current.showModal()},[]);
  async function save(e){
    e.preventDefault();
    if(busy||state==='conflict'||!Object.keys(changes).length) return;
    setState('busy');
    try{
      await api.patch('/v2/workshop/orders/'+order.id,{...changes,expected_revision:order.revision});
    }catch(err){
      setState(err.response?.status===409?'conflict':'error');
      return;
    }
    await client.invalidateQueries({queryKey:['workshop-orders']});
    const result=await refresh();
    close(result.isError?'Modification enregistrée. Actualisez le planning.':'Planning enregistré · '+order.reference);
  }
  return <dialog ref={ref} className="bp-dialog" aria-labelledby="bp-edit-title"
    onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <form onSubmit={save}>
      <h2 id="bp-edit-title">Planifier · {order.reference}</h2>
      <p>La date et la priorité concernent toutes les positions du dossier.</p>
      <label>Fin atelier<input type="date" disabled={busy} value={date} onChange={e=>setDate(e.target.value)}/></label>
      <label>Priorité<select disabled={busy} value={priority} onChange={e=>setPriority(Number(e.target.value))}>
        {[...new Set([0,25,50,100,order.priority])].map(v=><option key={v} value={v}>{workshopPriorityLabel(v)}</option>)}
      </select></label>
      {initial&&!date&&<p role="status">La date de fin atelier sera retirée.</p>}
      {state==='conflict'&&<p role="alert">Dossier modifié depuis l’ouverture. Fermez puis actualisez pour reprendre.</p>}
      {state==='error'&&<p role="alert">Enregistrement non confirmé. Vérifiez le dossier avant de réessayer.</p>}
      <div className="bp-actions">
        <button type="button" disabled={busy} onClick={()=>close()}>Annuler</button>
        <button className="bp-main" disabled={busy||state==='conflict'||!Object.keys(changes).length}>{busy?'Enregistrement…':'Enregistrer'}</button>
      </div>
    </form>
  </dialog>
}

function jobLabel(t){
  if(t.held)return 'Retenue Bureau';
  if(isBlocked(t.status))return 'Incident';
  if(t.machine_running||isRunning(t.status))return 'En cours';
  if(t.status==='PAUSED')return 'En pause';
  return t.available_quantity>0?'Pièces disponibles':'Attente de pièces';
}

function Deadline({row}){
  return <div className={row.late?'red':row.soon?'orange':''}>
    <strong>{dateLabel(row.order.due_date)}</strong>
    <small>{row.late?'En retard':row.soon?(row.days===0?'Aujourd’hui':'Demain'):'Fin atelier'}</small>
  </div>
}

export default function BureauPlanning({rows,orders,tracking,open,refresh}){
  const {user}=useAuth();
  const [params,setParams]=useSearchParams();
  const [editing,setEditing]=useState(null);
  const [message,setMessage]=useState('');
  const material=params.get('atelier')||'';
  const search=params.get('q')||'';
  const load=params.get('vue')==='postes';
  const filter=filters.find(([key])=>key===params.get('filtre'))||filters[0];
  const base=planRows(rows,orders,material,search);
  const visible=base.filter(filter[2]);
  const groups=stationLoads(visible);
  const group=load && groups.find(g=>g.key===params.get('poste'));
  const items=group?group.jobs:load?groups:visible;
  const [height,setHeight]=useState(()=>window.innerHeight);
  useEffect(()=>{
    const resize=()=>setHeight(window.innerHeight);
    window.addEventListener('resize',resize);
    return ()=>window.removeEventListener('resize',resize);
  },[]);
  const perPage=height>=1240 ? 9 : height<=900 ? (load||tracking?4:5) : 6;
  const pages=Math.max(1,Math.ceil(items.length/perPage));
  const page=Math.min(pages,Math.max(1,parseInt(params.get('page'),10)||1));
  function update(values){
    const next=new URLSearchParams(params);
    for(const [key,value] of Object.entries({page:null,poste:null,...values})){
      if(value)next.set(key,value);else next.delete(key);
    }
    setParams(next,{replace:true});
  }
  const workshops=[...new Set(rows.flatMap(r=>orders.get(r.id).positions.map(p=>p.material)).filter(Boolean))].sort();
  if(material&&!workshops.includes(material))workshops.push(material);
  return <section className="bp-board" aria-label="Pilotage de fabrication">
    <div className="bp-actions">
      <button aria-pressed={!load} onClick={()=>update({vue:null})}><CalendarDays size={20}/>Par dossier</button>
      <button aria-pressed={load} onClick={()=>update({vue:'postes'})}><Factory size={20}/>Charge par poste</button>
      <select aria-label="Atelier" value={material} onChange={e=>update({atelier:e.target.value})}>
        <option value="">Tous les ateliers</option>{workshops.map(m=><option key={m} value={m}>{workshopName(m)}</option>)}
      </select>
      <input type="search" value={search} placeholder="Dossier ou position" aria-label="Dossier ou position" onChange={e=>update({q:e.target.value})}/>
      {userHasPermission(user,'planning:assign')&&<Link to="/manager?view=workshop-dispatch&activite=PLIAGE">Coupe et pliage</Link>}
    </div>
    <div className="bp-kpis">{filters.map(([key,title,match])=>
      <button key={key} aria-pressed={filter[0]===key} onClick={()=>update({filtre:key})}>
        <strong className={key==='late'||key==='blocked'?'red':key==='soon'?'orange':''}>{base.filter(match).length}</strong>{title}
      </button>)}</div>
    {message&&<p role="status">{message}</p>}
    <div className="bp-results">
      <div className="bp-actions">
        <h2>{group?group.name+' · '+plural(items.length,'opération'):load?plural(groups.length,'poste')+' · '+plural(visible.length,'dossier'):plural(visible.length,'dossier')+' par échéance'}</h2>
        {group&&<button onClick={()=>update({})}>Tous les postes</button>}
        {pages>1&&<div className="bp-pages">
          <button aria-label="Page précédente" disabled={page===1} onClick={()=>update({poste:group?.key,page:page-1})}><ChevronLeft/></button>
          {page} / {pages}
          <button aria-label="Page suivante" disabled={page===pages} onClick={()=>update({poste:group?.key,page:page+1})}><ChevronRight/></button>
        </div>}
      </div>
      {load&&<p>Les compteurs du haut indiquent des dossiers. Chaque poste compte ses opérations restantes, y compris celles en attente de pièces.</p>}
      {!items.length&&<p role="status">Aucun élément pour cette sélection.</p>}
      {items.slice((page-1)*perPage,page*perPage).map(item=>{
        if(group){
          const {row,task}=item;
          return <div className="bp-line" key={task.id}>
            <div><strong>{row.title}</strong><small>Position {task.position}</small></div>
            <Deadline row={row}/>
            <div><strong className={task.blocked?'red':''}>{jobLabel(task)}</strong>
              <small>{task.quantity_shares?.length?task.quantity_shares.map(s=>s.operator).join(', '):task.assigned_display_name||task.assigned_to||task.team||'Sans opérateur'}</small></div>
            <span>{task.completed_quantity} / {task.quantity} réalisées</span>
            <button onClick={()=>open(row.id)}>Voir la fiche</button>
          </div>
        }
        if(load)return <div className="bp-line" key={item.key}>
          <div><strong>{item.name}</strong><small>{workshopName(item.material)}</small></div>
          <strong>{plural(item.jobs.length,'opération')}</strong>
          <span>{plural(item.ready,'pièce')} dispo.</span>
          <span className={item.blocked?'red':''}>{item.running} en cours · {item.blocked} bloquée{item.blocked>1?'s':''}</span>
          <button onClick={()=>update({poste:item.key})}>Voir le poste</button>
        </div>
        const row=item;
        const priority=row.order.priority;
        return <div className="bp-line" key={row.id}>
          <div><strong>{row.title}</strong><small>{row.materials} · AT-{row.id}</small></div>
          <Deadline row={row}/>
          <div><strong className={priority>=100?'red':priority>=50?'orange':''}>{workshopPriorityLabel(priority)}</strong>
            <small className={row.blocked?'red':row.tone}>{row.reasons.join(' · ')}</small></div>
          <div><small>{row.done} / {row.total} opérations</small>
            {!!row.total&&<progress value={row.done} max={row.total} aria-label={'Avancement '+row.title}/>}
            {tracking&&<small>Rebuts · {row.scraps}</small>}</div>
          <div className="bp-actions">
            {!tracking&&<button disabled={!row.order.revision} onClick={()=>{setMessage('');setEditing(row.order)}}>Planifier</button>}
            <button className="bp-main" onClick={()=>open(row.id)}>Voir la fiche</button>
          </div>
        </div>
      })}
    </div>
    {editing&&<ScheduleDialog order={editing} close={msg=>{setMessage(msg||'');setEditing(null)}} refresh={refresh}/>}
  </section>;
}
