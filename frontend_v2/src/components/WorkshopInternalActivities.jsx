import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserMinus, UserRoundCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import { userHasPermission } from '../utils/roleNavigation';
import Alert from './ui/Alert';
import Button from './ui/Button';
import Input from './ui/Input';
import WorkshopSupervisorHeader from './WorkshopSupervisorHeader';

const endpoint = '/v2/workshop/internal-activities';
const fieldClass = 'block w-full rounded-lg border border-slate-400 bg-white px-3 py-2 text-slate-900';
const labels = {
    PENDING: 'À affecter', IN_PROGRESS: 'En cours', PAUSED: 'En pause',
    BLOCKED: 'Bloquée', COMPLETED: 'Terminée',
};
const statusColors = {
    PENDING: 'bg-blue-100 text-blue-900', IN_PROGRESS: 'bg-emerald-100 text-emerald-900',
    PAUSED: 'bg-amber-100 text-amber-950', BLOCKED: 'bg-red-100 text-red-900', COMPLETED: 'bg-slate-200 text-slate-900',
};

function statusLabel(activity) {
    return activity.status === 'PENDING' && activity.assignee_id ? 'Prête à démarrer' : labels[activity.status];
}

function ActivityStatus({ activity }) {
    return <span className={'rounded-full px-3 py-1 text-sm font-bold ' + statusColors[activity.status]}>{statusLabel(activity)}</span>;
}

function useActivityList(user, mine, workshop) {
    return useQuery({
        queryKey: ['workshop', 'internal-activities', user?.username, mine, workshop],
        // Cancel the old view's read before it can restore a removed assignment.
        queryFn: async ({ signal }) => (await api.get(endpoint, { signal, params: { mine, workshop } })).data,
        refetchInterval: 5000,
    });
}

function useActivityClock(activities) {
    const [now, setNow] = useState(Date.now);
    const running = activities.some(activity => activity.status === 'IN_PROGRESS');
    useEffect(() => {
        if (!running) return undefined;
        setNow(Date.now());
        const id = window.setInterval(() => setNow(Date.now()), 250);
        return () => window.clearInterval(id);
    }, [running]);
    return now;
}

function clock(activity, now, fetchedAt) {
    const seconds = activity.elapsed_seconds + (activity.status === 'IN_PROGRESS'
        ? Math.max(0, Math.floor((now - fetchedAt) / 1000)) : 0);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(value => String(value).padStart(2, '0')).join(':');
}

function useActivityWriter() {
    const client = useQueryClient();
    const [retry, setRetry] = useState(null);
    const busy = useRef(false);
    function refreshLists() {
        const queryKey = ['workshop', 'internal-activities'];
        // A previous personal list can still contain an enabled start button.
        client.removeQueries({ queryKey, type: 'inactive' });
        return client.invalidateQueries({ queryKey });
    }
    const mutation = useMutation({
        mutationFn: request => api.request({ method: request.method, url: endpoint + request.path, data: request.data, timeout: 15000 }),
        onSuccess: async (_result, request) => {
            setRetry(null);
            await refreshLists();
            request.after?.();
        },
        onError: async (error, request) => {
            const status = error.response?.status;
            if (!status || status >= 500) setRetry(request);
            else {
                setRetry(null);
                if (status === 409) await refreshLists();
            }
        },
        onSettled: () => { busy.current = false; },
    });

    function run(request) {
        if (busy.current) return;
        busy.current = true;
        mutation.mutate(request);
    }

    return {
        locked: mutation.isPending || Boolean(retry),
        retry: retry ? () => run(retry) : null,
        error: mutation.error,
        submit(method, path, data, after) {
            if (!retry) run({ method, path, after, data: { ...data, request_id: crypto.randomUUID() } });
        },
    };
}

function WriteNotice({ writer }) {
    if (!writer.error) return null;
    const detail = writer.error.response?.data?.detail;
    return <div className="space-y-2">
        <Alert tone="error">{writer.retry ? 'Enregistrement à confirmer. Réessayez la même action.' :
            typeof detail === 'string' ? detail : 'L’action a été refusée. Vérifiez la saisie et réessayez.'}</Alert>
        {writer.retry && <Button variant="secondary" onClick={writer.retry}>Réessayer la même action</Button>}
    </div>;
}

const newForm = { category: '', activity_type: '', title: '', instructions: '', estimated_minutes: '' };

function CreateActivity({ categories, writer, blocked, pliageOnly }) {
    const posts = categories.find(item => item.code === 'folding')?.types || [];
    const initial = pliageOnly ? { ...newForm, category: 'folding', activity_type: posts.length === 1 ? posts[0].code : '' } : newForm;
    const [form, setForm] = useState(initial);
    const types = categories.find(item => item.code === form.category)?.types || [];
    const update = (field, value) => setForm(previous => ({ ...previous, [field]: value }));

    return <details className="rounded-xl border border-slate-200 bg-white p-4" open>
        <summary className="cursor-pointer font-bold text-slate-900">{posts.length === 1 && pliageOnly && posts[0].code === 'folding' ? 'Créer une tâche de pliage' : pliageOnly ? 'Créer une tâche dans PLIAGE' : 'Créer une activité interne'}</summary>
        <form aria-label="Nouvelle activité interne" className="mt-4"
            onSubmit={event => {
                event.preventDefault();
                writer.submit('POST', '', { ...form, estimated_minutes: form.estimated_minutes ? Number(form.estimated_minutes) : null }, () => setForm(initial));
            }}>
            <fieldset disabled={blocked || writer.locked} className="grid gap-3 md:grid-cols-2">
                {pliageOnly && posts.length > 1 && <label>Poste
                    <select required className={fieldClass} value={form.activity_type} onChange={event => update('activity_type', event.target.value)}>
                        <option value="">Choisir un poste</option>
                        {posts.map(post => <option key={post.code} value={post.code}>{post.label}</option>)}
                    </select>
                </label>}
                {!pliageOnly && <>
                <label>Catégorie<select required className={fieldClass} value={form.category}
                    onChange={event => setForm({ ...form, category: event.target.value, activity_type: '' })}>
                    <option value="">Choisir une catégorie</option>
                    {categories.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}
                </select></label>
                <label>Type de tâche<select required className={fieldClass} value={form.activity_type} onChange={event => update('activity_type', event.target.value)}>
                    <option value="">Choisir un type de tâche</option>
                    {types.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}
                </select></label>
                </>}
                <label>Intitulé<Input required className="block w-full" value={form.title} maxLength={160} onChange={event => update('title', event.target.value)} /></label>
                <label>Durée estimée (minutes)<Input className="block w-full" type="number" min={1} max={1440} step={1} value={form.estimated_minutes}
                    onChange={event => update('estimated_minutes', event.target.value)} /></label>
                <label className="md:col-span-2">Consigne<textarea className={fieldClass} rows={2} maxLength={2000}
                    value={form.instructions} onChange={event => update('instructions', event.target.value)} /></label>
                <Button type="submit" className="justify-self-start" disabled={!form.title.trim() || !form.activity_type}>Créer la tâche</Button>
            </fieldset>
        </form>
    </details>;
}

function AssignActivity({ activity, operators, writer, blocked, supervisor }) {
    const [operator, setOperator] = useState('');
    const disabled = writer.locked || blocked;
    const pliage = activity.category === 'folding' && supervisor;
    const me = pliage && operators.find(item => item.username === supervisor.username);
    const assigned = Boolean(activity.assignee_id);

    function assign(id) {
        writer.submit('PATCH', '/' + activity.id + '/assignment',
            { revision: activity.revision, operator_id: id }, () => setOperator(''));
    }

    function unassign() {
        if (activity.assignee_id !== me?.id && !window.confirm(
            'Retirer l’affectation de ' + activity.assignee + ' pour « ' + activity.title + ' » ?'
        )) return;
        writer.submit('POST', '/' + activity.id + '/unassign',
            { revision: activity.revision }, () => setOperator(''));
    }

    return <form className="mt-3 flex flex-wrap items-end gap-3" aria-label={'Affectation de ' + activity.title}
        onSubmit={event => {
            event.preventDefault();
            if (operator) assign(Number(operator));
        }}>
        {me && !assigned && <Button className="min-h-12" type="button" disabled={disabled}
            onClick={() => assign(me.id)}>
            <UserRoundCheck size={20} aria-hidden="true" /> Me l’attribuer
        </Button>}
        <label className="min-w-0 max-w-full">Opérateur<select required className={fieldClass} value={operator} disabled={disabled}
            onChange={event => setOperator(event.target.value)}>
            <option value="">Choisir un opérateur</option>
            {operators.map(item => <option key={item.id} value={item.id}>{item.label} · {item.username}</option>)}
        </select></label>
        <Button type="submit" disabled={disabled || !operator || Number(operator) === activity.assignee_id}>
            {assigned ? 'Réaffecter' : 'Affecter'}
        </Button>
        {pliage && assigned && <Button className="min-h-12" type="button" variant="secondary" disabled={disabled}
            onClick={unassign}>
            <UserMinus size={20} aria-hidden="true" /> Retirer l’affectation
        </Button>}
    </form>;
}

function ReasonAction({ label, confirm, writer, blocked, onSubmit }) {
    const [reason, setReason] = useState('');
    return <form className="flex flex-wrap items-end gap-3" aria-label={label} onSubmit={event => {
        event.preventDefault();
        onSubmit(reason.trim());
    }}>
        <label className="grow">Motif<Input className="block w-full" required maxLength={1000} value={reason} disabled={writer.locked || blocked}
            onChange={event => setReason(event.target.value)} /></label>
        <Button type="submit" disabled={writer.locked || blocked || !reason.trim()}>{confirm}</Button>
    </form>;
}

export function InternalActivitiesManager({ user, workshop, onDraftChange }) {
    const pliageOnly = workshop === 'PLIAGE';
    const query = useActivityList(user, false, workshop);
    const catalog = useQuery({ queryKey: ['workshop', 'internal-activities-catalog', user?.username, workshop],
        queryFn: async () => (await api.get(endpoint + '/catalog', { params: { workshop } })).data });
    const writer = useActivityWriter();
    const [category, setCategory] = useState('');
    useEffect(() => { onDraftChange?.({ dirty: false, busy: writer.locked }); }, [writer.locked, onDraftChange]);
    const activities = query.data || [];
    const now = useActivityClock(activities);
    const displayed = activities.filter(activity => !category || activity.category === category);
    const sections = [
        ['Activités à suivre', displayed.filter(activity => activity.status !== 'COMPLETED')],
        ['Activités terminées', displayed.filter(activity => activity.status === 'COMPLETED')],
    ];

    return <section aria-label="Activités internes" className="space-y-4">
        {!pliageOnly && <div><h2 className="text-xl font-bold">Activités internes</h2><p className="text-slate-700">Suivi des tâches d’exploitation et du temps passé dans l’atelier.</p></div>}
        {(query.isError || catalog.isError) && <Alert tone="error">La synchronisation des activités internes a échoué. Les actions reprendront après actualisation.</Alert>}
        <WriteNotice writer={writer} />
        {catalog.data?.categories.length > 0 && <CreateActivity categories={catalog.data.categories} writer={writer} pliageOnly={pliageOnly} blocked={query.isError || catalog.isError} />}
        {pliageOnly && catalog.data?.categories.length === 0 && <p>Configurez les postes de l’atelier PLIAGE pour créer une activité.</p>}
        {catalog.data && !pliageOnly && <label className="block max-w-sm">Filtrer par catégorie<select className={fieldClass} value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">Toutes les catégories</option>
            {catalog.data.categories.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}
        </select></label>}
        {query.isPending ? <p role="status">Chargement des activités…</p> : sections.map(([title, items]) =>
            <section key={title} aria-label={title} className="space-y-3">
                <h3 className="font-bold text-slate-900">{title}</h3>
                {!items.length && <p className="text-slate-600">Aucune activité dans cette liste.</p>}
                {items.map(item => <article aria-label={item.title} key={item.id} className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-bold">{item.title}</h4><ActivityStatus activity={item} /></div>
                    <p className="mt-2 text-sm text-slate-700">{item.station_label || item.category_label} · {item.type_label}</p>
                    {item.instructions && <p className="mt-2 whitespace-pre-wrap">{item.instructions}</p>}
                    <p className="mt-2">Opérateur {item.assignee || 'à choisir'} · Temps passé <strong aria-label="Temps passé">{clock(item, now, query.dataUpdatedAt)}</strong>
                        {item.estimated_minutes && <> · Prévu {item.estimated_minutes} min</>}</p>
                    {item.reason && <p className="mt-1 text-slate-700">Motif · {item.reason}</p>}
                    {item.status === 'PENDING' && catalog.data && <AssignActivity key={item.revision} activity={item} supervisor={pliageOnly ? user : null} operators={item.category === 'folding'
                        ? catalog.data.operators.filter(operator => item.station_code === 'PLIAGE_COUPE' ? operator.pliage_cutting : operator.pliage)
                        : catalog.data.operators.filter(operator => !operator.pliage_only)}
                        writer={writer} blocked={query.isError || catalog.isError} />}
                    {item.status === 'BLOCKED' && <div className="mt-3"><ReasonAction label="Levée du blocage" confirm="Lever le blocage" writer={writer} blocked={query.isError}
                        onSubmit={reason => writer.submit('POST', '/' + item.id + '/unblock', { revision: item.revision, reason })} /></div>}
                </article>)}
            </section>)}
    </section>;
}

export function WorkshopPliagePage() {
    const { user, logout } = useAuth();
    const navigate = useNavigate();

    return (
        <main className="mmg-supervisor-workspace" data-mmg-brand-view="workshop_supervisor">
            <WorkshopSupervisorHeader title="Atelier Pliage" subtitle={`Responsable Pliage · ${user.username}`}
                onExit={() => {
                    logout();
                    navigate('/login', { replace: true });
                }} />
            <div className="mmg-supervisor-frame mmg-supervisor-content">
                <InternalActivitiesManager user={user} workshop="PLIAGE" />
            </div>
        </main>
    );
}

export function InternalActivitiesOperator({ embedded = false, workshop, onDraftChange }) {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const query = useActivityList(user, true);
    const writer = useActivityWriter();
    const [selectedId, setSelectedId] = useState(null);
    const [reasonAction, setReasonAction] = useState(null);
    const allActivities = query.data || [];
    const activities = allActivities.filter(item => (item.category === 'folding') === (workshop === 'PLIAGE'));
    const running = allActivities.find(item => item.status === 'IN_PROGRESS');
    const selected = activities.find(item => item.id === selectedId)
        || activities.find(item => item.id === running?.id) || activities[0];
    const now = useActivityClock(activities);
    const controlsDisabled = writer.locked || query.isError;
    const Heading = embedded ? 'h2' : 'h1';
    const clockLock = useRef(false);
    clockLock.current = writer.locked;
    useEffect(() => { onDraftChange?.({ dirty: Boolean(reasonAction), busy: writer.locked }); }, [reasonAction, writer.locked, onDraftChange]);

    useEffect(() => {
        if (!user?.kiosk) return undefined;
        let lastActivity = Date.now();
        const activity = () => { lastActivity = Date.now(); };
        const events = ['pointerdown', 'keydown', 'wheel'];
        for (const event of events) window.addEventListener(event, activity);
        const timer = window.setInterval(() => {
            if (!clockLock.current && Date.now() - lastActivity >= 90000) {
                logout();
                navigate('/atelier', { replace: true });
            }
        }, 1000);
        return () => {
            window.clearInterval(timer);
            for (const event of events) window.removeEventListener(event, activity);
        };
    }, [user?.username, user?.kiosk, navigate, logout]);

    const can = permission => userHasPermission(user, permission);
    function act(action, reason) {
        writer.submit('POST', '/' + selected.id + '/' + action, { revision: selected.revision, reason }, () => {
            setSelectedId(selected.id);
            setReasonAction(null);
        });
    }

    return <main className={embedded ? 'mmg-supervisor-internal-operator' : 'min-h-dvh bg-slate-50 p-4 text-slate-900 md:p-8'}>
        <div className={embedded ? undefined : 'mx-auto max-w-6xl'}>
            <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
                <div><Heading className="text-2xl font-black md:text-3xl">{workshop === 'PLIAGE' ? 'Mes tâches de Pliage' : 'AUTRES · Activités internes'}</Heading><p>{user?.display_name || user?.username}</p></div>
                {!embedded && <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" className="min-h-12" disabled={writer.locked} onClick={() => navigate('/workshop/tasks')}>Mes fiches de fabrication</Button>
                    <Button className="min-h-12" disabled={writer.locked} onClick={() => { logout(); navigate('/atelier', { replace: true }); }}>Terminé sur cet écran</Button>
                </div>}
            </header>
            {query.isError && <Alert tone="error">Connexion indisponible. Le chronomètre actif continue jusqu’à la prochaine action confirmée.</Alert>}
            <WriteNotice writer={writer} />
            {running && !activities.includes(running) && <Alert tone="warning">
                Une activité est en cours dans l’autre atelier.
                {!embedded && <Button variant="secondary" disabled={writer.locked} onClick={() =>
                    navigate('/workshop/tasks?atelier=' + (running.category === 'folding' ? 'PLIAGE' : 'AUTRES'))}>
                    Ouvrir la tâche en cours
                </Button>}
            </Alert>}
            {query.isPending ? <p role="status">Chargement des activités…</p> : !selected ? <p>Aucune activité interne attribuée.</p> :
                <div className="grid items-start gap-4 md:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]">
                    <nav aria-label="Mes activités internes" className="grid gap-2">
                        {activities.map(item => <Button key={item.id} variant={item.id === selected.id ? 'primary' : 'secondary'}
                            className="min-h-12 w-full justify-start text-left" aria-pressed={item.id === selected.id} disabled={writer.locked}
                            onClick={() => { setSelectedId(item.id); setReasonAction(null); }}>{item.title} · {statusLabel(item)}</Button>)}
                    </nav>
                    <article aria-label="Fiche de l’activité interne" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 md:p-6">
                        <div className="flex items-start justify-between gap-3"><h2 className="text-xl font-black md:text-2xl">{selected.title}</h2><ActivityStatus activity={selected} /></div>
                        <p>{selected.station_label || selected.category_label} · {selected.type_label}</p>
                        {selected.instructions && <p className="whitespace-pre-wrap">{selected.instructions}</p>}
                        <div className="rounded-xl bg-blue-50 p-4"><p className="font-bold">Temps passé</p><p aria-label="Chronomètre de l’activité" className="text-4xl font-black tabular-nums text-blue-900">{clock(selected, now, query.dataUpdatedAt)}</p>
                            {selected.estimated_minutes && <p>Durée estimée · {selected.estimated_minutes} min</p>}</div>
                        {selected.reason && <p>Motif · {selected.reason}</p>}
                        <div className="flex flex-wrap gap-3">
                            {['PENDING', 'PAUSED'].includes(selected.status) && <Button className="min-h-12" disabled={controlsDisabled || Boolean(running) || !can('planning:start')}
                                onClick={() => act('start')}>{selected.status === 'PAUSED' ? 'Reprendre' : 'Démarrer'}</Button>}
                            {selected.status === 'IN_PROGRESS' && <>
                                <Button className="min-h-12" disabled={controlsDisabled || !can('planning:stop')} onClick={() => act('complete')}>Terminer l’activité</Button>
                                <Button className="min-h-12" variant="secondary" disabled={controlsDisabled || !can('planning:pause')} onClick={() => setReasonAction('pause')}>Mettre en pause</Button>
                                <Button className="min-h-12" variant="danger" disabled={controlsDisabled || !can('planning:report_issue')} onClick={() => setReasonAction('block')}>Signaler un blocage</Button>
                            </>}
                            {selected.status === 'BLOCKED' && <Alert tone="warning">En attente du chef d’atelier.</Alert>}
                            {selected.status === 'COMPLETED' && <p role="status" className="font-bold text-emerald-900">Activité terminée. Le temps a été enregistré.</p>}
                        </div>
                        {reasonAction && selected.status === 'IN_PROGRESS' && <ReasonAction key={reasonAction}
                            label={reasonAction === 'pause' ? 'Motif de la pause' : 'Motif du blocage'} confirm="Confirmer"
                            writer={writer} blocked={controlsDisabled} onSubmit={reason => act(reasonAction, reason)} />}
                    </article>
                </div>}
        </div>
    </main>;
}
