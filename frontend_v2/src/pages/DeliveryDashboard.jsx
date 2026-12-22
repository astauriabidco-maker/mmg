import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
    AlertTriangle,
    ArrowRight,
    Calendar,
    CheckCircle,
    Clock,
    FileText,
    MapPin,
    Package,
    Plus,
    RefreshCw,
    Route,
    Search,
    ShieldCheck,
    Truck,
    User,
} from 'lucide-react';
import api, { API_BASE_URL } from '../services/api';
import { useAuth } from '../context/AuthContext';
import './logistics-workspace.css';
import { logisticsError, routePayload } from '../utils/logistics';

const LOGISTICS_VIEWS = {
    ship: { label: 'À expédier', eyebrow: 'File opérationnelle', icon: Package },
    routes: { label: 'Tournées', eyebrow: 'Planification chauffeur', icon: Truck },
    notes: { label: 'Bons de livraison', eyebrow: 'Référentiel expédition', icon: FileText },
    driver: { label: 'Chauffeur', eyebrow: 'Exécution terrain', icon: MapPin },
    returns: { label: 'Retours & anomalies', eyebrow: 'Contrôle livraison', icon: AlertTriangle },
};

const STATUS_META = {
    READY: { label: 'Prêt quai', className: 'bg-amber-50 text-amber-700 border-amber-100' },
    ASSIGNED: { label: 'Assigné', className: 'bg-blue-50 text-blue-700 border-blue-100' },
    IN_TRANSIT: { label: 'En tournée', className: 'bg-indigo-50 text-indigo-700 border-indigo-100' },
    DELIVERED: { label: 'Livré', className: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
    RETURNED: { label: 'Retourné', className: 'bg-orange-50 text-orange-700 border-orange-100' },
    ISSUE: { label: 'Anomalie', className: 'bg-red-50 text-red-700 border-red-100' },
    CANCELLED: { label: 'Annulé', className: 'bg-slate-100 text-slate-600 border-slate-200' },
};

const ROUTE_STATUS_META = {
    PLANNED: { label: 'Planifiée', className: 'bg-slate-100 text-slate-700 border-slate-200' },
    IN_TRANSIT: { label: 'En tournée', className: 'bg-indigo-50 text-indigo-700 border-indigo-100' },
    COMPLETED: { label: 'Terminée', className: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
};

const WORKFLOW_STAGES = [
    { id: 'ready', title: 'Préparer', helper: 'BL prêt, adresse et contact exploitables.', icon: Package },
    { id: 'route', title: 'Planifier', helper: 'Affecter chauffeur, véhicule et date.', icon: Route },
    { id: 'transit', title: 'Livrer', helper: 'Démarrer la tournée puis suivre le terrain.', icon: Truck },
    { id: 'proof', title: 'Prouver', helper: 'Signature ou preuve attachée au BL.', icon: ShieldCheck },
    { id: 'issue', title: 'Contrôler', helper: 'Retour, litige ou livraison bloquée traité.', icon: AlertTriangle },
];

const normalizeText = value => String(value || '').toLowerCase();

export default function DeliveryDashboard() {
    const { user } = useAuth();
    const canPlan = ['ADMIN', 'MANAGER'].includes(user?.role);
    const canManageFleet = ['ADMIN', 'MANAGER', 'SUPER_ADMIN'].includes(user?.role);
    const [searchParams, setSearchParams] = useSearchParams();
    const [readError, setReadError] = useState('');
    const [dispatch, setDispatch] = useState(null);
    const [dispatchRevision, refreshDispatch] = useState(0);
    const [dispatchError, setDispatchError] = useState('');
    const [dispatchLoading, setDispatchLoading] = useState(false);
    const [inspectingNote, setInspectingNote] = useState(null);
    const activeView = searchParams.get('logisticsMenu') || 'ship';
    const [routes, setRoutes] = useState([]);
    const [readyNotes, setReadyNotes] = useState([]);
    const [queue, setQueue] = useState({ summary: {}, items: [] });
    const [isLoading, setIsLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [showNewRouteModal, setShowNewRouteModal] = useState(false);
    const [routeError, setRouteError] = useState('');
    const [savingRoute, setSavingRoute] = useState(false);
    const [editingNote, setEditingNote] = useState(null);
    const [noteError, setNoteError] = useState('');
    const [savingNote, setSavingNote] = useState(false);
    const modalBusy = React.useRef(false);
    modalBusy.current = savingRoute || savingNote;
    const [newRouteData, setNewRouteData] = useState({
        driver_name: '',
        vehicle: '', fleet_vehicle_id: '', driver_user_id: '',
        planned_date: '',
        note_ids: [],
    });

    useEffect(() => {
        fetchData();
    }, []);

    const requestedNote = searchParams.get('bon');
    const openedNote = React.useRef(null);
    useEffect(() => {
        if (!requestedNote || openedNote.current === requestedNote) return;
        const note = readyNotes.find(n => String(n.id) === requestedNote);
        if (!note) return;
        openedNote.current = requestedNote;
        setNewRouteData(prev => ({ ...prev, note_ids: [note.id] }));
        setShowNewRouteModal(true);
    }, [requestedNote, readyNotes]);

    const fetchData = async () => {
        setIsLoading(true);
        setReadError('');
        try {
            const [resRoutes, resNotes, resQueue] = await Promise.all([
                api.get('/v2/logistics/routes'),
                api.get('/v2/logistics/notes/ready'),
                api.get('/v2/logistics/queue'),
            ]);
            setRoutes(resRoutes.data || []);
            setReadyNotes(resNotes.data || []);
            setQueue(resQueue.data || { summary: {}, items: [] });
        } catch (error) {
            setReadError('Impossible de charger la logistique. Les listes affichées peuvent être anciennes. Réessayez avec Actualiser.');
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        if (!showNewRouteModal || !newRouteData.planned_date || !canPlan) return;
        const controller = new AbortController();
        setDispatch(null); setDispatchError(''); setDispatchLoading(true);
        api.get('/v2/logistics/dispatch-options', { params: { planned_date: newRouteData.planned_date }, signal: controller.signal })
            .then(({ data }) => { if (!controller.signal.aborted) setDispatch(data); })
            .catch(error => { if (!controller.signal.aborted) setDispatchError(logisticsError(error)); })
            .finally(() => { if (!controller.signal.aborted) setDispatchLoading(false); });
        return () => controller.abort();
    }, [showNewRouteModal, newRouteData.planned_date, canPlan, dispatchRevision]);
    const selectedVehicle = dispatch?.vehicles.find(v => String(v.id) === String(newRouteData.fleet_vehicle_id));
    const selectedDriver = selectedVehicle?.drivers.find(d => String(d.id) === String(newRouteData.driver_user_id));
    const canCreate = canPlan && !isLoading && !readError && !dispatchLoading && selectedVehicle?.available && selectedDriver?.available && newRouteData.note_ids.length > 0;
    const filteredRoutes = routes.filter(route => {
        const text = [route.reference, route.driver_name, route.vehicle, ...(route.notes || []).flatMap(n => [n.reference, n.client_name, n.delivery_address])].join(' ').toLowerCase();
        return text.includes(searchTerm.toLowerCase());
    });

    useEffect(() => {
        if (!showNewRouteModal && !editingNote && !inspectingNote) return;
        const opener = document.activeElement;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const dialog = document.querySelector('.logistics-workspace [role="dialog"]');
        if (!dialog) return;
        const controls = () => [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(el => el.getClientRects().length);
        controls()[0]?.focus();
        const handleKey = event => {
            if (event.key === 'Escape' && !modalBusy.current) {
                event.preventDefault(); setShowNewRouteModal(false); setEditingNote(null); setInspectingNote(null);
            }
            if (event.key === 'Tab') {
                const items = controls(); const first = items[0], last = items[items.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
        };
        dialog.addEventListener('keydown', handleKey);
        return () => { document.body.style.overflow = previousOverflow; dialog.removeEventListener('keydown', handleKey); if (opener?.isConnected) opener.focus(); };
    }, [showNewRouteModal, Boolean(editingNote), Boolean(inspectingNote)]);

    const allNotes = useMemo(() => {
        const byId = new Map();
        readyNotes.forEach(note => byId.set(note.id, note));
        routes.forEach(route => (route.notes || []).forEach(note => byId.set(note.id, { ...note, route })));
        return Array.from(byId.values()).sort((a, b) => String(a.reference || '').localeCompare(String(b.reference || '')));
    }, [readyNotes, routes]);

    const queueItems = queue.items || [];
    const queueSummary = queue.summary || {};
    const plannedRoutes = routes.filter(route => route.status === 'PLANNED');
    const inTransitRoutes = routes.filter(route => route.status === 'IN_TRANSIT');
    const deliveredNotes = allNotes.filter(note => note.status === 'DELIVERED');
    const issueNotes = allNotes.filter(note => ['ISSUE', 'RETURNED', 'CANCELLED'].includes(note.status));
    const activeQueueItems = queueItems.filter(item => item.next_action !== 'CLOSE');

    const searchMatches = value => normalizeText(value).includes(normalizeText(searchTerm));
    const filteredQueueItems = activeQueueItems.filter(item => {
        if (!searchTerm) return true;
        return searchMatches(item.reference)
            || searchMatches(item.client_name)
            || searchMatches(item.delivery_address)
            || searchMatches(item.status)
            || searchMatches(item.next_action);
    });
    const filteredNotes = allNotes.filter(note => {
        if (!searchTerm) return true;
        return searchMatches(note.reference)
            || searchMatches(note.client_name)
            || searchMatches(note.delivery_address)
            || searchMatches(note.status);
    });

    const readyCount = queueSummary.ready_count ?? readyNotes.length;
    const assignedCount = queueSummary.assigned_count ?? allNotes.filter(note => note.status === 'ASSIGNED').length;
    const inTransitCount = queueSummary.in_transit_count ?? allNotes.filter(note => note.status === 'IN_TRANSIT').length;
    const deliveredCount = queueSummary.delivered_count ?? deliveredNotes.length;
    const issueCount = queueSummary.issue_count ?? issueNotes.length;
    const blockedCount = queueSummary.blocked_count || 0;
    const proofMissingCount = queueSummary.proof_missing_count || 0;

    const currentViewMeta = LOGISTICS_VIEWS[activeView] || LOGISTICS_VIEWS.ship;
    const CurrentIcon = currentViewMeta.icon;

    const changeView = view => setSearchParams({ view: 'logistics', logisticsMenu: view });

    const handleCreateRoute = async () => {
        if (savingRoute || !canCreate) return;
        setRouteError('');
        try {
            const payload = routePayload(newRouteData);
            setSavingRoute(true);
            await api.post('/v2/logistics/routes', payload);
            setShowNewRouteModal(false);
            setNewRouteData({ driver_name: '', vehicle: '', fleet_vehicle_id: '', driver_user_id: '', planned_date: '', note_ids: [] });
            fetchData();
        } catch (error) {
            setRouteError(logisticsError(error));
        } finally {
            setSavingRoute(false);
        }
    };

    const saveNote = async (restore = false) => {
        setNoteError('');
        setSavingNote(true);
        try {
            const response = await api.patch(`/v2/logistics/notes/${editingNote.id}`, restore
                ? { restore_from_source: true }
                : { delivery_address: editingNote.delivery_address, contact_phone: editingNote.contact_phone });
            if (restore) setEditingNote(response.data);
            else setEditingNote(null);
            await fetchData();
        } catch (error) {
            setNoteError(logisticsError(error));
        } finally {
            setSavingNote(false);
        }
    };

    const editNote = note => {
        setNoteError('');
        setEditingNote({ ...note, id: note.note_id || note.id });
    };

    const handleStartRoute = async routeId => {
        try {
            await api.post(`/v2/logistics/routes/${routeId}/start`);
            fetchData();
        } catch (error) {
            alert(error.response?.data?.detail || 'Erreur au démarrage de la tournée.');
        }
    };

    const statusBadge = status => {
        const meta = STATUS_META[status] || STATUS_META.READY;
        return <span className={`rounded-lg border px-2.5 py-1 text-[10px] font-black uppercase tracking-widest ${meta.className}`}>{meta.label}</span>;
    };

    const routeStatusBadge = status => {
        const meta = ROUTE_STATUS_META[status] || ROUTE_STATUS_META.PLANNED;
        return <span className={`rounded-lg border px-2.5 py-1 text-[10px] font-black uppercase tracking-widest ${meta.className}`}>{meta.label}</span>;
    };

    const renderQueueItem = item => {
        const actionLabels = {
            COMPLETE_DELIVERY_INFO: 'Compléter',
            ASSIGN_ROUTE: 'Planifier',
            START_ROUTE: 'Démarrer',
            COLLECT_SIGNATURE: 'Signature',
            ARCHIVE_PROOF: 'Preuve',
            HANDLE_ISSUE: 'Traiter',
        };
        const priorityClass = item.priority === 'CRITICAL'
            ? 'border-red-100 bg-red-50'
            : item.priority === 'URGENT'
                ? 'border-amber-100 bg-amber-50'
                : 'border-slate-200 bg-white';
        const handleQueueAction = () => {
            if (item.next_action === 'ASSIGN_ROUTE') {
                setNewRouteData(prev => ({
                    ...prev,
                    note_ids: item.note_id ? Array.from(new Set([...prev.note_ids, item.note_id])) : prev.note_ids,
                }));
                setShowNewRouteModal(true);
                return;
            }
            if (item.next_action === 'COMPLETE_DELIVERY_INFO') {
                editNote(item);
                return;
            }
            if (item.next_action === 'HANDLE_ISSUE') {
                changeView('returns');
                return;
            }
            if (item.next_action === 'COLLECT_SIGNATURE') {
                changeView('driver');
                return;
            }
            changeView('routes');
        };

        return (
            <div key={item.note_id} className={`rounded-2xl border p-4 shadow-sm ${priorityClass}`}>
                <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <p className="font-mono text-xs font-black text-blue-600">{item.reference}</p>
                            {statusBadge(item.status)}
                        </div>
                        <h3 className="mt-2 truncate text-lg font-black text-slate-950">{item.client_name}</h3>
                        <p className="mt-1 flex items-start gap-2 text-sm font-bold text-slate-500">
                            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                            {item.delivery_address || 'Adresse à compléter'}
                        </p>
                    </div>
                    <div className="rounded-xl border border-white/70 bg-white px-3 py-2 text-right shadow-sm">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Action</p>
                        <p className="text-sm font-black text-slate-900">{actionLabels[item.next_action] || 'Suivre'}</p>
                    </div>
                </div>
                {(item.blockers?.length > 0 || item.signals?.length > 0) && (
                    <div className="mt-4 flex flex-wrap gap-2">
                        {(item.blockers || []).map(blocker => (
                            <span key={blocker} className="rounded-lg border border-red-100 bg-white px-2.5 py-1 text-[10px] font-black uppercase tracking-widest text-red-600">{blocker.replaceAll('_', ' ')}</span>
                        ))}
                        {(item.signals || []).slice(0, 3).map(signal => (
                            <span key={signal} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[10px] font-black uppercase tracking-widest text-slate-500">{signal.replaceAll('_', ' ')}</span>
                        ))}
                    </div>
                )}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/70 pt-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                        {item.route_reference ? `${item.route_reference} · ${item.driver_name || 'Chauffeur à préciser'}` : 'Non assigné'}
                    </p>
                    <button onClick={handleQueueAction} className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-black text-white hover:bg-slate-800">
                        {actionLabels[item.next_action] || 'Ouvrir'} <ArrowRight className="ml-1 inline h-3.5 w-3.5" />
                    </button>
                </div>
            </div>
        );
    };

    const renderNoteCard = (note, actionLabel = 'Planifier') => (
        <div key={note.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <p className="font-mono text-xs font-black text-blue-600">{note.reference}</p>
                    <h3 className="mt-1 truncate text-lg font-black text-slate-950">{note.client_name}</h3>
                    <p className="mt-1 flex items-start gap-2 text-sm font-bold text-slate-500">
                        <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                        {note.delivery_address || 'Adresse non renseignée'}
                    </p>
                </div>
                {statusBadge(note.status)}
            </div>
            {note.delivery_notes && (
                <p className="mt-3 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs font-bold text-slate-600">{note.delivery_notes}</p>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                {['READY', 'ASSIGNED'].includes(note.status) && (
                    <button onClick={() => editNote(note)} className="text-sm font-bold text-blue-600">Coordonnées de livraison</button>
                )}
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                    {note.route?.reference ? `Tournée ${note.route.reference}` : 'Non assigné'}
                </p>
                {note.status === 'DELIVERED' && note.signature_path ? (
                    <a href={`${API_BASE_URL}/${note.signature_path}`} target="_blank" rel="noreferrer" className="rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-2 text-xs font-black text-emerald-700 hover:bg-emerald-100">
                        Voir signature
                    </a>
                ) : (
                    <button onClick={() => { if (note.status === 'READY' && canPlan) { setNewRouteData(prev => ({ ...prev, note_ids: [note.id] })); setShowNewRouteModal(true); } else setInspectingNote(note); }} className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-black text-white hover:bg-slate-800">
                        {note.status === 'READY' && canPlan ? 'Planifier' : 'Consulter'} <ArrowRight className="ml-1 inline h-3.5 w-3.5" />
                    </button>
                )}
            </div>
        </div>
    );

    const renderRouteCard = route => {
        const notes = route.notes || [];
        const delivered = notes.filter(note => note.status === 'DELIVERED').length;
        const progress = notes.length ? Math.round((delivered / notes.length) * 100) : 0;
        return (
            <div key={route.id} className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
                <div className="flex flex-col gap-4 border-b border-slate-100 bg-slate-50 px-5 py-4 xl:flex-row xl:items-center xl:justify-between">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-xl font-black text-slate-950">{route.reference}</h3>
                            {routeStatusBadge(route.status)}
                        </div>
                        <p className="mt-2 flex flex-wrap gap-4 text-sm font-bold text-slate-500">
                            <span className="inline-flex items-center gap-1"><Calendar className="h-4 w-4" /> {route.planned_date ? new Date(route.planned_date).toLocaleDateString('fr-FR') : 'Date non renseignée'}</span>
                            <span className="inline-flex items-center gap-1"><User className="h-4 w-4" /> {route.driver_name}</span>
                            <span className="inline-flex items-center gap-1"><Truck className="h-4 w-4" /> {route.vehicle}</span>
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                        <div className="rounded-xl border border-slate-200 bg-white px-4 py-2">
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Livré</p>
                            <p className="text-lg font-black text-slate-950">{delivered}/{notes.length}</p>
                        </div>
                        {route.status === 'PLANNED' && (
                            <button onClick={() => handleStartRoute(route.id)} className="rounded-xl bg-indigo-600 px-4 py-3 text-sm font-black text-white hover:bg-indigo-500">
                                Démarrer
                            </button>
                        )}
                        {route.status === 'IN_TRANSIT' && <a href="/driver" className="rounded-lg bg-indigo-600 px-4 py-3 text-sm font-bold text-white">Ouvrir la livraison chauffeur</a>}
                    </div>
                </div>
                <div className="p-5">
                    <div className="mb-4 h-2 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full bg-indigo-500" style={{ width: `${progress}%` }} />
                    </div>
                    <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                        {notes.map(note => (
                            <div key={note.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-3">
                                <div className="flex items-center justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="truncate font-black text-slate-900">{note.client_name}</p>
                                        <p className="truncate text-xs font-bold text-slate-500">{note.reference} · {note.delivery_address || 'Adresse non renseignée'}</p>
                                    </div>
                                    {note.status === 'DELIVERED' ? <CheckCircle className="h-5 w-5 shrink-0 text-emerald-500" /> : statusBadge(note.status)}
                                </div>
                            </div>
                        ))}
                        {notes.length === 0 && <p className="text-sm font-bold text-slate-400">Aucun BL assigné.</p>}
                    </div>
                </div>
            </div>
        );
    };

    const renderMainContent = () => {
        if (readError && !routes.length && !readyNotes.length) return <p className="py-6 text-slate-700">Les données sont indisponibles. Actualisez pour réessayer.</p>;
        if (isLoading) {
            return <div className="rounded-3xl border border-slate-200 bg-white py-20 text-center font-black text-slate-400">Chargement logistique...</div>;
        }
        if (activeView === 'routes') {
            return <div className="space-y-5">{filteredRoutes.map(renderRouteCard)}{filteredRoutes.length === 0 && <EmptyState icon={Truck} title="Aucune tournée" text="Créez une tournée depuis les BL prêts." />}</div>;
        }
        if (activeView === 'notes') {
            return <div className="grid grid-cols-1 gap-4 xl:grid-cols-2 2xl:grid-cols-3">{filteredNotes.map(note => renderNoteCard(note, 'Ouvrir'))}</div>;
        }
        if (activeView === 'driver') {
            const activeRoutes = filteredRoutes.filter(route => ['PLANNED', 'IN_TRANSIT'].includes(route.status));
            return <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">{activeRoutes.map(renderRouteCard)}{activeRoutes.length === 0 && <EmptyState icon={Truck} title="Aucune tournée active" text="Les tournées planifiées ou en cours apparaîtront ici." />}</div>;
        }
        if (activeView === 'returns') {
            return <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">{issueNotes.filter(note => filteredNotes.includes(note)).map(note => renderNoteCard(note, 'Consulter'))}{issueNotes.length === 0 && <EmptyState icon={CheckCircle} title="Aucune anomalie logistique" text="Les retours, annulations et problèmes de livraison seront visibles ici." />}</div>;
        }
        return (
            <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
                <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
                    <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">File expédition</p>
                    <h3 className="mt-1 text-2xl font-black text-slate-950">À traiter dans le bon ordre</h3>
                    <p className="mt-1 text-sm font-bold text-slate-500">La priorité est calculée depuis statut BL, tournée, adresse, contact et preuve de livraison.</p>
                    <div className="mt-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
                        {filteredQueueItems.map(renderQueueItem)}
                        {filteredQueueItems.length === 0 && <EmptyState icon={Package} title="Aucune action logistique urgente" text="Les BL prêts, anomalies et tournées en cours apparaîtront ici." />}
                    </div>
                </section>
                <aside className="space-y-4">
                    <DecisionPanel
                        readyCount={readyCount}
                        plannedCount={plannedRoutes.length}
                        issueCount={issueCount}
                        blockedCount={blockedCount}
                        proofMissingCount={proofMissingCount}
                    />
                    <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Lecture rapide</p>
                        <div className="mt-4 space-y-3">
                            {[
                                ['BL à planifier', readyCount],
                                ['Tournées en cours', inTransitRoutes.length],
                                ['Preuves manquantes', proofMissingCount],
                                ['Anomalies', issueCount],
                            ].map(([label, value]) => (
                                <div key={label} className="flex items-center justify-between rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3">
                                    <span className="text-sm font-black text-slate-600">{label}</span>
                                    <span className="text-xl font-black text-slate-950">{value}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                </aside>
            </div>
        );
    };

    return (
        <div className="logistics-workspace min-h-[calc(100vh-96px)] bg-slate-50">
            <div className="border-y border-slate-200 bg-white px-6 py-6 xl:px-8">
                <div className="flex flex-col gap-5 2xl:flex-row 2xl:items-center 2xl:justify-between">
                    <div>
                        
                        <div className="mt-2 flex items-center gap-3">
                            <CurrentIcon className="h-6 w-6 text-blue-600" />
                            <h2 className="text-3xl font-black text-slate-950">{currentViewMeta.label}</h2>
                        </div>
                        <p className="mt-1 text-sm text-slate-600">{activeView === 'driver' ? 'Supervision des tournées. Ouvrez la livraison chauffeur pour exécuter les étapes.' : 'Préparez les départs, affectez les moyens et suivez les livraisons.'}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                        {canManageFleet && <a href="/parc" className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-800">Gérer les véhicules</a>}
                         {canPlan && <button onClick={() => setShowNewRouteModal(true)} className="rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800">
                            <Plus className="mr-2 inline h-4 w-4" /> Nouvelle tournée
                        </button>}
                        <button onClick={fetchData} className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-black text-slate-600 hover:bg-slate-50">
                            <RefreshCw className="mr-2 inline h-4 w-4" /> Actualiser
                        </button>
                    </div>
                </div>
                <div className="mt-5 max-w-4xl">
                    <div className="relative">
                        <Search className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
                        <input value={searchTerm} onChange={event => setSearchTerm(event.target.value)} aria-label="Rechercher dans la logistique" placeholder="Rechercher une référence, un client, un chauffeur ou un véhicule…" className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3 pl-12 pr-4 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                </div>
            </div>

            <div className="px-6 py-5 xl:px-8">
                <details className="logistics-help">
                    <summary>Comprendre le parcours de livraison</summary>
                    <p>BL prêt → tournée → livraison → preuve → contrôle. MMG Auto gère la prise et la restitution du véhicule ; l’espace Chauffeur sert à exécuter les livraisons.</p>
                </details>
                {readError && <p role="alert" className="my-3 rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">{readError}</p>}
                <div className="logistics-counts mt-3 grid grid-cols-2 gap-2 xl:grid-cols-6">
                    {[
                        ['À expédier', readyCount, 'BL prêts', 'amber'],
                        ['Assignés', assignedCount, 'À charger', 'blue'],
                        ['En tournée', inTransitCount, 'Terrain', 'indigo'],
                        ['Livrés', deliveredCount, 'Clôturés', 'emerald'],
                        ['Preuves manquantes', proofMissingCount, 'À archiver', 'slate'],
                        ['Anomalies', issueCount, 'À traiter', issueCount ? 'red' : 'slate'],
                    ].map(([label, value, helper, tone]) => (
                        <div key={label} className={`rounded-2xl border p-4 ${tone === 'red' ? 'border-red-100 bg-red-50 text-red-700' : tone === 'emerald' ? 'border-emerald-100 bg-emerald-50 text-emerald-700' : tone === 'indigo' ? 'border-indigo-100 bg-indigo-50 text-indigo-700' : tone === 'blue' ? 'border-blue-100 bg-blue-50 text-blue-700' : tone === 'amber' ? 'border-amber-100 bg-amber-50 text-amber-700' : 'border-slate-200 bg-white text-slate-700'}`}>
                            <p className="text-[10px] font-black uppercase tracking-widest opacity-70">{label}</p>
                            <p className="mt-2 text-3xl font-black">{readError ? '—' : value}</p>
                            <p className="mt-1 text-xs font-bold opacity-80">{helper}</p>
                        </div>
                    ))}
                </div>

                <div className="mt-6">
                    {renderMainContent()}
                </div>
            </div>

            {inspectingNote && (
                <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/60 p-4">
                    <section role="dialog" aria-modal="true" aria-label="Détail du bon de livraison" className="w-full max-w-xl max-h-[90vh] overflow-auto rounded-xl bg-white p-6 space-y-3">
                        <h3 className="text-xl font-semibold">{inspectingNote.reference}</h3>
                        {statusBadge(inspectingNote.status)}
                        <p>{inspectingNote.client_name}</p><p>{inspectingNote.delivery_address || 'Adresse non renseignée'}</p>
                        <p>{inspectingNote.contact_phone || 'Contact non renseigné'}</p>
                        <p>{inspectingNote.delivery_notes || 'Aucune consigne renseignée.'}</p>
                        <p className="text-sm text-slate-600">Consultation uniquement. Aucun retour ou incident n’est résolu depuis cet écran.</p>
                        <button autoFocus onClick={() => setInspectingNote(null)} className="rounded-lg border px-4 py-3">Fermer</button>
                    </section>
                </div>
            )}
            {editingNote && (
                <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/60 p-4">
                    <section role="dialog" aria-modal="true" aria-label="Coordonnées de livraison" className="w-full max-w-xl space-y-4 rounded-lg bg-white p-6">
                        <h3 className="text-xl font-bold">{editingNote.reference} · Coordonnées de livraison</h3>
                        <label className="block text-sm font-bold">Adresse de livraison
                            <textarea aria-label="Adresse de livraison" value={editingNote.delivery_address || ''} onChange={event => setEditingNote({ ...editingNote, delivery_address: event.target.value })} className="mt-2 w-full rounded-lg border p-3" />
                        </label>
                        <label className="block text-sm font-bold">Téléphone de contact
                            <input aria-label="Téléphone de contact" value={editingNote.contact_phone || ''} onChange={event => setEditingNote({ ...editingNote, contact_phone: event.target.value })} className="mt-2 w-full rounded-lg border p-3" />
                        </label>
                        {noteError && <p role="alert" className="text-sm text-red-700">{noteError}</p>}
                        <button disabled={savingNote} onClick={() => saveNote(true)} className="text-sm font-bold text-blue-600">Reprendre les coordonnées du dossier</button>
                        <div className="flex justify-end gap-3">
                            <button disabled={savingNote} onClick={() => setEditingNote(null)} className="rounded-lg border px-4 py-2">Annuler</button>
                            <button disabled={savingNote} onClick={() => saveNote()} className="rounded-lg bg-blue-600 px-4 py-2 text-white">Enregistrer</button>
                        </div>
                    </section>
                </div>
            )}
            {showNewRouteModal && (
                <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
                    <div role="dialog" aria-modal="true" aria-label="Créer une tournée" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg bg-white shadow-2xl">
                        <div className="border-b border-slate-100 px-8 py-6">
                            
                            <h3 className="mt-1 text-2xl font-black text-slate-950">Créer une tournée</h3>
                        </div>
                        <div className="space-y-5 px-8 py-6">
                            <Field label="Date de livraison prévue">
                                <input aria-label="Date de livraison prévue" type="date" value={newRouteData.planned_date} onChange={event => { setDispatch(null); setNewRouteData(prev => ({ ...prev, planned_date: event.target.value, vehicle: '', driver_name: '', fleet_vehicle_id: '', driver_user_id: '' })); }} className="w-full rounded-xl border border-slate-300 p-3" />
                            </Field>
                            <p className="text-sm text-slate-600">Choisissez la date, puis un véhicule du parc et l’un de ses conducteurs autorisés. La disponibilité est contrôlée sur la journée entière.</p>
                            <button type="button" disabled={!newRouteData.planned_date || dispatchLoading} onClick={() => refreshDispatch(n => n + 1)} className="text-sm font-semibold text-blue-700 underline">Actualiser les disponibilités</button>
                            {dispatchLoading && <p role="status">Vérification des disponibilités…</p>}
                            {dispatchError && <p role="alert" className="text-red-800">{dispatchError} Actualisez les disponibilités pour réessayer.</p>}
                            <Field label="Véhicule du parc">
                                <select aria-label="Véhicule du parc" disabled={!dispatch || dispatchLoading} value={newRouteData.fleet_vehicle_id} onChange={event => {
                                    const vehicle = dispatch.vehicles.find(v => String(v.id) === event.target.value);
                                    setNewRouteData(prev => ({ ...prev, fleet_vehicle_id: vehicle ? vehicle.id : '', vehicle: vehicle ? `${vehicle.name} · ${vehicle.plate}` : '', driver_user_id: '', driver_name: '' }));
                                }} className="w-full rounded-xl border border-slate-300 p-3">
                                    <option value="">Sélectionner un véhicule</option>
                                    {(dispatch?.vehicles || []).map(v => <option key={v.id} value={v.id} disabled={!v.available}>{v.name} · {v.plate}{!v.available ? ` — ${v.reason}` : ''}</option>)}
                                </select>
                                {dispatch && !dispatch.vehicles.length && <p className="mt-2 text-sm">Aucun véhicule enregistré dans le parc.</p>}
                                {canManageFleet && <a href="/parc" target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm font-semibold text-blue-700 underline">Gérer les véhicules (nouvel onglet)</a>}
                            </Field>
                            <Field label="Conducteur autorisé">
                                <select aria-label="Conducteur autorisé" disabled={!selectedVehicle?.available} value={newRouteData.driver_user_id} onChange={event => {
                                    const driver = selectedVehicle.drivers.find(d => String(d.id) === event.target.value);
                                    setNewRouteData(prev => ({ ...prev, driver_user_id: driver ? driver.id : '', driver_name: driver ? `${driver.name} · ${driver.username}` : '' }));
                                }} className="w-full rounded-xl border border-slate-300 p-3">
                                    <option value="">Sélectionner un conducteur</option>
                                    {(selectedVehicle?.drivers || []).map(d => <option key={d.id} value={d.id} disabled={!d.available}>{d.name} · {d.username}{!d.available ? ` — ${d.reason}` : ''}</option>)}
                                </select>
                                {selectedVehicle && !selectedVehicle.drivers.length && <p className="mt-2 text-sm">Aucun conducteur avec PIN actif autorisé pour ce véhicule. Complétez sa fiche dans le parc.</p>}
                            </Field>
                            <Field label="BL à charger">
                                <div className="max-h-64 space-y-2 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-2">
                                    {readyNotes.map(note => (
                                        <label key={note.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-100 bg-white p-3 hover:border-blue-200">
                                            <input
                                                type="checkbox"
                                                className="h-4 w-4 rounded border-slate-300 text-blue-600"
                                                checked={newRouteData.note_ids.includes(note.id)}
                                                onChange={event => {
                                                    const ids = event.target.checked
                                                        ? [...newRouteData.note_ids, note.id]
                                                        : newRouteData.note_ids.filter(id => id !== note.id);
                                                    setNewRouteData({ ...newRouteData, note_ids: ids });
                                                }}
                                            />
                                            <div className="min-w-0">
                                                <p className="truncate font-black text-slate-900">{note.client_name}</p>
                                                <p className="truncate text-xs font-bold text-slate-500">{note.reference} · {note.delivery_address || 'Adresse non renseignée'}</p>
                                            </div>
                                        </label>
                                    ))}
                                    {readyNotes.length === 0 && <p className="p-6 text-center text-sm font-bold text-slate-400">Aucun BL prêt.</p>}
                                </div>
                            </Field>
                        </div>
                        {routeError && <p role="alert" className="px-8 py-3 text-sm font-bold text-red-700">{routeError}</p>}
                        <div className="flex justify-end gap-3 border-t border-slate-100 bg-slate-50 px-8 py-5">
                            <button disabled={savingRoute} onClick={() => setShowNewRouteModal(false)} className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-black text-slate-600 hover:bg-slate-50">Annuler</button>
                            <button disabled={savingRoute || !canCreate} onClick={handleCreateRoute} className="rounded-xl bg-blue-600 px-6 py-3 text-sm font-black text-white hover:bg-blue-500 disabled:opacity-50">{savingRoute ? 'Création...' : 'Créer la tournée'}</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

function Field({ label, children }) {
    return (
        <div>
            <label className="mb-1.5 block text-xs font-black uppercase tracking-widest text-slate-400">{label}</label>
            {children}
        </div>
    );
}

function EmptyState({ icon: Icon, title, text }) {
    return (
        <div className="col-span-full rounded-3xl border-2 border-dashed border-slate-200 bg-slate-50 py-16 text-center">
            <Icon className="mx-auto h-12 w-12 text-slate-300" />
            <h3 className="mt-4 text-lg font-black text-slate-700">{title}</h3>
            <p className="mt-1 text-sm font-bold text-slate-400">{text}</p>
        </div>
    );
}

function DecisionPanel({ readyCount, plannedCount, issueCount, blockedCount, proofMissingCount }) {
    const decision = issueCount > 0
        ? 'Traiter les anomalies avant de charger une nouvelle tournée.'
        : blockedCount > 0
            ? 'Compléter les BL bloqués avant planification.'
            : readyCount > 0
                ? 'Constituer une tournée avec les BL prêts au quai.'
                : proofMissingCount > 0
                    ? 'Archiver les preuves de livraison manquantes.'
                    : plannedCount > 0
                        ? 'Démarrer ou suivre les tournées planifiées.'
                        : 'Aucune action logistique urgente.';
    return (
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">Prochaine décision</p>
            <h3 className="mt-2 text-xl font-black text-slate-950">{decision}</h3>
            <div className="mt-5 space-y-3 text-sm font-bold text-slate-600">
                <p className="flex gap-2"><Package className="h-5 w-5 text-amber-500" /> Charger uniquement des BL prêts.</p>
                <p className="flex gap-2"><Truck className="h-5 w-5 text-indigo-500" /> Démarrer la tournée quand le camion est réellement parti.</p>
                <p className="flex gap-2"><Clock className="h-5 w-5 text-slate-400" /> Clôturer uniquement avec preuve ou anomalie qualifiée.</p>
            </div>
        </div>
    );
}
