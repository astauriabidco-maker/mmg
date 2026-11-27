import React, { useState, useRef } from 'react';
import api from '../services/api';
import WorkshopBureauChecklist, { emptyBureauReview } from './WorkshopBureauChecklist';
import WorkshopPrivateDocument from './WorkshopPrivateDocument';

export default function WorkshopBureauDialog({ order, onClose, onSaved }) {
    const [current, setCurrent] = useState(order);
    const [specs, setSpecs] = useState(order.positions.map(p => ({ id: p.id, quantity: p.quantity, width: p.width, height: p.height, color: p.color, system_type: p.system_type, notes: p.notes })));
    const [review, setReview] = useState(order.bureau_review?.review || emptyBureauReview(order.positions));
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const lock = useRef(false);
    const save = async transmit => {
        if (lock.current) return;
        lock.current = true; setBusy(true); setError('');
        try {
            const { data } = await api.post(`/v2/workshop/orders/${current.id}/bureau-review`, { expected_revision: current.revision, review, position_specs: specs });
            setCurrent(data); setDirty(false);
            if (transmit && !data.bureau_blockers?.length) {
                await api.post(`/v2/workshop/orders/${current.id}/release`);
                await onSaved(); onClose();
            } else await onSaved();
        } catch (err) {
            const detail = err?.response?.data?.detail;
            setError(typeof detail === 'string' ? detail : Array.isArray(detail) ? detail.map(item => `${item.loc?.slice(1).join('.')}: ${item.msg}`).join(' ; ') : 'Contrôle non confirmé. Actualisez le dossier avant de réessayer.');
        } finally { lock.current = false; setBusy(false); }
    };
    return <div className="fixed inset-0 z-[250] flex items-center justify-center bg-slate-950/70 p-3"><section role="dialog" aria-modal="true" aria-label={`Contrôle bureau ${order.reference}`} className="flex max-h-[95vh] w-full max-w-7xl flex-col overflow-hidden rounded-2xl bg-white text-slate-900">
        <header className="flex items-center justify-between gap-3 border-b p-4"><div><h2 className="text-xl font-bold">Contrôle bureau · {order.reference}</h2><p className="text-sm">Révision {current.revision} · {current.client_name}</p></div><button disabled={busy} className="min-h-11 rounded-lg border p-2" onClick={onClose}>Fermer</button></header>
        <div className="grid gap-5 overflow-y-auto p-4 lg:grid-cols-2">
            <WorkshopPrivateDocument sourceId={current.source_id} />
            <div className="space-y-4">
                {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
                {current.bureau_blockers?.length > 0 && <div role="status" className="rounded-lg bg-amber-50 p-3"><strong>{current.bureau_blockers.length} point(s) bloquant(s) au dernier enregistrement</strong><ul className="list-disc pl-5 text-sm">{current.bureau_blockers.slice(0, 8).map((message, index) => <li key={index}>{message}</li>)}</ul></div>}
                {current.positions.map((p, index) => <fieldset disabled={busy} key={p.id} className="grid grid-cols-2 gap-2 rounded-lg border p-3 text-sm"><legend>{p.reference} · {p.material}</legend>
                    {Object.entries({ quantity: 'Quantité', width: 'Largeur (mm)', height: 'Hauteur (mm)', system_type: 'Système', color: 'Finition', notes: 'Notes techniques' }).map(([key, label]) => <label key={key}>{label}<input className="w-full rounded border p-2" type={['quantity', 'width', 'height'].includes(key) ? 'number' : 'text'} min={key === 'quantity' ? 1 : 0.01} step={key === 'quantity' ? 1 : 'any'} value={specs[index][key] ?? ''} onChange={event => {
                        const value = ['quantity', 'width', 'height'].includes(key) ? event.target.value === '' ? null : Number(event.target.value) : event.target.value;
                        setSpecs(rows => rows.map((row, n) => n === index ? { ...row, [key]: value } : row));
                        setReview(old => ({ ...old, document: { ...old.document, counts_checked: false }, positions: old.positions.map((row, n) => n === index ? { ...row, checks: {} } : row) })); setDirty(true);
                    }} /></label>)}
                </fieldset>)}
                <WorkshopBureauChecklist positions={current.positions.map((p, index) => ({ ...p, ...specs[index] }))} value={review} disabled={busy} onChange={value => { setReview(value); setDirty(true); }} />
                <p className="text-sm text-slate-500">Les corrections restent limitées au brouillon. Un changement de matière ou de parcours nécessite une nouvelle préparation du dossier ; aucune valeur manquante n’est déduite automatiquement.</p>
            </div>
        </div>
        <footer className="flex flex-wrap gap-3 border-t p-4"><button disabled={busy} className="min-h-12 rounded-lg border px-4 font-bold" onClick={() => save(false)}>Enregistrer les contrôles</button><button disabled={busy || dirty || Boolean(current.bureau_blockers?.length)} className="min-h-12 rounded-lg bg-blue-700 px-4 font-bold text-white disabled:opacity-40" onClick={() => save(true)}>Valider et transmettre à l’atelier</button>{dirty && <p className="text-sm">Enregistrez les contrôles pour recalculer les blocages.</p>}</footer>
    </section></div>;
}
