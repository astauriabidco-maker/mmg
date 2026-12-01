import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
    AlertTriangle,
    ArrowLeft,
    CalendarDays,
    Building2,
    Check,
    CheckCircle2,
    ChevronRight,
    ClipboardCheck,
    Clock3,
    Copy,
    DoorOpen,
    Download,
    FileText,
    FilePlus2,
    ImagePlus,
    Loader2,
    MapPin,
    Menu,
    Plus,
    Ruler,
    Save,
    Trash2,
    Upload,
    UserRound,
} from 'lucide-react';
import Sidebar from '../components/Sidebar';
import OntologyGuidance from '../components/OntologyGuidance';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useMMGOntology } from '../services/ontology';

const STATUS_META = {
    DRAFT: ['Brouillon', 'bg-slate-100 text-slate-700'],
    TO_SCHEDULE: ['À planifier', 'bg-amber-100 text-amber-800'],
    SCHEDULED: ['Planifiée', 'bg-blue-100 text-blue-800'],
    IN_CAPTURE: ['Saisie des cotes', 'bg-indigo-100 text-indigo-800'],
    ON_SITE: ['Sur site', 'bg-indigo-100 text-indigo-800'],
    TO_REVIEW: ['Contrôle BE', 'bg-orange-100 text-orange-800'],
    CORRECTION_REQUIRED: ['À corriger', 'bg-red-100 text-red-800'],
    VALIDATED: ['Validée BE', 'bg-emerald-100 text-emerald-800'],
    QUOTED: ['Chiffrée', 'bg-teal-100 text-teal-800'],
    CANCELLED: ['Annulée', 'bg-slate-200 text-slate-600'],
};

const SOURCE_META = {
    SITE_VISIT: {
        label: 'Métré MMG sur chantier',
        short: 'Relevé MMG',
        description: 'Une mission est planifiée et les cotes sont relevées sur place par MMG.',
        icon: MapPin,
    },
    CLIENT_DOCUMENTS: {
        label: 'Cotes apportées par le client',
        short: 'Cotes client',
        description: 'Plans, croquis ou relevés client à contrôler avant tout engagement de fabrication.',
        icon: FileText,
    },
    AGENCY_ASSISTED: {
        label: 'Saisie assistée en agence',
        short: 'Saisie agence',
        description: 'Le commercial ou technicien structure les cotes avec le client au comptoir.',
        icon: Building2,
    },
};

const VERIFICATION_META = {
    UNVERIFIED: ['À contrôler', 'border-slate-200 bg-slate-50 text-slate-700'],
    BE_REVIEWED: ['Contrôlé BE', 'border-blue-200 bg-blue-50 text-blue-700'],
    CLIENT_APPROVAL_REQUIRED: ['Validation client requise', 'border-amber-200 bg-amber-50 text-amber-800'],
    SITE_VERIFICATION_REQUIRED: ['Vérification chantier requise', 'border-red-200 bg-red-50 text-red-700'],
    READY_FOR_FABRICATION: ['Bon pour fabrication', 'border-emerald-200 bg-emerald-50 text-emerald-700'],
};

const OPENING_STATUS_META = {
    DRAFT: ['À compléter', 'bg-slate-100 text-slate-600'],
    COMPLETE: ['Terminé', 'bg-blue-100 text-blue-700'],
    TO_REVIEW: ['À contrôler', 'bg-orange-100 text-orange-700'],
    CORRECTION_REQUIRED: ['Correction', 'bg-red-100 text-red-700'],
    VALIDATED: ['Validé', 'bg-emerald-100 text-emerald-700'],
};

const TECHNICAL_STATUS_META = {
    LOCKED: ['Verrouillé', 'border-amber-200 bg-amber-50 text-amber-800'],
    DRAFT: ['À compléter', 'border-slate-200 bg-slate-50 text-slate-700'],
    TO_REVIEW: ['Contrôle BE', 'border-orange-200 bg-orange-50 text-orange-800'],
    CORRECTION_REQUIRED: ['Correction demandée', 'border-red-200 bg-red-50 text-red-700'],
    VALIDATED: ['Validé BE', 'border-emerald-200 bg-emerald-50 text-emerald-700'],
    ARCHIVED: ['Archivé', 'border-slate-200 bg-slate-100 text-slate-500'],
};

const ANALYSIS_STATUS_META = {
    PENDING: ['Analyse en attente', 'border-slate-200 bg-slate-50 text-slate-600'],
    DOCUMENT_ONLY: ['Document consultable', 'border-blue-200 bg-blue-50 text-blue-700'],
    PARSED: ['Données extraites', 'border-emerald-200 bg-emerald-50 text-emerald-700'],
    PARSED_WITH_WARNINGS: ['Extrait avec alertes', 'border-amber-200 bg-amber-50 text-amber-800'],
    FAILED: ['Analyse impossible', 'border-red-200 bg-red-50 text-red-700'],
};

const emptyOpening = {
    label: '',
    room: '',
    product_type: 'WINDOW',
    width_mm: '',
    height_mm: '',
    passage_height_mm: '',
    material: 'ALU',
    opening_type: '',
    opening_side: '',
    sash_count: 1,
    installation_type: '',
    status: 'DRAFT',
    notes: '',
};

const OPENING_TYPE_OPTIONS = [
    ['Fixe', 'Fixe'],
    ['Battant', 'Battant à la française'],
    ['Oscillo-battant', 'Oscillo-battant'],
    ['Soufflet', 'Soufflet'],
    ['Coulissant', 'Coulissant'],
    ['Levant-coulissant', 'Levant-coulissant'],
    ['Pivotant', 'Pivotant'],
    ['Pliant / accordéon', 'Pliant / accordéon'],
    ['Autre / à définir', 'Autre / à définir'],
];

const OPENING_SIDE_OPTIONS = [
    ['Non applicable', 'Non applicable'],
    ['Droite tirant', 'Droite tirant'],
    ['Gauche tirant', 'Gauche tirant'],
    ['Droite poussant', 'Droite poussant'],
    ['Gauche poussant', 'Gauche poussant'],
    ['À définir', 'À définir'],
];

const INSTALLATION_TYPE_OPTIONS = [
    ['Neuf - applique intérieure', 'Neuf - applique intérieure'],
    ['Neuf - applique extérieure', 'Neuf - applique extérieure'],
    ['Tunnel', 'Pose en tunnel'],
    ['Feuillure', 'Pose en feuillure'],
    ['Rénovation sur dormant existant', 'Rénovation sur dormant existant'],
    ['Dépose totale', 'Dépose totale'],
    ['À définir', 'À définir'],
];

const ROOM_SUGGESTIONS = [
    'Séjour',
    'Cuisine',
    'Entrée',
    'Chambre 1',
    'Chambre 2',
    'Salle de bain',
    'Bureau',
    'Garage',
    'Façade',
];

const toLocalInput = value => {
    if (!value) return '';
    const date = new Date(value);
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16);
};

const formatDate = value => value
    ? new Date(value).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
    : 'Non planifiée';

const formatMoney = value => Number(value || 0).toLocaleString('fr-FR', {
    style: 'currency',
    currency: 'EUR',
});

const apiError = error => error?.response?.data?.detail || 'Une erreur est survenue.';

function StatusBadge({ status, opening = false }) {
    const meta = (opening ? OPENING_STATUS_META : STATUS_META)[status] || [status, 'bg-slate-100 text-slate-700'];
    return (
        <span className={`inline-flex rounded-md px-2 py-1 text-[10px] font-black uppercase ${meta[1]}`}>
            {meta[0]}
        </span>
    );
}

function Field({ label, children, className = '' }) {
    return (
        <label className={`block ${className}`}>
            <span className="mb-1.5 block text-[10px] font-black uppercase tracking-widest text-slate-500">{label}</span>
            {children}
        </label>
    );
}

function GuidedSelect({ value, onChange, options, placeholder = 'Sélectionner...', disabled }) {
    const hasLegacyValue = value && !options.some(([optionValue]) => optionValue === value);
    return (
        <select disabled={disabled} value={value} onChange={onChange} className={inputClass}>
            <option value="">{placeholder}</option>
            {hasLegacyValue && <option value={value}>{value} · valeur existante</option>}
            {options.map(([optionValue, label]) => (
                <option key={optionValue} value={optionValue}>{label}</option>
            ))}
        </select>
    );
}

const inputClass = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm font-bold text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100';

export default function MeasureMissionPage() {
    const navigate = useNavigate();
    const { missionId } = useParams();
    const [searchParams] = useSearchParams();
    const { user } = useAuth();
    const ontologyQuery = useMMGOntology();
    const isNew = !missionId;
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [clients, setClients] = useState([]);
    const [users, setUsers] = useState([]);
    const [sites, setSites] = useState([]);
    const [mission, setMission] = useState(null);
    const [technicalGovernance, setTechnicalGovernance] = useState(null);
    const [technicalForm, setTechnicalForm] = useState({
        source_system: 'AUTO',
        document_type: 'QUOTING',
        source_reference: '',
        notes: '',
    });
    const [technicalReviewNote, setTechnicalReviewNote] = useState('');
    const [technicalExecutionNotice, setTechnicalExecutionNotice] = useState('');
    const [technicalRevisionImportOpen, setTechnicalRevisionImportOpen] = useState(false);
    const [selectedOpeningId, setSelectedOpeningId] = useState(null);
    const [openingForm, setOpeningForm] = useState(emptyOpening);
    const [planForm, setPlanForm] = useState({
        client_id: searchParams.get('clientId') || '',
        opportunity_id: searchParams.get('opportunityId') || '',
        source_type: searchParams.get('source') || 'SITE_VISIT',
        project_scope: searchParams.get('scope') || 'SUPPLY_AND_INSTALL',
        site_address_id: searchParams.get('siteId') || '',
        assigned_user_id: '',
        scheduled_start: '',
        scheduled_end: '',
        purpose: '',
        notes: '',
        create_site: false,
        site: {
            label: 'Chantier',
            address_line1: '',
            address_line2: '',
            postal_code: '',
            city: '',
            country: 'FR',
            contact_name: '',
            contact_phone: '',
            access_instructions: '',
        },
    });

    const roles = new Set([user?.role, ...(user?.roles || [])].filter(Boolean));
    const permissions = new Set(user?.permissions || []);
    const canReview = [...roles].some(role => ['ADMIN', 'MANAGER', 'QUALITY_CONTROLLER', 'WORKSHOP_LEAD', 'TECHNICO_COMMERCIAL'].includes(role));
    const canReviewStock = [...roles].some(role => ['ADMIN', 'MANAGER', 'CHEF_STOCK'].includes(role));
    const canReviewLaunch = [...roles].some(role => ['ADMIN', 'MANAGER', 'WORKSHOP_LEAD'].includes(role));
    const canReserveWorkshop = canReviewStock
        || permissions.has('*')
        || permissions.has('workshop.reserve_stock');
    const selectedOpening = mission?.openings?.find(item => item.id === selectedOpeningId);
    const selectedOpeningDocuments = mission?.source_documents?.filter(
        document => document.opening_id === selectedOpeningId,
    ) || [];
    const missionDocuments = mission?.source_documents?.filter(
        document => !document.opening_id,
    ) || [];
    const openingCount = mission?.openings?.length || 0;
    const completedCount = mission?.openings?.filter(item => ['COMPLETE', 'TO_REVIEW', 'VALIDATED'].includes(item.status)).length || 0;
    const allOpeningsCompleted = openingCount > 0 && completedCount === openingCount;
    const canSendMeasureToReview = allOpeningsCompleted
        && ['DRAFT', 'TO_SCHEDULE', 'SCHEDULED', 'IN_CAPTURE', 'ON_SITE', 'CORRECTION_REQUIRED'].includes(mission?.status);
    const quoteLinkedToOpportunity = Boolean(mission?.opportunity_id);
    const quoteReadyFromMeasure = mission?.status === 'VALIDATED'
        && mission?.verification_status === 'READY_FOR_FABRICATION'
        && mission?.technical_dossier?.quoting_status === 'VALIDATED';

    const selectedClient = useMemo(
        () => clients.find(client => String(client.id) === String(planForm.client_id)),
        [clients, planForm.client_id],
    );

    useEffect(() => {
        const bootstrap = async () => {
            setLoading(true);
            setError('');
            try {
                if (isNew) {
                    const [clientsResponse, usersResponse] = await Promise.all([
                        api.get('/v2/partners/clients'),
                        api.get('/v2/config/users'),
                    ]);
                    setClients(clientsResponse.data.filter(client => client.is_active !== false));
                    setUsers(usersResponse.data.filter(item => item.is_active));
                } else {
                    const response = await api.get(`/v2/mmg/missions/${missionId}`);
                    setMission(response.data);
                    if (response.data.technical_dossier) {
                        try {
                            const governanceResponse = await api.get(
                                `/v2/mmg/missions/${missionId}/technical-dossier/governance`,
                            );
                            setTechnicalGovernance(governanceResponse.data);
                        } catch {
                            setTechnicalGovernance(null);
                        }
                    }
                    setPlanForm(current => ({
                        ...current,
                        client_id: response.data.client_id,
                        opportunity_id: response.data.opportunity_id || '',
                        site_address_id: response.data.site_address_id || '',
                        assigned_user_id: response.data.assigned_user_id || '',
                        source_type: response.data.source_type,
                        project_scope: response.data.project_scope,
                        scheduled_start: toLocalInput(response.data.scheduled_start),
                        scheduled_end: toLocalInput(response.data.scheduled_end),
                        purpose: response.data.purpose || '',
                        notes: response.data.notes || '',
                    }));
                    const usersResponse = await api.get('/v2/config/users');
                    setUsers(usersResponse.data.filter(item => item.is_active));
                    if (response.data.openings?.length) {
                        selectOpening(response.data.openings[0]);
                    }
                }
            } catch (requestError) {
                setError(apiError(requestError));
            } finally {
                setLoading(false);
            }
        };
        bootstrap();
    }, [isNew, missionId]);

    useEffect(() => {
        const loadSites = async () => {
            if (!planForm.client_id) {
                setSites([]);
                return;
            }
            try {
                const response = await api.get('/v2/mmg/sites', { params: { client_id: planForm.client_id } });
                setSites(response.data);
                if (isNew && response.data.length && !planForm.site_address_id) {
                    const defaultSite = response.data.find(site => site.is_default) || response.data[0];
                    setPlanForm(current => ({ ...current, site_address_id: defaultSite.id }));
                }
            } catch {
                setSites([]);
            }
        };
        loadSites();
    }, [planForm.client_id, isNew]);

    const selectOpening = opening => {
        setSelectedOpeningId(opening.id);
        setOpeningForm({
            ...emptyOpening,
            ...opening,
            label: opening.label || '',
            room: opening.room || '',
            opening_type: opening.opening_type || '',
            opening_side: opening.opening_side || '',
            installation_type: opening.installation_type || '',
            notes: opening.notes || '',
            width_mm: opening.width_mm ?? '',
            height_mm: opening.height_mm ?? '',
            passage_height_mm: opening.passage_height_mm ?? '',
        });
    };

    const refreshMission = async (preferredOpeningId = selectedOpeningId) => {
        const response = await api.get(`/v2/mmg/missions/${missionId}`);
        setMission(response.data);
        const next = response.data.openings?.find(item => item.id === preferredOpeningId);
        if (next) selectOpening(next);
        else if (response.data.openings?.length) selectOpening(response.data.openings[0]);
        else {
            setSelectedOpeningId(null);
            setOpeningForm(emptyOpening);
        }
    };

    const submitPlan = async event => {
        event.preventDefault();
        if (!planForm.client_id) {
            setError('Sélectionnez clairement le client de la mission.');
            return;
        }
        setSaving(true);
        setError('');
        try {
            const payload = {
                client_id: Number(planForm.client_id),
                opportunity_id: planForm.opportunity_id ? Number(planForm.opportunity_id) : null,
                source_type: planForm.source_type,
                project_scope: planForm.project_scope,
                assigned_user_id: planForm.assigned_user_id ? Number(planForm.assigned_user_id) : null,
                scheduled_start: planForm.scheduled_start || null,
                scheduled_end: planForm.scheduled_end || null,
                purpose: planForm.purpose || null,
                notes: planForm.notes || null,
                status: planForm.source_type === 'SITE_VISIT'
                    ? (planForm.assigned_user_id && planForm.scheduled_start ? 'SCHEDULED' : 'TO_SCHEDULE')
                    : 'IN_CAPTURE',
            };
            if (planForm.create_site) {
                payload.site = { ...planForm.site, client_id: Number(planForm.client_id) };
            } else if (planForm.site_address_id) {
                payload.site_address_id = Number(planForm.site_address_id);
            }
            const response = await api.post('/v2/mmg/missions', payload);
            navigate(`/measure-missions/${response.data.id}`, { replace: true });
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const savePlan = async () => {
        setSaving(true);
        setError('');
        try {
            await api.put(`/v2/mmg/missions/${missionId}`, {
                site_address_id: planForm.site_address_id ? Number(planForm.site_address_id) : null,
                assigned_user_id: planForm.assigned_user_id ? Number(planForm.assigned_user_id) : null,
                project_scope: planForm.project_scope,
                scheduled_start: planForm.scheduled_start || null,
                scheduled_end: planForm.scheduled_end || null,
                purpose: planForm.purpose || null,
                notes: planForm.notes || null,
            });
            await refreshMission();
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const newOpening = () => {
        setSelectedOpeningId(null);
        setOpeningForm({
            ...emptyOpening,
            label: `Ouvrage ${openingCount + 1}`,
        });
    };

    const saveOpening = async (markComplete = false) => {
        setSaving(true);
        setError('');
        const payload = {
            ...openingForm,
            width_mm: openingForm.width_mm === '' ? null : Number(openingForm.width_mm),
            height_mm: openingForm.height_mm === '' ? null : Number(openingForm.height_mm),
            passage_height_mm: openingForm.passage_height_mm === '' ? null : Number(openingForm.passage_height_mm),
            sash_count: Number(openingForm.sash_count || 1),
            status: markComplete ? 'COMPLETE' : openingForm.status,
        };
        try {
            let response;
            if (selectedOpeningId) {
                response = await api.put(`/v2/mmg/missions/${missionId}/openings/${selectedOpeningId}`, payload);
            } else {
                response = await api.post(`/v2/mmg/missions/${missionId}/openings`, payload);
            }
            await refreshMission(response.data.id);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const duplicateOpening = async () => {
        if (!selectedOpening) return;
        setSaving(true);
        try {
            const payload = {
                ...openingForm,
                label: `${openingForm.label} - copie`,
                status: 'DRAFT',
            };
            delete payload.id;
            delete payload.mission_id;
            delete payload.sequence;
            delete payload.created_at;
            delete payload.updated_at;
            const response = await api.post(`/v2/mmg/missions/${missionId}/openings`, payload);
            await refreshMission(response.data.id);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const deleteOpening = async () => {
        if (!selectedOpeningId || !window.confirm('Supprimer cet ouvrage de la mission ?')) return;
        setSaving(true);
        try {
            await api.delete(`/v2/mmg/missions/${missionId}/openings/${selectedOpeningId}`);
            await refreshMission(null);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const changeStatus = async status => {
        setSaving(true);
        setError('');
        try {
            const response = await api.patch(`/v2/mmg/missions/${missionId}/status`, { status });
            setMission(response.data);
            if (response.data.openings?.length) selectOpening(response.data.openings[0]);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const uploadDocuments = async event => {
        const files = Array.from(event.target.files || []);
        if (!files.length) return;
        setSaving(true);
        setError('');
        try {
            let latest;
            for (const file of files) {
                const data = new FormData();
                data.append('file', file);
                latest = await api.post(`/v2/mmg/missions/${missionId}/documents`, data, {
                    headers: { 'Content-Type': 'multipart/form-data' },
                });
            }
            setMission(latest.data);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            event.target.value = '';
            setSaving(false);
        }
    };

    const uploadOpeningDocuments = async event => {
        const files = Array.from(event.target.files || []);
        if (!files.length || !selectedOpeningId) return;
        setSaving(true);
        setError('');
        try {
            let latest;
            for (const file of files) {
                const data = new FormData();
                data.append('file', file);
                latest = await api.post(
                    `/v2/mmg/missions/${missionId}/documents`,
                    data,
                    {
                        params: {
                            opening_id: selectedOpeningId,
                            document_type: file.type.startsWith('image/') ? 'OPENING_PHOTO' : 'OPENING_DOCUMENT',
                        },
                        headers: { 'Content-Type': 'multipart/form-data' },
                    },
                );
            }
            setMission(latest.data);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            event.target.value = '';
            setSaving(false);
        }
    };

    const downloadDocument = async document => {
        try {
            const response = await api.get(
                `/v2/mmg/missions/${missionId}/documents/${document.id}/download`,
                { responseType: 'blob' },
            );
            const href = URL.createObjectURL(response.data);
            const anchor = window.document.createElement('a');
            anchor.href = href;
            anchor.download = document.original_filename;
            anchor.click();
            URL.revokeObjectURL(href);
        } catch (requestError) {
            setError(apiError(requestError));
        }
    };

    const deleteDocument = async documentId => {
        if (!window.confirm('Supprimer ce document source ?')) return;
        try {
            const response = await api.delete(`/v2/mmg/missions/${missionId}/documents/${documentId}`);
            setMission(response.data);
        } catch (requestError) {
            setError(apiError(requestError));
        }
    };

    const confirmVerification = async action => {
        setSaving(true);
        setError('');
        try {
            const response = await api.patch(`/v2/mmg/missions/${missionId}/verification`, { action });
            setMission(response.data);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const generateQuote = async () => {
        if (!window.confirm('Créer le brouillon de devis fabrication avec tous les ouvrages validés ?')) return;
        setSaving(true);
        setError('');
        try {
            const response = await api.post(`/v2/mmg/missions/${missionId}/generate-quote`);
            navigate(`/sales/${response.data.sale_order_id}`);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const refreshTechnicalGovernance = async () => {
        if (!missionId) return;
        try {
            const response = await api.get(
                `/v2/mmg/missions/${missionId}/technical-dossier/governance`,
            );
            setTechnicalGovernance(response.data);
        } catch {
            setTechnicalGovernance(null);
        }
    };

    const updateTechnicalDossier = dossier => {
        setMission(current => ({ ...current, technical_dossier: dossier }));
        refreshTechnicalGovernance();
    };

    const uploadTechnicalVersion = async event => {
        const file = event.target.files?.[0];
        if (!file) return;
        setSaving(true);
        setError('');
        try {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('source_system', technicalForm.source_system);
            formData.append('document_type', technicalForm.document_type);
            formData.append('source_reference', technicalForm.source_reference);
            formData.append('notes', technicalForm.notes);
            formData.append('opening_ids', (mission.openings || []).map(opening => opening.id).join(','));
            const response = await api.post(
                `/v2/mmg/missions/${missionId}/technical-dossier/versions`,
                formData,
                { headers: { 'Content-Type': 'multipart/form-data' } },
            );
            updateTechnicalDossier(response.data);
            setTechnicalForm(current => ({ ...current, source_reference: '', notes: '' }));
            setTechnicalRevisionImportOpen(false);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            event.target.value = '';
            setSaving(false);
        }
    };

    const downloadTechnicalHandoff = async () => {
        setError('');
        if (technicalForm.source_system === 'AUTO') {
            setError('Choisissez PROGES ou ORGADATA avant de générer la fiche de transfert.');
            return;
        }
        try {
            const response = await api.get(
                `/v2/mmg/missions/${missionId}/technical-dossier/handoff`,
                {
                    params: { target_system: technicalForm.source_system },
                    responseType: 'blob',
                },
            );
            const href = URL.createObjectURL(response.data);
            const anchor = window.document.createElement('a');
            anchor.href = href;
            anchor.download = `${mission.technical_dossier.reference}-${technicalForm.source_system.toLowerCase()}-transfert.csv`;
            anchor.click();
            URL.revokeObjectURL(href);
        } catch (requestError) {
            setError(apiError(requestError));
        }
    };

    const submitTechnicalDossier = async () => {
        setSaving(true);
        setError('');
        try {
            const phase = technicalForm.document_type === 'QUOTING' ? 'QUOTING' : 'FABRICATION';
            const response = await api.patch(
                `/v2/mmg/missions/${missionId}/technical-dossier/submit`,
                null,
                { params: { phase } },
            );
            updateTechnicalDossier(response.data);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const reviewTechnicalDossier = async action => {
        if (action === 'REQUEST_CORRECTION' && !technicalReviewNote.trim()) {
            setError('Précisez la correction technique attendue avant de renvoyer le dossier.');
            return;
        }
        setSaving(true);
        setError('');
        try {
            const response = await api.patch(
                `/v2/mmg/missions/${missionId}/technical-dossier/review`,
                {
                    phase: technicalForm.document_type === 'QUOTING' ? 'QUOTING' : 'FABRICATION',
                    action,
                    note: technicalReviewNote || null,
                },
            );
            updateTechnicalDossier(response.data);
            setTechnicalReviewNote('');
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const updateTechnicalStockSource = async locationId => {
        if (!locationId) return;
        setSaving(true);
        setError('');
        try {
            const response = await api.patch(
                `/v2/mmg/missions/${missionId}/technical-dossier/stock-source`,
                { location_id: Number(locationId) },
            );
            updateTechnicalDossier(response.data);
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const reviewTechnicalGate = async (gate, action) => {
        const needsNote = action === 'REQUEST_CORRECTION';
        const note = technicalReviewNote.trim();
        if (needsNote && !note) {
            setError('Précisez la correction ou le blocage avant de poursuivre.');
            return;
        }
        setSaving(true);
        setError('');
        try {
            const response = await api.patch(
                `/v2/mmg/missions/${missionId}/technical-dossier/gate-review`,
                { gate, action, note: note || null },
            );
            updateTechnicalDossier(response.data);
            setTechnicalReviewNote('');
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const createTechnicalReservation = async () => {
        if (!window.confirm('Créer la réservation atelier depuis le dernier débit validé ?')) return;
        setSaving(true);
        setError('');
        setTechnicalExecutionNotice('');
        try {
            const response = await api.post(
                `/v2/mmg/missions/${missionId}/technical-dossier/reservation`,
            );
            setTechnicalGovernance(response.data);
            setTechnicalExecutionNotice(
                `Réservation ${response.data.execution?.reservation?.reference || 'atelier'} créée depuis le débit validé.`,
            );
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const reviewTechnicalRevision = async action => {
        const revision = technicalGovernance?.latest_revision;
        if (!revision) return;
        const note = technicalReviewNote.trim();
        if (action === 'REQUEST_CORRECTION' && !note) {
            setError('Précisez la correction demandée sur cette révision.');
            return;
        }
        setSaving(true);
        setError('');
        try {
            const response = await api.patch(
                `/v2/mmg/missions/${missionId}/technical-dossier/versions/${revision.version_id}/revision-review`,
                { action, note: note || null },
            );
            updateTechnicalDossier(response.data);
            setTechnicalReviewNote('');
        } catch (requestError) {
            setError(apiError(requestError));
        } finally {
            setSaving(false);
        }
    };

    const downloadTechnicalVersion = async version => {
        try {
            const response = await api.get(
                `/v2/mmg/missions/${missionId}/technical-dossier/versions/${version.id}/download`,
                { responseType: 'blob' },
            );
            const href = URL.createObjectURL(response.data);
            const anchor = window.document.createElement('a');
            anchor.href = href;
            anchor.download = version.original_filename;
            anchor.click();
            URL.revokeObjectURL(href);
        } catch (requestError) {
            setError(apiError(requestError));
        }
    };

    const managerNavigate = view => navigate(`/manager?view=${view}`);
    const missionLocked = ['VALIDATED', 'QUOTED', 'CANCELLED'].includes(mission?.status);
    const isSiteVisit = (mission?.source_type || planForm.source_type) === 'SITE_VISIT';
    const sourceMeta = SOURCE_META[mission?.source_type || planForm.source_type] || SOURCE_META.SITE_VISIT;
    const verificationMeta = VERIFICATION_META[mission?.verification_status] || VERIFICATION_META.UNVERIFIED;
    const productionUnlocked = [
        'VALIDATED',
        'IN_DESIGN',
        'READY_FOR_PROD',
        'IN_PRODUCTION',
        'DELIVERED',
    ].includes(mission?.sale_order_status);
    const technicalPhase = technicalForm.document_type === 'QUOTING' ? 'quoting' : 'production';
    const technicalStatus = mission?.technical_dossier?.[`${technicalPhase}_status`] || 'LOCKED';
    const technicalReview = mission?.technical_dossier?.[`${technicalPhase}_review_note`];
    const phaseVersions = (mission?.technical_dossier?.versions || []).filter(version => (
        technicalPhase === 'quoting'
            ? version.document_type === 'QUOTING'
            : ['FABRICATION', 'CUTTING', 'VALUATION'].includes(version.document_type)
    ));
    const latestCuttingVersion = [...(mission?.technical_dossier?.versions || [])]
        .reverse()
        .find(version => version.document_type === 'CUTTING');
    const latestFabricationVersion = [...(mission?.technical_dossier?.versions || [])]
        .reverse()
        .find(version => version.document_type === 'FABRICATION');
    const latestQuotingVersion = [...(mission?.technical_dossier?.versions || [])]
        .reverse()
        .find(version => version.document_type === 'QUOTING');
    const fabricationCrossCheck = useMemo(() => {
        const fabricationRecords = latestFabricationVersion?.parsed_records || [];
        if (!fabricationRecords.length) return null;
        const normalise = value => String(value || '').trim().toUpperCase();
        const openingByLabel = new Map((mission?.openings || []).map(opening => [normalise(opening.label), opening]));
        const quotePositions = new Set((latestQuotingVersion?.parsed_records || []).map(record => normalise(record.position)).filter(Boolean));
        const issues = [];
        fabricationRecords.forEach(record => {
            const position = normalise(record.position);
            const opening = openingByLabel.get(position);
            if (!opening) {
                issues.push(`Ouvrage ${record.position || 'sans repère'} absent du métré.`);
                return;
            }
            if (Number(opening.width_mm) && Number(record.width_mm) && Number(opening.width_mm) !== Number(record.width_mm)) {
                issues.push(`${record.position}: largeur fabrication ${record.width_mm} mm différente du métré ${opening.width_mm} mm.`);
            }
            if (Number(opening.height_mm) && Number(record.height_mm) && Number(opening.height_mm) !== Number(record.height_mm)) {
                issues.push(`${record.position}: hauteur fabrication ${record.height_mm} mm différente du métré ${opening.height_mm} mm.`);
            }
            if (quotePositions.size && !quotePositions.has(position)) {
                issues.push(`${record.position}: repère absent du chiffrage importé.`);
            }
        });
        (mission?.openings || []).forEach(opening => {
            if (!fabricationRecords.some(record => normalise(record.position) === normalise(opening.label))) {
                issues.push(`${opening.label || 'Ouvrage'}: présent au métré mais absent du bon atelier.`);
            }
        });
        if (!latestCuttingVersion?.parsed_records?.length) {
            issues.push('Aucun débit matière exploitable associé au bon atelier.');
        }
        return {
            status: issues.length ? 'warning' : 'ok',
            issues,
            checkedCount: fabricationRecords.length,
            measureCount: mission?.openings?.length || 0,
            quoteCount: quotePositions.size || 0,
            cuttingCount: latestCuttingVersion?.parsed_records?.length || 0,
        };
    }, [latestFabricationVersion, latestQuotingVersion, latestCuttingVersion, mission?.openings]);
    const technicalReservation = technicalGovernance?.execution?.reservation;
    const technicalPreparation = technicalGovernance?.execution?.preparation;
    const technicalPreparationStatus = technicalPreparation?.status;
    const technicalReservationStatus = technicalReservation?.status;
    const technicalReservationPresent = ['reserved', 'consumed'].includes(technicalReservationStatus);
    const technicalDebitConsumed = technicalReservationStatus === 'consumed'
        || technicalPreparationStatus === 'consumed'
        || technicalGovernance?.execution?.consumption?.status === 'consumed'
        || technicalGovernance?.execution?.consumed === true;
    const technicalPreparationHandedOver = ['handed_over', 'consumed'].includes(technicalPreparationStatus);
    const technicalLaunchAuthorized = mission?.technical_dossier?.launch_status === 'VALIDATED';
    const canImportPostLaunchRevision = technicalPhase === 'production'
        && technicalStatus === 'VALIDATED'
        && Boolean(mission?.technical_dossier?.launched_at)
        && productionUnlocked;
    const canCreateTechnicalReservation = Boolean(
        mission?.technical_dossier?.production_status === 'VALIDATED'
        && mission?.technical_dossier?.stock_status === 'VALIDATED'
        && latestCuttingVersion?.parsed_records?.length
        && !technicalReservationPresent
        && canReserveWorkshop
    );

    if (loading || (!isNew && !mission)) {
        return <div className="min-h-screen bg-slate-50 flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-blue-600" /></div>;
    }

    return (
        <div className="min-h-screen bg-slate-50">
            <Sidebar activeView="crm" setActiveView={managerNavigate} isOpen={sidebarOpen} setIsOpen={setSidebarOpen} />
            <main className="min-h-screen lg:ml-72">
                <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slate-200 bg-white px-4 md:px-7">
                    <button onClick={() => setSidebarOpen(true)} className="rounded-lg border border-slate-200 p-2 lg:hidden">
                        <Menu className="h-5 w-5" />
                    </button>
                    <button onClick={() => navigate('/manager?view=crm')} className="inline-flex items-center gap-2 text-sm font-black text-slate-600 hover:text-slate-950">
                        <ArrowLeft className="h-4 w-4" />
                        CRM
                    </button>
                    <ChevronRight className="h-4 w-4 text-slate-300" />
                    <span className="truncate text-sm font-black text-slate-900">
                        {isNew ? 'Créer un dossier de cotes' : mission?.reference}
                    </span>
                </header>

                {error && (
                    <div className="mx-4 mt-4 flex items-start gap-3 border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 md:mx-7">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        {error}
                    </div>
                )}

                {isNew ? (
                    <form className="mmg-measure-dossier" onSubmit={submitPlan}>
                        <section className="border-b border-slate-200 bg-white px-4 py-7 md:px-7">
                            <p className="text-[10px] font-black uppercase tracking-widest text-blue-600">Avant-vente fabrication</p>
                            <h1 className="mt-1 text-2xl font-black text-slate-950 md:text-3xl">Créer un dossier de cotes</h1>
                            <p className="mt-2 max-w-3xl text-sm font-semibold text-slate-500">
                                Choisissez l'origine des mesures. Le contrôle BE reste commun aux trois parcours.
                            </p>
                        </section>
                        <section className="grid gap-8 px-4 py-7 md:px-7 2xl:grid-cols-[minmax(0,1fr)_360px]">
                            <div className="space-y-8">
                                <div>
                                    <h2 className="mb-4 text-lg font-black text-slate-900">1. Origine et responsabilité des cotes</h2>
                                    <div className="grid gap-3 lg:grid-cols-3">
                                        {Object.entries(SOURCE_META).map(([source, meta]) => {
                                            const Icon = meta.icon;
                                            const selected = planForm.source_type === source;
                                            return (
                                                <button
                                                    type="button"
                                                    key={source}
                                                    onClick={() => setPlanForm(current => ({
                                                        ...current,
                                                        source_type: source,
                                                        project_scope: source === 'SITE_VISIT' ? 'SUPPLY_AND_INSTALL' : 'SUPPLY_ONLY',
                                                        assigned_user_id: source === 'SITE_VISIT' ? current.assigned_user_id : '',
                                                        scheduled_start: source === 'SITE_VISIT' ? current.scheduled_start : '',
                                                        scheduled_end: source === 'SITE_VISIT' ? current.scheduled_end : '',
                                                    }))}
                                                    className={`border p-4 text-left transition-colors ${selected ? 'border-blue-600 bg-blue-50' : 'border-slate-200 bg-white hover:border-blue-300'}`}
                                                >
                                                    <Icon className={`h-5 w-5 ${selected ? 'text-blue-700' : 'text-slate-400'}`} />
                                                    <p className="mt-3 text-sm font-black text-slate-950">{meta.label}</p>
                                                    <p className="mt-1 text-xs font-semibold leading-5 text-slate-500">{meta.description}</p>
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <div className="mt-4 grid gap-4 md:grid-cols-2">
                                        <Field label="Périmètre commercial">
                                            <select value={planForm.project_scope} onChange={event => setPlanForm(current => ({ ...current, project_scope: event.target.value }))} className={inputClass}>
                                                <option value="SUPPLY_AND_INSTALL">Fourniture avec pose</option>
                                                <option value="SUPPLY_ONLY">Fourniture seule</option>
                                            </select>
                                        </Field>
                                        <div className={`border px-4 py-3 text-xs font-bold ${planForm.source_type === 'SITE_VISIT' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                                            {planForm.source_type === 'SITE_VISIT'
                                                ? 'Les cotes seront relevées par MMG et pourront être libérées après contrôle BE.'
                                                : planForm.project_scope === 'SUPPLY_ONLY'
                                                    ? 'Après contrôle BE, une validation explicite des cotes par le client sera exigée.'
                                                    : 'Une vérification MMG sur chantier restera obligatoire avant fabrication et pose.'}
                                        </div>
                                    </div>
                                </div>

                                <div className="border-t border-slate-200 pt-7">
                                    <h2 className="mb-4 text-lg font-black text-slate-900">2. Client et chantier</h2>
                                    <div className="grid gap-4 md:grid-cols-2">
                                        <Field label="Client">
                                            <select
                                                value={planForm.client_id}
                                                onChange={event => setPlanForm(current => ({ ...current, client_id: event.target.value, site_address_id: '' }))}
                                                className={inputClass}
                                            >
                                                <option value="">Sélectionner un client</option>
                                                {clients.map(client => <option key={client.id} value={client.id}>{client.name} · {client.phone || 'sans téléphone'}</option>)}
                                            </select>
                                        </Field>
                                        <Field label="Adresse chantier enregistrée">
                                            <select
                                                value={planForm.site_address_id}
                                                disabled={planForm.create_site || !planForm.client_id}
                                                onChange={event => setPlanForm(current => ({ ...current, site_address_id: event.target.value }))}
                                                className={inputClass}
                                            >
                                                <option value="">Choisir une adresse</option>
                                                {sites.map(site => <option key={site.id} value={site.id}>{site.reference} · {site.label} · {site.address_line1}, {site.postal_code} {site.city}</option>)}
                                            </select>
                                        </Field>
                                    </div>
                                    {selectedClient && (
                                        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-l-4 border-blue-500 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-950">
                                            <strong>{selectedClient.name}</strong>
                                            <span>{selectedClient.phone || 'Téléphone non renseigné'}</span>
                                            <span>{selectedClient.email || 'Email non renseigné'}</span>
                                        </div>
                                    )}
                                    <label className="mt-4 flex items-center gap-3 text-sm font-black text-slate-700">
                                        <input
                                            type="checkbox"
                                            checked={planForm.create_site}
                                            onChange={event => setPlanForm(current => ({ ...current, create_site: event.target.checked }))}
                                            className="h-4 w-4"
                                        />
                                        Créer un nouveau chantier
                                    </label>
                                    {planForm.create_site && (
                                        <div className="mt-4 grid gap-4 border-t border-slate-200 pt-4 md:grid-cols-6">
                                            <div className="md:col-span-6 border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-900">
                                                Le numéro chantier sera attribué automatiquement à l'enregistrement.
                                            </div>
                                            <Field label="Nom du chantier" className="md:col-span-2"><input value={planForm.site.label} onChange={event => setPlanForm(current => ({ ...current, site: { ...current.site, label: event.target.value } }))} className={inputClass} /></Field>
                                            <Field label="Adresse" className="md:col-span-4"><input required value={planForm.site.address_line1} onChange={event => setPlanForm(current => ({ ...current, site: { ...current.site, address_line1: event.target.value } }))} className={inputClass} /></Field>
                                            <Field label="Code postal" className="md:col-span-2"><input value={planForm.site.postal_code} onChange={event => setPlanForm(current => ({ ...current, site: { ...current.site, postal_code: event.target.value } }))} className={inputClass} /></Field>
                                            <Field label="Ville" className="md:col-span-3"><input value={planForm.site.city} onChange={event => setPlanForm(current => ({ ...current, site: { ...current.site, city: event.target.value } }))} className={inputClass} /></Field>
                                            <Field label="Pays" className="md:col-span-1"><input value={planForm.site.country} onChange={event => setPlanForm(current => ({ ...current, site: { ...current.site, country: event.target.value } }))} className={inputClass} /></Field>
                                            <Field label="Consignes d'accès" className="md:col-span-6"><textarea value={planForm.site.access_instructions} onChange={event => setPlanForm(current => ({ ...current, site: { ...current.site, access_instructions: event.target.value } }))} className={`${inputClass} min-h-20`} /></Field>
                                        </div>
                                    )}
                                </div>

                                <div className="border-t border-slate-200 pt-7">
                                    <h2 className="mb-4 text-lg font-black text-slate-900">{isSiteVisit ? '3. Affectation et rendez-vous' : '3. Préparation du dossier technique'}</h2>
                                    {isSiteVisit ? (
                                        <div className="grid gap-4 md:grid-cols-3">
                                            <Field label="Métreur affecté">
                                                <select value={planForm.assigned_user_id} onChange={event => setPlanForm(current => ({ ...current, assigned_user_id: event.target.value }))} className={inputClass}>
                                                    <option value="">À affecter</option>
                                                    {users.map(item => <option key={item.id} value={item.id}>{[item.first_name, item.last_name].filter(Boolean).join(' ') || item.username} · {item.job_title || item.role}</option>)}
                                                </select>
                                            </Field>
                                            <Field label="Début planifié"><input type="datetime-local" value={planForm.scheduled_start} onChange={event => setPlanForm(current => ({ ...current, scheduled_start: event.target.value }))} className={inputClass} /></Field>
                                            <Field label="Fin planifiée"><input type="datetime-local" value={planForm.scheduled_end} onChange={event => setPlanForm(current => ({ ...current, scheduled_end: event.target.value }))} className={inputClass} /></Field>
                                        </div>
                                    ) : (
                                        <div className="border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-900">
                                            Le dossier sera créé immédiatement en saisie. Vous pourrez ensuite joindre les plans ou croquis et décrire plusieurs ouvrages avant le contrôle BE.
                                        </div>
                                    )}
                                    <div className="mt-4 grid gap-4 md:grid-cols-2">
                                        <Field label="Objet du dossier"><input value={planForm.purpose} onChange={event => setPlanForm(current => ({ ...current, purpose: event.target.value }))} placeholder="Ex. remplacement de 6 menuiseries" className={inputClass} /></Field>
                                        <Field label="Notes de préparation"><input value={planForm.notes} onChange={event => setPlanForm(current => ({ ...current, notes: event.target.value }))} placeholder="Contraintes, contact, matériel à prévoir" className={inputClass} /></Field>
                                    </div>
                                </div>
                            </div>
                            <aside className="self-start border-t border-slate-200 pt-6 2xl:border-l 2xl:border-t-0 2xl:pl-8 2xl:pt-0">
                                <h2 className="text-lg font-black text-slate-900">Dossier prêt ?</h2>
                                <div className="mt-4 space-y-3 text-sm font-bold text-slate-600">
                                    <p className="flex gap-2"><Check className={`h-4 w-4 shrink-0 ${planForm.client_id ? 'text-emerald-600' : 'text-slate-300'}`} /> Client identifié</p>
                                    <p className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-600" /> Origine des cotes déclarée</p>
                                    <p className="flex gap-2"><Check className={`h-4 w-4 shrink-0 ${planForm.site_address_id || (planForm.create_site && planForm.site.address_line1) ? 'text-emerald-600' : 'text-slate-300'}`} /> Chantier identifié</p>
                                    {isSiteVisit ? (
                                        <>
                                            <p className="flex gap-2"><Check className={`h-4 w-4 shrink-0 ${planForm.assigned_user_id ? 'text-emerald-600' : 'text-slate-300'}`} /> Métreur affecté</p>
                                            <p className="flex gap-2"><Check className={`h-4 w-4 shrink-0 ${planForm.scheduled_start ? 'text-emerald-600' : 'text-slate-300'}`} /> Rendez-vous planifié</p>
                                        </>
                                    ) : (
                                        <p className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-amber-500" /> Validation finale encore bloquée</p>
                                    )}
                                </div>
                                <button disabled={saving} className="mt-7 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 py-3 text-sm font-black text-white hover:bg-blue-500 disabled:opacity-50">
                                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarDays className="h-4 w-4" />}
                                    {isSiteVisit ? 'Créer la mission' : 'Créer le dossier de cotes'}
                                </button>
                            </aside>
                        </section>
                    </form>
                ) : (
                    <>
                        <section className="border-b border-slate-200 bg-white px-4 py-6 md:px-7">
                            <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
                                <div>
                                    <div className="flex flex-wrap items-center gap-3">
                                        <StatusBadge status={mission.status} />
                                        <span className="inline-flex border border-blue-200 bg-blue-50 px-2 py-1 text-[10px] font-black uppercase text-blue-700">{sourceMeta.short}</span>
                                        <span className={`inline-flex border px-2 py-1 text-[10px] font-black uppercase ${verificationMeta[1]}`}>{verificationMeta[0]}</span>
                                        <span className="text-xs font-black text-slate-400">{mission.reference}</span>
                                    </div>
                                    <h1 className="mt-2 text-2xl font-black text-slate-950 md:text-3xl">{mission.client_name}</h1>
                                    <p className="mt-1 text-sm font-bold text-slate-500">{mission.purpose || 'Mission de prise de côtes'}</p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    {mission.status === 'DRAFT' && (
                                        <button onClick={() => changeStatus('IN_CAPTURE')} className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-black text-white">
                                            {isSiteVisit ? 'Démarrer le relevé' : 'Démarrer le contrôle des cotes'}
                                        </button>
                                    )}
                                    {mission.status === 'SCHEDULED' && <button onClick={() => changeStatus('IN_CAPTURE')} className="rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-black text-white">Démarrer le relevé</button>}
                                    {canSendMeasureToReview && <button onClick={() => changeStatus('TO_REVIEW')} className="rounded-lg bg-orange-600 px-4 py-2.5 text-sm font-black text-white">Relevé terminé → contrôle BE</button>}
                                    {mission.status === 'TO_REVIEW' && canReview && (
                                        <>
                                            <button onClick={() => changeStatus('CORRECTION_REQUIRED')} className="rounded-lg border border-red-200 bg-white px-4 py-2.5 text-sm font-black text-red-700">Demander correction</button>
                                            <button onClick={() => changeStatus('VALIDATED')} className="rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-black text-white">Valider le relevé</button>
                                        </>
                                    )}
                                    {mission.status === 'VALIDATED' && mission.verification_status === 'CLIENT_APPROVAL_REQUIRED' && (
                                        <button onClick={() => confirmVerification('CLIENT_APPROVED')} className="rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-black text-white">Confirmer validation client</button>
                                    )}
                                    {mission.status === 'VALIDATED' && mission.verification_status === 'SITE_VERIFICATION_REQUIRED' && canReview && (
                                        <button onClick={() => confirmVerification('SITE_VERIFIED')} className="rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-black text-white">Confirmer vérification chantier MMG</button>
                                    )}
                                    {quoteReadyFromMeasure && (
                                        <button onClick={generateQuote} disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-black text-white disabled:opacity-50">
                                            <FilePlus2 className="h-4 w-4" />
                                            {quoteLinkedToOpportunity ? 'Préparer devis lié à la demande' : 'Préparer devis depuis relevé'}
                                        </button>
                                    )}
                                    {mission.status === 'VALIDATED' && mission.verification_status === 'READY_FOR_FABRICATION' && !quoteReadyFromMeasure && (
                                        <span className="inline-flex items-center rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm font-black text-amber-800">
                                            Chiffrage BE requis avant devis lié
                                        </span>
                                    )}
                                    {mission.status === 'QUOTED' && mission.sale_order_id && (
                                        <button onClick={() => navigate(`/sales/${mission.sale_order_id}`)} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-black text-white">
                                            <FileText className="h-4 w-4" />
                                            Ouvrir le devis
                                        </button>
                                    )}
                                </div>
                            </div>
                            <div className="mt-6 grid gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2 xl:grid-cols-4">
                                <div className="flex gap-3"><MapPin className="h-5 w-5 text-blue-600" /><div><p className="text-[10px] font-black uppercase text-slate-400">Chantier</p><p className="text-sm font-black text-slate-800">{mission.site ? [mission.site.reference, mission.site.label].filter(Boolean).join(' · ') : 'Adresse à préciser'}</p>{mission.site && <p className="mt-0.5 text-xs font-bold text-slate-500">{`${mission.site.address_line1}, ${mission.site.postal_code || ''} ${mission.site.city || ''}`}</p>}</div></div>
                                <div className="flex gap-3"><UserRound className="h-5 w-5 text-indigo-600" /><div><p className="text-[10px] font-black uppercase text-slate-400">{isSiteVisit ? 'Métreur' : 'Origine'}</p><p className="text-sm font-black text-slate-800">{isSiteVisit ? (mission.assigned_user_name || 'Non affecté') : sourceMeta.label}</p></div></div>
                                <div className="flex gap-3"><Clock3 className="h-5 w-5 text-amber-600" /><div><p className="text-[10px] font-black uppercase text-slate-400">{isSiteVisit ? 'Rendez-vous' : 'Périmètre'}</p><p className="text-sm font-black text-slate-800">{isSiteVisit ? formatDate(mission.scheduled_start) : (mission.project_scope === 'SUPPLY_ONLY' ? 'Fourniture seule' : 'Fourniture avec pose')}</p></div></div>
                                <div className="flex gap-3"><ClipboardCheck className="h-5 w-5 text-emerald-600" /><div><p className="text-[10px] font-black uppercase text-slate-400">Avancement</p><p className="text-sm font-black text-slate-800">{completedCount}/{openingCount} ouvrage(s) terminé(s)</p></div></div>
                            </div>
                        </section>

                        {!missionLocked && isSiteVisit && (
                            <section className="border-b border-slate-200 bg-slate-100 px-4 py-4 md:px-7">
                                <div className="grid gap-3 md:grid-cols-4">
                                    <select value={planForm.assigned_user_id} onChange={event => setPlanForm(current => ({ ...current, assigned_user_id: event.target.value }))} className={inputClass}>
                                        <option value="">Métreur à affecter</option>
                                        {users.map(item => <option key={item.id} value={item.id}>{[item.first_name, item.last_name].filter(Boolean).join(' ') || item.username}</option>)}
                                    </select>
                                    <input type="datetime-local" value={planForm.scheduled_start} onChange={event => setPlanForm(current => ({ ...current, scheduled_start: event.target.value }))} className={inputClass} />
                                    <input type="datetime-local" value={planForm.scheduled_end} onChange={event => setPlanForm(current => ({ ...current, scheduled_end: event.target.value }))} className={inputClass} />
                                    <button onClick={savePlan} disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-black text-white"><Save className="h-4 w-4" /> Enregistrer planning</button>
                                </div>
                            </section>
                        )}

                        <section className="border-b border-slate-200 bg-white px-4 py-5 md:px-7">
                            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                                <div>
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Documents source</p>
                                    <h2 className="mt-1 text-base font-black text-slate-900">Plans, croquis et relevés fournis</h2>
                                    <p className="mt-1 text-xs font-semibold text-slate-500">
                                        {mission.source_type === 'CLIENT_DOCUMENTS'
                                            ? 'Au moins un document client est obligatoire avant le contrôle BE.'
                                            : 'Conservez ici les éléments utilisés pour établir les cotes.'}
                                    </p>
                                </div>
                                {!missionLocked && (
                                    <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-black text-blue-700 hover:bg-blue-100">
                                        <Upload className="h-4 w-4" />
                                        Ajouter des documents
                                        <input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.txt" onChange={uploadDocuments} className="hidden" />
                                    </label>
                                )}
                            </div>
                            <div className="mt-4 flex flex-wrap gap-2">
                                {missionDocuments.map(document => (
                                    <div key={document.id} className="flex max-w-full items-center gap-2 border border-slate-200 bg-slate-50 px-3 py-2">
                                        <FileText className="h-4 w-4 shrink-0 text-slate-500" />
                                        <button onClick={() => downloadDocument(document)} className="max-w-64 truncate text-left text-xs font-black text-slate-700 hover:text-blue-700">{document.original_filename}</button>
                                        <button onClick={() => downloadDocument(document)} title="Télécharger" className="p-1 text-slate-400 hover:text-blue-700"><Download className="h-3.5 w-3.5" /></button>
                                        {!missionLocked && <button onClick={() => deleteDocument(document.id)} title="Supprimer" className="p-1 text-slate-400 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>}
                                    </div>
                                ))}
                                {!missionDocuments.length && <p className="text-xs font-bold text-slate-400">Aucun document joint.</p>}
                            </div>
                        </section>

                        {['VALIDATED', 'QUOTED'].includes(mission.status) && mission.technical_dossier && (
                            <section className="border-b border-indigo-200 bg-indigo-50 px-4 py-6 md:px-7">
                                <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
                                    <div className="max-w-2xl">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-indigo-600">Passerelle métier</p>
                                        <div className="mt-1 flex flex-wrap items-center gap-3">
                                            <h2 className="text-lg font-black text-slate-950">Passerelle PROGES / ORGADATA</h2>
                                            <span className={`border px-2 py-1 text-[10px] font-black uppercase ${TECHNICAL_STATUS_META[technicalStatus]?.[1] || TECHNICAL_STATUS_META.DRAFT[1]}`}>
                                                {TECHNICAL_STATUS_META[technicalStatus]?.[0] || technicalStatus}
                                            </span>
                                            <span className="text-xs font-black text-slate-500">{mission.technical_dossier.reference}</span>
                                        </div>
                                        <p className="mt-2 text-sm font-semibold leading-6 text-slate-600">
                                            Le chiffrage précède la signature client. Les fiches de fabrication et de débit ne sont importées qu'après signature.
                                        </p>
                                        <OntologyGuidance
                                            ontology={ontologyQuery.data}
                                            title={technicalPhase === 'quoting' ? 'Repère BE → devis' : 'Repère fabrication → stock → débit'}
                                            subtitle={technicalPhase === 'quoting'
                                                ? 'Le chiffrage technique prépare le devis commercial, sans valoir commande ni consommation matière.'
                                                : 'La fiche fabrication décrit les ouvrages ; seule la fiche de débit alimente la réservation puis le débit réel.'}
                                            entityCodes={technicalPhase === 'quoting'
                                                ? ['measure_mission', 'technical_dossier', 'technical_quotation', 'commercial_quote']
                                                : ['fabrication_sheet', 'cutting_sheet', 'stock_reservation', 'production_order', 'real_workshop_debit']}
                                            permissionEntities={technicalPhase === 'quoting'
                                                ? ['technical_dossier', 'commercial_quote']
                                                : ['technical_dossier', 'stock_reservation', 'production_order', 'real_workshop_debit']}
                                            eventCodes={technicalPhase === 'quoting'
                                                ? ['measure_submitted_to_be', 'technical_dossier_validated', 'quote_sent']
                                                : ['stock_reserved', 'workshop_prepared', 'production_launched', 'stock_consumed']}
                                            sourceSystem={technicalForm.source_system}
                                            documentType={technicalForm.document_type}
                                            className="mt-4"
                                        />
                                        <div className="mt-4 inline-flex border border-indigo-200 bg-white p-1">
                                            <button type="button" onClick={() => setTechnicalForm(current => ({ ...current, document_type: 'QUOTING' }))} className={`px-3 py-2 text-xs font-black ${technicalPhase === 'quoting' ? 'bg-indigo-600 text-white' : 'text-slate-600'}`}>1. Chiffrage</button>
                                            <button type="button" onClick={() => setTechnicalForm(current => ({ ...current, document_type: 'FABRICATION' }))} className={`px-3 py-2 text-xs font-black ${technicalPhase === 'production' ? 'bg-emerald-600 text-white' : 'text-slate-600'}`}>2. Fabrication & débit</button>
                                        </div>
                                        {technicalPhase === 'production' && !productionUnlocked && (
                                            <div className="mt-3 border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-800">Verrouillé jusqu'à la signature du devis client.</div>
                                        )}
                                        {technicalReview && (
                                            <div className="mt-3 border border-red-200 bg-white px-4 py-3 text-sm font-bold text-red-700">
                                                Correction BE : {technicalReview}
                                            </div>
                                        )}
                                        {canImportPostLaunchRevision && !technicalRevisionImportOpen && (
                                            <button
                                                type="button"
                                                onClick={() => setTechnicalRevisionImportOpen(true)}
                                                className="mt-3 inline-flex items-center gap-2 rounded-lg border border-red-200 bg-white px-4 py-2.5 text-xs font-black text-red-700 hover:bg-red-50"
                                            >
                                                <FilePlus2 className="h-4 w-4" />
                                                Importer une nouvelle révision
                                            </button>
                                        )}
                                    </div>

                                    {(
                                        ['DRAFT', 'CORRECTION_REQUIRED'].includes(technicalStatus)
                                        || (
                                            technicalPhase === 'production'
                                            && technicalStatus === 'LOCKED'
                                            && productionUnlocked
                                        )
                                        || (canImportPostLaunchRevision && technicalRevisionImportOpen)
                                    ) && (technicalPhase === 'quoting' || productionUnlocked) && (
                                        <div className="grid w-full gap-2 sm:grid-cols-2 xl:w-[560px]">
                                            {canImportPostLaunchRevision && technicalRevisionImportOpen && (
                                                <div className="border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-800 sm:col-span-2">
                                                    Cette révision intervient après le lancement. Son import rebloquera les validations stock et atelier jusqu’au contrôle de son impact.
                                                    <button
                                                        type="button"
                                                        onClick={() => setTechnicalRevisionImportOpen(false)}
                                                        className="mt-2 block text-xs font-black underline"
                                                    >
                                                        Annuler l’import de révision
                                                    </button>
                                                </div>
                                            )}
                                            {technicalPhase === 'production' && (
                                                <select value={technicalForm.document_type} onChange={event => setTechnicalForm(current => ({ ...current, document_type: event.target.value }))} className={`${inputClass} sm:col-span-2`}>
                                                    <option value="FABRICATION">Fiche de fabrication PDF</option>
                                                    <option value="CUTTING">Débit matière TXT / PDF optimisé</option>
                                                    <option value="VALUATION">Valorisation matière PDF</option>
                                                </select>
                                            )}
                                            <select
                                                value={technicalForm.source_system}
                                                onChange={event => setTechnicalForm(current => ({ ...current, source_system: event.target.value }))}
                                                className={inputClass}
                                            >
                                                <option value="AUTO">Détection automatique</option>
                                                <option value="PROGES">PROGES</option>
                                                <option value="ORGADATA">ORGADATA / LogiKal</option>
                                                <option value="INTERNAL">Document technique MMG</option>
                                                <option value="OTHER">Autre logiciel</option>
                                            </select>
                                            <input
                                                value={technicalForm.source_reference}
                                                onChange={event => setTechnicalForm(current => ({ ...current, source_reference: event.target.value }))}
                                                placeholder="Référence dossier logiciel"
                                                className={inputClass}
                                            />
                                            <input
                                                value={technicalForm.notes}
                                                onChange={event => setTechnicalForm(current => ({ ...current, notes: event.target.value }))}
                                                placeholder="Note de version"
                                                className={`${inputClass} sm:col-span-2`}
                                            />
                                            <button
                                                type="button"
                                                onClick={downloadTechnicalHandoff}
                                                className="inline-flex items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-white px-4 py-3 text-sm font-black text-indigo-700 hover:bg-indigo-100 sm:col-span-2"
                                            >
                                                <Download className="h-4 w-4" />
                                                Télécharger la fiche de transfert des {openingCount} ouvrage(s)
                                            </button>
                                            <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-3 text-sm font-black text-white hover:bg-indigo-500 sm:col-span-2">
                                                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                                                {canImportPostLaunchRevision && technicalRevisionImportOpen
                                                    ? `Importer la révision ${technicalForm.document_type === 'CUTTING' ? 'du débit' : 'de fabrication'}`
                                                    : `Importer ${technicalForm.document_type === 'QUOTING' ? 'le chiffrage' : technicalForm.document_type === 'CUTTING' ? 'le débit' : 'la fabrication'}`}
                                                <input
                                                    type="file"
                                                    accept=".pdf,.txt,.xml,.csv,.json,.zip,.dat,.cut,.dxf"
                                                    onChange={uploadTechnicalVersion}
                                                    disabled={saving}
                                                    className="hidden"
                                                />
                                            </label>
                                        </div>
                                    )}
                                </div>

                                {technicalPhase === 'production' && technicalGovernance && (
                                    <div className="mt-5 border-y border-indigo-200 bg-white">
                                        <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,0.8fr)]">
                                            <div className="border-b border-indigo-100 p-4 md:p-5 lg:border-b-0 lg:border-r">
                                                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                                                    <div>
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-indigo-600">Dossier industriel unique</p>
                                                        <h3 className="mt-1 text-lg font-black text-slate-950">
                                                            {technicalGovernance.external_project_reference || technicalGovernance.dossier_reference}
                                                        </h3>
                                                        <p className="mt-1 text-xs font-bold text-slate-500">
                                                            {technicalGovernance.external_source_system || 'Source à confirmer'}
                                                            {' · '}
                                                            {technicalGovernance.dossier_reference}
                                                        </p>
                                                    </div>
                                                    <div className="flex flex-wrap gap-2">
                                                        {(technicalGovernance.document_matrix?.documents || []).map(document => (
                                                            <span
                                                                key={document.document_type}
                                                                className={`border px-2 py-1 text-[9px] font-black uppercase ${
                                                                    document.present
                                                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                                        : document.required
                                                                        ? 'border-red-200 bg-red-50 text-red-700'
                                                                        : 'border-slate-200 bg-slate-50 text-slate-500'
                                                                }`}
                                                            >
                                                                {document.document_type} {document.present ? `V${document.version_number}` : document.required ? 'manquant' : 'optionnel'}
                                                            </span>
                                                        ))}
                                                    </div>
                                                </div>

                                                <div className="mt-5 grid gap-2 sm:grid-cols-3">
                                                    {[
                                                        ['1', 'Contrôle BE', technicalGovernance.gates?.be, mission.technical_dossier.production_validated_by],
                                                        ['2', 'Validation stock', technicalGovernance.gates?.stock, mission.technical_dossier.stock_validated_by],
                                                        ['3', 'Autorisation atelier', technicalGovernance.gates?.launch, mission.technical_dossier.launch_validated_by],
                                                    ].map(([number, label, status, actor]) => (
                                                        <div key={label} className={`border px-3 py-3 ${
                                                            status === 'VALIDATED'
                                                                ? 'border-emerald-200 bg-emerald-50'
                                                                : status === 'CORRECTION_REQUIRED'
                                                                ? 'border-red-200 bg-red-50'
                                                                : status === 'TO_REVIEW'
                                                                ? 'border-orange-200 bg-orange-50'
                                                                : 'border-slate-200 bg-slate-50'
                                                        }`}>
                                                            <div className="flex items-center gap-2">
                                                                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-900 text-[10px] font-black text-white">{number}</span>
                                                                <p className="text-xs font-black text-slate-900">{label}</p>
                                                            </div>
                                                            <p className="mt-2 text-[10px] font-black uppercase text-slate-500">
                                                                {{
                                                                    VALIDATED: 'Validé',
                                                                    TO_REVIEW: 'À contrôler',
                                                                    CORRECTION_REQUIRED: 'Bloqué',
                                                                    LOCKED: 'Verrouillé',
                                                                    DRAFT: 'À compléter',
                                                                }[status] || status || 'Verrouillé'}
                                                            </p>
                                                            {actor && <p className="mt-1 truncate text-[10px] font-bold text-slate-500">{actor}</p>}
                                                        </div>
                                                    ))}
                                                </div>

                                                <div className="mt-4">
                                                    <label htmlFor="technical-stock-source" className="mb-2 block text-xs font-bold text-slate-700">Emplacement source du stock</label>
                                                    <select
                                                        id="technical-stock-source"
                                                        value={technicalGovernance.stock_source?.location_id || ''}
                                                        onChange={event => updateTechnicalStockSource(event.target.value)}
                                                        disabled={saving || !canReviewStock || technicalGovernance.stock_source?.locked}
                                                        className="w-full min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 disabled:bg-slate-50"
                                                    >
                                                        <option value="" disabled>Choisir un emplacement source</option>
                                                        {(technicalGovernance.stock_source?.options || []).map(location => (
                                                            <option key={location.id} value={location.id}>{location.label}</option>
                                                        ))}
                                                    </select>
                                                </div>
                                                <div className="mt-4 flex flex-wrap gap-2">
                                                    {technicalStatus === 'VALIDATED' && canReview && !technicalGovernance.stock_source?.locked && (
                                                        <button onClick={() => reviewTechnicalDossier('REQUEST_CORRECTION')} disabled={saving} className="rounded-lg border border-orange-200 px-4 py-2.5 text-xs font-black text-orange-700">
                                                            Corriger les documents BE
                                                        </button>
                                                    )}
                                                    {mission.technical_dossier.production_status === 'VALIDATED' && ['TO_REVIEW', 'CORRECTION_REQUIRED'].includes(mission.technical_dossier.stock_status) && canReviewStock && (
                                                        <>
                                                            <button onClick={() => reviewTechnicalGate('STOCK', 'VALIDATE')} disabled={saving} className="rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-black text-white">
                                                                Valider les données stock
                                                            </button>
                                                            <button onClick={() => reviewTechnicalGate('STOCK', 'REQUEST_CORRECTION')} disabled={saving} className="rounded-lg border border-red-200 px-4 py-2.5 text-xs font-black text-red-700">
                                                                Bloquer côté stock
                                                            </button>
                                                        </>
                                                    )}
                                                    {mission.technical_dossier.stock_status === 'VALIDATED' && ['TO_REVIEW', 'CORRECTION_REQUIRED'].includes(mission.technical_dossier.launch_status) && canReviewLaunch && (
                                                        <>
                                                            <button onClick={() => reviewTechnicalGate('LAUNCH', 'VALIDATE')} disabled={saving} className="rounded-lg bg-slate-950 px-4 py-2.5 text-xs font-black text-white">
                                                                Autoriser le lancement atelier
                                                            </button>
                                                            <button onClick={() => reviewTechnicalGate('LAUNCH', 'REQUEST_CORRECTION')} disabled={saving} className="rounded-lg border border-red-200 px-4 py-2.5 text-xs font-black text-red-700">
                                                                Bloquer le lancement
                                                            </button>
                                                        </>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="p-4 md:p-5">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Exécution matière</p>
                                                <div className="mt-3 grid grid-cols-3 gap-2">
                                                    {[
                                                        ['OK', technicalGovernance.stock?.ok_count || 0, 'text-emerald-700'],
                                                        ['Inconnues', technicalGovernance.stock?.unknown_count || 0, 'text-red-700'],
                                                        ['Manques', technicalGovernance.stock?.shortage_count || 0, 'text-orange-700'],
                                                    ].map(([label, value, color]) => (
                                                        <div key={label} className="border border-slate-200 bg-slate-50 px-3 py-3">
                                                            <p className="text-[9px] font-black uppercase text-slate-400">{label}</p>
                                                            <p className={`mt-1 text-xl font-black ${color}`}>{value}</p>
                                                        </div>
                                                    ))}
                                                </div>
                                                <div className="mt-4 border border-slate-200" aria-label="Flux d'exécution atelier">
                                                    <OntologyGuidance
                                                        ontology={ontologyQuery.data}
                                                        title="Ordre métier verrouillé"
                                                        subtitle="Réserver stock → préparer/remettre le bon atelier → lancer fabrication → consommer le débit réel."
                                                        entityCodes={['stock_reservation', 'workshop_preparation', 'production_order', 'real_workshop_debit']}
                                                        permissionEntities={['stock_reservation', 'workshop_preparation', 'production_order', 'real_workshop_debit']}
                                                        compact
                                                        className="m-3 bg-slate-50"
                                                    />
                                                    {[
                                                        {
                                                            label: '1. Réservation atelier',
                                                            value: technicalReservationPresent
                                                                ? `${technicalReservation.reference} · ${technicalReservationStatus === 'consumed' ? 'consommée' : 'réservée'}`
                                                                : technicalReservationStatus === 'cancelled'
                                                                    ? `${technicalReservation.reference} · annulée, à recréer`
                                                                : mission.technical_dossier.stock_status === 'VALIDATED'
                                                                    ? 'À créer depuis le débit'
                                                                    : 'En attente de validation stock',
                                                            complete: technicalReservationPresent || technicalDebitConsumed,
                                                        },
                                                        {
                                                            label: '2. Préparation magasin',
                                                            value: technicalReservationPresent && technicalPreparation
                                                                ? `${technicalPreparation.reference} · ${{
                                                                    draft: 'en préparation',
                                                                    ready: 'prête à remettre',
                                                                    handed_over: 'remise à l’atelier',
                                                                    consumed: 'consommée',
                                                                    returned: 'retournée au magasin',
                                                                    cancelled: 'annulée',
                                                                }[technicalPreparationStatus] || technicalPreparationStatus}`
                                                                : technicalReservationPresent
                                                                    ? 'À créer dans le module Stock'
                                                                    : 'Verrouillée avant réservation',
                                                            complete: technicalReservationPresent && (technicalPreparationHandedOver || technicalDebitConsumed),
                                                        },
                                                        {
                                                            label: '3. Lancement atelier',
                                                            value: technicalLaunchAuthorized
                                                                ? `Autorisé${mission.technical_dossier.launch_validated_by ? ` par ${mission.technical_dossier.launch_validated_by}` : ''}`
                                                                : technicalReservationPresent
                                                                    ? 'En attente d’autorisation'
                                                                    : 'Verrouillé avant réservation',
                                                            complete: technicalLaunchAuthorized,
                                                        },
                                                        {
                                                            label: '4. Débit matière réel',
                                                            value: technicalDebitConsumed
                                                                ? 'Débit enregistré dans le stock'
                                                                : technicalLaunchAuthorized && technicalPreparationHandedOver
                                                                    ? 'Autorisé, à enregistrer dans Stock'
                                                                    : technicalLaunchAuthorized
                                                                        ? 'En attente de remise atelier'
                                                                        : 'Verrouillé avant lancement',
                                                            complete: technicalDebitConsumed,
                                                        },
                                                    ].map((step, index, steps) => (
                                                        <div
                                                            key={step.label}
                                                            className={`flex gap-3 px-3 py-3 ${index < steps.length - 1 ? 'border-b border-slate-100' : ''}`}
                                                        >
                                                            <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                                                                step.complete
                                                                    ? 'bg-emerald-600 text-white'
                                                                    : 'border border-slate-300 bg-white text-slate-400'
                                                            }`}>
                                                                {step.complete ? <Check className="h-3 w-3" /> : <Clock3 className="h-3 w-3" />}
                                                            </span>
                                                            <div className="min-w-0">
                                                                <p className="text-[10px] font-black uppercase tracking-wider text-slate-500">{step.label}</p>
                                                                <p className="mt-0.5 text-xs font-black text-slate-800">{step.value}</p>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>

                                                {technicalExecutionNotice && (
                                                    <div className="mt-3 border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-black text-emerald-800">
                                                        {technicalExecutionNotice}
                                                    </div>
                                                )}

                                                {canCreateTechnicalReservation && (
                                                    <button
                                                        type="button"
                                                        onClick={createTechnicalReservation}
                                                        disabled={saving}
                                                        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-3 text-xs font-black text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                                                    >
                                                        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
                                                        Créer la réservation depuis ce débit
                                                    </button>
                                                )}

                                                {technicalReservationPresent && !technicalDebitConsumed && (
                                                    <button
                                                        type="button"
                                                        onClick={() => navigate('/stock')}
                                                        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-xs font-black text-slate-800 hover:bg-slate-50"
                                                    >
                                                        Ouvrir la préparation et le débit dans Stock
                                                        <ChevronRight className="h-4 w-4" />
                                                    </button>
                                                )}

                                                {technicalLaunchAuthorized
                                                    && technicalGovernance.execution?.sale_order_id
                                                    && !technicalGovernance.execution?.production_orders?.length && (
                                                    <button
                                                        type="button"
                                                        onClick={() => navigate(`/sales/${technicalGovernance.execution.sale_order_id}`)}
                                                        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-950 px-4 py-3 text-xs font-black text-white hover:bg-slate-800"
                                                    >
                                                        Ouvrir la commande et lancer la production
                                                        <ChevronRight className="h-4 w-4" />
                                                    </button>
                                                )}

                                                <div className="mt-3 flex items-center justify-between gap-4 text-xs">
                                                    <span className="font-bold text-slate-500">Ordres atelier</span>
                                                    <span className="text-right font-black text-slate-800">{technicalGovernance.execution?.production_orders?.length || 0}</span>
                                                </div>
                                                <textarea
                                                    value={technicalReviewNote}
                                                    onChange={event => setTechnicalReviewNote(event.target.value)}
                                                    rows={2}
                                                    placeholder="Note de validation ou motif de blocage"
                                                    className={`${inputClass} mt-4 resize-none`}
                                                />
                                            </div>
                                        </div>

                                        {technicalGovernance.latest_revision?.comparison_summary?.has_changes && (
                                            <div className={`border-t px-4 py-4 md:px-5 ${
                                                technicalGovernance.latest_revision.impact_status === 'BLOCKING'
                                                    ? 'border-red-200 bg-red-50'
                                                    : 'border-amber-200 bg-amber-50'
                                            }`}>
                                                <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                                                    <div>
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-red-700">Impact de révision V{technicalGovernance.latest_revision.version_number}</p>
                                                        <p className="mt-1 text-sm font-black text-slate-900">
                                                            {technicalGovernance.latest_revision.comparison_summary.added_count} ajout(s),
                                                            {' '}{technicalGovernance.latest_revision.comparison_summary.removed_count} retrait(s),
                                                            {' '}{technicalGovernance.latest_revision.comparison_summary.changed_count} quantité(s) modifiée(s)
                                                        </p>
                                                        <p className="mt-1 text-xs font-bold text-slate-600">
                                                            Delta matière : {technicalGovernance.latest_revision.comparison_summary.quantity_delta > 0 ? '+' : ''}
                                                            {technicalGovernance.latest_revision.comparison_summary.quantity_delta}
                                                        </p>
                                                    </div>
                                                    {technicalGovernance.latest_revision.revision_status === 'PENDING' && canReview && (
                                                        <div className="flex gap-2">
                                                            <button onClick={() => reviewTechnicalRevision('REQUEST_CORRECTION')} disabled={saving} className="rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-black text-red-700">Refuser</button>
                                                            <button onClick={() => reviewTechnicalRevision('VALIDATE')} disabled={saving} className="rounded-lg bg-red-700 px-3 py-2 text-xs font-black text-white">Accepter la révision</button>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {technicalPhase === 'quoting' && latestQuotingVersion && (
                                    <div className="mt-5 overflow-hidden border border-indigo-200 bg-white">
                                        <div className="flex flex-col gap-3 border-b border-indigo-100 bg-indigo-50/60 px-4 py-4 md:flex-row md:items-start md:justify-between md:px-5">
                                            <div>
                                                <p className="text-[10px] font-black uppercase tracking-widest text-indigo-600">Prévisualisation du chiffrage importé</p>
                                                <h3 className="mt-1 text-base font-black text-slate-950">
                                                    {latestQuotingVersion.detected_source_system || latestQuotingVersion.source_system}
                                                    {' · '}
                                                    {latestQuotingVersion.detected_project_reference || latestQuotingVersion.source_reference || `V${latestQuotingVersion.version_number}`}
                                                </h3>
                                                <p className="mt-1 text-xs font-bold text-slate-500">
                                                    Les montants ci-dessous alimenteront le devis après validation BE.
                                                </p>
                                            </div>
                                            <span className={`border px-2 py-1 text-[10px] font-black uppercase ${ANALYSIS_STATUS_META[latestQuotingVersion.analysis_status]?.[1] || ANALYSIS_STATUS_META.PENDING[1]}`}>
                                                {ANALYSIS_STATUS_META[latestQuotingVersion.analysis_status]?.[0] || latestQuotingVersion.analysis_status}
                                            </span>
                                        </div>

                                        <div className="grid gap-2 border-b border-slate-100 p-4 sm:grid-cols-2 lg:grid-cols-5 md:p-5">
                                            {[
                                                ['Lignes', latestQuotingVersion.parsed_summary?.line_count || 0],
                                                ['Ouvrages', latestQuotingVersion.parsed_summary?.total_quantity || 0],
                                                ['HT brut', formatMoney(latestQuotingVersion.parsed_summary?.subtotal_before_discount)],
                                                ['Remise', formatMoney(latestQuotingVersion.parsed_summary?.discount_amount)],
                                                ['HT net', formatMoney(latestQuotingVersion.parsed_summary?.subtotal_after_discount)],
                                            ].map(([label, value]) => (
                                                <div key={label} className="border border-slate-200 bg-slate-50 px-3 py-3">
                                                    <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">{label}</p>
                                                    <p className="mt-1 text-base font-black text-slate-900">{value}</p>
                                                </div>
                                            ))}
                                        </div>

                                        {!!latestQuotingVersion.parsed_issues?.length && (
                                            <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 md:px-5">
                                                <p className="text-xs font-black text-amber-950">Écarts à contrôler</p>
                                                <ul className="mt-2 space-y-1 text-xs font-semibold text-amber-900">
                                                    {latestQuotingVersion.parsed_issues.map((issue, index) => (
                                                        <li key={`${issue.code}-${index}`}>
                                                            {issue.severity === 'error' ? 'Bloquant' : 'Alerte'} · {issue.message}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}

                                        {latestQuotingVersion.comparison_summary?.has_changes && (
                                            <div className="border-b border-blue-200 bg-blue-50 px-4 py-3 text-xs font-bold text-blue-900 md:px-5">
                                                Écart avec la version précédente :
                                                {' '}{latestQuotingVersion.comparison_summary.added_count} ajout(s),
                                                {' '}{latestQuotingVersion.comparison_summary.removed_count} retrait(s),
                                                {' '}{latestQuotingVersion.comparison_summary.changed_count} modification(s),
                                                {' '}delta {formatMoney(latestQuotingVersion.comparison_summary.total_delta)}.
                                            </div>
                                        )}

                                        <div className="overflow-x-auto">
                                            <table className="min-w-[880px] w-full text-left">
                                                <thead className="bg-slate-50 text-[9px] font-black uppercase tracking-wider text-slate-400">
                                                    <tr>
                                                        <th className="px-4 py-2.5">Position</th>
                                                        <th className="px-4 py-2.5">Désignation</th>
                                                        <th className="px-4 py-2.5 text-right">Dimensions</th>
                                                        <th className="px-4 py-2.5 text-right">Qté</th>
                                                        <th className="px-4 py-2.5 text-right">P.U. HT</th>
                                                        <th className="px-4 py-2.5 text-right">Total HT</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100 text-xs">
                                                    {(latestQuotingVersion.parsed_records || []).map((record, index) => (
                                                        <tr key={`${record.position}-${index}`}>
                                                            <td className="px-4 py-3 font-black text-indigo-700">{record.position || `Ligne ${index + 1}`}</td>
                                                            <td className="max-w-lg px-4 py-3 font-bold text-slate-800">{record.description}</td>
                                                            <td className="px-4 py-3 text-right font-bold text-slate-600">
                                                                {record.width_mm && record.height_mm ? `${record.width_mm} × ${record.height_mm} mm` : '—'}
                                                            </td>
                                                            <td className="px-4 py-3 text-right font-black text-slate-700">{record.quantity}</td>
                                                            <td className="px-4 py-3 text-right font-black text-slate-800">{formatMoney(record.unit_price)}</td>
                                                            <td className="px-4 py-3 text-right font-black text-slate-950">{formatMoney(record.total_price)}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                )}

                                <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
                                    <div className="overflow-hidden border border-indigo-200 bg-white">
                                        <div className="hidden grid-cols-[70px_100px_minmax(0,1fr)_150px_80px] gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2 text-[10px] font-black uppercase text-slate-400 md:grid">
                                            <span>Version</span><span>Source</span><span>Fichier</span><span>Analyse</span><span>Ouvrages</span>
                                        </div>
                                        {[...phaseVersions].reverse().map(version => (
                                            <button
                                                key={version.id}
                                                onClick={() => downloadTechnicalVersion(version)}
                                                className="grid w-full gap-2 border-b border-slate-100 px-4 py-3 text-left last:border-0 hover:bg-indigo-50 md:grid-cols-[70px_100px_minmax(0,1fr)_150px_80px] md:items-center md:gap-3"
                                            >
                                                <span className="text-sm font-black text-indigo-700">V{version.version_number}<span className="block text-[9px] text-slate-400">{version.document_type}</span></span>
                                                <span className="text-xs font-black text-slate-700">{version.source_system}</span>
                                                <span className="min-w-0">
                                                    <span className="block truncate text-xs font-black text-slate-800">{version.original_filename}</span>
                                                    <span className="block truncate text-[10px] font-bold text-slate-400">{version.checksum_sha256.slice(0, 12)} · {formatDate(version.created_at)}</span>
                                                </span>
                                                <span>
                                                    <span className={`inline-flex border px-2 py-1 text-[9px] font-black uppercase ${ANALYSIS_STATUS_META[version.analysis_status]?.[1] || ANALYSIS_STATUS_META.PENDING[1]}`}>
                                                        {ANALYSIS_STATUS_META[version.analysis_status]?.[0] || version.analysis_status || 'En attente'}
                                                    </span>
                                                    {version.detected_project_reference && (
                                                        <span className="mt-1 block truncate text-[10px] font-black text-slate-500">{version.detected_project_reference}</span>
                                                    )}
                                                </span>
                                                <span className="text-xs font-black text-slate-600">{version.opening_ids.length}/{openingCount}</span>
                                            </button>
                                        ))}
                                        {!phaseVersions.length && (
                                            <p className="px-4 py-8 text-center text-sm font-bold text-slate-400">Aucun document importé pour cette phase.</p>
                                        )}
                                    </div>

                                    <div className="border border-indigo-200 bg-white p-4">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Contrôle BE</p>
                                        {['DRAFT', 'CORRECTION_REQUIRED'].includes(technicalStatus) && (
                                            <>
                                                <p className="mt-2 text-sm font-bold text-slate-600">Soumettez la dernière version quand elle couvre tous les ouvrages.</p>
                                                <button
                                                    onClick={submitTechnicalDossier}
                                                    disabled={saving || !phaseVersions.length}
                                                    className="mt-4 w-full rounded-lg bg-orange-600 px-4 py-3 text-sm font-black text-white disabled:opacity-40"
                                                >
                                                    Envoyer au contrôle BE
                                                </button>
                                            </>
                                        )}
                                        {technicalStatus === 'TO_REVIEW' && (
                                            <>
                                                <textarea
                                                    value={technicalReviewNote}
                                                    onChange={event => setTechnicalReviewNote(event.target.value)}
                                                    rows={3}
                                                    placeholder="Observation ou correction attendue"
                                                    className={`${inputClass} mt-3 resize-none`}
                                                />
                                                {canReview ? (
                                                    <div className="mt-3 grid grid-cols-2 gap-2">
                                                        <button onClick={() => reviewTechnicalDossier('REQUEST_CORRECTION')} disabled={saving} className="rounded-lg border border-red-200 px-3 py-2.5 text-xs font-black text-red-700">À corriger</button>
                                                        <button onClick={() => reviewTechnicalDossier('VALIDATE')} disabled={saving} className="rounded-lg bg-emerald-600 px-3 py-2.5 text-xs font-black text-white">Valider BE</button>
                                                    </div>
                                                ) : (
                                                    <p className="mt-3 text-xs font-bold text-orange-700">En attente d’un profil habilité BE.</p>
                                                )}
                                            </>
                                        )}
                                        {technicalStatus === 'VALIDATED' && (
                                            <div className="mt-3 border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm font-bold text-emerald-800">
                                                {technicalPhase === 'quoting'
                                                    ? `Chiffrage validé par ${mission.technical_dossier.quoting_validated_by || 'le BE'} le ${formatDate(mission.technical_dossier.quoting_validated_at)}. La proposition client est déverrouillée.`
                                                    : `Fabrication et débit validés par ${mission.technical_dossier.production_validated_by || 'le BE'} le ${formatDate(mission.technical_dossier.production_validated_at)}.`}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {technicalPhase === 'production' && latestFabricationVersion?.parsed_records?.length > 0 && (
                                    <div className="mt-5 overflow-hidden border border-sky-200 bg-white">
                                        <div className="flex flex-col gap-3 border-b border-sky-100 bg-sky-50/70 px-4 py-4 md:flex-row md:items-start md:justify-between md:px-5">
                                            <div>
                                                <p className="text-[10px] font-black uppercase tracking-widest text-sky-700">Prévisualisation fabrication importée</p>
                                                <h3 className="mt-1 text-base font-black text-slate-950">
                                                    {latestFabricationVersion.detected_source_system || latestFabricationVersion.source_system}
                                                    {' · '}
                                                    {latestFabricationVersion.detected_project_reference || latestFabricationVersion.source_reference || `V${latestFabricationVersion.version_number}`}
                                                </h3>
                                                <p className="mt-1 text-xs font-bold text-slate-500">
                                                    Ouvrages, systèmes et consignes extraits du bon d’atelier. Le débit matière reste contrôlé séparément.
                                                </p>
                                            </div>
                                            <span className={`border px-2 py-1 text-[10px] font-black uppercase ${ANALYSIS_STATUS_META[latestFabricationVersion.analysis_status]?.[1] || ANALYSIS_STATUS_META.PENDING[1]}`}>
                                                {ANALYSIS_STATUS_META[latestFabricationVersion.analysis_status]?.[0] || latestFabricationVersion.analysis_status}
                                            </span>
                                        </div>

                                        <div className="grid gap-2 border-b border-slate-100 p-4 sm:grid-cols-2 lg:grid-cols-5 md:p-5">
                                            {[
                                                ['Ouvrages', latestFabricationVersion.parsed_summary?.opening_count ?? latestFabricationVersion.parsed_records?.length ?? 0],
                                                ['Quantité', latestFabricationVersion.parsed_summary?.total_quantity ?? 0],
                                                ['Systèmes', Object.keys(latestFabricationVersion.parsed_summary?.systems || {}).length],
                                                ['Vitrages', latestFabricationVersion.parsed_summary?.with_glazing ?? 0],
                                                ['Accessoires', latestFabricationVersion.parsed_summary?.with_accessories ?? 0],
                                            ].map(([label, value]) => (
                                                <div key={label} className="border border-slate-200 bg-slate-50 px-3 py-3">
                                                    <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">{label}</p>
                                                    <p className="mt-1 text-lg font-black text-slate-900">{value}</p>
                                                </div>
                                            ))}
                                        </div>

                                        {fabricationCrossCheck && (
                                            <div className={`border-b px-4 py-3 md:px-5 ${
                                                fabricationCrossCheck.status === 'ok'
                                                    ? 'border-emerald-200 bg-emerald-50'
                                                    : 'border-amber-200 bg-amber-50'
                                            }`}>
                                                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                                                    <div>
                                                        <p className={`text-xs font-black ${
                                                            fabricationCrossCheck.status === 'ok' ? 'text-emerald-950' : 'text-amber-950'
                                                        }`}>
                                                            Contrôle croisé métré / chiffrage / débit
                                                        </p>
                                                        <p className={`mt-1 text-xs font-semibold ${
                                                            fabricationCrossCheck.status === 'ok' ? 'text-emerald-800' : 'text-amber-900'
                                                        }`}>
                                                            {fabricationCrossCheck.status === 'ok'
                                                                ? 'Aucun écart automatique détecté entre la fiche fabrication importée et les données disponibles.'
                                                                : 'Des écarts automatiques restent à contrôler avant certification sans réserve.'}
                                                        </p>
                                                    </div>
                                                    <div className="grid grid-cols-4 gap-2 text-center text-[10px] font-black uppercase text-slate-500">
                                                        {[
                                                            ['Fab', fabricationCrossCheck.checkedCount],
                                                            ['Métré', fabricationCrossCheck.measureCount],
                                                            ['Chiffrage', fabricationCrossCheck.quoteCount],
                                                            ['Débit', fabricationCrossCheck.cuttingCount],
                                                        ].map(([label, value]) => (
                                                            <span key={label} className="border border-white/70 bg-white/60 px-2 py-1">
                                                                {label}<span className="block text-sm text-slate-900">{value}</span>
                                                            </span>
                                                        ))}
                                                    </div>
                                                </div>
                                                {!!fabricationCrossCheck.issues.length && (
                                                    <ul className="mt-3 space-y-1 text-xs font-semibold text-amber-900">
                                                        {fabricationCrossCheck.issues.slice(0, 6).map((issue, index) => (
                                                            <li key={`fabrication-cross-check-${index}`}>• {issue}</li>
                                                        ))}
                                                    </ul>
                                                )}
                                            </div>
                                        )}

                                        {!!latestFabricationVersion.parsed_issues?.length && (
                                            <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 md:px-5">
                                                <p className="text-xs font-black text-amber-950">Écarts à contrôler sur le bon atelier</p>
                                                <ul className="mt-2 space-y-1 text-xs font-semibold text-amber-900">
                                                    {latestFabricationVersion.parsed_issues.slice(0, 5).map((issue, index) => (
                                                        <li key={`${issue.code || 'issue'}-${index}`}>• {issue.message || issue.detail || String(issue)}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}

                                        <div className="overflow-x-auto">
                                            <table className="min-w-[980px] w-full text-left text-xs">
                                                <thead className="bg-slate-50 text-[9px] font-black uppercase tracking-wider text-slate-400">
                                                    <tr>
                                                        <th className="px-4 py-2.5">Position</th>
                                                        <th className="px-4 py-2.5">Système</th>
                                                        <th className="px-4 py-2.5">Type</th>
                                                        <th className="px-4 py-2.5 text-right">Dimensions</th>
                                                        <th className="px-4 py-2.5">Finition</th>
                                                        <th className="px-4 py-2.5">Vitrage</th>
                                                        <th className="px-4 py-2.5">Accessoires / remarques</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {latestFabricationVersion.parsed_records.slice(0, 12).map((record, index) => (
                                                        <tr key={`${record.position || 'fab'}-${index}`}>
                                                            <td className="px-4 py-3 font-black text-sky-700">{record.position || `Ouvrage ${index + 1}`}</td>
                                                            <td className="px-4 py-3 font-bold text-slate-800">{record.system || '—'}</td>
                                                            <td className="px-4 py-3 font-bold text-slate-600">{record.opening_type || '—'}</td>
                                                            <td className="px-4 py-3 text-right font-black text-slate-800">
                                                                {record.width_mm && record.height_mm ? `${record.width_mm} × ${record.height_mm} mm` : '—'}
                                                            </td>
                                                            <td className="px-4 py-3 font-bold text-slate-600">{record.finish || '—'}</td>
                                                            <td className="px-4 py-3 font-bold text-slate-600">{record.glazing || '—'}</td>
                                                            <td className="max-w-sm px-4 py-3 font-bold text-slate-600">
                                                                {record.accessories?.length ? record.accessories.join(', ') : record.remarks || '—'}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                            {latestFabricationVersion.parsed_records.length > 12 && (
                                                <p className="border-t border-slate-100 px-4 py-2 text-[10px] font-bold text-slate-500">
                                                    {latestFabricationVersion.parsed_records.length - 12} ouvrage(s) supplémentaire(s) conservé(s) dans cette version.
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                )}

                                {technicalPhase === 'production' && latestCuttingVersion && (
                                    <div className="mt-5 border border-slate-200 bg-white p-4 md:p-5">
                                        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                                            <div>
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Contrôle des données matière</p>
                                                <h3 className="mt-1 text-base font-black text-slate-950">Dernier débit analysé · V{latestCuttingVersion.version_number}</h3>
                                                <p className="mt-1 text-xs font-bold text-slate-500">
                                                    {latestCuttingVersion.detected_project_reference || 'Référence dossier non détectée'}
                                                    {' · '}
                                                    {latestCuttingVersion.detected_source_system || latestCuttingVersion.source_system}
                                                </p>
                                            </div>
                                            <div className="flex flex-wrap gap-2">
                                                <span className={`border px-2 py-1 text-[10px] font-black uppercase ${ANALYSIS_STATUS_META[latestCuttingVersion.analysis_status]?.[1] || ANALYSIS_STATUS_META.PENDING[1]}`}>
                                                    {ANALYSIS_STATUS_META[latestCuttingVersion.analysis_status]?.[0] || latestCuttingVersion.analysis_status || 'En attente'}
                                                </span>
                                                {latestCuttingVersion.stock_data_approved_at && (
                                                    <span className="border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-black uppercase text-emerald-700">
                                                        Données stock validées
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        {latestCuttingVersion.parsed_summary && (
                                            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                                                {[
                                                    ['Lignes matière', latestCuttingVersion.parsed_summary.debit_lines
                                                        ?? latestCuttingVersion.parsed_summary.total_lines
                                                        ?? latestCuttingVersion.parsed_summary.line_count
                                                        ?? latestCuttingVersion.parsed_records?.length
                                                        ?? 0],
                                                    ['Quantité totale', latestCuttingVersion.parsed_summary.total_quantity ?? 0],
                                                    ['Références', latestCuttingVersion.parsed_summary.unique_references ?? latestCuttingVersion.parsed_records?.length ?? 0],
                                                    ['Alertes', latestCuttingVersion.parsed_issues?.length ?? 0],
                                                ].map(([label, value]) => (
                                                    <div key={label} className="border border-slate-200 bg-slate-50 px-3 py-3">
                                                        <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">{label}</p>
                                                        <p className="mt-1 text-lg font-black text-slate-900">{value}</p>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        {!!latestCuttingVersion.parsed_issues?.length && (
                                            <div className="mt-4 border border-amber-200 bg-amber-50 px-4 py-3">
                                                <p className="text-xs font-black text-amber-900">Points à contrôler avant validation BE</p>
                                                <ul className="mt-2 space-y-1 text-xs font-semibold text-amber-800">
                                                    {latestCuttingVersion.parsed_issues.slice(0, 5).map((issue, index) => (
                                                        <li key={`${issue.code || 'issue'}-${index}`}>• {issue.message || issue.detail || String(issue)}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}

                                        {!!latestCuttingVersion.parsed_records?.length && (
                                            <div className="mt-4 overflow-x-auto border border-slate-200">
                                                <table className="w-full min-w-[680px] text-left text-xs">
                                                    <thead className="bg-slate-50 text-[9px] font-black uppercase tracking-wider text-slate-400">
                                                        <tr>
                                                            <th className="px-3 py-2">Référence</th>
                                                            <th className="px-3 py-2">Fournisseur</th>
                                                            <th className="px-3 py-2">Quantité</th>
                                                            <th className="px-3 py-2">Unité</th>
                                                            <th className="px-3 py-2">Longueur</th>
                                                            <th className="px-3 py-2">Coupe</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {latestCuttingVersion.parsed_records.slice(0, 12).map((record, index) => (
                                                            <tr key={`${record.reference || 'record'}-${index}`} className="border-t border-slate-100">
                                                                <td className="px-3 py-2 font-black text-slate-800">{record.reference || '—'}</td>
                                                                <td className="px-3 py-2 font-bold text-slate-600">{record.supplier || '—'}</td>
                                                                <td className="px-3 py-2 font-black text-slate-800">{record.quantity ?? '—'}</td>
                                                                <td className="px-3 py-2 font-bold text-slate-600">{record.unit || '—'}</td>
                                                                <td className="px-3 py-2 font-bold text-slate-600">{record.length_mm ? `${record.length_mm} mm` : '—'}</td>
                                                                <td className="px-3 py-2 font-bold text-slate-600">
                                                                    {record.cut_left_deg != null && record.cut_right_deg != null
                                                                        ? `${record.cut_left_deg}° / ${record.cut_right_deg}°${record.cut_orientation ? ` · ${record.cut_orientation}` : ''}`
                                                                        : '—'}
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                                {latestCuttingVersion.parsed_records.length > 12 && (
                                                    <p className="border-t border-slate-100 px-3 py-2 text-[10px] font-bold text-slate-500">
                                                        {latestCuttingVersion.parsed_records.length - 12} ligne(s) supplémentaire(s) conservée(s) dans cette version.
                                                    </p>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </section>
                        )}

                        <section className="grid min-h-[calc(100vh-330px)] lg:grid-cols-[300px_minmax(0,1fr)]">
                            <aside className="border-b border-slate-200 bg-white lg:border-b-0 lg:border-r">
                                <div className="flex items-center justify-between border-b border-slate-200 px-4 py-4">
                                    <div>
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Ouvrages relevés</p>
                                        <p className="mt-1 text-sm font-black text-slate-900">{openingCount} élément(s)</p>
                                    </div>
                                    {!missionLocked && <button onClick={newOpening} title="Ajouter un ouvrage" className="rounded-lg bg-blue-600 p-2 text-white"><Plus className="h-4 w-4" /></button>}
                                </div>
                                <div className="max-h-72 overflow-y-auto p-2 lg:max-h-none">
                                    {mission.openings?.map(opening => (
                                        <button
                                            key={opening.id}
                                            onClick={() => selectOpening(opening)}
                                            className={`mb-1 w-full border-l-4 px-3 py-3 text-left ${opening.id === selectedOpeningId ? 'border-blue-600 bg-blue-50' : 'border-transparent hover:bg-slate-50'}`}
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0">
                                                    <p className="truncate text-sm font-black text-slate-900">{opening.sequence}. {opening.label}</p>
                                                    <p className="mt-1 text-xs font-bold text-slate-500">{opening.room || 'Pièce non précisée'} · {opening.width_mm || '?'} × {opening.height_mm || '?'} mm</p>
                                                </div>
                                                <StatusBadge status={opening.status} opening />
                                            </div>
                                        </button>
                                    ))}
                                    {!openingCount && <p className="p-6 text-center text-sm font-bold text-slate-400">Ajoutez le premier ouvrage du dossier de cotes.</p>}
                                </div>
                            </aside>

                            <div className="bg-white px-4 py-6 md:px-7">
                                <div className="mx-auto max-w-5xl">
                                    <div className="flex flex-col gap-3 border-b border-slate-200 pb-5 sm:flex-row sm:items-center sm:justify-between">
                                        <div>
                                            <p className="text-[10px] font-black uppercase tracking-widest text-blue-600">Saisie technique</p>
                                            <h2 className="mt-1 text-xl font-black text-slate-950">{selectedOpeningId ? `Ouvrage ${selectedOpening?.sequence}` : 'Nouvel ouvrage'}</h2>
                                        </div>
                                        {selectedOpeningId && !missionLocked && (
                                            <div className="flex gap-2">
                                                <button onClick={duplicateOpening} title="Dupliquer" className="rounded-lg border border-slate-200 p-2.5 text-slate-600 hover:bg-slate-50"><Copy className="h-4 w-4" /></button>
                                                <button onClick={deleteOpening} title="Supprimer" className="rounded-lg border border-red-200 p-2.5 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                                            </div>
                                        )}
                                    </div>

                                    {(selectedOpeningId || !missionLocked) ? (
                                        <div className="py-6">
                                            <div className="border-l-4 border-blue-500 bg-blue-50/60 p-4 sm:p-5">
                                                <div className="mb-4">
                                                    <p className="text-[10px] font-black uppercase tracking-widest text-blue-700">Identification</p>
                                                    <h3 className="mt-1 font-black text-blue-950">Quel ouvrage mesure-t-on ?</h3>
                                                </div>
                                                <div className="grid gap-4 md:grid-cols-6">
                                                    <Field label="Repère / libellé" className="md:col-span-3"><input disabled={missionLocked} value={openingForm.label} onChange={event => setOpeningForm(current => ({ ...current, label: event.target.value }))} className={inputClass} placeholder="Ex. F01 - fenêtre séjour" /></Field>
                                                    <Field label="Pièce" className="md:col-span-3">
                                                        <input list="measure-room-options" disabled={missionLocked} value={openingForm.room} onChange={event => setOpeningForm(current => ({ ...current, room: event.target.value }))} className={inputClass} placeholder="Choisir ou saisir une pièce" />
                                                        <datalist id="measure-room-options">
                                                            {ROOM_SUGGESTIONS.map(room => <option key={room} value={room} />)}
                                                        </datalist>
                                                    </Field>
                                                    <Field label="Type d'ouvrage" className="md:col-span-2"><select disabled={missionLocked} value={openingForm.product_type} onChange={event => setOpeningForm(current => ({ ...current, product_type: event.target.value }))} className={inputClass}><option value="WINDOW">Fenêtre</option><option value="DOOR">Porte</option><option value="SLIDING">Coulissant</option><option value="CURTAIN_WALL">Façade / verrière</option><option value="OTHER">Autre</option></select></Field>
                                                    <Field label="Matière" className="md:col-span-2"><select disabled={missionLocked} value={openingForm.material} onChange={event => setOpeningForm(current => ({ ...current, material: event.target.value }))} className={inputClass}><option>ALU</option><option>PVC</option><option>ACIER</option><option>BOIS</option></select></Field>
                                                    <Field label="Type d'ouverture" className="md:col-span-2">
                                                        <GuidedSelect
                                                            disabled={missionLocked}
                                                            value={openingForm.opening_type}
                                                            onChange={event => setOpeningForm(current => ({ ...current, opening_type: event.target.value }))}
                                                            options={OPENING_TYPE_OPTIONS}
                                                        />
                                                    </Field>
                                                </div>
                                            </div>

                                            <div className="mt-5 border-l-4 border-amber-500 bg-amber-50/60 p-4 sm:p-5">
                                                <div className="mb-4 flex items-center gap-2"><Ruler className="h-5 w-5 text-amber-700" /><div><p className="text-[10px] font-black uppercase tracking-widest text-amber-700">Dimensions</p><h3 className="font-black text-amber-950">Cotes de référence</h3></div></div>
                                                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                                                    <Field label="Largeur tableau (mm)"><input type="number" min="0" disabled={missionLocked} value={openingForm.width_mm} onChange={event => setOpeningForm(current => ({ ...current, width_mm: event.target.value }))} className={inputClass} /></Field>
                                                    <Field label="Hauteur tableau (mm)"><input type="number" min="0" disabled={missionLocked} value={openingForm.height_mm} onChange={event => setOpeningForm(current => ({ ...current, height_mm: event.target.value }))} className={inputClass} /></Field>
                                                    <Field label="Passage utile (mm)"><input type="number" min="0" disabled={missionLocked} value={openingForm.passage_height_mm} onChange={event => setOpeningForm(current => ({ ...current, passage_height_mm: event.target.value }))} className={inputClass} /></Field>
                                                    <Field label="Nombre de vantaux">
                                                        <select disabled={missionLocked} value={openingForm.sash_count} onChange={event => setOpeningForm(current => ({ ...current, sash_count: Number(event.target.value) }))} className={inputClass}>
                                                            {[1, 2, 3, 4, 5, 6].map(count => <option key={count} value={count}>{count} {count > 1 ? 'vantaux' : 'vantail'}</option>)}
                                                        </select>
                                                    </Field>
                                                </div>
                                            </div>

                                            <div className="mt-5 border-l-4 border-emerald-500 bg-emerald-50/60 p-4 sm:p-5">
                                                <div className="mb-4">
                                                    <p className="text-[10px] font-black uppercase tracking-widest text-emerald-700">Configuration</p>
                                                    <h3 className="mt-1 font-black text-emerald-950">Ouverture et conditions de pose</h3>
                                                </div>
                                                <div className="grid gap-4 md:grid-cols-2">
                                                    <Field label="Sens d'ouverture">
                                                        <GuidedSelect
                                                            disabled={missionLocked}
                                                            value={openingForm.opening_side}
                                                            onChange={event => setOpeningForm(current => ({ ...current, opening_side: event.target.value }))}
                                                            options={OPENING_SIDE_OPTIONS}
                                                        />
                                                    </Field>
                                                    <Field label="Type de pose">
                                                        <GuidedSelect
                                                            disabled={missionLocked}
                                                            value={openingForm.installation_type}
                                                            onChange={event => setOpeningForm(current => ({ ...current, installation_type: event.target.value }))}
                                                            options={INSTALLATION_TYPE_OPTIONS}
                                                        />
                                                    </Field>
                                                    <Field label="Observations terrain" className="md:col-span-2"><textarea disabled={missionLocked} value={openingForm.notes} onChange={event => setOpeningForm(current => ({ ...current, notes: event.target.value }))} className={`${inputClass} min-h-24 resize-y`} placeholder="Jeux, aplomb, accès, contraintes ou réserves..." /></Field>
                                                </div>
                                            </div>

                                            {selectedOpeningId && (
                                                <div className="mt-5 border-l-4 border-cyan-500 bg-cyan-50/60 p-4 sm:p-5">
                                                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                                        <div>
                                                            <p className="text-[10px] font-black uppercase tracking-widest text-cyan-700">Preuves terrain</p>
                                                            <h3 className="mt-1 font-black text-cyan-950">Photos et documents de l’ouvrage</h3>
                                                            <p className="mt-1 text-xs font-semibold text-slate-500">Photos du tableau, détails de pose, croquis et anomalies constatées.</p>
                                                        </div>
                                                        {!missionLocked && (
                                                            <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-black text-blue-700 hover:bg-blue-100">
                                                                <ImagePlus className="h-4 w-4" />
                                                                Ajouter
                                                                <input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp" capture="environment" onChange={uploadOpeningDocuments} className="hidden" />
                                                            </label>
                                                        )}
                                                    </div>
                                                    <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                                                        {selectedOpeningDocuments.map(document => (
                                                            <div key={document.id} className="flex min-w-0 items-center gap-2 border border-slate-200 bg-slate-50 px-3 py-2">
                                                                {(document.content_type || '').startsWith('image/')
                                                                    ? <ImagePlus className="h-4 w-4 shrink-0 text-blue-600" />
                                                                    : <FileText className="h-4 w-4 shrink-0 text-slate-500" />}
                                                                <button onClick={() => downloadDocument(document)} className="min-w-0 flex-1 truncate text-left text-xs font-black text-slate-700 hover:text-blue-700">{document.original_filename}</button>
                                                                {!missionLocked && <button onClick={() => deleteDocument(document.id)} title="Supprimer" className="p-1 text-slate-400 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>}
                                                            </div>
                                                        ))}
                                                        {!selectedOpeningDocuments.length && <p className="text-xs font-bold text-slate-400">Aucune pièce liée à cet ouvrage.</p>}
                                                    </div>
                                                </div>
                                            )}

                                            {!missionLocked && (
                                                <div className="mt-7 flex flex-col-reverse gap-2 border-t border-slate-200 pt-5 sm:flex-row sm:justify-end">
                                                    <button onClick={() => saveOpening(false)} disabled={saving || !openingForm.label} className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-black text-slate-700 disabled:opacity-40"><Save className="h-4 w-4" /> Enregistrer brouillon</button>
                                                    <button onClick={() => saveOpening(true)} disabled={saving || !openingForm.label || !openingForm.width_mm || !openingForm.height_mm} className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-black text-white disabled:opacity-40"><CheckCircle2 className="h-4 w-4" /> Terminer l'ouvrage</button>
                                                </div>
                                            )}
                                        </div>
                                    ) : (
                                        <div className="flex min-h-80 flex-col items-center justify-center text-center">
                                            <DoorOpen className="h-12 w-12 text-slate-300" />
                                            <p className="mt-4 font-black text-slate-600">Sélectionnez un ouvrage.</p>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </section>
                    </>
                )}
            </main>
        </div>
    );
}
