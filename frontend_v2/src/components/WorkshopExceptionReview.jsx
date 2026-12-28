import React, { useEffect, useState } from 'react';
import api from '../services/api';
import WorkshopPrivateDocument from './WorkshopPrivateDocument';
import { WorkshopTechnicalDocumentsOffice } from './WorkshopTechnicalDocuments';
import WorkshopManufacturingPreview from './WorkshopManufacturingPreview';

function Candidate({ sourceId, row, changed, onError }) {
    const [url, setUrl] = useState(null);
    const [failed, setFailed] = useState(false);
    const [zoom, setZoom] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        let objectUrl;
        let alive = true;
        api.get(`/v2/workshop-imports/${sourceId}/visual/${row.source_index}/atelier-suggestion`, {
            responseType: 'blob', signal: controller.signal,
        }).then(({ data }) => {
            if (!alive) return;
            if (data.type !== 'image/png') throw new Error('Format inattendu');
            objectUrl = URL.createObjectURL(data);
            setUrl(objectUrl);
        }).catch(() => {
            if (alive) { setFailed(true); onError(row.id); }
        });
        return () => {
            alive = false;
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [sourceId, row.id, row.source_index]);
    return <div className="rounded-lg border bg-white p-3">
        <p className="mb-2 text-sm font-semibold">{row.reference} · page {row.automatic_crop.page + 1}</p>
        {failed ? <p role="alert" className="text-sm text-amber-900">Aperçu indisponible. Préparez le recadrage manuel dans la position.</p> :
            url ? <button type="button" onClick={() => setZoom(open => !open)} aria-expanded={zoom} aria-label={`Agrandir le plan ${row.reference}`} className="block w-full">
                <img src={url} alt={`Plan atelier proposé pour ${row.reference}`} className={zoom ? 'w-full object-contain' : 'h-40 w-full object-contain'} onLoad={() => changed(row.id)} onError={() => { setFailed(true); onError(row.id); }} />
            </button> : <p role="status" className="text-sm">Chargement du plan…</p>}
    </div>;
}

const inputStyle = 'mt-1 w-full rounded-lg border bg-white p-2 text-sm';
const labelStyle = 'block text-sm font-semibold';

const pvcKeys = ['quantity', 'dimensions', 'configuration', 'visual', 'opening'];
const pvcDone = row => pvcKeys.every(key => row.review.checks?.[key] === true);
const pvcDocuments = {
    version_checked: 'Client, référence et révision des deux PDF vérifiés',
    counts_checked: 'Repères, quantités et dimensions rapprochés des croquis',
};

function PvcControl({ rows, documents, changeDocument, update, preview, paired, warnings }) {
    const checked = rows.filter(pvcDone).length + Object.keys(pvcDocuments).filter(key => documents[key]).length;
    const total = rows.length + Object.keys(pvcDocuments).length;
    const tick = 'h-5 w-5 shrink-0 accent-[#066b9f]';
    return <section aria-label="Contrôle technique PVC" className="overflow-hidden rounded-xl border border-sky-200 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 bg-[#133548] px-4 py-3 text-white">
            <strong>Contrôle technique PVC</strong>
            <span role="status" className="text-sm font-bold">{checked} / {total} vérifiés</span>
        </header>
        <div className="h-1.5 bg-slate-100"><div className="h-full bg-sky-600" style={{width: checked * 100 / total + '%'}} /></div>
        {!!warnings.length && <div className="bg-amber-50 px-4 py-2 text-sm text-amber-950">
            <strong>À confirmer sur les documents</strong>
            {warnings.map(text => <p key={text}>{text}</p>)}
        </div>}
        {Object.entries(pvcDocuments).map(([key, label]) => <label key={key} className="flex min-h-12 cursor-pointer items-center gap-3 border-b px-4 py-2 text-sm font-semibold">
            <input type="checkbox" className={tick} checked={!!documents[key]} onChange={e => changeDocument(key, e.target.checked)} />{label}
        </label>)}
        <p className="bg-sky-50 px-4 py-2 text-sm font-semibold">Par position, vérifiez le croquis, la gamme, la finition, le vitrage, l’ouverture et la poignée.</p>
        {rows.map(row => {
            const info = row.proges;
            const sheet = preview(row);
            const glass = paired[row.reference]?.manufacturing?.glass || [];
            return <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
                <label className="flex min-h-12 flex-1 cursor-pointer items-center gap-3 text-sm">
                    <input type="checkbox" className={tick} checked={pvcDone(row)}
                        onChange={e => update(row.id, { review: { checks: Object.fromEntries(pvcKeys.map(k => [k, e.target.checked])) } })} />
                    <span className="min-w-[180px]">
                        <strong className="block text-[#075985]">{row.reference} · Qté {row.specs.quantity} · {row.specs.width} × {row.specs.height} mm</strong>
                        <span className="block font-semibold">{row.review.opening || 'Ouverture à préciser'} · {info.height ? 'Poignée à ' + info.height + ' mm' : info.has_handle ? 'Hauteur à vérifier' : 'Hauteur non indiquée'}</span>
                        <span className="block text-slate-600">{glass.map(g => g.quantity + ' × ' + g.code).join(' · ')} · Fiche p. {info.page}</span>
                    </span>
                </label>
                {sheet && <WorkshopManufacturingPreview position={sheet} />}
            </div>;
        })}
    </section>;
}

function rowIssues(row, pending, unavailable) {
    const { specs, review } = row;
    const needsReason = row.source_uncertain || Object.entries(row.source_comparison).some(([key, value]) => value && key in specs && specs[key] !== value);
    const issues = [];
    if (row.proges?.side && !review.opening.trim().toLowerCase().startsWith(row.proges.side.toLowerCase())) issues.push('Ouverture différente de la fiche');
    if (row.proges?.has_handle && !row.proges.height) issues.push('Hauteur de poignée à vérifier sur la fiche');
    if (row.manufacturing && Object.entries(row.source_comparison).some(([key, value]) => value && key in specs && specs[key] !== value)) issues.push('Réimporter les PDF techniques corrigés');
    if (needsReason && !review.resolution.trim()) issues.push('Justifier l’écart avec le PDF');
    if (row.technical_alerts?.length && !review.defer_technical_validation && !review.resolution.trim()) issues.push('Décision technique du Bureau');
    if (!(Number.isInteger(specs.quantity) && specs.quantity > 0)) issues.push('Quantité à corriger');
    if (row.accessory) {
        if (!review.accessory_preparation.trim()) issues.push('Longueurs, coupes et ouvrages concernés');
    } else {
        if (!specs.width || !specs.height || !specs.color?.trim() || !specs.system_type?.trim()) issues.push('Cotes, gamme ou finition à compléter');
        if (!review.opening.trim()) issues.push('Sens d’ouverture et point de vue');
        if (!review.technical_document.trim()) issues.push('Plan technique de référence');
        if (!review.atelier_crop && (!row.automatic_crop || unavailable)) issues.push('Recadrage du visuel');
        else if (!review.atelier_crop && pending) issues.push('Chargement du visuel');
    }
    return issues;
}

function OfficePosition({ row, position, issues, update, ManualCrop, open, onToggle, operatorPreview }) {
    const messages = row.review.defer_technical_validation ? ['Blocage technique', ...issues] : issues;
    const labels = { quantity: 'Quantité', width: 'Largeur (mm)', height: 'Hauteur (mm)', color: 'Finition', system_type: 'Gamme' };
    return <details open={open} className="rounded-lg border bg-white p-3" aria-label={`Position ${row.reference}`}>
        <summary className="cursor-pointer font-semibold" onClick={event => {
            event.preventDefault();
            onToggle(row.id, !open);
        }}>{row.reference} · {row.specs.quantity} {row.accessory ? 'unité(s)' : 'ouvrage(s)'} <span className={messages.length ? 'text-sm text-amber-900' : 'text-sm text-emerald-800'}>{messages.length ? messages.join(' · ') : row.proges && !pvcDone(row) ? 'À vérifier' : 'Prête'}</span></summary>
        {!!row.technical_alerts?.length && <ul className="my-3 list-disc rounded-lg bg-amber-50 p-4 pl-8 text-amber-900">
            {row.technical_alerts.map(item => <li key={item.page + item.message}>{item.message} · Bon d’atelier p. {item.page}</li>)}
        </ul>}
        {!row.proges && operatorPreview && <WorkshopManufacturingPreview position={operatorPreview} />}
        {position.description && <section aria-label={`Informations techniques ${row.reference}`} className="mt-3 text-sm"><h4 className="font-semibold">Informations techniques</h4><p className="whitespace-pre-wrap break-words">{position.description}</p></section>}
        {position.instructions && <section aria-label={`Consignes de fabrication ${row.reference}`} className="mt-3 rounded-lg border p-3 text-sm"><h4 className="font-semibold">Consignes de fabrication à vérifier</h4><p className="whitespace-pre-wrap break-words">{position.instructions}</p></section>}
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {Object.entries(labels).filter(([key]) => !row.accessory || key === 'quantity').map(([key, label]) => {
                const numeric = ['quantity', 'width', 'height'].includes(key);
                return <label className={labelStyle} key={key}>{label}<input className={inputStyle} readOnly={row.manufacturing} type={numeric ? 'number' : 'text'} min={numeric ? '0.01' : undefined} step={key === 'quantity' ? 1 : 'any'} value={row.specs[key] ?? ''} onChange={event => update({ specs: { [key]: numeric ? event.target.value ? Number(event.target.value) : null : event.target.value } })} /></label>;
            })}
            {row.accessory ? <label className={`${labelStyle} sm:col-span-2`}>Longueurs, coupes et ouvrages concernés<textarea className={inputStyle} value={row.review.accessory_preparation} onChange={e => update({ review: { accessory_preparation: e.target.value } })} /></label> : <>
                <label className={labelStyle}>Ouverture et point de vue<input className={inputStyle} value={row.review.opening} onChange={e => update({ review: { opening: e.target.value } })} /></label>
                <label className={labelStyle}>Plan technique vérifié<input className={inputStyle} value={row.review.technical_document} onChange={e => update({ review: { technical_document: e.target.value } })} /></label>
            </>}
            <label className={`${labelStyle} sm:col-span-2`}>{row.technical_alerts?.length ? "Décision technique du Bureau" : "Justification d’un écart"}<textarea className={inputStyle} value={row.review.resolution} disabled={row.review.defer_technical_validation} onChange={e => update({ review: { resolution: e.target.value } })} /></label>
        </div>
        {row.technical_alerts?.length > 0 && <label className="mt-3 flex gap-2 rounded-lg bg-amber-50 p-3 text-sm font-semibold">
            <input type="checkbox" checked={row.review.defer_technical_validation} onChange={event => {
                const deferred = event.target.checked;
                update({ review: { defer_technical_validation: deferred, ...(deferred ? { resolution: '' } : {}) } });
            }} />
            Transmettre cette position en attente de validation technique
        </label>}
        {!row.accessory && <ManualCrop position={position} approved={row.review.atelier_crop} onChange={crop => update({ review: { atelier_crop: crop } })} />}
    </details>;
}

function initialRows(assessment, order) {
    return assessment.positions.map(item => {
        const position = order.positions.find(p => p.id === item.id);
        const specs = Object.fromEntries(['id', 'quantity', 'width', 'height', 'color', 'system_type', 'notes'].map(key => [key, position[key] ?? null]));
        return { ...item, specs: { ...specs, ...item.suggested_specs }, review: {
            ...(item.proges ? { checks: order.bureau_review?.review?.positions?.find(p => p.reference === item.reference)?.checks || {} } : {}),
            reference: item.reference, opening: item.opening, technical_document: item.technical_document,
            accessory_preparation: item.accessory_preparation, resolution: item.resolution, atelier_crop: item.atelier_crop,
            defer_technical_validation: Boolean(item.defer_technical_validation),
        }};
    });
}

export default function WorkshopExceptionReview({ order, onClose, onSaved, ManualCrop }) {
    const [documents, setDocuments] = useState(order.bureau_review?.review?.document || {});
    const [assessment, setAssessment] = useState(null);
    const [rows, setRows] = useState([]);
    const [revision, setRevision] = useState(order.revision);
    const [resolution, setResolution] = useState(order.bureau_review?.review?.document_resolution || '');
    const [loaded, setLoaded] = useState({});
    const [failed, setFailed] = useState({});
    const [authorized, setAuthorized] = useState(false);
    const [showAll, setShowAll] = useState(false);
    const [openPositions, setOpenPositions] = useState({});
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const prefix = `/v2/workshop/orders/${order.id}`;
    useEffect(() => {
        const controller = new AbortController();
        api.get(`${prefix}/bureau-assessment`, { signal: controller.signal }).then(({ data }) => {
            if (controller.signal.aborted) return;
            setRows(initialRows(data, order));
            setAssessment(data);
        }).catch(() => {
            if (!controller.signal.aborted) setError('Impossible de rapprocher le dossier du PDF source. Fermez et rouvrez le contrôle.');
        });
        return () => controller.abort();
    }, [prefix, order]);

    const candidates = rows.filter(row => row.automatic_crop && !row.review.atelier_crop);
    const issues = row => rowIssues(row, !loaded[row.id], failed[row.id]);
    const exceptions = rows.filter(row => issues(row).some(issue => issue !== 'Chargement du visuel'));
    const documentIssue = assessment?.document_issues.length && !resolution.trim();
    const deferredCount = rows.filter(row => row.review.defer_technical_validation).length;
    const pvc = rows.filter(row => row.proges);
    const pvcReady = !pvc.length || (Object.keys(pvcDocuments).every(key => documents[key]) && pvc.every(pvcDone));
    const ready = pvcReady && assessment && rows.length > 0 && !exceptions.length && !documentIssue && candidates.every(row => loaded[row.id] && !failed[row.id]);

    function update(id, patch) {
        setAuthorized(false);
        setRows(old => old.map(row => row.id === id ? {
            ...row, specs: { ...row.specs, ...patch.specs }, review: { ...row.review, ...(row.proges && !patch.review?.checks ? { checks: {} } : {}), ...patch.review },
        } : row));
    }

    async function save(transmit) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            const payload = { expected_revision: revision, position_specs: rows.map(row => row.specs),
                review: { ...(pvc.length ? {document: {version_checked: !!documents.version_checked, counts_checked: !!documents.counts_checked}} : {}), document_resolution: resolution, positions: rows.map(row => row.review) } };
            if (transmit) {
                await api.post(`${prefix}/bureau-transmit`, { ...payload, authorized_and_visuals_checked: authorized });
                await onSaved();
                onClose();
            } else {
                const { data } = await api.post(`${prefix}/bureau-review`, payload);
                setRevision(data.revision);
                await onSaved();
            }
        } catch (err) {
            const detail = err?.response?.data?.detail;
            setError(typeof detail === 'string' ? detail : 'Le contrôle n’a pas pu être enregistré. Vérifiez les valeurs ou rouvrez le dossier.');
        } finally { setBusy(false); }
    }

    const paired = order.bureau_review?.source?.manufacturing_positions || {};
    const operatorPreview = row => {
        const sheet = paired[row.reference];
        if (!sheet || row.source_index == null) return null;
        return { ...row.specs, reference: row.reference, order_reference: order.reference, due_date: order.due_date,
            order_priority: order.priority, operator_sheet: { specs: row.proges ? {...sheet.specs, opening: row.review.opening} : sheet.specs,
                manufacturing: row.proges ? {...sheet.manufacturing, opening_side: row.review.opening, handle_height_mm: row.proges.height} : sheet.manufacturing,
                views: Object.fromEntries(Object.keys(sheet.views).map(part => [part, '/v2/workshop-imports/' +
                    order.source_id + '/manufacturing/' + row.source_index + '/' + part])) } };
    };
    return <div className="fixed inset-0 z-[250] flex items-center justify-center bg-slate-950/70 p-3"><section role="dialog" aria-modal="true" aria-label={`Contrôle bureau ${order.reference}`} className="flex max-h-[95vh] w-full max-w-7xl flex-col overflow-hidden rounded-2xl bg-white text-slate-900">
        <header className="flex items-center justify-between border-b p-4"><div><h2 className="text-xl font-bold">Contrôle bureau · {order.reference}</h2><p className="text-sm">AT-{order.id} · {order.client_name} · Révision {revision}</p></div><button disabled={busy} className="rounded-lg border p-2" onClick={onClose}>Fermer</button></header>
        <div className="grid gap-5 overflow-y-auto p-4 lg:grid-cols-[2fr_3fr]">
            <div className="space-y-3"><WorkshopPrivateDocument sourceId={order.source_id} />
                {!!Object.keys(paired).length && <details><summary>{Object.values(paired)[0]?.layout === 'pvc-proges' ? 'Consulter la fiche de fabrication' : 'Consulter le bon d’atelier'}</summary>
                    <WorkshopPrivateDocument sourceId={order.source_id} workshopTicket />
                </details>}
            </div>
            <fieldset disabled={busy} className="min-w-0 space-y-4">
                {!!pvc.length && <PvcControl rows={pvc} documents={documents} paired={paired} preview={operatorPreview}
                    warnings={order.bureau_review?.source?.warnings || []}
                    changeDocument={(key, value) => { setAuthorized(false); setDocuments(old => ({ ...old, [key]: value })); }} update={update} />}
                <WorkshopTechnicalDocumentsOffice order={order} />
                {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-900">{error}</p>}
                {!assessment && !error && <p role="status">Rapprochement avec le PDF source…</p>}
                {assessment && <>
                    <div className="rounded-xl bg-slate-100 p-4"><strong>{rows.length} positions · {exceptions.length} {pvc.length ? 'anomalie(s)' : 'à compléter'} · {candidates.length} plans proposés</strong></div>
                    {assessment.document_issues.length > 0 && <div className="rounded-lg bg-amber-50 p-3">
                        {assessment.document_issues.map(issue => <p key={issue} className="text-sm">{issue}</p>)}
                        <label className={labelStyle}>Justification du dossier<textarea className={inputStyle} value={resolution} onChange={e => { setResolution(e.target.value); setAuthorized(false); }} /></label>
                    </div>}
                    <section aria-label="Positions à contrôler" className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Points à traiter</h3><button type="button" className="underline" onClick={() => setShowAll(value => !value)}>{showAll ? 'Afficher seulement les exceptions' : 'Afficher toutes les positions'}</button></div>
                        {!showAll && !exceptions.length && pvcReady && <p className="text-sm text-emerald-900">Aucun écart à compléter.</p>}
                        {rows.filter(row => showAll || openPositions[row.id] || exceptions.includes(row)).map(row => <OfficePosition key={row.id} row={row} position={order.positions.find(p => p.id === row.id)} issues={issues(row)} update={patch => update(row.id, patch)} ManualCrop={ManualCrop} operatorPreview={operatorPreview(row)} open={Boolean(openPositions[row.id])} onToggle={(id, open) => setOpenPositions(old => ({ ...old, [id]: open }))} />)}
                    </section>
                    {candidates.length > 0 && <section aria-label="Visuels proposés pour l’atelier">
                        <h3 className="mb-2 font-semibold">Visuels proposés pour l’atelier</h3>
                        <div className="grid gap-3 sm:grid-cols-2">{candidates.map(row => <Candidate key={row.id} row={row} sourceId={order.source_id} changed={id => setLoaded(old => ({ ...old, [id]: true }))} onError={id => { setAuthorized(false); setFailed(old => ({ ...old, [id]: true })); }} />)}</div>
                    </section>}
                </>}
            </fieldset>
        </div>
        <footer className="space-y-2 border-t p-4">
            <label className="flex gap-3 text-sm"><input type="checkbox" disabled={!ready || busy} checked={authorized} onChange={e => setAuthorized(e.target.checked)} />{deferredCount
                ? 'J’autorise la fabrication des positions validées et confirme la confidentialité des visuels et indications techniques à transmettre.'
                : 'J’autorise la fabrication et confirme que les visuels et indications techniques à transmettre ne contiennent aucune information client.'}</label>
            {deferredCount > 0 && <p className="text-sm font-semibold text-amber-900">Positions dont le démarrage restera bloqué : {deferredCount}.</p>}
            <div className="flex flex-wrap gap-3">
                <button disabled={!assessment || busy} className="rounded-lg border px-4 py-3 disabled:opacity-40" onClick={() => save(false)}>Enregistrer le brouillon</button>
                <button disabled={!ready || !authorized || busy} className="rounded-lg bg-blue-700 px-4 py-3 font-bold text-white disabled:opacity-40" onClick={() => save(true)}>Valider et transmettre à l’atelier</button>
            </div>
        </footer>
    </section></div>;
}
