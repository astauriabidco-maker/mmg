import React, { useEffect, useRef, useState } from 'react';
import WorkshopOperatorLot from "./WorkshopOperatorLot";
import { canStartInLot, pieceCount } from "../utils/workshopRelay";
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CornerUpLeft, Layers, ListChecks, Scissors, Truck, Wrench, ClipboardCheck } from 'lucide-react';
import mmgLogo from '../assets/mmg-make-metal.webp';
import { useAuth } from '../context/AuthContext';
import { useKioskInactivity } from '../utils/useKioskInactivity';
import { personalRows, workshopName } from '../utils/personalQueue';
import { workshopDay, workshopPriorityLabel } from '../utils/workshopSignals';
import api from '../services/api';
import './workshop-personal-queue.css';

const workshops = ['PVC','ALU','PLIAGE','AUTRES','ACIER','VOLET_ROULANT'];
const date = value => value ? value.slice(0,10).split('-').reverse().join('/') : 'Non renseignée';
function duration(seconds) {
    const n = Math.max(0,Math.floor(seconds || 0));
    return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(v=>String(v).padStart(2,'0')).join(':');
}

function useMyQueue(user) {
    // Always read the primary production scope, even under the shutters supervisor route.
    const sources = [
        {label:'Fabrication',path:'tasks'},
        ...(user.managesShutters ? [{label:'Volet roulant',path:'tasks',scope:'VOLET_ROULANT'}] : []),
        {label:'Activités internes et Pliage',path:'internal-activities',internal:true},
    ];
    const queries = useQueries({queries:sources.map(({path,scope,internal})=>({
        queryKey:['workshop',path,'personal-queue',user.username,user.role,scope || 'primary'],
        queryFn:async ({signal})=>{
            const {data} = await api.get('/v2/workshop/'+path,{
                params:{mine:true,atelier_chef:scope},signal,timeout:15000,personalQueue:true,
            });
            if (!Array.isArray(data)) throw new Error('Liste indisponible');
            return {items:data,internal,scope,fetched:Date.now()};
        },
        refetchOnMount:'always',retry:1,refetchInterval:10000,
    }))});
    return {
        data:queries.filter(q=>q.isSuccess && q.isFetchedAfterMount).map(q=>q.data),
        failures:sources.filter((_,idx)=>queries[idx].isError || queries[idx].isPaused).map(s=>s.label),
        loading:queries.some(q=>!q.isFetchedAfterMount && !q.isError && !q.isPaused),
        retry:()=>queries.forEach(q=>q.refetch()),
    };
}

// Keep the first (most urgent) row's position in the personal queue.
function readyLots(rows, username) {
    const groups = new Map();
    for (const row of rows) {
        if (row.internal || row.lot || row.share || !row.ready || row.current) continue;
        const task = row.group[0];
        if (!task.order_id || !task.station || task.assigned_to !== username || !canStartInLot(task)) continue;
        const key = JSON.stringify([row.workshop,task.order_id,task.station]);
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(row);
    }
    const grouped = new Map();
    for (const [key, children] of groups) {
        if (children.length < 2 || children.length > 200) continue;
        const group = children.map(r=>r.group[0]);
        const pieces = group.reduce((n,t)=>n+Number(t.available_quantity),0);
        const summary = children.length+' positions · '+pieceCount(pieces);
        const first = children[0];
        grouped.set(first.key,{...first,key:'ready-'+key,children,group,summary,
            reference:group[0].order_reference+' · '+summary});
        for (const child of children.slice(1)) grouped.set(child.key,null);
    }
    return rows.map(row=>grouped.has(row.key)?grouped.get(row.key):row).filter(Boolean);
}

function ReadyLot({row,user,disabled,scope,onOpen,onList}) {
    const client = useQueryClient();
    const [busy,setBusy] = useState(false);
    const refresh = async()=> {
        await client.invalidateQueries({queryKey:['workshop']});
    };
    return <article className="pq-detail pq-lot" aria-label="Lot prêt">
        <button type="button" className="pq-small-return" onClick={onList}><ArrowLeft/>Mes tâches</button>
        <div className="pq-between">
            <strong><Layers aria-hidden="true"/> {row.group[0].order_reference}</strong>
            <span className="pq-tag" data-tone={row.tone}>{row.status}</span>
        </div>
        <div className="pq-subject"><h2>{row.title} · {workshopName(row.workshop)}</h2>
            <b>{row.summary}</b></div>
        <div className="pq-info pq-schedule">
            <div>Fin atelier<b>{date(row.due)}</b></div>
            <div>Priorité<b>{workshopPriorityLabel(row.orderPriority)}</b></div>
        </div>
        {row.children.map(r=><React.Fragment key={r.key}>
            <button type="button" className="pq-position" disabled={busy} onClick={()=>onOpen(r)}>
                <span>Position {r.group[0].position_reference}</span>
                <strong>{pieceCount(Number(r.group[0].available_quantity))}</strong><ArrowRight/>
            </button>
            {r.note && <p className="pq-notice">{r.note}</p>}
        </React.Fragment>)}
        {disabled && <p className="pq-caution">Vérifiez les tâches en cours et la connexion avant de démarrer.</p>}
        <WorkshopOperatorLot quick tasks={row.group} selected={row.group[0]} user={user} scope={scope}
            onSaved={refresh} onLockChange={setBusy} disabled={disabled}/>
    </article>;
}

function Detail({ row, onOpen, running, now, onList }) {
    const dialog = useRef(null);
    const incremental = row.current || row.machine ? Math.max(0,(now-row.fetched)/1000) : 0;
    const label = row.lot ? 'Ouvrir mon lot' : row.delivery ? 'Voir le créneau' : row.internal ? 'Ouvrir la tâche' : 'Ouvrir la fiche';
    return <article className="pq-detail" aria-label="Détail de ma tâche">
        <div className="pq-between">
            <button type="button" className="pq-small-return" onClick={onList}><ArrowLeft/>Mes tâches</button>
            <span className="pq-tag">{workshopName(row.workshop)}</span>
            <span className="pq-tag" data-tone={row.tone}>{row.status}</span>
        </div>
        <div className="pq-subject"><strong>{row.reference}</strong><h2>{row.title}</h2></div>
        <div className="pq-info">
            <div>{row.lot ? 'Temps du lot' : row.machine ? 'Temps machine' : 'Temps passé'}
                <b>{duration(Number(row.seconds || 0)+incremental)}</b></div>
            {row.quantity > 0 && <div>{row.share ? 'Ma part terminée' : 'Pièces terminées'}<b>{row.completed} / {row.quantity}</b></div>}
            {row.estimated > 0 && <div>Durée estimée<b>{row.estimated} min</b></div>}
        </div>
        {row.quantity > 0 && <progress aria-label="Pièces terminées" max={row.quantity} value={row.completed}/>}
        {!row.internal && <div className="pq-info pq-schedule">
            <div>Fin atelier<b>{date(row.due)}</b></div>
            <div>Priorité<b>{workshopPriorityLabel(row.orderPriority)}</b></div>
        </div>}
        {row.note && <div className="pq-notice"><strong>{row.delivery ? 'Créneau et consigne' : 'Consigne et suivi'}</strong>
            <p>{row.note}</p></div>}
        {running && !row.current && row.ready && <p className="pq-caution">Mettez en pause ou terminez le travail en cours avant de changer de tâche.</p>}
        {row.delivery && <p>Le temps est géré depuis la tournée.</p>}
        <div className="pq-actions">
            {row.lot && <button type="button" onClick={()=>dialog.current?.showModal()}><Layers/>Voir les {row.group.length} positions</button>}
            <button type="button" className="pq-primary" onClick={()=>onOpen(row)}>{label}<ArrowRight/></button>
        </div>
        {row.lot && <dialog ref={dialog} aria-label="Positions du lot">
            <h2>{row.title} · Positions du lot</h2>
            {row.group.map(task=><p className="pq-between" key={task.id}>Position {task.position_reference}
                <strong>{task.completed_quantity || 0} / {task.quantity}</strong></p>)}
            <button type="button" className="pq-primary" onClick={()=>dialog.current.close()}>Fermer</button>
        </dialog>}
    </article>;
}

export default function WorkshopPersonalQueue({embedded,onOpen,initialKey}) {
    const {user,logout} = useAuth();
    const navigate = useNavigate();
    const exit = ()=>{logout();navigate(user.kiosk?'/atelier':'/login',{replace:true});};
    useKioskInactivity(user,exit);
    const {data,failures,loading,retry} = useMyQueue(user);
    const [now,setNow] = useState(Date.now);
    useEffect(()=>{const timer=window.setInterval(()=>setNow(Date.now()),1000);return ()=>window.clearInterval(timer);},[]);
    const rows = readyLots(personalRows(data,user.username,workshopDay(now)),user.username);
    const [filter,setFilter] = useState('');
    const [history,setHistory] = useState(false);
    const [key,setKey] = useState(initialKey);
    const [page,setPage] = useState(0);
    const [detail,setDetail] = useState(false);
    const active = rows.find(row=>row.current);
    const available = rows.filter(row=>row.finished===history);
    const filters = ['',...workshops.filter(w=>available.some(row=>row.workshop===w))];
    const effective = filters.includes(filter) ? filter : '';
    const filtered = available.filter(row=>!effective || row.workshop===effective);
    const pageSize = 6;
    const count = Math.max(1,Math.ceil(filtered.length/pageSize));
    const currentPage = Math.min(page,count-1);
    const visible = filtered.slice(currentPage*pageSize,(currentPage+1)*pageSize);
    const selected = visible.find(row=>row.key===key) || visible[0];
    const reset = value=>{setFilter(value);setKey(null);setPage(0);setDetail(false);};
    return <main className={'mmg-personal-queue'+(embedded?' pq-embedded':'')} data-show-detail={Boolean(selected && (detail || (selected.children && key == null)))}>
        {!embedded && <header className="pq-header">
            <img src={mmgLogo} alt="MMG"/><strong>Atelier</strong>
            <span>{user.display_name || user.username}</span>
            <button type="button" onClick={exit}>{user.kiosk?'Terminé sur cet écran':'Déconnexion'}</button>
        </header>}
        <div className="pq-frame">
            <div className="pq-between pq-heading">
                <div><h1>Mes tâches</h1><p>Toutes mes affectations par atelier</p></div>
                {active && <button type="button" className="pq-primary" onClick={()=>onOpen(active)}><CornerUpLeft/>
                    {active.lot?'Revenir à mon lot':active.internal?'Revenir à ma tâche':'Revenir à ma position'}</button>}
            </div>
            <nav aria-label="Filtrer par atelier" className="pq-filters">
                {filters.map(w=><button type="button" key={w} aria-pressed={effective===w} onClick={()=>reset(w)}>
                    {workshopName(w)||'Toutes'} <strong>{available.filter(row=>!w||row.workshop===w).length}</strong>
                </button>)}
                <button type="button" aria-pressed={history} className="pq-history" onClick={()=>{reset('');setHistory(!history);}}>
                    {history?'À faire':'Terminées'}</button>
            </nav>
            {failures.length>0 && <div className="pq-caution pq-between" role="alert">
                Liste partielle · {failures.join(', ')} indisponible
                <button type="button" onClick={retry}>Réessayer</button>
            </div>}
            {loading && <p role="status">Actualisation de mes tâches…</p>}
            <div className="pq-grid">
                <section aria-label="Mes affectations" className="pq-list">
                    {visible.map(row=>{
                        const Icon = row.lot || row.children ? Layers : row.delivery ? Truck : row.workshop==='PLIAGE' ? Scissors
                            : row.internal ? ListChecks : row.finished ? ClipboardCheck : Wrench;
                        return <button type="button" key={row.key} className="pq-row" aria-pressed={row.key===selected?.key}
                            onClick={()=>{setKey(row.key);setDetail(true);}}>
                            <Icon aria-hidden="true"/>
                            <span>{row.children?'Lot · ':''}{row.title} · {workshopName(row.workshop)}<small>{row.reference}</small></span>
                            <span className="pq-tag" data-tone={row.tone}>{row.status}</span>
                        </button>;
                    })}
                    {count>1 && <div className="pq-between">
                        <button type="button" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>Précédent</button>
                        <strong>{currentPage+1} / {count}</strong>
                        <button type="button" disabled={currentPage+1===count} onClick={()=>setPage(currentPage+1)}>Suivant</button>
                    </div>}
                    {!selected && !loading && !failures.length && <p>{history?'Aucune tâche terminée.':'Aucune tâche à faire.'}</p>}
                    <button className="pq-access" type="button" onClick={()=>onOpen({workshop:'',id:null})}>Fiches, lots et reprises</button>
                </section>
                {selected?.children ? <ReadyLot key={selected.key} row={selected} user={user}
                    disabled={Boolean(active || failures.length || loading || data.some(s=>s.items.some(t=>t.active_operator===user.username || t.active_operators?.some(p=>p.username===user.username))))}
                    scope={data.find(s=>!s.internal && s.items.includes(selected.group[0]))?.scope}
                    onOpen={onOpen} onList={()=>{setKey(selected.key);setDetail(false);}}/> : selected && <Detail key={selected.key} row={selected} now={now} running={active} onOpen={onOpen} onList={()=>{setKey(selected.key);setDetail(false);}}/>}
            </div>
        </div>
    </main>;
}
