import WorkshopRoute from '../components/WorkshopRoute';
import mmgLogo from '../assets/mmg-make-metal.webp';
import WorkshopRework from '../components/WorkshopRework';
import WorkshopOperatorLot from '../components/WorkshopOperatorLot';
import WorkshopProductionGoals from '../components/WorkshopProductionGoals';
import { kioskInactivity, useKioskInactivity } from '../utils/useKioskInactivity';
import { kioskDraft, saveKioskDraft } from '../utils/workshopKiosk';
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import WorkshopPersonalQueue from '../components/WorkshopPersonalQueue';
import { PVC_HOME, SHUTTERS_HOME, PLIAGE_HOME, PVC_PLIAGE_LEAD_ROLE } from '../utils/roleNavigation';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { InternalActivitiesOperator } from '../components/WorkshopInternalActivities';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import api, { API_BASE_URL, getAccessToken } from '../services/api';
import { useAuth } from '../context/AuthContext';
import WorkshopPositionCard from '../components/WorkshopPositionCard';
import { WorkshopTechnicalDocumentsOperator } from '../components/WorkshopTechnicalDocuments';
import WorkshopTimerAlerts from '../components/WorkshopTimerAlerts';
import WorkshopSignalBadges from '../components/WorkshopSignalBadges';
import { isBlocked, isClosed, isRunning, operationCanStart, operationSignals, sortByAttention, workshopDay, urgencyClass, workshopPriorityLabel } from '../utils/workshopSignals';
import { workshopCodeLabel } from '../utils/workshopCoordination';
import { productionSummary } from '../utils/workshopOverview';
import { canStartInLot, lotPositions, pieceCount, productionReceipt, relayOwner, relayStatus, stationLabel } from '../utils/workshopRelay';
import { userHasPermission } from '../utils/roleNavigation';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import FormField from '../components/ui/FormField';
import Alert from '../components/ui/Alert';
import './workshop-operator-reference.css';
import { Play, Pause, FileText, AlertTriangle, Ban, Cog, Search, ArrowRight } from 'lucide-react';

const running = task => isRunning(task.status);
const finished = task => isClosed(task.status);
const owner = task => Object.prototype.hasOwnProperty.call(task, 'active_operator')
    ? task.active_operator
    : task.active_username ?? task.active_user?.username ?? (typeof task.active_user === 'string' ? task.active_user : null) ?? task.active_session?.username ?? task.assigned_to;
const available = task => Math.max(0, Math.min(
    Number(task.quantity) - Number(task.completed_quantity || 0),
    Number(task.available_quantity ?? 0),
    task.split_assignment ? Number(task.my_quantity_share?.remaining_quantity || 0) : Infinity,
));
const myFinished = task => finished(task) || Boolean(task.my_quantity_share && task.my_quantity_share.remaining_quantity === 0);
const ownSplitActive = (task, username) => Boolean(task.split_assignment && task.active_operators?.some(person => person.username === username));
const actionPermissions = { start: 'planning:start', pause: 'planning:pause', complete: 'planning:stop', issue: 'planning:report_issue', 'machine-start': 'planning:start', 'machine-stop': 'planning:stop', join: 'planning:start', leave: 'planning:pause' };
const pauseReasons = ['Pause prévue', 'Changement d’outil', 'Réglage du poste', 'Consigne du chef', 'Autre pause'];
const blockingReasons = ['Pièce manquante', 'Matière manquante', 'Panne machine', 'Défaut qualité', 'Consigne technique à préciser', 'Sécurité au poste', 'Autre blocage'];
const buttonStyle = 'min-h-14 rounded-xl px-5 py-3';
const positionInstruction = task => task?.bureau_spec?.instructions?.trim() || '';
const orderInstruction = task => task?.order_notes?.trim() || '';
function useCompactInstructionLayout(embedded) {
    // The supervisor toolbar leaves less room above the production controls.
    const query = embedded
        ? '(min-width: 901px) and (max-height: 1000px)'
        : '(min-width: 901px) and (max-height: 850px)';
    const subscribe = useCallback(callback => {
        const media = window.matchMedia(query);
        media.addEventListener('change', callback);
        return () => media.removeEventListener('change', callback);
    }, [query]);
    return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

function OrderBureauInstructions({ tasks }) {
    const notesByPosition = new Map(tasks.filter(positionInstruction).map(task => [task.position_reference, positionInstruction(task)]));
    const notes = [...notesByPosition.entries()];
    const general = orderInstruction(tasks.find(orderInstruction));
    if (!general && !notes.length) return null;

    return <aside className="operator-order-instructions" aria-label="Consigne du Bureau">
        <strong>Consigne du Bureau</strong>
        {notes.slice(0, 2).map(([reference, note]) => <p key={reference}><b>Position {reference} · </b>{note}</p>)}
        {notes.length > 2 && <small>{notes.length - 2} autre{notes.length > 3 ? 's' : ''} position{notes.length > 3 ? 's' : ''} avec consigne</small>}
        {general && <p><b>Chantier · </b>{general}</p>}
    </aside>;
}

function TaskBureauInstructions({ task, position, general, updated, acknowledge, openDetails }) {
    return <section aria-label="Consignes du bureau" className="operator-bureau-note">
        <AlertTriangle aria-hidden="true" />
        <div>
            {updated ? <h3 role="alert">Consigne mise à jour</h3> : <h3>Consignes du bureau</h3>}
            <div className="operator-instruction-text">
                {position && <p><b>Position · </b>{position}</p>}
                {general && general !== position && <p><b>Chantier · </b>{general}</p>}
                {!position && !general && <p>Aucune consigne complémentaire.</p>}
            </div>
            <small>Date attendue : {formatDate(task.due_date)} · Révision {task.revision ?? '—'}</small>
        </div>
        <div className="operator-bureau-actions">
            <Button onClick={openDetails}>Détails</Button>
            {updated && <Button onClick={acknowledge}>Consignes relues</Button>}
        </div>
    </section>;
}

const ownsRunningTask = (task, username) => running(task) && !task.machine_running &&
    (owner(task) === username || task.active_operators?.some(person => person.username === username));

function ongoingKioskWork(tasks, username) {
    const lotMember = tasks.find(task => task.active_lot?.operator === username);
    if (lotMember) return tasks.find(task => task.id === lotMember.active_lot.anchor_task_id &&
        task.active_lot?.lot_id === lotMember.active_lot.lot_id) ?? lotMember;
    return tasks.find(task => !task.active_lot && ownsRunningTask(task, username))
        ?? tasks.find(task => task.machine_running && task.machine_operator === username);
}



function errorText(error) {
    const detail = error?.response?.data?.detail;
    if (Array.isArray(detail)) return detail.map(item => `${Array.isArray(item.loc) ? item.loc.join(' / ') + ' : ' : ''}${item.msg || 'Valeur invalide'}`).join(' ; ');
    if (typeof detail === 'string') return detail;
    return 'Action non confirmée. Vérifiez la connexion et réessayez.';
}

function formatTime(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds) || 0));
    return `${String(Math.floor(value / 3600)).padStart(2, '0')}:${String(Math.floor(value / 60) % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function formatDate(value, withTime = false) {
    if (!value) return 'Non renseignée';
    // A bureau calendar date must not move a day when the browser changes timezone.
    if (!withTime && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)) return value.slice(0, 10).split('-').reverse().join('/');
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Date indisponible';
    return withTime ? date.toLocaleString('fr-FR') : date.toLocaleDateString('fr-FR');
}

export default function WorkshopTasksPage({ embedded = false, workshop, onDraftChange } = {}) {
    const [params] = useSearchParams();
    const { user } = useAuth();
    const requestedWorkshop = workshop || (user?.kiosk ? params.get('atelier') : null);
    const location = useLocation();
    const navigate = useNavigate();
    const personal = Boolean(user?.kiosk || embedded || user?.role === 'OPERATOR');
    const state = location.state?.personalOwner === user?.username ? location.state : null;
    const entry = state?.entry;
    const here = location.pathname + location.search;

    function open(row) {
        let path = here;
        // The existing supervisor routes scope *all* requests of a position, including documents and lot writes.
        if (user.role === PVC_PLIAGE_LEAD_ROLE && user.workshopAssignmentEnabled && row.workshop) {
            path = row.workshop === 'AUTRES' ? '/workshop/tasks?atelier=AUTRES'
                : (row.workshop === 'PLIAGE' ? PLIAGE_HOME
                    : row.workshop === 'VOLET_ROULANT' && user.managesShutters ? SHUTTERS_HOME : PVC_HOME) + '/mes-taches';
        }
        const {id,internal,workshop:area,key} = row;
        navigate(path,{replace:true,state:{personalOwner:user.username,entry:{id,internal,area,key,lot:Boolean(row.lot)}}});
    }

    const back = personal ? () => navigate(here,{replace:true,state:{personalOwner:user.username,selectedKey:entry?.key}}) : null;
    if (personal && !entry) return <WorkshopPersonalQueue key={user.username} embedded={embedded}
        initialKey={state?.selectedKey} onOpen={open}/>;
    const area = entry?.area || requestedWorkshop;
    const common = {embedded,onDraftChange,onQueue:back,initialId:entry?.id};
    return (entry ? entry.internal : ['PLIAGE','AUTRES'].includes(area))
        ? <InternalActivitiesOperator key={entry?.key} {...common} workshop={area} />
        : <WorkshopProductionTasksPage key={entry?.key} {...common} openLot={entry?.lot}
            workshop={embedded ? workshop : undefined} />;
}

function WorkshopProductionTasksPage({ embedded, workshop, onDraftChange, onQueue, initialId, openLot }) {
    const { user, logout } = useAuth();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const previous = useRef(user?.kiosk ? kioskDraft(user.username) : null).current;
    const draft = !initialId || previous?.selectedId === initialId ? previous : null;
    const can = permission => userHasPermission(user, permission);
    const canView = can('PROD_VIEW');
    const [station, setStation] = useState(draft?.station ?? '');
    const [taskView, setTaskView] = useState('ready');
    const [team, setTeam] = useState(draft?.team ?? '');
    const [selectedId, setSelectedId] = useState(initialId ?? draft?.selectedId ?? null);
    const [offerResume, setOfferResume] = useState(Boolean(user?.kiosk && !initialId));
    const [dialog, setDialog] = useState(draft?.dialog ?? null);
    const [reason, setReason] = useState(draft?.reason ?? '');
    const [quantity, setQuantity] = useState(draft?.quantity ?? '');
    const [scrapQuantity, setScrapQuantity] = useState(draft?.scrapQuantity ?? '0');
    const [scrapReason, setScrapReason] = useState(draft?.scrapReason ?? '');
    const [machineName, setMachineName] = useState(draft?.machineName ?? '');
    const [lotBusy, setLotBusy] = useState(false);
    const [pending, setPending] = useState(false);
    const [failure, setFailure] = useState(null);
    const [notice, setNotice] = useState(null);
    const [bureauChanges, setBureauChanges] = useState(() => new Map());
    const bureauSnapshots = useRef(new Map());
    const [online, setOnline] = useState(() => navigator.onLine);
    const [socketConnected, setSocketConnected] = useState(false);
    const [now, setNow] = useState(Date.now());
    const busy = useRef(false);
    const attempt = useRef(null);
    const [reworkBusy, setReworkBusy] = useState(false);
    const leaveBlocked = reworkBusy || pending || lotBusy || Boolean(attempt.current);
    useEffect(() => { onDraftChange?.({ dirty: Boolean(dialog), busy: leaveBlocked }); }, [dialog, leaveBlocked, onDraftChange]);
    const onLotLockChange = useCallback(value => { setLotBusy(value); busy.current = value; }, []);
    const formRef = useRef(null);
    const workspaceRef = useRef(null);
    const focusAfterResume = useRef(false);
    const taskDrawer = useRef(null);
    const optionsDrawer = useRef(null);
    const actionDrawer = useRef(null);
    const documentsDrawer = useRef(null);
    const detailsDrawer = useRef(null);
    const timerReviewDrawer = useRef(null);
    const [drawerView, setDrawerView] = useState('tasks');
    const [referenceSearch, setReferenceSearch] = useState('');

    const lifecycle = useRef(0);
    const tasksKey = ['workshop', 'tasks', 'mine', user?.username, workshop];
    const tasksQuery = useQuery({
        queryKey: tasksKey,
        enabled: Boolean(user?.username && canView),
        queryFn: async ({ signal }) => {
            const response = await api.get('/v2/workshop/tasks?mine=true', { signal });
            // Keep the time origin with the snapshot, including on cache restoration.
            return { tasks: response.data, fetchedAt: Date.now() };
        },
        retry: 1,
        refetchInterval: user?.username && canView ? (socketConnected ? 60000 : 15000) : false,
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: true,
        refetchOnMount: user?.kiosk ? 'always' : true,
    });
    const { refetch } = tasksQuery;
    useEffect(() => {
        lifecycle.current += 1;
        if (!user?.username || !canView) return undefined;
        const interval = window.setInterval(() => setNow(Date.now()), 1000);
        return () => { lifecycle.current += 1; window.clearInterval(interval); };
    }, [user?.username, canView]);
    useEffect(() => {
        if (!user?.username || !canView) return undefined;
        let disposed = false;
        let socket;
        let reconnect;
        let backoff = 1000;
        const connect = () => {
            if (disposed || !navigator.onLine || (socket && socket.readyState < 2)) return;
            const base = new URL(API_BASE_URL, window.location.origin);
            base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
            base.pathname = `${base.pathname.replace(/\/$/, '')}/ws/${crypto.getRandomValues(new Uint32Array(1))[0]}`;
            base.search = new URLSearchParams({ token: getAccessToken() }).toString();
            let connection;
            try { connection = new WebSocket(base.href); socket = connection; } catch { scheduleReconnect(); return; }
            connection.onopen = () => { if (!disposed && socket === connection) { backoff = 1000; setSocketConnected(true); void refetch(); } };
            connection.onmessage = event => { if (!disposed && socket === connection && event.data === 'refresh') void refetch(); };
            connection.onerror = () => connection.close();
            connection.onclose = () => { if (!disposed && socket === connection) { setSocketConnected(false); scheduleReconnect(); } };
        };
        const scheduleReconnect = () => {
            window.clearTimeout(reconnect);
            if (!disposed && navigator.onLine) {
                reconnect = window.setTimeout(connect, backoff);
                backoff = Math.min(backoff * 2, 30000);
            }
        };
        const handleOnline = () => { if (disposed) return; setOnline(true); void refetch(); window.clearTimeout(reconnect); if (!socket || socket.readyState > 1) connect(); };
        const handleOffline = () => { if (disposed) return; setOnline(false); setSocketConnected(false); window.clearTimeout(reconnect); socket?.close(); };
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        connect();
        return () => {
            disposed = true;
            window.clearTimeout(reconnect);
            if (socket) { socket.onopen = null; socket.onmessage = null; socket.onerror = null; socket.onclose = null; socket.close(); }
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, [user?.username, canView, refetch]);

    const tasks = tasksQuery.data?.tasks || [];
    const ongoingWork = offerResume && tasksQuery.isFetchedAfterMount && tasksQuery.isSuccess
        ? ongoingKioskWork(tasks, user.username) : null;
    const resumeWork = lotBusy ? null : ongoingWork;
    const waitingForResume = offerResume && !tasksQuery.isFetchedAfterMount && tasksQuery.isFetching;
    const showReturnScreen = Boolean(resumeWork) || waitingForResume;
    useEffect(() => {
        if (offerResume && tasksQuery.isFetchedAfterMount && tasksQuery.isSuccess && !ongoingWork) setOfferResume(false);
    }, [offerResume, tasksQuery.isFetchedAfterMount, tasksQuery.isSuccess, ongoingWork]);

    const overdueTimerTasks = tasks.filter(task => task.timer_monitors?.some(timer => Date.parse(timer.due_at) <= now));
    const day = workshopDay(now);
    const signalsFor = task => {
        const signals = operationSignals(task, task, day);
        return task.block_release ? [...signals, {key:'block-release', label:'Blocage levé', tone:'complete'}] : signals;
    };
    const canStartTask = task => task.split_assignment
        ? available(task) > 0 && !isBlocked(task.status) && !myFinished(task)
        : operationCanStart(task) && !task.participant_usernames?.includes(user?.username);
    const filteredTasks = sortByAttention(tasks.filter(task => (!station || task.station === station) && (!team || task.team === team)), signalsFor, day)
        .sort((a, b) => Number(Boolean(running(b) && (owner(b) === user?.username || b.active_operators?.some(person => person.username === user?.username)))) - Number(Boolean(running(a) && (owner(a) === user?.username || a.active_operators?.some(person => person.username === user?.username)))) || Number(canStartTask(b)) - Number(canStartTask(a)));
    const inView = (task, view) => view === 'all' || (view === 'done' ? myFinished(task) : view === 'waiting' ? !myFinished(task) && !ownSplitActive(task,user?.username) && !(running(task) && !task.split_assignment) && !canStartTask(task) : !myFinished(task) && (ownSplitActive(task,user?.username) || (running(task) && !task.split_assignment) || canStartTask(task)));
    const visibleTasks = filteredTasks.filter(task => inView(task, taskView));
    const orderKey = task => task.order_id ?? task.order_reference;
    const orderGroups = [...new Set(visibleTasks.map(orderKey))].map(key => ({
        key,
        tasks: visibleTasks.filter(task => orderKey(task) === key),
        assignedTasks: tasks.filter(task => orderKey(task) === key),
    }));
    useEffect(() => {
        if (selectedId === null && filteredTasks.length) setSelectedId((filteredTasks.find(task => inView(task, 'ready')) || filteredTasks[0]).id);
    }, [filteredTasks, selectedId]);
    const selected = tasks.find(task => task.id === selectedId);
    const pendingLot = useRef(openLot);
    useEffect(() => {
        if (!pendingLot.current || !selected || !tasksQuery.isFetchedAfterMount || !tasksQuery.isSuccess) return;
        pendingLot.current = false;
        if (selected.active_lot?.operator !== user.username) return;
        setDrawerView('lots');
        if (!taskDrawer.current.open) taskDrawer.current.showModal();
    }, [selected,tasksQuery.isFetchedAfterMount,tasksQuery.isSuccess,user.username]);
    const taskInstruction = positionInstruction(selected);
    const generalInstruction = orderInstruction(selected);
    const bureauChange = bureauChanges.get(selected?.id);
    const hasInstructions = Boolean(taskInstruction || generalInstruction);
    const showInstructionsBeforeAction = hasInstructions || bureauChange === 'instruction';
    const compactInstructions = useCompactInstructionLayout(embedded);
    useEffect(() => {
        if (!tasks.length) return;
        const snapshots = new Map();
        const changes = new Map();
        for (const task of tasks) {
            const instruction = JSON.stringify([positionInstruction(task), orderInstruction(task)]);
            const schedule = JSON.stringify([task.order_priority, task.due_date]);
            const previous = bureauSnapshots.current.get(task.id);
            if (previous?.instruction !== undefined && previous.instruction !== instruction) {
                changes.set(task.id, 'instruction');
            } else if (previous?.schedule !== undefined && previous.schedule !== schedule) {
                changes.set(task.id, 'schedule');
            }
            snapshots.set(task.id, { instruction, schedule });
        }
        bureauSnapshots.current = snapshots;
        if (!changes.size) return;
        setBureauChanges(current => {
            const pending = new Map(current);
            for (const [id, change] of changes) {
                if (change === 'instruction' || !pending.has(id)) pending.set(id, change);
            }
            return pending;
        });
    }, [tasks]);
    function acknowledgeBureauChange() {
        setBureauChanges(current => {
            const pending = new Map(current);
            pending.delete(selected.id);
            return pending;
        });
    }
    const bureauNotice = bureauChange && <Alert tone="warning" announcement="assertive" className="operator-bureau-change">
        <p>{bureauChange === 'instruction' ? 'Consigne mise à jour' : 'Consignes modifiées : vérifiez la priorité et la date avant de poursuivre.'}</p>
        {dialog && bureauChange === 'instruction' && hasInstructions && <div className="operator-instruction-text">
            {taskInstruction && <p><b>Position · </b>{taskInstruction}</p>}
            {generalInstruction && generalInstruction !== taskInstruction && <p><b>Chantier · </b>{generalInstruction}</p>}
        </div>}
        <Button onClick={acknowledgeBureauChange}>Consignes relues</Button>
    </Alert>;
    const bureauInstructions = selected && <TaskBureauInstructions task={selected} position={taskInstruction}
        general={generalInstruction} updated={bureauChange === 'instruction' && !dialog} acknowledge={acknowledgeBureauChange}
        openDetails={() => detailsDrawer.current?.showModal()} />;
    const myShare = selected?.my_quantity_share;
    const ownActive = selected && !selected.machine_running && running(selected) &&
        (selected.split_assignment ? ownSplitActive(selected,user?.username) : owner(selected) === user?.username);
    const ownParticipation = !selected?.split_assignment && selected?.active_operators?.some(person => person.username === user?.username && !person.responsible);
    const assignedParticipant = selected?.participant_usernames?.includes(user?.username);
    const ownOtherActive = tasks.some(task => ownsRunningTask(task, user?.username) && task.id !== selectedId);
    const ownMachine = selected?.machine_running && selected.machine_operator === user?.username;
    const foreignActive = selected && !selected.split_assignment && running(selected) && !ownActive && !ownMachine;
    const machineElapsed = selected?.machine_running ? Math.max(0, Math.floor((now - tasksQuery.data.fetchedAt) / 1000)) : 0;
    const terminal = selected && myFinished(selected);
    const blocked = selected && isBlocked(selected.status);
    const blockRelease = !blocked && !terminal ? selected?.block_release : null;
    const blockReleaseId = blockRelease?.id;
    useEffect(() => {
        if (blockReleaseId) setNotice(current => current?.receipt ? null : current);
    }, [blockReleaseId]);
    const activePeople = selected?.split_assignment ? Number(Boolean(ownActive)) : selected?.active_operators?.length ?? (selected && running(selected) && !selected.machine_running ? 1 : 0);
    const elapsed = selected?.active_lot ? 0 : activePeople ? activePeople * Math.max(0, Math.floor((now - tasksQuery.data.fetchedAt) / 1000)) : 0;
    const canJoin = assignedParticipant && !ownParticipation && !ownOtherActive && running(selected) && !selected.machine_running && Boolean(owner(selected));
    const firstStation = user?.stations?.[0];
    const firstStationCode = (typeof firstStation === 'string' ? firstStation : firstStation?.code) || 'PVC_DEBIT';
    const disabled = reworkBusy || pending || lotBusy || Boolean(selected?.active_lot) || !online || tasksQuery.isError || Boolean(attempt.current);
    const returnToKiosk = () => {
        if (busy.current || attempt.current) return;
        logout(); navigate('/atelier', { replace: true });
    };
    useEffect(() => {
        if (user?.kiosk) saveKioskDraft(user.username, { station, team, selectedId, dialog, reason, quantity, scrapQuantity, scrapReason, machineName });
    }, [user?.username, user?.kiosk, station, team, selectedId, dialog, reason, quantity, scrapQuantity, scrapReason, machineName]);
    useKioskInactivity(user, () => {
        if (!leaveBlocked) returnToKiosk();
    });
    const next = selected?.next_operation;
    const ownNext = next && tasks.find(task => task.id === next.id);
    const canGoToNext = ownNext && (next.assigned_to === user?.username || ownNext.split_assignment) &&
        canStartTask(ownNext) && !ownActive && !ownParticipation && !ownOtherActive && can('planning:start');

    const selectOperation = taskId => {
        setOfferResume(false);
        setSelectedId(taskId);
        setDialog(null);
        setReason('');
        setQuantity('');
        setNotice(null);
        setFailure(null);
    };

    const resumeOperatorWork = () => {
        if (resumeWork.active_lot) {
            selectOperation(resumeWork.id);
            setDrawerView('lots');
            taskDrawer.current?.showModal();
        } else {
            focusAfterResume.current = selectedId !== resumeWork.id || !dialog;
            if (selectedId !== resumeWork.id) selectOperation(resumeWork.id);
            else setOfferResume(false);
        }
    };

    const execute = async command => {
        if (busy.current || !navigator.onLine) return;
        const startedIn = lifecycle.current;
        busy.current = true;
        attempt.current = command;
        setPending(true);
        setFailure(null);
        setNotice(null);
        try {
            const { data } = await api.post(`/v2/workshop/tasks/${encodeURIComponent(command.taskId)}/${command.action}`, command.body);
            if (lifecycle.current !== startedIn) return;
            attempt.current = null;
            setDialog(null);
            setReason('');
            setQuantity(''); setScrapQuantity('0'); setScrapReason('');
            setMachineName('');
            setNotice(command.action === 'complete'
                ? { receipt: productionReceipt(data, command.body, user.username) }
                : { message: 'Action enregistrée.' });
            await queryClient.invalidateQueries({ queryKey: ['workshop'] });
        } catch (error) {
            if (lifecycle.current !== startedIn) return;
            const status = error?.response?.status;
            // Validation failures are definitive. Network/5xx failures may already have been applied.
            if (status >= 400 && status < 500 && ![408, 429].includes(status)) attempt.current = null;
            setFailure(errorText(error));
            void refetch();
        } finally {
            busy.current = false;
            if (lifecycle.current === startedIn) setPending(false);
        }
    };

    const submit = action => {
        if (!selected || disabled || terminal || (foreignActive && !['join', 'leave'].includes(action)) || !can(actionPermissions[action])) return;
        if (action === 'start' && (blocked || assignedParticipant || ownOtherActive || (running(selected) && !selected.split_assignment) || ownActive || available(selected) <= 0)) return;
        if (['pause', 'complete', 'issue', 'machine-start'].includes(action) && !ownActive) return;
        if (action === 'machine-stop' && !ownMachine) return;
        if (action === 'join' && !canJoin) return;
        if (action === 'leave' && !ownParticipation) return;
        const body = {};
        if (action === 'machine-start') {
            if (selected.split_assignment || !selected.autonomous_allowed || !machineName.trim()) return;
            body.machine_name = machineName.trim();
        }
        if (['pause', 'issue', 'leave'].includes(action)) {
            if (!reason.trim()) return;
            if (action === 'pause' && !pauseReasons.includes(reason)) return;
            if (action === 'issue' && !blockingReasons.includes(reason)) return;
            body.reason = reason.trim();
        }
        if (action === 'complete') {
            if (!validReport) return;
            body.quantity = Number(quantity);
            if (Number(scrapQuantity) > 0) { body.scrap_quantity = Number(scrapQuantity); body.scrap_reason = scrapReason.trim(); }
        }
        body.request_id = crypto.randomUUID();
        void execute({ taskId: selected.id, action, body });
    };

    const summary = myShare ? {good:myShare.completed_quantity, remaining:myShare.remaining_quantity, scrap:myShare.scrap_quantity}
        : selected ? productionSummary(selected) : null;
    const displayedQuantity = myShare?.quantity ?? selected?.quantity;
    const validReport = quantity.trim() !== '' && Number.isInteger(Number(quantity)) && Number(quantity) >= 0 &&
        scrapQuantity.trim() !== '' && Number.isInteger(Number(scrapQuantity)) && Number(scrapQuantity) >= 0 && Number(quantity) + Number(scrapQuantity) > 0 &&
        Number(quantity) + Number(scrapQuantity) <= (selected ? available(selected) : 0) &&
        (Number(scrapQuantity) === 0 || Boolean(scrapReason.trim()));
    const startLabel = myShare
        ? (blockRelease || myShare.active_seconds > 0 || myShare.completed_quantity > 0 || myShare.scrap_quantity > 0 ? 'Reprendre ma part' : 'Démarrer ma part')
        : (selected?.status === 'PAUSED' ? 'Reprendre' : 'Démarrer');
    const primary = !selected || selected.active_lot || terminal || blocked ? null : ownMachine ? { action: 'machine-stop', label: 'Terminer le cycle machine' } :
        ownActive ? { action: 'complete', label: 'Déclarer une quantité terminée' } :
        canJoin ? { action: 'join', label: 'Rejoindre la tâche' } :
        (!running(selected) || selected.split_assignment) && !assignedParticipant && !ownOtherActive && available(selected) > 0 ?
            { action: 'start', label: startLabel } : null;
    const openReport = () => { setDialog('complete'); setQuantity(''); setScrapQuantity('0'); setScrapReason(''); };

    useEffect(() => {
        if (dialog && selected && !showReturnScreen) {
            if (!actionDrawer.current?.open) actionDrawer.current?.showModal();
            formRef.current?.querySelector('select, input, textarea')?.focus();
        } else {
            actionDrawer.current?.close();
            if (focusAfterResume.current && !showReturnScreen) {
                focusAfterResume.current = false;
                workspaceRef.current?.focus({ preventScroll: true });
            }
        }
    }, [dialog, selected?.id, showReturnScreen]);

    useEffect(() => { if (lotBusy) { setDrawerView('lots'); if (!taskDrawer.current?.open) taskDrawer.current?.showModal(); } }, [lotBusy]);

    if (!canView) return <main className="p-6"><h1>Mes tâches opérateur</h1><p>Accès non autorisé.</p><Button variant="secondary" onClick={logout}>Déconnexion</Button></main>;
    const timerReviewButton = overdueTimerTasks.length > 0 && (
        <Button variant="secondary" className="operator-timer-review-trigger" aria-haspopup="dialog" onClick={() => timerReviewDrawer.current?.showModal()}>
            <AlertTriangle size={16} aria-hidden="true" />
            Vérifier le chrono
        </Button>
    );
    return (
        <main className={`mmg-operator-simple operator-workstation operator-reference ${user?.kiosk ? 'mmg-operator-kiosk' : ''}`}>
            <header className="operator-page-header" aria-hidden={Boolean(dialog && !showReturnScreen)}>
                <div className="operator-identity">{embedded ? <h2 className="text-2xl font-bold">Mes tâches {workshop}</h2> : <><h1 className="text-3xl font-bold">{user?.kiosk ? <img className="operator-mmg-logo" src={mmgLogo} alt="MMG" width="528" height="179" /> : 'MMG'} <span>Atelier</span></h1><span className="sr-only">Mes tâches opérateur</span></>}<p>{user?.display_name || user?.username}{user?.kiosk && ' · Mon espace atelier'}</p><p className="operator-live-state operator-connection" role="status">{!online ? 'Hors ligne — actions indisponibles' : tasksQuery.isError ? 'Synchronisation à rétablir' : socketConnected ? 'Connecté en direct' : 'Synchronisation périodique'}</p></div>
            {onQueue ? <Button className="pq-back" disabled={leaveBlocked || Boolean(dialog)} onClick={onQueue}>Toutes mes tâches</Button> : <form className="operator-reference-search" onSubmit={event => { event.preventDefault(); setTaskView('all'); setStation(''); setTeam(''); setDrawerView('tasks'); taskDrawer.current?.showModal(); }}><Input aria-label="Rechercher une référence" placeholder="Référence de l’ouvrage" value={referenceSearch} onChange={event => setReferenceSearch(event.target.value)} /><Button type="submit" variant="secondary" aria-label="Rechercher"><Search aria-hidden="true" size={20}/><span>Rechercher</span></Button></form>}<div className="operator-workstation-tools"><Button variant="secondary" className="operator-open-tasks" onClick={() => { setDrawerView('tasks'); taskDrawer.current?.showModal(); }}>Mes fiches ({tasks.length})</Button><Button variant="secondary" className="operator-options-trigger" onClick={() => optionsDrawer.current?.showModal()}>Options</Button><dialog ref={optionsDrawer} className="operator-options-dialog" aria-label="Options opérateur"><h2>Options opérateur</h2>{user?.kiosk && <p>Retour à l’accueil après {kioskInactivity(user).label} sans interaction. La tâche continue.</p>}<div className="operator-sync flex flex-wrap gap-3 items-center mb-4 text-sm" role="status">
                
                <span>Dernière synchronisation : {tasksQuery.data?.fetchedAt ? new Date(tasksQuery.data.fetchedAt).toLocaleTimeString('fr-FR') : 'en attente'}</span>
                <Button variant="quiet" busy={pending} className="min-h-11" disabled={!online || tasksQuery.isFetching || pending} onClick={() => { void refetch(); void queryClient.invalidateQueries({ queryKey: ['workshop', 'production-goals'] }); }}>Actualiser</Button>
            </div>{!user?.kiosk && !embedded && <Button variant="secondary" onClick={() => navigate(`/dashboard/${encodeURIComponent(firstStationCode)}`)}>Postes atelier</Button>}<Button variant="secondary" onClick={() => optionsDrawer.current?.close()}>Fermer les options</Button></dialog></div>
                <div className="operator-session-controls">
                    
                    {!embedded && <Button variant="secondary" className={`${buttonStyle} bg-white`} disabled={user?.kiosk && leaveBlocked} onClick={user?.kiosk ? returnToKiosk : logout}>{user?.kiosk ? 'Terminé sur cet écran' : 'Déconnexion'}</Button>}
                    {user?.kiosk && (pending || attempt.current) && <p className="text-sm">Enregistrement à confirmer : restez sur cet écran avant de le libérer.</p>}
                </div>
            </header>
<div className="operator-global-warnings">
            <WorkshopRework key={user.username+'-'+workshop} username={user.username} workshop={workshop}
                tasks={tasks} now={now} active={tasks.some(t=>ownsRunningTask(t,user.username)||t.active_lot?.operator===user.username)}
                online={online} locked={leaveBlocked || Boolean(dialog) || !tasksQuery.isSuccess} onBusy={setReworkBusy}/>
            {tasksQuery.isError && <Alert tone="error" className="mb-4" description="Synchronisation impossible. Les informations affichées peuvent être anciennes. Réessayez avec Actualiser." />}
            {failure && !dialog && <Alert tone="error" className="mb-4"><p>{failure}</p>{attempt.current && <Button variant="secondary" busy={pending} className={`${buttonStyle} bg-white mt-2`} disabled={pending || !online} onClick={() => void execute(attempt.current)}>Réessayer la même action</Button>}</Alert>}
            {notice?.message && <Alert tone="success" description={notice.message} />}
            {!showReturnScreen && tasks.some(task => task.machine_running) && <section aria-label="Cycles machine en cours" className="mb-5 rounded-xl border border-indigo-200 bg-indigo-50 p-4">
                <h2 className="font-bold">Cycles machine en cours</h2>
                <p className="text-sm mb-2">Ces cycles continuent pendant votre travail sur une autre commande.</p>
                <div className="flex flex-wrap gap-2">{tasks.filter(task => task.machine_running).map(task => <Button variant="secondary" busy={pending} key={task.id} className={`${buttonStyle} bg-white text-indigo-900`} disabled={disabled} onClick={() => { setSelectedId(task.id); setDialog(null); setStation(''); setTeam(''); setNotice(null); setFailure(null); }}>{task.machine_name} · {task.order_reference} / {task.position_reference}</Button>)}</div>
            </section>}

</div>                <dialog ref={taskDrawer} className="operator-task-dialog" aria-label="Mes fiches" onCancel={event => { if (lotBusy) event.preventDefault(); }}><Button variant="secondary" disabled={lotBusy} className="operator-close-tasks" onClick={() => taskDrawer.current?.close()}>Fermer les fiches</Button><label className="operator-drawer-search">Référence / position<Input value={referenceSearch} onChange={event=>setReferenceSearch(event.target.value)} placeholder="Rechercher ou effacer la référence"/></label><div className="operator-drawer-tabs"><Button aria-pressed={drawerView==='tasks'} disabled={lotBusy} onClick={()=>setDrawerView('tasks')}>Fiches individuelles</Button><Button aria-pressed={drawerView==='lots'} onClick={()=>setDrawerView('lots')}>Lots du chantier</Button></div><div hidden={drawerView!=='lots'}>            <WorkshopOperatorLot tasks={tasks} selected={selected} user={user} onSelect={id => { selectOperation(id); if (!lotBusy) taskDrawer.current?.close(); }} onSaved={() => queryClient.invalidateQueries({ queryKey: ['workshop'] })} onLockChange={onLotLockChange} fetchedAt={tasksQuery.data?.fetchedAt} disabled={pending || tasksQuery.isError || !online} />
</div><section hidden={drawerView!=='tasks'} id="operator-task-list" aria-label="Mes opérations" className="operator-task-panel space-y-3"><h2>Mes tâches</h2>
            <div className="operator-filters flex flex-wrap gap-4 mb-5">
                {selected && <WorkshopRoute personal positions={[{...selected,id:selected.position_id,operations:tasks.filter(t=>t.position_id===selected.position_id)}]}/>} <label>Poste<select aria-label="Poste" className="block min-h-12 rounded-lg p-3" value={station} onChange={event => setStation(event.target.value)}><option value="">Tous</option>{[...new Set(tasks.map(task => task.station).filter(Boolean))].map(code => <option key={code} value={code}>{tasks.find(task => task.station === code)?.station_name || code}</option>)}</select></label>
                <label>Équipe<select aria-label="Équipe" className="block min-h-12 rounded-lg p-3" value={team} onChange={event => setTeam(event.target.value)}><option value="">Toutes</option>{[...new Set(tasks.map(task => task.team).filter(Boolean))].map(name => <option key={name}>{name}</option>)}</select></label>
            </div>
                    {tasksQuery.isLoading && <p>Chargement des tâches…</p>}
                    {!tasksQuery.isLoading && !tasksQuery.isError && visibleTasks.length === 0 && <p>Aucune tâche pour ces filtres.</p>}
                    <div className="operator-task-views" aria-label="Affichage des tâches">
                        {[['ready', 'À faire'], ['waiting', 'En attente'], ['done', 'Terminées'], ['all', 'Toutes les tâches']].map(([value, label]) => <button type="button" key={value} aria-pressed={taskView === value} onClick={() => setTaskView(value)}>{label} ({filteredTasks.filter(task => inView(task, value)).length})</button>)}
                    </div>
                    {orderGroups.map(group => ({...group, tasks:group.tasks.filter(task=>!referenceSearch.trim()||`${task.order_reference} ${task.position_reference}`.toLocaleLowerCase().includes(referenceSearch.trim().toLocaleLowerCase()))})).filter(group=>group.tasks.length).map(group => <div key={group.key} className="operator-order-group">
                        <h3>Commande {group.tasks[0].order_reference}</h3>
                        <OrderBureauInstructions tasks={group.assignedTasks} />
                        <div aria-label="Lots du chantier">{[...new Set(group.tasks.map(task => task.station))].map(code => {
                            const anchor = group.tasks.find(task => task.station === code);
                            const members = lotPositions(tasks, anchor);
                            if (members.length < 2) return null;
                            const ready = members.filter(canStartInLot).length;
                            const active = members.some(task => task.active_lot?.operator === user?.username);
                            const label = active ? 'Lot en cours' : ready ? 'Lot' : 'Voir le lot';
                            return <Button type="button" variant="secondary" key={code} disabled={pending || lotBusy || Boolean(attempt.current)}
                                onClick={() => { selectOperation(anchor.id); setDrawerView('lots'); }}>
                                {label} · {stationLabel(anchor)}{!active && ready > 0 && ` · ${ready} position${ready === 1 ? ' prête' : 's prêtes'}`}
                            </Button>;
                        })}</div>
                        {group.tasks.map(task => {
                            const share = task.my_quantity_share;
                            const assignment = share ? 'Votre part : ' + pieceCount(share.quantity) : 'Affecté à : ' + (task.assigned_to || 'équipe');
                            return <button key={task.id} disabled={pending || lotBusy || Boolean(attempt.current)} aria-label={`${task.order_reference} / ${task.position_reference} ${stationLabel(task)} · ${relayStatus(task)} · ${task.completed_quantity || 0} / ${task.quantity} pièces · ${assignment}`} aria-pressed={task.id === selectedId} onClick={() => { selectOperation(task.id); taskDrawer.current?.close(); }} className={`operator-task-choice ${urgencyClass(signalsFor(task))}`}>
                                <strong>{stationLabel(task)}</strong>
                                <span>Position {task.position_reference} · {workshopCodeLabel(task.material) || task.station?.split('_')[0]}</span>
                                <WorkshopSignalBadges signals={signalsFor(task)} className="my-1.5" />
                                <span>{task.completed_quantity || 0} / {task.quantity} pièces réalisées{task.machine_running && task.machine_name ? ` · ${task.machine_name}` : ''}</span>
                                {share ? <span className="operator-available">{assignment}{share.remaining_quantity > 0 && share.remaining_quantity !== share.quantity && ' · ' + share.remaining_quantity + (share.remaining_quantity === 1 ? ' restante' : ' restantes')}</span>
                                    : !myFinished(task) && <span className="operator-available">{available(task)} pièce(s) disponible(s)</span>}
                            </button>;
                        })}
                    </div>)}
                </section></dialog>

            <dialog ref={timerReviewDrawer} aria-labelledby="operator-timer-review-title">
                <div className="operator-dialog-heading">
                    <h2 id="operator-timer-review-title">Chronomètres à vérifier</h2>
                    <Button variant="secondary" onClick={() => timerReviewDrawer.current?.close()}>Fermer</Button>
                </div>
                {overdueTimerTasks.length === 0 && <p>Aucun chronomètre à vérifier.</p>}
                {overdueTimerTasks.map(task => <WorkshopTimerAlerts key={task.id} task={task} />)}
            </dialog>
{resumeWork ? <KioskResumeCard task={resumeWork} username={user.username} fetchedAt={tasksQuery.data.fetchedAt}
    now={now} online={online} onOpen={resumeOperatorWork} /> :
waitingForResume ? <p role="status">Chargement de vos tâches…</p> :
<section ref={workspaceRef} tabIndex={-1} aria-label="Opération sélectionnée" className="operator-reference-workspace">
{!selected ? <div className="operator-empty"><h2>Votre poste est prêt</h2><p>Sélectionnez une fiche pour consulter le plan et commencer.</p><Button onClick={()=>taskDrawer.current?.showModal()}>Choisir une tâche</Button>{timerReviewButton}</div> : <>
<section aria-label="Fiche technique de la position" className="operator-technical-panel">
<header className="operator-technical-head">
    <div>
        <p><strong>{stationLabel(selected)}</strong> · Commande {selected.order_reference}</p>
        <h2><small>Position</small> {selected.position_reference}</h2>
        <dl className="operator-order-schedule" aria-label="Planning de la commande">
            <div><dt>Fin atelier</dt><dd>{formatDate(selected.due_date)}</dd></div>
            <div><dt>Priorité commande</dt><dd>{workshopPriorityLabel(selected.order_priority)}</dd></div>
        </dl>
    </div>
    <div className="operator-status"><WorkshopSignalBadges signals={signalsFor(selected)} /></div>
</header>
{compactInstructions && showInstructionsBeforeAction && bureauInstructions}
<div className="operator-plan"><WorkshopPositionCard key={selected.id} position={{...selected,reference:selected.position_reference,id:selected.position_id}} showOperations={false} prominent visualOnly /></div>
<p className="operator-position-summary" aria-label="Repères de la position">
    {[
        selected.quantity != null ? selected.quantity + (selected.quantity > 1 ? ' pièces' : ' pièce') : null,
        workshopCodeLabel(selected.material),
        selected.width != null || selected.height != null ? `${selected.width ?? '—'} × ${selected.height ?? '—'} mm` : null,
    ].filter(Boolean).join(' · ')}
</p>
{!showInstructionsBeforeAction && bureauInstructions}
{next && <section aria-label="Relais vers le poste suivant" className="operator-next"><span><strong>Poste suivant · {stationLabel(next)}</strong> · {relayOwner(next)||'Sans opérateur'} · {relayStatus(next)} · {next.available_quantity} pièce(s) disponible(s)</span>{canGoToNext && <Button disabled={disabled} onClick={()=>{setStation('');setTeam('');selectOperation(next.id);}}>Passer au poste suivant</Button>}</section>}
</section>
<section className="operator-production-pane" aria-label="Production et actions">
<section aria-label="Bilan de production" className="operator-production-summary">{[[summary.good,'Pièces bonnes','operator-good'],[summary.remaining,'Restantes à faire','operator-remaining'],[summary.scrap,'Rebuts cumulés','operator-scrap']].map(([count,label,style])=><div key={label} className={style}><span>{label}</span><strong>{count}</strong></div>)}</section>
<div className="operator-operation-progress"><progress aria-label={myShare ? 'Avancement de votre part' : 'Avancement de l’opération'} value={summary.good} max={Math.max(1,Number(displayedQuantity)||1)}/><span>{summary.good} / {displayedQuantity} · {displayedQuantity>0?Math.round(summary.good/displayedQuantity*100):0} %</span></div>
{!dialog && bureauChange === 'schedule' && bureauNotice}
<section aria-label="Prochaine action" className="operator-primary-zone">
{!compactInstructions && showInstructionsBeforeAction && bureauInstructions}
{blocked && <div className="operator-block-state" role="alert"><strong>{selected.visa_pending ? 'Livraison en attente de visa' : selected.technical_hold ? 'En attente de validation technique du Bureau' : 'Opération bloquée · contrôle du chef requis'}</strong><p>{selected.visa_pending ? 'Le chef ou le Bureau doit approuver le chantier.' : selected.technical_hold ? selected.technical_hold.reasons.join(' · ') : selected.issue_notes || 'Le chef d’atelier doit lever ce blocage avant reprise.'}</p></div>}
{selected.machine_running && <p className="operator-machine-notice">Cycle autonome en cours sur {selected.machine_name}, lancé par {selected.machine_operator}. Aucune pièce validée automatiquement.</p>}{!blocked && !blockRelease && !notice?.receipt && <p className="operator-action-help">{terminal ? (myShare ? 'Votre part est terminée.' : 'Cette opération est terminée.') : blocked ? 'Attendre le contrôle du chef d’atelier.' : ownMachine ? 'Cycle autonome : terminez-le avant le contrôle des pièces.' : ownActive ? 'Contrôler les pièces puis déclarer le résultat.' : ownParticipation ? 'Votre temps de participation est enregistré séparément.' : primary ? `${available(selected)} pièce(s) disponible(s). Consultez le plan et les consignes.` : ownOtherActive ? 'Terminer ou mettre en pause votre autre tâche.' : selected.active_lot ? 'Position dans un lot · suivi dans Mes fiches.' : 'Attendre les pièces du poste amont ou le responsable.'}</p>}
{myShare && <p className="operator-action-help"><strong>Votre part · {pieceCount(myShare.quantity)}</strong> · Position entière {selected.completed_quantity || 0} / {selected.quantity} bonnes</p>}
{blockRelease && <Alert tone="success" className="operator-block-release">
    <strong>Blocage levé</strong>{blockRelease.rework_quantity > 0 && (' · ' + pieceCount(blockRelease.rework_quantity) + ' à refaire')}
    {available(selected) <= 0 && <p>En attente des pièces du poste amont.</p>}
</Alert>}
{!blockRelease && notice?.receipt && <p role="status" className="operator-action-help"><strong>Déclaration enregistrée</strong> · {notice.receipt}</p>}
{blocked ? <Button disabled className="operator-main-action operator-blocked-action"><Ban aria-hidden="true"/>{selected.visa_pending ? 'En attente du visa' : selected.technical_hold ? 'En attente du Bureau' : 'En attente du contrôle du chef'}</Button> : primary ? <Button busy={pending} className="operator-main-action" disabled={disabled || !can(actionPermissions[primary.action]) || (primary.action === 'complete' && available(selected) <= 0)} onClick={() => primary.action === 'complete' ? openReport() : submit(primary.action)}><Play aria-hidden="true"/>{primary.label}</Button> : <Button className="operator-main-action" disabled={disabled || !selected.active_lot} onClick={()=>{setDrawerView('lots');taskDrawer.current?.showModal();}}>{selected.active_lot ? 'Ouvrir le lot en cours' : terminal ? (myShare ? 'Part terminée' : 'Opération terminée') : ownOtherActive ? startLabel : ownParticipation ? 'Participation en cours' : blockRelease && myShare ? startLabel : 'En attente de disponibilité'}</Button>}
</section><div className="operator-cycle-pause">
{selected.autonomous_allowed && !selected.split_assignment ? <Button className="operator-machine-action" disabled={disabled || !ownActive || activePeople > 1 || !can('planning:start')} onClick={() => { setDialog('machine-start'); setMachineName(''); }}><Cog aria-hidden="true"/>Lancer un cycle autonome</Button> : <Button disabled>Cycle autonome non prévu</Button>}
<Button className="operator-pause" disabled={disabled || !ownActive || !can('planning:pause')} onClick={() => { setDialog('pause'); setReason(''); }}><Pause aria-hidden="true"/>Pause avec motif</Button>
</div>
<div className="operator-three-actions">
<Button className="operator-scrap-action" disabled={disabled || !ownActive || available(selected)<=0 || !can('planning:stop')} onClick={()=>{setDialog('complete');setQuantity('0');setScrapQuantity('');setScrapReason('');}}><Ban aria-hidden="true"/>Déclarer un rebut</Button>
<Button className="operator-documents-action" onClick={()=>documentsDrawer.current?.showModal()}><FileText aria-hidden="true"/>Documents</Button>
<Button className="operator-issue-action" disabled={disabled || !ownActive || !can('planning:report_issue')} onClick={()=>{setDialog('issue');setReason('');}}><AlertTriangle aria-hidden="true"/>Signaler un blocage</Button>
</div><div className="operator-context-actions">{!selected.split_assignment && primary?.action !== 'start' && !blocked && !terminal && !ownActive && !ownMachine && !ownOtherActive && <Button disabled={disabled || running(selected) || assignedParticipant || ownOtherActive || available(selected)<=0 || !can('planning:start')} onClick={()=>submit('start')}>{selected.status==='PAUSED'?'Reprendre':'Démarrer'}</Button>}{assignedParticipant && ownParticipation && <Button disabled={disabled || !can('planning:pause')} onClick={()=>{setDialog('leave');setReason('');}}>Quitter la tâche</Button>}</div><section className="operator-time-followup" aria-label="Temps de l’opération"><h3>Temps et suivi</h3><div className="operator-time-summary"><div><h3>Temps opérateur</h3><p aria-label="Temps actif">{formatTime(Number((myShare ? myShare.active_seconds : selected.active_seconds)||0)+elapsed)}</p><small>{ownActive?'Temps cumulé · en cours':'Temps cumulé'}{!online||tasksQuery.isError?' · estimation hors synchronisation':''}</small></div><div><h3>Temps machine</h3><p aria-label="Temps machine autonome">{formatTime(Number(selected.machine_seconds||0)+machineElapsed)}</p><small>Temps autonome</small></div><div><h3>Estimation du poste</h3><p>{selected.estimated_minutes==null?'Non renseignée':`${selected.estimated_minutes} min`}</p><small>{selected.lot_times?.length?'Temps commun dans Mes fiches':'Pièces bonnes uniquement'}</small></div></div>{timerReviewButton}</section><div className="operator-goals-slot"><WorkshopProductionGoals operatorSummary /></div>
</section>                        <dialog ref={actionDrawer} className="operator-action-dialog" aria-label="Action de production" onCancel={event => { if (pending || attempt.current) event.preventDefault(); else setDialog(null); }}>{dialog && <form ref={formRef} className="operator-action-form mt-5 border rounded-xl p-4" onSubmit={event => { event.preventDefault(); submit(dialog); }}>
                            {failure && <Alert tone="error" className="mb-4"><p>{failure}</p>{attempt.current && <Button variant="secondary" busy={pending} className={`${buttonStyle} bg-white mt-2`} disabled={pending || !online} onClick={() => void execute(attempt.current)}>Réessayer la même action</Button>}</Alert>}<div className="operator-action-dialog-header"><h2>{dialog === 'complete' ? 'Déclarer la production' : dialog === 'machine-start' ? 'Cycle machine' : dialog === 'pause' ? 'Mettre en pause' : dialog === 'leave' ? 'Quitter la tâche' : 'Signaler un blocage'}</h2>{user?.kiosk && <Button variant="secondary" type="button" disabled={pending || Boolean(attempt.current)} onClick={returnToKiosk}>Terminé sur cet écran</Button>}</div>{bureauNotice}{dialog === 'machine-start' ? <FormField controlId="workshop-machine-name" label="Identifiant de la machine" description="Utilisez toujours le même identifiant physique, par exemple SOUDEUSE-01. Votre chronomètre opérateur s’arrêtera ; seul le temps machine continuera."><Input className="min-h-14" required maxLength={120} value={machineName} disabled={pending || Boolean(attempt.current)} onChange={event => setMachineName(event.target.value)} /></FormField> : dialog === 'complete' ? <fieldset className="space-y-4" aria-label="Déclaration de production">
                                <legend className="text-xl font-bold">Pièces bonnes, rebuts et reste à produire</legend><p>{selected.order_reference} · Position {selected.position_reference} · {stationLabel(selected)}</p><p>Déjà réalisé{myShare ? ' sur votre part' : ''} : {summary.good} / {displayedQuantity} · Disponible maintenant : {available(selected)}</p>
                                <FormField controlId="workshop-good-quantity" label="Quantité terminée maintenant" description="Pièces bonnes uniquement. Ajout au réalisé existant."><Input className="min-h-14" type="number" min="0" max={available(selected)} step="1" required value={quantity} disabled={pending || Boolean(attempt.current)} onChange={event => setQuantity(event.target.value)} /></FormField>
                                <FormField controlId="workshop-scrap-quantity" label="Rebuts de cette déclaration"><Input className="min-h-14" type="number" min="0" max={available(selected)} step="1" required value={scrapQuantity} disabled={pending || Boolean(attempt.current)} onChange={event => setScrapQuantity(event.target.value)} /></FormField>
                                {Number(scrapQuantity) > 0 && <FormField controlId="workshop-scrap-reason" label="Motif du rebut"><textarea required maxLength={4000} className="block border rounded-lg p-3 w-full" value={scrapReason} disabled={pending || Boolean(attempt.current)} onChange={event => setScrapReason(event.target.value)} /></FormField>}
                                <p className="rounded-lg bg-blue-50 p-3 font-bold">Après déclaration : {Math.max(0, summary.remaining - (Number(quantity) || 0))} pièce(s) bonne(s) restant à produire.</p>
                                {Number(scrapQuantity) > 0 && <p className="text-sm font-semibold text-red-900">Un rebut bloque l’opération : le chef doit contrôler le défaut et valider les conditions de reprise. Aucun stock matière n’est ajusté automatiquement.</p>}
                                {quantity !== '' && Number(quantity) + Number(scrapQuantity) > available(selected) && <Alert tone="error" description="Bonnes + rebuts dépassent le disponible à ce poste." />}
                            </fieldset> : <FormField controlId="workshop-action-reason" label={dialog === 'leave' ? 'Motif de départ' : dialog === 'pause' ? 'Motif de pause' : 'Raison du blocage'}>
                                {dialog === 'leave' ? <textarea className="block border rounded-lg p-3 w-full" required value={reason} disabled={pending || Boolean(attempt.current)} onChange={event => setReason(event.target.value)} /> : <select required className="operator-reason-select" value={reason} disabled={pending || Boolean(attempt.current)} onChange={event => setReason(event.target.value)}><option value="">Choisir un motif</option>{(dialog === 'pause' ? pauseReasons : blockingReasons).map(label => <option key={label} value={label}>{label}</option>)}</select>}
                            </FormField>}
                            {['pause', 'issue'].includes(dialog) && <p className="operator-reason-help">{dialog === 'pause' ? 'Votre travail est conservé. Vous pourrez le reprendre.' : 'À la confirmation, le blocage sera enregistré. Le chef d’atelier devra le traiter avant la reprise.'}</p>}
                            {['pause', 'complete', 'issue'].includes(dialog) && activePeople > 1 && <p className="mt-3 text-sm text-amber-900">Cette action arrêtera les chronomètres de tous les participants. La quantité sera déclarée une seule fois.</p>}
                            <div className="flex flex-wrap gap-3 mt-4"><Button variant="primary" busy={pending} className={`${buttonStyle} bg-blue-700 text-white`} disabled={disabled || (dialog === 'leave' ? !ownParticipation : !ownActive) || (dialog === 'complete' ? !validReport : dialog === 'machine-start' ? !machineName.trim() : !reason.trim())} type="submit">{pending ? 'Enregistrement…' : 'Confirmer'}</Button><Button variant="secondary" busy={pending} className={buttonStyle} type="button" disabled={pending || Boolean(attempt.current)} onClick={() => setDialog(null)}>Annuler</Button></div>
                        </form>}</dialog>
                        
                        

<dialog ref={detailsDrawer} className="operator-details-dialog" aria-label="Consignes et suivi"><div className="operator-dialog-heading"><h2>Consignes et suivi</h2><Button onClick={()=>detailsDrawer.current?.close()}>Fermer les détails</Button></div>                        <dl className="operator-detail-specs">{Object.entries({accessory_preparation:'Préparation accessoire',instructions:'Consignes de fabrication'}).map(([field,label])=>selected.bureau_spec?.[field]&&<div key={field}><dt>{label}</dt><dd>{selected.bureau_spec[field]}</dd></div>)}{selected.order_notes&&<div><dt>Consignes de la commande</dt><dd>{selected.order_notes}</dd></div>}{selected.last_scrap&&<div><dt>Dernier rebut</dt><dd>{selected.last_scrap.reason} · {selected.last_scrap.by}</dd></div>}</dl><div className="operator-support-grid">
                        <section aria-label="Consignes du bureau" className="operator-guidance">
                            <h3 className="text-lg font-bold">Consignes du bureau</h3><section className="operator-followup"><h4>Affectation et priorité du poste</h4><p>{myShare ? 'Votre part : ' + pieceCount(myShare.quantity) : 'Affecté à : ' + (selected.assigned_to || 'équipe') + ' · Équipe : ' + (selected.team || 'Sans équipe')} · Priorité opération : {workshopPriorityLabel(selected.priority)}</p></section>
                            
                            <section className="operator-followup"><h4>Priorité, date et révision</h4>                            <dl className="flex flex-wrap gap-5">
                                <div><dt>Priorité commande</dt><dd className="text-xl font-bold">{workshopPriorityLabel(selected.order_priority)}</dd></div>
                                <div><dt>Date attendue</dt><dd className="text-xl font-bold">{formatDate(selected.due_date)}</dd></div>
                            </dl>
                            <p className="text-sm text-slate-600">Révision {selected.revision ?? '—'} · Dernière modification : {formatDate(selected.updated_at, true)}{selected.updated_by ? ` · Par ${selected.updated_by}` : ''}</p></section>
                        </section>
                        
                        </div>
                        
                        {selected.participant_usernames?.length > 0 && <section aria-label="Travail en équipe" className="mb-4 rounded-xl border border-blue-200 p-4">
                            <h3 className="font-bold">Travail en équipe</h3><p>Responsable : {owner(selected) || selected.assigned_to}. Seul le responsable déclare les pièces produites.</p>
                            <p>Participants affectés : {selected.participant_usernames.join(', ')}</p>
                            <p>Au travail : {selected.active_operators?.map(person => person.username).join(', ') || 'personne'}</p>
                            <p className="text-sm">Le temps cumulé représente la main-d’œuvre : 2 personnes × 10 minutes = 20 minutes. Les pièces restent comptées une seule fois.</p>
                            <ul>{selected.operator_times?.map(person => <li key={person.username}>{person.username} : {formatTime(person.active_seconds + (person.running ? Math.max(0, Math.floor((now - tasksQuery.data.fetchedAt) / 1000)) : 0))}{person.running ? ' · en cours' : ''}</li>)}</ul>
                            {assignedParticipant && <div className="flex flex-wrap gap-3 mt-3">{primary?.action !== 'join' && <Button variant="primary" busy={pending} className={`${buttonStyle} bg-blue-700 text-white`} disabled={disabled || !canJoin || !can('planning:start')} onClick={() => submit('join')}>Rejoindre la tâche</Button>}<Button variant="secondary" busy={pending} style={{ backgroundColor: "var(--mmg-warning-bg, #fef3c7)", color: "var(--mmg-warning-text, #78350f)" }} className={`${buttonStyle} bg-amber-100`} disabled={disabled || !ownParticipation || !can('planning:pause')} onClick={() => { setDialog('leave'); setReason(''); }}>Quitter la tâche</Button></div>}
                        </section>}
                        {foreignActive && !ownParticipation && <p className="mb-3 text-amber-800">En cours par {owner(selected) || 'un autre opérateur'}.</p>}
                        {ownOtherActive && <p className="mb-3 text-amber-800">Une autre tâche est déjà en cours pour vous.</p>}

</dialog>
<dialog ref={documentsDrawer} className="operator-documents-dialog" aria-label="Documents de la position"><div className="operator-dialog-heading"><h2>Documents de la position</h2><Button onClick={()=>documentsDrawer.current?.close()}>Fermer les documents</Button></div><p>Seuls les documents approuvés pour cette position sont proposés.</p><WorkshopTechnicalDocumentsOperator key={selected.position_id} positionId={selected.position_id} username={user?.username} /></dialog></>}
</section>}</main>
    );
}


function KioskResumeCard({ task, username, fetchedAt, now, online, onOpen }) {
    const lot = task.active_lot;
    const machine = task.machine_running;
    const personalClock = task.my_quantity_share ?? task.operator_times?.find(clock => clock.username === username);
    const seconds = lot?.elapsed_seconds ?? (machine ? task.machine_seconds : personalClock?.active_seconds ?? task.active_seconds);
    const elapsed = Math.max(0, Math.floor((now - fetchedAt) / 1000));
    const count = lot?.task_ids?.length;

    return <section className="operator-resume-card" aria-labelledby="operator-resume-title">
        <div>
            <h2 id="operator-resume-title">Travail en cours</h2>
            <p className="operator-resume-reference">{lot ? (count ? 'Lot de ' + count + (count > 1 ? ' positions' : ' position') : 'Lot en cours') : 'Position ' + task.position_reference}</p>
            <p className="operator-resume-meta">{task.order_reference} · {stationLabel(task)}</p>
        </div>
        <div className="operator-resume-clock">
            <p>{lot ? 'Temps commun du lot' : machine ? 'Temps machine' : 'Temps opérateur'}</p>
            <strong aria-label="Temps du travail en cours">{formatTime((Number(seconds) || 0) + elapsed)}</strong>
            {!online && <small>Estimation hors synchronisation</small>}
        </div>
        <Button className="operator-main-action" onClick={onOpen}><ArrowRight aria-hidden="true"/>{lot ? 'Revenir à mon lot' : 'Revenir à ma position'}</Button>
    </section>;
}
