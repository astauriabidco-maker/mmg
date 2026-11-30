import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../services/api';
import WorkshopPrivateDocument from './WorkshopPrivateDocument';

const title = 'Documents techniques';
const queryKey = ['workshop-technical-documents'];
const buttonStyle = 'min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50';
const inputStyle = 'w-full rounded-lg border border-slate-300 bg-white p-2 text-sm';
const officePath = orderId => '/v2/workshop/orders/' + encodeURIComponent(orderId) + '/technical-documents';
const positionPath = positionId => '/v2/workshop/positions/' + encodeURIComponent(positionId) + '/technical-documents';
const filePath = (base, document) => base + '/' + encodeURIComponent(document.id);
const marginFields = { left: 'Gauche', top: 'Haut', right: 'Droite', bottom: 'Bas' };
const emptyPage = page => ({ page, left: 0, top: 0, right: 0, bottom: 0 });

function SourcePages({ source, sourceId, suggestion, pages, onChange, busy }) {
    const [showSource, setShowSource] = useState(false);
    const total = source.data?.page_count;
    const freePage = total && pages.length < Math.min(25, total)
        ? Array.from({ length: total }, (_, index) => index + 1).find(page => !pages.some(item => item.page === page))
        : null;
    return <section aria-label="Pages du PDF source" className="space-y-3 sm:col-span-2">
        {source.isPending && <p role="status" className="text-sm">Lecture du PDF source…</p>}
        {source.isError && <p role="alert" className="text-sm text-red-800">{errorText(source.error)} <button type="button" className="underline" onClick={() => source.refetch()}>Réessayer</button></p>}
        {total && <>
            <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={buttonStyle} onClick={() => setShowSource(open => !open)}>{showSource ? 'Masquer le PDF source' : 'Voir le PDF source'}</button>
                {suggestion && <button type="button" className={buttonStyle} disabled={busy || (!freePage && !pages.some(item => item.page === suggestion.page))} onClick={() => {
                    const { page, left, top, right, bottom } = suggestion;
                    const selected = { page, left, top, right, bottom };
                    onChange(pages.some(item => item.page === page) ? pages.map(item => item.page === page ? selected : item) : [...pages, selected]);
                }}>{suggestion.annex ? 'Reprendre l’annexe détectée' : 'Reprendre le plan détecté'} · page {suggestion.page}</button>}
                <button type="button" className={buttonStyle} disabled={busy || !freePage} onClick={() => onChange([...pages, emptyPage(freePage)])}>Ajouter une page</button>
            </div>
            {showSource && <WorkshopPrivateDocument sourceId={sourceId} />}
            {pages.length > 0 && <p className="text-xs text-slate-600">Les marges indiquent le pourcentage à retirer de chaque bord. Les pages seront diffusées dans l’ordre de la sélection.</p>}
            {pages.map((item, index) => <fieldset key={index} disabled={busy} className="rounded-lg border p-3">
                <legend className="px-1 text-sm font-semibold">Extrait {index + 1}</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {[['page', 'Page'], ...Object.entries(marginFields)].map(([field, label]) =>
                        <label key={field} className="text-xs font-semibold">{label}{field !== 'page' && ' (%)'}
                            <input type="number" className={inputStyle} required min={field === 'page' ? 1 : 0}
                                max={field === 'page' ? total : 95} step={field === 'page' ? 1 : 0.01} value={item[field]}
                                onChange={event => {
                                    const value = event.target.value === '' ? '' : Number(event.target.value);
                                    onChange(pages.map((row, rowIndex) => index === rowIndex ? { ...row, [field]: value } : row));
                                }} />
                        </label>)}
                </div>
                <button type="button" className="mt-2 text-sm text-slate-700 underline" onClick={() => onChange(pages.filter((_, rowIndex) => rowIndex !== index))}>Retirer cet extrait</button>
            </fieldset>)}
        </>}
    </section>;
}

function errorText(error) {
    const detail = error?.response?.data?.detail;
    return typeof detail === 'string' ? detail : 'Action impossible. Vérifiez le fichier ou réessayez.';
}

function PdfPreview({ document, base, onClose, onApprove, busy, approvalError }) {
    const dialog = useRef(null);
    const [url, setUrl] = useState('');
    const [error, setError] = useState('');
    const [checked, setChecked] = useState(false);
    const path = filePath(base, document);
    useEffect(() => {
        dialog.current.showModal();
        const controller = new AbortController();
        let objectUrl;
        api.get(path, { responseType: 'blob', signal: controller.signal }).then(({ data }) => {
            if (controller.signal.aborted) return;
            if (data.type !== 'application/pdf') throw new Error('Format inattendu');
            objectUrl = URL.createObjectURL(data);
            setUrl(objectUrl);
        }).catch(() => {
            if (!controller.signal.aborted) setError('Ce PDF est indisponible ou son accès a été retiré.');
        });
        return () => {
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [path]);
    return <dialog ref={dialog} aria-label={document.title} onCancel={event => {
        event.preventDefault();
        if (!busy) onClose();
    }} className="h-[90vh] w-[min(96vw,1050px)] max-w-none rounded-2xl p-4 backdrop:bg-slate-950/65">
        <div className="flex h-full min-h-0 flex-col gap-3">
            <header className="flex flex-wrap items-start justify-between gap-3">
                <div><h2 className="font-bold">{document.title}</h2><p className="text-sm text-slate-600">Version {document.version}</p></div>
                <button type="button" className={buttonStyle} disabled={busy} onClick={onClose}>Fermer le PDF</button>
            </header>
            {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
            {!url && !error && <p role="status" className="text-sm">Chargement du PDF…</p>}
            {url && <><a className="w-fit text-sm text-blue-800 underline" href={url} target="_blank" rel="noopener noreferrer">Ouvrir dans un onglet</a>
                <iframe title={'PDF ' + document.title} src={url} className="min-h-0 w-full flex-1 rounded-lg border" /></>}
            {onApprove && <footer className="space-y-2 border-t pt-3">
                <label className="flex gap-2 text-sm"><input type="checkbox" checked={checked} disabled={!url || busy} onChange={event => setChecked(event.target.checked)} />
                    Je confirme la version et l’absence de données client dans le titre et toutes les pages du PDF.</label>
                <p className="text-xs text-slate-600">Cette validation remplace la version diffusée du même titre sur ce périmètre.</p>
                {approvalError && <p role="alert" className="text-sm text-red-800">{errorText(approvalError)}</p>}
                <button type="button" className={buttonStyle + ' bg-blue-700 text-white'} disabled={!checked || busy} onClick={onApprove}>Valider pour l’atelier</button>
            </footer>}
        </div>
    </dialog>;
}

export function WorkshopTechnicalDocumentsOffice({ order }) {
    const base = officePath(order.id);
    const cache = useQueryClient();
    const fileInput = useRef(null);
    const [file, setFile] = useState(null);
    const [name, setName] = useState('');
    const [version, setVersion] = useState('1');
    const [scope, setScope] = useState('');
    const [fromSource, setFromSource] = useState(false);
    const [pages, setPages] = useState([]);
    const hasSource = /^[a-f0-9]{64}$/.test(order.source_id || '');
    const source = useQuery({
        queryKey: [...queryKey, 'source', order.id],
        queryFn: async ({ signal }) => (await api.get(officePath(order.id).replace('/technical-documents', '/technical-document-source'), { signal })).data,
        enabled: fromSource,
        staleTime: 30000,
        retry: false,
    });
    const suggestion = source.data?.suggestions?.find(item => item.position_id === Number(scope));
    const selectionValid = pages.length > 0 && new Set(pages.map(item => item.page)).size === pages.length &&
        pages.every(item => Number.isInteger(item.page) && item.page >= 1 && item.page <= source.data?.page_count &&
            Object.keys(marginFields).every(field => typeof item[field] === 'number' && item[field] >= 0 && item[field] <= 95) &&
            item.left + item.right <= 95 && item.top + item.bottom <= 95);

    const [preview, setPreview] = useState(null);
    const refresh = () => cache.invalidateQueries({ queryKey });
    const list = useQuery({
        queryKey: [...queryKey, 'office', order.id],
        queryFn: async ({ signal }) => (await api.get(base, { signal })).data,
        retry: false,
    });
    const upload = useMutation({
        mutationFn: () => {
            if (fromSource) return api.post(base + '/from-source', {
                title: name.trim(), version: version.trim(), position_id: scope ? Number(scope) : null, pages,
            });
            const data = new FormData();
            data.append('file', file);
            data.append('title', name.trim());
            data.append('version', version.trim());
            if (scope) data.append('position_id', scope);
            return api.post(base, data);
        },
        onSuccess: async ({ data }) => {
            setFile(null);
            setName('');
            setVersion('1');
            setPages([]);
            if (fileInput.current) fileInput.current.value = '';
            await refresh();
            if (data.status === 'PENDING') setPreview(data);
        },
    });
    const review = useMutation({
        mutationFn: ({ document, action }) => api.patch(filePath(base, document), {
            action, confirmed_safe: action === 'approve',
        }),
        onSuccess: async () => {
            setPreview(null);
            await refresh();
        },
    });
    const busy = upload.isPending || review.isPending;
    const docs = Array.isArray(list.data) ? list.data : [];
    const cancelled = order.status === 'CANCELLED';
    function scopeLabel(doc) {
        if (doc.position_id == null) return 'Tout le dossier';
        return 'Position ' + (order.positions.find(position => position.id === doc.position_id)?.reference || doc.position_id);
    }
    function statusLabel(doc) {
        if (doc.status === 'WITHDRAWN') return 'Archivée';
        if (doc.status === 'PENDING') return 'À contrôler';
        return order.status === 'DRAFT' ? 'Validée pour la transmission' : 'Disponible à l’atelier';
    }
    function open(doc) {
        review.reset();
        setPreview(doc);
    }
    return <section aria-label={title} className="space-y-3 rounded-xl border bg-white p-4">
        <h3 className="font-semibold">{title}</h3>
        {list.isPending && <p role="status" className="text-sm">Chargement des documents…</p>}
        {list.isError && <p role="alert" className="text-sm text-red-800">Documents indisponibles. <button type="button" className="underline" onClick={() => list.refetch()}>Réessayer</button></p>}
        {docs.length > 0 && <ul className="space-y-2">{docs.map(doc => <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
            <div><p className="font-semibold">{doc.title}</p><p className="text-xs text-slate-600">Version {doc.version} · {scopeLabel(doc)} · {statusLabel(doc)}</p></div>
            <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonStyle} disabled={busy} onClick={() => open(doc)}>{doc.status === 'PENDING' ? 'Contrôler le PDF' : 'Ouvrir le PDF'}</button>
                {doc.status !== 'WITHDRAWN' && <button type="button" className={buttonStyle} disabled={busy} onClick={() => review.mutate({ document: doc, action: 'withdraw' })}>{doc.status === 'APPROVED' ? 'Retirer de l’atelier' : 'Archiver'}</button>}
            </div>
        </li>)}</ul>}
        {!preview && review.isError && <p role="alert" className="text-sm text-red-800">{errorText(review.error)}</p>}
        {!cancelled && hasSource && <button type="button" className={buttonStyle} disabled={busy} onClick={() => {
            upload.reset();
            setFromSource(value => !value);
        }}>{fromSource ? 'Joindre un autre PDF' : 'Créer une fiche depuis le PDF source'}</button>}
        {!cancelled && <form aria-label={fromSource ? 'Créer une fiche depuis le PDF source' : 'Joindre une fiche technique'} className="grid gap-3 border-t pt-3 sm:grid-cols-2" onSubmit={event => {
            event.preventDefault();
            if (!busy && (fromSource ? selectionValid : file) && name.trim() && version.trim()) upload.mutate();
        }}>
            <label className="text-sm font-semibold">Titre technique<input className={inputStyle} required maxLength={120} placeholder="Fiche de coupe" value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
            <label className="text-sm font-semibold">Version<input className={inputStyle} required maxLength={40} value={version} disabled={busy} onChange={event => setVersion(event.target.value)} /></label>
            <label className="text-sm font-semibold">Rattachement<select className={inputStyle} value={scope} disabled={busy} onChange={event => setScope(event.target.value)}>
                <option value="">Tout le dossier</option>
                {order.positions.map(position => <option key={position.id} value={position.id}>Position {position.reference}</option>)}
            </select></label>
            {fromSource && <SourcePages source={source} sourceId={order.source_id} suggestion={suggestion}
                pages={pages} onChange={setPages} busy={busy} />}
            {!fromSource && <label className="text-sm font-semibold">Fiche technique PDF<input className={inputStyle} ref={fileInput} type="file" accept=".pdf,application/pdf" required disabled={busy} onChange={event => setFile(event.target.files[0] || null)} /></label>}
            <p className="text-xs text-slate-600 sm:col-span-2">PDF de 25 pages et 10 Mo maximum. Vérifiez l’aperçu préparé avant de le diffuser.</p>
            {upload.isError && <p role="alert" className="text-sm text-red-800 sm:col-span-2">{errorText(upload.error)}</p>}
            <button className={buttonStyle + ' justify-self-start'} disabled={busy || !(fromSource ? selectionValid : file) || !name.trim() || !version.trim()}>{upload.isPending ? 'Préparation du PDF…' : fromSource ? 'Préparer la fiche' : 'Joindre une fiche technique'}</button>
        </form>}
        {preview && <PdfPreview key={preview.id} document={preview} base={base} onClose={() => setPreview(null)}
            onApprove={!cancelled && preview.status === 'PENDING' ? () => review.mutate({ document: preview, action: 'approve' }) : undefined}
            busy={review.isPending} approvalError={review.error} />}
    </section>;
}

export function WorkshopTechnicalDocumentsDialog({ order, onClose }) {
    const dialog = useRef(null);
    useEffect(() => { dialog.current.showModal(); }, []);
    return <dialog ref={dialog} onCancel={onClose} aria-label={title + ' du dossier'} className="max-h-[90vh] w-[min(95vw,850px)] rounded-2xl p-4 backdrop:bg-slate-950/65">
        <header className="mb-4 flex items-center justify-between gap-3"><h2 className="font-bold">{title} · AT-{order.id}</h2><button type="button" className={buttonStyle} onClick={onClose}>Fermer</button></header>
        <WorkshopTechnicalDocumentsOffice order={order} />
    </dialog>;
}

export function WorkshopTechnicalDocumentsOperator({ positionId, username }) {
    const base = positionPath(positionId);
    const [previewId, setPreviewId] = useState(null);
    const list = useQuery({
        queryKey: [...queryKey, 'position', username, positionId],
        queryFn: async ({ signal }) => (await api.get(base, { signal })).data,
        refetchInterval: 5000,
        retry: false,
    });
    const docs = Array.isArray(list.data) ? list.data : [];
    const preview = !list.isError && docs.find(doc => doc.id === previewId);
    if (!docs.length && !list.isError) return null;
    return <section aria-label={title} className="my-5 space-y-3 rounded-xl border p-4">
        <h3 className="font-bold">{title}</h3>
        {list.isError ? <p role="alert" className="text-sm">Documents indisponibles. <button type="button" className="underline" onClick={() => list.refetch()}>Réessayer</button></p> :
            <ul className="space-y-2">{docs.map(doc => <li key={doc.id}>
                <button type="button" className={buttonStyle + ' text-left'} onClick={() => setPreviewId(doc.id)}>
                    {doc.title} <span className="font-normal">· Version {doc.version} · {doc.position_id == null ? 'Dossier' : 'Position'}</span>
                </button>
            </li>)}</ul>}
        {preview && <PdfPreview key={preview.id} document={preview} base={base} onClose={() => setPreviewId(null)} />}
    </section>;
}
