import React, { useEffect, useState, useRef } from 'react';
import api from '../services/api';
import WorkshopBureauChecklist, { emptyBureauReview } from './WorkshopBureauChecklist';
import WorkshopPrivateDocument from './WorkshopPrivateDocument';
import { WorkshopTechnicalDocumentsOffice } from './WorkshopTechnicalDocuments';
import WorkshopExceptionReview from './WorkshopExceptionReview';
import WorkshopBureauPositionSheet from './WorkshopBureauPositionSheet';

const margins = { left: 'Gauche', top: 'Haut', right: 'Droite', bottom: 'Bas' };
const fullImage = { left: 0, top: 0, right: 0, bottom: 0 };

function AtelierVisualReview({ position, approved, onChange, detail = false }) {
    const [selection, setSelection] = useState(approved || fullImage);
    const [preview, setPreview] = useState('');
    const [loaded, setLoaded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const request = useRef(null);
    const path = position.visual_url;
    const valid = selection.left + selection.right <= 95 && selection.top + selection.bottom <= 95;

    useEffect(() => () => request.current?.abort(), []);
    useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

    async function showPreview() {
        const controller = new AbortController();
        request.current = controller;
        setBusy(true); setError(''); setLoaded(false); setPreview('');
        try {
            const { data } = await api.post(`${path}/atelier-preview`, selection, { responseType: 'blob', signal: controller.signal });
            if (controller.signal.aborted) return;
            if (data.type !== 'image/png') throw new Error('Image indisponible');
            setPreview(URL.createObjectURL(data));
        } catch {
            if (!controller.signal.aborted) setError('Aperçu indisponible. Vérifiez la taille du recadrage.');
        } finally {
            if (!controller.signal.aborted) setBusy(false);
        }
    }

    if (!/^\/v2\/workshop-imports\/[a-f0-9]{64}\/visual\/\d+$/.test(path || '')) return null;
    return <fieldset disabled={busy} className="mt-3 space-y-2 rounded-lg border p-3">
        <legend className="font-semibold">{detail ? 'Coupes et détails (facultatif)' : 'Visuel diffusé à l’atelier'}</legend>
        <p className="text-sm">{detail && 'Sélectionnez la zone des coupes et des détails. '}Recadrez le plan pour exclure le nom, les coordonnées, le chantier et les renseignements commerciaux. Les valeurs indiquent la part à retirer de chaque bord.</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{Object.entries(margins).map(([key, label]) => <label key={key}>{label} (%)<input className="block w-full rounded border p-2" type="number" min="0" max="95" value={selection[key]} onChange={event => {
            const amount = Math.max(0, Math.min(95, Math.trunc(Number(event.target.value))));
            setSelection(old => ({ ...old, [key]: amount })); setPreview(''); setLoaded(false);
            if (approved) onChange(null);
        }} /></label>)}</div>
        <button type="button" className="rounded-lg border px-3 py-2" disabled={!valid} onClick={showPreview}>Prévisualiser le visuel atelier</button>
        {!valid && <p role="alert">Conservez au moins 5 % de la largeur et de la hauteur.</p>}
        {error && <p role="alert">{error}</p>}
        {preview && <img src={preview} alt="Zone exacte à diffuser à l’atelier" className="max-w-full rounded border" onLoad={() => setLoaded(true)} onError={() => setError('Image indisponible.')} />}
        <label className="flex gap-2"><input type="checkbox" checked={Boolean(approved)} disabled={!approved && !loaded} onChange={event => onChange(event.target.checked ? selection : null)} />Je confirme que ce visuel ne contient aucune information client</label>
    </fieldset>;
}

function WorkshopManualBureauDialog({ order, onClose, onSaved }) {
    const transmitted = order.status !== 'DRAFT';
    const [current, setCurrent] = useState(order);
    const [specs, setSpecs] = useState(order.positions.map(p => ({ id: p.id, quantity: p.quantity, width: p.width, height: p.height, color: p.color, system_type: p.system_type, notes: p.notes })));
    const [review, setReview] = useState(order.bureau_review?.review || emptyBureauReview(order.positions));
    const [detailEditors, setDetailEditors] = useState({});
    const [sheetEditors, setSheetEditors] = useState({});
    const [retracted, setRetracted] = useState({});
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const lock = useRef(false);
    const reviewFor = (positions, reference) => positions?.find(row => row.reference === reference);
    const cropFor = (positions, reference) => reviewFor(positions, reference)?.atelier_crop ?? null;
    const currentRows = current.bureau_review?.review?.positions;
    const releasedSelections = transmitted ? current.positions.flatMap(position => {
        const crop = cropFor(review.positions, position.reference);
        const previous = cropFor(currentRows, position.reference);
        const detailCrop = reviewFor(review.positions, position.reference)?.atelier_detail_crop ?? null;
        const previousDetail = reviewFor(currentRows, position.reference)?.atelier_detail_crop ?? null;
        const sameCrop = (left, right) => Object.keys(margins).every(key => left?.[key] === right?.[key]);
        const change = {};
        if (retracted[position.reference] || !sameCrop(crop, previous)) change.crop = crop;
        if (!sameCrop(detailCrop, previousDetail) && change.crop !== null) change.detail_crop = detailCrop;
        return Object.keys(change).length ? [{ position_id: position.id, ...change }] : [];
    }) : [];
    function setCrop(reference, crop, field = 'atelier_crop') {
        if (crop && field === 'atelier_crop') setRetracted(old => ({ ...old, [reference]: false }));
        setReview(old => {
            const rows = old.positions.some(row => row.reference === reference) ? old.positions : [...old.positions, { reference, checks: {} }];
            return { ...old, positions: rows.map(row => row.reference === reference ? { ...row, [field]: crop } : row) };
        });
        if (!transmitted) setDirty(true);
    }
    const save = async transmit => {
        if (lock.current) return;
        lock.current = true; setBusy(true); setError('');
        try {
            const { data } = transmitted ? await api.patch(`/v2/workshop/orders/${current.id}/atelier-visuals`, { expected_revision: current.revision, selections: releasedSelections }) :
                await api.post(`/v2/workshop/orders/${current.id}/bureau-review`, { expected_revision: current.revision, review, position_specs: specs });
            setCurrent(data); setReview(data.bureau_review?.review || review); setDirty(false); setRetracted({});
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
                <WorkshopTechnicalDocumentsOffice order={current} />
                {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
                {!transmitted && current.bureau_blockers?.length > 0 && <div role="status" className="rounded-lg bg-amber-50 p-3"><strong>{current.bureau_blockers.length} point(s) bloquant(s) au dernier enregistrement</strong><ul className="list-disc pl-5 text-sm">{current.bureau_blockers.slice(0, 8).map((message, index) => <li key={index}>{message}</li>)}</ul></div>}
                {current.positions.map((p, index) => <fieldset disabled={busy} key={p.id} className="grid grid-cols-2 gap-2 rounded-lg border p-3 text-sm"><legend>{p.reference} · {p.material}</legend>
                    {!transmitted && Object.entries({ quantity: 'Quantité', width: 'Largeur (mm)', height: 'Hauteur (mm)', system_type: 'Système', color: 'Finition', notes: 'Notes privées du bureau' }).map(([key, label]) => <label key={key}>{label}<input className="w-full rounded border p-2" type={['quantity', 'width', 'height'].includes(key) ? 'number' : 'text'} min={key === 'quantity' ? 1 : 0.01} step={key === 'quantity' ? 1 : 'any'} value={specs[index][key] ?? ''} onChange={event => {
                        const value = ['quantity', 'width', 'height'].includes(key) ? event.target.value === '' ? null : Number(event.target.value) : event.target.value;
                        setSpecs(rows => rows.map((row, n) => n === index ? { ...row, [key]: value } : row));
                        setReview(old => ({ ...old, document: { ...old.document, counts_checked: false }, positions: old.positions.map((row, n) => n === index ? { ...row, checks: {} } : row) })); setDirty(true);
                    }} /></label>)}
                    <div className="col-span-2"><AtelierVisualReview position={p} approved={cropFor(review.positions, p.reference)} onChange={crop => setCrop(p.reference, crop)} /></div>
                    {transmitted && /^\/v2\/workshop-imports\/[a-f0-9]{64}\/visual\/\d+$/.test(p.visual_url || '') &&
                        (cropFor(review.positions, p.reference) || (reviewFor(currentRows, p.reference)?.atelier_auto_crop && !retracted[p.reference])) &&
                        <div className="col-span-2">
                            <button type="button" className="rounded border px-3 py-2" aria-expanded={Boolean(detailEditors[p.reference])}
                                onClick={() => setDetailEditors(old => ({ ...old, [p.reference]: !old[p.reference] }))}>
                                {detailEditors[p.reference] ? 'Masquer les coupes et détails' : 'Préparer les coupes et détails'}
                            </button>
                            {detailEditors[p.reference] && <AtelierVisualReview position={p} detail
                                approved={reviewFor(review.positions, p.reference)?.atelier_detail_crop}
                                onChange={crop => setCrop(p.reference, crop, 'atelier_detail_crop')} />}
                        </div>}
                    {transmitted && current.status !== 'CANCELLED' && current.source_id &&
                        reviewFor(currentRows, p.reference)?.checks?.atelier_text && <div className="col-span-2">
                            <button type="button" className="rounded border px-3 py-2"
                                aria-expanded={Boolean(sheetEditors[p.reference])}
                                onClick={() => setSheetEditors(old => ({ ...old, [p.reference]: !old[p.reference] }))}>
                                {sheetEditors[p.reference] ? 'Masquer la fiche opérateur enrichie' : 'Préparer la fiche opérateur enrichie'}
                            </button>
                            {sheetEditors[p.reference] && <WorkshopBureauPositionSheet order={current} position={p} onSaved={async data => {
                                setCurrent(data);
                                await onSaved();
                            }} />}
                        </div>}
                    {transmitted && reviewFor(currentRows, p.reference)?.atelier_auto_crop && <div className="col-span-2">
                        <button type="button" className="rounded border px-3 py-2" aria-pressed={Boolean(retracted[p.reference])} onClick={() => {
                            setRetracted(old => ({ ...old, [p.reference]: !old[p.reference] }));
                            setCrop(p.reference, null);
                        }}>{retracted[p.reference] ? 'Annuler le retrait' : 'Retirer le plan proposé'}</button>
                    </div>}
                </fieldset>)}
                {!transmitted && <WorkshopBureauChecklist allowAtelierReview positions={current.positions.map((p, index) => ({ ...p, ...specs[index] }))} value={review} disabled={busy} onChange={value => { setReview(value); setDirty(true); }} />}
            </div>
        </div>
        <footer className="flex flex-wrap gap-3 border-t p-4">
            <button disabled={busy || (transmitted && !releasedSelections.length)} className="min-h-12 rounded-lg border px-4 font-bold disabled:opacity-40" onClick={() => save(false)}>{transmitted ? 'Enregistrer les visuels atelier' : 'Enregistrer les contrôles'}</button>
            {!transmitted && <button disabled={busy || dirty || Boolean(current.bureau_blockers?.length)} className="min-h-12 rounded-lg bg-blue-700 px-4 font-bold text-white disabled:opacity-40" onClick={() => save(true)}>Valider et transmettre à l’atelier</button>}
            {dirty && <p className="text-sm">Enregistrez les contrôles pour recalculer les blocages.</p>}
        </footer>
    </section></div>;
}

export default function WorkshopBureauDialog(props) {
    if (props.order.status === 'DRAFT' && /^[a-f0-9]{64}$/.test(props.order.source_id || '')) {
        return <WorkshopExceptionReview {...props} ManualCrop={AtelierVisualReview} />;
    }
    return <WorkshopManualBureauDialog {...props} />;
}
