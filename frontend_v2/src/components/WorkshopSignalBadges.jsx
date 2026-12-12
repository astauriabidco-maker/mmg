import React from 'react';
import { AlertOctagon, AlertTriangle, CalendarClock, CheckCircle2, CircleDot, Cog, Pause, Play, Timer } from 'lucide-react';
import './workshop-production-goals.css';

const palette = {
    critical: 'border-red-300 bg-red-50 text-red-900',
    priority: 'border-orange-300 bg-orange-50 text-orange-900',
    complete: 'border-blue-300 bg-blue-50 text-blue-900',
    warning: 'border-orange-300 bg-orange-50 text-orange-900',
    info: 'border-violet-300 bg-violet-50 text-violet-900',
    neutral: 'border-slate-300 bg-slate-100 text-slate-800',
};

const phaseIcons = {
    ready: Play,
    running: Timer,
    machine: Cog,
    paused: Pause,
    blocked: AlertOctagon,
    late: CalendarClock,
    today: CalendarClock,
    tomorrow: CalendarClock,
};
const toneIcons = {
    critical: AlertOctagon,
    priority: AlertTriangle,
    complete: CheckCircle2,
    warning: AlertTriangle,
    info: Timer,
};

export default function WorkshopSignalBadges({ signals, className = '' }) {
    return <span className={`mmg-workshop-badges inline-flex flex-wrap gap-1.5 ${className}`}>
        {signals.map(({ key, label, tone }) => {
            const Icon = phaseIcons[key] || toneIcons[tone] || CircleDot;
            return <span key={key} data-workshop-signal={key} data-workshop-signal-tone={tone}
                className={`mmg-workshop-badge inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${palette[tone] || palette.neutral}`}>
                <Icon size={12} strokeWidth={2.25} className={`shrink-0 ${['late', 'risk'].includes(key) ? 'mmg-urgency-pulse' : ''}`} aria-hidden="true" />
                {label}
            </span>;
        })}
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
