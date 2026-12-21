import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, ClipboardList, Users, UserRoundCheck } from 'lucide-react';
import api from '../services/api';
import { workshopBlocks, coordinationRows, orderGuidance, ordersForWorkshop, positionsForWorkshop } from '../utils/workshopCoordination';
import { isClosed, isRunning } from '../utils/workshopSignals';
import './workshop-start.css';

function productionSummary(orders, workshop) {
    const scoped = ordersForWorkshop(orders, workshop).map(order => ({
        ...order, positions: positionsForWorkshop(order, workshop),
    }));
    const rows = coordinationRows(scoped);
    const blocks = workshopBlocks(rows);
    return {
        visas: scoped.filter(order => orderGuidance(order).kind === 'visa').length,
        assign: scoped.filter(order => orderGuidance(order).kind === 'assign').length,
        running: rows.filter(({ task }) => isRunning(task.status) || task.machine_running).length,
        blocked: blocks.atelier.length, bureau: blocks.bureau.length,
    };
}

function foldingSummary(items) {
    const jobs = items.filter(item => item.category === 'folding');
    return {
        assign: jobs.filter(job => job.status === 'PENDING' && !job.assignee_id).length,
        running: jobs.filter(job => job.status === 'IN_PROGRESS').length,
        blocked: jobs.filter(job => job.status === 'BLOCKED').length,
    };
}

function count(n, label) {
    return n + ' ' + label + (n > 1 ? 's' : '');
}

function Action({ icon: Icon, tone, title, detail, onClick }) {
    return <button type="button" className={'ws-start-action ws-start-' + tone} onClick={onClick}>
        <Icon className="ws-start-icon" aria-hidden="true" />
        <span><strong>{title}</strong><span>{detail}</span></span>
        <ArrowRight className="ws-start-arrow" aria-hidden="true" />
    </button>;
}

export default function WorkshopStart({ user, workshop, onAssign, onTeam, onPersonal }) {
    const folding = workshop === 'PLIAGE';
    const endpoint = '/v2/workshop/internal-activities';
    const board = useQuery({
        queryKey: folding ? ['workshop', 'internal-activities', user.username, false, workshop]
            : ['workshop-orders', 'atelier', user.username, workshop],
        queryFn: async ({ signal }) => (await api.get(folding ? endpoint : '/v2/workshop/orders',
            { signal, params: folding ? { mine: false, workshop } : undefined })).data,
        select: data => folding ? foldingSummary(data) : productionSummary(data, workshop),
        refetchInterval: 10000, retry: 1,
    });
    const mine = useQuery({
        queryKey: ['workshop', 'start-personal', user.username, workshop],
        queryFn: async ({ signal }) => {
            const { data } = await api.get(folding ? endpoint : '/v2/workshop/tasks', { signal, params: { mine: true } });
            return data.filter(task => (folding ? task.category === 'folding' : task.material === workshop)
                && !isClosed(task.status)).length;
        },
        enabled: user.workshopOperatorEnabled === true, refetchInterval: 10000, retry: 1,
    });
    const status = query => query.isError ? 'Nombre indisponible' : query.isPending ? 'Chargement…' : null;
    const totals = board.data;
    const title = workshop === 'VOLET_ROULANT' ? 'Volet roulant' : folding ? 'Pliage' : workshop;
    return <section className="ws-start" aria-labelledby="ws-start-title">
        <h2 id="ws-start-title">Que voulez-vous faire en {title} ?</h2>
        <div className="ws-start-actions">
            <Action tone="assign" icon={ClipboardList} onClick={onAssign} title="Affecter des tâches"
                detail={status(board) ?? (folding ? count(totals.assign, 'tâche') + ' à affecter'
                    : count(totals.assign, 'dossier') + ' à répartir' + (totals.visas?' · '+totals.visas+' à viser':''))} />
            <Action tone="team" icon={Users} onClick={onTeam} title="Suivre mon équipe"
                detail={status(board) ?? (count(totals.running, 'tâche') + ' en cours · ' + count(totals.blocked, 'blocage') + (totals.bureau ? ' atelier · ' + count(totals.bureau, 'validation') + ' Bureau' : ''))} />
            {user.workshopOperatorEnabled && <Action tone="mine" icon={UserRoundCheck} onClick={onPersonal}
                title="Mes tâches personnelles" detail={status(mine) ?? (count(mine.data, 'tâche') + ' à terminer')} />}
        </div>
    </section>;
}
