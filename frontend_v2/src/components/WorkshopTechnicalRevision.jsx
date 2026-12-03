import React, { useRef, useState } from 'react';
import api from '../services/api';

export default function WorkshopTechnicalRevision({ order, onClose, onSaved }) {
    const [openings, setOpenings] = useState(Object.fromEntries(order.positions.filter(p => p.position_type !== 'ACCESSORY').map(p => [p.id, p.bureau_spec?.opening || ''])));
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [conflict, setConflict] = useState(false);
    const lock = useRef(false);
    const positions = order.positions.filter(p => p.id in openings);
    const changes = positions.filter(p => openings[p.id].trim() !== (p.bureau_spec?.opening || ''));
    async function save(event) {
        event.preventDefault();
        if (lock.current || conflict || !changes.length) return;
        lock.current = true; setBusy(true); setError('');
        try {
            await api.post(`/v2/workshop/orders/${order.id}/technical-revision`, {
                expected_revision: order.revision, reason: reason.trim(),
                positions: changes.map(p => ({ position_id: p.id, opening: openings[p.id].trim() })),
            });
            await onSaved(); onClose();
        } catch (err) {
            setConflict(err?.response?.status === 409);
            setError(typeof err?.response?.data?.detail === 'string' ? err.response.data.detail : 'Enregistrement non confirmé. Fermez puis rouvrez le dossier pour vérifier son état avant de réessayer.');
        } finally { lock.current = false; setBusy(false); }
    }
    return <div className="fixed inset-0 z-[250] flex items-center justify-center bg-slate-950/70 p-3"><section role="dialog" aria-modal="true" aria-labelledby="technical-revision-title" className="max-h-[95vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-5 text-slate-900">
        <header className="flex items-start justify-between gap-3"><div><h2 id="technical-revision-title" className="text-xl font-bold">Révision technique · {order.reference}</h2><p className="text-sm">AT-{order.id} · Révision {order.revision}</p></div><button autoFocus disabled={busy} className="min-h-11 rounded-lg border p-2" onClick={onClose}>Fermer</button></header>
        <p className="my-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">Le dossier sera remis au contrôle bureau. La fabrication restera interdite jusqu’à une nouvelle validation et transmission. Les quantités, affectations, documents et visuels sont conservés. Une opération déjà engagée empêche cette révision.</p>
        <form onSubmit={save} className="space-y-4">
            {positions.map(p => <fieldset disabled={busy || conflict} key={p.id} className="rounded-lg border p-3"><legend className="font-semibold">Position {p.reference}</legend><p className="text-sm">{p.width} × {p.height} mm · Quantité {p.quantity}</p><label className="mt-2 block text-sm" htmlFor={`technical-opening-${p.id}`}>Ouverture et point de vue — {p.reference}</label><input id={`technical-opening-${p.id}`} required maxLength={1000} className="mt-1 min-h-11 w-full rounded-lg border p-2" value={openings[p.id]} onChange={event => setOpenings(old => ({ ...old, [p.id]: event.target.value }))} /></fieldset>)}
            <label className="block text-sm" htmlFor="technical-revision-reason">Motif et documents de référence</label><textarea id="technical-revision-reason" required minLength={10} maxLength={4000} disabled={busy || conflict} className="min-h-24 w-full rounded-lg border p-2" value={reason} onChange={event => setReason(event.target.value)} />
            {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{error}</p>}
            <button type="submit" disabled={busy || conflict || !changes.length || reason.trim().length < 10 || changes.some(p => !openings[p.id].trim())} className="min-h-12 rounded-lg bg-blue-700 px-4 py-3 font-semibold text-white disabled:opacity-40">{busy ? 'Enregistrement…' : 'Enregistrer la révision sans transmettre'}</button>
        </form>
    </section></div>;
}
