import WorkshopRoute from './WorkshopRoute';
import Supervision from './WorkshopSupervision';
import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowDown, Check, CheckCircle, ChevronLeft, ChevronRight, PlayCircle, Grid, Lock, Plus, User, X } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import api from '../services/api';
import { isBlocked, isClosed, isRunning } from '../utils/workshopSignals';
import { relayOwner, stationLabel } from '../utils/workshopRelay';
import WorkshopOrderThumbnail from './WorkshopOrderThumbnail';
import './workshop-assignment-grid.css';

const count = (n, label) => n + ' ' + label + (n > 1 ? 's' : '');
const display = person => person.full_name || person.label || person.username;
const canWork = (person, task) => person.stations?.some(station => (station.code || station) === task.station);
const code = task => stationLabel(task).replace(/\s+(?:PVC|ALU|ACIER|VOLET[ _]ROULANT)$/i, '');
const PAGE = 6;
const sameIds = (ids, selected) => Array.isArray(ids) && ids.length === selected.size &&
    new Set(ids).size === selected.size && ids.every(id => selected.has(id));

function describe(position, task, people) {
    if (!task) return ['none', 'Hors gamme', null];
    if (task.status === 'CANCELLED') return ['none', 'Annulé', Lock];
    if (isClosed(task.status)) return ['done', 'Terminé', CheckCircle];
    if (task.technical_hold || position.technical_hold || isBlocked(task.status)) return ['hold', 'Bloqué', AlertTriangle];
    if (task.active_lot || task.active_operators?.length || task.machine_running || isRunning(task.status))
        return ['taken', 'En cours', PlayCircle];
    if (task.split_assignment || task.quantity_shares?.length) return ['taken', 'Réparti', User];
    const owner = relayOwner(task) || task.participant_usernames?.[0];
    if (owner) return ['taken', people.has(owner) ? display(people.get(owner)) : owner, User];
    if (!['PENDING','PAUSED'].includes(task.status)) return ['none', 'Indisponible', Lock];
    return Number(task.available_quantity) > 0 ? ['ready', 'Prêt', PlayCircle] : ['free', 'Libre', Plus];
}

export function Overlay({ title, children, busy, onClose }) {
    const ref = useRef(null);
    useEffect(() => {
        const node = ref.current;
        node.showModal();
        return () => node.close();
    }, []);
    return <dialog className="ag-dialog" aria-label={title} ref={ref}
        onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
        <div className="ag-line"><h3>{title}</h3>
            <button type="button" disabled={busy} onClick={onClose}><X/> Fermer</button></div>
        {children}
    </dialog>;
}

export function Pager({ page, length, size, setPage, label }) {
    if (length <= size) return null;
    return <div className="ag-pager">
        <button type="button" aria-label={label + ' précédents'} disabled={!page} onClick={() => setPage(page-1)}><ChevronLeft/></button>
        {page+1} / {Math.ceil(length/size)}
        <button type="button" aria-label={label + ' suivants'} disabled={(page+1)*size >= length} onClick={() => setPage(page+1)}><ChevronRight/></button>
    </div>;
}

export function OperatorChoice({ team, username, operator, enabled, locked, onSelect, help }) {
    const [teamPage, setTeamPage] = useState(0);
    const lastTeamPage = Math.max(0,Math.ceil(team.length/6)-1);
    const staffPage = Math.min(teamPage,lastTeamPage);
    const ordered = [...team].sort((a,b)=>Number(b.username===username)-Number(a.username===username));
    return (
        <section>
            <div className="ag-line"><h3>Choisir un opérateur</h3>
                <Pager page={staffPage} length={team.length} size={6} setPage={setTeamPage} label="Opérateurs"/></div>
            {!team.length && <span>Aucun opérateur habilité</span>}
            <div className="ag-people">{ordered.slice(staffPage*6,staffPage*6+6).map(person=>{
                const name=display(person), active=operator===person.username, self=person.username===username;
                return <button type="button" key={person.username} disabled={locked||!enabled(person)} aria-pressed={active}
                    title={!enabled(person)?'Habilitation manquante pour un poste choisi':name}
                    onClick={()=>{onSelect(active?'':person.username);}}>
                    <b aria-hidden="true">{active?<Check/>:name?.[0]?.toUpperCase()}</b>
                    <span>{self?'Moi · ':''}{name}</span>
                </button>;
            })}</div>
            {help}
        </section>
    );
}

export default function WorkshopAssignmentGrid({ order, positions, firstPositionId, operators, username,
    material, disabled, onSaved, onDraft, renderPosition, renderTask, user, inspect }) {
    const supervise = useRef(null);
    const first = Math.max(0, positions.findIndex(p => p.id === firstPositionId));
    const [page, setPage] = useState(Math.floor(first/PAGE));
    const [selection, setSelection] = useState(new Set());
    const [operator, setOperator] = useState('');
    const [revision, setRevision] = useState(null);
    const [info, setInfo] = useState('');
    const [plan, setPlan] = useState(null);
    const [detail, setDetail] = useState(null);
    const [editing, setEditing] = useState({dirty:false, busy:false});
    const [uncertain, setUncertain] = useState(false);
    const people = new Map(operators.map(person => [person.username, person]));
    const cells = positions.flatMap(position => (position.operations || []).map(task => ({
        position, task, state:describe(position,task,people),
    })));
    // A station can recur on the same position. Keep the individual task IDs distinct.
    const stations = [...new Map(cells.map(({task}) => [task.station, code(task)]))];
    const available = cells.filter(cell => ['ready','free'].includes(cell.state[0]));
    const selected = available.filter(({task}) => selection.has(task.id));
    const team = operators.filter(person => cells.some(({task}) => canWork(person, task)));
    const enabled = person => selected.every(({task}) => canWork(person, task));
    const chosen = people.get(operator);
    const picked = [...new Set(selected.map(cell => cell.position))];
    const posts = [...new Set(selected.map(cell => cell.task.station))];
    const currentPage = Math.min(page, Math.max(0,Math.ceil(positions.length/PAGE)-1));
    const shown = positions.slice(currentPage*PAGE, (currentPage+1)*PAGE);
    const current = picked[0] || shown.find(p => p.id === firstPositionId) || shown[0];
    const dirty = Boolean(selection.size || operator);
    const stale = dirty && (revision !== order.revision || selected.length !== selection.size || (operator && (!chosen || !enabled(chosen))));
    const route = '/v2/workshop/orders/' + order.id;
    function clear(message = '') {
        setSelection(new Set()); setOperator(''); setRevision(null); setPlan(null); setInfo(message);
        setUncertain(false);
    }
    const preview = useMutation({
        mutationFn: async body => (await api.post(route + '/selection-preview',body)).data,
        onSuccess: (result,body) => {
            if (!result.can_assign || result.revision !== body.expected_revision || result.material !== material ||
                result.assigned_to !== body.assigned_to || !sameIds(result.free_task_ids,new Set(body.task_ids))) {
                setInfo('Sélection indisponible. Actualisez le dossier et vérifiez les habilitations.');
                return;
            }
            setPlan(body);
        },
        onError: error => setInfo(errorText(error)),
    });
    function errorText(error) {
        const reason = error.response?.data?.detail;
        return typeof reason === 'string' ? reason : 'Vérification impossible. Actualisez le dossier avant de réessayer.';
    }
    const save = useMutation({
        mutationFn: async body => (await api.patch(route + '/assign-selection',body)).data,
        onSuccess: async (result,body) => {
            const matches = sameIds(result.assigned_task_ids,new Set(body.task_ids));
            clear(matches ? count(body.task_ids.length,'tâche') + (body.task_ids.length > 1 ? ' confiées à ' : ' confiée à ') + (chosen ? display(chosen) : body.assigned_to) :
                'Résultat inattendu. Vérifiez le dossier.');
            await onSaved();
        },
        onError: error => {
            setPlan(null);
            const unknown = !error.response || error.response.status >= 500 || error.response.status === 408;
            setUncertain(unknown);
            setInfo(unknown ? 'Enregistrement incertain. Actualisez et contrôlez les noms avant de refaire vos choix.' : errorText(error));
            if (unknown) void onSaved();
        },
    });
    const busy = preview.isPending || save.isPending || editing.busy;
    const locked = Boolean(disabled || busy || stale || uncertain);
    const valid = !locked && selection.size > 0 && chosen && enabled(chosen);
    useEffect(() => { onDraft(dirty || editing.dirty,busy); },[dirty,editing.dirty,busy,onDraft]);

    function toggle(list) {
        if (locked || !list.length) return;
        const next = new Set(selection);
        const remove = list.every(({task}) => next.has(task.id));
        for (const {task} of list) {
            if (remove) next.delete(task.id); else next.add(task.id);
        }
        if (next.size > 2000) {
            setInfo('Plus de 2 000 tâches. Sélectionnez moins de postes pour cette affectation.');
            return;
        }
        setSelection(next); setRevision(order.revision); setInfo('');
        if (chosen && available.some(({task}) => next.has(task.id) && !canWork(chosen,task))) {
            setOperator(''); setInfo('Choisissez un opérateur habilité à tous les postes sélectionnés.');
        }
    }
    function openDetails(position, task = null) {
        if (busy) return;
        setDetail({ positionId:position.id, taskId:task?.id });
    }
    function closeDetails() {
        if (editing.busy || (editing.dirty && !window.confirm('Abandonner les changements de cette fiche ?'))) return;
        setEditing({dirty:false,busy:false});setDetail(null);
    }
    const pos = positions.find(p => p.id===detail?.positionId);
    const operation = pos?.operations?.find(t => t.id===detail?.taskId);
    const selectedPost = posts.length === 1 ? code(selected[0].task) : count(posts.length,'poste');
    const pieces = picked.reduce((sum,p) => sum + Number(p.quantity || 0),0);
    const detailHold = pos?.technical_hold || operation?.technical_hold;
    const help = selected.length>0 && team.some(person=>!enabled(person))
        ? <small className="ag-help">En gris, les opérateurs non habilités à tous les postes choisis.</small> : null;
    const warning = stale ? 'Le dossier a changé. Effacez la sélection et vérifiez les tâches.' : info;
    return <div className="ag-root">
        <div className="ag-panel">
            <div className="ag-line">
                <div><h3>Choisir les tâches</h3><span>{count(positions.length,'position')} · {count(positions.reduce((n,p)=>n+Number(p.quantity||0),0),'pièce')} · {count(available.length,'tâche')} libre{available.length>1?'s':''}</span></div>
                <Pager page={currentPage} length={positions.length} size={PAGE} setPage={setPage} label="Groupes de positions"/>
                <div className="ag-actions">
                    <WorkshopRoute positions={positions}/><Supervision order={order} user={user} operators={operators} onSaved={onSaved} disabled={disabled} autoOpen={inspect} advanced={openDetails}>
                        {show=>{supervise.current=show;return <button type="button" disabled={locked||dirty} onClick={()=>show()}>
                         {order.status==='AWAITING_VISA'?'Visa requis':order.visa?.approved?'Voir le visa':'Superviser'}</button>;}}
                    </Supervision>
                    <button type="button" onClick={()=>clear()} disabled={busy || !dirty}><X/> Effacer la sélection</button>
                    <button type="button" disabled={locked || !available.length} aria-pressed={!!available.length && selected.length===available.length}
                        onClick={()=>toggle(available)}><Grid/> Tout le chantier</button>
                </div>
            </div>
            <div className="ag-scroll">
            <div className="ag-matrix" style={{'--columns':stations.length, '--rows':shown.length}}>
                <strong>Position</strong>
                {stations.map(([station,label]) => {
                    const list = available.filter(({task})=>task.station===station);
                    const total = list.filter(({task})=>selection.has(task.id)).length;
                    return <button type="button" key={station} disabled={locked || !list.length} className="ag-post"
                        aria-pressed={total ? total===list.length || 'mixed' : false} onClick={()=>toggle(list)}>
                        {label}<small>{total ? <Check/> : <ArrowDown/>}{total ? total+' / '+list.length : list.length+' libre'+(list.length>1?'s':'')}</small>
                    </button>;
                })}
                {shown.map(p=><React.Fragment key={p.id}>
                    <div className="ag-position">
                        <WorkshopOrderThumbnail position={p}/>
                        <button type="button" onClick={()=>openDetails(p)} aria-label={'Fiche de la position '+p.reference}>
                            <b className={String(p.reference).length>7?'ag-long':undefined}>{p.reference}</b><small>{count(p.quantity,'pièce')}</small>
                        </button>
                    </div>
                    {stations.map(([station,label])=>{
                        const matches = cells.filter(cell => cell.position===p && cell.task.station===station);
                        return <div className="ag-group" key={station}>
                            {!matches.length && <span>—</span>}
                            {matches.map(cell=>{
                                const {task,state:[tone,word,Icon]}=cell;
                                const selectable = tone==='free'||tone==='ready';
                                const active=selection.has(task.id);
                                const Glyph=active ? Check : Icon;
                                return <button type="button" className={'ag-cell ag-'+tone} key={task.id}
                                    aria-label={label+' · '+p.reference+' · '+word} title={word}
                                    aria-pressed={selectable?active:undefined} disabled={busy || (selectable && locked)}
                                    onClick={()=>selectable ? toggle([cell]) : !dirty && !locked && (tone==='hold'||(tone==='taken'&&!task.split_assignment&&!task.active_lot))
                                        ? supervise.current?.(task) : openDetails(p,task)}>
                                    <Glyph/><span>{active?'Choisi':word}</span>
                                </button>;
                            })}
                        </div>;
                    })}
                </React.Fragment>)}
            </div></div>
            <div className="ag-footer">
                <span>Une case pour une tâche · Le nom du poste pour toute la colonne{help}</span>
                <button type="button" disabled={busy || !current} onClick={()=>openDetails(current,selected[0]?.task)}>Fiche et options</button>
            </div>
        </div>
        <aside className="ag-side" aria-label="Préparer l’affectation">
            <section>
                <div className="ag-line"><h3>Ma sélection</h3><b>{count(selection.size,'tâche')}</b></div>
                {current && <div className="ag-summary">
                    <div className="ag-art"><WorkshopOrderThumbnail position={current}/>
                        <button type="button" aria-label="Voir le croquis" onClick={()=>openDetails(current)}/></div>
                    <div><strong>{selected.length ? selectedPost : 'Position '+current.reference}</strong>
                        {selected.length ? <>
                            <span>{picked.length<4 ? 'Pos. '+picked.map(p=>p.reference).join(', ') : count(picked.length,'position')}</span>
                            <span>{count(pieces,'pièce')}{picked.length>1?' · Croquis '+current.reference:''}</span>
                        </> : <span>Touchez une case libre ou prête.</span>}</div>
                </div>}
            </section>
            <OperatorChoice team={team} username={username} operator={operator} enabled={enabled} locked={locked} help={help}
                onSelect={name=>{ setRevision(order.revision); setOperator(name); setInfo(''); }}/>
            <section className="ag-review" aria-live="polite">
                {warning ? <strong>{warning}</strong> : <>
                    <b>{selected.length ? selectedPost+' → ' : ''}{chosen? display(chosen) : 'Choisissez un opérateur'}</b>
                    <span>{selected.length ? count(selected.length,'tâche')+' · '+count(picked.length,'position')+' · '+count(pieces,'pièce') :
                        'Les tâches affectées restent en place.'}</span>
                </>}
                <button type="button" className="ag-primary" disabled={!valid}
                    onClick={()=>preview.mutate({assigned_to:operator,expected_revision:revision,material,task_ids:[...selection]})}>
                    {preview.isPending?'Vérification…':'Vérifier l’affectation'}<ChevronRight/>
                </button>
            </section>
        </aside>
        {plan && <Overlay title={'Confier le travail à '+(chosen ? display(chosen) : operator)+' ?'} busy={busy} onClose={()=>setPlan(null)}>
            {stale || disabled ? <p role="alert">Données modifiées ou indisponibles. Fermez et actualisez le dossier.</p> : <>
                <p>{order.commercial_reference || order.reference} · {count(selected.length,'tâche')} · {count(pieces,'pièce')} sur {count(picked.length,'position')}</p>
                <dl>{stations.filter(([station])=>posts.includes(station)).map(([station,name])=>
                    <div key={station}><dt>{name}</dt><dd>{selected.filter(x=>x.task.station===station).map(x=>x.position.reference).join(', ')}</dd></div>)}</dl>
                <p>Les autres affectations restent en place. Aucun démarrage automatique.</p>
            </>}
            <button type="button" className="ag-primary" disabled={!valid || plan.expected_revision!==order.revision}
                onClick={()=>save.mutate(plan)}><Check/> Confirmer l’affectation</button>
        </Overlay>}
        {detail && <Overlay title={pos ? 'Position '+pos.reference : 'Position indisponible'} busy={editing.busy} onClose={closeDetails}>
            {detailHold && <p role="alert">Validation du Bureau requise · {detailHold.reasons?.join(' · ')}</p>}
            {pos && (operation ? <>
                <h3>{stationLabel(operation)}</h3>
                <p>{operation.assigned_to || operation.team || 'Sans opérateur'} · {count(Number(operation.available_quantity || 0),'pièce')} disponible(s)</p>
                {operation.issue_notes && <p>{operation.issue_notes}</p>}
                {operation.block_reason && <p>{operation.block_reason}</p>}
                {!detailHold && !isBlocked(operation.status) && !operation.active_lot && renderTask(operation, next=>setEditing(prev=>prev.dirty===next.dirty && prev.busy===next.busy ? prev : next))}
            </> : <>
                {renderPosition(pos)}
                {!detailHold && <button type="button" className="ag-primary"
                    disabled={locked || !available.some(x=>x.position===pos)}
                    onClick={()=>{toggle(available.filter(x=>x.position===pos));closeDetails();}}>
                    {available.some(x=>x.position===pos && !selection.has(x.task.id)) ? 'Sélectionner les postes libres' : 'Désélectionner les postes libres'} · {pos.reference}
                </button>}
            </>)}
        </Overlay>}
    </div>;
}
