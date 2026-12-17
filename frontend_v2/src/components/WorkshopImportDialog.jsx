import React, { useEffect, useRef, useState } from 'react';
import { X, Upload, Trash2, FileCheck, AlertTriangle } from 'lucide-react';
import api from '../services/api';
import { workshopMaterials } from '../utils/workshopCoordination';
import WorkshopPrivateDocument from './WorkshopPrivateDocument';
import WorkshopManufacturingPreview from './WorkshopManufacturingPreview';

const materialOptions = [...workshopMaterials].sort((a, b) => a.label.localeCompare(b.label, 'fr'));
const inputClass = 'w-full border border-slate-300 rounded-lg px-3 py-2 bg-white text-slate-900';
const nullable = value => value === '' || value == null ? null : value;
const errorMessage = error => {
    const detail = error?.response?.data?.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) return detail.map(item => `${(item.loc || []).slice(1).join('.')}: ${item.msg}`).join(' ; ');
    return 'Import impossible. Vérifiez le PDF et la connexion, puis réessayez.';
};

function PrivateVisual({ url }) {
    const host = useRef(null);
    const [blob, setBlob] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => {
        if (!url || !/^\/v2\/workshop-imports\/[a-f0-9]{64}\/visual\/\d+$/.test(url)) return undefined;
        setBlob(null); setError('');
        const controller = new AbortController();
        let objectUrl;
        let started = false;
        const load = async () => {
            if (started) return;
            started = true;
            try {
                const response = await api.get(`${url}/atelier-suggestion`, { responseType: 'blob', signal: controller.signal });
                if (response.data.type !== 'image/png') throw new Error('Format inattendu');
                if (controller.signal.aborted) return;
                objectUrl = URL.createObjectURL(response.data);
                setBlob(objectUrl);
            } catch (err) {
                if (!controller.signal.aborted) setError('Croquis coté non isolé : consultez le PDF source et préparez un recadrage au contrôle bureau.');
            }
        };
        let observer;
        if (typeof IntersectionObserver !== 'undefined') {
            observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) load(); });
            observer.observe(host.current);
        } else load();
        return () => {
            controller.abort();
            observer?.disconnect();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [url]);
    return <div ref={host} className="min-h-20 rounded-lg bg-slate-100 p-2">
        {blob ? <img src={blob} alt="Croquis coté de la position" className="max-h-80 max-w-full mx-auto object-contain" />
            : <p className="text-sm text-slate-500">{error || (url ? 'Chargement du visuel…' : 'Aucun visuel extrait')}</p>}
    </div>;
}

export default function WorkshopImportDialog({ open, onClose, onImported }) {
    const [file, setFile] = useState(null);
    const [mode, setMode] = useState('order');
    const pair = mode !== 'order';
    const pvc = mode === 'pvc-proges';
    const [ticket, setTicket] = useState(null);
    const [ticketOpen, setTicketOpen] = useState(false);
    const switchMode = event => {
        setMode(event.target.value);
        setFile(null);
        setTicket(null);
        setError('');
    };
    const [preview, setPreview] = useState(null);
    const [form, setForm] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [created, setCreated] = useState(null);
    const [sourceOpen, setSourceOpen] = useState(false);
    const request = useRef(null);
    const fileInput = useRef(null);
    useEffect(() => {
        if (!open) {
            request.current?.abort();
            setSourceOpen(false); setTicketOpen(false); setMode('order'); setTicket(null); setFile(null); setPreview(null); setForm(null); setError(''); setBusy(false); setCreated(null);
        }
        return () => request.current?.abort();
    }, [open]);
    useEffect(() => {
        if (open) fileInput.current?.focus();
    }, [open]);
    if (!open) return null;

    const previewPositions = form?.positions.map(position => ({
        ...position, order_reference: form.reference, order_priority: Number(form.priority), due_date: form.due_date,
        operator_sheet: preview.operator_previews?.[position.source_position_index],
    }));
    const editPosition = (index, field, value) => setForm(current => ({ ...current,
        positions: current.positions.map((position, offset) => offset === index ? { ...position, [field]: value } : position),
    }));
    const upload = async event => {
        event.preventDefault();
        if (!file || busy || (pair && !ticket)) return;
        setBusy(true); setError('');
        const controller = new AbortController(); request.current = controller;
        const data = new FormData();
        data.append(pair ? 'plan' : 'file', file);
        if (pair) data.append('workshop_ticket', ticket);
        if (pvc) data.append('source_format', mode);
        try {
            const response = await api.post(pair ? '/v2/workshop-imports/manufacturing-preview' : '/v2/workshop-imports/preview', data, { signal: controller.signal });
            if (controller.signal.aborted) return;
            setPreview(response.data);
            setForm({ reference: response.data.reference || '', client_name: response.data.client_name || '',
                priority: 25, due_date: response.data.workshop_due_date || '', notes: '', positions: response.data.positions.map((position, index) => ({
                    ...position, source_position_index: index, position_type: position.position_type || 'FABRICATION',
                })) });
        } catch (err) { if (!controller.signal.aborted) setError(errorMessage(err)); }
        finally { if (!controller.signal.aborted) setBusy(false); }
    };
    const confirm = async event => {
        event.preventDefault();
        if (busy || created || !form?.positions.length) return;
        setBusy(true); setError('');
        const controller = new AbortController(); request.current = controller;
        try {
            const payload = { ...form, source_id: preview.source_id,
                priority: Number(form.priority), due_date: nullable(form.due_date),
                positions: form.positions.map(position => ({ ...position,
                    quantity: Number(position.quantity), width: nullable(position.width) == null ? null : Number(position.width),
                    height: nullable(position.height) == null ? null : Number(position.height),
                    color: nullable(position.color), system_type: nullable(position.system_type), notes: nullable(position.notes),
                })) };
            const response = await api.post('/v2/workshop-imports/confirm', payload, { signal: controller.signal });
            if (controller.signal.aborted) return;
            setCreated(response.data);
            // Parent owns navigation/refresh. Preserve success if its refresh fails,
            // so a confirmed PDF is never accidentally submitted a second time.
            try { await onImported?.(response.data); }
            catch { setError('Dossier créé. Actualisez la liste des commandes pour le retrouver.'); }
        } catch (err) { if (!controller.signal.aborted) setError(errorMessage(err)); }
        finally { if (!controller.signal.aborted) setBusy(false); }
    };

    return <div className="fixed inset-0 z-[250] bg-slate-950/70 flex items-center justify-center p-4"
        onKeyDown={event => { if (event.key === 'Escape' && !busy) onClose?.(); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="workshop-import-title"
            className="bg-white rounded-2xl shadow-xl max-w-6xl w-full max-h-[94vh] flex flex-col overflow-hidden">
            <header className="flex justify-between items-center p-5 border-b">
                <div><h2 id="workshop-import-title" className="text-xl font-bold">Importer un dossier atelier</h2>
                    <p className="text-sm text-slate-500">PDF → brouillon → contrôle bureau → répartition</p></div>
                <button type="button" aria-label="Fermer" disabled={busy} onClick={onClose} className="p-2 disabled:opacity-40"><X /></button>
            </header>
            <div className="overflow-y-auto p-5 space-y-5">
                {error && <div role="alert" className="p-3 rounded-lg bg-red-50 text-red-800 whitespace-pre-wrap">{error}</div>}
                {created ? <div role="status" className="rounded-xl bg-green-50 p-5 text-green-900">
                    <FileCheck className="mb-2" /><p className="font-bold">Dossier {created.reference} créé en brouillon.</p>
                    <p>Le bureau peut maintenant le libérer pour répartition.</p>
                    <button type="button" onClick={onClose} className="mt-4 px-4 py-2 rounded-lg bg-green-800 text-white">Fermer</button>
                </div> : !preview ? <form onSubmit={upload} className="space-y-4">
                    <div><label className="block font-medium" htmlFor="workshop-import-mode">Type de documents</label>
                        <select id="workshop-import-mode" className={inputClass} value={mode} disabled={busy} onChange={switchMode}>
                            <option value="order">PDF de commande</option>
                            <option value="alu">Plan d’affaire et bon d’atelier (ALU)</option>
                            <option value="pvc-proges">Croquis et fiche de fabrication (PVC PROGES)</option>
                        </select>
                    </div>
                    <label className="block font-medium" htmlFor="workshop-pdf">{pvc ? 'Croquis des châssis (PDF)' : pair ? 'Plan d’affaire (PDF)' : 'PDF de commande (10 Mo maximum)'}</label>
                    <input key={mode} ref={fileInput} id="workshop-pdf" type="file" accept=".pdf,application/pdf" disabled={busy}
                        onChange={event => { setFile(event.target.files?.[0] || null); setError(''); }} className={inputClass} required />
                    {pair && <div key={mode}>
                        <label className="block font-medium" htmlFor="workshop-ticket">{pvc ? 'Fiche de fabrication (PDF)' : 'Bon d’atelier (PDF)'}</label>
                        <input id="workshop-ticket" type="file" accept=".pdf,application/pdf" disabled={busy} required
                            onChange={event => setTicket(event.target.files?.[0] || null)} />
                    </div>}
                    <p className="text-sm text-slate-600">{pair ? 'Les deux PDF restent privés. Utilisez la même affaire et la même révision (10 Mo par fichier).' :
                        'Le document reste privé. Vérifiez les quantités, les matériaux, les mesures et les repères avant validation.'}</p>
                    <button type="submit" disabled={!file || busy || (pair && !ticket)} className="inline-flex gap-2 px-4 py-2 bg-indigo-700 text-white rounded-lg disabled:opacity-40">
                        <Upload size={18} />{busy ? 'Analyse du PDF…' : 'Extraire et prévisualiser'}</button>
                </form> : <form onSubmit={confirm} className="space-y-5">
                    <details className="rounded-lg border p-3" onToggle={event => setSourceOpen(event.currentTarget.open)}><summary className="cursor-pointer font-medium">{pvc ? 'Consulter le croquis des châssis' : pair ? 'Consulter le plan d’affaire' : 'Consulter le PDF source'}</summary>{sourceOpen && <WorkshopPrivateDocument sourceId={preview.source_id} />}</details>
                    {pair && <details className="rounded-lg border p-3" onToggle={event => setTicketOpen(event.currentTarget.open)}>
                        <summary className="cursor-pointer font-medium">{pvc ? 'Consulter la fiche de fabrication' : 'Consulter le bon d’atelier'}</summary>{ticketOpen && <WorkshopPrivateDocument sourceId={preview.source_id} workshopTicket />}
                    </details>}
                    <div className="space-y-5">
                    {!!preview.warnings?.length && <div role="status" className="bg-amber-50 text-amber-900 rounded-lg p-3">
                        <AlertTriangle size={18} className="inline mr-2" />{preview.warnings.join(' ')}
                    </div>}
                    <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <label>Référence<input required maxLength={200} className={inputClass} value={form.reference} onChange={e => setForm({ ...form, reference: e.target.value })} /></label>
                        <label>Client<input required maxLength={300} className={inputClass} value={form.client_name} onChange={e => setForm({ ...form, client_name: e.target.value })} /></label>
                        <label>Priorité<select required className={inputClass} value={form.priority} onChange={e => setForm({ ...form, priority: Number(e.target.value) })}><option value={0}>Basse</option><option value={25}>Normale</option><option value={50}>Haute</option><option value={100}>Urgente</option></select></label>
                        <div>
                            <label htmlFor="workshop-import-due-date">Fin atelier</label>
                            <input id="workshop-import-due-date" type="date" className={inputClass} value={form.due_date}
                                aria-describedby={preview.workshop_due_date ? 'workshop-import-due-date-source' : undefined}
                                onChange={e => setForm({ ...form, due_date: e.target.value })} />
                            {preview.workshop_due_date && <small id="workshop-import-due-date-source" className="block text-slate-600">
                                Date lue dans le PDF : {preview.workshop_due_date.split('-').reverse().join('/')}. À vérifier par le Bureau.
                            </small>}
                        </div>
                    </div>
                    <label className="block">Notes bureau<textarea maxLength={10000} className={inputClass} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></label>
                    <h3 className="font-bold">Positions à valider ({form.positions.length})</h3>
                    {form.positions.map((position, index) => <article key={position.source_position_index} className="border rounded-xl p-4 space-y-3">
                        <div className="flex justify-between items-center"><h4 className="font-semibold">Position {position.reference} · page {position.source_page}</h4>
                            <button type="button" hidden={pair} aria-label={`Retirer la position ${position.reference}`} disabled={busy} onClick={() => setForm({ ...form, positions: form.positions.filter((_, offset) => offset !== index) })} className="p-2 text-red-700"><Trash2 size={18} /></button></div>
                        {!!position.warnings?.length && <p className="text-sm text-amber-800 bg-amber-50 p-2 rounded-lg">{position.warnings.join(' ')}</p>}
                        {previewPositions[index].operator_sheet && <WorkshopManufacturingPreview position={previewPositions[index]}
                            positions={pair ? previewPositions : undefined} />}
                        <div className="grid lg:grid-cols-2 gap-4">
                            <PrivateVisual url={position.visual_url} />
                            <div className="grid grid-cols-2 gap-3">
                                <label>Repère<input readOnly={pair} required maxLength={100} className={inputClass} value={position.reference} onChange={e => editPosition(index, 'reference', e.target.value)} /></label>
                                <label>Quantité<input readOnly={pair} required type="number" min="1" max="1000000" step="1" className={inputClass} value={position.quantity ?? ''} onChange={e => editPosition(index, 'quantity', e.target.value)} /></label>
                                <label>Type<select disabled={pair} className={inputClass} value={position.position_type} onChange={e => editPosition(index, 'position_type', e.target.value)}>
                                    <option value="FABRICATION">Ouvrage à fabriquer</option><option value="ACCESSORY">Accessoire à préparer</option></select></label>
                                <label>Matériau / atelier<select disabled={pair} required className={inputClass} value={position.material || ''} onChange={e => editPosition(index, 'material', e.target.value)}>
                                    <option value="">À préciser</option>{materialOptions.map(({code,label})=><option key={code} value={code}>{label}</option>)}</select></label>
                                <label>Largeur (mm)<input readOnly={pair} required={position.position_type !== 'ACCESSORY' || !!position.height} type="number" min="0.01" max="1000000" step="any" className={inputClass} value={position.width ?? ''} onChange={e => editPosition(index, 'width', e.target.value)} /></label>
                                <label>Hauteur (mm)<input readOnly={pair} required={position.position_type !== 'ACCESSORY' || !!position.width} type="number" min="0.01" max="1000000" step="any" className={inputClass} value={position.height ?? ''} onChange={e => editPosition(index, 'height', e.target.value)} /></label>
                                <label>Couleur<input readOnly={pair} maxLength={500} className={inputClass} value={position.color || ''} onChange={e => editPosition(index, 'color', e.target.value)} /></label>
                                <label>Système<input readOnly={pair} maxLength={500} className={inputClass} value={position.system_type || ''} onChange={e => editPosition(index, 'system_type', e.target.value)} /></label>
                            </div>
                        </div>
                        <label className="block">Informations techniques<textarea maxLength={4000} className={inputClass} rows={3} value={position.description || ''} onChange={e => editPosition(index, 'description', e.target.value)} /></label>
                        <label className="block">Consignes de fabrication<textarea maxLength={4000} className={inputClass} rows={4} value={position.instructions || ''} placeholder="Aucune consigne repérée dans cette position ; vérifier le PDF source." onChange={e => editPosition(index, 'instructions', e.target.value)} /></label>
                        <label className="block">Notes privées bureau / longueur accessoire<textarea maxLength={4000} className={inputClass} value={position.notes || ''} onChange={e => editPosition(index, 'notes', e.target.value)} /></label>
                    </article>)}
                    {!form.positions.length && <p role="alert" className="text-amber-800">Aucune position à confirmer. Choisissez un autre PDF.</p>}
                    <footer className="flex flex-wrap justify-between gap-3 border-t pt-4">
                        <button type="button" disabled={busy} onClick={() => { setSourceOpen(false); setPreview(null); setForm(null); setError(''); }} className="px-4 py-2 border rounded-lg">Changer de PDF</button>
                        <button type="submit" disabled={busy || !form.positions.length} className="px-4 py-2 bg-indigo-700 text-white rounded-lg disabled:opacity-40">{busy ? 'Création…' : 'Enregistrer le brouillon'}</button>
                    </footer>
                    </div>
                </form>}
            </div>
        </section>
    </div>;
}
