import React, { useEffect, useState } from 'react';

export default function WorkshopTimerAlerts({ task }) {
    const [now, setNow] = useState(Date.now());
    const activeCount = task.timer_monitors?.length || 0;
    useEffect(() => {
        if (!activeCount) return undefined;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [activeCount]);
    const overdue = (task.timer_monitors || []).filter(timer => Date.parse(timer.due_at) <= now);
    return <>
        {overdue.length > 0 && <div role="alert" data-workshop-signal-tone="warning" className="my-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
            <p className="font-bold">Chronomètre à vérifier{task.order_reference ? ` · ${task.order_reference} / ${task.position_reference}` : ''}</p>
            {overdue.map(timer => <p key={`${timer.kind}-${timer.username}`} className="text-sm">{timer.kind === 'machine' ? `Machine ${timer.machine_name}` : `Opérateur ${timer.username}`} : session continue supérieure à {Math.round(timer.threshold_seconds / 60)} min.</p>)}
            <p className="text-sm">Confirmez le travail en cours ou faites une pause. Aucun temps ni aucune pièce ne sont modifiés automatiquement.</p>
        </div>}
        {task.timer_review && <div className="my-3 rounded-lg bg-slate-100 p-3 text-sm" aria-label="Dernière vérification du chronomètre">
            <p>Arrêt justifié par {task.timer_review.by} · {new Date(task.timer_review.at).toLocaleString('fr-FR')}</p>
            <p className="whitespace-pre-wrap">{task.timer_review.reason}</p>
            <p>Temps conservés. Reprise manuelle nécessaire.</p>
        </div>}
    </>;
}
