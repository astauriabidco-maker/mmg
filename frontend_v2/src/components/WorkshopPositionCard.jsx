import React, { useEffect, useId, useRef, useState } from 'react';
import api from '../services/api';
import { operationSignals, urgencyClass } from '../utils/workshopSignals';
import { relayOwner, relayStatus, stationLabel } from '../utils/workshopRelay';
import { workshopCodeLabel } from '../utils/workshopCoordination';
import WorkshopAvailablePieces from './WorkshopAvailablePieces';
import WorkshopSignalBadges from './WorkshopSignalBadges';
import WorkshopOperatorPositionSheet from './WorkshopOperatorPositionSheet';
import WorkshopEnrichedOperatorSheet from './WorkshopEnrichedOperatorSheet';
import WorkshopAluManufacturingSheet from './WorkshopAluManufacturingSheet';
import WorkshopPvcProgesSheet from './WorkshopPvcProgesSheet';

export const workshopStatusLabel = status => ({
    AWAITING_VISA: 'En attente de visa', DRAFT: 'À valider au bureau', TO_ASSIGN: 'À répartir', ASSIGNED: 'Affectée',
    PENDING: 'En attente', READY: 'Prête', IN_PROGRESS: 'En cours', PAUSED: 'En pause',
    COMPLETED: 'Terminée', DONE: 'Terminée', BLOCKED: 'Bloquée', ISSUE: 'Incident', CANCELLED: 'Annulée',
}[status] || status || 'État non renseigné');

// Never send the bearer token to an arbitrary URL supplied in a document.
function privateVisualPath(value) {
    const base = new URL(api.defaults.baseURL || '/api', window.location.origin);
    const url = new URL(value.startsWith('/v2/') ? `${base.href.replace(/\/$/, '')}${value}` : value, `${base.href.replace(/\/$/, '')}/`);
    const prefix = base.pathname.replace(/\/$/, '');
    const path = url.pathname.slice(prefix.length);
    if (url.origin !== base.origin || url.username || url.password || !url.pathname.startsWith(`${prefix}/`) || !/^\/v2\/workshop\/positions\/\d+\/visual$/.test(path)) {
        throw new Error('Visuel hors de l’API privée');
    }
    return `${path}${url.search}`;
}


async function loadWorkshopVisual(source, signal) {
    const { data } = await api.get(privateVisualPath(source), { responseType: 'blob', signal });
    if (!/^image\/(png|jpeg|webp|gif|avif|bmp)$/i.test(data.type)) throw new Error('Format de visuel indisponible');
    return data;
}

function OperationDisclosure({operation,position,compact,children}) {
    const [open,setOpen]=useState(!compact||['ISSUE','BLOCKED'].includes(operation.status));
    useEffect(()=>{if(['ISSUE','BLOCKED'].includes(operation.status))setOpen(true);},[operation.status]);
    if(!compact)return <>{children}</>;
    return <details className={compact?'mmg-detail-operation':'mmg-bureau-unfolded'} open={!compact||open} onToggle={event=>setOpen(event.currentTarget.open)}>
        {compact&&<summary><strong>{stationLabel(operation)}</strong><span>{relayOwner(operation)||'Sans opérateur'} · {relayStatus(operation)}</span><span className="grid justify-items-start gap-1">
            <span>{operation.completed_quantity||0} / {operation.quantity??position.quantity} réalisées · {Math.max(0,Number(operation.quantity??position.quantity??0)-Number(operation.completed_quantity||0))} restantes</span>
            <WorkshopAvailablePieces operation={operation} />
        </span>{['ISSUE','BLOCKED'].includes(operation.status)&&<span className="mmg-detail-blocked">{operation.issue_notes||'Blocage à vérifier'}</span>}</summary>}
        {children}
    </details>;
}

export default function WorkshopPositionCard({ position, order, day, children, renderOperation, beforeOperations, showOperations = true, prominent = false, compactOperations = false, visualOnly = false }) {
    const dialog = useRef(null);
    const ManufacturingSheet = position.operator_sheet?.manufacturing?.format === 'pvc-proges' ? WorkshopPvcProgesSheet : WorkshopAluManufacturingSheet;
    const titleId = useId();
    const [zoom, setZoom] = useState(1);
    const [sheetOpen, setSheetOpen] = useState(false);
    function openPositionSheet() {
        dialog.current?.showModal();
        setSheetOpen(true);
    }
    const [visual, setVisual] = useState({ source: null, url: null, failed: false });
    const [retry, setRetry] = useState(0);
    const source = position.visual_url;
    useEffect(() => {
        dialog.current?.close();
        setZoom(1);
        if (!source) return undefined;
        const controller = new AbortController();
        let objectUrl;
        setVisual({ source, url: null, failed: false });
        (async () => {
            try {
                const image = await loadWorkshopVisual(source, controller.signal);
                if (controller.signal.aborted) return;
                objectUrl = URL.createObjectURL(image);
                setVisual({ source, url: objectUrl, failed: false });
            } catch {
                if (!controller.signal.aborted) setVisual({ source, url: null, failed: true });
            }
        })();
        return () => {
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [source, retry]);
    const current = visual.source === source ? visual : {};
    const imageAvailable = current.url && !current.failed;
    const fallback = !source ? 'Aucun plan approuvé pour l’atelier' : current.failed ? 'Visuel indisponible' : 'Chargement du visuel…';
    return (
        <article className={`overflow-hidden rounded-2xl border border-slate-200 bg-white ${visualOnly ? 'operator-position-visual' : ''}`} aria-label={`Position ${position.reference || position.id}`}>
            <div className={prominent ? "grid gap-5 p-5 xl:grid-cols-[minmax(300px,1.5fr)_1fr]" : "grid gap-5 p-5 sm:grid-cols-[180px_1fr]"}>
                <div className="flex min-h-32 items-center justify-center rounded-xl bg-slate-50 p-2 text-center text-sm text-slate-500">
                    {!imageAvailable ? <div className={visualOnly ? 'operator-position-placeholder' : undefined}>
                        <span role={source && !current.failed ? 'status' : undefined}>{fallback}</span>
                        {current.failed && <button type="button" className="block w-full underline" onClick={() => setRetry(value => value + 1)}>Réessayer le visuel</button>}
                        {visualOnly && <button type="button" className="operator-position-spec-trigger" aria-haspopup="dialog"
                            onClick={openPositionSheet}>Voir les caractéristiques</button>}
                    </div> : visualOnly ?
                        <button type="button" className="operator-position-plan-trigger" aria-haspopup="dialog" aria-label="Voir le croquis et les caractéristiques"
                            onClick={openPositionSheet}>
                            <img src={current.url} alt={`Plan de la position ${position.reference || position.id}`} onError={() => setVisual(v => ({ ...v, failed: true }))} />
                            <span>Voir le croquis et les caractéristiques</span>
                        </button> :
                        <div>
                            <img className={prominent ? "max-h-[52vh] min-h-56 w-full object-contain" : "max-h-56 max-w-full object-contain"}
                                src={current.url} alt={`Plan de la position ${position.reference || position.id}`} onError={() => setVisual(v => ({ ...v, failed: true }))} />
                            <button type="button" className="mt-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800"
                                onClick={() => dialog.current.showModal()}>Agrandir le schéma</button>
                        </div>}
                </div>
                {!visualOnly && <div className="min-w-0 space-y-3">
                    <h3 className="font-bold text-slate-900">{position.reference || `Position ${position.id}`}</h3>
                    <dl className="grid grid-cols-2 gap-3 text-sm lg:grid-cols-3">
                        <div><dt className="text-slate-500">Quantité</dt><dd className="font-semibold">{position.quantity ?? 'Non renseignée'}</dd></div>
                        {(position.width != null || position.height != null) && <div><dt className="text-slate-500">Largeur × hauteur (mm)</dt><dd>{position.width ?? '—'} × {position.height ?? '—'}</dd></div>}
                        {[[workshopCodeLabel(position.material), position.material === 'VOLET_ROULANT' ? 'Atelier' : 'Matière'], [position.color, 'Couleur'], [position.system_type, 'Système']].map(([value, label]) => value != null && value !== '' && <div key={label}><dt className="text-slate-500">{label}</dt><dd>{value}</dd></div>)}
                    </dl>
                    {position.bureau_spec && <dl className="space-y-2 text-sm">{Object.entries({ opening: 'Ouverture / point de vue', accessory_preparation: 'Préparation accessoire', instructions: 'Consignes de fabrication' }).map(([key, label]) => position.bureau_spec[key] ? <div key={key}><dt className="font-bold">{label}</dt><dd className="whitespace-pre-wrap">{position.bureau_spec[key]}</dd></div> : null)}</dl>}
                </div>}
            </div>
            {beforeOperations}
            {showOperations && <div className="space-y-3 border-t border-slate-100 p-5">
                {(position.operations || []).length === 0 && <p className="text-sm text-slate-500">Aucune opération définie.</p>}
                {(position.operations || []).map(operation => <OperationDisclosure key={operation.id} operation={operation} position={position} compact={compactOperations}><div className={`rounded-xl border-2 p-4 ${urgencyClass(operationSignals(operation, order, day))}`}>
                    <div className="flex flex-wrap justify-between gap-2 text-sm"><h4 className="font-bold">{operation.station_name || operation.station}</h4><WorkshopSignalBadges signals={operationSignals(operation, order, day)} /></div>
                    <p className="mt-2 text-sm text-slate-600">{operation.completed_quantity ?? 0} / {operation.quantity ?? position.quantity ?? '—'} unités réalisées · {operation.estimated_minutes == null ? 'Estimation non renseignée' : `${operation.estimated_minutes} min estimées`}</p>
                    <div aria-label="Bilan qualité de l’opération" className="my-3 grid grid-cols-3 gap-2 text-center text-sm">
                        <div className="rounded-lg bg-blue-50 p-2 text-blue-900"><strong className="block text-xl">{operation.completed_quantity || 0}</strong>Pièces bonnes</div>
                        <div className="rounded-lg bg-red-50 p-2 text-red-900"><strong className="block text-xl">{operation.scrap_quantity || 0}</strong>Rebuts cumulés</div>
                        <div className="rounded-lg bg-slate-100 p-2 text-slate-800"><strong className="block text-xl">{Math.max(0, Number(operation.quantity ?? position.quantity ?? 0) - Number(operation.completed_quantity || 0))}</strong>Reste à produire</div>
                    </div>
                    {operation.last_scrap && <p className="text-sm text-red-900">Dernier rebut : {operation.last_scrap.reason} · {operation.last_scrap.by}</p>}
                    <p className="text-sm text-slate-500">Temps actif enregistré : {operation.active_seconds == null ? 'non renseigné' : `${Math.floor(Math.max(0, Number(operation.active_seconds)) / 60)} min`}</p>
                    <p className="text-sm text-slate-500">Temps machine autonome : {Math.floor(Math.max(0, Number(operation.machine_seconds || 0)) / 60)} min{operation.machine_running ? ` · lancé par ${operation.machine_operator}` : ''}</p>
                    {operation.participant_usernames?.length > 0 && <p className="text-sm text-slate-600">Participants affectés : {operation.participant_usernames.join(', ')} · Au travail : {operation.active_operators?.map(person => person.username).join(', ') || 'personne'}</p>}
                    {operation.issue_notes && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-red-700">{['ISSUE', 'BLOCKED'].includes(operation.status) ? 'Incident' : 'Notes incident / historique'} : {operation.issue_notes}</p>}
                    {renderOperation ? renderOperation(operation) : <p className="mt-2 text-sm">{operation.assigned_to || 'Sans opérateur'}{operation.team ? ` · ${operation.team}` : ''}</p>}
                </div></OperationDisclosure>)}
            </div>}
            {children}
            {visualOnly ? (position.operator_sheet?.manufacturing ?
                <ManufacturingSheet dialogRef={dialog} position={position} open={sheetOpen}
                    onClose={() => setSheetOpen(false)} loadVisual={loadWorkshopVisual} titleId={titleId} /> :
                position.operator_sheet ?
                <WorkshopEnrichedOperatorSheet dialogRef={dialog} position={position} open={sheetOpen}
                    close={() => setSheetOpen(false)} loadVisual={loadWorkshopVisual} titleId={titleId} /> :
                <WorkshopOperatorPositionSheet key={source} dialogRef={dialog} position={position} visualUrl={imageAvailable ? current.url : null} visualStatus={fallback} loadVisual={loadWorkshopVisual} />) : <dialog ref={dialog} aria-labelledby={titleId} className="h-[90vh] w-[95vw] max-w-none rounded-2xl p-4 backdrop:bg-slate-950/60">
                <div className="flex flex-wrap items-center justify-between gap-3"><h3 id={titleId} className="font-bold">Schéma {position.reference || position.id}</h3><div className="flex items-center gap-3"><label className="text-sm">Zoom <select aria-label="Zoom" className="rounded border p-2" value={zoom} onChange={event => setZoom(Number(event.target.value))}><option value={1}>100 %</option><option value={1.5}>150 %</option><option value={2}>200 %</option><option value={3}>300 %</option></select></label><button type="button" className="rounded-lg border px-4 py-2" onClick={() => dialog.current.close()}>Fermer le schéma</button></div></div>
                <div className="mt-4 h-[calc(100%_-_5rem)] overflow-auto rounded-lg bg-slate-100 p-3" tabIndex={0} aria-label="Zone du schéma défilable">{current.url && <img src={current.url} alt={`Schéma agrandi de la position ${position.reference || position.id}`} style={{ width: `${zoom * 100}%`, maxWidth: 'none' }} />}</div>
            </dialog>}
        </article>
    );
}
