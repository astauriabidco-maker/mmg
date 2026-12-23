import DeliveryWeek, {hhmm, slotText, today} from '../components/DeliveryWeek';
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
import { logisticsError, routePayload, mergeLogisticsNotes } from '../utils/logistics';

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
    const [filter, setFilter] = useState({ view: activeView, value: '' });
    const statusFilter = filter.view === activeView ? filter.value : '';
    const [page, setPage] = useState(0);
    const [routes, setRoutes] = useState([]);
    const [readyNotes, setReadyNotes] = useState([]);
    const [queue, setQueue] = useState({ summary: {}, items: [] });
    const [isLoading, setIsLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    useEffect(() => setPage(0), [activeView, statusFilter, searchTerm]);
    const [week, setWeek] = useState(today);
    const [detailRoute, setDetailRoute] = useState(null);
    const [editRoute, setEditRoute] = useState(null);
    const [startTime, setStartTime] = useState('08:00');
    const [endTime, setEndTime] = useState('12:00');
    const minutes = value => value ? Number(value.slice(0,2))*60 + Number(value.slice(3)) : null;
    const slot = {start_minute:minutes(startTime), end_minute:minutes(endTime)};
    const validSlot = slot.start_minute!=null && slot.end_minute>slot.start_minute;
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

    function closePlan(){
        setShowNewRouteModal(false); setEditRoute(null); setDispatch(null); setDispatchLoading(false);
        setRouteError(''); setDispatchError(''); setStartTime('08:00'); setEndTime('12:00');
        setNewRouteData({ driver_name:'', vehicle:'', fleet_vehicle_id:'', driver_user_id:'', planned_date:'', note_ids:[] });
    }
    function planDay(day,van,driver,route=null){
        setDispatch(null); setRouteError(''); setEditRoute(route);setDetailRoute(null);
        setStartTime(hhmm(route?.start_minute)||'08:00');setEndTime(hhmm(route?.end_minute)||'12:00');
        setNewRouteData({planned_date:day,vehicle:route?.vehicle||(van?van.name+' · '+van.plate:''),
            fleet_vehicle_id:route?.fleet_vehicle_id||van?.id||'',driver_name:route?.driver_name||'',
            driver_user_id:route?.driver_user_id||'', preferred:typeof driver==='number'?driver:null,
            note_ids:route?.notes?.map(n=>n.id)||[]});
        setShowNewRouteModal(true);
    }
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
        if (!showNewRouteModal || !newRouteData.planned_date || !canPlan || !validSlot) {setDispatchLoading(false);return;}
        const controller = new AbortController();
        setDispatch(null); setDispatchError(''); setDispatchLoading(true);
        api.get('/v2/logistics/dispatch-options', { params: { planned_date: newRouteData.planned_date, ...slot, exclude_route_id:editRoute?.id }, signal: controller.signal })
            .then(({ data }) => { if (!controller.signal.aborted) setDispatch(data); })
            .catch(error => { if (!controller.signal.aborted) setDispatchError(logisticsError(error)); })
            .finally(() => { if (!controller.signal.aborted) setDispatchLoading(false); });
        return () => controller.abort();
    }, [showNewRouteModal, newRouteData.planned_date, canPlan, dispatchRevision,startTime,endTime,editRoute]);
    const selectedVehicle = dispatch?.vehicles.find(v => String(v.id) === String(newRouteData.fleet_vehicle_id));
    const selectedDriver = selectedVehicle?.drivers.find(d => String(d.id) === String(newRouteData.driver_user_id));
    const canCreate = canPlan && validSlot && !isLoading && !readError && !dispatchLoading && selectedVehicle?.available && selectedDriver?.available && newRouteData.note_ids.length > 0;
    const filteredRoutes = routes.filter(route => {
        if (statusFilter && route.status !== statusFilter) return false;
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
                event.preventDefault(); closePlan(); setEditingNote(null); setInspectingNote(null);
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

    const allNotes = useMemo(() => mergeLogisticsNotes(readyNotes, routes, queue.items || []), [readyNotes, routes, queue]);

    const queueItems = queue.items || [];
    const queueSummary = queue.summary || {};
    const plannedRoutes = routes.filter(route => route.status === 'PLANNED');
    const inTransitRoutes = routes.filter(route => route.status === 'IN_TRANSIT');
    const deliveredNotes = allNotes.filter(note => note.status === 'DELIVERED');
    const issueNotes = allNotes.filter(note => ['ISSUE', 'RETURNED', 'CANCELLED'].includes(note.status));
    const activeQueueItems = queueItems.filter(item => item.next_action !== 'CLOSE');

    const searchMatches = value => normalizeText(value).includes(normalizeText(searchTerm));
    const filteredQueueItems = activeQueueItems.filter(item => {
        if (statusFilter === 'proof' ? item.next_action !== 'ARCHIVE_PROOF' : statusFilter && item.status !== statusFilter) return false;
        if (!searchTerm) return true;
        return searchMatches(item.reference)
            || searchMatches(item.client_name)
            || searchMatches(item.delivery_address)
            || searchMatches(item.status)
            || searchMatches(item.next_action);
    });
    const filteredNotes = allNotes.filter(note => {
        if (statusFilter && note.status !== statusFilter) return false;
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

    const changeView = view => { setFilter({ view, value: '' }); setSearchParams({ view: 'logistics', logisticsMenu: view }); };

    const handleCreateRoute = async () => {
        if (savingRoute || !canCreate) return;
        setRouteError('');
        try {
            const {preferred,...draft}=newRouteData;
            const payload = routePayload({...draft, ...slot,revision:editRoute?.revision||0});
            setSavingRoute(true);
            await api.post(editRoute?'/v2/logistics/routes/'+editRoute.id+'/reschedule':'/v2/logistics/routes', payload);
            setWeek(newRouteData.planned_date); closePlan();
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

    const statusBadge = status => <span className={`lg-status lg-status-${String(status || 'READY').toLowerCase()}`}>{STATUS_META[status]?.label || status || 'Prêt quai'}</span>;
    const routeStatusBadge = status => <span className={`lg-status lg-status-${String(status || 'PLANNED').toLowerCase()}`}>{ROUTE_STATUS_META[status]?.label || status || 'Planifiée'}</span>;
    const signalLabel = code => ({ ADDRESS_MISSING: 'Adresse manquante', CONTACT_MISSING: 'Contact à compléter', LATE_DELIVERY: 'Livraison en retard', NEEDS_ROUTE: 'Sans tournée', SIGNED: 'Signature reçue', ROUTE_PLANNED: 'Tournée planifiée', ROUTE_IN_TRANSIT: 'En tournée', ROUTE_COMPLETED: 'Tournée terminée' }[code] || code.replaceAll('_', ' '));
    const rowsForView = activeView === 'routes' ? filteredRoutes : activeView === 'driver' ? filteredRoutes.filter(r => ['PLANNED', 'IN_TRANSIT'].includes(r.status)) : activeView === 'notes' ? filteredNotes : activeView === 'returns' ? filteredNotes.filter(n => ['ISSUE', 'RETURNED', 'CANCELLED'].includes(n.status)) : filteredQueueItems;
    const pages = Math.max(1, Math.ceil(rowsForView.length / 12));
    const currentPage = Math.min(page, pages - 1);
    const visibleRows = rowsForView.slice(currentPage * 12, (currentPage + 1) * 12);
    const clearFilters = () => { setSearchTerm(''); setFilter({ view: activeView, value: '' }); };
    const openPlan = note => { setNewRouteData(prev => ({ ...prev, note_ids: [note.note_id || note.id] })); setShowNewRouteModal(true); };

    const [external, setExternal] = useState(null);
    const [proof,setProof] = useState('');
    const [posting,setPosting] = useState(false);
    const [failure,setFailure] = useState('');
    const registerExternal = async e => {
        e.preventDefault();
        if(posting || proof.trim().length<3)return;
        setPosting(true);
        try {
            await api.post('/v2/logistics/notes/'+external.note_id+'/external/'+(external.pickup?'receipt':'pickup'),{proof:proof.trim()});
            setExternal(null);
            await fetchData();
        } catch(error){setFailure(logisticsError(error))}
        finally{setPosting(false)}
    };
    const renderQueueItem = item => {
        const actions = { COMPLETE_DELIVERY_INFO: 'Compléter', ASSIGN_ROUTE: 'Livraison MMG', START_ROUTE: 'Voir la tournée', COLLECT_SIGNATURE: 'Suivre la livraison', ARCHIVE_PROOF: 'Voir la tournée', HANDLE_ISSUE: 'Consulter' };
        const act = () => {
            if (item.next_action === 'ASSIGN_ROUTE') return openPlan(item);
            if (item.next_action === 'COMPLETE_DELIVERY_INFO') return editNote(item);
            if (item.next_action === 'HANDLE_ISSUE') return setInspectingNote({ ...item, id: item.note_id });
            changeView(item.next_action === 'COLLECT_SIGNATURE' ? 'driver' : 'routes');
        };
        return <div key={item.note_id} role="row" className="lg-row">
            <div role="cell" data-label="Bon / destinataire"><h3>{item.reference}</h3><span>{item.client_name}</span></div>
            <div role="cell" data-label="Destination"><span>{item.delivery_address || 'Adresse à compléter'}</span>{item.contact_phone && <small>{item.contact_phone}</small>}</div>
            <div role="cell" data-label="Suivi">{statusBadge(item.status)}<small>{item.pickup?'Enlèvement externe · '+item.pickup.proof:item.route_reference || 'Sans tournée'}{item.driver_name ? ` · ${item.driver_name}` : ''}</small>
                {Boolean(item.blockers?.length || item.signals?.length) && <details className="lg-signals"><summary>{item.blockers?.length ? 'Informations à compléter' : 'Détails du suivi'}</summary>{[...(item.blockers || []), ...(item.signals || [])].map(code => <small key={code}>{signalLabel(code)}</small>)}</details>}
            </div>
            <div role="cell" className="lg-row-actions" style={{flexWrap:'wrap'}}>
                {canPlan&&item.workshop_lines?.length>0&&(item.status==='READY'||item.status==='IN_TRANSIT'&&item.pickup)&&
                <button className="lg-button lg-primary" onClick={()=>{setProof('');setFailure('');setExternal(item)}}>{item.pickup?'Confirmer la réception':'Enlèvement externe'}</button>}
                {item.receipt&&<span>Reçu · {item.receipt.proof}</span>}
                {!item.pickup&&<button onClick={act} className="lg-button lg-soft">{actions[item.next_action] || 'Ouvrir'}<ArrowRight size={16}/></button>}</div>
        </div>;
    };
    const renderNote = note => <div key={note.id} role="row" className="lg-row">
        <div role="cell" data-label="Bon / destinataire"><h3>{note.reference}</h3><span>{note.client_name}</span>{note.delivery_notes && <details className="lg-signals"><summary>Consignes de livraison</summary><p>{note.delivery_notes}</p></details>}</div>
        <div role="cell" data-label="Destination"><span>{note.delivery_address || 'Adresse non renseignée'}</span>{note.contact_phone && <small>{note.contact_phone}</small>}</div>
        <div role="cell" data-label="Suivi">{statusBadge(note.status)}<small>{note.route?.reference || 'Sans tournée'}</small></div>
        <div role="cell" className="lg-row-actions">
            {['READY', 'ASSIGNED'].includes(note.status) && <button className="lg-text-button" onClick={() => editNote(note)}>Coordonnées de livraison</button>}
            {note.status === 'DELIVERED' && note.signature_path ? <a href={`${API_BASE_URL}/${note.signature_path}`} target="_blank" rel="noreferrer" className="lg-button lg-soft">Voir signature<ArrowRight size={16}/></a> : <button className="lg-button lg-soft" onClick={() => note.status === 'READY' && canPlan ? openPlan(note) : setInspectingNote(note)}>{note.status === 'READY' && canPlan ? 'Planifier' : 'Consulter'}<ArrowRight size={16}/></button>}
        </div>
    </div>;
    const renderRoute = route => {
        const notes = route.notes || [], delivered = notes.filter(n => n.status === 'DELIVERED').length;
        return <article className="lg-route" key={route.id}>
            <div className="lg-row">
                <div data-label="Tournée"><h3>{route.reference}</h3><small>{route.planned_date ? new Date(route.planned_date).toLocaleDateString('fr-FR') : 'Date non renseignée'} · {slotText(route)}</small></div>
                <div data-label="Conducteur / véhicule"><strong>{route.driver_name || 'Conducteur non renseigné'}</strong><small>{route.vehicle}</small></div>
                <div data-label="Suivi">{routeStatusBadge(route.status)}<small>{delivered} / {notes.length} BL livrés</small></div>
                <div className="lg-row-actions">{route.status === 'PLANNED' && route.driver_user_id && <strong>Départ sur MMG Auto</strong>}{route.status === 'PLANNED' && !route.driver_user_id && <button className="lg-button lg-primary" onClick={() => handleStartRoute(route.id)}>Démarrer<ArrowRight size={16}/></button>}{route.status === 'IN_TRANSIT' && <a className="lg-button lg-primary" href="/driver">Ouvrir la livraison chauffeur<ArrowRight size={16}/></a>}</div>
            </div>
            <details className="lg-loading"><summary>{notes.length} bon{notes.length > 1 ? 's' : ''} de livraison · Voir le chargement</summary>
                {notes.length ? notes.map(note => <div className="lg-load-row" key={note.id}><div><strong>{note.reference} · {note.client_name}</strong><small>{note.delivery_address || 'Adresse non renseignée'}</small></div>{statusBadge(note.status)}</div>) : <p>Aucun BL assigné.</p>}
            </details>
        </article>;
    };
    const renderMainContent = () => {
        if (isLoading) return <p className="lg-empty" role="status">Chargement logistique…</p>;
        if (readError && !routes.length && !allNotes.length) return <p className="lg-empty">Les données sont indisponibles. Actualisez pour réessayer.</p>;
        if (!rowsForView.length) return <div className="lg-empty"><Package size={28}/><h3>{searchTerm || statusFilter ? 'Aucun résultat pour ce filtre' : activeView === 'returns' ? 'Aucune anomalie logistique' : activeView === 'routes' ? 'Aucune tournée' : activeView === 'driver' ? 'Aucune tournée active' : activeView === 'notes' ? 'Aucun bon de livraison' : 'Aucune action logistique urgente'}</h3><p>{searchTerm || statusFilter ? 'Modifiez la recherche ou réinitialisez les filtres.' : activeView === 'ship' || activeView === 'routes' ? 'Les bons prêts à charger apparaissent après leur préparation au bureau.' : 'Les éléments disponibles apparaîtront ici.'}</p>{Boolean(searchTerm || statusFilter) && <button className="lg-button lg-secondary" onClick={clearFilters}>Réinitialiser les filtres</button>}</div>;
        if (activeView === 'routes' || activeView === 'driver') return <div>{visibleRows.map(renderRoute)}</div>;
        return <div role="table" aria-label={currentViewMeta.label}>
            <div className="lg-row lg-table-head" role="row">{['Bon / destinataire', 'Destination', 'Suivi', 'Action'].map(label => <span role="columnheader" key={label}>{label}</span>)}</div>
            {visibleRows.map(activeView === 'ship' ? renderQueueItem : renderNote)}
        </div>;
    };

    return (
        <div className="logistics-workspace">
            <header className="lg-top">
                <div><h2>{currentViewMeta.label}</h2><p>{activeView === 'driver' ? 'Supervision des tournées et accès à la livraison chauffeur.' : 'Préparer les départs et suivre les livraisons.'}</p></div>
                <div className="lg-actions">{canManageFleet && <a className="lg-button lg-secondary" href="/parc"><Truck size={18}/>Gérer les véhicules</a>}{canPlan && <button className="lg-button lg-primary" onClick={() => setShowNewRouteModal(true)}><Plus size={18}/>Nouvelle tournée</button>}</div>
            </header>
            <nav className="lg-tabs" aria-label="Espaces logistiques">{Object.entries(LOGISTICS_VIEWS).map(([id, meta]) => { const Icon = meta.icon; return <button key={id} aria-current={activeView === id ? 'page' : undefined} onClick={() => changeView(id)}><Icon size={18}/>{meta.label}</button>; })}</nav>
            <div className="lg-summary" aria-label="Synthèse logistique">{[
                ['À expédier', readyCount, 'ship', 'READY'], ['Assignés', assignedCount, 'notes', 'ASSIGNED'], ['En tournée', inTransitCount, 'driver', 'IN_TRANSIT'], ['Livrés', deliveredCount, 'notes', 'DELIVERED'], ['Preuves manquantes', proofMissingCount, 'ship', 'proof'], ['Anomalies', issueCount, 'returns', ''],
            ].map(([label, count, view, value]) => <button key={label} disabled={isLoading || Boolean(readError)} aria-pressed={activeView === view && statusFilter === value} onClick={() => { changeView(view); setFilter({ view, value }); }}><strong>{isLoading || readError ? '—' : count}</strong><span>{label}</span></button>)}</div>
            {readError && <p role="alert" className="lg-error">{readError}</p>}
            {external&&<dialog ref={el=>{if(el&&!el.open)el.showModal()}} onCancel={e=>{if(posting)e.preventDefault();else setExternal(null)}} style={{margin:'auto',maxWidth:'min(92vw,510px)',padding:26,borderRadius:16,color:'#133449'}}>
                <form onSubmit={registerExternal} style={{display:'grid',gap:18}}>
                    <h2 style={{fontWeight:800,fontSize:23}}>{external.pickup?'Réception du destinataire':'Enlèvement externe'} · {external.reference}</h2>
                    <p>{external.pickup?'Enlevé · '+external.pickup.proof:'Confirmez la remise au transporteur. Ce bon restera en transit jusqu’à la preuve de réception.'}</p>
                    <label>{external.pickup?'Référence de la preuve de livraison':'Transporteur et référence du reçu d’enlèvement'}
                        <input required minLength={3} maxLength={160} value={proof} onChange={e=>setProof(e.target.value)} style={{display:'block',width:'100%',padding:12,border:'1px solid #6394af',borderRadius:7,marginTop:8}}/>
                    </label>
                    {failure&&<p role="alert">{failure}</p>}
                    <button className="lg-button lg-primary" disabled={posting||proof.trim().length<3}>{external.pickup?'Confirmer la livraison':'Confirmer l’enlèvement'}</button>
                    <button className="lg-button lg-soft" type="button" disabled={posting} onClick={()=>setExternal(null)}>Annuler</button>
                </form></dialog>}
            {activeView==='routes' && canPlan && !readError && <DeliveryWeek week={week} setWeek={setWeek} routes={routes} onPlan={planDay} onDetail={setDetailRoute}/>}
            {detailRoute && <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/60 p-4" onKeyDown={e=>{if(e.key==='Escape')setDetailRoute(null)}}>
                <div role="dialog" aria-modal="true" aria-label="Détail de la tournée" className="max-h-[90vh] overflow-y-auto rounded-xl bg-white p-6">
                    <div className="lg-actions"><button autoFocus className="lg-button lg-secondary" onClick={()=>setDetailRoute(null)}>Fermer</button>
                    {detailRoute.status==='PLANNED'&&<button className="lg-button lg-primary" onClick={()=>planDay(detailRoute.planned_date.slice(0,10),null,null,detailRoute)}>Modifier la tournée</button>}</div>
                    <h3>{detailRoute.reference} · {slotText(detailRoute)}</h3><p>{detailRoute.vehicle} · {detailRoute.driver_name}</p>
                    {detailRoute.notes?.map(n=><p key={n.id}>{n.reference} · {n.client_name} · {n.delivery_address}</p>)}
                </div>
            </div>}
            <section className="lg-content" aria-label="Liste logistique">
                <div className="lg-toolbar"><label className="lg-search"><Search size={18}/><input aria-label="Rechercher dans la logistique" value={searchTerm} onChange={event => setSearchTerm(event.target.value)} placeholder="Référence, client, adresse, chauffeur…" /></label>
                    <select aria-label="Filtrer par état" value={statusFilter} onChange={event => setFilter({ view: activeView, value: event.target.value })}><option value="">Tous les états</option>{Object.entries(activeView === 'routes' || activeView === 'driver' ? ROUTE_STATUS_META : STATUS_META).map(([value, meta]) => <option value={value} key={value}>{meta.label}</option>)}{activeView === 'ship' && <option value="proof">Preuve manquante</option>}</select>
                    <button className="lg-button lg-secondary" disabled={isLoading} onClick={fetchData}><RefreshCw size={17}/>Actualiser</button>
                </div>
                {renderMainContent()}
                <footer className="lg-list-footer"><span>{isLoading ? 'Chargement…' : `${rowsForView.length} résultat${rowsForView.length > 1 ? 's' : ''}`}</span><div className="lg-pager">{Boolean(searchTerm || statusFilter) && <button className="lg-text-button" onClick={clearFilters}>Réinitialiser</button>}{pages > 1 && <><button className="lg-button lg-secondary" aria-label="Page précédente" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Précédent</button><span>{currentPage + 1} / {pages}</span><button className="lg-button lg-secondary" aria-label="Page suivante" disabled={currentPage === pages - 1} onClick={() => setPage(currentPage + 1)}>Suivant</button></>}</div></footer>
            </section>
            <details className="logistics-help"><summary>Repères de livraison</summary><p>BL prêt → tournée → livraison → preuve → contrôle. Charger uniquement des BL prêts. Démarrer la tournée au départ réel du camion. Clôturer avec une preuve ou une anomalie qualifiée.</p><p>MMG Auto gère la prise et la restitution du véhicule. L’espace Chauffeur sert à exécuter les livraisons.</p><p>{blockedCount} dossier(s) bloqué(s) · {proofMissingCount} preuve(s) manquante(s) · {plannedRoutes.length} tournée(s) planifiée(s) · {inTransitRoutes.length} tournée(s) en cours.</p></details>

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
                            
                            <h3 className="mt-1 text-2xl font-black text-slate-950">{editRoute?'Modifier la tournée':'Créer une tournée'}</h3>
                        </div>
                        <div className="space-y-5 px-8 py-6">
                            <Field label="Date de livraison prévue">
                                <input aria-label="Date de livraison prévue" type="date" value={newRouteData.planned_date} onChange={event => { setDispatch(null); setNewRouteData(prev => ({ ...prev, planned_date: event.target.value, vehicle: '', driver_name: '', fleet_vehicle_id: '', driver_user_id: '' })); }} className="w-full rounded-xl border border-slate-300 p-3" />
                            </Field>
                            <div className="grid grid-cols-2 gap-3">
                                {[['Départ',startTime,setStartTime],['Fin prévue',endTime,setEndTime]].map(([label,value,update])=><Field key={label} label={label}>
                                  <input aria-label={label} type="time" value={value} onChange={event=>{setDispatch(null); update(event.target.value);}} className="w-full rounded-xl border border-slate-300 p-3"/>
                                </Field>)}
                            </div>
                            {!validSlot&&<p role="alert">La fin doit être postérieure au départ le même jour.</p>}
                            {selectedVehicle&&!selectedVehicle.available&&<p role="alert">{selectedVehicle.reason}</p>}
                            {selectedDriver&&!selectedDriver.available&&<p role="alert">{selectedDriver.reason}</p>}
                            <p>Heures de Paris · Sélectionnez un véhicule puis un conducteur autorisé.</p>
                            <button type="button" disabled={!newRouteData.planned_date || dispatchLoading} onClick={() => refreshDispatch(n => n + 1)} className="text-sm font-semibold text-blue-700 underline">Actualiser les disponibilités</button>
                            {dispatchLoading && <p role="status">Vérification des disponibilités…</p>}
                            {dispatchError && <p role="alert" className="text-red-800">{dispatchError} Actualisez les disponibilités pour réessayer.</p>}
                            <Field label="Véhicule du parc">
                                <select aria-label="Véhicule du parc" disabled={!dispatch || dispatchLoading} value={newRouteData.fleet_vehicle_id} onChange={event => {
                                    const vehicle = dispatch.vehicles.find(v => String(v.id) === event.target.value);
                                    const preferred = vehicle?.drivers.find(d=>d.id===newRouteData.preferred && d.available);
                                    setNewRouteData(prev => ({ ...prev, fleet_vehicle_id: vehicle ? vehicle.id : '', vehicle: vehicle ? `${vehicle.name} · ${vehicle.plate}` : '', driver_user_id: preferred?.id||'', driver_name: preferred ? preferred.name+' · '+preferred.username : '' }));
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
                            {editRoute?<p>Bons conservés · {editRoute.notes.map(n=>n.reference).join(", ")}</p>:<Field label="BL à charger">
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
                            </Field>}
                        </div>
                        {routeError && <p role="alert" className="px-8 py-3 text-sm font-bold text-red-700">{routeError}</p>}
                        <div className="flex justify-end gap-3 border-t border-slate-100 bg-slate-50 px-8 py-5">
                            <button disabled={savingRoute} onClick={closePlan} className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-black text-slate-600 hover:bg-slate-50">Annuler</button>
                            <button disabled={savingRoute || !canCreate} onClick={handleCreateRoute} className="rounded-xl bg-blue-600 px-6 py-3 text-sm font-black text-white hover:bg-blue-500 disabled:opacity-50">{savingRoute ? 'Enregistrement...' : editRoute?'Enregistrer la tournée':'Créer la tournée'}</button>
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
