import WorkshopTeam from './WorkshopTeam';
import { OrderList, WorkFilters } from './WorkshopWorkList';
import WorkshopBoard from './WorkshopBoard';
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Inbox, Users, ArrowRight, AlertTriangle } from 'lucide-react';
import Button from './ui/Button';
import { workshopBlocks, coordinationRows, teamRows, coordinationPriority, tasksByOrder, orderGuidance, sortCoordinationOrders, positionsForWorkshop, materialsForOrder, workshopLabel, workshopCodeLabel } from '../utils/workshopCoordination';
import { orderSignals, workshopDay } from '../utils/workshopSignals';
import WorkshopSignalBadges from './WorkshopSignalBadges';
import { relayStatus, stationLabel } from '../utils/workshopRelay';
import WorkshopOrderThumbnail from './WorkshopOrderThumbnail';
import './workshop-coordination.css';

export default function WorkshopCoordination({orders,resources,user,canAssign,stale,loading,resourcesPending,onDirtyChange,renderDetails,material='ALL',guided=false,viewToggle,renderToolbar,hidePersonalTasks=false,initialTeam=false}) {
    const [pane,setPane]=useState(initialTeam ? 'team' : 'received');
    const [layout,setLayout]=useState(guided ? 'liste' : 'kanban');
    const scopedOrders=orders.map(order=>({...order,positions:positionsForWorkshop(order,material)}));
    const [query,setQuery]=useState('');
    const [team,setTeam]=useState('ALL');
    const [scope,setScope]=useState('OPEN');
    const [focus,setFocus]=useState(guided && !initialTeam ? 'assign' : 'ALL');
    const [targetPositionId,setTargetPositionId]=useState(null);
    const [inspect,setInspect]=useState(false);
    const [selectedId,setSelectedId]=useState(null);
    const [drafts,setDrafts]=useState({});
    const dirty=Object.values(drafts).some(value=>value.dirty||value.busy);
    const busy=Object.values(drafts).some(value=>value.busy);
    function trackDirty(key,dirty,busy=false){setDrafts(current=>{const before=current[key];if(Boolean(before?.dirty)===dirty&&Boolean(before?.busy)===busy)return current;const next={...current};if(!dirty&&!busy)delete next[key];else next[key]={dirty,busy};return next;});}
    const heading=useRef(null);
    useEffect(()=>{onDirtyChange?.(dirty,busy);},[dirty,busy,onDirtyChange]);
    const rows=coordinationRows(scopedOrders);
    const teams=[...new Set([...(resources?.teams || []),...rows.map(row=>row.task.team).filter(Boolean)])].sort();
    const search=query.trim().toLocaleLowerCase('fr');
    const matchingOrders=scopedOrders.filter(order=>(scope==='ALL'||!['DONE','COMPLETED','CANCELLED'].includes(order.status))&&
        (!search||[order.reference,order.commercial_reference,...(order.positions||[]).map(p=>p.reference)].join(' ').toLocaleLowerCase('fr').includes(search))&&
        (team==='ALL'||(order.positions||[]).some(p=>(p.operations||[]).some(task=>task.team===team))));
    const matching = new Set(matchingOrders);
    const inScope = rows.filter(({order,task})=>matching.has(order)&&(team==='ALL'||task.team===team));
    const {atelier,bureau} = workshopBlocks(inScope);
    const blocked = [...atelier,...bureau];
    const hasBlock = order => blocked.some(row=>row.order===order);
    const focusCount = key => key==='blocked' ? blocked.length :
        matchingOrders.filter(order=>key==='ALL'||orderGuidance(order).kind===key).length;
    const visibleOrders=sortCoordinationOrders(matchingOrders).filter(order=>focus==='blocked'?hasBlock(order):focus==='ALL'||orderGuidance(order).kind===focus);
    const focusOptions=renderToolbar && guided ? [['assign','À répartir'],['running','En cours'],['blocked','Blocages'],['ALL','Toutes']] : guided ? [['assign','À répartir'],['blocked','Blocages'],['ALL','Toutes']]
        : [['ALL','Toutes'],['assign','À répartir'],['blocked','Blocages']];
    if(matchingOrders.some(order=>orderGuidance(order).kind==='visa'))focusOptions.splice(-1,0,['visa','À viser']);
    const selected=orders.find(order=>order.id===selectedId);
    const supervisorTeam = Boolean(renderToolbar && guided);
    const [fromTeam,setFromTeam] = useState(false);
    const teamTrigger = useRef(null);
    const tracking = supervisorTeam && pane === 'team';
    const operators = teamRows(tracking ? matchingOrders : visibleOrders,resources?.operators||[],team);
    function backToTeam() {
        if (!dirty && !busy) setSelectedId(null);
        setPane('team');
        requestAnimationFrame(()=>teamTrigger.current?.focus());
    }
    function open(order, position = null, showIssue = false) {
        if(busy)return;
        if((selectedId!==order.id || position != null && targetPositionId!==position) && dirty && !window.confirm('Des modifications ne sont pas enregistrées. Changer de dossier et les abandonner ?'))return;
        if(selectedId!==order.id || position != null && targetPositionId!==position)setDrafts({});
        const positionId = position ?? (dirty && selectedId === order.id ? targetPositionId : orderGuidance(order).targetPositionId);
        setFromTeam(tracking);
        if (tracking) teamTrigger.current = document.activeElement;
        setInspect(showIssue || position===null && ((hasBlock(order) && (focus==='blocked'||pane==='team')) || ['blocked','visa'].includes(orderGuidance(order).kind)));
        setSelectedId(order.id);
        setTargetPositionId(positionId);
        setPane('dispatch');
        window.requestAnimationFrame(()=>heading.current?.focus());
    }
    function navigate(value) {
        if (renderToolbar && guided && value !== pane && pane !== 'dispatch') {
            setFocus(value === 'team' ? 'ALL' : 'assign');
            if (value === 'team') { setQuery(''); setScope('OPEN'); }
        }
        setPane(value);
    }
    const tabs=[['received','Commandes reçues',Inbox],['team','Équipes et suivi',Users]];
    const day=workshopDay();
    const supervisorList = Boolean(renderToolbar && guided && pane === 'received' && layout === 'liste');
    function renderOrder(order, preview = false){
        const guide=orderGuidance(order);const summary=guide.summary;const draft=order.status==='DRAFT';
        const alerts=orderSignals(order,day).filter(signal=>['priority','today','tomorrow','late','risk','blocked','overrun'].includes(signal.key));
        const urgency=alerts.some(signal=>signal.tone==='critical')?'critical':alerts.length?'warning':undefined;
        return <article aria-label={preview === true ? "Dossier sélectionné" : `Dossier reçu ${order.reference}`} key={order.id} data-urgency={preview === true ? undefined : urgency} className={"mmg-coordination-order mmg-coordination-order--"+guide.kind}>
                <div className="mmg-coordination-order-title"><WorkshopOrderThumbnail position={(order.positions||[]).find(position=>position.visual_url)} /><div><h4>{workshopLabel(order)}</h4>{order.commercial_reference&&order.commercial_reference!==order.reference?<p className="mmg-coordination-secondary">{[order.commercial_reference,order.reference].filter(Boolean).join(' · ')}</p>:null}<p>{summary.positions} position(s) · {summary.quantity} unité(s) · {materialsForOrder(orders.find(full=>full.id===order.id)||order).map(workshopCodeLabel).join(' + ')}</p>{material!=='ALL'&&<p className="mmg-coordination-secondary">Partie {workshopCodeLabel(material)} · {summary.positions} / {(orders.find(full=>full.id===order.id)?.positions||[]).length} positions du dossier</p>}<p className="mmg-coordination-secondary">Priorité : {coordinationPriority(order.priority)}</p><p className="mmg-coordination-secondary">{order.due_date?'Échéance : '+order.due_date.slice(0,10).split('-').reverse().join('/'):'Sans échéance'}</p>{alerts.length>0&&<WorkshopSignalBadges signals={alerts} className="mmg-coordination-order-urgency"/>}</div></div>
                <div className="mmg-coordination-order-state"><strong>{guide.kind==='blocked'&&<AlertTriangle size={18} aria-hidden="true"/>}{guide.label}</strong>{!draft&&<span>{summary.assigned} / {summary.open} postes ouverts attribués{summary.unassigned>0?' · Affectations existantes conservées':''}</span>}</div>
                {preview !== true && <Button variant={canAssign&&(guide.kind==='blocked'||guide.kind==='assign')?'primary':'secondary'} disabled={draft||loading} onClick={()=>open(order)}>{canAssign ? (guided && guide.kind === 'assign' ? 'Affecter les tâches' : guide.action) : draft ? 'Contrôle bureau requis' : 'Consulter la répartition'} <ArrowRight size={16} aria-hidden="true" /></Button>}
            </article>}
    const layoutControls = <div className="mmg-workshop-layout" role="group" aria-label="Affichage des commandes">{['kanban','liste'].map(value=><Button key={value} variant={layout===value?'primary':'secondary'} aria-pressed={layout===value} onClick={()=>setLayout(value)}>{value==='kanban'?'Kanban':'Liste'}</Button>)}</div>;
    const detailHeading = <>
        {fromTeam ? <Button variant="quiet" disabled={busy} onClick={backToTeam}>Retour à mon équipe</Button>
            : <Button variant="quiet" onClick={()=>navigate('received')}>Retour aux commandes</Button>}
        <h3 ref={heading} tabIndex={-1}>{selected?`Répartition · ${renderToolbar && selected.commercial_reference && selected.commercial_reference !== selected.reference ? selected.commercial_reference + " · " : ""}${selected.reference}`:'Choisir une commande'}</h3>
    </>;
    const navigation = (!guided || pane !== 'dispatch') && <nav className="mmg-coordination-nav" aria-label="Organisation de mon atelier">{tabs.map(([value,label,Icon])=><button type="button" key={value} aria-label={label} aria-pressed={pane===value||(value==='received'&&pane==='dispatch')} className={pane===value||(value==='received'&&pane==='dispatch')?'is-current':''} onClick={()=>navigate(value)}><Icon size={20} aria-hidden="true"/><span>{value==='received'?'Commandes':'Équipes'}</span>{value==='team'&&!tracking&&blocked.length>0&&<span className="mmg-coordination-count">{blocked.length} blocage(s)</span>}</button>)}{pane==='received'&&!guided&&layoutControls}{pane==='received'&&viewToggle}</nav>;
    return <div className="mmg-coordination" data-team={tracking || undefined}>

        {renderToolbar ? renderToolbar(pane === 'dispatch' ?
            <div className="mmg-chief-detail-heading">{detailHeading}
                {dirty && <span role="status">Choix non enregistrés</span>}
            </div> : navigation) : navigation}
        {!canAssign&&<p role="status" className="mmg-coordination-notice">Consultation uniquement : vous ne disposez pas du droit de répartir les tâches.</p>}
        {!tracking && (!guided || pane !== 'dispatch') && <div className="mmg-coordination-filters">
            <label><span>Rechercher un dossier ou une position</span><input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder={renderToolbar ? "Dossier ou position…" : "Référence du devis, position…"} /></label>
            <details className="mmg-coordination-extra-filters" open={pane==='team'||undefined}><summary>{renderToolbar ? <>Filtres<span className="sr-only"> complémentaires</span></> : "Filtres complémentaires"}</summary><div><label>Équipe des tâches<select value={team} onChange={event=>setTeam(event.target.value)}><option value="ALL">Toutes les équipes</option>{teams.map(name=><option key={name}>{name}</option>)}</select></label>
            <label>Dossiers<select value={scope} onChange={event=>setScope(event.target.value)}><option value="OPEN">Dossiers ouverts</option><option value="ALL">Inclure l’historique</option></select></label>{!hidePersonalTasks && <Link className="mmg-coordination-link" to="/workshop/tasks" onClick={event=>{if(dirty&&!window.confirm('Des modifications ne sont pas enregistrées. Ouvrir vos tâches et les abandonner ?'))event.preventDefault();}}>Mes tâches personnelles <ArrowRight size={16} aria-hidden="true" /></Link>}{guided && pane === 'received' && layoutControls}</div></details>
        </div>}
        {supervisorList ? <div className="mmg-coordination-focus ws-focus">
            <WorkFilters value={focus} onChange={setFocus} options={focusOptions.map(([id,label]) =>
                [id,label,focusCount(id)])} />
        </div> : !tracking && pane!=='dispatch'&&<div className="mmg-coordination-focus" role="group" aria-label="Travail à traiter">{focusOptions.map(([value,label])=><button type="button" key={value} aria-pressed={focus===value} onClick={()=>setFocus(value)}>{label} <span>{focusCount(value)}</span></button>)}</div>}
        {loading&&<p role="status">Chargement des dossiers de l’atelier…</p>}
        {!loading&&stale&&<p role="alert" className="mmg-coordination-notice">Informations non actualisées. Rechargez les données avant toute affectation.</p>}
        {pane!=='team'&&(pane!=='dispatch'||!selected)&&<section aria-label={pane==='received'?'Commandes reçues du bureau':'Choisir une commande à répartir'} className="mmg-coordination-register">
            <div className={guided ? 'mmg-coordination-section-heading' : 'sr-only'}><h3>{guided ? focusOptions.find(([value]) => value === focus)?.[1] : pane==='received'?'Vos commandes':'Choisir une commande'}</h3><span>{bureau.length>0 && focus==='blocked' ? atelier.length+' atelier · '+bureau.length+' Bureau' : visibleOrders.length+' dossier(s)'}</span></div>
            {!loading&&!stale&&!visibleOrders.length&&<p className="mmg-coordination-empty">{guided && focus === 'assign' && orders.length ? 'Aucun dossier à répartir pour ce choix. Ouvrez Toutes pour consulter les autres dossiers.'
                : orders.length ? 'Aucune commande pour ce choix. Sélectionnez Toutes, effacez la recherche ou incluez l’historique.'
                : 'Aucune commande reçue. Les dossiers apparaîtront après transmission par le bureau.'}</p>}
            {layout==='kanban'?<WorkshopBoard orders={visibleOrders} renderOrder={renderOrder}/>:supervisorList
                ? <OrderList orders={visibleOrders} open={open} renderOrder={renderOrder} loading={loading} canAssign={canAssign} />
                : <div className="mmg-coordination-order-grid">{visibleOrders.map(order => renderOrder(order))}</div>}
        </section>}
        {supervisorTeam && (tracking || (pane==='dispatch' && fromTeam)) && <div hidden={!tracking}>
            <WorkshopTeam operators={operators} blocked={blocked} user={user} teams={teams} team={team} onTeam={setTeam}
                open={open} pending={loading || resourcesPending} unavailable={!resources} stale={stale} />
        </div>}
        {!supervisorTeam && pane==='team'&&<section aria-label="Coordination des équipes" className="mmg-coordination-register">
            <div className="mmg-coordination-section-heading"><h3>Qui fait quoi</h3><span>État des tâches affectées</span></div>
            <p className="mmg-coordination-explanation">« Sans tâche active » indique l’absence de chronomètre opérateur en cours ; cela ne confirme pas la présence ou la disponibilité de la personne.</p>
            {resourcesPending&&<p role="status">Chargement des équipes et des postes habilités…</p>}
            {!resources&&!resourcesPending&&!loading&&<p className="mmg-coordination-empty">La liste des opérateurs habilités est indisponible. Réessayez les ressources.</p>}
            {resources&&operators.length===0&&<p className="mmg-coordination-empty">Aucun opérateur ne correspond à cette équipe ou aux ressources disponibles.</p>}
            {operators.map(operator=><article key={operator.username} aria-label={`Suivi de ${operator.username}`} className="mmg-coordination-person">
                <div><h4>{operator.full_name||operator.username}{operator.username===user?.username?' · Vous':''}</h4><p>{operator.active.length?`${operator.active.length} tâche(s) en cours`:'Sans tâche active'}</p><p className="mmg-coordination-secondary">{operator.assigned.length} opération(s) affectée(s) · {operator.stations.length} poste(s) habilité(s)</p></div>
                <div>{operator.assigned.length?<div className="mmg-team-orders">{tasksByOrder(operator.assigned).map(group=><details key={group.order.id} className="mmg-team-order"><summary>{workshopLabel(group.order)} · {new Set(group.rows.map(row=>row.position.id)).size} position(s) · {group.rows.length} opération(s)</summary><ul className="mmg-coordination-task-list">{group.rows.map(({order,position,task})=><li key={task.id}><button type="button" onClick={()=>open(order)}><span><strong>{order.commercial_reference||order.reference} · {position.reference}</strong><span>{stationLabel(task)} · {relayStatus(task)}</span></span><span className="mmg-coordination-numbers">{task.completed_quantity||0} / {task.quantity??position.quantity} réalisées <ArrowRight size={16} aria-hidden="true" /></span></button></li>)}</ul></details>)}</div>:<p className="mmg-coordination-secondary">Aucune opération ouverte affectée.</p>}</div>
            </article>)}
            <div className="mmg-coordination-section-heading"><h3><AlertTriangle size={20} aria-hidden="true"/> Blocages à traiter</h3></div>
            {!blocked.length?<p className="mmg-coordination-empty">Aucun blocage signalé dans ce périmètre.</p>:<ul className="mmg-coordination-issues">{blocked.map(({order,position,task,hold})=><li key={task.id}><div><strong>{order.reference} · {position.reference} · {stationLabel(task)}</strong><p>{hold ? 'Validation Bureau · '+(hold.reasons?.join(' · ') || 'Contrôle technique requis') : task.issue_notes||'Motif à vérifier avec l’opérateur.'}</p></div><Button variant="secondary" onClick={()=>open(order)}>Ouvrir pour traiter</Button></li>)}</ul>}
        </section>}
        <section hidden={pane!=='dispatch'} aria-label="Dossier à organiser" className="mmg-coordination-detail">
            {renderToolbar ? null : guided ? <div className="mmg-chief-detail-heading">{detailHeading}</div> : detailHeading}
            {!selected&&<p>Choisissez un dossier ci-dessus pour consulter ses positions, ses documents et ses affectations.</p>}
            {selected&&<>{(!renderToolbar && selected.commercial_reference&&selected.commercial_reference!==selected.reference)&&<p className="mmg-coordination-identity">{[selected.commercial_reference,selected.reference].filter(Boolean).join(' · ')}</p>}{!guided && <p>Ouvrez une position, vérifiez les affectations puis modifiez uniquement les postes nécessaires. Les affectations existantes sont conservées tant que vous ne les modifiez pas explicitement.</p>}{dirty&&!renderToolbar&&<p role="status">Des choix ne sont pas encore enregistrés.</p>}<div key={selected.id + ":" + targetPositionId}>{renderDetails(selected,trackDirty,targetPositionId,inspect)}</div></>}
        </section>
    </div>;
}
