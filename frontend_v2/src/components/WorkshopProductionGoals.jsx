import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { Target, CheckCircle2, ChevronDown } from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import Button from './ui/Button';
import Alert from './ui/Alert';
import './workshop-production-goals.css';

const dateKey = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date());
const displayDate = value => value.split('-').reverse().join('/');
const control = 'block w-full min-h-11 rounded-lg border border-slate-300 bg-white p-2';
const errorText = error => typeof error?.response?.data?.detail === 'string' ? error.response.data.detail : 'Enregistrement non confirmé. Réessayez.';

export default function WorkshopProductionGoals({ bureau = false, orders = [], compact = false, workstation = false, operatorSummary = false }) {
    const { user } = useAuth();
    const client = useQueryClient();
    const goalDialog = useRef(null);
    const [open, setOpen] = useState(false);
    const [view, setView] = useState('current');
    const [notice, setNotice] = useState('');
    const [narrow,setNarrow]=useState(()=>compact&&window.matchMedia('(max-width:1180px)').matches);
    useEffect(()=>{
        if(!compact)return;
        const media=window.matchMedia('(max-width:1180px)'),update=()=>setNarrow(media.matches);
        update();media.addEventListener('change',update);return ()=>media.removeEventListener('change',update);
    },[compact]);
    const query = useQuery({
        queryKey: ['workshop', 'production-goals', user?.username],
        queryFn: async ({ signal }) => (await api.get('/v2/workshop/production-goals', { signal })).data,
        refetchInterval: 15000, retry: 1,
    });
    const resources = useQuery({ queryKey: ['workshop-resources'], enabled: bureau && open,
        queryFn: async () => (await api.get('/v2/workshop/resources')).data, retry: 1 });
    const archive = useMutation({ mutationFn: id => api.post(`/v2/workshop/production-goals/${id}/archive`),
        onSuccess: async () => { setNotice('Objectif archivé. Son historique est conservé.'); await client.invalidateQueries({ queryKey: ['workshop', 'production-goals'] }); } });
    const rows = Array.isArray(query.data) ? query.data : [];
    const today = dateKey();
    const visible = rows.filter(goal => view === 'history' ? goal.archived || goal.ends_on < today : !goal.archived && goal.ends_on >= today);
    const periodControls=<div role="group" aria-label="Période des objectifs" className="flex flex-wrap gap-2">
            <Button variant={view === 'current' ? 'primary' : 'secondary'} aria-pressed={view === 'current'} onClick={() => setView('current')}>En cours et à venir</Button>
            <Button variant={view === 'history' ? 'primary' : 'secondary'} aria-pressed={view === 'history'} onClick={() => setView('history')}>Historique</Button>
        </div>;

    if(compact&&narrow&&!bureau&&!query.isPending&&!query.isError&&!visible.length)return <section aria-label="Objectifs de production" data-operator-empty="true" className="mmg-production-goals mmg-goals-empty-mobile rounded-xl border border-slate-300 bg-white">
        <details>
            <summary><h2><Target size={18} aria-hidden="true"/>Objectifs de production</h2><span>{view==='history'?'Historique vide':'Aucun en cours'}</span><ChevronDown size={16} aria-hidden="true"/></summary>
            <div className="mmg-goals-empty-content">{periodControls}{notice&&<p role="status">{notice}</p>}<p>{view==='history'?'Aucun objectif dans l’historique.':'Aucun objectif défini au bureau pour cette période.'}</p></div>
        </details>
    </section>;
    const fullGoals = <section aria-label="Objectifs de production" data-operator-empty={!bureau && !query.isPending && !query.isError && !visible.length ? "true" : undefined} className="mmg-production-goals space-y-4 rounded-xl border border-slate-300 bg-white p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="flex items-center gap-2 text-xl font-bold"><Target size={22} />{bureau ? 'Objectifs définis au bureau' : 'Objectifs de production'}</h2>
                <p className="mt-1 text-sm text-slate-600">Pièces bonnes déclarées au poste · Tous types d’ouvrages · Rebuts exclus</p></div>
            {bureau && <Button onClick={() => { setOpen(!open); setNotice(''); }}>{open ? 'Fermer le formulaire' : 'Définir un objectif'}</Button>}
        </div>
        {workstation ? <div className="operator-goal-period">{periodControls}</div> : periodControls}
        {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
        {open && bureau && <GoalForm resources={resources} orders={orders} onSaved={async () => { setOpen(false); setNotice('Objectif enregistré et partagé avec l’atelier.'); await client.invalidateQueries({ queryKey: ['workshop', 'production-goals'] }); }} />}
        {query.isPending && <p role="status">Chargement des objectifs…</p>}
        {query.isError && <Alert tone="warning"><p>Objectifs indisponibles. {query.data ? 'Les valeurs affichées peuvent être anciennes.' : 'La production enregistrée est conservée.'}</p><Button variant="secondary" onClick={() => query.refetch()}>Réessayer les objectifs</Button></Alert>}
        {archive.isError && <Alert tone="error">{errorText(archive.error)}</Alert>}
        {!query.isPending && !query.isError && !visible.length && <p className="py-3 text-slate-600">{view === 'history' ? 'Aucun objectif dans l’historique.' : bureau ? 'Définissez un objectif par opérateur, poste et type d’ouvrage.' : 'Aucun objectif défini au bureau pour cette période.'}</p>}
        <div className="divide-y divide-slate-200">{visible.map(goal => {
            const tone = goal.state === 'complete' ? 'complete' : goal.state === 'late' ? 'critical' : goal.ends_on === today ? 'warning' : 'normal';
            const label = goal.state === 'complete' ? 'Objectif atteint' : goal.archived ? 'Archivé' : goal.state === 'late' ? 'Période terminée · objectif non atteint' : goal.state === 'upcoming' ? 'À venir' : 'En cours';
            return <article key={goal.id} aria-label={`Objectif ${goal.label} · ${goal.operator_name}`} className={`mmg-production-goal mmg-production-goal--${tone} py-4`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0"><h3 className="break-words text-lg font-bold">{goal.label}</h3><p className="text-sm">{goal.operator_name} · {goal.station}</p><p className="text-sm text-slate-600">{goal.starts_on === goal.ends_on ? `Journée du ${displayDate(goal.starts_on)}` : `Du ${displayDate(goal.starts_on)} au ${displayDate(goal.ends_on)}`}</p></div>
                    <div className="ml-auto text-right"><p className="text-2xl font-bold tabular-nums">{goal.completed_quantity} / {goal.target_quantity} <span className="text-base">unités</span></p><p className="font-bold tabular-nums">{goal.percent} %</p></div>
                </div>
                <progress className="mmg-goal-progress mt-3" aria-label={`${goal.label} · ${goal.operator_name}`} value={Math.min(goal.completed_quantity, goal.target_quantity)} max={goal.target_quantity}>{goal.percent} %</progress>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm"><span className="flex items-center gap-1 font-semibold">{goal.state === 'complete' && <CheckCircle2 size={17} />}{label}{goal.remaining_quantity > 0 && ` · Reste ${goal.remaining_quantity} unité(s)`}</span>
                    {bureau && !goal.archived && <Button variant="quiet" disabled={archive.isPending} onClick={() => archive.mutate(goal.id)}>Archiver</Button>}
                </div>
            </article>;
        })}</div>
    </section>;
    if (!operatorSummary) return fullGoals;
    const currentGoal=rows.find(goal=>!goal.archived && goal.starts_on<=today && goal.ends_on>=today) || rows.find(goal=>!goal.archived && goal.starts_on>today);
    return <><section aria-label="Objectifs de production" className="operator-goal-summary"><div><h3><Target size={20} aria-hidden="true"/>Objectifs de production</h3><p>{query.isPending?'Chargement des objectifs…':query.isError?'Objectifs indisponibles · réessayez dans le détail':currentGoal?`${currentGoal.state==='complete'?'Objectif atteint · ':currentGoal.starts_on>today?'À venir · ':''}${currentGoal.label}`:'Aucun objectif défini au bureau pour cette période.'}</p></div>{currentGoal && <strong>{currentGoal.completed_quantity} / {currentGoal.target_quantity} · {currentGoal.percent} %</strong>}<Button variant="secondary" onClick={()=>goalDialog.current?.showModal()}>Voir les objectifs</Button>{currentGoal && <progress aria-label={currentGoal.label} value={Math.min(currentGoal.completed_quantity,currentGoal.target_quantity)} max={currentGoal.target_quantity}/>}</section><dialog ref={goalDialog} className="operator-goals-dialog" aria-label="Détail des objectifs"><Button onClick={()=>goalDialog.current?.close()}>Fermer les objectifs</Button>{fullGoals}</dialog></>;
}


function GoalForm({ resources, orders, onSaved }) {
    const [draft, setDraft] = useState({ label: '', operator: '', station: '', position_ids: [], target_quantity: '', starts_on: dateKey(), period: 'day' });
    const attempt = useRef(null);
    const busy = useRef(false);
    const mutation = useMutation({ mutationFn: body => api.post('/v2/workshop/production-goals', body), onSuccess: onSaved });
    const locked = mutation.isPending || Boolean(attempt.current);
    const operators = resources.data?.operators || [];
    const operator = operators.find(item => item.username === draft.operator);
    const stations = (resources.data?.stations || []).filter(item => operator?.stations.includes(item.code));
    const positions = orders.filter(order => !['DONE', 'CANCELLED'].includes(order.status)).flatMap(order => (order.positions || []).filter(position => (position.operations || []).some(task => task.station === draft.station)).map(position => ({ ...position, orderReference: order.reference })));
    const change = (field, value) => { if (!locked) { setDraft(current => ({ ...current, [field]: value, ...(['operator', 'station'].includes(field) && { position_ids: [] }), ...(field === 'operator' && { station: '' }) })); mutation.reset(); } };
    const send = async body => {
        if (busy.current) return;
        busy.current = true;
        try { await mutation.mutateAsync(body); attempt.current = null; } catch { /* Keep request ID for a safe retry. */ } finally { busy.current = false; }
    };
    if (resources.isPending) return <p role="status">Chargement des opérateurs et des postes…</p>;
    if (resources.isError) return <Alert tone="error"><p>Impossible de charger les opérateurs.</p><Button variant="secondary" onClick={() => resources.refetch()}>Réessayer les ressources</Button></Alert>;
    return <form aria-label="Définir un objectif de production" className="space-y-4 rounded-xl border border-slate-300 bg-slate-50 p-4" onSubmit={event => {
        event.preventDefault();
        if (locked || !draft.position_ids.length) return;
        const body = { ...draft, target_quantity: Number(draft.target_quantity), request_id: crypto.randomUUID() };
        attempt.current = body;
        void send(body);
    }}>
        <fieldset disabled={locked} className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="min-w-0 text-sm font-semibold">Type d’ouvrage / objectif<input className={control} required maxLength={120} value={draft.label} onChange={event => change('label', event.target.value)} placeholder="Portes, coulissants, garde-corps…" /></label>
            <label className="min-w-0 text-sm font-semibold">Opérateur<select className={control} required value={draft.operator} onChange={event => change('operator', event.target.value)}><option value="">Choisir un opérateur</option>{operators.map(item => <option key={item.username} value={item.username}>{item.full_name}</option>)}</select></label>
            <label className="min-w-0 text-sm font-semibold">Poste<select className={control} required value={draft.station} onChange={event => change('station', event.target.value)}><option value="">Choisir un poste</option>{stations.map(item => <option key={item.code} value={item.code}>{item.display_name}</option>)}</select></label>
            <label className="min-w-0 text-sm font-semibold">Quantité cible<input className={control} required type="number" min="1" max="1000000" step="1" value={draft.target_quantity} onChange={event => change('target_quantity', event.target.value)} /></label>
            <label className="min-w-0 text-sm font-semibold">Début de période<input className={control} required type="date" value={draft.starts_on} onChange={event => change('starts_on', event.target.value)} /></label>
            <label className="min-w-0 text-sm font-semibold">Période<select className={control} value={draft.period} onChange={event => change('period', event.target.value)}><option value="day">Une journée</option><option value="week">Une semaine (7 jours)</option></select></label>
        </fieldset>

        <fieldset disabled={locked} className="min-w-0 space-y-2"><legend className="font-semibold">Ouvrages concernés</legend><p className="text-sm text-slate-600">Sélectionnez les positions de ce type d’ouvrage. Seules les pièces bonnes déclarées par cet opérateur à ce poste seront comptées, pendant la période choisie.</p>
            {!positions.length && <p className="text-sm">{draft.station ? 'Aucune position disponible à ce poste.' : 'Choisissez un opérateur et un poste.'}</p>}
            <div className="max-h-60 overflow-y-auto">{positions.map(position => <label key={position.id} className="flex min-h-11 items-center gap-3 border-b border-slate-200 py-2 text-sm"><input type="checkbox" checked={draft.position_ids.includes(position.id)} onChange={event => change('position_ids', event.target.checked ? [...draft.position_ids, position.id] : draft.position_ids.filter(id => id !== position.id))} /><span className="min-w-0 break-words">{position.orderReference} / {position.reference} · {position.description || position.system_type || position.position_type || 'Ouvrage'} · {position.quantity} unité(s)</span></label>)}</div>
        </fieldset>
        {mutation.isError && <Alert tone="error">{errorText(mutation.error)}</Alert>}
        <div className="flex flex-wrap gap-3"><Button type="submit" disabled={locked || !draft.position_ids.length}>{mutation.isPending ? 'Enregistrement…' : 'Partager l’objectif avec l’atelier'}</Button>
            {mutation.isError && attempt.current && <><Button type="button" variant="secondary" disabled={mutation.isPending} onClick={() => void send(attempt.current)}>Réessayer le même enregistrement</Button><Button type="button" variant="quiet" disabled={mutation.isPending} onClick={() => { attempt.current = null; mutation.reset(); }}>Corriger le formulaire</Button></>}
        </div>
    </form>;
}
