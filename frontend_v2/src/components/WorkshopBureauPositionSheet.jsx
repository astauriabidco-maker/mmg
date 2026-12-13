import React, { useEffect, useRef, useState } from 'react';
import api from '../services/api';
import WorkshopBureauPvcDetails, { parsePvcTables, pvcTableInputs } from './WorkshopBureauPvcDetails';

const views = { front: 'Croquis coté', vertical: 'Coupe A–A', horizontal: 'Coupe B–B' };
const coordinates = { x0: 'Gauche', y0: 'Haut', x1: 'Droite', y1: 'Bas' };
const specFields = {
    variant: 'Variante du système', opening: 'Configuration de l’ouverture', finish: 'Finition du devis',
    handle: 'Hauteur de poignée', other_dimensions: 'Autres cotes du croquis', glazing: 'Composition du vitrage',
    glazing_detail: 'Cotes et performance du vitrage', panel: 'Composition du panneau',
    panel_detail: 'Cotes et performance du panneau', performance: 'Performance de la porte complète',
};

export default function WorkshopBureauPositionSheet({ order, position, onSaved }) {
    const published = order.bureau_review?.review?.positions?.find(row => row.reference === position.reference)?.operator_sheet;
    const pvcSheet = position.material === 'PVC';
    const viewLabels = pvcSheet ? { front: views.front } : views;
    const [pvcDetails, setPvcDetails] = useState(() => {
        const { cuts, fittings, measurements, ...details } = published?.pvc || {};
        return details;
    });
    const [pvcInputs, setPvcInputs] = useState(() => pvcTableInputs(published?.pvc));
    const [page, setPage] = useState(published?.page ?? '');
    const [regions, setRegions] = useState(published?.views ?? {});
    const [specs, setSpecs] = useState(published?.specs ?? {});
    const [hardware, setHardware] = useState(published?.specs.hardware.join('\n') ?? '');
    const [images, setImages] = useState({});
    const [loaded, setLoaded] = useState({});
    const [confirmed, setConfirmed] = useState(false);
    const [state, setState] = useState('');
    const [error, setError] = useState('');
    const controller = useRef(null);
    const path = '/v2/workshop/orders/' + order.id + '/positions/' + position.id + '/operator-sheet';

    useEffect(() => () => controller.current?.abort(), []);
    useEffect(() => () => Object.values(images).forEach(url => URL.revokeObjectURL(url)), [images]);

    function resetPreview() {
        setImages({});
        setLoaded({});
        setConfirmed(false);
    }
    function draft() {
        return {
            layout: pvcSheet ? 'pvc' : 'cuts',
            page: Number(page),
            views: Object.fromEntries(Object.keys(viewLabels).map(key => [key, Object.fromEntries(
                Object.keys(coordinates).map(coordinate => [coordinate, Number(regions[key]?.[coordinate])])
            )])),
        };
    }
    function handleError(err) {
        const detail = err?.response?.data?.detail;
        setError(typeof detail === 'string' ? detail : 'Fiche non confirmée. Vérifiez le plan, les valeurs et la révision du dossier.');
    }
    async function prepare(event) {
        event.preventDefault();
        if (pvcSheet) {
            try { parsePvcTables(pvcInputs); }
            catch (err) { setError(err.message); return; }
        }
        const abort = new AbortController();
        controller.current = abort;
        resetPreview();
        setError('');
        setState('preview');
        try {
            const payload = draft();
            const images = await Promise.all(Object.keys(viewLabels).map(async part => {
                const { data } = await api.post(path + '/preview/' + part, payload, { responseType: 'blob', signal: abort.signal });
                if (data.type !== 'image/png') throw new Error('Visuel indisponible');
                return [part, data];
            }));
            if (!abort.signal.aborted) setImages(Object.fromEntries(images.map(([part, data]) => [part, URL.createObjectURL(data)])));
        } catch (err) {
            if (!abort.signal.aborted) {
                if (err?.response?.data instanceof Blob) {
                    try {
                        handleError({ response: { data: JSON.parse(await err.response.data.text()) } });
                    } catch { handleError(err); }
                } else handleError(err);
            }
        } finally {
            if (!abort.signal.aborted) setState('');
        }
    }
    async function save(sheet) {
        setError('');
        setState('save');
        try {
            const { data } = await api.patch(path, { expected_revision: order.revision, confirmed_safe: confirmed, sheet });
            await onSaved(data);
            resetPreview();
        } catch (err) { handleError(err); }
        finally { setState(''); }
    }

    function publish() {
        try {
            const pvc = pvcSheet ? { ...pvcDetails, ...parsePvcTables(pvcInputs) } : undefined;
            save({ ...draft(), specs: { ...specs, hardware: hardware.split('\n').map(line => line.trim()).filter(Boolean) }, pvc });
        } catch (err) { setError(err.message); }
    }

    return <form className="mt-4 space-y-4 rounded-lg border p-4" onSubmit={prepare}>
        <p>{pvcSheet ? 'Recadrez le croquis PVC rapproché de ce repère.' : 'Recadrez la page annexe qui porte ce repère.'} Les quatre coordonnées sont exprimées en points PDF, depuis le coin supérieur gauche.</p>
        <fieldset disabled={Boolean(state)} className="space-y-3">
            <legend className="font-bold">Dessins de la fiche opérateur</legend>
            <label className="block">Page du PDF source<input className="block w-24 rounded border p-2" type="number" min="1" step="1" required
                value={page} onChange={event => { setPage(event.target.value); resetPreview(); }} /></label>
            {Object.entries(viewLabels).map(([key, title]) => <fieldset key={key} className="grid gap-2 rounded border p-2 sm:grid-cols-4">
                <legend>{title}</legend>
                {Object.entries(coordinates).map(([field, label]) => <label key={field}>{label} (pt)
                    <input type="number" step="any" min="0" required className="block w-full rounded border p-2"
                        value={regions[key]?.[field] ?? ''} onChange={event => {
                            const value = event.target.value;
                            setRegions(old => ({ ...old, [key]: { ...old[key], [field]: value } }));
                            resetPreview();
                        }} />
                </label>)}
            </fieldset>)}
        </fieldset>
        <fieldset disabled={Boolean(state)} className="grid gap-2 sm:grid-cols-2">
            <legend className="font-bold">Caractéristiques pour l’atelier</legend>
            {Object.entries(specFields).filter(([key]) => !pvcSheet || !['panel', 'panel_detail', 'variant'].includes(key)).map(([key, label]) => <label key={key}>{pvcSheet && key === 'performance' ? 'Performances du vitrage' : label}
                <input className="block w-full rounded border p-2" value={specs[key] ?? ''} maxLength={180}
                    onChange={event => { setSpecs({ ...specs, [key]: event.target.value }); setConfirmed(false); }} />
            </label>)}
            {!pvcSheet && <label className="col-span-full">Quincaillerie (une ligne par référence, avec la quantité)
                <textarea className="block w-full rounded border p-2" rows={4} value={hardware}
                    onChange={event => { setHardware(event.target.value); setConfirmed(false); }} />
            </label>}
        </fieldset>
        {pvcSheet && <WorkshopBureauPvcDetails value={pvcDetails} inputs={pvcInputs} disabled={Boolean(state)}
            onChange={next => { setPvcDetails(next); setConfirmed(false); }}
            onTables={next => { setPvcInputs(next); setConfirmed(false); }} />}
        <button type="submit" className="rounded border px-3 py-2 font-semibold" disabled={Boolean(state)}>{pvcSheet ? 'Prévisualiser le croquis' : 'Prévisualiser les trois zones'}</button>
        {Object.keys(images).length > 0 && <div className="grid gap-2 md:grid-cols-3">
            {Object.entries(viewLabels).map(([key, label]) => <figure key={key} className="space-y-1">
                <figcaption className="font-semibold">{label}</figcaption>
                <img className="max-h-80 w-full rounded border object-contain" src={images[key]} alt={'Aperçu ' + label}
                    onLoad={() => setLoaded(old => ({ ...old, [key]: true }))} />
            </figure>)}
        </div>}
        {error && <p role="alert">{error}</p>}
        {state === 'preview' && <p role="status">Préparation des recadrages…</p>}
        <label className="flex items-start gap-2">
            <input type="checkbox" checked={confirmed} disabled={Boolean(state) || Object.keys(loaded).length !== Object.keys(viewLabels).length}
                onChange={event => setConfirmed(event.target.checked)} />
            {pvcSheet ? 'Je confirme le repère, la fiche de fabrication et l’absence d’informations client ou commerciales.' :
                'Je confirme le repère, les caractéristiques et l’absence d’informations client ou commerciales dans les trois vues.'}
        </label>
        <div className="flex flex-wrap gap-2">
            <button type="button" className="rounded bg-blue-800 px-3 py-2 font-bold text-white" disabled={Boolean(state) || !confirmed}
                onClick={publish}>Publier la fiche opérateur</button>
            {published && <button type="button" className="rounded border px-3 py-2" disabled={Boolean(state)}
                onClick={() => save(null)}>Retirer la fiche enrichie</button>}
            {published && <span role="status" className="self-center">Fiche enrichie publiée.</span>}
        </div>
    </form>;
}
