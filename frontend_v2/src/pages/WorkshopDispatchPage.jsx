import WorkshopSubcontract from '../components/WorkshopSubcontract';
import WorkshopRoute from '../components/WorkshopRoute';
import WorkshopQualitySettings from '../components/WorkshopQualitySettings';
import Supervision from '../components/WorkshopSupervision';
import WorkshopAssignmentGrid from '../components/WorkshopAssignmentGrid';
import WorkshopStationAssignment from '../components/WorkshopStationAssignment';
import WorkshopProductionGoals from '../components/WorkshopProductionGoals';
import WorkshopBoard from '../components/WorkshopBoard';
import { InternalActivitiesManager } from '../components/WorkshopInternalActivities';
import WorkshopOrderAssignment from '../components/WorkshopOrderAssignment';
import WorkshopOrderThumbnail from '../components/WorkshopOrderThumbnail';
import WorkshopCoordination from '../components/WorkshopCoordination';
import WorkshopChiefTaskPicker, { ChiefAssignmentDisclosure } from '../components/WorkshopChiefTaskPicker';
import { positionsForWorkshop, ordersForWorkshop, materialsForOrder, workshopLabel, positionSummary, orderGuidance, assignmentFingerprint, workshopMaterials, workshopCodeLabel, workshopForStations } from '../utils/workshopCoordination';
import WorkshopTechnicalRevision from '../components/WorkshopTechnicalRevision';
import Button from '../components/ui/Button';
import IconButton from '../components/ui/IconButton';
import Input from '../components/ui/Input';
import FormField from '../components/ui/FormField';
import Alert from '../components/ui/Alert';
import { People } from '../components/WorkshopWorkList';
import React, { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Layers, ListTodo, Plus, RefreshCw, Search, X, SlidersHorizontal } from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { userHasAnyRole, userHasPermission, userHasRole } from '../utils/roleNavigation';
import WorkshopAvailablePieces from '../components/WorkshopAvailablePieces';
import WorkshopPositionCard, { workshopStatusLabel } from '../components/WorkshopPositionCard';
import WorkshopSignalBadges from '../components/WorkshopSignalBadges';
import { isClosed, orderSignals, sortByAttention, workshopDay, workshopPriorityLabel } from '../utils/workshopSignals';
import WorkshopImportDialog from '../components/WorkshopImportDialog';
import WorkshopTimerAlerts from '../components/WorkshopTimerAlerts';
import WorkshopOverview from '../components/WorkshopOverview';
import WorkshopPositionAssignment from '../components/WorkshopPositionAssignment';
import WorkshopQuantityAssignment from '../components/WorkshopQuantityAssignment';
import { relayOwner, relayStatus, stationLabel } from '../utils/workshopRelay';
import WorkshopBureauDialog from '../components/WorkshopBureauDialog';
import { WorkshopTechnicalDocumentsDialog, WorkshopTechnicalDocumentsOperator } from '../components/WorkshopTechnicalDocuments';

const inputClass = 'w-full rounded-lg border border-slate-300 bg-white p-2 text-sm disabled:bg-slate-100';
const priorities = [0, 25, 50, 100];

function bureauDebitSignals(order, positions) {
    if (order.status === 'DRAFT' || isClosed(order.status)) return [];
    const debit = positions.flatMap(position => position.operations || [])
        .filter(task => /(?:^|_)DEBIT(?:_|$)/.test(task.station || '') || /^d[ée]bit\b/i.test(task.station_name || ''));
    return debit.length > 0 && debit.every(task => ['DONE', 'COMPLETED'].includes(task.status))
        ? [{ key: 'debit-done', label: 'Débit terminé', tone: 'complete' }]
        : [];
}

function ErrorMessage({ error, showConflictDetail = false }) {
    if (!error) return null;
    const status = error.response?.status;
    const detail = error.response?.data?.detail;
    return <Alert tone="error">{status === 409 && !showConflictDetail ? 'Ce dossier a été modifié au bureau. Rechargez la version actuelle avant de réessayer.' : status === 403 ? 'Vous ne disposez pas du droit nécessaire pour cette action.' : typeof detail === 'string' ? detail : 'Action impossible. Vérifiez la connexion puis réessayez.'}</Alert>;
}

function AssignmentForm({ expectedRevision, scopedDispatch = false, ...props }) {
    const { operation, resources, disabled, onSaved, onDirtyChange } = props;
    const [splitRequested, setSplitRequested] = useState(false);
    const [modeLocked, setModeLocked] = useState(false);
    const drafts = useRef({});
    const split = operation.split_assignment || splitRequested;
    const operators = (resources?.operators || []).filter(operator => (operator.stations || []).includes(operation.station));
    const canSplit = !scopedDispatch && !disabled && operators.length > 1 && Number(operation.quantity) - Number(operation.completed_quantity || 0) > 1;
    const track = mode => (dirty, busy) => {
        drafts.current[mode] = {dirty, busy};
        const choices = Object.values(drafts.current);
        const hasChanges = choices.some(choice => choice.dirty);
        const isSaving = choices.some(choice => choice.busy);
        setModeLocked(hasChanges || isSaving);
        onDirtyChange?.(hasChanges, isSaving);
    };

    return <>
        {!operation.split_assignment && canSplit && <Button variant={split ? 'primary' : 'secondary'} className="mt-3 min-h-12"
            aria-pressed={split} disabled={modeLocked} onClick={() => setSplitRequested(value => !value)}>
            Répartir les pièces entre opérateurs
        </Button>}
        {!operation.split_assignment && <div hidden={split}>
            <SingleAssignmentForm scopedDispatch={scopedDispatch} {...props} onDirtyChange={track('single')} />
        </div>}
        {(canSplit || splitRequested || operation.split_assignment) && <div hidden={!split}>
            <WorkshopQuantityAssignment operation={operation} operators={operators} expectedRevision={expectedRevision}
                disabled={disabled || scopedDispatch} onSaved={onSaved} onDirtyChange={track('split')} />
        </div>}
    </>;
}

function SingleAssignmentForm({ scopedDispatch, operation, resources, disabled, onSaved, currentUsername, onDirtyChange, guided = false }) {
    const [draft, setDraft] = useState(() => ({ assigned_to: operation.assigned_to || '', team: operation.team || '', priority: operation.priority ?? 0, estimated_minutes: operation.estimated_minutes ?? '', autonomous_allowed: Boolean(operation.autonomous_allowed), participant_usernames: operation.participant_usernames || [] }));
    const [dirty, setDirty] = useState(false);
    const [assignmentBase, setAssignmentBase] = useState(null);
    const staleAssignment = dirty && assignmentBase !== assignmentFingerprint(operation);
    useEffect(() => {
        if (!dirty) setDraft({ assigned_to: operation.assigned_to || '', team: operation.team || '', priority: operation.priority ?? 0, estimated_minutes: operation.estimated_minutes ?? '', autonomous_allowed: Boolean(operation.autonomous_allowed), participant_usernames: operation.participant_usernames || [] });
    }, [operation.assigned_to, operation.team, operation.priority, operation.estimated_minutes, operation.autonomous_allowed, operation.participant_usernames, dirty]);
    const operators = (resources?.operators || []).filter(operator => (operator.stations || []).includes(operation.station));
    const eligible = (!draft.assigned_to || operators.some(operator => operator.username === draft.assigned_to)) &&
        (!draft.participant_usernames.length || Boolean(draft.assigned_to)) &&
        draft.participant_usernames.every(name => name !== draft.assigned_to && operators.some(operator => operator.username === name));
    const mutation = useMutation({
        mutationFn: async () => api.patch(`/v2/workshop/tasks/${encodeURIComponent(operation.id)}/assign`, {
            assigned_to: draft.assigned_to || null, team: draft.team.trim() || null,
            participant_usernames: draft.participant_usernames, autonomous_allowed: draft.autonomous_allowed, priority: draft.priority, estimated_minutes: draft.estimated_minutes === '' ? null : Number(draft.estimated_minutes),
        }),
        onSuccess: async () => { await onSaved(); setDirty(false); },
    });
    useEffect(()=>{onDirtyChange?.(dirty,mutation.isPending);},[dirty,mutation.isPending,onDirtyChange]);
    const change = (field, value) => {
        const base=dirty?assignmentBase:assignmentFingerprint(operation);
        const next={...draft,[field]:value,...(field==='assigned_to'&&{participant_usernames:draft.participant_usernames.filter(name=>name!==value)})};
        setAssignmentBase(base);setDraft(next);
        setDirty(assignmentFingerprint({...next,team:next.team.trim(),estimated_minutes:next.estimated_minutes===''?null:Number(next.estimated_minutes)})!==base);
        mutation.reset();
    };
    const advancedFields = <>
            <FormField controlId={`dispatch-assignment-team-${operation.id}`} label="Équipe"><Input value={draft.team} maxLength={120} onChange={e => change('team', e.target.value)} placeholder="Équipe (facultatif)" /></FormField>
            <FormField controlId={`dispatch-assignment-priority-${operation.id}`} label="Priorité opération"><select aria-label="Priorité opération" className={inputClass} value={draft.priority} onChange={e => change('priority', Number(e.target.value))}>{!priorities.includes(draft.priority) && <option value={draft.priority}>{workshopPriorityLabel(draft.priority)}</option>}{priorities.map(value => <option key={value} value={value}>{workshopPriorityLabel(value)}</option>)}</select></FormField>
            <FormField controlId={`dispatch-assignment-estimate-${operation.id}`} label="Estimation totale (min)"><Input type="number"  min="0" step="1" value={draft.estimated_minutes} onChange={e => change('estimated_minutes', e.target.value)} /></FormField>
            <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={draft.autonomous_allowed} onChange={e => change('autonomous_allowed', e.target.checked)} />Autoriser un cycle machine autonome</label>
            <div className="sm:col-span-2 xl:col-span-4"><p className="text-sm font-semibold">Participants au travail en équipe</p><p className="text-xs text-slate-500 mb-2">L’opérateur choisi ci-dessus est responsable des quantités. Chaque participant démarre son propre chronomètre en rejoignant la tâche.</p><div className="flex flex-wrap gap-3">{operators.filter(operator => operator.username !== draft.assigned_to).map(operator => <label key={operator.username} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.participant_usernames.includes(operator.username)} onChange={e => change('participant_usernames', e.target.checked ? [...draft.participant_usernames, operator.username] : draft.participant_usernames.filter(name => name !== operator.username))} />{operator.full_name || operator.username}</label>)}</div>{draft.participant_usernames.filter(name => !operators.some(operator => operator.username === name) || name === draft.assigned_to).map(name => <Button variant="secondary" type="button" key={name}  onClick={() => change('participant_usernames', draft.participant_usernames.filter(item => item !== name))}>Retirer {name} (habilitation à vérifier)</Button>)}</div>
    </>;
    const chosenOperator = operators.find(operator => operator.username === draft.assigned_to);
    return <form className={guided ? 'mmg-chief-single-form mt-3 space-y-3' : 'mt-3 space-y-3'} aria-label={`Affectation ${operation.station_name || operation.station}`} onSubmit={event => { event.preventDefault(); if (!disabled && dirty && !staleAssignment && eligible && !mutation.isPending) mutation.mutate(); }}>
        <fieldset disabled={disabled || staleAssignment || mutation.isPending} className={guided ? 'space-y-3' : 'grid gap-3 sm:grid-cols-2 xl:grid-cols-4'}>
            {scopedDispatch && operators.length > 1 && operators.length <= 7 && <People people={operators.filter(person => person.username !== currentUsername)}
                value={draft.assigned_to} onChange={person => change('assigned_to', person.username)} />}
            <div className={guided ? 'mmg-chief-assignee' : undefined}>{scopedDispatch && operators.length > 1 && operators.length <= 7 && eligible ?
                <Button variant="secondary" disabled={!draft.assigned_to} onClick={() => change('assigned_to','')}>Sans opérateur</Button> :
                <FormField controlId={`dispatch-assignment-operator-${operation.id}`} label="Opérateur autorisé"><select aria-label="Opérateur autorisé" className={inputClass} value={draft.assigned_to} onChange={e => change('assigned_to', e.target.value)}>
                <option value="">Sans opérateur</option>
                {!eligible && <option value={draft.assigned_to} disabled>{draft.assigned_to} (habilitation à vérifier)</option>}
                {operators.map(operator => <option key={operator.username} value={operator.username}>{operator.full_name || operator.username}</option>)}
            </select></FormField>}{currentUsername && operators.some(operator=>operator.username===currentUsername) && <Button variant="quiet" disabled={draft.assigned_to===currentUsername} onClick={()=>change('assigned_to',currentUsername)}>Me l’attribuer</Button>}</div>
            {guided ? <ChiefAssignmentDisclosure label="Options avancées">
                <div className="mt-3 grid gap-3 sm:grid-cols-2">{advancedFields}
                    <p className="text-sm sm:col-span-2">Le cycle autonome est réservé aux opérations qui peuvent se poursuivre sans opérateur.</p>
                </div>
            </ChiefAssignmentDisclosure> : advancedFields}
        </fieldset>
        {!guided && <p className="text-xs text-slate-500">À réserver aux opérations qui peuvent se poursuivre sans présence humaine. Les temps opérateur et machine seront comptés séparément.</p>}
        {guided && !disabled && !operators.length && <p>Aucun opérateur habilité pour ce poste.</p>}
        {guided && dirty && chosenOperator && <p className="mmg-chief-confirm-summary">
            {stationLabel(operation)} → {chosenOperator.full_name || chosenOperator.username}
        </p>}
        {!eligible && <p className="text-sm text-amber-800">Choisissez un opérateur habilité pour ce poste ou retirez l’affectation.</p>}
        <ErrorMessage error={mutation.error} />
        {staleAssignment && <Alert tone="warning">L’affectation a changé depuis vos choix. <Button variant="quiet" onClick={()=>{setDirty(false);setAssignmentBase(null);mutation.reset();}}>Recharger l’affectation</Button></Alert>}
        <div className="flex flex-wrap items-center gap-2">
            <WorkshopAvailablePieces operation={operation} />
            <Button variant={guided ? 'primary' : 'secondary'} type="submit" disabled={disabled || !dirty || staleAssignment || !eligible || mutation.isPending}>{mutation.isPending ? 'Affectation en cours…' : 'Enregistrer l’affectation'}</Button>
            <Button variant="quiet" type="button" disabled={!dirty||mutation.isPending} onClick={()=>{setDirty(false);setAssignmentBase(null);mutation.reset();}}>Annuler mes choix</Button>
        </div>
        {mutation.isSuccess && <span role="status" className="ml-3 text-sm text-emerald-700">Affectation enregistrée</span>}
    </form>;
}

function BureauTechnicalClearance({ position, revision, onSaved }) {
    const inputId = useId();
    const [decision, setDecision] = useState('');
    const clearance = useMutation({
        mutationFn: () => api.post('/v2/workshop/positions/' + position.id + '/technical-clearance', {
            expected_revision: revision, decision: decision.trim(),
        }),
        onSuccess: onSaved,
    });
    return <form className="mt-3 space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4"
        aria-label={'Validation technique ' + position.reference}
        onSubmit={event => { event.preventDefault(); if (!clearance.isPending && decision.trim()) clearance.mutate(); }}>
        <p className="font-semibold">En attente de validation technique du Bureau</p>
        <ul className="list-disc space-y-1 pl-5 text-sm">{position.technical_hold.reasons.map((reason, index) =>
            <li key={index}>{reason}</li>)}</ul>
        <FormField controlId={inputId} label="Décision technique du Bureau">
            <textarea id={inputId} className={inputClass} required maxLength={4000} rows={3}
                value={decision} disabled={clearance.isPending} onChange={event => setDecision(event.target.value)} />
        </FormField>
        <ErrorMessage error={clearance.error} />
        <Button type="submit" disabled={!decision.trim() || clearance.isPending}>Valider la position {position.reference}</Button>
    </form>;
}

function BlockForm({ operation, canBlock, onSaved, onDirtyChange }) {
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState('');
    const [uncertain, setUncertain] = useState(false);
    const request = useRef(null);
    const lock = useRef(false);
    const eligible = ['PENDING', 'PAUSED'].includes(operation.status) && !operation.machine_running && !operation.active_operator;
    const mutation = useMutation({
        mutationFn: payload => api.post(`/v2/workshop/tasks/${encodeURIComponent(operation.id)}/block`, payload),
        onSuccess: async () => { request.current = null; setUncertain(false); setOpen(false); setReason(''); await onSaved(); },
        onError: error => {
            const status = error.response?.status;
            const definitive = status >= 400 && status < 500 && ![408, 429].includes(status);
            setUncertain(!definitive);
            if (definitive) request.current = null;
        },
        onSettled: () => { lock.current = false; },
    });
    useEffect(() => { onDirtyChange?.(Boolean(open && reason), mutation.isPending || uncertain); }, [open, reason, mutation.isPending, uncertain, onDirtyChange]);
    const submit = event => {
        event.preventDefault();
        if (!canBlock || (!eligible && !uncertain) || !reason.trim() || lock.current || mutation.isPending) return;
        if (!request.current) request.current = { reason: reason.trim(), request_id: crypto.randomUUID() };
        lock.current = true;
        mutation.mutate(request.current);
    };
    if (!canBlock || (!eligible && !open)) return null;
    return <div className="mt-3 space-y-3">
        {!open && <Button variant="secondary" type="button" onClick={() => { mutation.reset(); setOpen(true); }}>Bloquer l’opération</Button>}
        {open && <form aria-label={`Blocage chef ${operation.station_name || operation.station}`} className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-3" onSubmit={submit}>
            <p className="text-sm text-red-950">Le blocage empêche le démarrage ou la reprise côté opérateur. Les quantités, affectations et temps enregistrés sont conservés. Une levée motivée par le chef sera nécessaire.</p>
            <FormField controlId={`dispatch-block-reason-${operation.id}`} label="Motif du blocage"><textarea className={inputClass} required maxLength={4000} rows={3} value={reason} disabled={mutation.isPending || uncertain} onChange={event => { setReason(event.target.value); request.current = null; mutation.reset(); }} /></FormField>
            <ErrorMessage error={mutation.error} showConflictDetail />
            {uncertain && <p role="alert">Confirmation non reçue. Réessayez le même blocage avant de quitter cet écran.</p>}
            <div className="flex flex-wrap gap-2"><Button variant="primary" type="submit" disabled={!reason.trim() || mutation.isPending || (!eligible && !uncertain)}>{mutation.isPending ? 'Blocage en cours…' : uncertain ? 'Réessayer le blocage' : 'Confirmer le blocage'}</Button><Button variant="secondary" type="button" disabled={mutation.isPending || uncertain} onClick={() => { setOpen(false); setReason(''); request.current = null; }}>Annuler</Button></div>
        </form>}
    </div>;
}

function UnblockForm({ operation, canUnblock, onSaved, onDirtyChange }) {
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState('');
    const [notice, setNotice] = useState(null);
    const request = useRef(null);
    const blocked = ['ISSUE', 'BLOCKED'].includes(operation.status);
    const mutation = useMutation({
        mutationFn: payload => api.post(`/v2/workshop/tasks/${encodeURIComponent(operation.id)}/unblock`, { reason: payload.reason, request_id: payload.request_id }),
        onSuccess: async (_response, payload) => {
            setNotice({ previous: payload.previous, reason: payload.reason });
            setOpen(false);
            setReason('');
            request.current = null;
            await onSaved();
        },
    });
    useEffect(()=>{onDirtyChange?.(Boolean(open&&reason),mutation.isPending);},[open,reason,mutation.isPending,onDirtyChange]);
    const submit = event => {
        event.preventDefault();
        const trimmed = reason.trim();
        if (!canUnblock || !blocked || !trimmed || mutation.isPending) return;
        // Keep the id for a retry after a lost response, until the reason changes.
        if (!request.current || request.current.reason !== trimmed) request.current = { reason: trimmed, request_id: crypto.randomUUID(), previous: operation.issue_notes || '' };
        mutation.mutate(request.current);
    };
    return <div className="mt-3 space-y-3">
        {notice && <div role="status" className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><p className="font-semibold">Blocage levé. La reprise reste une action opérateur.</p>{notice.previous && <p className="whitespace-pre-wrap break-words">Incident précédent : {notice.previous}</p>}<p className="whitespace-pre-wrap break-words">Motif de levée : {notice.reason}</p></div>}
        {blocked && canUnblock && !open && <Button variant="secondary" type="button" disabled={mutation.isPending} onClick={() => { mutation.reset(); setOpen(true); }}>Lever le blocage</Button>}
        {blocked && canUnblock && open && <form aria-label={`Levée du blocage ${operation.station_name || operation.station}`} className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3" onSubmit={submit}>
            <p className="text-sm text-amber-950">La levée ne démarre pas l’opération. Vérifiez le défaut, les pièces à refaire et leur disponibilité avant d’autoriser la reprise. Le motif documente cette décision.</p>
            <FormField controlId={`dispatch-unblock-reason-${operation.id}`} label="Motif de levée du blocage"><textarea className={inputClass} required maxLength={4000} rows={3} value={reason} disabled={mutation.isPending} onChange={event => { setReason(event.target.value); mutation.reset(); }} /></FormField>
            <ErrorMessage error={mutation.error} />
            <div className="flex flex-wrap gap-2"><Button variant="primary" type="submit" disabled={!reason.trim() || mutation.isPending}>{mutation.isPending ? 'Levée en cours…' : 'Confirmer la levée du blocage'}</Button><Button variant="secondary" type="button" disabled={mutation.isPending} onClick={() => setOpen(false)}>Annuler</Button></div>
        </form>}
    </div>;
}

function TimerReviewForm({ operation, canReview, canAssign, onSaved, onDirtyChange }) {
    const [review, setReview] = useState(null);
    const [reason, setReason] = useState('');
    const request = useRef(null);
    const busy = useRef(false);
    const [uncertain, setUncertain] = useState(false);
    const mutation = useMutation({
        mutationFn: async body => {
            try { return await api.post(`/v2/workshop/tasks/${encodeURIComponent(operation.id)}/timer-stop`, body); }
            finally { busy.current = false; }
        },
        onError: error => {
            const status = error?.response?.status;
            const definitive = status >= 400 && status < 500 && ![408, 429].includes(status);
            setUncertain(!definitive);
            if (definitive) request.current = null;
        },
        onSuccess: async () => {
            request.current = null;
            setUncertain(false);
            setReview(null);
            setReason('');
            await onSaved();
        },
    });
    useEffect(()=>{onDirtyChange?.(Boolean(review&&reason),mutation.isPending||uncertain);},[review,reason,mutation.isPending,uncertain,onDirtyChange]);
    const operatorStart = operation.status === 'IN_PROGRESS' && !operation.machine_running ? operation.started_at : null;
    const reviewAvailable = Boolean(operatorStart || operation.timer_monitors?.length);
    const pause = Boolean(review?.operatorStart);
    const awaitingAssignment = canAssign && mutation.isSuccess && operation.status === 'PAUSED' &&
        operation.assigned_to === mutation.data?.data?.assigned_to;
    const submit = event => {
        event.preventDefault();
        const trimmed = reason.trim();
        if (!trimmed || mutation.isPending || busy.current) return;
        busy.current = true;
        if (!request.current) {
            request.current = { reason: trimmed, request_id: crypto.randomUUID() };
            if (pause) request.current.expected_started_at = review.operatorStart;
        }
        mutation.mutate(request.current);
    };
    return <div>
        <WorkshopTimerAlerts task={operation} />
        {awaitingAssignment && <p role="status" className="my-2 text-sm font-semibold text-emerald-800">Opération en pause. Choisissez le nouvel opérateur dans l’affectation.</p>}
        {canReview && !review && reviewAvailable && <Button variant="secondary" type="button" onClick={() => {
            mutation.reset();
            setReview({ operatorStart, machineRunning: operation.machine_running });
        }}>{operatorStart ? 'Mettre en pause' : 'Vérifier et arrêter le chronomètre'}</Button>}
        {canReview && review && <form aria-label={pause ? 'Mise en pause de l’opération' : 'Arrêt justifié du chronomètre'} onSubmit={submit} className="my-3 space-y-3 rounded-xl border p-3">
            <p className="text-sm">{pause ? 'La pause arrête les chronomètres de tous les opérateurs sur cette opération. Les temps et les quantités restent enregistrés.'
                : review.machineRunning ? 'Vérifiez que la machine est arrêtée avant de clore son chronomètre.'
                : 'Les temps déjà enregistrés et les quantités restent conservés.'}</p>
            <FormField controlId={`dispatch-timerreview-reason-${operation.id}`} label={pause ? 'Motif de la pause' : 'Motif de vérification'}><textarea required maxLength={4000} className={inputClass} value={reason} disabled={mutation.isPending || uncertain} onChange={event => {
                setReason(event.target.value);
                request.current = null;
                mutation.reset();
            }} /></FormField>
            <ErrorMessage error={mutation.error} showConflictDetail />
            <div className="flex flex-wrap gap-2">
                <Button variant="primary" type="submit" disabled={mutation.isPending || !reason.trim()}>{pause ? 'Confirmer la pause' : 'Confirmer l’arrêt justifié'}</Button>
                <Button variant="secondary" type="button" disabled={mutation.isPending || uncertain} onClick={() => {
                    setReview(null);
                    setReason('');
                }}>Annuler</Button>
            </div>
        </form>}
    </div>;
}

function OrderDialog({ order, canEdit, onClose, onSaved }) {
    const dialog = useRef(null);
    // Keep the revision captured when opening; polling must not silently overwrite a bureau edit.
    const [draft, setDraft] = useState({ priority: order.priority ?? 0, due_date: order.due_date?.slice(0, 10) || '', notes: order.notes || '' });
    useEffect(() => { dialog.current.showModal(); }, []);
    const mutation = useMutation({
        mutationFn: () => api.patch(`/v2/workshop/orders/${encodeURIComponent(order.id)}`, { ...draft, due_date: draft.due_date || null, expected_revision: order.revision }),
        onSuccess: async () => { await onSaved(); onClose(); },
    });
    return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!mutation.isPending) onClose(); }} className="w-[min(95vw,640px)] rounded-2xl p-6 shadow-xl backdrop:bg-slate-950/50" aria-labelledby="workshop-order-title">
        <div className="flex justify-between gap-3"><h2 id="workshop-order-title" className="text-xl font-bold">Dossier {order.reference}</h2><IconButton variant="quiet" label="Fermer le dossier" icon={<X />} disabled={mutation.isPending} onClick={onClose} /></div>
        <p className="my-3 text-sm text-slate-500">Notes privées du bureau · Révision {order.revision ?? 'non fournie'}</p>
        {order.client_name && <p className="mb-3 text-sm">Client : {order.client_name}</p>}
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (canEdit && order.revision != null && !mutation.isPending) mutation.mutate(); }}>
            <fieldset disabled={!canEdit || mutation.isPending} className="space-y-4">
                <FormField controlId={`dispatch-order-priority-${order.id}`} label="Priorité dossier"><select aria-label="Priorité dossier" className={inputClass} value={draft.priority} onChange={e => setDraft(v => ({ ...v, priority: Number(e.target.value) }))}>{!priorities.includes(draft.priority) && <option value={draft.priority}>{workshopPriorityLabel(draft.priority)}</option>}{priorities.map(value => <option key={value} value={value}>{workshopPriorityLabel(value)}</option>)}</select></FormField>
                <FormField controlId={`dispatch-order-due-date-${order.id}`} label="Date attendue"><Input type="date"  value={draft.due_date} onChange={e => setDraft(v => ({ ...v, due_date: e.target.value }))} /></FormField>
                <FormField controlId={`dispatch-order-notes-${order.id}`} label="Notes bureau"><textarea aria-label="Notes bureau" className={inputClass} rows={6} value={draft.notes} onChange={e => setDraft(v => ({ ...v, notes: e.target.value }))} /></FormField>
            </fieldset>
            <ErrorMessage error={mutation.error} />
            {order.revision == null && <Alert tone="warning" announcement="assertive">Révision manquante : modification indisponible.</Alert>}
            {mutation.error?.response?.status === 409 && <Button variant="secondary" type="button" onClick={async () => { await onSaved(); onClose(); }}>Recharger la version actuelle</Button>}
            {canEdit && <Button variant="primary" type="submit" disabled={mutation.isPending || order.revision == null || mutation.error?.response?.status === 409}>{mutation.isPending ? 'Enregistrement…' : 'Enregistrer le dossier'}</Button>}
        </form>
    </dialog>;
}

function ChiefAssignmentModes({ single, grouped, order }) {
    const [mode, setMode] = useState('single');
    const panelId = useId();
    const actions = [
        { id: 'single', label: 'Affecter une tâche', Icon: ListTodo, content: single },
        { id: 'grouped', label: 'Affecter plusieurs positions', Icon: Layers, content: grouped },
        { id: 'order', label: 'Affecter par commande', Icon: ClipboardList, content: order },
    ];
    return <div className="mmg-chief-assignment-modes">
        <div className="mmg-chief-assignment-switch" role="group" aria-label="Mode d’affectation">
            {actions.map(({ id, label, Icon }) => <Button key={id}
                variant={mode === id ? 'primary' : 'secondary'} aria-pressed={mode === id}
                aria-controls={panelId + id} onClick={() => setMode(id)}>
                <Icon size={20} aria-hidden="true" />
                <span>{label}</span>
            </Button>)}
        </div>
        {actions.map(({ id, content }) => <div key={id} id={panelId + id} hidden={mode !== id}>{content}</div>)}
    </div>;
}

export default function WorkshopDispatchPage({ scopedWorkshop, onScopedDraftChange, initialTeam = false }) {
    const scopedDispatch = Boolean(scopedWorkshop);
    const { user } = useAuth();
    const client = useQueryClient();
    const canView = scopedDispatch || ['PROD_VIEW', 'SALES_EDIT', 'PROD_EDIT', 'planning:assign'].some(permission => userHasPermission(user, permission));
    const canEdit = !scopedDispatch && userHasPermission(user, 'SALES_EDIT');
    const canAssign = scopedDispatch || userHasPermission(user, 'planning:assign');
    const canViewAtelier = ['PROD_VIEW', 'PROD_EDIT', 'planning:assign'].some(permission => userHasPermission(user, permission));
    const bureauId = canEdit && new URLSearchParams(window.location.search).get('bureauId');
    const fromBureau = bureauId && /^[1-9]\d*$/.test(bureauId);
    const folding = canEdit && canAssign && !fromBureau && new URLSearchParams(window.location.search).get('activite') === 'PLIAGE';
    const assignmentId = canEdit && canAssign && !fromBureau && !folding && new URLSearchParams(window.location.search).get('affecter');
    const fromAssignment = Boolean(assignmentId && /^[1-9]\d*$/.test(assignmentId));
    const [workspace, setWorkspace] = useState(folding || fromAssignment ? 'atelier' : fromBureau ? 'bureau' : null);
    const [materialFilter,setMaterial]=useState(folding ? 'PLIAGE' : 'ALL');
    const [guideRequested, setGuideRequested] = useState(true);
    const [coordinationBusy,setCoordinationBusy]=useState(false);
    const [bureauLayout,setBureauLayout]=useState('liste');
    const [detailed, setDetailed] = useState(fromAssignment);
    const [detailOrderId,setDetailOrderId]=useState(fromAssignment ? Number(assignmentId) : null);
    const [detailGeneration,setDetailGeneration]=useState(0);
    const [detailVisitedPositions,setDetailVisitedPositions]=useState({});
    const detailDrafts=useRef({});
    const [detailDirty,setDetailDirty]=useState(false);
    function trackDetail(key,dirty,busy=false){
        const before=detailDrafts.current[key];
        if(Boolean(before?.dirty)===dirty&&Boolean(before?.busy)===busy)return;
        if(dirty||busy)detailDrafts.current[key]={dirty,busy};else delete detailDrafts.current[key];
        const changed=Object.values(detailDrafts.current).some(value=>value.dirty||value.busy);
        coordinationDirty.current=changed;setDetailDirty(changed);
    }
    function changeDetailFilter(action){
        if(detailed&&!bureauMode&&coordinationDirty.current){
            if(Object.values(detailDrafts.current).some(value=>value.busy)||!window.confirm('Des modifications ne sont pas enregistrées. Changer les filtres et les abandonner ?'))return;
            detailDrafts.current={};coordinationDirty.current=false;setDetailDirty(false);setDetailGeneration(value=>value+1);
        }
        action();
    }
    function toggleDetail(id){
        if(coordinationDirty.current){
            if(Object.values(detailDrafts.current).some(value=>value.busy)||!window.confirm('Des modifications ne sont pas enregistrées. Changer de commande et les abandonner ?'))return;
            detailDrafts.current={};coordinationDirty.current=false;setDetailDirty(false);setDetailGeneration(value=>value+1);
        }
        setDetailOrderId(current=>current===id?null:id);
    }
    const coordinationDirty = useRef(false);
    const bureauMode = canEdit && (workspace === 'bureau' || (workspace !== 'atelier' && !userHasRole(user, 'WORKSHOP_LEAD')));
    const [feedback, setFeedback] = useState('');
    const canUnblock = userHasPermission(user, 'planning:unblock') || userHasPermission(user, 'PROD_EDIT');
    const [search, setSearch] = useState(fromAssignment ? 'AT-' + assignmentId : fromBureau ? 'AT-' + bureauId : '');
    const [status, setStatus] = useState('ALL');
    const [signalFilter, setSignalFilter] = useState('ALL');
    const [selected, setSelected] = useState(null);
    const [importOpen, setImportOpen] = useState(false);
    const [bureauOrder, setBureauOrder] = useState(null);
    const [technicalOrder, setTechnicalOrder] = useState(null);
    const [technicalRevisionOrder, setTechnicalRevisionOrder] = useState(null);
    const ordersKey = ['workshop-orders', bureauMode ? 'bureau' : 'atelier', user?.username, scopedWorkshop];
    const ordersQuery = useQuery({ queryKey: ordersKey, queryFn: async () => (await api.get('/v2/workshop/orders', { params: bureauMode ? { bureau: true } : undefined })).data, enabled: canView, refetchInterval: 5000, retry: 1 });
    const resourcesQuery = useQuery({ queryKey: ['workshop-resources', user?.username, scopedWorkshop], queryFn: async () => (await api.get('/v2/workshop/resources')).data, enabled: canView, refetchInterval: 30000, retry: 1 });
    const isChief = userHasRole(user, 'WORKSHOP_LEAD') && !userHasAnyRole(user, ['ADMIN', 'MANAGER', 'SUPER_ADMIN']);
    const assignedWorkshop = scopedWorkshop || (!bureauMode && isChief ? workshopForStations(user?.stations, resourcesQuery.data?.stations) : null);
    const material = assignedWorkshop || materialFilter;
    const guided = scopedDispatch || (!bureauMode && !detailed && isChief && Boolean(assignedWorkshop || guideRequested));
    const refresh = () => Promise.all([
        client.invalidateQueries({ queryKey: ['workshop-orders'] }),
        client.invalidateQueries({ queryKey: ['workshop-tasks'] }),
        client.invalidateQueries({ queryKey: ['workshop'] }),
    ]);
    const releasedFeedback = 'Dossier transmis au chef d’atelier. Il est maintenant à répartir.';
    const release = useMutation({ mutationFn: id => api.post(`/v2/workshop/orders/${encodeURIComponent(id)}/release`), onSuccess: async () => { await refresh(); if (bureauMode) setFeedback(releasedFeedback); } });
    const bureauSaved = async () => {
        await refresh();
        const updated = client.getQueryData(ordersKey)?.find(order => order.id === bureauOrder?.id);
        if (bureauMode && bureauOrder?.status === 'DRAFT' && updated?.status === 'TO_ASSIGN') setFeedback(releasedFeedback);
    };
    const changeWorkspace = value => { if(coordinationBusy||detailed&&Object.values(detailDrafts.current).some(value=>value.busy))return;if(coordinationDirty.current && !window.confirm('Des modifications ne sont pas enregistrées. Changer d’espace et les abandonner ?'))return; coordinationDirty.current=false;detailDrafts.current={};setDetailDirty(false);setDetailGeneration(current=>current+1); setWorkspace(value); if(isInternalWorkshop(material))setMaterial('ALL'); setFeedback(''); setStatus('ALL'); setSignalFilter('ALL'); setSearch(''); };

    const openBureau = useMutation({
        mutationFn: async ({ order, control, technical, revision }) => ({ control, technical, revision, detail: (await api.get(`/v2/workshop/orders/${order.id}`, { params: { bureau: true } })).data }),
        onSuccess: ({ control, technical, revision, detail }) => {
            if (revision) setTechnicalRevisionOrder(detail);
            else if (technical) setTechnicalOrder(detail);
            else if (control) setBureauOrder(detail);
            else setSelected(detail);
        },
    });
    if (!canView) return <p role="alert" className="p-6 text-slate-700">L’accès aux dossiers atelier nécessite PROD_VIEW ou SALES_EDIT.</p>;
    const receivedOrders = Array.isArray(ordersQuery.data) ? ordersQuery.data : [];
    const orders = bureauMode?receivedOrders:receivedOrders.map(({client_name,...order})=>order);
    const workshopOrders=ordersForWorkshop(orders,material);
    const query = search.trim().toLocaleLowerCase('fr');
    const exactBureau = bureauMode && fromBureau && search === 'AT-' + bureauId;
    const day = workshopDay();
    const signalsFor = order => orderSignals(order, day);
    const filtered = workshopOrders.filter(order => (status === 'ALL' || order.status === status) &&
        (signalFilter === 'ALL' || signalsFor(order).some(signal => signal.key === signalFilter)) &&
        (fromAssignment && search === 'AT-' + assignmentId ? String(order.id) === assignmentId : exactBureau ? String(order.id) === bureauId : !query || [order.reference, order.atelier_reference, order.client_name, order.commercial_reference, ...(order.positions || []).flatMap(position => [position.reference, position.material, workshopCodeLabel(position.material)])].filter(Boolean).join(' ').toLocaleLowerCase('fr').includes(query)));
    const groups = [
        { title: 'À valider au bureau', description: bureauMode ? 'Contrôler les positions, les consignes et les documents avant transmission.' : 'Dossiers reçus, en attente de validation.', items: filtered.filter(order => order.status === 'DRAFT') },
        { title: bureauMode ? 'Transmis au chef d’atelier' : 'À répartir', description: bureauMode ? 'Le chef d’atelier organise les postes et affecte les opérateurs.' : 'Dossiers validés par le bureau.', items: filtered.filter(order => order.status === 'TO_ASSIGN') },
        { title: 'En atelier et historique', description: 'Suivi des dossiers affectés, en cours et terminés.', items: filtered.filter(order => !['DRAFT', 'TO_ASSIGN'].includes(order.status)) },
    ];
    function changeMaterial(value) {
        if (coordinationBusy || Object.values(detailDrafts.current).some(draft => draft.busy)) return;
        if (coordinationDirty.current && !window.confirm('Des modifications ne sont pas enregistrées. Changer d’atelier et les abandonner ?')) return;
        coordinationDirty.current = false;
        detailDrafts.current = {};
        setDetailDirty(false);
        setDetailGeneration(current => current + 1);
        setMaterial(value);
    }
    function isInternalWorkshop(value) {
        return value === 'AUTRES' || value === 'PLIAGE';
    }
    const showPliage = resourcesQuery.data?.stations?.some(station => station.code === 'PLIAGE_COUPE');
    const workshopChoices = [['ALL','Tous les ateliers'], ...workshopMaterials.map(({code})=>[code,'Atelier '+workshopCodeLabel(code)]),
        ...(!bureauMode && canAssign && showPliage ? [['PLIAGE','Atelier PLIAGE']] : []),
        ...(!bureauMode && canAssign ? [['AUTRES','Atelier AUTRES']] : [])];
    const materialControls = assignedWorkshop ? null : guided ? <label className="mmg-chief-workshop-choice">
        <span>Atelier</span>
        <select value={material} onChange={event => changeMaterial(event.target.value)}>
            {workshopChoices.map(([value,label]) => <option key={value} value={value}>{label}</option>)}
        </select>
    </label> : <div className="mmg-workshop-controls" role="group" aria-label="Atelier de destination">
        {workshopChoices.map(([value,label]) => <Button key={value} variant={material===value?'primary':'secondary'}
            aria-label={isInternalWorkshop(value)?label:label+' ('+ordersForWorkshop(orders,value).length+')'}
            aria-pressed={material===value} onClick={()=>changeMaterial(value)}>
            {value==='ALL'?'Tous':workshopCodeLabel(value)}{!isInternalWorkshop(value) && ' ('+ordersForWorkshop(orders,value).length+')'}
        </Button>)}
    </div>;
    const sync = !bureauMode && !detailed && <details className="mmg-chief-sync"><summary>Actualisation automatique</summary><div className="flex flex-wrap gap-3 text-xs text-slate-500" aria-live="polite"><span>{orders.length} dossier(s) reçu(s)</span><span>Actualisation automatique : 5 s</span><span>{ordersQuery.isFetching ? 'Synchronisation…' : ordersQuery.dataUpdatedAt ? `Dernière réception : ${new Date(ordersQuery.dataUpdatedAt).toLocaleTimeString('fr-FR')}` : 'En attente de réception'}</span>{!bureauMode && !canAssign && <span>Répartition en lecture seule</span>}</div></details>;
    const headerActions=<div className="mmg-workshop-header-actions flex flex-wrap gap-2">{!scopedDispatch && !bureauMode && <Button variant="secondary" aria-pressed={detailed} onClick={()=>{if(coordinationBusy||detailed&&Object.values(detailDrafts.current).some(value=>value.busy))return;if(coordinationDirty.current && !window.confirm('Des modifications ne sont pas enregistrées. Changer de vue et les abandonner ?'))return;coordinationDirty.current=false;detailDrafts.current={};setDetailDirty(false);setDetailed(value=>!value);}}>{detailed ? 'Revenir à Mon atelier' : 'Vue détaillée'}</Button>}<Button variant="secondary" className="flex items-center gap-2" onClick={() => { ordersQuery.refetch(); void client.invalidateQueries({ queryKey: ['workshop', 'production-goals'] }); if (!bureauMode) resourcesQuery.refetch(); }} disabled={ordersQuery.isFetching}><RefreshCw size={16} />Actualiser</Button>{bureauMode && <WorkshopQualitySettings/>}{canEdit && <Button variant="primary" className="flex items-center gap-2" onClick={() => { setFeedback(''); setImportOpen(true); }}><Plus size={16} />Importer un PDF</Button>}</div>;
    const guideToggle = !bureauMode && isChief && !assignedWorkshop && !detailed && <Button
        variant={guideRequested ? 'secondary' : 'primary'} onClick={() => {
            if (coordinationBusy || (coordinationDirty.current && !window.confirm('Des modifications ne sont pas enregistrées. Changer de vue et les abandonner ?'))) return;
            coordinationDirty.current = false;
            setGuideRequested(value => !value);
        }}>{guided ? 'Vue classique' : 'Vue simplifiée'}</Button>;
    const workspaceControls=canEdit && canViewAtelier && <div role="group" aria-label="Espace de travail" className="flex flex-wrap gap-2">
            <Button variant={bureauMode ? 'primary' : 'secondary'} aria-pressed={bureauMode} onClick={() => changeWorkspace('bureau')}>Préparation bureau</Button>
            <Button variant={!bureauMode ? 'primary' : 'secondary'} aria-pressed={!bureauMode} onClick={() => changeWorkspace('atelier')}>Répartition atelier</Button>
        </div>;
    if (!bureauMode && canAssign && isInternalWorkshop(material)) return <section aria-label={'Atelier ' + material}
        className="mmg-chief-workspace space-y-4 rounded-xl bg-slate-50 p-4 md:p-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-2xl font-bold">Mon atelier · {material}</h2>
            {materialControls}
            {workspaceControls}
        </header>
        <InternalActivitiesManager key={material} user={user} workshop={material} />
    </section>;
    return <section aria-labelledby="workshop-dispatch-title" data-mmg-office={bureauMode ? "preparation" : undefined} className={`min-w-0 space-y-6 bg-slate-50 p-4 text-slate-900 md:p-6 xl:p-8 ${!bureauMode?'mmg-chief-workspace':''} ${!bureauMode&&detailed?'mmg-detail-workspace':''} ${guided ? 'mmg-chief-guided' : ''}`}>
        {!scopedDispatch && <header className="flex flex-wrap items-start justify-between gap-4">
            <div><h2 id="workshop-dispatch-title" className="text-2xl font-bold">{bureauMode ? 'Préparation bureau' : detailed ? 'Répartition des commandes' : material !== 'ALL' && guided ? `Mon atelier · ${workshopCodeLabel(material)}` : 'Mon atelier'}</h2>{(bureauMode||detailed)&&<p className="mt-2 text-sm text-slate-600">{bureauMode ? 'Importer le devis, contrôler le dossier et le transmettre au chef d’atelier.' : detailed ? 'Du dossier validé aux postes de fabrication.' : 'Recevoir les commandes, répartir le travail et coordonner les équipes.'}</p>}</div>
        {materialControls}
            {headerActions}
            {!bureauMode&&!detailed&&<MobileWorkshopOptions>{!guided && materialControls}{headerActions}{workspaceControls}</MobileWorkshopOptions>}
        </header>}
        {material === 'PVC' && resourcesQuery.data?.pvc_responsibles?.length > 0 &&
            <p className="text-sm font-bold text-slate-800">Responsable PVC : {resourcesQuery.data.pvc_responsibles.join(', ')}</p>}
        {!guided&&material!=='ALL'&&<p className="text-sm text-slate-600">Positions {workshopCodeLabel(material)} uniquement. Les commandes mixtes conservent leur référence commune ; le périmètre d’affectation est choisi séparément.</p>}
        {bureauMode&&<div className="mmg-workshop-controls" role="group" aria-label="Affichage bureau"><Button variant={bureauLayout==='liste'?'primary':'secondary'} aria-pressed={bureauLayout==='liste'} onClick={()=>setBureauLayout('liste')}>Liste</Button><Button variant={bureauLayout==='kanban'?'primary':'secondary'} aria-pressed={bureauLayout==='kanban'} onClick={()=>setBureauLayout('kanban')}>Kanban</Button></div>}
        {workspaceControls}
        {!scopedDispatch && (guided ? <details className="mmg-chief-secondary mmg-chief-goals"><summary>Objectifs de production</summary>
            <WorkshopProductionGoals orders={workshopOrders} compact />
        </details> : <WorkshopProductionGoals bureau={bureauMode && canEdit} orders={orders} compact={!bureauMode&&!detailed} />)}
        {bureauMode && <section aria-label="Parcours bureau" className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 text-sm">
            <ol className="flex flex-wrap gap-x-6 gap-y-2"><li>1. Importer le devis</li><li>2. Contrôler le dossier technique</li><li>3. Transmettre au chef d’atelier</li></ol>
            <p className="text-slate-600">La répartition des opérateurs et des postes est réalisée ensuite par le chef d’atelier.</p>
        </section>}
        {bureauMode && feedback && <Alert tone="success">{feedback} <Button variant="quiet" onClick={() => setStatus(feedback === releasedFeedback ? 'TO_ASSIGN' : 'DRAFT')}>{feedback === releasedFeedback ? 'Voir les dossiers transmis' : 'Voir les dossiers au contrôle'}</Button></Alert>}
        {(bureauMode||detailed)&&<div className="flex flex-wrap gap-3 text-xs text-slate-500" aria-live="polite"><span>{orders.length} dossier(s) reçu(s)</span><span>Actualisation automatique : 5 s</span><span>{ordersQuery.isFetching ? 'Synchronisation…' : ordersQuery.dataUpdatedAt ? `Dernière réception : ${new Date(ordersQuery.dataUpdatedAt).toLocaleTimeString('fr-FR')}` : 'En attente de réception'}</span>{!bureauMode && !canAssign && <span>Répartition en lecture seule</span>}</div>}
        <ErrorMessage error={ordersQuery.error} />
        {ordersQuery.isError && <Button variant="secondary"  onClick={() => ordersQuery.refetch()}>Réessayer les commandes</Button>}
        {!bureauMode && resourcesQuery.isPending && <p role="status" className="text-sm text-slate-500">Chargement des postes et des opérateurs habilités…</p>}
        {!bureauMode && resourcesQuery.isError && <div className="space-y-2"><Alert tone="warning" announcement="assertive">Ressources indisponibles : les affectations sont suspendues.</Alert><Button variant="secondary"  onClick={() => resourcesQuery.refetch()}>Réessayer les ressources</Button></div>}
        {(bureauMode || detailed) && <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 lg:grid-cols-[1fr_200px_230px]">
            <FormField controlId="dispatch-filter-search" label={<span className="mb-1 flex items-center gap-2"><Search size={16} />Rechercher</span>}><Input type="search"  value={search} onChange={event => {const value=event.target.value;changeDetailFilter(()=>setSearch(value));}} placeholder={bureauMode?"Client, référence du devis, position…":"Référence du devis, identifiant, position…"} /></FormField>
            <FormField controlId="dispatch-filter-status" label="État"><select aria-label="État" className={`${inputClass} mt-1`} value={status} onChange={event => {const value=event.target.value;changeDetailFilter(()=>setStatus(value));}}><option value="ALL">Tous les états</option>{[...new Set(['DRAFT', 'TO_ASSIGN', ...orders.map(order => order.status)])].filter(Boolean).map(value => <option key={value} value={value}>{bureauMode && value === 'TO_ASSIGN' ? 'Transmis au chef d’atelier' : workshopStatusLabel(value)}</option>)}</select></FormField>
            <FormField controlId="dispatch-filter-signal" label="Signal atelier"><select className={`${inputClass} mt-1`} value={signalFilter} onChange={event => {const value=event.target.value;changeDetailFilter(()=>setSignalFilter(value));}}>
                <option value="ALL">Tous les signaux</option><option value="late">En retard</option><option value="risk">Risque de retard</option><option value="blocked">Avec un blocage</option><option value="overrun">Estimation dépassée</option><option value="today">À échéance aujourd’hui</option><option value="priority">Prioritaires</option><option value="done">Terminées</option>
            </select></FormField>
        </div>}
        {!bureauMode && !detailed && <WorkshopCoordination initialTeam={initialTeam} key={material + (guided ? '-guide' : '')} material={material} guided={guided} hidePersonalTasks={scopedDispatch}
            renderToolbar={scopedDispatch ? navigation => (
                <header className="mmg-supervisor-toolbar">
                    <h2 id="workshop-dispatch-title">Mon atelier · {workshopCodeLabel(material)}</h2>
                    {navigation}
                    {sync}
                    {headerActions}
                </header>
            ) : undefined}
            viewToggle={guideToggle} orders={workshopOrders} resources={resourcesQuery.data} user={user} canAssign={canAssign} stale={ordersQuery.isError} loading={ordersQuery.isPending} resourcesPending={resourcesQuery.isPending} onDirtyChange={(value,busy=false)=>{
        coordinationDirty.current=value;setCoordinationBusy(busy);
        if (onScopedDraftChange) onScopedDraftChange(previous => previous.dirty === value && previous.busy === busy ? previous : { dirty: value, busy });
    }} renderDetails={(order, trackDirty, targetPositionId, inspect)=>{
            const positions = positionsForWorkshop(order, material);
            const supervisor = (canAssign||canEdit) && <><WorkshopSubcontract orderId={order.id} workshop={scopedDispatch ? material : undefined} onChange={refresh}/><Supervision order={order} user={user} bureau={bureauMode}
                operators={resourcesQuery.data?.operators} onSaved={refresh} autoOpen={inspect} disabled={ordersQuery.isError}/></>;
            const canOrganize = canAssign && ['TO_ASSIGN', 'ASSIGNED', 'IN_PROGRESS'].includes(order.status);
            const unavailable = ordersQuery.isError || resourcesQuery.isPending || resourcesQuery.isError;
            const operators = resourcesQuery.data?.operators || [];
            const stationAssignment = canOrganize && <WorkshopStationAssignment guided={guided}
                order={guided ? {...order, positions} : order} operators={operators} disabled={unavailable}
                onSaved={refresh} onDirtyChange={(dirty,busy)=>trackDirty('station-lot-'+order.id,dirty,busy)} />;
            const orderAssignment = canOrganize && <WorkshopOrderAssignment guided={guided} order={order} materialScope={guided ? material : 'ALL'}
                operators={operators} disabled={unavailable} onSaved={refresh}
                onDirtyChange={(dirty,busy)=>trackDirty('order-'+order.id,dirty,busy)} />;
            const renderTechnical = (position, children) => (
                <WorkshopPositionCard position={position} order={order} day={day} showOperations={false}>
                    {!scopedDispatch && order.status !== 'DRAFT' && <WorkshopTechnicalDocumentsOperator positionId={position.id} username={user?.username} />}
                    {canOrganize && <WorkshopPositionAssignment position={position} revision={order.revision} operators={operators}
                        disabled={unavailable} onDirtyChange={(dirty,busy)=>trackDirty('position-'+position.id,dirty,busy)} onSaved={refresh} />}
                    {children}
                </WorkshopPositionCard>
            );
            const renderTask = (operation, trackEditor) => {
                const completed = ['IN_PROGRESS','COMPLETED','DONE','CANCELLED'].includes(operation.status);
                const assignment = <AssignmentForm guided={guided} scopedDispatch={scopedDispatch} operation={operation} expectedRevision={order.revision} resources={resourcesQuery.data} currentUsername={user?.username}
                    onDirtyChange={(dirty,busy)=>typeof trackEditor==='function' ? trackEditor({dirty,busy}) : trackDirty('assignment-'+operation.id,dirty,busy)}
                    disabled={!canOrganize || unavailable || completed} onSaved={refresh} />;
                if (operation.technical_hold) return <>
                    <Alert tone="warning"><strong>En attente de validation technique du Bureau</strong>
                        <p>{operation.technical_hold.reasons.join(' · ')}</p>
                    </Alert>
                    {assignment}
                </>;
                if (scopedDispatch) return assignment;
                const management = <>
                    <TimerReviewForm operation={operation} canReview={canAssign || userHasPermission(user,'PROD_EDIT')} canAssign={canAssign}
                        onDirtyChange={(dirty,busy)=>trackDirty('timer-'+operation.id,dirty,busy)} onSaved={refresh} />
                    <BlockForm operation={operation} canBlock={canUnblock} onDirtyChange={(dirty,busy)=>trackDirty('block-'+operation.id,dirty,busy)} onSaved={refresh} />
                    <UnblockForm operation={operation} canUnblock={canUnblock} onDirtyChange={(dirty,busy)=>trackDirty('unblock-'+operation.id,dirty,busy)} onSaved={refresh} />
                    {operation.issue_notes && <p className="whitespace-pre-wrap break-words text-sm text-red-800">Incident / historique : {operation.issue_notes}</p>}
                </>;
                if (!guided) return <>{assignment}{management}</>;
                const blocked = ['ISSUE','BLOCKED'].includes(operation.status);
                return <>
                    {assignment}
                    <ChiefAssignmentDisclosure label={blocked ? 'Traiter le blocage' : 'Suivi et blocage'} defaultOpen={blocked}>
                        {management}
                    </ChiefAssignmentDisclosure>
                </>;
            };
            if (guided && scopedDispatch && ['PVC','ALU','ACIER','VOLET_ROULANT'].includes(material) && (canOrganize || order.status==='AWAITING_VISA' || order.visa?.approved) && positions.some(p => p.operations?.length)) {
                return <WorkshopAssignmentGrid order={order} positions={positions} firstPositionId={targetPositionId}
                    material={material} operators={operators} username={user?.username} user={user} inspect={inspect} disabled={unavailable}
                    onSaved={refresh} onDraft={(dirty,busy)=>trackDirty('grid-'+order.id,dirty,busy)}
                    renderPosition={position=><WorkshopPositionCard position={position} order={order} day={day} showOperations={false}/>}
                    renderTask={renderTask}/>;
            }
            if (guided) {
                const picker = <WorkshopChiefTaskPicker positions={positions} firstPositionId={targetPositionId}
                    operators={operators} renderTask={renderTask} renderPosition={renderTechnical} />;
                const waiting = positions.filter(position => position.technical_hold);
                return <>
                    <WorkshopRoute positions={positions}/>{supervisor}
                    {waiting.length > 0 && <div className="ws-await"><Alert tone="warning">
                        En attente de validation technique du Bureau · {waiting.map(position => position.reference).join(', ')}
                    </Alert></div>}
                    {canOrganize ? <ChiefAssignmentModes single={picker} grouped={stationAssignment} order={orderAssignment} /> : picker}
                </>;
            }
            return <div><WorkshopRoute positions={positions}/>{supervisor}{stationAssignment}{orderAssignment}{positions.map(position =>
                <details key={position.id} name={`coordination-position-${order.id}`}
                    open={position.id === targetPositionId || undefined} className="mmg-coordination-position">
                    <summary>Position {position.reference} · {position.quantity} unité(s) · {position.width ?? '—'} × {position.height ?? '—'} mm</summary>
                    {renderTechnical(position, <div className="p-4">{(position.operations || []).map(operation =>
                        <details key={operation.id} open={['ISSUE','BLOCKED'].includes(operation.status)||undefined} className="mmg-coordination-operation">
                            <summary>{stationLabel(operation)} · {relayStatus(operation)}<span>{relayOwner(operation) || 'Sans opérateur'} · {operation.completed_quantity || 0} / {operation.quantity ?? position.quantity} réalisées · {Math.max(0,(operation.quantity ?? position.quantity)-(operation.completed_quantity || 0))} restantes</span><WorkshopAvailablePieces operation={operation} /></summary>
                            {renderTask(operation)}
                        </details>
                    )}</div>)}
                </details>
            )}</div>;
        }} />}
        {!scopedDispatch && sync}
        {ordersQuery.isPending && <p role="status" className="p-8 text-center">Chargement des commandes atelier…</p>}
        {(bureauMode || detailed) && !ordersQuery.isPending && !ordersQuery.isError && filtered.length === 0 && <p role="status" className="rounded-2xl bg-white p-8 text-center text-slate-500">{orders.length ? 'Aucun dossier ne correspond aux filtres.' : 'Aucune commande atelier reçue pour le moment.'}</p>}
        {((bureauMode&&bureauLayout==='liste') || detailed) && (bureauMode?groups:[groups[1],groups[2],groups[0]].filter(group=>group.items.length)).map(group => <section key={group.title} aria-label={group.title} className="space-y-4">
            <div><h2 className="text-xl font-bold">{group.title} <span className="text-sm text-slate-500">({group.items.length})</span></h2><p className="text-sm text-slate-500">{group.description}</p></div>
            {sortByAttention(group.items, signalsFor, day).map(order => <details key={order.id+'-'+detailGeneration} className={bureauMode?'mmg-bureau-unfolded':'mmg-detail-order'} open={bureauMode||detailOrderId===order.id}>{bureauMode?<summary hidden aria-hidden="true"/>:<summary onClick={event=>{event.preventDefault();toggleDetail(order.id);}}><span className="mmg-detail-order-identity"><strong>{bureauMode?order.client_name||order.reference:workshopLabel(order)}</strong>{(bureauMode&&order.client_name||order.commercial_reference&&order.commercial_reference!==order.reference)&&<span>{[order.commercial_reference,order.reference].filter(Boolean).join(' · ')}</span>}</span><span>{order.positions?.length||0} position(s) · {positionSummary(order).quantity} unité(s)</span><span className={orderGuidance(order).kind==='blocked'?'mmg-detail-blocked':''}>{orderGuidance(order).label}</span></summary>}{(bureauMode||detailOrderId===order.id)&&<article id={`workshop-order-${order.id}`} key={order.id} aria-label={`Commande ${order.reference}`} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:p-6">
                <div className="flex flex-wrap justify-between gap-4"><div><h3 className="text-lg font-bold">{bureauMode?order.reference:workshopLabel(order)}</h3>{!bureauMode&&order.commercial_reference&&order.commercial_reference!==order.reference&&<p className="text-sm text-slate-600">{[order.commercial_reference,order.reference].filter(Boolean).join(' · ')}</p>}{bureauMode && <p className="mt-1 text-sm text-slate-600">{order.client_name || 'Client à renseigner au contrôle bureau'}{order.atelier_reference ? ` · ${order.atelier_reference}` : ''}</p>}<div className="mt-2 flex flex-wrap gap-2 text-xs"><WorkshopSignalBadges signals={bureauMode ? [...signalsFor(order), ...bureauDebitSignals(order, positionsForWorkshop(order, material))] : signalsFor(order)} /><span className="px-1 py-1">Date attendue : {order.due_date?.slice(0, 10) || 'Non renseignée'}</span></div></div>
                    <div className="flex flex-wrap items-start gap-2">
                        {(canEdit||canAssign)&&<Supervision order={order} user={user} bureau={bureauMode}
                          operators={resourcesQuery.data?.operators} onSaved={refresh} disabled={ordersQuery.isError}/>}
                        {canEdit && order.status === 'TO_ASSIGN' && <Button variant="secondary" disabled={openBureau.isPending} onClick={() => openBureau.mutate({ order, revision: true })}>Révision technique</Button>}{canEdit && <Button variant="secondary"  disabled={openBureau.isPending} onClick={() => openBureau.mutate({ order, control: false })}>Notes bureau et révision</Button>}{canEdit && (order.status !== 'DRAFT' || !order.bureau_control_required) && <Button variant="secondary"  disabled={openBureau.isPending} onClick={() => openBureau.mutate({ order, technical: true })}>Documents techniques</Button>}{order.status !== 'DRAFT' && canEdit && order.has_source_visuals && <Button variant="secondary"  disabled={openBureau.isPending} onClick={() => openBureau.mutate({ order, control: true })}>Contrôler les visuels atelier</Button>}{order.status === 'DRAFT' && (canEdit || (!order.bureau_control_required && userHasPermission(user, 'PROD_EDIT'))) && <Button variant="secondary"  disabled={release.isPending || openBureau.isPending || !order.positions?.length} onClick={() => order.bureau_control_required ? openBureau.mutate({ order, control: true }) : release.mutate(order.id)}>{release.isPending && release.variables === order.id ? 'Validation…' : order.bureau_control_required ? order.bureau_blocker_count != null ? 'Contrôle bureau' : `Contrôle bureau (${order.bureau_blockers?.length ?? 0} blocage(s))` : bureauMode ? 'Transmettre au chef d’atelier' : 'Valider et mettre à répartir'}</Button>}</div>
                </div>
                {canEdit && order.status === 'DRAFT' && order.technical_revision && <Alert tone="warning">Révision technique à contrôler · {order.technical_revision.reason} · Par {order.technical_revision.by}. Aucune nouvelle autorisation de fabrication.</Alert>}
                {release.variables === order.id && <div className="mt-3"><ErrorMessage error={release.error} /></div>}
                {openBureau.variables?.order.id === order.id && <ErrorMessage error={openBureau.error} />}
                <WorkshopRoute positions={order.positions}/>{!bureauMode&&canAssign&&['TO_ASSIGN','ASSIGNED','IN_PROGRESS'].includes(order.status)&&<WorkshopStationAssignment order={order} operators={resourcesQuery.data?.operators||[]} disabled={ordersQuery.isError||resourcesQuery.isPending||resourcesQuery.isError} onSaved={refresh} onDirtyChange={(dirty,busy)=>trackDetail('station-lot-'+order.id,dirty,busy)}/>}
                {!bureauMode&&canAssign&&['TO_ASSIGN','ASSIGNED','IN_PROGRESS'].includes(order.status)&&<WorkshopOrderAssignment order={order} operators={resourcesQuery.data?.operators||[]} disabled={ordersQuery.isError||resourcesQuery.isPending||resourcesQuery.isError} onSaved={refresh} onDirtyChange={(dirty,busy)=>trackDetail('order-'+order.id,dirty,busy)}/>}
                {material!=='ALL'&&<p className="text-sm text-slate-600">{positionsForWorkshop(order,material).length} positions {workshopCodeLabel(material)} sur {order.positions?.length||0} au total · {materialsForOrder(order).map(workshopCodeLabel).join(' + ')}</p>}
                <div className={bureauMode?"mt-4 grid items-start gap-4 2xl:grid-cols-2":"mmg-detail-positions"}>{!bureauMode&&detailDirty&&detailOrderId===order.id&&<p role="status">Des choix ne sont pas encore enregistrés.</p>}{positionsForWorkshop(order,material).map(position => <details key={position.id} className={bureauMode?"mmg-bureau-unfolded":"mmg-detail-position"} open={bureauMode||undefined} onToggle={event=>{if(event.target===event.currentTarget&&event.currentTarget.open)setDetailVisitedPositions(current=>current[position.id]?current:{...current,[position.id]:true});}}>{bureauMode?<summary hidden aria-hidden="true"/>:<summary><WorkshopOrderThumbnail position={position}/><span><strong>Position {position.reference}</strong><span>{position.quantity} unité(s){position.width!=null||position.height!=null?' · '+(position.width??'—')+' × '+(position.height??'—')+' mm':''}{position.material?' · '+workshopCodeLabel(position.material):''}</span></span><span>{positionSummary({positions:[position]}).assigned} / {positionSummary({positions:[position]}).open} postes ouverts attribués{positionSummary({positions:[position]}).blocked>0?' · Blocage à traiter':''}</span></summary>}{(bureauMode||detailVisitedPositions[position.id])&&<WorkshopPositionCard key={position.id} position={position} order={order} day={day} showOperations={!bureauMode} compactOperations={!bureauMode}
                    beforeOperations={!bureauMode && canAssign && ['TO_ASSIGN', 'ASSIGNED', 'IN_PROGRESS'].includes(order.status) && <WorkshopPositionAssignment
                        position={position} revision={order.revision} operators={resourcesQuery.data?.operators || []}
                        disabled={ordersQuery.isError || resourcesQuery.isPending || resourcesQuery.isError} onDirtyChange={(dirty,busy)=>trackDetail('position-'+position.id,dirty,busy)} onSaved={refresh} />}
                    renderOperation={operation => <>
                    <TimerReviewForm operation={operation} canReview={canAssign || userHasPermission(user, 'PROD_EDIT')} canAssign={canAssign} onDirtyChange={(dirty,busy)=>trackDetail('timer-'+operation.id,dirty,busy)} onSaved={refresh} />
                    <AssignmentForm operation={operation} expectedRevision={order.revision} resources={resourcesQuery.data} currentUsername={user?.username} onDirtyChange={(dirty,busy)=>trackDetail('assignment-'+operation.id,dirty,busy)} disabled={!canAssign || resourcesQuery.isPending || resourcesQuery.isError || ordersQuery.isError || ['DRAFT', 'CANCELLED', 'COMPLETED', 'DONE'].includes(order.status) || ['IN_PROGRESS', 'COMPLETED', 'DONE', 'CANCELLED'].includes(operation.status)} onSaved={refresh} />
                    <BlockForm operation={operation} canBlock={canUnblock} onDirtyChange={(dirty,busy)=>trackDetail('block-'+operation.id,dirty,busy)} onSaved={refresh} /><UnblockForm operation={operation} canUnblock={canUnblock} onDirtyChange={(dirty,busy)=>trackDetail('unblock-'+operation.id,dirty,busy)} onSaved={refresh} />
                </>}>
                    {bureauMode && order.status !== 'DRAFT' && position.technical_hold &&
                        <BureauTechnicalClearance position={position} revision={order.revision} onSaved={refresh} />}
                    {!bureauMode && order.status !== 'DRAFT' && (position.operations?.length ?? 0) > 1 && <details className="mmg-detail-relays"><summary>Relais entre postes</summary><section aria-label="Relais entre postes" className="space-y-2 border-t border-slate-100 p-5 text-sm">
                        <ol className="space-y-2">{position.operations.map((task, index) => <li key={task.id} className="rounded-lg bg-slate-50 p-2">
                            <strong>{stationLabel(task)}</strong> · {relayOwner(task) || 'Sans opérateur'} · {relayStatus(task)}
                            {index > 0 && <span className="block text-slate-600">{task.available_quantity ?? '—'} pièce(s) disponible(s) depuis {stationLabel(position.operations[index - 1])}</span>}
                        </li>)}</ol>
                    </section></details>}
                    {!bureauMode&&order.status!=='DRAFT'&&<WorkshopTechnicalDocumentsOperator positionId={position.id} username={user?.username}/> }
                </WorkshopPositionCard>}</details>)}</div>
                {!order.positions?.length && <p className="mt-4 text-sm text-slate-500">Aucune position reçue. Le bureau doit compléter le dossier.</p>}
            </article>}</details>)}
        </section>)}
        {bureauMode&&bureauLayout==='kanban'&&<WorkshopBoard bureau orders={filtered.map(order=>({...order,positions:positionsForWorkshop(order,material)}))} renderOrder={order=><article className="mmg-coordination-order" aria-label={'Dossier bureau '+order.reference}><h3>{order.reference}</h3><p>{order.client_name}</p><p>{order.positions.length} position(s) · {materialsForOrder(order).map(workshopCodeLabel).join(' + ')}</p><p>{orderGuidance(order).label}</p>
            <Supervision order={orders.find(item=>item.id===order.id)} user={user} bureau
                operators={resourcesQuery.data?.operators} onSaved={refresh} disabled={ordersQuery.isError}/>
            <WorkshopSignalBadges signals={bureauDebitSignals(order, order.positions)} /><Button variant="secondary" onClick={()=>{setSearch(order.reference);setStatus('ALL');setSignalFilter('ALL');setBureauLayout('liste');}}>Ouvrir le dossier complet</Button></article>}/>}
        {!bureauMode && detailed && <details className="mmg-detail-supervision"><summary>Supervision globale de l’atelier</summary><WorkshopOverview orders={orders} stations={resourcesQuery.data?.stations || []} queueReady={!ordersQuery.isPending && !ordersQuery.isError} stale={ordersQuery.isError} onReveal={order => {
            if(coordinationDirty.current)return;setDetailOrderId(order.id);setSearch(order.reference); setStatus('ALL'); setSignalFilter('ALL');
            window.requestAnimationFrame(() => document.getElementById(`workshop-order-${order.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        }} /></details>}
        {selected && <OrderDialog key={selected.id} order={selected} canEdit={canEdit} onClose={() => setSelected(null)} onSaved={refresh} />}
        {technicalOrder && <WorkshopTechnicalDocumentsDialog key={technicalOrder.id} order={technicalOrder} onClose={() => setTechnicalOrder(null)} />}
        {technicalRevisionOrder && <WorkshopTechnicalRevision order={technicalRevisionOrder} onClose={() => setTechnicalRevisionOrder(null)} onSaved={async () => { await refresh(); setFeedback('Révision technique enregistrée. Dossier à contrôler au bureau, sans autorisation de fabrication.'); }} />}
        {bureauOrder && <WorkshopBureauDialog key={bureauOrder.id} order={bureauOrder} onClose={() => setBureauOrder(null)} onSaved={bureauSaved} />}
        {importOpen && <WorkshopImportDialog orders={bureauMode ? orders : []} open={importOpen} onClose={() => setImportOpen(false)} onImported={order => { setImportOpen(false); if (order?.status === 'DRAFT') setBureauOrder(order); return refresh(); }} />}
    </section>;
}

function MobileWorkshopOptions({children}) {
    return <details className="mmg-chief-mobile-options" onBlur={event=>{
        if(!event.currentTarget.contains(event.relatedTarget))event.currentTarget.open=false;
    }} onKeyDown={event=>{
        if(event.key==='Escape'){event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}
    }}>
        <summary><SlidersHorizontal size={18} aria-hidden="true"/>Options</summary>
        <div className="mmg-chief-mobile-options-content" onClick={event=>{
            if(event.target.closest('button')){const details=event.currentTarget.closest('details');if(details)details.open=false;}
        }}>{children}</div>
    </details>;
}
