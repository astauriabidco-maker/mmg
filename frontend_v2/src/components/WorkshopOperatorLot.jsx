import {Play} from 'lucide-react';
import React,{useEffect,useRef,useState} from 'react';
import api from '../services/api';
import Button from './ui/Button';
import Alert from './ui/Alert';
import {userHasPermission} from '../utils/roleNavigation';
import {canStartInLot,lotPositions,recordedPieces} from '../utils/workshopRelay';
import './workshop-lots.css';

const reasons=['Pièce manquante','Matière manquante','Panne machine','Défaut qualité','Consigne technique à préciser','Sécurité au poste','Autre blocage'];
const pauses=['Pause prévue','Changement d’outil','Réglage du poste','Consigne du chef','Autre pause'];
const displayTime=seconds=>[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
function lotPositionStatus(task) {
 if(task.active_lot)return 'Dans le lot en cours';
 if(task.status==='ISSUE')return 'Bloquée';
 if(task.status==='DONE')return 'Terminée';
 if(task.split_assignment)return 'Répartie entre opérateurs';
 if(task.participant_usernames?.length)return 'Parcours collectif';
 return canStartInLot(task)?'Prête':'En attente amont';
}
const message=e=>typeof e?.response?.data?.detail==='string'?e.response.data.detail:'Enregistrement non confirmé. Vérifiez la connexion et réessayez la même action.';
export default function WorkshopOperatorLot({tasks,selected,user,onSelect,onSaved,onLockChange,disabled,fetchedAt,quick=false,scope}) {
 const key='mmg-lot-pending:'+user.username;
 const [uncertain,setUncertain]=useState(()=>{try{return JSON.parse(sessionStorage.getItem(key)||'null');}catch{return null;}});
 const [loadedDraft,setLoadedDraft]=useState('');
 const [picked,setPicked]=useState([]),[mode,setMode]=useState(null),[reason,setReason]=useState(''),[blockedTask,setBlockedTask]=useState(''),[rows,setRows]=useState({}),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [receipt,setReceipt]=useState(null);
 const inFlight=useRef(false),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const running=tasks.find(t=>t.active_lot?.operator===user.username);
 const context=running||selected;
 const group=context?lotPositions(tasks,context):[];
 const lot=running?.active_lot;
 const history=[...new Map(group.flatMap(t=>t.lot_times||[]).map(entry=>[entry.lot_id,entry])).values()];
 const members=lot?group.filter(t=>lot.task_ids.includes(t.id)):group;
 const signature=(context?.order_id ?? context?.order_reference ?? '')+':'+(context?.station||'')+':'+(lot?.lot_id||'');
 useEffect(()=>{
  if(quick||!context)return;
  let draft;try{draft=JSON.parse(sessionStorage.getItem('mmg-lot-draft:'+user.username+':'+signature)||'null');}catch{draft=null;}
  setPicked(draft?.picked ? draft.picked.filter(id=>group.some(t=>t.id===id&&canStartInLot(t))) : group.filter(canStartInLot).slice(0,200).map(t=>t.id));
  setMode(lot ? draft?.mode||null : null);setRows(draft?.rows||{});setReason(draft?.reason||'');setBlockedTask(draft?.blockedTask||'');setError('');setLoadedDraft(signature);
 },[signature]);
 useEffect(()=>{
  if(quick||!context||loadedDraft!==signature)return;
  try{sessionStorage.setItem('mmg-lot-draft:'+user.username+':'+signature,JSON.stringify({picked,mode,rows,reason,blockedTask}));}catch{setError('Impossible de conserver le brouillon. Gardez cet écran ouvert.');}
 },[signature,loadedDraft,picked,mode,rows,reason,blockedTask]);
 useEffect(()=>{onLockChange?.(busy||Boolean(uncertain));},[busy,Boolean(uncertain),onLockChange]);
 const can=code=>userHasPermission(user,code);
 const transact=async command=>{
  if(inFlight.current||!navigator.onLine)return;
  inFlight.current=true;setBusy(true);setError('');setNotice('');setReceipt(null);
  try{sessionStorage.setItem(key,JSON.stringify(command));}catch{inFlight.current=false;setBusy(false);setError('Impossible de conserver la confirmation. Gardez cet écran ouvert et contactez le responsable.');return;}setUncertain(command);
  try{
   await api.post(command.url,command.body,command.personalQueue
    ? {personalQueue:true,params:{atelier_chef:command.scope}} : undefined);
   sessionStorage.removeItem(key);
   if(mounted.current){
    setUncertain(null);setMode(null);setRows({});
    if(command.body.rows)setReceipt(new Map(command.body.rows.map(row=>[row.task_id,recordedPieces(row)])));
    else setNotice('Action du lot enregistrée.');
    await onSaved();
   }
  }catch(e){
   if(mounted.current){
    if(e.response?.status>=400&&e.response.status<500&&![408,429].includes(e.response.status)){sessionStorage.removeItem(key);setUncertain(null);}
    setError(message(e));await onSaved();
   }
  }finally{inFlight.current=false;if(mounted.current)setBusy(false);}
 };
 const send=(action,body)=>transact({...(quick?{personalQueue:true,scope}:{}),url:action==='start'?'/v2/workshop/task-lots/start':'/v2/workshop/task-lots/'+lot.anchor_task_id+'/'+action,body:{...body,request_id:crypto.randomUUID(),...(action==='start'?{}:{lot_id:lot.lot_id})}});
 const setRow=(id,field,value)=>setRows(current=>({...current,[id]:{...current[id],[field]:value}}));
 const selectedIds=members.filter(task=>picked.includes(task.id)&&canStartInLot(task)).map(task=>task.id);
 const reportRows=members.map(t=>({task_id:t.id,quantity:Number(rows[t.id]?.quantity||0),scrap_quantity:Number(rows[t.id]?.scrap||0),scrap_reason:rows[t.id]?.reason||''}));
 const valid=reportRows.some(r=>r.quantity+r.scrap_quantity>0)&&reportRows.every(r=>Number.isInteger(r.quantity)&&r.quantity>=0&&Number.isInteger(r.scrap_quantity)&&r.scrap_quantity>=0&&r.quantity+r.scrap_quantity<=Number(members.find(t=>t.id===r.task_id).available_quantity)&&(!r.scrap_quantity||r.scrap_reason.trim()));
 if(!context||(group.length<2&&!lot&&!uncertain))return null;
 const locked=disabled||busy||Boolean(uncertain)||!navigator.onLine;
 const startDisabled=ids=>locked||!ids.length||!can('planning:start')||tasks.some(t=>t.active_operator===user.username||t.active_operators?.some(person=>person.username===user.username));
 if(quick){
  const ids=members.map(t=>t.id);
  return <>
   <button type="button" className="pq-primary pq-start" disabled={startDisabled(ids)||!!lot||ids.length>200||!members.every(canStartInLot)}
    onClick={()=>send('start',{task_ids:ids})}>
    <Play aria-hidden="true" fill="currentColor"/>{busy?'Démarrage…':'Démarrer le lot'}
   </button>
   {error&&<p role="alert" className="pq-caution">{error}</p>}
   {uncertain&&!busy&&<p role="alert">Vérifiez la dernière action dans « Fiches, lots et reprises » avant de démarrer.</p>}
  </>;
 }
 const showReceipt=members.some(task=>receipt?.has(task.id));
 return <section className="workshop-operator-lot" data-active-lot={lot ? "true" : undefined} aria-label="Lot de chantier au poste">
  <header><div><h2>{context.order_reference} · {context.station_name||context.station}</h2><p>{members.length} position(s) au même poste · un démarrage pour le lot</p></div>
   {lot&&<strong role="status">Lot en cours · {user.display_name||user.username}</strong>}
  </header>
  {lot&&<p><strong>Temps du lot : {displayTime(Math.max(0,Number(lot.elapsed_seconds||0)+Math.floor((Date.now()-(fetchedAt||Date.now()))/1000)))}</strong> · temps commun aux positions, sans double comptage.</p>}
  {!lot&&history.length>0&&<p>Temps enregistré des lots : <strong>{displayTime(history.reduce((total,entry)=>total+Number(entry.seconds||0),0))}</strong> · temps commun aux positions.</p>}
  {showReceipt ? <Alert tone="success" title="Déclaration du lot enregistrée." /> :
   !lot&&<p>Choisissez les positions prêtes. Les positions bloquées ou en attente du poste amont ne démarreront pas.</p>}
  <div className="workshop-lot-table"><table><caption className="sr-only">Avancement par position du lot</caption><thead><tr>{!lot&&<th>Choix</th>}<th>Position</th><th>Faites</th><th>Restantes</th><th>Disponible</th><th>État</th><th>Fiche</th></tr></thead><tbody>
   {members.map(t=><tr key={t.id}>{!lot&&<td data-label="Choix"><label className="workshop-lot-pick"><input type="checkbox" aria-label={'Inclure la position '+t.position_reference} checked={selectedIds.includes(t.id)} disabled={locked||!canStartInLot(t)} onChange={e=>setPicked(ids=>e.target.checked?[...ids,t.id]:ids.filter(id=>id!==t.id))}/></label></td>}
    <th scope="row" data-label="Position">{t.position_reference}</th><td data-label="Faites">{t.completed_quantity}</td><td data-label="Restantes">{Math.max(0,t.quantity-t.completed_quantity)}</td><td data-label="Disponible">{t.available_quantity}</td><td data-label="État">{lotPositionStatus(t)}{receipt?.has(t.id)&&<small className="block">{receipt.get(t.id)}</small>}</td><td data-label="Fiche"><Button type="button" variant="secondary" disabled={busy} onClick={()=>onSelect(t.id)}>Consulter {t.position_reference}</Button></td></tr>)}
  </tbody></table></div>
  {!lot&&<Button type="button" disabled={startDisabled(selectedIds)} onClick={()=>send('start',{task_ids:selectedIds})}>Démarrer le lot ({selectedIds.length} position{selectedIds.length===1?'':'s'})</Button>}
  {lot&&!mode&&<div className="workshop-lot-controls">
   <Button type="button" disabled={locked||!can('planning:stop')} onClick={()=>{setRows({});setMode('report');}}>Déclarer les quantités par position</Button>
   <Button type="button" variant="secondary" disabled={locked||!can('planning:pause')} onClick={()=>{setReason('');setMode('pause');}}>Mettre le lot en pause</Button>
   <Button type="button" variant="secondary" disabled={locked||!can('planning:report_issue')} onClick={()=>{setReason('');setBlockedTask('');setMode('issue');}}>Signaler une position bloquée</Button>
  </div>}
  {mode&&lot&&<form className="workshop-lot-form" aria-label="Résultat du lot" onSubmit={e=>{e.preventDefault();if(mode==='report'&&valid)send('report',{rows:reportRows});else if(mode==='pause'&&reason)send('pause',{reason});else if(mode==='issue'&&reason&&blockedTask)send('issue',{reason,task_id:Number(blockedTask)});}}>
   {mode==='report'?<><p>Ajoutez uniquement les pièces réalisées depuis la dernière déclaration. Une ligne vide vaut zéro ; les quantités déjà enregistrées sont conservées.</p>
    {members.map(t=><fieldset key={t.id} disabled={locked}><legend>Position {t.position_reference} · déjà {t.completed_quantity} / {t.quantity}</legend><div className="workshop-lot-controls">
     <label>Pièces bonnes {t.position_reference}<input type="number" inputMode="numeric" min="0" max={t.available_quantity} step="1" value={rows[t.id]?.quantity||''} onChange={e=>setRow(t.id,'quantity',e.target.value)}/></label>
     <label>Rebuts {t.position_reference}<input type="number" inputMode="numeric" min="0" max={t.available_quantity} step="1" value={rows[t.id]?.scrap||''} onChange={e=>setRow(t.id,'scrap',e.target.value)}/></label>
    </div>{Number(rows[t.id]?.scrap)>0&&<label>Motif du rebut {t.position_reference}<input required maxLength={4000} value={rows[t.id]?.reason||''} onChange={e=>setRow(t.id,'reason',e.target.value)}/></label>}</fieldset>)}
   </>:<>{mode==='issue'&&<><label>Position bloquée<select aria-label="Position bloquée" required value={blockedTask} disabled={locked} onChange={e=>setBlockedTask(e.target.value)}><option value="">Choisir une position</option>{members.map(t=><option key={t.id} value={t.id}>{t.position_reference}</option>)}</select></label><p>Le lot sera mis en pause. Seule cette position sera bloquée ; les autres pourront être reprises ensemble.</p></>}<label>{mode==='issue'?'Motif du blocage':'Motif de pause du lot'}<select aria-label={mode==='issue'?'Motif du blocage':'Motif de pause du lot'} required disabled={locked} value={reason} onChange={e=>setReason(e.target.value)}><option value="">Choisir un motif</option>{(mode==='issue'?reasons:pauses).map(value=><option key={value}>{value}</option>)}</select></label></>}
   <div className="workshop-lot-controls"><Button type="submit" disabled={locked||(mode==='report'?!valid:!reason||(mode==='issue'&&!blockedTask))}>Confirmer le résultat du lot</Button><Button type="button" variant="secondary" disabled={locked} onClick={()=>setMode(null)}>Annuler</Button></div>
  </form>}
  {uncertain&&!busy&&<Alert tone="warning"><p>Résultat non confirmé. Conservez cet écran et vérifiez la même demande.</p><Button type="button" variant="secondary" onClick={()=>transact(uncertain)}>Vérifier et réessayer la même action du lot</Button></Alert>}
  {error&&<Alert tone="error">{error}</Alert>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
