import React from 'react';
import './workshop-production-goals.css';

const palette = {
    critical: 'border-red-300 bg-red-50 text-red-900',
    priority: 'border-orange-300 bg-orange-50 text-orange-900',
    complete: 'border-blue-300 bg-blue-50 text-blue-900',
    warning: 'border-orange-300 bg-orange-50 text-orange-900',
    info: 'border-violet-300 bg-violet-50 text-violet-900',
    neutral: 'border-slate-300 bg-slate-100 text-slate-800',
};

export default function WorkshopSignalBadges({ signals, className = '' }) {
    return <span className={`inline-flex flex-wrap gap-1.5 ${className}`}>
        {signals.map(({ key, label, tone }) => <span key={key} data-workshop-signal-tone={tone} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${palette[tone] || palette.neutral}`}>
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full bg-current ${['late', 'risk'].includes(key) ? 'mmg-urgency-pulse' : ''}`} aria-hidden="true" />
            {label}
        </span>)}
    </span>;
}

const legend = [
    { key: 'priority', label: 'Prioritaire', tone: 'warning' },
    { key: 'critical', label: 'Retard ou blocage', tone: 'critical' },
    { key: 'complete', label: 'Terminé', tone: 'complete' },
    { key: 'warning', label: 'Attente ou échéance proche', tone: 'warning' },
    { key: 'info', label: 'En cours ou en cycle', tone: 'info' },
    { key: 'neutral', label: 'Inoccupé', tone: 'neutral' },
];

export function WorkshopSignalLegend() {
    return <div className="flex flex-wrap items-center gap-2" aria-label="Légende des états atelier">
        <span className="text-xs font-semibold">Légende</span>
        <WorkshopSignalBadges signals={legend} />
    </div>;
}
