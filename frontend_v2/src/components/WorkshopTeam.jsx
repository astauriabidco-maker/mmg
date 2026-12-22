import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, ChevronDown, PauseCircle, PlayCircle, Search, X } from 'lucide-react';
import { relayStatus, stationLabel } from '../utils/workshopRelay';
import { workshopLabel } from '../utils/workshopCoordination';
import { isBlocked } from '../utils/workshopSignals';
import './workshop-team.css';

const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr').trim();
const name = person => person.full_name || person.username;
const ref = row => workshopLabel(row.order) + ' · ' + row.position.reference;
const hold = row => row.position.technical_hold || row.task.technical_hold;
const issue = row => hold(row) || isBlocked(row.task.status);
const state = row => hold(row) ? 'Validation Bureau' : isBlocked(row.task.status) ? 'Bloquée' : row.task.status === 'PAUSED' ? 'En pause' : relayStatus(row.task);
const count = (n, label) => n + ' ' + label + (n > 1 ? 's' : '');
const filters = [
    ['all', 'Tous', () => true],
    ['running', 'En cours', p => p.active.length > 0],
    ['blocked', 'Avec blocage', p => p.assigned.some(issue)],
    ['idle', 'Sans tâche active', p => !p.active.length],
];

function Progress({ row }) {
    const total = row.task.quantity ?? row.position.quantity;
    const done = row.task.completed_quantity ?? 0;
    return total > 0 ? <span className="wt-progress">
        <progress value={done} max={total} aria-label="Pièces réalisées" />
        <span>{done} / {total}</span>
    </span> : <span>Quantité inconnue</span>;
}

function Person({ person, self, open, search, matches, filter, duplicate }) {
    const [expanded, setExpanded] = useState(false);
    const { assigned, active } = person;
    const blocked = assigned.filter(issue);
    const first = active[0] || blocked[0] || assigned.find(r => r.task.status === 'PAUSED') || assigned[0];
    // Une même personne peut travailler sur un dossier et en avoir un autre bloqué.
    const candidates = filter === 'blocked' ? blocked : filter === 'running' ? active : assigned;
    const row = (search && candidates.find(matches)) || (filter === 'blocked' ? blocked[0] : first);
    const tone = row && (issue(row) ? 'blocked' : active.includes(row) ? 'running' : row.task.status === 'PAUSED' ? 'paused' : '');
    const Icon = tone === 'running' ? PlayCircle : tone === 'paused' ? PauseCircle : tone === 'blocked' ? AlertTriangle : null;
    const label = row && !active.includes(row) && state(row) === 'En cours' ? 'En cours en équipe' : row && state(row);
    const Tag = row ? 'button' : 'div';
    return <article aria-label={'Suivi de ' + person.username} data-tone={tone}>
        <Tag className="wt-row" {...(row ? {type:'button', 'aria-expanded':expanded, onClick:()=>setExpanded(!expanded)} : {})}>
            <span className="wt-name"><strong>{name(person)}{self && ' · Vous'}</strong>
                <small>{assigned.length > 0 ? count(assigned.length,'tâche') : count(person.stations?.length || 0,'poste') + (person.stations?.length > 1 ? ' habilités' : ' habilité')}{duplicate && ' · ' + person.username}</small></span>
            <span className="wt-status">{Icon && <Icon size={18} aria-hidden />}{label || 'Sans affectation'}
                {blocked.length > 0 && !issue(row) && <small>{count(blocked.length,'blocage')}</small>}
                {!active.length && row && state(row)==='En cours' && <small>Sans tâche active</small>}
                {active.length > 0 && (!active.includes(row) || active.length > 1) && <small>{count(active.length,'tâche')} en cours</small>}</span>
            {row && <><span className="wt-station">{stationLabel(row.task)}<small>{ref(row)}</small></span>
                <Progress row={row} /><ChevronDown className="wt-chevron" size={20} aria-hidden /></>}
        </Tag>
        {row && expanded && <div className="wt-detail">
            <strong>{count(assigned.length,'opération')} · {count(person.stations?.length || 0,'poste')} avec habilitation</strong>
            {assigned.map(item => <button key={item.task.id} type="button" onClick={()=>open(item.order,item.position.id,Boolean(issue(item)))}>
                <span>{ref(item)}<small>{stationLabel(item.task)} · {state(item)}</small></span>
                <Progress row={item} /><ArrowRight size={20} aria-hidden />
            </button>)}
        </div>}
    </article>;
}

export default function WorkshopTeam({ operators, blocked, user, teams, team, onTeam, open, pending, unavailable, stale }) {
    const panel = useRef(null);
    useEffect(() => {
        const wide = window.matchMedia('(min-width: 1000px)');
        const adapt = () => { panel.current.open = wide.matches; };
        if (pending) return;
        adapt();
        wide.addEventListener('change', adapt);
        return () => wide.removeEventListener('change', adapt);
    }, [pending]);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const search = normalize(query);
    const matches = row => normalize([row.order.reference,row.order.commercial_reference,row.position.reference,stationLabel(row.task)].join(' ')).includes(search);
    const byName = p => normalize([name(p), p.username].join(' ')).includes(search);
    const people = operators.filter(p => byName(p) || p.assigned.some(matches));
    const named = new Set(people.filter(byName).flatMap(p=>p.assigned.map(r=>hold(r) ? r.position : r.task)));
    const issues = blocked.filter(r => matches(r) || named.has(r.hold ? r.position : r.task) || normalize(r.task.issue_notes).includes(search));
    const selectedFilter = filters.find(([id])=>filter===id);
    const visible = people.filter(selectedFilter[2]);
    function reset() { setQuery(''); setFilter('all'); onTeam('ALL'); }
    const nameCounts = new Map();
    for (const p of operators) nameCounts.set(name(p), (nameCounts.get(name(p)) || 0) + 1);
    const names = new Map(operators.map(p=>[p.username,name(p)]));
    return <section className="wt" aria-label="Coordination des équipes">
        <div className="wt-tools">
            <h3>Qui fait quoi</h3>
            <div className="wt-search">
                <Search size={20} aria-hidden />
                <input type="search" aria-label="Rechercher un opérateur, un poste, un dossier ou une position"
                    value={query} onChange={e=>setQuery(e.target.value)} placeholder="Nom, poste, dossier, position" />
                {query && <button type="button" aria-label="Effacer la recherche" onClick={()=>setQuery('')}><X size={20} aria-hidden /></button>}
            </div>
            <select aria-label="Équipe des tâches" value={team} onChange={e=>onTeam(e.target.value)}>
                <option value="ALL">Toutes les équipes</option>
                {team !== 'ALL' && !teams.includes(team) && <option>{team}</option>}
                {teams.map(t=><option key={t}>{t}</option>)}
            </select>
        </div>
        {pending ? <p role="status">Chargement de l’équipe…</p> : <div className="wt-layout">
            <aside aria-label="Blocages à traiter">
                <details ref={panel}>
                    <summary><AlertTriangle size={21} aria-hidden />{stale && !issues.length ? 'Blocages à vérifier' : issues.length ? count(issues.length,'blocage') + ' à traiter' : 'Aucun blocage'}<ChevronDown size={20} aria-hidden /></summary>
                    {!issues.length && <p>{stale ? 'État des blocages à vérifier.' : search || team !== 'ALL' ? 'Aucun blocage pour cette recherche.' : 'Aucun blocage signalé.'}</p>}
                    {issues.map(({order,position,task,hold})=><div key={task.id} className="wt-issue">
                        <strong>{hold ? 'Validation Bureau' : stationLabel(task)}</strong>
                        <small>{ref({order,position})} · {names.get(task.assigned_to) || task.assigned_to || (task.team ? 'Équipe ' + task.team : 'Sans opérateur')}</small>
                        <p>{hold ? hold.reasons?.join(' · ') || 'Contrôle technique requis' : task.issue_notes || 'Motif à vérifier avec l’opérateur.'}</p>
                        <button type="button" aria-label={`Ouvrir pour traiter · ${ref({order,position})} · ${stationLabel(task)}`} onClick={()=>open(order,position.id,true)}>Ouvrir pour traiter <ArrowRight size={18} aria-hidden /></button>
                    </div>)}
                </details>
            </aside>
            <div className="wt-roster">
                {unavailable ? <p role="status">Liste des opérateurs indisponible. Réessayez les ressources.</p> : <>
                    <div className="wt-filters" role="group" aria-label="Filtrer les opérateurs">
                        {filters.map(([id,label,accept])=><button type="button" key={id} aria-pressed={id===filter}
                            onClick={()=>setFilter(id)}>{label} <b>{people.filter(accept).length}</b></button>)}
                    </div>
                    <div className="wt-labels" aria-hidden="true"><span>Opérateur</span><span>État de la tâche</span><span>Poste et dossier</span><span>Pièces réalisées</span></div>
                    {visible.map(person=><Person key={person.username} person={person} duplicate={nameCounts.get(name(person))>1} filter={filter} self={user?.username===person.username}
                        open={open} search={search} matches={matches} />)}
                    {!visible.length && <div className="wt-empty"><p role="status">{search || filter!=='all' || team!=='ALL' ?
                        'Aucun opérateur ne correspond aux filtres.' : 'Aucun opérateur habilité dans cet atelier.'}</p>
                        {(search || filter!=='all' || team!=='ALL') && <button type="button" onClick={reset}>Réinitialiser les filtres</button>}</div>}
                    <p className="wt-note">« Sans tâche active » indique qu’aucun chronomètre ne tourne pour cet opérateur dans le périmètre choisi. Sa disponibilité reste à confirmer.</p>
                </>}
            </div>
        </div>}
    </section>;
}
