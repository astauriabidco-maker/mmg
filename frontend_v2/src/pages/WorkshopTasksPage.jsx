import WorkshopOperatorLot from '../components/WorkshopOperatorLot';
import WorkshopProductionGoals from '../components/WorkshopProductionGoals';
import { kioskDraft, saveKioskDraft } from '../utils/workshopKiosk';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import api, { API_BASE_URL, getAccessToken } from '../services/api';
import { useAuth } from '../context/AuthContext';
import WorkshopPositionCard from '../components/WorkshopPositionCard';
import { WorkshopTechnicalDocumentsOperator } from '../components/WorkshopTechnicalDocuments';
import WorkshopTimerAlerts from '../components/WorkshopTimerAlerts';
import WorkshopSignalBadges from '../components/WorkshopSignalBadges';
import { isBlocked, isClosed, isRunning, operationCanStart, operationSignals, sortByAttention, workshopDay, urgencyClass } from '../utils/workshopSignals';
import { productionSummary } from '../utils/workshopOverview';
import { relayOwner, relayStatus, stationLabel } from '../utils/workshopRelay';
import { userHasPermission } from '../utils/roleNavigation';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import FormField from '../components/ui/FormField';
import Alert from '../components/ui/Alert';
import './workshop-operator.css';

const running = task => isRunning(task.status);
const finished = task => isClosed(task.status);
const owner = task => Object.prototype.hasOwnProperty.call(task, 'active_operator')
    ? task.active_operator
    : task.active_username ?? task.active_user?.username ?? (typeof task.active_user === 'string' ? task.active_user : null) ?? task.active_session?.username ?? task.assigned_to;
const available = task => Math.max(0, Math.min(Number(task.quantity) - Number(task.completed_quantity || 0), Number(task.available_quantity ?? 0)));
const actionPermissions = { start: 'planning:start', pause: 'planning:pause', complete: 'planning:stop', issue: 'planning:report_issue', 'machine-start': 'planning:start', 'machine-stop': 'planning:stop', join: 'planning:start', leave: 'planning:pause' };
const pauseReasons = ['Pause prévue', 'Changement d’outil', 'Réglage du poste', 'Consigne du chef', 'Autre pause'];
const blockingReasons = ['Pièce manquante', 'Matière manquante', 'Panne machine', 'Défaut qualité', 'Consigne technique à préciser', 'Sécurité au poste', 'Autre blocage'];
const buttonStyle = 'min-h-14 rounded-xl px-5 py-3';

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

export default function WorkshopTasksPage() {
    const { user, logout } = useAuth();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const draft = useRef(user?.kiosk ? kioskDraft(user.username) : null).current;
    const can = permission => userHasPermission(user, permission);
    const canView = can('PROD_VIEW');
    const [station, setStation] = useState(draft?.station ?? '');
    const [taskView, setTaskView] = useState('ready');
    const [team, setTeam] = useState(draft?.team ?? '');
    const [selectedId, setSelectedId] = useState(draft?.selectedId ?? null);
    const [dialog, setDialog] = useState(draft?.dialog ?? null);
    const [reason, setReason] = useState(draft?.reason ?? '');
    const [quantity, setQuantity] = useState(draft?.quantity ?? '');
    const [scrapQuantity, setScrapQuantity] = useState(draft?.scrapQuantity ?? '0');
    const [scrapReason, setScrapReason] = useState(draft?.scrapReason ?? '');
    const [machineName, setMachineName] = useState(draft?.machineName ?? '');
    const [lotBusy, setLotBusy] = useState(false);
    const [pending, setPending] = useState(false);
    const [failure, setFailure] = useState(null);
    const [notice, setNotice] = useState('');
    const [bureauChanged, setBureauChanged] = useState(false);
    const bureauSnapshot = useRef(null);
    const [online, setOnline] = useState(() => navigator.onLine);
    const [socketConnected, setSocketConnected] = useState(false);
    const [now, setNow] = useState(Date.now());
    const busy = useRef(false);
    const attempt = useRef(null);
    const onLotLockChange = useCallback(value => { setLotBusy(value); busy.current = value; }, []);
    const formRef = useRef(null);
    const taskDrawer = useRef(null);
    const optionsDrawer = useRef(null);
    const actionDrawer = useRef(null);

    const lifecycle = useRef(0);
    const tasksKey = ['workshop', 'tasks', 'mine', user?.username];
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
    const day = workshopDay(now);
    const signalsFor = task => operationSignals(task, task, day);
    const canStartTask = task => operationCanStart(task) && !task.participant_usernames?.includes(user?.username);
    const filteredTasks = sortByAttention(tasks.filter(task => (!station || task.station === station) && (!team || task.team === team)), signalsFor, day)
        .sort((a, b) => Number(Boolean(running(b) && (owner(b) === user?.username || b.active_operators?.some(person => person.username === user?.username)))) - Number(Boolean(running(a) && (owner(a) === user?.username || a.active_operators?.some(person => person.username === user?.username)))) || Number(canStartTask(b)) - Number(canStartTask(a)));
    const inView = (task, view) => view === 'all' || (view === 'done' ? finished(task) : view === 'waiting' ? !finished(task) && !running(task) && !canStartTask(task) : !finished(task) && (running(task) || canStartTask(task)));
    const visibleTasks = filteredTasks.filter(task => inView(task, taskView));
    const orderGroups = [...new Set(visibleTasks.map(task => task.order_id ?? task.order_reference))].map(key => ({ key, tasks: visibleTasks.filter(task => (task.order_id ?? task.order_reference) === key) }));
    useEffect(() => {
        if (selectedId === null && filteredTasks.length) setSelectedId((filteredTasks.find(task => inView(task, 'ready')) || filteredTasks[0]).id);
    }, [filteredTasks, selectedId]);
    const selected = tasks.find(task => task.id === selectedId);
    useEffect(() => {
        if (!selected) { bureauSnapshot.current = null; setBureauChanged(false); return; }
        const signature = JSON.stringify([selected.order_priority, selected.due_date]);
        if (bureauSnapshot.current?.id === selected.id && bureauSnapshot.current.signature !== signature) setBureauChanged(true);
        else if (bureauSnapshot.current?.id !== selected.id) setBureauChanged(false);
        bureauSnapshot.current = { id: selected.id, signature };
    }, [selected?.id, selected?.order_priority, selected?.due_date]);
    const ownActive = selected && !selected.machine_running && running(selected) && owner(selected) === user?.username;
    const ownParticipation = selected?.active_operators?.some(person => person.username === user?.username && !person.responsible);
    const assignedParticipant = selected?.participant_usernames?.includes(user?.username);
    const ownOtherActive = tasks.some(task => !task.machine_running && running(task) && (owner(task) === user?.username || task.active_operators?.some(person => person.username === user?.username)) && task.id !== selectedId);
    const ownMachine = selected?.machine_running && selected.machine_operator === user?.username;
    const foreignActive = selected && running(selected) && !ownActive && !ownMachine;
    const machineElapsed = selected?.machine_running ? Math.max(0, Math.floor((now - tasksQuery.data.fetchedAt) / 1000)) : 0;
    const terminal = selected && finished(selected);
    const blocked = selected && isBlocked(selected.status);
    const activePeople = selected?.active_operators?.length ?? (selected && running(selected) && !selected.machine_running ? 1 : 0);
    const elapsed = selected?.active_lot ? 0 : activePeople ? activePeople * Math.max(0, Math.floor((now - tasksQuery.data.fetchedAt) / 1000)) : 0;
    const canJoin = assignedParticipant && !ownParticipation && !ownOtherActive && running(selected) && !selected.machine_running && Boolean(owner(selected));
    const firstStation = user?.stations?.[0];
    const firstStationCode = (typeof firstStation === 'string' ? firstStation : firstStation?.code) || 'PVC_DEBIT';
    const disabled = pending || lotBusy || Boolean(selected?.active_lot) || !online || tasksQuery.isError || Boolean(attempt.current);
    const returnToKiosk = () => {
        if (busy.current || attempt.current) return;
        logout(); navigate('/atelier', { replace: true });
    };
    useEffect(() => {
        if (user?.kiosk) saveKioskDraft(user.username, { station, team, selectedId, dialog, reason, quantity, scrapQuantity, scrapReason, machineName });
    }, [user?.username, user?.kiosk, station, team, selectedId, dialog, reason, quantity, scrapQuantity, scrapReason, machineName]);
    useEffect(() => {
        if (!user?.kiosk) return undefined;
        let lastActivity = Date.now();
        const activity = () => { lastActivity = Date.now(); };
        const tick = window.setInterval(() => { if (Date.now() - lastActivity >= 90000 && !busy.current && !attempt.current) returnToKiosk(); }, 1000);
        window.addEventListener('pointerdown', activity); window.addEventListener('keydown', activity); window.addEventListener('wheel', activity);
        return () => { window.clearInterval(tick); window.removeEventListener('pointerdown', activity); window.removeEventListener('keydown', activity); window.removeEventListener('wheel', activity); };
    }, [user?.username, user?.kiosk]);
    const next = selected?.next_operation;
    const ownNext = next && tasks.find(task => task.id === next.id);
    const canGoToNext = ownNext && next.assigned_to === user?.username &&
        canStartTask(ownNext) && !ownActive && !ownParticipation && !ownOtherActive && can('planning:start');

    const selectOperation = taskId => {
        setSelectedId(taskId);
        setDialog(null);
        setReason('');
        setQuantity('');
        setNotice('');
        setFailure(null);
    };

    const execute = async command => {
        if (busy.current || !navigator.onLine) return;
        const startedIn = lifecycle.current;
        busy.current = true;
        attempt.current = command;
        setPending(true);
        setFailure(null);
        setNotice('');
        try {
            await api.post(`/v2/workshop/tasks/${encodeURIComponent(command.taskId)}/${command.action}`, command.body);
            if (lifecycle.current !== startedIn) return;
            attempt.current = null;
            setDialog(null);
            setReason('');
            setQuantity(''); setScrapQuantity('0'); setScrapReason('');
            setMachineName('');
            setNotice('Action enregistrée.');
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
        if (action === 'start' && (blocked || assignedParticipant || ownOtherActive || running(selected) || available(selected) <= 0)) return;
        if (['pause', 'complete', 'issue', 'machine-start'].includes(action) && !ownActive) return;
        if (action === 'machine-stop' && !ownMachine) return;
        if (action === 'join' && !canJoin) return;
        if (action === 'leave' && !ownParticipation) return;
        const body = {};
        if (action === 'machine-start') {
            if (!selected.autonomous_allowed || !machineName.trim()) return;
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

    const summary = selected ? productionSummary(selected) : null;
    const validReport = quantity.trim() !== '' && Number.isInteger(Number(quantity)) && Number(quantity) >= 0 &&
        scrapQuantity.trim() !== '' && Number.isInteger(Number(scrapQuantity)) && Number(scrapQuantity) >= 0 && Number(quantity) + Number(scrapQuantity) > 0 &&
        Number(quantity) + Number(scrapQuantity) <= (selected ? available(selected) : 0) &&
        (Number(scrapQuantity) === 0 || Boolean(scrapReason.trim()));
    const primary = !selected || terminal || blocked ? null : ownMachine ? { action: 'machine-stop', label: 'Terminer le cycle machine' } :
        ownActive ? { action: 'complete', label: 'Déclarer une quantité terminée' } :
        canJoin ? { action: 'join', label: 'Rejoindre la tâche' } :
        !running(selected) && !assignedParticipant && !ownOtherActive && available(selected) > 0 ?
            { action: 'start', label: selected.status === 'PAUSED' ? 'Reprendre' : 'Démarrer' } : null;
    const openReport = () => { setDialog('complete'); setQuantity(''); setScrapQuantity('0'); setScrapReason(''); };

    useEffect(() => {
        if (dialog && selected) {
            if (!actionDrawer.current?.open) actionDrawer.current?.showModal();
            formRef.current?.querySelector('select, input, textarea')?.focus();
        } else actionDrawer.current?.close();
    }, [dialog, selected?.id]);

    if (!canView) return <main className="p-6"><h1>Mes tâches opérateur</h1><p>Accès non autorisé.</p><Button variant="secondary" onClick={logout}>Déconnexion</Button></main>;
    return (
        <main className={`mmg-operator-simple operator-workstation operator-fullboard ${user?.kiosk ? 'mmg-operator-kiosk' : ''} min-h-screen bg-slate-100 p-4 md:p-8 text-slate-900`}>
            <header className="operator-page-header" aria-hidden={Boolean(dialog)}>
                <div className="operator-identity"><h1 className="text-3xl font-bold">Mes tâches opérateur</h1><p>{user?.display_name || user?.username}{user?.kiosk && ' · Mon espace atelier'}</p><p className="operator-live-state operator-connection" role="status">{!online ? 'Hors ligne — actions indisponibles' : tasksQuery.isError ? 'Synchronisation à rétablir' : socketConnected ? 'Connecté en direct' : 'Synchronisation périodique'}</p></div>
            <div className="operator-workstation-tools"><Button variant="secondary" className="operator-open-tasks" onClick={() => taskDrawer.current?.showModal()}>Mes fiches ({tasks.length})</Button><Button variant="secondary" className="operator-options-trigger" onClick={() => optionsDrawer.current?.showModal()}>Options</Button><dialog ref={optionsDrawer} className="operator-options-dialog" aria-label="Options opérateur"><h2>Options opérateur</h2><div className="operator-sync flex flex-wrap gap-3 items-center mb-4 text-sm" role="status">
                
                <span>Dernière synchronisation : {tasksQuery.data?.fetchedAt ? new Date(tasksQuery.data.fetchedAt).toLocaleTimeString('fr-FR') : 'en attente'}</span>
                <Button variant="quiet" busy={pending} className="min-h-11" disabled={!online || tasksQuery.isFetching || pending} onClick={() => { void refetch(); void queryClient.invalidateQueries({ queryKey: ['workshop', 'production-goals'] }); }}>Actualiser</Button>
            </div><Button variant="secondary" onClick={() => optionsDrawer.current?.close()}>Fermer les options</Button></dialog></div>
                <div className="operator-session-controls">
                    {!user?.kiosk && <Button variant="secondary" onClick={() => navigate(`/dashboard/${encodeURIComponent(firstStationCode)}`)}>Postes atelier</Button>}
                    <Button variant="secondary" className={`${buttonStyle} bg-white`} disabled={user?.kiosk && (pending || lotBusy || Boolean(attempt.current))} onClick={user?.kiosk ? returnToKiosk : logout}>{user?.kiosk ? 'Terminé sur cet écran' : 'Déconnexion'}</Button>
                    {user?.kiosk && <p className="text-sm">{pending || attempt.current ? 'Enregistrement à confirmer : restez sur cet écran avant de le libérer.' : 'Retour accueil après 90 s sans interaction. La tâche continue.'}</p>}
                </div>
            </header>

            {tasksQuery.isError && <Alert tone="error" className="mb-4" description="Synchronisation impossible. Les informations affichées peuvent être anciennes. Réessayez avec Actualiser." />}
            {failure && !dialog && <Alert tone="error" className="mb-4"><p>{failure}</p>{attempt.current && <Button variant="secondary" busy={pending} className={`${buttonStyle} bg-white mt-2`} disabled={pending || !online} onClick={() => void execute(attempt.current)}>Réessayer la même action</Button>}</Alert>}
            {notice && <Alert tone="success" description={notice} />}
            <section aria-label="Vigilance chronomètres">{tasks.filter(task => task.timer_monitors?.length).map(task => <div key={task.id}><WorkshopTimerAlerts task={task} /></div>)}</section>
            {tasks.some(task => task.machine_running) && <section aria-label="Cycles machine en cours" className="mb-5 rounded-xl border border-indigo-200 bg-indigo-50 p-4">
                <h2 className="font-bold">Cycles machine en cours</h2>
                <p className="text-sm mb-2">Ces cycles continuent pendant votre travail sur une autre commande.</p>
                <div className="flex flex-wrap gap-2">{tasks.filter(task => task.machine_running).map(task => <Button variant="secondary" busy={pending} key={task.id} className={`${buttonStyle} bg-white text-indigo-900`} disabled={disabled} onClick={() => { setSelectedId(task.id); setDialog(null); setStation(''); setTeam(''); setNotice(''); setFailure(null); }}>{task.machine_name} · {task.order_reference} / {task.position_reference}</Button>)}</div>
            </section>}

            <WorkshopOperatorLot tasks={tasks} selected={selected} user={user} onSelect={selectOperation} onSaved={() => queryClient.invalidateQueries({ queryKey: ['workshop'] })} onLockChange={onLotLockChange} fetchedAt={tasksQuery.data?.fetchedAt} disabled={pending || tasksQuery.isError || !online} />
            <div className="mmg-operation-workspace grid lg:grid-cols-[minmax(260px,1fr)_2fr] gap-6">
                <dialog ref={taskDrawer} className="operator-task-dialog" aria-label="Mes fiches"><Button variant="secondary" className="operator-close-tasks" onClick={() => taskDrawer.current?.close()}>Fermer les fiches</Button><section id="operator-task-list" aria-label="Mes opérations" className="operator-task-panel space-y-3"><h2>Mes tâches</h2>
            <div className="operator-filters flex flex-wrap gap-4 mb-5">
                <label>Poste<select aria-label="Poste" className="block min-h-12 rounded-lg p-3" value={station} onChange={event => setStation(event.target.value)}><option value="">Tous</option>{[...new Set(tasks.map(task => task.station).filter(Boolean))].map(code => <option key={code} value={code}>{tasks.find(task => task.station === code)?.station_name || code}</option>)}</select></label>
                <label>Équipe<select aria-label="Équipe" className="block min-h-12 rounded-lg p-3" value={team} onChange={event => setTeam(event.target.value)}><option value="">Toutes</option>{[...new Set(tasks.map(task => task.team).filter(Boolean))].map(name => <option key={name}>{name}</option>)}</select></label>
            </div>
                    {tasksQuery.isLoading && <p>Chargement des tâches…</p>}
                    {!tasksQuery.isLoading && !tasksQuery.isError && visibleTasks.length === 0 && <p>Aucune tâche pour ces filtres.</p>}
                    <div className="operator-task-views" aria-label="Affichage des tâches">
                        {[['ready', 'À faire'], ['waiting', 'En attente'], ['done', 'Terminées'], ['all', 'Toutes les tâches']].map(([value, label]) => <button type="button" key={value} aria-pressed={taskView === value} onClick={() => setTaskView(value)}>{label} ({filteredTasks.filter(task => inView(task, value)).length})</button>)}
                    </div>
                    {orderGroups.map(group => <div key={group.key} className="operator-order-group">
                        <h3>Commande {group.tasks[0].order_reference}</h3><div aria-label="Lots du chantier">{[...new Set(group.tasks.map(t=>t.station))].map(code=>{const members=group.tasks.filter(t=>t.station===code);return members.length>1&&<Button type="button" variant="secondary" key={code} disabled={pending||lotBusy||Boolean(attempt.current)} onClick={()=>{selectOperation(members[0].id);taskDrawer.current?.close();}}>Lot · {members[0].station_name||code} · {members.length} positions</Button>;})}</div>
                        {group.tasks.map(task => <button key={task.id} disabled={pending || Boolean(attempt.current)} aria-label={`${task.order_reference} / ${task.position_reference} ${stationLabel(task)} · ${relayStatus(task)} · ${task.completed_quantity || 0} / ${task.quantity} pièces · Affecté à : ${task.assigned_to || 'équipe'}`} aria-pressed={task.id === selectedId} onClick={() => { selectOperation(task.id); taskDrawer.current?.close(); }} className={`operator-task-choice ${urgencyClass(signalsFor(task))}`}>
                            <strong>{stationLabel(task)}</strong>
                            <span>Position {task.position_reference} · {task.material || task.station?.split('_')[0]}</span>
                            <WorkshopSignalBadges signals={signalsFor(task)} className="my-1.5" />
                            <span>{task.completed_quantity || 0} / {task.quantity} pièces réalisées{task.machine_running && task.machine_name ? ` · ${task.machine_name}` : ''}</span>
                            {!finished(task) && <span className="operator-available">{available(task)} pièce(s) disponible(s)</span>}
                        </button>)}
                    </div>)}
                </section></dialog>
                <div className="operator-detail-column">
                <section aria-label="Opération sélectionnée" className="bg-white p-5 md:p-8 rounded-2xl">
                    {!selected ? <p>Sélectionnez une tâche pour commencer.</p> : <>
                        <WorkshopTimerAlerts task={{ ...selected, timer_monitors: [] }} />
                        {bureauChanged && !dialog && <Alert tone="warning" announcement="assertive"><p className="font-bold">Consignes modifiées pendant votre consultation. Vérifiez la priorité et la date avant de poursuivre.</p><Button variant="quiet" className="min-h-11" onClick={() => setBureauChanged(false)}>Consignes relues</Button></Alert>}<div className="operator-task-heading"><p className="operator-station">{stationLabel(selected)}</p><h2 className="text-2xl font-bold mb-2">{selected.order_reference} / {selected.position_reference}</h2><Button variant="secondary" className="operator-change-task" onClick={() => taskDrawer.current?.showModal()}>Choisir une autre tâche</Button></div>
                        <WorkshopSignalBadges signals={signalsFor(selected)} />
                        <div className="mmg-execution-zone"><section aria-label="Fiche technique de la position" className="my-5"><h3 className="font-bold mb-2">Fiche technique de la position</h3><WorkshopPositionCard key={selected.id} position={{ ...selected, reference: selected.position_reference, id: selected.position_id }} showOperations={false} prominent /></section><div className="operator-production-pane"><section aria-label="Prochaine action" className="operator-primary-zone">{blocked && <Alert tone="error" className="operator-block-state" description="Le chef d’atelier doit lever ce blocage avant reprise." />}{selected.issue_notes && <p className="operator-issue-notes">Blocage : {selected.issue_notes}</p>}
                        <section aria-label="Bilan de production" className="operator-production-summary"><h3 className="sr-only">Bilan à ce poste</h3>
                            {[[summary.good, 'Pièces bonnes', 'operator-good'], [summary.remaining, 'Restantes à faire', 'operator-remaining'], [summary.scrap, 'Rebuts cumulés', 'operator-scrap']].map(([count, label, style]) => <div key={label} className={`rounded-xl p-3 ${style}`}><strong className="block text-3xl">{count}</strong><span className="text-sm font-semibold">{label}</span></div>)}
                        </section><div className="operator-operation-progress"><progress aria-label="Avancement de l’opération" value={summary.good} max={Math.max(1, Number(selected.quantity) || 1)} /> <span>{summary.good} / {selected.quantity} · {selected.quantity > 0 ? Math.round(summary.good / selected.quantity * 100) : 0} %</span></div>

                            <p className="my-2 text-lg font-bold">{terminal ? 'Cette opération est terminée.' : blocked ? 'Attendre le contrôle du chef d’atelier.' : ownMachine ? 'Le cycle est autonome. Terminez-le avant le contrôle des pièces.' : ownActive ? 'Contrôler les pièces puis déclarer le résultat.' : ownParticipation ? 'Vous participez à cette opération. Votre temps est enregistré séparément.' : primary ? `${available(selected)} pièce(s) disponible(s). Consultez le croquis et les consignes, puis commencez.` : ownOtherActive ? 'Terminer ou mettre en pause votre autre tâche.' : 'Attendre les pièces du poste amont ou le responsable.'}</p>
                            {blocked && <Button variant="secondary" disabled className="operator-blocked-action">En attente du contrôle du chef</Button>}{primary && <Button variant="primary" busy={pending} className={`${buttonStyle} w-full bg-blue-700 text-xl text-white`} disabled={disabled || !can(actionPermissions[primary.action]) || (primary.action === 'complete' && available(selected) <= 0)} onClick={() => primary.action === 'complete' ? openReport() : submit(primary.action)}>{primary.label}</Button>}
                        </section>
                        <div className="operator-secondary-actions grid sm:grid-cols-2 gap-3">
                            {primary?.action !== 'start' && <Button variant="primary" busy={pending} className={`${buttonStyle} bg-blue-700 text-white`} disabled={disabled || terminal || blocked || running(selected) || assignedParticipant || ownOtherActive || available(selected) <= 0 || !can('planning:start')} onClick={() => submit('start')}>{selected.status === 'PAUSED' || blocked ? 'Reprendre' : 'Démarrer'}</Button>}
                            <Button variant="secondary" busy={pending} style={{ backgroundColor: "var(--mmg-warning-bg, #fef3c7)", color: "var(--mmg-warning-text, #78350f)" }} className={`${buttonStyle} bg-amber-100`} disabled={disabled || !ownActive || !can('planning:pause')} onClick={() => { setDialog('pause'); setReason(''); }}>Pause avec motif</Button>
                            {primary?.action !== 'complete' && <Button variant="primary" busy={pending} className={`${buttonStyle} bg-emerald-700 text-white`} disabled={disabled || !ownActive || available(selected) <= 0 || !can('planning:stop')} onClick={openReport}>Déclarer une quantité terminée</Button>}
                            <Button variant="secondary" busy={pending} style={{ backgroundColor: "var(--mmg-danger-bg, #fee2e2)", color: "var(--mmg-danger-text, #7f1d1d)" }} className={`${buttonStyle} bg-red-100 text-red-900`} disabled={disabled || !ownActive || !can('planning:report_issue')} onClick={() => { setDialog('issue'); setReason(''); }}>Signaler un blocage</Button>
                        </div>
                        <dialog ref={actionDrawer} className="operator-action-dialog" aria-label="Action de production" onCancel={event => { if (pending || attempt.current) event.preventDefault(); else setDialog(null); }}>{dialog && <form ref={formRef} className="operator-action-form mt-5 border rounded-xl p-4" onSubmit={event => { event.preventDefault(); submit(dialog); }}>
                            {failure && <Alert tone="error" className="mb-4"><p>{failure}</p>{attempt.current && <Button variant="secondary" busy={pending} className={`${buttonStyle} bg-white mt-2`} disabled={pending || !online} onClick={() => void execute(attempt.current)}>Réessayer la même action</Button>}</Alert>}<div className="operator-action-dialog-header"><h2>{dialog === 'complete' ? 'Déclarer la production' : dialog === 'machine-start' ? 'Cycle machine' : dialog === 'pause' ? 'Mettre en pause' : dialog === 'leave' ? 'Quitter la tâche' : 'Signaler un blocage'}</h2>{user?.kiosk && <Button variant="secondary" type="button" disabled={pending || Boolean(attempt.current)} onClick={returnToKiosk}>Terminé sur cet écran</Button>}</div>{bureauChanged && <Alert tone="warning" announcement="assertive"><p className="font-bold">Consignes modifiées pendant votre consultation. Vérifiez la priorité et la date avant de poursuivre.</p><Button variant="quiet" className="min-h-11" onClick={() => setBureauChanged(false)}>Consignes relues</Button></Alert>}{dialog === 'machine-start' ? <FormField controlId="workshop-machine-name" label="Identifiant de la machine" description="Utilisez toujours le même identifiant physique, par exemple SOUDEUSE-01. Votre chronomètre opérateur s’arrêtera ; seul le temps machine continuera."><Input className="min-h-14" required maxLength={120} value={machineName} disabled={pending || Boolean(attempt.current)} onChange={event => setMachineName(event.target.value)} /></FormField> : dialog === 'complete' ? <fieldset className="space-y-4" aria-label="Déclaration de production">
                                <legend className="text-xl font-bold">Pièces bonnes, rebuts et reste à produire</legend><p>{selected.order_reference} · Position {selected.position_reference} · {stationLabel(selected)}</p><p>Déjà réalisé : {summary.good} / {selected.quantity} · Disponible maintenant : {available(selected)}</p>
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
                        
                        

                        <section className="operator-time-followup"><h3>Temps et suivi</h3><section aria-label="Temps de l’opération" className="operator-time-summary">
                            <h3 className="operator-time-title">Temps de travail</h3>{selected.lot_times?.length>0&&<p>Temps individuel hors lots ; le temps commun du lot est affiché au-dessus.</p>}
                            <div><h3>Temps opérateur</h3><p aria-label="Temps actif">{formatTime(Number(selected.active_seconds || 0) + elapsed)}</p><p className="operator-time-help">Temps cumulé{ownActive ? ' · en cours' : ''}{!online || tasksQuery.isError ? ' · estimation depuis la dernière synchronisation' : ''}</p></div>
                            <div><h3>Temps machine</h3><p aria-label="Temps machine autonome">{formatTime(Number(selected.machine_seconds || 0) + machineElapsed)}</p><p className="operator-time-help">Temps autonome</p></div>
                        </section><p className="operator-estimate">Estimation du poste : {selected.estimated_minutes == null ? 'Non renseignée' : `${selected.estimated_minutes} min`}</p><div className="operator-progress-meta"><p>Réalisé : {selected.completed_quantity || 0} / {selected.quantity} pièces</p>
                        <p>Disponible en amont : {selected.available_quantity == null ? 'en attente de synchronisation' : `${available(selected)} pièce(s)`}</p></div></section></div><aside className="operator-goals-slot" aria-label="Mes objectifs de production"><WorkshopProductionGoals workstation />{next && <section aria-label="Relais vers le poste suivant" className="my-4 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
                            <h3 className="font-bold">Poste suivant · {stationLabel(next)}</h3>
                            <p>{relayOwner(next) || 'Sans opérateur'} · {relayStatus(next)}</p>
                            <p><strong>{next.available_quantity} pièce(s)</strong> disponible(s) à ce poste</p>
                            {canGoToNext && <Button variant="secondary" busy={pending} type="button" className={buttonStyle + ' bg-white text-blue-800 ring-1 ring-blue-300'}
                                disabled={disabled} onClick={() => { setStation(''); setTeam(''); selectOperation(next.id); }}>Passer au poste suivant</Button>}
                        </section>}{selected.last_scrap && <p className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-900">Dernier rebut : {selected.last_scrap.reason} · {selected.last_scrap.by}. Le reste à produire compte uniquement les pièces bonnes manquantes.</p>}

                        <WorkshopTechnicalDocumentsOperator key={selected.position_id} positionId={selected.position_id} username={user?.username} />
                        
                        <div className="operator-support-grid">
                        <section aria-label="Consignes du bureau" className="operator-guidance">
                            <h3 className="text-lg font-bold">Consignes du bureau</h3><section className="operator-followup"><h4>Affectation et priorité du poste</h4><p>Affecté à : {selected.assigned_to || 'équipe'} · Équipe : {selected.team || 'Sans équipe'} · Priorité opération : {selected.priority ?? '—'}</p></section>
                            
                            <section className="operator-followup"><h4>Priorité, date et révision</h4>                            <dl className="flex flex-wrap gap-5">
                                <div><dt>Priorité commande</dt><dd className="text-xl font-bold">{selected.order_priority ?? 'Non renseignée'}</dd></div>
                                <div><dt>Date attendue</dt><dd className="text-xl font-bold">{formatDate(selected.due_date)}</dd></div>
                            </dl>
                            <p className="text-sm text-slate-600">Révision {selected.revision ?? '—'} · Dernière modification : {formatDate(selected.updated_at, true)}{selected.updated_by ? ` · Par ${selected.updated_by}` : ''}</p></section>
                        </section>
                        
                        </div>
                        
                        {selected.machine_running && <Alert tone="info" className="mb-4">Cycle autonome en cours sur {selected.machine_name}, lancé par {selected.machine_operator}. Vous pouvez travailler sur une autre tâche. La fin du cycle ne valide aucune pièce automatiquement.</Alert>}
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

                        {selected.autonomous_allowed && <div className="mt-3 grid sm:grid-cols-2 gap-3">
                            <Button variant="primary" busy={pending} className={`${buttonStyle} bg-indigo-700 text-white`} disabled={disabled || !ownActive || activePeople > 1 || !can('planning:start')} onClick={() => { setDialog('machine-start'); setMachineName(''); }}>Lancer un cycle autonome</Button>
                            {primary?.action !== 'machine-stop' && <Button variant="secondary" busy={pending} className={`${buttonStyle} bg-indigo-100`} disabled={disabled || !ownMachine || !can('planning:stop')} onClick={() => submit('machine-stop')}>Terminer le cycle machine</Button>}
                        </div>}
                        {ownMachine && <p className="mt-2 text-sm">Après le cycle : reprenez le travail opérateur pour contrôler les pièces puis déclarer la quantité terminée.</p>}
</aside></div>
                    </>}
                </section>
                
                </div>
            </div>
        </main>
    );
}
