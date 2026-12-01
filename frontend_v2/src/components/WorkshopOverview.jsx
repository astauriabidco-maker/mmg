import React, { useEffect, useState } from 'react';
import { workshopOverview } from '../utils/workshopOverview';
import { isClosed, orderSignals, sortByAttention, stationSignals, workshopDay } from '../utils/workshopSignals';
import { relayOwner, relayStatus, stationLabel } from '../utils/workshopRelay';
import WorkshopSignalBadges, { WorkshopSignalLegend } from './WorkshopSignalBadges';

export default function WorkshopOverview({ orders, stations, queueReady, stale, onReveal }) {
    const [large, setLarge] = useState(false);
    const [now, setNow] = useState(() => new Date());
    useEffect(() => { const id = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(id); }, []);
    useEffect(() => {
        if (!large) return undefined;
        const escape = event => { if (event.key === 'Escape') setLarge(false); };
        window.addEventListener('keydown', escape);
        return () => window.removeEventListener('keydown', escape);
    }, [large]);
    const view = workshopOverview(orders, now, queueReady ? stations : []);
    const day = workshopDay(now);
    const relays = sortByAttention(view.live, order => orderSignals(order, day), day).flatMap(order =>
        (order.positions || []).flatMap(position => (position.operations || []).slice(1).flatMap((target, index) =>
            isClosed(target.status) ? [] : [{ order, position, source: position.operations[index], target }])));
    const reveal = order => { setLarge(false); onReveal(order); };
    const item = task => `${task.order.reference} · ${task.position.reference} · ${task.station_name || task.station}`;
    const control = 'min-h-12 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-900';
    return <section aria-label="Pilotage atelier en direct" className={large ? 'fixed inset-0 z-50 overflow-auto bg-slate-950 p-6 text-white md:p-10' : 'rounded-2xl bg-slate-950 p-5 text-white md:p-7'}>
        <header className="flex flex-wrap items-center justify-between gap-3">
            <div><p className="text-xs uppercase tracking-widest text-blue-300">Chef d’atelier</p><h2 className="text-2xl font-bold md:text-3xl">L’atelier maintenant</h2><p className="mt-1 text-sm text-slate-300">{now.toLocaleTimeString('fr-FR')} · Dossiers diffusés · Actualisation des données toutes les 5 s</p></div>
            <button className={control} aria-pressed={large} onClick={() => setLarge(value => !value)}>{large ? 'Quitter le grand écran' : 'Vue grand écran'}</button>
        </header>
        {stale && <p role="alert" className="mt-4 rounded-lg bg-red-900 p-3">Données non actualisées : vérifiez la connexion avant de décider.</p>}
        <div className="my-6 grid grid-cols-2 gap-3 xl:grid-cols-4">
            {[[view.late.length, 'Commandes en retard', 'text-red-300'], [view.blocked.length, 'Opérations bloquées', 'text-red-300'], [view.machines.length, 'Machines en cycle', 'text-violet-300'], [view.timerAlerts.length, 'Chronomètres à vérifier', 'text-yellow-300']].map(([count, label, color]) => <div key={label} className="rounded-xl border border-slate-700 bg-slate-900 p-4"><p className={`text-4xl font-black ${color}`}>{count}</p><p className="mt-1 text-sm text-slate-200">{label}</p></div>)}
        </div>
        <div className="grid gap-5 xl:grid-cols-3">
            <section aria-label="Retards à traiter" className="rounded-xl bg-slate-900 p-4"><h3 className="text-lg font-bold text-red-200">Retards à traiter</h3>{view.late.length ? view.late.slice(0, 6).map(order => <button key={order.id} className="mt-3 block w-full rounded-lg border border-slate-700 p-3 text-left hover:bg-slate-800" onClick={() => reveal(order)}><span className="block font-bold">{order.reference}</span><span className="block text-sm">Échéance : {order.due_date.slice(0, 10).split('-').reverse().join('/')}</span><WorkshopSignalBadges signals={orderSignals(order, day)} className="mt-2" /></button>) : <p className="mt-3 text-sm text-slate-400">Aucun retard renseigné.</p>}{view.late.length > 6 && <p className="mt-2 text-sm">6 premières commandes sur {view.late.length}</p>}</section>
            <section aria-label="Blocages à lever" className="rounded-xl bg-slate-900 p-4"><h3 className="text-lg font-bold text-red-200">Blocages à lever</h3>{view.blocked.length ? view.blocked.slice(0, 6).map(task => <button key={task.id} className="mt-3 block w-full rounded-lg border border-red-900 p-3 text-left hover:bg-slate-800" onClick={() => reveal(task.order)}><span className="block font-bold">{item(task)}</span><span className="mt-1 block text-sm text-red-100">{task.issue_notes || 'Motif à vérifier avec l’opérateur'}</span></button>) : <p className="mt-3 text-sm text-slate-400">Aucune opération bloquée.</p>}{view.blocked.length > 6 && <p className="mt-2 text-sm">6 premiers blocages sur {view.blocked.length}</p>}</section>
            <section aria-label="Machines autonomes" className="rounded-xl bg-slate-900 p-4"><h3 className="text-lg font-bold text-indigo-200">Machines en cours</h3>{view.machines.length ? view.machines.map(task => <button key={task.id} className="mt-3 block w-full rounded-lg border border-slate-700 p-3 text-left hover:bg-slate-800" onClick={() => reveal(task.order)}><span className="block font-bold">{task.machine_name}</span><span className="block text-sm">{item(task)}</span><span className="block text-sm text-slate-300">Lancé par {task.machine_operator} · {Math.floor(Math.max(0, task.machine_seconds || 0) / 60)} min enregistrées</span></button>) : <p className="mt-3 text-sm text-slate-400">Aucun cycle autonome.</p>}</section>
        </div>
        {queueReady && relays.length > 0 && <section aria-label="Relais par position" className="mt-5 rounded-xl bg-slate-900 p-4">
            <h3 className="text-xl font-bold">Relais par position</h3>
            <ul className="mt-3 grid gap-2 xl:grid-cols-2">{relays.slice(0, 8).map(({ order, position, source, target }) =>
                <li key={target.id}><button type="button" className="block w-full rounded-lg border border-slate-700 p-3 text-left hover:bg-slate-800" onClick={() => reveal(order)}>
                    <strong>{order.reference} · {position.reference}</strong>
                    <span className="block text-sm">{stationLabel(source)} → {stationLabel(target)} · {relayOwner(target) || 'Sans opérateur'}</span>
                    <span className="block text-sm text-blue-200">{target.available_quantity ?? '—'} pièce(s) disponible(s) · {relayStatus(target)}</span>
                </button></li>)}</ul>
            {relays.length > 8 && <p className="mt-2 text-sm text-slate-300">8 relais affichés sur {relays.length}. Les autres sont dans le détail des positions.</p>}
        </section>}
        <section aria-label="Charge par poste" className="mt-5"><h3 className="text-xl font-bold">Charge par poste</h3><p className="my-2 text-sm text-slate-300">Les pièces sont comptées par opération. Les estimations sont des totaux prévus, pas une prévision de temps restant.</p>
            <div className="mb-3"><WorkshopSignalLegend /></div>
            {!queueReady ? <p className="text-slate-300">État des postes en attente des données atelier.</p> :
                <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">{view.stations.map(station => <div key={station.code} className="rounded-xl border border-slate-700 bg-slate-900 p-4">
                    <h4 className="text-lg font-bold">{station.label}</h4>
                    <WorkshopSignalBadges signals={stationSignals(station)} className="mt-2" />
                    <p className="my-2"><strong className="text-3xl">{station.remaining}</strong> pièces restantes sur {station.count} opération(s)</p>
                    <p className="text-sm">{station.running} en travail humain · {station.machines} en cycle · {station.waiting} en attente amont</p>
                    {station.count > 0 && <p className="mt-2 text-sm text-slate-300">{station.hasEstimate ? `${Math.round(station.estimated)} min estimées au total` : 'Estimation non renseignée'}{station.hasEstimate && station.missingEstimates > 0 ? ' (partielle)' : ''}</p>}
                    {station.next && <button type="button" className="mt-3 text-left text-sm font-semibold text-blue-200 underline" onClick={() => reveal(station.next.order)}>Voir {station.next.order.reference} · {station.next.position.reference}</button>}
                </div>)}</div>}
            {queueReady && !view.stations.length && <p className="text-slate-400">Aucun poste configuré ou aucune opération ouverte.</p>}
        </section>
    </section>;
}
