import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowLeftRight, Check, ChevronLeft, ChevronRight, History, Lock, Stamp, UserMinus, X } from 'lucide-react';
import logo from '../assets/mmg-make-metal.webp';
import { stationLabel } from '../utils/workshopRelay';
import { workshopLabel } from '../utils/workshopCoordination';
import api from '../services/api';
import WorkshopOrderThumbnail from './WorkshopOrderThumbnail';
import './workshop-supervision.css';

const labels = {rework_start:'Reprise démarrée', rework_submit:'Correction signalée', remove:'Retirer l’affectation', transfer:'Réaffecter', pause:'Mettre en pause', resolve:'Lever le blocage',
    send:'Transmettre au Bureau', hold:'Maintenir en attente', rework:'Demander une reprise',
    corrected:'Confirmer la correction', approve:'Apposer mon visa', clear:'Valider la cote ou la décision technique'};
const checks = {quality:'Contrôle qualité effectué', packing:'Emballage vérifié', instructions:'Consignes du Bureau respectées'};
const defaultRules=Object.entries(checks).map(([id,label])=>({id,label,required:true}));

async function resizeProof(file) {
    const image=await createImageBitmap(file);
    try {
        const canvas=document.createElement('canvas');
        const ratio=Math.min(1,1000/Math.max(image.width,image.height));
        canvas.width=Math.max(1,Math.floor(image.width*ratio));
        canvas.height=Math.max(1,Math.floor(image.height*ratio));
        canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
        for(const q of [.86,.72,.58,.42,.3]){
            const data=canvas.toDataURL('image/jpeg',q);
            if(data.startsWith('data:image/jpeg;base64,')&&data.length<350000)return data;
        }
        throw new Error('Photo trop volumineuse');
    } finally {image.close();}
}

const closed = t => ['DONE','COMPLETED','CANCELLED'].includes(t.status);
const held = t => t.hold || ['ISSUE','BLOCKED'].includes(t.status);
const running = t => t.status==='IN_PROGRESS' || t.active_lot || t.machine_running;
const changeable = t => !closed(t) && !running(t) && !t.split_assignment;
const positionCount = n => n+' position'+(n>1?'s':'');
const count = n => n+' pièce'+(n>1?'s':'');
const left = t => Math.max(0,t.quantity-t.completed_quantity);
const time = s => Math.floor(s/3600)+' h '+String(Math.floor(s/60)%60).padStart(2,'0');
const when = d => new Date(d).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'});
const rowsFor = order => order.positions.flatMap(p=>(p.operations||[]).map(t=>({...t,p,
    hold:p.technical_hold||t.technical_hold,quantity:t.quantity??p.quantity,completed_quantity:t.completed_quantity||0})));
const state = t => closed(t)?'Terminé':held(t)?'Bloqué':running(t)?'En cours':t.status==='PAUSED'?'En pause':
    t.split_assignment?'Réparti':t.assigned_to||t.team?'Affecté':'Libre';

function Pager({page,total,set}) {
    return total>6 && <div className="sv-flex">
        <button aria-label="Précédent" disabled={!page} onClick={()=>set(page-1)}><ChevronLeft/></button>
        {page+1}/{Math.ceil(total/6)}
        <button aria-label="Suivant" disabled={(page+1)*6>=total} onClick={()=>set(page+1)}><ChevronRight/></button>
    </div>;
}

import WorkshopSubcontract from './WorkshopSubcontract';
export default function Supervision({order,operators=[],user,bureau=false,onSaved,disabled,children,autoOpen=false,advanced}) {
    const [opened,setOpen]=useState(autoOpen?{}:null);
    const rows=rowsFor(order);
    const issues=rows.filter(held);
    const show=operation=>{
        // A technical hold belongs to the position and applies to all of its operations.
        const row=operation && rows.find(t=>t.id===operation.id);
        const defaultTab=order.status==='AWAITING_VISA'||order.visa?.approved?2:issues.length?1:0;
        setOpen({id:row?.id,tab:row ? (held(row)?1:0) : defaultTab});
    };
    if(['DRAFT','CANCELLED'].includes(order.status)||!rows.length)return null;
    return <>
        {children&&<WorkshopSubcontract orderId={order.id} workshop={order.positions?.[0]?.material} onChange={onSaved}/>}
        {children?children(show):<button type="button" className="sv-launch" disabled={disabled} onClick={()=>show()}>
            {issues.length?'Blocages ('+listBlocks(rows)+')':order.status==='AWAITING_VISA'?'Visa avant livraison':order.visa?.approved?'Consulter le visa':'Gérer les tâches et le visa'}
        </button>}
        {opened&&createPortal(<Screen {...{order,operators,user,bureau,onSaved,disabled,rows,issues,opened,advanced}}
            close={()=>setOpen(null)}/>,document.body)}
    </>;
}

function Screen({order,operators,user,bureau,onSaved,disabled,rows,issues,opened,advanced,close}) {
    const dialog=useRef(null);
    const [tab,setTab]=useState(opened.tab??(order.status==='AWAITING_VISA'?2:issues.length?1:0));
    const first=rows.find(t=>t.id===opened.id)||issues[0]||rows.find(t=>!closed(t))||rows[0];
    const [id,pick]=useState(first.id);
    const [station,post]=useState(first.station);
    const [group,select]=useState([]);
    const [target,choose]=useState('');
    const [note,write]=useState('');
    const [solution,solve]=useState('');
    const [marks,mark]=useState([]);
    const [photo,attach]=useState('');
    const [units,setUnits]=useState('1');
    const [selectedIds, selectIds]=useState(null);
    const visa=order.visa||order.bureau_review?.workshop_visa||{};
    const signed=visa.position_visas||{};
    const office=bureau||['ADMIN','MANAGER'].includes(user?.role);
    const readyPositions=order.positions.filter(p=>!signed[p.id]&&!visa.approved&&!p.technical_hold
        &&!p.operations.some(t=>t.subcontract_pending)&&p.operations.some(t=>!t.delivery)
        &&p.operations.every(t=>!held(t)&&!t.technical_hold&&(t.delivery||
            (t.status==='DONE'&&Number(t.completed_quantity)===Number(p.quantity)))));
    const auto=readyPositions.filter(p=>p.material===readyPositions[0]?.material);
    const signing=selectedIds===null?auto:readyPositions.filter(p=>selectedIds.includes(p.id));
    const selectedMaterial=signing[0]?.material;
    const allRules=order.quality_checks??order.bureau_review?.quality_checks??defaultRules;
    const mixed=new Set(order.positions.map(p=>p.material)).size>1;
    const rules=mixed&&allRules!==defaultRules?allRules.filter(r=>r.id.startsWith(selectedMaterial+'-')):allRules;
    const chooseVisaPosition=p=>{
        if(!readyPositions.includes(p))return;
        if((photo||marks.length||note)&&!window.confirm('Changer les positions et recommencer les contrôles ?'))return;
        attach('');mark([]);write('');
        selectIds(selectedMaterial!==p.material?[p.id]:signing.includes(p)?
            signing.filter(q=>q!==p).map(q=>q.id):[...signing.map(q=>q.id),p.id]);
    };
    const needsPhoto=rules.some(r=>marks.includes(r.id)&&r.photo);
    const validChecks=rules.length>0&&rules.every(r=>!r.required||marks.includes(r.id))&&(!needsPhoto||!!photo);
    const [redo,changeRedo]=useState(false);
    const [confirm,ask]=useState(null);
    const [busy,lock]=useState(false);
    const [feedback,tell]=useState('');
    const [history,showHistory]=useState(null);
    const [page,go]=useState(tab===2?0:Math.max(0,Math.floor((tab===1?issues:rows.filter(t=>t.station===first.station)).indexOf(first)/6)));
    const [opPage,more]=useState(0);
    const [revision,accept]=useState(order.revision);
    const stale=revision!==order.revision;

    const pending=visa.rework;
    const task=rows.find(t=>t.id===id)||first;
    const stations=[...new Map(rows.filter(t=>!redo||!t.delivery&&readyPositions.includes(t.p)).map(t=>[t.station,stationLabel(t)])).entries()];
    const people=operators.filter(p=>p.stations?.some(st=>(st.code||st)===station));
    const displayNames=new Map(rows.filter(t=>t.assigned_to&&t.assigned_display_name)
        .map(t=>[t.assigned_to,t.assigned_display_name]));
    for(const entry of history||[])for(const [login,label] of Object.entries(entry.display_names||{}))displayNames.set(login,label);
    const name=login=>displayNames.get(login)||operators.find(p=>p.username===login)?.full_name||login||'Sans opérateur';
    const list=tab===1?issues.filter((t,i,a)=>!t.hold||a.findIndex(x=>x.p.id===t.p.id)===i):tab===2&&!redo?
        order.positions.map(p=>rows.find(t=>t.p===p&&!closed(t)&&!t.delivery)||rows.find(t=>t.p===p)):
        rows.filter(t=>t.station===station);
    const chosen=group.length?rows.filter(t=>group.includes(t.id)):[task];
    const maxUnits=group.length?Math.min(...chosen.map(t=>t.p.quantity)):0;
    const validRework=group.length>0&&chosen.length===group.length&&chosen.every(t=>readyPositions.includes(t.p)&&!t.delivery&&t.station===station)
        &&people.some(person=>person.username===target)&&Number.isInteger(Number(units))&&Number(units)>0&&Number(units)<=maxUnits;
    const qty=chosen.reduce((n,t)=>n+left(t),0);
    const finished=order.positions.filter(p=>p.operations.some(t=>!t.delivery)&&p.operations.filter(t=>!t.delivery).every(closed));
    const reason=[solution,note.trim()].filter(Boolean).join(' · ');
    const canAct=!busy&&!disabled&&!stale;
    const full=order.whole_order!==false;
    const waiting=!!pending || readyPositions.length>0;
    const path='/v2/workshop/orders/'+order.id+'/supervision';
    const dirty=!!(note||solution||photo||marks.length||target||group.length||redo);
    async function addPhoto(event){
        const file=event.target.files?.[0];
        if(!file)return;
        event.target.value='';
        lock(true);tell('Préparation de la photo…');attach('');
        try{attach(await resizeProof(file));tell('Photo prête à joindre au visa.');}
        catch{tell('Photo illisible ou trop lourde. Choisissez un autre fichier JPEG ou PNG.');}
        finally{lock(false);}
    }
    function reset(){
        selectIds(null);attach('');setUnits('1');
        write('');solve('');choose('');mark([]);select([]);changeRedo(false);ask(null);more(0);tell('');
    }
    function navigate(n,t=task){
        if(busy)return;
        if(dirty&&!window.confirm('Abandonner les choix non enregistrés ?'))return;
        reset();setTab(n);pick(t.id);post(t.station);accept(order.revision);
        const index=n===1?issues.indexOf(t):n===2?0:rows.filter(x=>x.station===t.station).indexOf(t);
        go(Math.max(0,Math.floor(index/6)));
    }
    function leave(){
        if(busy)return;
        if(confirm)return ask(null);
        if(history)return showHistory(null);
        if(!dirty||window.confirm('Quitter sans enregistrer ces choix ?'))close();
    }
    useEffect(()=>{
        const el=dialog.current;
        el.showModal();
        return ()=>el.close();
    },[]);
    async function logs(){
        lock(true);
        try{showHistory((await api.get(path)).data);}
        catch{tell('Historique indisponible. Réessayez.');}
        finally{lock(false);}
    }
    function prepare(action){
        const ids=['approve','corrected'].includes(action)?[]:chosen.map(t=>t.id);
        ask({action,task_ids:ids,operator:['transfer','rework'].includes(action)?target:null,
            ...(action==='rework'?{quantity:Number(units)}:{}),
            ...(action==='approve'?{position_ids:signing.map(p=>p.id)}:{}),
            ...(action==='approve'&&needsPhoto?{photo}:{}),
            note:action==='send'&&!reason?'Décision du Bureau demandée':reason,checks:action==='approve'?marks:[],
            expected_revision:revision,request_id:crypto.randomUUID()});
    }
    async function save(){
        if(!canAct)return;
        lock(true);
        try{
            const a=confirm.action;
            if(a==='clear')await api.post('/v2/workshop/positions/'+task.p.id+'/technical-clearance',
                {expected_revision:revision,decision:confirm.note});
            else await api.post(path,confirm);
            await onSaved();
            reset();accept(null);
            tell(['resolve','clear'].includes(a)?'Décision enregistrée. Reprise manuelle à la borne.':'Décision enregistrée.');
        }catch(e){
            const detail=e.response?.data?.detail;
            tell(typeof detail==='string'?detail:'Enregistrement à vérifier. Actualisez le chantier.');
            ask(null);
        }finally{lock(false);}
    }
    useEffect(()=>{if(revision===null&&!busy){
        accept(order.revision);
        if(tab===1){const next=issues[0];if(next){pick(next.id);post(next.station);}else setTab(0);}
        go(0);
    }},[revision,busy,order.revision]);
    function selectRow(t){
        if(tab===2&&!redo&&!pending&&!visa.approved)return chooseVisaPosition(t.p);
        if(redo||group.length){
            if(group.includes(t.id)){if(redo||group.length>1)select(group.filter(i=>i!==t.id));}
            else select([...group,t.id]);
        }else navigate(tab===2?held(t)?1:0:tab,t);
    }
    const noteField=label=><label>{label}<textarea value={note} maxLength={1800} onChange={e=>write(e.target.value)}/></label>;
    const action=(a,allowed=true,style='')=><button className={style} disabled={!canAct||!allowed} onClick={()=>prepare(a)}>
        {a==='remove'&&<UserMinus/>}{a==='approve'&&<Stamp/>}{labels[a]}</button>;
    const phaseLabel={ASSIGNED:'Reprise affectée',RUNNING:'Reprise en cours',SUBMITTED:'Reprise à vérifier'}[pending?.state]||'Reprise demandée';
    const validated=allRules.filter(rule=>visa.checks?.includes(rule.id)||Object.values(signed).some(v=>v.checks?.includes(rule.id)));
    const postName=code=>stations.find(([s])=>s===code)?.[1]||code.replaceAll('_',' ');
    const blocks=listBlocks(rows);
    const badge=blocks?blocks+' blocage'+(blocks>1?'s':''):visa.approved?(full?'Bon à livrer':'Atelier visé'):pending?phaseLabel:waiting?'En attente de visa':'Livraison verrouillée';
    return <dialog className="mmg-sv" ref={dialog} aria-label="Supervision du chantier" onCancel={e=>{e.preventDefault();leave();}}>
      <div className="sv-shell" inert={confirm||history?'':undefined}>
        <header><img src={logo} alt="MMG"/><strong>{workshopLabel(order)}</strong>
            <span>{bureau?'Bureau':'Chef'} · {user?.display_name||user?.username}</span>
            <button disabled={busy||!!confirm} onClick={logs}><History/>Historique</button>
            <button disabled={busy} onClick={leave}><X/>Fermer</button></header>
        <div className="sv-line">
            {!!order.shipping?.length&&<span>{order.shipping.map(item=>item.mode+' · '+item.quantity+' p. · '+({READY:'À organiser',ASSIGNED:'Planifiées',IN_TRANSIT:'En transit',DELIVERED:'Livrées',ISSUE:'Incident',RETURNED:'Retour'}[item.status]||'À vérifier')).join(' / ')}</span>}
            <b>{positionCount(order.positions.length)} · {count(order.positions.reduce((s,p)=>s+p.quantity,0))} · Révision {order.revision}</b>
            <b className={blocks?'sv-blocked':visa.approved?'sv-good':pending?'sv-warning':'sv-neutral'}>{badge}</b></div>
        <nav>{[[ArrowLeftRight,'Affectations'],[AlertTriangle,'Blocages'],[Stamp,'Visa avant livraison']].map(([Icon,title],i)=>
            <button key={title} aria-pressed={tab===i} disabled={busy} onClick={()=>navigate(i,i===1?issues[0]||task:task)}>
                <Icon/>{title}{i===1&&issues.length>0&&<em>{listBlocks(rows)}</em>}
            </button>)}</nav>
        <div className="sv-board">
          <section>
            <div className="sv-line">
                {tab===0||redo?<select aria-label="Poste" value={station} onChange={e=>{
                    const t=rows.find(x=>x.station===e.target.value);
                    if(redo){choose('');setUnits('1');post(t.station);pick(t.id);select([]);go(0);}else navigate(0,t);
                }}>{stations.map(([code,label])=><option key={code} value={code}>{label}</option>)}</select>:
                <h3>{tab===1?'Blocages du chantier':visa.approved||pending?'Positions du chantier':positionCount(signing.length)+' à viser'}</h3>}
                {tab===0&&<button disabled={!changeable(task)} aria-pressed={!!group.length} onClick={()=>{select(group.length?[]:[task.id]);choose('');}}>
                    {group.length?'Choix simple':'Plusieurs positions'}</button>}
                {redo&&<b>{group.length} choisie(s)</b>}
            </div>
            <div className="sv-rows">
              {list.slice(page*6,page*6+6).map(t=><button key={t.id} className="sv-row"
                disabled={!!group.length&&!redo&&!changeable(t)||tab===2&&!pending&&!visa.approved&&!readyPositions.includes(t.p)}
                aria-pressed={group.length||redo?group.includes(t.id):tab===2?!pending&&signing.includes(t.p):id===t.id} onClick={()=>selectRow(t)}>
                <WorkshopOrderThumbnail position={t.p}/>
                <span><b>{t.p.reference} · {stationLabel(t)}</b><small>{name(t.assigned_to||t.team)} · {t.completed_quantity} / {count(t.quantity)}</small></span>
                <span className="sv-status" data-status={state(t)}>{tab===2&&signed[t.p.id]?'Visée · '+name(signed[t.p.id].by):tab===2&&t.p.operations.some(op=>op.subcontract_pending)?'Retour attendu':t.hold?'Bureau':state(t)}</span>
              </button>)}
              {!list.length&&<p>Aucun blocage en cours.</p>}
            </div>
            <div className="sv-line"><small>{redo?'Choisissez les positions à reprendre.':group.length?positionCount(group.length)+' sélectionnée'+(group.length>1?'s':''):tab===2&&!pending&&!visa.approved?'Touchez les positions à viser, un atelier à la fois.':'Touchez une position pour voir sa tâche.'}</small><Pager page={page} total={list.length} set={go}/></div>
          </section>
          <section>
            {tab===0&&<>
              <div className="sv-line"><h2>{group.length?positionCount(group.length)+' · '+stationLabel(task):stationLabel(task)+' · '+task.p.reference}</h2>
              {advanced&&!group.length&&!held(task)&&!closed(task)&&!running(task)&&
                <button disabled={busy||dirty} onClick={()=>{close();advanced(task.p,task);}}>Options du poste</button>}</div>
              {!group.length&&<div className="sv-hero"><WorkshopOrderThumbnail position={task.p}/>
                <div><div className="sv-line"><b>{task.p.width&&task.p.height?task.p.width+' × '+task.p.height+' mm':task.p.material}</b>
                  <b>{task.completed_quantity} / {task.quantity}</b></div>
                  <progress value={task.completed_quantity} max={task.quantity}/>
                  <div className="sv-line"><span>{name(task.assigned_to||task.team)}</span><b>{left(task)} à faire</b></div>
                  {!!task.operator_times?.length&&<small>Temps enregistrés · {task.operator_times.map(x=>name(x.username)+' '+time(x.active_seconds)).join(' · ')}</small>}
                </div></div>}
              {held(task)&&!group.length&&<button className="sv-danger" onClick={()=>navigate(1,task)}>Voir le blocage</button>}
              {closed(task)?<p>Opération terminée. Les quantités et les temps sont conservés.</p>:
                task.split_assignment?<p>Pièces déjà réparties entre plusieurs opérateurs. Utilisez la répartition des pièces.</p>:
                task.active_lot?<p>Un lot est en cours. Mettez le lot en pause à la borne avant de modifier cette tâche.</p>:
                running(task)?<>
                  <p>Pour réaffecter la tâche, arrêtez les chronomètres actifs. Le temps déjà passé reste enregistré.</p>
                  {noteField('Motif de la pause')}{action('pause',!!note.trim(),'sv-danger')}
                </>:<>
                  <div className="sv-line"><b>Choisir un opérateur habilité</b><Pager page={opPage} total={people.length} set={more}/></div>
                  <div className="sv-people">{people.slice(opPage*6,opPage*6+6).map(person=>
                      <button key={person.username} aria-pressed={person.username===target}
                        onClick={()=>choose(target===person.username?'':person.username)}>
                        <i>{name(person.username)[0]}</i>{person.username===user?.username?'Moi · ':''}{name(person.username)}
                        {target===person.username&&<Check/>}
                      </button>)}</div>
                  {!people.length&&<p>Aucun opérateur habilité sur ce poste.</p>}
                  <p className="sv-info">{count(qty)} {target?'→ '+name(target):'à répartir'} · Temps et pièces déclarés conservés.</p>
                  <div className="sv-actions">{action('remove',chosen.every(t=>t.assigned_to||t.team),'sv-danger')}
                    {action('transfer',target&&chosen.some(t=>t.assigned_to!==target),'sv-primary')}</div>
                </>}
            </>}
            {tab===1&&(issues.length&&held(task)?<>
              <h2>{task.p.reference} · {stationLabel(task)}</h2>
              <div className="sv-info"><b>{task.hold?'Validation technique du Bureau':task.incident?
                    name(task.incident.by)+' · '+when(task.incident.at):name(task.assigned_to||task.team)}</b>
                <p>{task.hold?.reasons?.join(' · ')} {task.issue_notes||task.block_reason||task.last_scrap?.reason}</p>
              </div>
              {task.hold?!bureau&&<p>Seul le Bureau peut lever ce blocage technique.</p>:
                <label>Solution apportée<select value={solution} onChange={e=>solve(e.target.value)}>
                 <option value="">Choisir une solution ou saisir une note</option>
                 {['Matériel disponible','Machine réparée','Consigne précisée','Contrôle conforme','Pièce à refaire'].map(s=><option key={s}>{s}</option>)}
                </select></label>}
              {noteField(task.hold?'Décision ou note technique':'Note de résolution')}
              <div className="sv-actions">{action('hold',!!reason)}
                {!bureau&&action('send')}
                {task.hold?bureau&&action('clear',!!reason,'sv-green'):action('resolve',!!reason,'sv-green')}</div>
            </>:<p>Les blocages levés sont consultables dans l’historique.</p>)}
            {tab===2&&<>
              <h2>Visa avant livraison</h2>
              <div className="sv-summary"><div>{finished.length} / {order.positions.length}<small>Positions finies</small></div>
                <div>{order.positions.reduce((n,p)=>n+Math.min(p.quantity,...p.operations.filter(t=>!t.delivery).map(t=>t.completed_quantity||0)),0)} / {order.positions.reduce((n,p)=>n+p.quantity,0)}<small>Pièces finies</small></div>
                <div className={blocks?'sv-blocked':''}>{blocks}<small>{blocks===1?'Blocage actif':'Blocages actifs'}</small></div></div>
              {visa.approved?<><div className="sv-info sv-approved"><b>{full?'Bon à livrer':'Atelier visé'} · {visa.position_visas?'Dernier visa de ':'Visa de '}{name(visa.by)}</b>
                 <p>{when(visa.at)} · Révision {visa.revision}</p><p>{visa.note}</p></div>
                 {validated.length>0?<div className="sv-validated">
                    <h3>Contrôles validés ({validated.length})</h3>
                    <ul>{validated.map(rule=><li key={rule.id}><Check aria-hidden="true"/>{rule.label}</li>)}</ul>
                 </div>:<p>Détail des contrôles indisponible pour ce visa.</p>}</>:
               order.status==='DONE'?<p>Chantier clôturé avant la mise en place du visa.</p>:
               !waiting?<><p>Terminez la fabrication, vérifiez les retours et levez les blocages avant le visa.</p>
                  {!!issues.length&&<button onClick={()=>navigate(1,issues[0])}>Voir les blocages</button>}</>:
               pending?<><div className="sv-info sv-pending">
                   <b>{phaseLabel} · {pending.positions.join(', ')} · {pending.stations.map(postName).join(', ')}</b>
                   <p>{pending.note}</p>
                   {pending.operator&&<p>{name(pending.operator)} · {count(pending.quantity)} par position</p>}
                   {pending.state==='RUNNING'&&pending.started_at&&<p>Début · {when(pending.started_at)}</p>}
                   {pending.state==='SUBMITTED'&&<p>Temps de reprise · {time(pending.seconds||0)} {Math.floor(pending.seconds||0)%60} s</p>}
                   {pending.correction&&<p>Correction signalée · {pending.correction}</p>}
                 </div>
                 {(!pending.state||pending.state==='SUBMITTED')?<>{noteField('Correction vérifiée')}{action('corrected',!!reason,'sv-primary')}</>:
                    <p>Visa suspendu jusqu’au retour de l’opérateur. Il doit terminer la reprise à la borne.</p>}</>:
               redo?<><p>Choisissez les positions à gauche. La reprise ne change pas la quantité fabriquée.</p>
                 <div className="sv-rework">
                   <label>Opérateur habilité<select value={target} onChange={e=>choose(e.target.value)}>
                     <option value="">{people.length?'Choisir un opérateur':'Aucun opérateur habilité'}</option>
                     {people.map(p=><option key={p.username} value={p.username}>{name(p.username)}</option>)}
                   </select></label>
                   <label>Quantité par position<input type="number" inputMode="numeric" min="1" step="1" max={maxUnits||undefined}
                     disabled={!group.length} value={units} onChange={e=>setUnits(e.target.value)}/></label>
                 </div>
                 {!!maxUnits&&<small>De 1 à {count(maxUnits)} par position · {group.length} position(s)</small>}
                 {noteField('Motif de la reprise')}
                 <div className="sv-actions"><button onClick={reset}>Annuler</button>{action('rework',validRework&&!!reason,'sv-danger')}</div></>:
               <><div className={'sv-rules'+(rules.length>3?' sv-many':'')}>
                 {rules.map(r=><button key={r.id} className="sv-check" aria-pressed={marks.includes(r.id)} disabled={busy}
                    onClick={()=>mark(marks.includes(r.id)?marks.filter(m=>m!==r.id):[...marks,r.id])}>
                    <i>{marks.includes(r.id)&&<Check/>}</i><span>{r.label}{!r.required&&' · facultatif'}{r.photo&&' · photo'}</span></button>)}
                 {!rules.length&&<p>Aucun contrôle défini. Contactez le Bureau.</p>}
                 </div>
                 {needsPhoto&&<div className="sv-proof">
                     <label>Photo requise pour le visa
                       <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={addPhoto}/>
                     </label>
                     {photo&&<><img alt="Photo du contrôle" src={photo}/><button onClick={()=>attach('')}>Retirer</button></>}
                 </div>}
                  {noteField(office?'Motif obligatoire du remplacement du chef par le Bureau':'Observations facultatives')}
                  <div className="sv-actions"><button className="sv-danger" onClick={()=>{
                      reset();changeRedo(true);go(0);post(rows.find(t=>!t.delivery&&readyPositions.includes(t.p)).station);
                  }}>Demander une reprise</button>{action('approve',validChecks&&!!signing.length&&(!office||!!reason),'sv-green')}</div></>}
            </>}
          </section>
        </div>
        <footer role="status">{stale&&revision!==null?<><b>Dossier modifié. Vérifiez les données.</b>
          <button onClick={()=>navigate(tab)}>Recharger les choix</button></>:feedback||'Les décisions sont enregistrées dans l’historique du chantier.'}</footer>
      </div>
      {(confirm||history)&&<div className="sv-shade"><article role="alertdialog" aria-modal="true" aria-label="Décision">
        {history?<><h2>Historique du chantier</h2>{!history.length&&<p>Aucune décision de supervision.</p>}
          {history.map((e,i)=><div key={i} className="sv-info" data-action={e.action}><b>{labels[e.action]}{e.bureau?' · Remplacement Bureau':''} · {name(e.by)} · {when(e.at)}</b>
            <p>{e.positions.join(', ')} {[...new Set(e.stations.map(postName))].join(', ')} {e.previous?.filter(Boolean).map(name).join(', ')} {e.operator&&' → '+name(e.operator)}</p><p>{e.note}</p>
            {e.action==='rework_submit'&&<p>Temps de reprise · {e.seconds} s</p>}
            {e.photo&&<img className="sv-preview" src={e.photo} alt="Justificatif du visa"/>}</div>)}
          <button autoFocus onClick={leave}>Retour</button></>:<>
          <h2>{labels[confirm.action]} ?</h2>
          <p>{workshopLabel(order)} · Révision {revision} · {user?.display_name||user?.username}</p>
          {!!confirm.task_ids.length&&<p>{chosen.map(t=>t.p.reference+' · '+stationLabel(t)).join(', ')}</p>}
          {['transfer','remove'].includes(confirm.action)&&<p>{count(qty)} → {confirm.operator?name(target):'Sans opérateur'}.
            Les participants et équipes seront retirés. Les blocages, temps et quantités sont conservés.</p>}
          {confirm.action==='approve'&&<p>Je valide uniquement {selectedMaterial} · {signing.map(p=>p.reference).join(', ')}. Le Bureau pourra préparer leur livraison.</p>}
          {confirm.action==='rework'&&<p>{count(confirm.quantity)} par position → {name(confirm.operator)}</p>}
          {confirm.photo&&<img className="sv-preview" src={confirm.photo} alt="Photo jointe au visa"/>}
          {confirm.action==='pause'&&<p>Arrêt des chronomètres de la tâche, participants et cycle machine compris.</p>}
          <p>{confirm.note}</p>
          <div className="sv-flex"><button autoFocus disabled={busy} onClick={leave}>Annuler</button>
            <button className="sv-primary" disabled={!canAct} onClick={save}>Confirmer</button></div>
        </>}
      </article></div>}
    </dialog>;
}

function listBlocks(rows){
    return new Set(rows.filter(held).map(t=>t.hold?t.p.id+'-tech':t.id)).size;
}
