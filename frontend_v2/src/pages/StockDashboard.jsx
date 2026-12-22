import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '../services/api';
import { downloadFileWithFeedback } from '../services/pdf';
import {
    Package, MapPin, Search, Plus, Trash2, Layers,
    ArrowRight, Box, Hash, ChevronRight, ChevronDown,
    Check, X, FileEdit, Truck, RefreshCw, FolderOpen, MoreVertical, Edit3, FileText, Image, LayoutGrid, List, Download, TrendingUp, ClipboardCheck, AlertTriangle, ArrowLeft, Archive
} from 'lucide-react';
import ChatterWidget from '../components/ChatterWidget';
import StockValuationView from '../components/StockValuationView';
import OntologyGuidance from '../components/OntologyGuidance';
import { useAuth } from '../context/AuthContext';
import { userHasAnyRole } from '../utils/roleNavigation';
import { useMMGOntology } from '../services/ontology';

const DEFAULT_CATALOG_CATEGORIES = [
    'PROFIL',
    'ACCESSOIRE',
    'QUINCAILLERIE',
    'VITRAGE',
    'CONSOMMABLE',
    'JOINT',
    'PANNEAU',
    'EMBALLAGE',
];

const DEFAULT_MATERIALS = [
    'ALU',
    'PVC',
    'ACIER',
    'INOX',
    'VERRE',
    'CAOUTCHOUC',
    'BOIS',
    'COMPOSITE',
    'AUTRE',
];

const DEFAULT_STOCK_UNITS = [
    'pce',
    'barre',
    'ml',
    'm2',
    'kg',
    'l',
    'rouleau',
    'boîte',
    'lot',
];

const STOCK_SIDEBAR_MENUS = [
    'management-home',
    'workshop',
    'todo',
    'risk',
    'catalog',
    'stock',
    'services',
    'drafts',
    'locations',
    'audit',
    'physical-inventory',
    'import-export',
    'valuation',
];

const STOCK_DETAIL_MENUS = ['product-detail', 'location-detail'];

const CATALOG_STATUS_META = {
    DRAFT: { label: 'Brouillon', className: 'bg-slate-100 text-slate-700 border-slate-200' },
    TO_QUALIFY: { label: 'À qualifier', className: 'bg-amber-50 text-amber-700 border-amber-200' },
    ACTIVE: { label: 'Actif', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    BLOCKED: { label: 'Bloqué', className: 'bg-red-50 text-red-700 border-red-200' },
    ARCHIVED: { label: 'Archivé', className: 'bg-slate-200 text-slate-600 border-slate-300' },
};

const CATALOG_STATUS_ACTIONS = {
    DRAFT: [{ status: 'TO_QUALIFY', label: 'Envoyer à qualifier' }],
    TO_QUALIFY: [
        { status: 'DRAFT', label: 'Repasser en brouillon' },
        { status: 'ACTIVE', label: 'Activer', primary: true },
    ],
    ACTIVE: [
        { status: 'BLOCKED', label: 'Bloquer', danger: true, requiresReason: true },
        { status: 'ARCHIVED', label: 'Archiver', requiresReason: true },
    ],
    BLOCKED: [
        { status: 'ACTIVE', label: 'Réactiver', primary: true },
        { status: 'ARCHIVED', label: 'Archiver', requiresReason: true },
    ],
    ARCHIVED: [{ status: 'DRAFT', label: 'Restaurer en brouillon' }],
};

const normalizedOptions = (values) => Array.from(
    new Set(values.map(value => String(value || '').trim()).filter(Boolean))
).sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));

const isReservationProductionLaunched = (reservation) => (
    !reservation?.sale_order_id
    || reservation?.sale_status === 'IN_PRODUCTION'
    || !!reservation?.production_order_id
);

export default function StockDashboard({ surface = 'management' }) {
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const location = useLocation();
    const { user } = useAuth();
    const ontologyQuery = useMMGOntology();
    const isManager = userHasAnyRole(user, ['ADMIN', 'MANAGER']);
    const isAdmin = userHasAnyRole(user, ['ADMIN']);
    const can = (permission) => user?.permissions?.includes('*') || user?.permissions?.includes(permission);
    // Aligné strictement sur les permissions fines du backend (v2_stock.py /
    // seed_permissions.py) : pas de fallback STOCK_EDIT legacy, sinon un rôle
    // ne possédant que STOCK_EDIT verrait des boutons actifs aboutissant à un 403.
    const stockPermissions = {
        receive: can('stock.receive'),
        transfer: can('stock.transfer'),
        adjust: can('stock.adjust'),
        issueCustomer: can('stock.adjust'),
        manageLocations: can('stock.locations.manage'),
        qualifyCatalog: can('catalog.qualify'),
        reserveWorkshop: can('workshop.reserve_stock'),
        consumeWorkshop: can('workshop.consume_stock'),
        countInventory: can('inventory.count'),
        validateInventory: can('inventory.validate'),
        approveInventoryValue: can('inventory.approve_value'),
        receivePurchases: can('purchases.receive'),
        requestPurchases: can('purchases.request'),
    };
    const canManageLocations = isAdmin || stockPermissions.manageLocations;

    const { data: appConfigs = [] } = useQuery({ queryKey: ['configs'], queryFn: async () => { const res = await api.get('/v2/config/app_configs'); return res.data; }});
    const { data: supplierDirectory = [] } = useQuery({ queryKey: ['suppliers', 'catalog'], queryFn: async () => { const res = await api.get('/v2/suppliers/'); return res.data; }});
    const { data: products = [], isLoading: loadingProducts } = useQuery({ queryKey: ['products'], queryFn: async () => { const res = await api.get('/v2/stock/products'); return res.data; }});
    const { data: locations = [], isLoading: loadingLocations } = useQuery({ queryKey: ['locations'], queryFn: async () => { const res = await api.get('/v2/stock/locations'); return res.data; }});
    const { data: quants = [], isLoading: loadingQuants, isFetching: fetchingQuants, refetch: refetchQuants } = useQuery({
        queryKey: ['quants'],
        queryFn: async () => { const res = await api.get('/v2/stock/quants'); return res.data; },
        placeholderData: (previousData) => previousData || [],
    });
    const { data: transactions = [], isLoading: loadingTransactions } = useQuery({ queryKey: ['transactions'], queryFn: async () => { const res = await api.get('/v2/stock/transactions'); return res.data; }});
    const { data: reservations = [] } = useQuery({ queryKey: ['workshop-reservations'], queryFn: async () => { const res = await api.get('/v2/stock/workshop-debits/reservations?status=reserved'); return res.data; }});
    const { data: workshopPreparations = [] } = useQuery({ queryKey: ['workshop-preparations'], queryFn: async () => { const res = await api.get('/v2/stock/workshop-preparations'); return res.data; }});
    const { data: workshopContexts = { sales: [], production_orders: [] } } = useQuery({ queryKey: ['workshop-debit-contexts'], queryFn: async () => { const res = await api.get('/v2/stock/workshop-debits/contexts'); return res.data; }});
    const { data: inventorySessions = [] } = useQuery({ queryKey: ['inventory-sessions'], queryFn: async () => { const res = await api.get('/v2/stock/inventory-sessions'); return res.data; }});
    const { data: purchases = [] } = useQuery({ queryKey: ['purchases'], queryFn: async () => { const res = await api.get('/v2/purchases/'); return res.data; }});
    const { data: purchaseNeedsPayload = { summary: {}, needs: [], groups: [] }, isLoading: loadingPurchaseNeeds } = useQuery({
        queryKey: ['purchase-needs', 'stock-risk'],
        queryFn: async () => {
            const res = await api.get('/v2/purchases/needs');
            return res.data;
        },
    });
    const getFullLocationName = (loc) => {
        if (!loc.parent_id) return loc.name;
        const parent = locations.find(l => l.id === loc.parent_id);
        return parent ? `${getFullLocationName(parent)} > ${loc.name}` : loc.name;
    };
    const vagueLocationWords = ['divers', 'stock', 'test', 'zone', 'autre', 'temp', 'temporary', 'vrac', 'inconnu', 'unknown'];
    const getLocationDepth = (loc) => {
        if (!loc?.parent_id) return 0;
        const parent = locations.find(item => item.id === loc.parent_id);
        return parent ? 1 + getLocationDepth(parent) : 0;
    };
    const getLocationRole = (loc) => {
        const label = `${loc?.name || ''} ${getFullLocationName(loc || {})}`.toLowerCase();
        if (loc?.usage === 'production' || label.includes('atelier') || label.includes('préparation') || label.includes('preparation')) return 'Zone atelier';
        if (label.includes('casier') || label.includes('case') || label.includes('bac') || /\b[a-z]\d+\b/i.test(label)) return 'Casier final';
        if (label.includes('rack') || label.includes('travée') || label.includes('travee') || label.includes('étag') || label.includes('etag')) return 'Rack';
        return loc?.parent_id ? 'Zone parent' : 'Magasin';
    };
    const getLocationQuality = (loc) => {
        if (!loc) return { role: 'Inconnu', exploitable: false, issues: ['emplacement absent'] };
        const fullName = getFullLocationName(loc);
        const normalizedName = String(loc.name || '').trim().toLowerCase();
        const compactSlot = /^[a-z]\d+$/i.test(normalizedName);
        const ambiguousPrefixWords = vagueLocationWords.filter(word => word !== 'zone');
        const role = getLocationRole(loc);
        const issues = [];
        if (loc.usage !== 'internal' && loc.usage !== 'production') issues.push('lieu virtuel');
        if (!normalizedName) issues.push('nom absent');
        if (normalizedName.length < 3 && !compactSlot) issues.push('nom trop court');
        if (vagueLocationWords.includes(normalizedName)) issues.push('nom trop vague');
        if (ambiguousPrefixWords.some(word => normalizedName === word || normalizedName.startsWith(`${word} `))) issues.push('nom à préciser');
        if (role === 'Magasin' && getLocationDepth(loc) === 0 && !locations.some(child => child.parent_id === loc.id)) issues.push('structure à détailler');
        if (['Magasin', 'Zone parent'].includes(role)) issues.push('point de prélèvement à préciser');
        const exploitable = issues.length === 0 && ['Rack', 'Casier final', 'Zone atelier'].includes(role);
        return { role, exploitable, issues, fullName };
    };
    const getLocationNameIssues = (name) => {
        const normalizedName = String(name || '').trim().toLowerCase();
        const compactSlot = /^[a-z]\d+$/i.test(normalizedName);
        const ambiguousPrefixWords = vagueLocationWords.filter(word => word !== 'zone');
        const issues = [];
        if (!normalizedName) issues.push('Nom obligatoire');
        if (normalizedName && normalizedName.length < 3 && !compactSlot) issues.push('Nom trop court');
        if (vagueLocationWords.includes(normalizedName)) issues.push('Nom trop vague');
        if (ambiguousPrefixWords.some(word => normalizedName === word || normalizedName.startsWith(`${word} `))) issues.push('Précisez le rack, casier ou usage réel');
        return issues;
    };
    const catalogCategoryOptions = normalizedOptions([
        ...DEFAULT_CATALOG_CATEGORIES,
        ...appConfigs.filter(config => config.category === 'product_category').map(config => config.value),
        ...products.filter(product => product.product_type !== 'service').map(product => product.category),
    ]);
    const materialOptions = normalizedOptions([
        ...DEFAULT_MATERIALS,
        ...appConfigs.filter(config => config.category === 'material').map(config => config.value),
        ...products.filter(product => product.product_type !== 'service').map(product => product.material_type),
    ]);
    const stockUnitOptions = normalizedOptions([
        ...DEFAULT_STOCK_UNITS,
        ...appConfigs.filter(config => config.category === 'unit').map(config => config.value),
        ...products.filter(product => product.product_type !== 'service').map(product => product.unit),
    ]);
    const supplierOptions = normalizedOptions([
        ...supplierDirectory.filter(supplier => supplier.is_active !== false).map(supplier => supplier.name),
        ...appConfigs.filter(config => config.category === 'supplier').map(config => config.value),
        ...products.map(product => product.supplier),
    ]);

    const [activeLocationId, setActiveLocationId] = useState('global'); // 'global' or a precise ID
    const [searchTerm, setSearchTerm] = useState('');
    const isDashboardSurface = surface === 'dashboard';
    const [currentMenu, setCurrentMenu] = useState(isDashboardSurface ? 'todo' : 'management-home'); // 'management-home' | 'todo' | 'risk' | 'catalog' | 'stock' | 'services' | 'drafts' | 'locations' | 'workshop' | 'audit' | 'physical-inventory' | 'import-export' | 'valuation' | 'product-detail' | 'location-detail'
    const [inventoryFocus, setInventoryFocus] = useState('catalog'); // 'catalog' | 'stock' | 'drafts' | 'services'
    const [todoRoleFilter, setTodoRoleFilter] = useState('me'); // 'me' | 'stock' | 'atelier' | 'catalogue' | 'achats' | 'manager'
    const [viewMode, setViewMode] = useState('list'); // 'list' | 'kanban'
    const [showLowStockOnly, setShowLowStockOnly] = useState(false);
    const [showDraftOnly, setShowDraftOnly] = useState(false);
    const [catalogQuickFilter, setCatalogQuickFilter] = useState('all'); // 'all' | 'to_identify' | 'draft' | 'missing_supplier' | 'missing_threshold' | 'missing_location' | 'active' | 'blocked'
    const [catalogSourceFilter, setCatalogSourceFilter] = useState('all'); // 'all' | 'CORTIZO' | 'TECHNAL' | 'SEPALUMIC' | 'MMG' | 'AUTRE'
    const [catalogQualificationExpanded, setCatalogQualificationExpanded] = useState(false);
    const [stockGuidanceExpanded, setStockGuidanceExpanded] = useState(false);
    const [expandedProducts, setExpandedProducts] = useState({});
    const [selectedProductId, setSelectedProductId] = useState(null);
    const [selectedLocationId, setSelectedLocationId] = useState(null);
    // Mémorise l'écran d'origine de la fiche produit (catalogue, fiche
    // emplacement...) pour que "Retour" restaure le bon contexte.
    const [productDetailReturnMenu, setProductDetailReturnMenu] = useState(null);
    const [locationDetailReturnMenu, setLocationDetailReturnMenu] = useState(null);
    const [supplierFixContext, setSupplierFixContext] = useState(null);
    const navigateStockMenu = (menu) => {
        if (isDashboardSurface || !['/manager', '/stock'].includes(location.pathname) || !STOCK_SIDEBAR_MENUS.includes(menu)) {
            setCurrentMenu(menu);
            return;
        }
        const params = new URLSearchParams(location.search);
        if (location.pathname === '/manager') params.set('view', 'stock');
        params.set('stockMenu', menu);
        const nextSearch = params.toString();
        if (`?${nextSearch}` !== location.search) {
            navigate(`${location.pathname}?${nextSearch}`);
        }
        setCurrentMenu(menu);
    };

    useEffect(() => {
        const requestedStockMenu = new URLSearchParams(location.search).get('stockMenu');
        const nextMenu = !isDashboardSurface && STOCK_SIDEBAR_MENUS.includes(requestedStockMenu)
            ? requestedStockMenu
            : (isDashboardSurface ? 'todo' : 'management-home');
        if (STOCK_DETAIL_MENUS.includes(currentMenu)) {
            const returnMenu = currentMenu === 'product-detail'
                ? (productDetailReturnMenu || inventoryFocus || 'catalog')
                : (locationDetailReturnMenu || 'locations');
            if (!STOCK_SIDEBAR_MENUS.includes(requestedStockMenu) || requestedStockMenu === returnMenu) return;
        }
        if (nextMenu === currentMenu) return;
        setCurrentMenu(nextMenu);
        setInventoryFocus(['catalog', 'stock', 'drafts', 'services'].includes(nextMenu) ? nextMenu : 'catalog');
        setSelectedProductId(null);
        setSelectedLocationId(null);
        setProductDetailReturnMenu(null);
        setLocationDetailReturnMenu(null);
        setSupplierFixContext(null);
    }, [currentMenu, inventoryFocus, isDashboardSurface, location.search, locationDetailReturnMenu, productDetailReturnMenu]);

    useEffect(() => {
        if (isDashboardSurface || location.pathname !== '/manager' || !STOCK_SIDEBAR_MENUS.includes(currentMenu)) return;
        const params = new URLSearchParams(location.search);
        const requestedStockMenu = params.get('stockMenu');
        if (STOCK_SIDEBAR_MENUS.includes(requestedStockMenu)) return;
        if (params.get('view') !== 'stock' || params.get('stockMenu') === currentMenu) return;
        params.set('view', 'stock');
        params.set('stockMenu', currentMenu);
        navigate(`/manager?${params.toString()}`, { replace: true });
    }, [currentMenu, isDashboardSurface, location.pathname, location.search, navigate]);

    useEffect(() => {
        if (currentMenu !== 'stock') return;
        refetchQuants();
    }, [currentMenu, refetchQuants]);

    // Inline edit states
    const [addingSubLocTo, setAddingSubLocTo] = useState(null);
    const [newSubLocName, setNewSubLocName] = useState('');

    const [editingQuant, setEditingQuant] = useState(null); // { variantId: 1, locId: 2 }
    const [quantInputValue, setQuantInputValue] = useState('');

    // Modals
    const [showTransferModal, setShowTransferModal] = useState(false);
    const [transferData, setTransferData] = useState({ variant: null, sourceLocId: null, targetLocId: '', qty: '', comment: '' });

    const [showNewProductModal, setShowNewProductModal] = useState(false);
    const [showImportModal, setShowImportModal] = useState(false);
    const [showLocationManagerModal, setShowLocationManagerModal] = useState(false);
    const locationNameInputRef = useRef(null);
    const [massImportFile, setMassImportFile] = useState(null);
    const [draftCatalogFile, setDraftCatalogFile] = useState(null);
    const [draftCatalogImporting, setDraftCatalogImporting] = useState(false);
    const [showWorkshopDebitModal, setShowWorkshopDebitModal] = useState(false);
    const [workshopFiles, setWorkshopFiles] = useState([]);
    const [workshopContextValue, setWorkshopContextValue] = useState('');
    const [workshopSourceLocation, setWorkshopSourceLocation] = useState('');
    const [workshopPreview, setWorkshopPreview] = useState(null);
    const [workshopLoading, setWorkshopLoading] = useState(false);
    const [reservationActionId, setReservationActionId] = useState(null);
    const [locationForm, setLocationForm] = useState({ name: '', usage: 'internal', parent_id: '' });
    const [editingLocationId, setEditingLocationId] = useState(null);
    const [editingLocationName, setEditingLocationName] = useState('');
    const [newProductForm, setNewProductForm] = useState({
        reference_base: '', name: '', category: '', material_type: '', unit: '', supplier: '', product_type: 'stockable', available_in_pos: false, image_url: '', technical_doc_url: '', compatible_series: '',
        variant_ref: '', barcode: '', color: '', finish: '', length_per_unit: '', conditioning: '', units_per_package: '', supplier_reference: '', cost_price: '', min_threshold: 10, location: ''
    });

    const [showEditProductModal, setShowEditProductModal] = useState(false);
    const [editProductForm, setEditProductForm] = useState(null);

    const [showEditVariantModal, setShowEditVariantModal] = useState(false);
    const [editVariantForm, setEditVariantForm] = useState(null);

    const [showAddVariantModal, setShowAddVariantModal] = useState(false);
    const [addVariantForm, setAddVariantForm] = useState(null);

    const [showReceptionModal, setShowReceptionModal] = useState(false);
    const [receptionData, setReceptionData] = useState({ variant: null, targetLocId: '', qty: '', lot: '', comment: '' });
    const [receptionSearch, setReceptionSearch] = useState('');
    const [showCustomerIssueModal, setShowCustomerIssueModal] = useState(false);
    const [customerIssueData, setCustomerIssueData] = useState({ variant: null, sourceLocId: '', qty: '', reason: '' });
    const [customerIssueSearch, setCustomerIssueSearch] = useState('');
    const [riskActionVariantId, setRiskActionVariantId] = useState(null);
    const [showSupplierResolutionModal, setShowSupplierResolutionModal] = useState(false);
    const [supplierResolutionForm, setSupplierResolutionForm] = useState({
        mode: 'link',
        supplierName: '',
        applySimilar: false,
        notes: '',
    });
    const [supplierResolutionSaving, setSupplierResolutionSaving] = useState(false);
    const [groupPurchaseRequestSaving, setGroupPurchaseRequestSaving] = useState(false);

    const { data: productHistory = [] } = useQuery({
        queryKey: ['product-history', selectedProductId],
        enabled: Boolean(selectedProductId),
        queryFn: async () => {
            const res = await api.get(`/v2/stock/products/${selectedProductId}/history`);
            return res.data;
        },
    });

    const handleFileUpload = async (file, setForm, currentForm, field = 'image_url') => {
        const formData = new FormData();
        formData.append("file", file);
        try {
            const res = await api.post('/v2/stock/products/upload_image', formData, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            setForm({...currentForm, [field]: res.data.image_url});
        } catch(e) {
            alert("Erreur lors de l'upload du fichier");
        }
    };

    const handleFileInput = (e, setForm, currentForm, field = 'image_url') => {
        if (e.target.files && e.target.files.length > 0) {
            handleFileUpload(e.target.files[0], setForm, currentForm, field);
        }
    };

    const handlePaste = (e, setForm, currentForm) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.indexOf('image') !== -1) {
                const file = items[i].getAsFile();
                handleFileUpload(file, setForm, currentForm, 'image_url');
                e.preventDefault();
                break;
            }
        }
    };

    const defaultNewProductForm = (type = 'stockable') => ({
        reference_base: '',
        name: '',
        category: type === 'service' ? 'SERVICE' : '',
        material_type: type === 'service' ? 'SERVICE' : '',
        unit: type === 'service' ? 'forfait' : '',
        supplier: type === 'service' ? 'MMG' : '',
        product_type: type,
        available_in_pos: false,
        image_url: '',
        technical_doc_url: '',
        compatible_series: type === 'service' ? 'Prestation devis libre' : '',
        variant_ref: '',
        barcode: '',
        color: '',
        finish: '',
        length_per_unit: '',
        conditioning: '',
        units_per_package: '',
        supplier_reference: '',
        cost_price: '',
        min_threshold: type === 'service' ? 0 : 10,
        location: ''
    });

    const openNewProductModal = (type = 'stockable') => {
        setNewProductForm(defaultNewProductForm(type));
        if (type === 'service') {
            selectInventoryFocus('services');
        }
        setShowNewProductModal(true);
    };

    const openSubLocationForm = (parentLoc = null) => {
        setLocationForm({
            name: '',
            usage: parentLoc?.usage || 'internal',
            parent_id: parentLoc ? String(parentLoc.id) : '',
        });
        setShowLocationManagerModal(true);
        window.setTimeout(() => locationNameInputRef.current?.focus(), 80);
    };


    // -------- INLINE LOCATION CREATION --------
    const handleAddSubLocation = async (e, parentId) => {
        if (e && e.preventDefault) e.preventDefault();
        if (!newSubLocName.trim()) { setAddingSubLocTo(null); return; }
        const nameIssues = getLocationNameIssues(newSubLocName);
        if (nameIssues.length > 0) return alert(`Nom d’emplacement à préciser : ${nameIssues.join(', ')}.`);

        // Find parent to inherit usage, or default to internal
        const parent = locations.find(l => l.id === parentId);
        const usage = parent ? parent.usage : 'internal';

        try {
            await api.post('/v2/stock/locations', {
                name: newSubLocName,
                usage: usage,
                parent_id: parentId === 'root' ? null : parentId
            });
            setNewSubLocName('');
            setAddingSubLocTo(null);
            queryClient.invalidateQueries();
        } catch (e) {
            alert(e.response?.data?.detail || "Erreur lors de la création du lieu.");
        }
    };

    const handleDeleteLocation = async (id, e) => {
        if (e?.stopPropagation) e.stopPropagation();
        if (!window.confirm("Action critique. Souhaitez-vous retirer ce lieu ?")) return;
        try {
            const res = await api.delete(`/v2/stock/locations/${id}`);
            if (activeLocationId === id) setActiveLocationId('global');
            await queryClient.invalidateQueries({ queryKey: ['locations'] });

            if (res.data && res.data.status === 'archived') {
                alert("Information : Cet emplacement ayant un historique de mouvements, il n'a pas été supprimé mais Archivé.");
            } else {
                alert("Emplacement supprimé avec succès.");
            }
        } catch (error) {
            console.error(error);
            const errDetail = error.response?.data?.detail || error.message || "Impossible de traiter la demande.";
            alert("Erreur : " + errDetail);
        }
    };

    const handleCreateManagedLocation = async (event) => {
        event.preventDefault();
        if (!locationForm.name.trim()) return;
        const nameIssues = getLocationNameIssues(locationForm.name);
        if (nameIssues.length > 0) return alert(`Nom d’emplacement à préciser : ${nameIssues.join(', ')}.`);
        try {
            await api.post('/v2/stock/locations', {
                name: locationForm.name.trim(),
                usage: locationForm.usage,
                parent_id: locationForm.parent_id ? Number(locationForm.parent_id) : null,
            });
            setLocationForm({ name: '', usage: 'internal', parent_id: '' });
            await queryClient.invalidateQueries({ queryKey: ['locations'] });
        } catch (error) {
            alert(error.response?.data?.detail || "Création de zone impossible.");
        }
    };

    const startEditLocation = (location) => {
        setEditingLocationId(location.id);
        setEditingLocationName(location.name);
    };

    const saveLocationName = async (locationId) => {
        if (!editingLocationName.trim()) return;
        try {
            await api.put(`/v2/stock/locations/${locationId}`, { name: editingLocationName.trim() });
            setEditingLocationId(null);
            setEditingLocationName('');
            await queryClient.invalidateQueries({ queryKey: ['locations'] });
        } catch (error) {
            alert(error.response?.data?.detail || "Renommage impossible.");
        }
    };

    // -------- INLINE QUANT EDITING (Auto-Adjustment) --------
    const startEditingQuant = (variantId, locId, currentQty) => {
        setEditingQuant({ variantId, locId });
        setQuantInputValue(currentQty.toString());
    };

    const submitQuantEdit = async () => {
        if (!editingQuant) return;
        const newVal = parseFloat(quantInputValue);
        if (isNaN(newVal)) { setEditingQuant(null); return; }

        const { variantId, locId } = editingQuant;
        const currentQuant = quants.find(q => q.variant_id === variantId && q.location_id === locId);
        const currentQty = currentQuant ? currentQuant.quantity : 0;

        const diff = newVal - currentQty;
        if (diff === 0) { setEditingQuant(null); return; }

        // Determine counter-part location (Inventory Virtual)
        const inventoryLoc = locations.find(l => l.usage === 'inventory');
        if (!inventoryLoc) {
            alert("Veuillez d'abord créer un lieu virtuel (usage: Perte/Ajustement) pour balancer l'inventaire dans la hiérarchie.");
            setEditingQuant(null);
            return;
        }

        const src = diff > 0 ? inventoryLoc.id : locId;
        const dst = diff > 0 ? locId : inventoryLoc.id;
        const qty = Math.abs(diff);

        try {
            await api.post('/v2/stock/transaction', {
                variant_id: variantId,
                quantity: qty,
                location_id: src,
                location_dest_id: dst,
                notes: "Ajustement express"
            });
            queryClient.invalidateQueries();
        } catch (e) {
            alert("Erreur à l'ajustement du stock.");
        }
        setEditingQuant(null);
    };

    const handleQuantInputKeyDown = (e) => {
        if (e.key === 'Enter') submitQuantEdit();
        if (e.key === 'Escape') setEditingQuant(null);
    };

    // -------- EXPLICIT TRANSFER (A -> B) --------
    const openTransferModal = (variant, sourceLocId) => {
        setTransferData({ variant, sourceLocId, targetLocId: '', qty: '', comment: '' });
        setShowTransferModal(true);
    };

    const submitTransfer = async () => {
        if (!transferData.variant || !transferData.sourceLocId || !transferData.targetLocId || !transferData.qty || isNaN(transferData.qty) || transferData.qty <= 0) return;
        const targetLocation = locations.find(location => String(location.id) === String(transferData.targetLocId));
        const targetQuality = getLocationQuality(targetLocation);
        const sourceLocation = locations.find(location => String(location.id) === String(transferData.sourceLocId));
        const sourceQuant = quants.find(quant =>
            quant.variant_id === transferData.variant?.id
            && String(quant.location_id) === String(transferData.sourceLocId)
        );
        const sourceAvailable = Number(sourceQuant?.available_quantity ?? sourceQuant?.quantity ?? 0);
        if (!targetLocation || !targetQuality.exploitable) {
            return alert("Choisissez une destination exploitable atelier avant de transférer.");
        }
        if (parseFloat(transferData.qty) > sourceAvailable) {
            return alert(`Quantité insuffisante à la source : ${sourceAvailable.toLocaleString('fr-FR')} disponible.`);
        }
        try {
            await api.post('/v2/stock/transaction', {
                variant_id: transferData.variant.id,
                quantity: parseFloat(transferData.qty),
                location_id: transferData.sourceLocId,
                location_dest_id: parseInt(transferData.targetLocId),
                notes: ['Transfert stock guidé', transferData.comment || null].filter(Boolean).join(' · ')
            });
            setShowTransferModal(false);
            queryClient.invalidateQueries();
            alert(`${parseFloat(transferData.qty).toLocaleString('fr-FR')} unité(s) transférée(s) de ${getFullLocationName(sourceLocation)} vers ${getFullLocationName(targetLocation)}.`);
        } catch (e) {
            alert("Erreur lors du transfert.");
        }
    };

    // -------- ENTREE STOCK MANUELLE (VIRTUAL SUPPLIER -> DEPOT) --------
    const openReceptionModal = () => {
        setReceptionData({ variant: null, targetLocId: '', qty: '', lot: '', comment: '' });
        setReceptionSearch('');
        setShowReceptionModal(true);
    };

    const openReceptionForVariant = (variant, targetLocId = '') => {
        setReceptionData({ variant, targetLocId, qty: '', lot: '', comment: '' });
        setReceptionSearch(variant?.reference || '');
        setShowReceptionModal(true);
    };

    const openReceptionForLocation = (location) => {
        setReceptionData({ variant: null, targetLocId: location?.id ? String(location.id) : '', qty: '', lot: '', comment: '' });
        setReceptionSearch('');
        setShowReceptionModal(true);
    };

    const submitReception = async () => {
        if (!receptionData.variant || !receptionData.targetLocId || !receptionData.qty || isNaN(receptionData.qty) || receptionData.qty <= 0) return;
        const targetLocation = locations.find(location => String(location.id) === String(receptionData.targetLocId));
        const locationQuality = getLocationQuality(targetLocation);
        if (!targetLocation || !locationQuality.exploitable) {
            return alert("Choisissez un rack, casier ou emplacement atelier exploitable avant de réceptionner.");
        }

        const supplierLoc = locations.find(l => l.usage === 'supplier');
        const noteParts = [
            'Réception stock guidée',
            receptionData.lot ? `Lot: ${receptionData.lot}` : null,
            receptionData.comment ? `Commentaire: ${receptionData.comment}` : null,
        ].filter(Boolean);

        try {
            await api.post('/v2/stock/transaction', {
                variant_id: receptionData.variant.id,
                quantity: parseFloat(receptionData.qty),
                location_id: supplierLoc?.id || null,       // Source: supplier virtual location, or external if missing
                location_dest_id: parseInt(receptionData.targetLocId), // Dest: Chosen Internal Shelf
                notes: noteParts.join(' · ')
            });
            setShowReceptionModal(false);
            queryClient.invalidateQueries();
            alert(`${parseFloat(receptionData.qty).toLocaleString('fr-FR')} unité(s) réceptionnée(s) sur ${getFullLocationName(targetLocation)}.`);
        } catch (e) {
            alert("Erreur lors de la réception.");
        }
    };

    // -------- SORTIE STOCK MANUELLE (DEPOT -> CLIENT / EXTERNE) --------
    const openCustomerIssueModal = () => {
        setCustomerIssueData({ variant: null, sourceLocId: '', qty: '', reason: '' });
        setCustomerIssueSearch('');
        setShowCustomerIssueModal(true);
    };

    const openCustomerIssueForVariant = (variant, sourceLocId = '') => {
        setCustomerIssueData({ variant, sourceLocId: sourceLocId ? String(sourceLocId) : '', qty: '', reason: '' });
        setCustomerIssueSearch(variant?.reference || '');
        setShowCustomerIssueModal(true);
    };

    const submitCustomerIssue = async () => {
        const qty = parseFloat(customerIssueData.qty);
        const reason = customerIssueData.reason.trim();
        if (!customerIssueData.variant || !customerIssueData.sourceLocId || !qty || isNaN(qty) || qty <= 0 || !reason) return;

        const customerLoc = locations.find(l => l.usage === 'customer' && l.is_active !== false);
        try {
            await api.post('/v2/stock/transaction', {
                variant_id: customerIssueData.variant.id,
                quantity: qty,
                location_id: parseInt(customerIssueData.sourceLocId),
                location_dest_id: customerLoc?.id || null,
                notes: `Sortie stock manuelle client/externe - ${reason}`,
                reason,
                source_screen: 'stock.manual_customer_issue',
                document_type: 'manual_customer_issue',
            });
            setShowCustomerIssueModal(false);
            await queryClient.invalidateQueries({ queryKey: ['products'] });
            await queryClient.invalidateQueries({ queryKey: ['quants'] });
            await queryClient.invalidateQueries({ queryKey: ['transactions'] });
        } catch (e) {
            alert(e.response?.data?.detail || "Erreur lors de la sortie stock.");
        }
    };

    const createPurchaseRequestFromRisk = async (need) => {
        if (!need?.variant_id || !stockPermissions.requestPurchases) return;
        const quantity = Number(need.suggested_quantity || need.net_need_quantity || 0);
        if (quantity <= 0) {
            alert("Aucune quantité positive à demander pour cette ligne.");
            return;
        }
        if (!need.supplier) {
            alert("Impossible de créer la demande : aucun fournisseur n'est renseigné sur l'article.");
            return;
        }

        setRiskActionVariantId(need.variant_id);
        try {
            await api.post('/v2/purchases/requests', {
                supplier: need.supplier,
                expected_date: null,
                global_discount_percent: 0,
                sensitivity_reason: `Stock à risque - ${need.reference}`,
                notes: [
                    `Créé depuis Inventaire > Stock à risque.`,
                    need.reason ? `Motif: ${need.reason}` : null,
                    need.blocked_reason ? `Point bloquant: ${need.blocked_reason}` : null,
                ].filter(Boolean).join('\n'),
                lines: [{
                    variant_id: need.variant_id,
                    quantity,
                    unit_price: 0,
                    discount_percent: 0,
                    need_priority: need.priority || null,
                    need_reason: need.reason || need.blocked_reason || 'Stock à risque',
                }],
            });
            await queryClient.invalidateQueries({ queryKey: ['purchase-needs'] });
            await queryClient.invalidateQueries({ queryKey: ['purchase-needs', 'stock-risk'] });
            await queryClient.invalidateQueries({ queryKey: ['purchase-requests'] });
            alert("Demande d'achat créée depuis le stock à risque.");
        } catch (e) {
            alert(e.response?.data?.detail || "Erreur lors de la création de la demande d'achat.");
        } finally {
            setRiskActionVariantId(null);
        }
    };

    const createGroupedPurchaseRequestsFromRisk = async (selectedNeeds = []) => {
        if (!stockPermissions.requestPurchases) return;
        const orderableNeeds = selectedNeeds.filter(need =>
            need?.variant_id
            && need?.supplier
            && need.is_orderable
            && Number(need.suggested_quantity || need.net_need_quantity || 0) > 0
        );
        if (orderableNeeds.length === 0) {
            alert("Sélectionnez au moins une ligne prête avec fournisseur actif et quantité positive.");
            return;
        }
        const grouped = orderableNeeds.reduce((acc, need) => {
            const supplier = need.supplier;
            if (!acc[supplier]) acc[supplier] = [];
            acc[supplier].push(need);
            return acc;
        }, {});

        setGroupPurchaseRequestSaving(true);
        try {
            await Promise.all(Object.entries(grouped).map(([supplier, lines]) =>
                api.post('/v2/purchases/requests', {
                    supplier,
                    expected_date: null,
                    global_discount_percent: 0,
                    sensitivity_reason: `Réapprovisionnement groupé stock - ${supplier}`,
                    notes: [
                        `Créé depuis Inventaire > Stock à risque.`,
                        `Demande groupée : ${lines.length} ligne(s).`,
                        `Références: ${lines.map(line => line.reference).filter(Boolean).slice(0, 12).join(', ')}`,
                    ].filter(Boolean).join('\n'),
                    lines: lines.map(need => ({
                        variant_id: need.variant_id,
                        quantity: Number(need.suggested_quantity || need.net_need_quantity || 0),
                        unit_price: 0,
                        discount_percent: 0,
                        need_priority: need.priority || null,
                        need_reason: need.reason || need.blocked_reason || 'Réapprovisionnement groupé stock',
                    })),
                })
            ));
            await queryClient.invalidateQueries({ queryKey: ['purchase-needs'] });
            await queryClient.invalidateQueries({ queryKey: ['purchase-needs', 'stock-risk'] });
            await queryClient.invalidateQueries({ queryKey: ['purchase-requests'] });
            alert(`${Object.keys(grouped).length} demande(s) d'achat créée(s) pour ${orderableNeeds.length} ligne(s).`);
            return true;
        } catch (e) {
            alert(e.response?.data?.detail || "Erreur lors de la création groupée des demandes d'achat.");
            return false;
        } finally {
            setGroupPurchaseRequestSaving(false);
        }
    };

    // -------- PRODUCT AND VARIANT EDITING --------
    const openEditProduct = (e, product) => {
        e.stopPropagation();
        setEditProductForm({
            id: product.id,
            reference_base: product.reference_base,
            name: product.name,
            category: product.category || product.material_type || '',
            material_type: product.material_type || '',
            unit: product.unit || '',
            supplier: product.supplier || '',
            product_type: product.product_type || 'stockable',
            available_in_pos: product.available_in_pos || false,
            image_url: product.image_url || '',
            technical_doc_url: product.technical_doc_url || '',
            compatible_series: product.compatible_series || '',
            catalog_status: product.catalog_status || 'ACTIVE',
            original_catalog_status: product.catalog_status || 'ACTIVE',
            qualification_reason: '',
            qualification_missing: getCatalogActivationIssues(product),
            variants_snapshot: product.variants || [],
        });
        setShowEditProductModal(true);
    };

    const openGuidedProductQualification = (e, product) => {
        e.stopPropagation();
        const suggestion = getGuidedCatalogPatch(product);
        setEditProductForm({
            id: product.id,
            reference_base: product.reference_base,
            name: product.name,
            category: product.category || suggestion.category || '',
            material_type: product.material_type || suggestion.material_type || '',
            unit: product.unit || suggestion.unit,
            supplier: product.supplier || suggestion.supplier,
            product_type: product.product_type || 'stockable',
            available_in_pos: product.available_in_pos || false,
            image_url: product.image_url || '',
            technical_doc_url: product.technical_doc_url || '',
            compatible_series: product.compatible_series || '',
            catalog_status: suggestion.catalog_status,
            original_catalog_status: product.catalog_status || 'ACTIVE',
            qualification_source: suggestion.source,
            qualification_reason: '',
            qualification_missing: getCatalogActivationIssues({
                ...product,
                category: product.category || suggestion.category || '',
                material_type: product.material_type || suggestion.material_type || '',
                unit: product.unit || suggestion.unit,
                supplier: product.supplier || suggestion.supplier,
            }),
            variants_snapshot: product.variants || [],
        });
        setShowEditProductModal(true);
    };

    const submitEditProduct = async () => {
        const targetStatus = String(editProductForm.catalog_status || 'ACTIVE').toUpperCase();
        const originalStatus = String(editProductForm.original_catalog_status || targetStatus).toUpperCase();
        const statusChanged = targetStatus !== originalStatus;
        const activationIssues = getCatalogActivationIssues({
            ...editProductForm,
            variants: editProductForm.variants_snapshot || [],
        });
        const reason = String(editProductForm.qualification_reason || '').trim();

        if (statusChanged && targetStatus === 'ACTIVE' && activationIssues.length > 0) {
            alert(`Activation impossible. À compléter : ${activationIssues.join(', ')}.`);
            return;
        }
        if (statusChanged && ['BLOCKED', 'ARCHIVED'].includes(targetStatus) && !reason) {
            alert("Motif obligatoire pour bloquer ou archiver une fiche catalogue.");
            return;
        }

        try {
            await api.put(`/v2/stock/products/${editProductForm.id}`, {
                reference_base: editProductForm.reference_base,
                name: editProductForm.name,
                category: editProductForm.category || null,
                material_type: editProductForm.material_type,
                unit: editProductForm.unit,
                supplier: editProductForm.supplier,
                product_type: editProductForm.product_type,
                available_in_pos: editProductForm.available_in_pos,
                image_url: editProductForm.image_url,
                technical_doc_url: editProductForm.technical_doc_url,
                compatible_series: editProductForm.compatible_series,
                catalog_status: statusChanged ? originalStatus : targetStatus
            });
            if (statusChanged) {
                await api.post(`/v2/stock/products/${editProductForm.id}/status`, {
                    status: targetStatus,
                    reason: reason || (targetStatus === 'ACTIVE' ? 'Qualification catalogue validée depuis l’assistant.' : null),
                });
            }
            setShowEditProductModal(false);
            queryClient.invalidateQueries();
            await queryClient.invalidateQueries({ queryKey: ['product-history', editProductForm.id] });
        } catch (e) { alert("Erreur lors de la modification du produit"); }
    };

    const openEditVariant = (e, variant) => {
        e.stopPropagation();
        setEditVariantForm({
            id: variant.id,
            reference: variant.reference,
            barcode: variant.barcode || '',
            color: variant.color || '',
            finish: variant.finish || '',
            length_per_unit: variant.length_per_unit ?? '',
            conditioning: variant.conditioning || '',
            units_per_package: variant.units_per_package ?? '',
            supplier_reference: variant.supplier_reference || '',
            cost_price: variant.cost_price ?? '',
            min_threshold: variant.min_threshold ?? 10,
            image_url: variant.image_url || '',
            location: variant.location || ''
        });
        setShowEditVariantModal(true);
    };

    const submitEditVariant = async () => {
        try {
            await api.put(`/v2/stock/variants/${editVariantForm.id}`, {
                reference: editVariantForm.reference,
                barcode: editVariantForm.barcode || null,
                color: editVariantForm.color || null,
                finish: editVariantForm.finish || null,
                length_per_unit: editVariantForm.length_per_unit ? parseFloat(editVariantForm.length_per_unit) : null,
                conditioning: editVariantForm.conditioning || null,
                units_per_package: editVariantForm.units_per_package ? parseFloat(editVariantForm.units_per_package) : null,
                supplier_reference: editVariantForm.supplier_reference || null,
                cost_price: editVariantForm.cost_price === '' ? 0 : parseFloat(editVariantForm.cost_price),
                min_threshold: editVariantForm.min_threshold === '' ? 0 : parseFloat(editVariantForm.min_threshold),
                image_url: editVariantForm.image_url || null,
                location: editVariantForm.location || null
            });
            setShowEditVariantModal(false);
            queryClient.invalidateQueries();
        } catch (e) { alert("Erreur lors de la modification de la variante"); }
    };

    // -------- IMPORT CSV --------
    const submitImportFile = async (e) => {
        e.preventDefault();
        if (!massImportFile) return;

        const formData = new FormData();
        formData.append("file", massImportFile);

        try {
            const res = await api.post('/v2/stock/import/upload', formData, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            alert(res.data.message);
            setMassImportFile(null);
            setShowImportModal(false);
            queryClient.invalidateQueries();
        } catch (error) {
            alert(error.response?.data?.detail || "Erreur lors de l'import : Vérifiez votre fichier");
        }
    };

    const submitDraftCatalogImport = async (e) => {
        e.preventDefault();
        if (!draftCatalogFile || draftCatalogImporting) return;

        const formData = new FormData();
        formData.append("file", draftCatalogFile);

        try {
            setDraftCatalogImporting(true);
            const res = await api.post('/v2/stock/catalog/drafts/import', formData, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            alert(res.data.message);
            setDraftCatalogFile(null);
            queryClient.invalidateQueries({ queryKey: ['products'] });
        } catch (error) {
            alert(error.response?.data?.detail || "Import des brouillons impossible.");
        } finally {
            setDraftCatalogImporting(false);
        }
    };

    const downloadDraftCatalogExport = async () => {
        try {
            const res = await api.get('/v2/stock/catalog/drafts/export', { responseType: 'blob' });
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const link = document.createElement('a');
            link.href = url;
            link.setAttribute('download', 'MMG_Brouillons_Catalogue.xlsx');
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.URL.revokeObjectURL(url);
        } catch (error) {
            alert(error.response?.data?.detail || "Export des brouillons impossible.");
        }
    };

    const downloadPimTemplate = async () => {
        try {
            const res = await api.get('/v2/stock/import/template', { responseType: 'blob' });
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const link = document.createElement('a');
            link.href = url;
            link.setAttribute('download', 'MMG_Template_Import_Produits.xlsx');
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.URL.revokeObjectURL(url);
        } catch (error) {
            alert(error.response?.data?.detail || "Téléchargement du template PIM impossible.");
        }
    };

    // Emplacements internes actifs (l'endpoint /v2/stock/locations ne renvoie
    // que les actifs). Défaut : « WH/Stock » s'il existe, sinon le premier
    // interne actif — convention alignée sur le backfill de la migration
    // d'ancrage des réservations.
    const internalLocations = locations.filter(l => l.usage === 'internal');
    const operationTargetLocations = internalLocations.filter(location => getLocationQuality(location).exploitable);
    const defaultWorkshopSourceLocation = internalLocations.find(l => l.name === 'WH/Stock')?.name || internalLocations[0]?.name || 'WH/Stock';
    const effectiveWorkshopSourceLocation = workshopSourceLocation || defaultWorkshopSourceLocation;

    const buildWorkshopFormData = () => {
        const formData = new FormData();
        workshopFiles.forEach(file => formData.append("files", file));
        // Champ attendu par l'API : source_location (nom de l'emplacement,
        // Form). Le backend ancre la réservation sur location_id correspondant.
        formData.append("source_location", effectiveWorkshopSourceLocation);
        if (workshopContextValue.startsWith("sale:")) {
            formData.append("sale_order_id", workshopContextValue.split(":")[1]);
        }
        if (workshopContextValue.startsWith("production:")) {
            formData.append("production_order_id", workshopContextValue.split(":")[1]);
        }
        return formData;
    };

    const submitWorkshopPreview = async () => {
        if (!workshopFiles.length) return alert("Ajoutez au moins un fichier de débit atelier.");
        setWorkshopLoading(true);
        try {
            const res = await api.post('/v2/stock/workshop-debits/preview', buildWorkshopFormData(), {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            setWorkshopPreview(res.data);
        } catch (error) {
            alert(error.response?.data?.detail || "Prévisualisation impossible.");
        } finally {
            setWorkshopLoading(false);
        }
    };

    const submitWorkshopReservation = async () => {
        if (!workshopPreview) return;
        if (!workshopContextValue) {
            return alert("Sélectionnez un devis validé ou un ordre atelier avant de réserver le stock.");
        }
        const status = workshopPreview.summary?.stock_match_status || {};
        if (workshopPreview.issues?.some(issue => issue.severity === 'error')) {
            return alert("Réservation bloquée : corrigez les alertes workflow.");
        }
        if ((status.not_found || 0) > 0 || (status.shortage || 0) > 0) {
            return alert("Réservation bloquée : références inconnues ou stock insuffisant.");
        }
        setWorkshopLoading(true);
        try {
            await api.post('/v2/stock/workshop-debits/reservations', buildWorkshopFormData(), {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            setShowWorkshopDebitModal(false);
            setWorkshopFiles([]);
            setWorkshopContextValue('');
            setWorkshopPreview(null);
            queryClient.invalidateQueries({ queryKey: ['workshop-reservations'] });
            queryClient.invalidateQueries({ queryKey: ['products'] });
            queryClient.invalidateQueries({ queryKey: ['quants'] });
        } catch (error) {
            alert(error.response?.data?.detail || "Réservation impossible.");
        } finally {
            setWorkshopLoading(false);
        }
    };

    const createWorkshopDraftProducts = async () => {
        if (!workshopPreview || (workshopPreview.summary.stock_match_status?.not_found || 0) === 0) return;
        if (!window.confirm("Créer les références inconnues en brouillons catalogue avec quantité zéro ?")) return;
        setWorkshopLoading(true);
        try {
            const res = await api.post('/v2/stock/workshop-debits/draft-products', buildWorkshopFormData(), {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            alert(res.data.message || "Brouillons catalogue créés.");
            const preview = await api.post('/v2/stock/workshop-debits/preview', buildWorkshopFormData(), {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            setWorkshopPreview(preview.data);
            queryClient.invalidateQueries({ queryKey: ['products'] });
            queryClient.invalidateQueries({ queryKey: ['quants'] });
        } catch (error) {
            alert(error.response?.data?.detail || "Création des brouillons impossible.");
        } finally {
            setWorkshopLoading(false);
        }
    };

    const refreshWorkshopReservationState = async () => {
        await queryClient.invalidateQueries({ queryKey: ['workshop-reservations'] });
        await queryClient.invalidateQueries({ queryKey: ['workshop-preparations'] });
        await queryClient.invalidateQueries({ queryKey: ['products'] });
        await queryClient.invalidateQueries({ queryKey: ['quants'] });
        await queryClient.invalidateQueries({ queryKey: ['transactions'] });
    };

    const createWorkshopPreparation = async (reservation) => {
        setReservationActionId(reservation.id);
        try {
            const res = await api.post('/v2/stock/workshop-preparations', {
                reservation_id: reservation.id,
            });
            alert(`Bon ${res.data.reference} créé. Préparez ou scannez toutes les lignes avant la remise.`);
            await refreshWorkshopReservationState();
        } catch (error) {
            alert(error.response?.data?.detail || "Création du bon impossible.");
        } finally {
            setReservationActionId(null);
        }
    };

    const prepareAllWorkshopLines = async (reservation, preparation) => {
        if (!window.confirm(`Marquer toutes les lignes du bon ${preparation.reference} comme préparées ?`)) return;
        setReservationActionId(reservation.id);
        try {
            for (const line of preparation.lines || []) {
                await api.patch(`/v2/stock/workshop-preparations/${preparation.id}/lines/${line.id}`, {
                    prepared_quantity: line.planned_quantity,
                });
            }
            await refreshWorkshopReservationState();
        } catch (error) {
            alert(error.response?.data?.detail || "Préparation des lignes impossible.");
        } finally {
            setReservationActionId(null);
        }
    };

    const handOverWorkshopPreparation = async (reservation, preparation) => {
        if (!window.confirm(`Remettre le bon ${preparation.reference} à l'atelier ? Le stock sera transféré vers la zone de préparation, sans être consommé.`)) return;
        setReservationActionId(reservation.id);
        try {
            await api.post(`/v2/stock/workshop-preparations/${preparation.id}/handover`);
            await refreshWorkshopReservationState();
        } catch (error) {
            alert(error.response?.data?.detail || "Remise atelier impossible.");
        } finally {
            setReservationActionId(null);
        }
    };

    const returnWorkshopPreparation = async (reservation, preparation) => {
        if (!window.confirm(`Retourner intégralement le bon ${preparation.reference} au magasin avant débit ?`)) return;
        setReservationActionId(reservation.id);
        try {
            await api.post(`/v2/stock/workshop-preparations/${preparation.id}/return`);
            await refreshWorkshopReservationState();
        } catch (error) {
            alert(error.response?.data?.detail || "Retour magasin impossible.");
        } finally {
            setReservationActionId(null);
        }
    };

    const consumeWorkshopReservation = async (reservation) => {
        if (!isReservationProductionLaunched(reservation)) {
            return alert("Lancez la fabrication depuis la commande avant de confirmer le débit réel atelier.");
        }
        if (!window.confirm(`Confirmer le débit réel atelier pour ${reservation.reference} ? Le stock physique sera décrémenté.`)) return;
        setReservationActionId(reservation.id);
        try {
            const res = await api.post(`/v2/stock/workshop-debits/reservations/${reservation.id}/consume`);
            alert(`${res.data.consumed_lines || 0} ligne(s) débitée(s), ${res.data.created_moves || 0} mouvement(s) créé(s).`);
            await refreshWorkshopReservationState();
        } catch (error) {
            alert(error.response?.data?.detail || "Débit réel impossible.");
        } finally {
            setReservationActionId(null);
        }
    };

    const cancelWorkshopReservation = async (reservation) => {
        if (!window.confirm(`Annuler la réservation ${reservation.reference} ? Le stock physique ne sera pas modifié.`)) return;
        setReservationActionId(reservation.id);
        try {
            const res = await api.post(`/v2/stock/workshop-debits/reservations/${reservation.id}/cancel`);
            alert(`${res.data.cancelled_lines || 0} ligne(s) annulée(s), ${res.data.released_quantity || 0} unité(s) libérée(s).`);
            await refreshWorkshopReservationState();
        } catch (error) {
            alert(error.response?.data?.detail || "Annulation impossible.");
        } finally {
            setReservationActionId(null);
        }
    };

    const openAddVariant = (e, product) => {
        e.stopPropagation();
        setAddVariantForm({
            productId: product.id,
            productName: product.name,
            reference: `${product.reference_base}-`,
            barcode: '',
            color: '',
            finish: '',
            length_per_unit: '',
            conditioning: '',
            units_per_package: '',
            supplier_reference: '',
            cost_price: '',
            min_threshold: 10,
            image_url: '',
            location: ''
        });
        setShowAddVariantModal(true);
    };

    const submitAddVariant = async () => {
        try {
            await api.post(`/v2/stock/products/${addVariantForm.productId}/variants`, {
                reference: addVariantForm.reference,
                barcode: addVariantForm.barcode || null,
                color: addVariantForm.color || null,
                finish: addVariantForm.finish || null,
                length_per_unit: addVariantForm.length_per_unit ? parseFloat(addVariantForm.length_per_unit) : null,
                conditioning: addVariantForm.conditioning || null,
                units_per_package: addVariantForm.units_per_package ? parseFloat(addVariantForm.units_per_package) : null,
                supplier_reference: addVariantForm.supplier_reference || null,
                cost_price: parseFloat(addVariantForm.cost_price) || 0,
                min_threshold: parseFloat(addVariantForm.min_threshold) || 10,
                image_url: addVariantForm.image_url || null,
                location: addVariantForm.location || null
            });
            setShowAddVariantModal(false);
            queryClient.invalidateQueries();
        } catch (e) { alert("Erreur lors de l'ajout de la déclinaison"); }
    };

    // -------- NEW PRODUCT FAST --------
    const handleQuickCreateProduct = async () => {
        if (!newProductForm.name || !newProductForm.reference_base || !newProductForm.variant_ref || !newProductForm.category || !newProductForm.material_type || !newProductForm.unit) {
            return alert("Renseignez le nom, les références, la catégorie, la matière et l'unité de gestion.");
        }
        try {
            await api.post('/v2/stock/products', {
                reference_base: newProductForm.reference_base.trim().toUpperCase(),
                name: newProductForm.name.trim(),
                category: newProductForm.category,
                material_type: newProductForm.material_type,
                unit: newProductForm.unit,
                supplier: newProductForm.supplier || null,
                product_type: newProductForm.product_type,
                available_in_pos: newProductForm.available_in_pos,
                image_url: newProductForm.image_url || null,
                technical_doc_url: newProductForm.technical_doc_url || null,
                compatible_series: newProductForm.compatible_series || null,
                catalog_status: 'DRAFT',
                variants: [{
                    reference: newProductForm.variant_ref.trim().toUpperCase(),
                    barcode: newProductForm.barcode || null,
                    color: newProductForm.color || null,
                    finish: newProductForm.finish || null,
                    length_per_unit: newProductForm.length_per_unit ? parseFloat(newProductForm.length_per_unit) : null,
                    conditioning: newProductForm.conditioning || null,
                    units_per_package: newProductForm.units_per_package ? parseFloat(newProductForm.units_per_package) : null,
                    supplier_reference: newProductForm.supplier_reference || null,
                    cost_price: newProductForm.cost_price ? parseFloat(newProductForm.cost_price) : null,
                    min_threshold: Number.isFinite(parseFloat(newProductForm.min_threshold)) ? parseFloat(newProductForm.min_threshold) : 0,
                }]
            });
            setShowNewProductModal(false);
            queryClient.invalidateQueries();
        } catch (e) {
            alert(e.response?.data?.detail || "Erreur lors de la création.");
        }
    };

    const changeCatalogStatus = async (product, action) => {
        let reason = null;
        if (action.status === 'ACTIVE') {
            const activationIssues = getCatalogActivationIssues(product);
            if (activationIssues.length > 0) {
                alert(`Activation impossible. À compléter : ${activationIssues.join(', ')}.`);
                return;
            }
            reason = window.prompt(`Commentaire de qualification pour "${action.label}" :`, 'Qualification catalogue validée.');
            if (reason === null) return;
        }
        if (action.requiresReason) {
            reason = window.prompt(`Motif obligatoire pour "${action.label}" :`);
            if (!reason?.trim()) return;
        }
        try {
            await api.post(`/v2/stock/products/${product.id}/status`, {
                status: action.status,
                reason: reason?.trim() || null,
            });
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ['products'] }),
                queryClient.invalidateQueries({ queryKey: ['product-history', product.id] }),
            ]);
        } catch (error) {
            const detail = error.response?.data?.detail;
            const message = Array.isArray(detail) ? detail.join('\n') : detail;
            alert(message || "Le changement de statut est impossible.");
        }
    };

    const handlePrintBarcode = async (variantId) => {
        try {
            const res = await api.post(`/v2/printer/print_barcode/${variantId}`);
            alert(res.data.message);
        } catch (e) {
            const msg = e.response?.data?.detail || "Erreur d'impression";
            alert(msg);
        }
    };

    const handleExportExcel = () => {
        downloadFileWithFeedback('/v2/stock/export/inventory', 'inventaire.xlsx');
    };

    // -------- RENDERERS --------
    const renderLocationTree = (parentLoc, depth = 0) => {
        const children = locations.filter(l => l.parent_id === parentLoc.id);
        const isInternal = parentLoc.usage === 'internal';
        const isActive = activeLocationId === parentLoc.id;

        return (
            <div key={parentLoc.id} className="w-full">
                <div
                    className={`group flex items-center justify-between py-2.5 px-3 cursor-pointer rounded-xl transition-all border mb-1 ${isActive ? 'bg-blue-50 border-blue-200 text-blue-700 shadow-sm' : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900'}`}
                    style={{ paddingLeft: `${depth * 16 + 12}px` }}
                    onClick={() => {
                        setActiveLocationId(parentLoc.id);
                        setInventoryFocus('stock');
                        setShowDraftOnly(false);
                        setSearchTerm('');
                    }}
                >
                    <div className="flex items-center gap-3">
                        {isInternal ? <FolderOpen className={`w-4 h-4 ${isActive ? 'text-blue-600' : 'text-slate-400 group-hover:text-slate-600'}`} /> : <Truck className="w-4 h-4 text-emerald-500" />}
                        <span className={`text-sm ${isActive ? 'font-black' : 'font-bold'}`}>{parentLoc.name}</span>
                        {!isInternal && <span className="text-[9px] uppercase font-black bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded-md border border-emerald-500/20">{parentLoc.usage}</span>}
                    </div>
                    {canManageLocations && (
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button type="button" onClick={(e) => { e.stopPropagation(); setAddingSubLocTo(parentLoc.id); }} className="p-1.5 hover:bg-blue-50 rounded-lg text-slate-400 hover:text-blue-600 transition-colors">
                                <Plus className="w-3.5 h-3.5" />
                            </button>
                            <button type="button" onClick={(e) => handleDeleteLocation(parentLoc.id, e)} className="p-1.5 hover:bg-red-50 rounded-lg text-slate-400 hover:text-red-600 transition-colors">
                                <Trash2 className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    )}
                </div>

                {/* Inline Add Input */}
                {addingSubLocTo === parentLoc.id && (
                    <div className="pl-4 py-1" style={{ paddingLeft: `${(depth+1) * 16 + 12}px` }}>
                        <div className="flex items-center gap-2">
                            <input
                                autoFocus
                                value={newSubLocName}
                                onChange={e=>setNewSubLocName(e.target.value)}
                                onBlur={() => setAddingSubLocTo(null)}
                                onKeyDown={e => {
                                    if (e.key === 'Escape') setAddingSubLocTo(null);
                                    if (e.key === 'Enter') handleAddSubLocation(e, parentLoc.id);
                                }}
                                className="flex-1 text-sm p-2 bg-white border border-slate-200 rounded-lg text-slate-900 placeholder-slate-400 outline-none focus:ring-2 focus:ring-blue-500/30 transition-all"
                                placeholder="Nom sous-lieu... Entrée"
                            />
                        </div>
                    </div>
                )}

                {children.length > 0 && (
                    <div className="flex flex-col">
                        {children.map(c => renderLocationTree(c, depth + 1))}
                    </div>
                )}
            </div>
        );
    };

    const renderManagedLocationTree = (parentLoc, depth = 0) => {
        const children = locations.filter(l => l.parent_id === parentLoc.id);
        const isEditing = editingLocationId === parentLoc.id;
        const usageLabel = {
            internal: 'Stock interne',
            production: 'Production',
            supplier: 'Fournisseur',
            customer: 'Client',
            inventory: 'Inventaire virtuel',
        }[parentLoc.usage] || parentLoc.usage;
        const descendantIds = getLocationDescendantIds(parentLoc.id);
        const stockLineCount = quants.filter(quant => descendantIds.includes(quant.location_id) && Number(quant.quantity || 0) !== 0).length;
        const hasChildren = children.length > 0;
        const quality = getLocationQuality(parentLoc);

        return (
            <div key={parentLoc.id} className="space-y-2">
                <div className="rounded-2xl border border-slate-200 bg-white p-3 flex items-center justify-between gap-3" style={{ marginLeft: `${depth * 18}px` }}>
                    <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${parentLoc.usage === 'internal' ? 'bg-blue-50 text-blue-600' : parentLoc.usage === 'production' ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>
                            {parentLoc.usage === 'internal' ? <FolderOpen className="w-4 h-4" /> : <MapPin className="w-4 h-4" />}
                        </div>
                        <div className="min-w-0">
                            {isEditing ? (
                                <input
                                    autoFocus
                                    value={editingLocationName}
                                    onChange={event => setEditingLocationName(event.target.value)}
                                    onKeyDown={event => {
                                        if (event.key === 'Enter') saveLocationName(parentLoc.id);
                                        if (event.key === 'Escape') setEditingLocationId(null);
                                    }}
                                    className="w-full rounded-lg border border-blue-200 px-3 py-2 text-sm font-black outline-none focus:ring-2 focus:ring-blue-500"
                                />
                            ) : (
                                <p className="font-black text-slate-900 truncate">{parentLoc.name}</p>
                            )}
                            <p className="text-[11px] font-bold text-slate-400">
                                {usageLabel} {parentLoc.parent_id ? `- sous ${locations.find(l => l.id === parentLoc.parent_id)?.name || 'zone'}` : '- zone principale'}
                            </p>
                            <div className="mt-2 flex flex-wrap gap-1.5">
                                {hasChildren && (
                                    <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-slate-500">
                                        {children.length} sous-zone(s)
                                    </span>
                                )}
                                <span className={`rounded-md px-2 py-1 text-[10px] font-black uppercase tracking-wide ${
                                    stockLineCount > 0
                                        ? 'bg-emerald-50 text-emerald-700'
                                        : 'bg-amber-50 text-amber-700'
                                }`}>
                                    {stockLineCount > 0 ? `${stockLineCount} ligne(s) stock` : 'Vide / à qualifier'}
                                </span>
                                <span className={`rounded-md px-2 py-1 text-[10px] font-black uppercase tracking-wide ${
                                    quality.exploitable
                                        ? 'bg-blue-50 text-blue-700'
                                        : 'bg-red-50 text-red-700'
                                }`}>
                                    {quality.exploitable ? 'Exploitable atelier' : `À corriger · ${quality.role}`}
                                </span>
                            </div>
                        </div>
                    </div>
	                    <div className="flex items-center gap-2 shrink-0">
	                        <button
	                            type="button"
	                            onClick={(event) => openLocationDetail(event, parentLoc)}
	                            className="px-3 py-2 rounded-xl bg-slate-900 text-white hover:bg-slate-800 text-xs font-black inline-flex items-center gap-1"
	                        >
	                            <MapPin className="w-3.5 h-3.5" />
	                            Fiche
	                        </button>
	                        <button
	                            type="button"
	                            onClick={() => {
	                                setActiveLocationId(parentLoc.id);
                                setInventoryFocus('stock');
                                setShowDraftOnly(false);
                                setSearchTerm('');
                                setShowLocationManagerModal(false);
                            }}
                            className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-black"
                        >
                            Voir stock
                        </button>
                        <button
                            type="button"
                            onClick={() => openSubLocationForm(parentLoc)}
                            className="px-3 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-black inline-flex items-center gap-1"
                        >
                            <Plus className="w-3.5 h-3.5" />
                            Sous-zone
                        </button>
                        {isEditing ? (
                            <button type="button" onClick={() => saveLocationName(parentLoc.id)} className="px-3 py-2 rounded-xl bg-slate-900 text-white text-xs font-black">
                                Enregistrer
                            </button>
                        ) : (
                            <button type="button" onClick={() => startEditLocation(parentLoc)} className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-black">
                                Renommer
                            </button>
                        )}
                        <button type="button" onClick={(event) => handleDeleteLocation(parentLoc.id, event)} className="p-2 rounded-xl border border-red-100 bg-red-50 hover:bg-red-100 text-red-600" title="Archiver ou supprimer">
                            <Trash2 className="w-4 h-4" />
                        </button>
                    </div>
                </div>
                {children.map(child => renderManagedLocationTree(child, depth + 1))}
            </div>
        );
    };

    const toggleExpand = (id) => {
        setExpandedProducts(prev => ({ ...prev, [id]: !prev[id] }));
    };

    const getLocationDescendantIds = (locationId) => {
        const children = locations.filter(location => location.parent_id === locationId);
        return [locationId, ...children.flatMap(child => getLocationDescendantIds(child.id))];
    };

    const isDraftProduct = (product) => {
        const text = `${product.name || ''} ${product.compatible_series || ''}`.toLowerCase();
        return ['DRAFT', 'TO_QUALIFY'].includes(product.catalog_status)
            || text.includes('[brouillon]')
            || text.includes('créé depuis prévisualisation débit atelier');
    };

    const isProductToIdentify = (product) => {
        const text = `${product?.name || ''} ${product?.reference_base || ''} ${product?.compatible_series || ''}`.toLowerCase();
        return isDraftProduct(product)
            || ['TO_IDENTIFY', 'TO_QUALIFY'].includes(product?.catalog_status)
            || text.includes('[comptage]')
            || text.includes('à identifier')
            || text.includes('a identifier')
            || text.includes('inconnu');
    };

    const getCatalogSource = (product) => {
        const variantTokens = (product?.variants || [])
            .flatMap(variant => [variant.reference, variant.supplier_reference, variant.barcode, variant.color, variant.finish])
            .filter(Boolean)
            .join(' ');
        const text = `${product?.supplier || ''} ${product?.reference_base || ''} ${product?.name || ''} ${product?.compatible_series || ''} ${variantTokens}`.toUpperCase();
        if (text.includes('CORTIZO')) return 'CORTIZO';
        if (text.includes('TECHNAL') || text.includes('HYDRO')) return 'TECHNAL';
        if (text.includes('SEPALUMIC')) return 'SEPALUMIC';
        if (text.includes('MMG')) return 'MMG';
        return 'AUTRE';
    };

    const getCatalogQuality = (product) => {
        const variants = product?.variants || [];
        const hasThreshold = variants.some(variant => Number(variant.min_threshold || 0) > 0);
        const checks = [
            { key: 'reference', label: 'référence', ok: Boolean(String(product?.reference_base || '').trim()) },
            { key: 'name', label: 'désignation', ok: Boolean(String(product?.name || '').trim()) && !isProductToIdentify(product) },
            { key: 'category', label: 'famille', ok: Boolean(String(product?.category || product?.material_type || '').trim()) },
            { key: 'supplier', label: 'fournisseur', ok: Boolean(String(product?.supplier || '').trim()) },
            { key: 'unit', label: 'unité', ok: Boolean(String(product?.unit || '').trim()) },
            { key: 'threshold', label: 'seuil', ok: hasThreshold },
            { key: 'variant', label: 'déclinaison active', ok: variants.some(variant => variant.is_active !== false) },
        ];
        const completed = checks.filter(check => check.ok).length;
        return {
            score: Math.round((completed / checks.length) * 100),
            missing: checks.filter(check => !check.ok).map(check => check.label),
        };
    };

    const getCatalogActivationIssues = (product) => {
        const issues = [];
        const variants = product?.variants || product?.variants_snapshot || [];
        const productType = String(product?.product_type || 'stockable').toLowerCase();
        const addIssue = (condition, label) => {
            if (condition && !issues.includes(label)) issues.push(label);
        };

        addIssue(!String(product?.reference_base || '').trim(), 'référence famille');
        addIssue(!String(product?.name || '').trim() || isProductToIdentify({ ...product, catalog_status: 'ACTIVE' }), 'désignation métier fiable');
        addIssue(!String(product?.category || product?.material_type || '').trim(), 'famille/catégorie');
        addIssue(!String(product?.unit || '').trim(), 'unité');

        if (productType !== 'service') {
            addIssue(!String(product?.material_type || '').trim(), 'matière');
            addIssue(!String(product?.supplier || '').trim(), 'fournisseur principal');
            addIssue(variants.length === 0, 'au moins une déclinaison');
            addIssue(variants.length > 0 && variants.some(variant => !String(variant.reference || '').trim()), 'référence variante');
            addIssue(variants.length > 0 && variants.every(variant => Number(variant.min_threshold || 0) <= 0), 'seuil stock');
            if (String(product?.unit || '').toLowerCase() === 'barre') {
                addIssue(variants.some(variant => !Number(variant.length_per_unit || 0)), 'longueur barre');
            }
        }

        return issues;
    };

    const getGuidedCatalogPatch = (product) => {
        const source = getCatalogSource(product);
        const supplier = source !== 'AUTRE' ? source : (product?.supplier || '');
        const categoryText = `${product?.name || ''} ${product?.reference_base || ''} ${product?.compatible_series || ''}`.toUpperCase();
        const inferredCategory = product?.category || product?.material_type
            || (categoryText.includes('VITR') ? 'VITRAGE' : categoryText.includes('JOINT') ? 'ACCESSOIRE' : categoryText.includes('PROFIL') || categoryText.includes('DORMANT') || categoryText.includes('OUVRANT') ? 'PROFILÉ' : '');
        return {
            source,
            supplier,
            category: inferredCategory,
            material_type: product?.material_type || inferredCategory,
            unit: product?.unit || 'pce',
            catalog_status: isDraftProduct(product) ? 'TO_QUALIFY' : (product?.catalog_status || 'ACTIVE'),
        };
    };

    const productHasMissingSupplier = (product) => !String(product?.supplier || '').trim();
    const productHasMissingThreshold = (product) => {
        const variants = product?.variants || [];
        return variants.length === 0 || variants.every(variant => Number(variant.min_threshold || 0) <= 0);
    };
    const productHasUnclearLocation = (product) => {
        const variantIds = new Set((product?.variants || []).map(variant => variant.id));
        const stockRows = quants
            .filter(quant => variantIds.has(quant.variant_id) && Number(quant.quantity || 0) !== 0)
            .map(quant => locations.find(location => location.id === quant.location_id))
            .filter(location => location?.usage === 'internal');
        if (stockRows.length === 0) return false;
        return !stockRows.some(location => getLocationQuality(location).exploitable);
    };

    const matchesCatalogFilter = (product) => {
        const status = String(product?.catalog_status || 'ACTIVE').toUpperCase();
        if (catalogSourceFilter !== 'all' && getCatalogSource(product) !== catalogSourceFilter) return false;
        if (catalogQuickFilter === 'to_identify') return isProductToIdentify(product);
        if (catalogQuickFilter === 'draft') return isDraftProduct(product);
        if (catalogQuickFilter === 'missing_supplier') return productHasMissingSupplier(product);
        if (catalogQuickFilter === 'missing_threshold') return productHasMissingThreshold(product);
        if (catalogQuickFilter === 'missing_location') return productHasUnclearLocation(product);
        if (catalogQuickFilter === 'active') return status === 'ACTIVE' && !isDraftProduct(product);
        if (catalogQuickFilter === 'blocked') return ['BLOCKED', 'ARCHIVED', 'INACTIVE'].includes(status);
        return true;
    };

    const selectInventoryFocus = (focus) => {
        setCurrentMenu(focus);
        setInventoryFocus(focus);
        setSearchTerm('');
        setShowLowStockOnly(false);
        setShowDraftOnly(focus === 'drafts');
        setCatalogQuickFilter('all');
        setCatalogSourceFilter('all');
        if (focus === 'catalog' || focus === 'drafts' || focus === 'services') {
            setActiveLocationId('global');
        }
    };

    const selectTodo = () => {
        setCurrentMenu('todo');
        setSearchTerm('');
        setShowLowStockOnly(false);
        setShowDraftOnly(false);
        setActiveLocationId('global');
    };

    const goToPurchases = () => {
        window.history.pushState(null, '', '/manager?view=purchases');
        window.dispatchEvent(new PopStateEvent('popstate'));
    };

    const getVariantTransactions = (variantId) => {
        return transactions
            .filter(tx => tx.variant_id === variantId)
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
            .slice(0, 5);
    };

    const getInternalStockForVariant = (variantId) => {
        return quants
            .filter(quant => quant.variant_id === variantId && locations.find(location => location.id === quant.location_id)?.usage === 'internal')
            .reduce((sum, quant) => sum + Number(quant.quantity || 0), 0);
    };

    const getProductSummary = (product) => {
        const variants = product?.variants || [];
        return variants.reduce((summary, variant) => {
            const physicalStock = getInternalStockForVariant(variant.id);
            const reservedQuantity = Number(variant.reserved_quantity || 0);
            const availableQuantity = Number(variant.available_quantity ?? Math.max(physicalStock - reservedQuantity, 0));
            const threshold = Number(variant.min_threshold || 0);
            return {
                physicalStock: summary.physicalStock + physicalStock,
                reserved: summary.reserved + reservedQuantity,
                available: summary.available + availableQuantity,
                valuation: summary.valuation + (physicalStock * Number(variant.cost_price || 0)),
                lowStockVariants: summary.lowStockVariants + (physicalStock <= threshold ? 1 : 0),
            };
        }, { physicalStock: 0, reserved: 0, available: 0, valuation: 0, lowStockVariants: 0 });
    };

    const getProductLocationRows = (product) => {
        const variantById = new Map((product?.variants || []).map(variant => [variant.id, variant]));
        return quants
            .filter(quant => variantById.has(quant.variant_id))
            .map(quant => {
                const location = locations.find(item => item.id === quant.location_id);
                return {
                    ...quant,
                    variant: variantById.get(quant.variant_id),
                    location,
                    locationName: location ? getFullLocationName(location) : 'Emplacement inconnu',
                };
            })
            .filter(row => row.location?.usage === 'internal' && Number(row.quantity || 0) !== 0)
            .sort((a, b) => a.locationName.localeCompare(b.locationName));
    };

    const getProductZoningSummary = (product) => {
        const stockRows = getProductLocationRows(product);
        const exploitableRows = stockRows.filter(row => getLocationQuality(row.location).exploitable);
        const primaryRow = [...stockRows].sort((a, b) => Number(b.quantity || 0) - Number(a.quantity || 0))[0] || null;
        const indicativeLocations = [
            ...new Set((product?.variants || [])
                .map(variant => String(variant.location || '').trim())
                .filter(Boolean)),
        ];
        return {
            primaryRow,
            stockRows,
            realLocationCount: new Set(stockRows.map(row => row.location_id)).size,
            exploitableCount: new Set(exploitableRows.map(row => row.location_id)).size,
            hasUnclearStock: stockRows.some(row => !getLocationQuality(row.location).exploitable),
            hasConfiguredTarget: indicativeLocations.length > 0,
            indicativeLocations,
        };
    };

    const getProductMovements = (product) => {
        const variantIds = new Set((product?.variants || []).map(variant => variant.id));
        return transactions
            .filter(tx => variantIds.has(tx.variant_id))
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
            .slice(0, 10);
    };

    const getProductReservations = (product) => {
        const variantIds = new Set((product?.variants || []).map(variant => variant.id));
        const variantRefs = new Set((product?.variants || []).map(variant => variant.reference));
        return reservations.filter(reservation => {
            const lines = reservation.lines || reservation.items || [];
            return lines.some(line => variantIds.has(line.variant_id) || variantRefs.has(line.variant_reference || line.reference));
        });
    };

    const getVariantContext = (variantId) => {
        for (const product of products) {
            const variant = (product.variants || []).find(item => item.id === variantId);
            if (variant) return { product, variant };
        }
        return { product: null, variant: null };
    };

    const getLocationStockRows = (location) => {
        if (!location) return [];
        const locationIds = getLocationDescendantIds(location.id);
        return quants
            .filter(quant => locationIds.includes(quant.location_id) && Number(quant.quantity || 0) !== 0)
            .map(quant => {
                const { product, variant } = getVariantContext(quant.variant_id);
                const quantLocation = locations.find(item => item.id === quant.location_id);
                // Réservé / disponible PAR EMPLACEMENT (renvoyés par /quants sur
                // les emplacements internes) — jamais les totaux globaux de la
                // variante, qui seraient double-comptés en les sommant ici.
                const reservedQuantity = quant.reserved_quantity != null
                    ? Number(quant.reserved_quantity)
                    : Number(variant?.reserved_quantity || 0);
                const availableQuantity = quant.available_quantity != null
                    ? Number(quant.available_quantity)
                    : Math.max(Number(quant.quantity || 0) - reservedQuantity, 0);
                return {
                    ...quant,
                    product,
                    variant,
                    location: quantLocation,
                    locationName: quantLocation ? getFullLocationName(quantLocation) : 'Emplacement inconnu',
                    reservedQuantity,
                    availableQuantity,
                    valuation: Number(quant.quantity || 0) * Number(variant?.cost_price || 0),
                };
            })
            .sort((a, b) => `${a.locationName} ${a.product?.name || ''}`.localeCompare(`${b.locationName} ${b.product?.name || ''}`));
    };

    const getLocationMovements = (location) => {
        if (!location) return [];
        const locationIds = getLocationDescendantIds(location.id);
        return transactions
            .filter(tx => locationIds.includes(tx.location_id) || locationIds.includes(tx.location_dest_id))
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
            .slice(0, 10);
    };

    const getLocationInventorySessions = (location) => {
        if (!location) return [];
        const locationIds = getLocationDescendantIds(location.id);
        return inventorySessions
            .filter(session => locationIds.includes(session.location_id) || (session.lines || []).some(line => locationIds.includes(line.location_id)))
            .slice(0, 6);
    };

    const isUiEvent = (candidate) => (
        candidate
        && typeof candidate === 'object'
        && (
            typeof candidate.stopPropagation === 'function'
            || typeof candidate.preventDefault === 'function'
            || 'nativeEvent' in candidate
            || 'currentTarget' in candidate
        )
    );

    const openProductDetail = (event, product, options = {}) => {
        const eventLike = isUiEvent(event) ? event : null;
        const productLike = product
            || (!eventLike && typeof event === 'object' ? event : null)
            || (!eventLike ? products.find(item => String(item.id) === String(event)) : null);
        if (!productLike?.id) return;
        eventLike?.stopPropagation?.();
        setProductDetailReturnMenu(options.returnMenu || currentMenu);
        setSupplierFixContext(options.supplierFixContext || null);
        setSelectedProductId(productLike.id);
        setCurrentMenu('product-detail');
        setShowLowStockOnly(false);
    };

    const closeProductDetail = () => {
        const target = productDetailReturnMenu && productDetailReturnMenu !== 'product-detail'
            ? productDetailReturnMenu
            : (inventoryFocus || 'catalog');
        setProductDetailReturnMenu(null);
        setSupplierFixContext(null);
        setSelectedProductId(null);
        navigateStockMenu(target);
    };

    const openSupplierFixFromRisk = (need) => {
        const product = products.find(item => item.id === need?.product_id);
        if (!product) {
            goToPurchases();
            return;
        }
        openProductDetail(null, product, {
            returnMenu: 'risk',
            supplierFixContext: {
                productId: product.id,
                reference: need.reference,
                suggestedSupplier: need.supplier || String(need.reference || '').split(':')[0] || '',
                blockedReason: need.blocked_reason || need.reason || "Fournisseur absent du référentiel fournisseurs.",
                netNeedQuantity: need.net_need_quantity,
                suggestedQuantity: need.suggested_quantity,
                priority: need.priority,
            },
        });
    };

    const openSupplierResolutionAssistant = (product = selectedProduct, context = activeSupplierFixContext) => {
        if (!product) return;
        const detected = String(context?.suggestedSupplier || product.supplier || '').trim();
        const existing = supplierDirectory.find(supplier =>
            supplier.is_active !== false
            && String(supplier.name || '').trim().toUpperCase() === detected.toUpperCase()
        );
        setSupplierResolutionForm({
            mode: existing ? 'link' : 'create',
            supplierName: existing?.name || (detected === 'AUTRE' ? '' : detected),
            applySimilar: false,
            notes: context?.reference
                ? `Déblocage réapprovisionnement ${context.reference}`
                : 'Déblocage réapprovisionnement stock',
        });
        setShowSupplierResolutionModal(true);
    };

    const productUpdatePayload = (product, supplierName) => ({
        reference_base: product.reference_base,
        name: product.name,
        category: product.category || null,
        material_type: product.material_type,
        unit: product.unit,
        supplier: supplierName,
        product_type: product.product_type,
        available_in_pos: product.available_in_pos,
        image_url: product.image_url,
        technical_doc_url: product.technical_doc_url,
        compatible_series: product.compatible_series,
        catalog_status: product.catalog_status || 'ACTIVE',
    });

    const submitSupplierResolution = async () => {
        if (!selectedProduct) return;
        const supplierName = String(supplierResolutionForm.supplierName || '').trim();
        if (!supplierName) {
            alert("Choisissez ou saisissez un fournisseur avant validation.");
            return;
        }
        const supplierExists = supplierDirectory.some(supplier =>
            supplier.is_active !== false
            && String(supplier.name || '').trim().toUpperCase() === supplierName.toUpperCase()
        );
        const targetProducts = supplierResolutionForm.applySimilar
            ? [selectedProduct, ...supplierResolutionSimilarProducts]
            : [selectedProduct];

        setSupplierResolutionSaving(true);
        try {
            if (supplierResolutionForm.mode === 'create' && !supplierExists) {
                await api.post('/v2/suppliers/', {
                    name: supplierName,
                    supplier_status: 'ACTIVE',
                    supplier_category: selectedProduct.material_type || selectedProduct.category || null,
                    default_currency: 'EUR',
                    notes: supplierResolutionForm.notes || 'Créé depuis assistant réapprovisionnement stock.',
                });
            }
            await Promise.all(targetProducts.map(product =>
                api.put(`/v2/stock/products/${product.id}`, productUpdatePayload(product, supplierName))
            ));
            await queryClient.invalidateQueries({ queryKey: ['suppliers', 'catalog'] });
            await queryClient.invalidateQueries({ queryKey: ['products'] });
            await queryClient.invalidateQueries({ queryKey: ['purchase-needs'] });
            await queryClient.invalidateQueries({ queryKey: ['purchase-needs', 'stock-risk'] });
            setSupplierFixContext(prev => prev ? { ...prev, suggestedSupplier: supplierName } : prev);
            setShowSupplierResolutionModal(false);
            alert(`${targetProducts.length} fiche(s) rattachée(s) à ${supplierName}. Relancez Stock à risque pour confirmer le déblocage.`);
        } catch (e) {
            alert(e.response?.data?.detail || "Erreur lors du rapprochement fournisseur.");
        } finally {
            setSupplierResolutionSaving(false);
        }
    };

    const openLocationDetail = (event, location, options = {}) => {
        const eventLike = isUiEvent(event) ? event : null;
        const locationLike = location
            || (!eventLike && typeof event === 'object' ? event : null)
            || (!eventLike ? locations.find(item => String(item.id) === String(event)) : null);
        if (!locationLike?.id) return;
        eventLike?.stopPropagation?.();
        const returnMenu = options.returnMenu
            || (currentMenu === 'location-detail' ? locationDetailReturnMenu : currentMenu)
            || 'locations';
        setLocationDetailReturnMenu(returnMenu);
        setSelectedLocationId(locationLike.id);
        setCurrentMenu('location-detail');
    };

    const closeLocationDetail = () => {
        const target = locationDetailReturnMenu && locationDetailReturnMenu !== 'location-detail'
            ? locationDetailReturnMenu
            : 'locations';
        setLocationDetailReturnMenu(null);
        setSelectedLocationId(null);
        navigateStockMenu(target);
    };

    const inventoryTitle = showDraftOnly
        ? "Brouillons catalogue"
        : inventoryFocus === 'stock'
            ? (activeLocationId === 'global' ? "Stock réel global" : `Stock réel : ${locations.find(l => l.id === activeLocationId)?.name}`)
            : inventoryFocus === 'services'
                ? "Catalogue prestations"
            : "Catalogue articles";

    const inventorySubtitle = showDraftOnly
        ? "Références à qualifier avant entrée de stock réelle."
        : inventoryFocus === 'stock'
            ? (activeLocationId === 'global'
                ? "Vue globale en lecture : choisissez un emplacement pour ajuster le stock physique."
                : "Ajustement rapide : cliquez sur une quantité pour la modifier.")
            : inventoryFocus === 'services'
                ? "Prestations pré-enregistrées pour les devis libres, sans réservation ni débit de stock."
            : "Référentiel produits, variantes, fournisseurs et fiches techniques.";

    const formatQty = (value) => Number(value || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 });

    // Calculate Grid Data grouped by Product
    let groupedData = [];
    let totalValuation = 0;
    let totalLowStockCount = 0;
    const totalDraftCount = products.filter(isDraftProduct).length;
    const catalogQualificationVisible = ['catalog', 'drafts'].includes(currentMenu);
    const catalogProducts = products.filter(product => (product.product_type || 'stockable').toLowerCase() !== 'service');
    const catalogQualityRows = catalogProducts.map(product => ({
        product,
        source: getCatalogSource(product),
        quality: getCatalogQuality(product),
        isDraft: isDraftProduct(product),
        toIdentify: isProductToIdentify(product),
        missingSupplier: productHasMissingSupplier(product),
        missingThreshold: productHasMissingThreshold(product),
        missingLocation: productHasUnclearLocation(product),
        status: String(product.catalog_status || 'ACTIVE').toUpperCase(),
    }));
    const catalogQualityStats = catalogQualityRows.reduce((stats, row) => {
        stats.total += 1;
        if (row.status === 'ACTIVE' && !row.isDraft) stats.active += 1;
        if (row.isDraft) stats.drafts += 1;
        if (row.toIdentify) stats.toIdentify += 1;
        if (row.missingSupplier) stats.missingSupplier += 1;
        if (row.missingThreshold) stats.missingThreshold += 1;
        if (row.missingLocation) stats.missingLocation += 1;
        if (['BLOCKED', 'ARCHIVED', 'INACTIVE'].includes(row.status)) stats.blocked += 1;
        stats.sources[row.source] = (stats.sources[row.source] || 0) + 1;
        return stats;
    }, {
        total: 0,
        active: 0,
        drafts: 0,
        toIdentify: 0,
        missingSupplier: 0,
        missingThreshold: 0,
        missingLocation: 0,
        blocked: 0,
        sources: { CORTIZO: 0, TECHNAL: 0, SEPALUMIC: 0, MMG: 0, AUTRE: 0 },
    });
    const catalogQualificationRows = catalogQualityRows
        .filter(row => row.toIdentify || row.isDraft || row.missingSupplier || row.missingThreshold || row.missingLocation || row.quality.score < 80)
        .sort((a, b) => a.quality.score - b.quality.score || String(a.product.name || '').localeCompare(String(b.product.name || '')))
        .slice(0, 6);
    const isCatalogQualificationFilterActive = catalogQuickFilter !== 'all' || catalogSourceFilter !== 'all';

    products.forEach(p => {
        const draftProduct = isDraftProduct(p);
        const catalogStatus = p.catalog_status || 'ACTIVE';
        const isOperationalProduct = catalogStatus === 'ACTIVE';
        const productType = (p.product_type || 'stockable').toLowerCase();
        const isServiceProduct = productType === 'service';
        if (showDraftOnly && !draftProduct) return;
        if (!showDraftOnly && inventoryFocus === 'services' && !isServiceProduct) return;
        if (!showDraftOnly && inventoryFocus !== 'services' && isServiceProduct) return;
        if (!showDraftOnly && ['stock', 'services'].includes(inventoryFocus) && !isOperationalProduct) return;
        if (catalogQualificationVisible && !matchesCatalogFilter(p)) return;
        let hasVisibleVariant = false;
        const variantsData = [];

        (p.variants || []).forEach(v => {
            let stockToDisplay = 0;
            let locId = null;
            if (activeLocationId === 'global') {
                const totalInternalStock = quants.filter(q => q.variant_id === v.id && locations.find(l => l.id === q.location_id)?.usage === 'internal').reduce((acc, curr) => acc + curr.quantity, 0);
                stockToDisplay = totalInternalStock;
            } else {
                // Find all descendant location IDs including the active one
                const getDescendants = (id) => {
                    const children = locations.filter(l => l.parent_id === id).map(l => l.id);
                    return [id, ...children.flatMap(getDescendants)];
                };
                const validLocIds = getDescendants(activeLocationId);

                const totalInSubTree = quants.filter(q => q.variant_id === v.id && validLocIds.includes(q.location_id)).reduce((acc, curr) => acc + curr.quantity, 0);
                stockToDisplay = totalInSubTree;
                locId = activeLocationId;
            }

            const matchSearch = searchTerm === '' ||
                p.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                p.reference_base.toLowerCase().includes(searchTerm.toLowerCase()) ||
                v.reference.toLowerCase().includes(searchTerm.toLowerCase());

            const isVisibleBase = searchTerm ? matchSearch : (activeLocationId === 'global' ? true : stockToDisplay > 0);

            const isLowStock = !isServiceProduct && stockToDisplay <= (v.min_threshold || 0);
            if (activeLocationId === 'global' && !isServiceProduct) {
                totalValuation += stockToDisplay * (v.cost_price || 0);
                if (isLowStock) totalLowStockCount++;
            }

            const isVisible = isVisibleBase && (!showLowStockOnly || isLowStock);

            if (isVisible) {
                hasVisibleVariant = true;
                const reservedQuantity = Number(v.reserved_quantity || 0);
                const availableQuantity = Number(
                    v.available_quantity ?? Math.max(stockToDisplay - reservedQuantity, 0)
                );
                variantsData.push({
                    fullVariant: v,
                    variantLabel: v.color || "Standard",
                    variantRef: v.reference,
                    variantId: v.id,
                    stockToDisplay,
                    reservedQuantity,
                    availableQuantity,
                    locId,
                    isLowStock
                });
            }
        });

        if (hasVisibleVariant) {
            groupedData.push({
                product: p,
                variants: variantsData
            });
        }
    });

    if (catalogQualificationVisible && catalogQuickFilter === 'all' && catalogSourceFilter === 'all') {
        groupedData = groupedData.sort((a, b) => {
            const aDraft = isDraftProduct(a.product) || isProductToIdentify(a.product);
            const bDraft = isDraftProduct(b.product) || isProductToIdentify(b.product);
            if (aDraft !== bDraft) return aDraft ? 1 : -1;
            const aQuality = getCatalogQuality(a.product).score;
            const bQuality = getCatalogQuality(b.product).score;
            if (aQuality !== bQuality) return bQuality - aQuality;
            return String(a.product.name || '').localeCompare(String(b.product.name || ''), 'fr', { sensitivity: 'base' });
        });
    }

    const draftProducts = products.filter(isDraftProduct);
    const stockVariants = products
        .filter(product => (product.product_type || 'stockable').toLowerCase() !== 'service')
        .flatMap(product => (product.variants || []).map(variant => {
            const internalStock = quants
                .filter(quant => quant.variant_id === variant.id && locations.find(location => location.id === quant.location_id)?.usage === 'internal')
                .reduce((sum, quant) => sum + Number(quant.quantity || 0), 0);
            const reservedQuantity = Number(variant.reserved_quantity || 0);
            return {
                product,
                variant,
                internalStock,
                reservedQuantity,
                availableQuantity: Number(variant.available_quantity ?? Math.max(internalStock - reservedQuantity, 0)),
                minThreshold: Number(variant.min_threshold || 0),
            };
        }));
    const lowStockVariants = stockVariants
        .filter(item => item.availableQuantity <= item.minThreshold)
        .sort((a, b) => (a.availableQuantity - a.minThreshold) - (b.availableQuantity - b.minThreshold));
    const openInventorySessions = inventorySessions.filter(session => {
        const status = String(session.status || '').toUpperCase();
        return !['CLOSED', 'DONE', 'VALIDATED', 'CANCELLED'].includes(status);
    });
    const inventoryIssueCount = openInventorySessions.reduce((sum, session) => {
        const lines = session.lines || [];
        // Compteur basé uniquement sur le statut réel de la ligne : en comptage
        // aveugle expected_quantity est null, comparer les quantités créerait
        // de faux écarts sur chaque ligne comptée.
        return sum + lines.filter(line => ['variance', 'recount'].includes(String(line.status || '').toLowerCase())).length;
    }, 0);
    const openPurchases = purchases
        .filter(po => ['DRAFT', 'SENT', 'PARTIAL'].includes(String(po.status || '').toUpperCase()))
        .sort((a, b) => new Date(a.expected_date || '2999-12-31') - new Date(b.expected_date || '2999-12-31'));
    const purchaseNeeds = purchaseNeedsPayload.needs || [];
    const purchaseRiskSummary = purchaseNeedsPayload.summary || {};
    const criticalPurchaseNeeds = purchaseNeeds.filter(need => ['CRITICAL', 'URGENT'].includes(String(need.priority || '').toUpperCase()));
    const blockedPurchaseNeeds = purchaseNeeds.filter(need => !need.is_orderable && Number(need.net_need_quantity || 0) > 0);
    const coveredPurchaseNeeds = purchaseNeeds.filter(need => String(need.priority || '').toUpperCase() === 'COVERED');
    const longLeadTimeNeeds = purchaseNeeds.filter(need => Number(need.supplier_lead_time_days || 0) >= 14);
    const replenishmentNeeds = purchaseNeeds.filter(need =>
        Number(need.net_need_quantity || 0) > 0
        && String(need.priority || '').toUpperCase() !== 'COVERED'
    );
    const riskTotal = criticalPurchaseNeeds.length + blockedPurchaseNeeds.length;
    const recentManualAdjustments = transactions.filter(tx => {
        const documentType = String(tx.document_type || '').toLowerCase();
        const sourceScreen = String(tx.source_screen || '').toLowerCase();
        return documentType.includes('manual_inventory_adjustment') || sourceScreen.includes('manual') || sourceScreen.includes('inventory');
    }).slice(0, 4);
    const todoTotal = lowStockVariants.length + draftProducts.length + reservations.length + openInventorySessions.length + openPurchases.length;
    const todoCounts = {
        lowStock: lowStockVariants.length,
        drafts: draftProducts.length,
        reservations: reservations.length,
        inventory: openInventorySessions.length,
        inventoryIssues: inventoryIssueCount,
        purchases: openPurchases.length,
    };
    const todoActions = {
        showLowStock: () => {
            setCurrentMenu('stock');
            setInventoryFocus('stock');
            setShowDraftOnly(false);
            setShowLowStockOnly(true);
        },
        openRisk: () => setCurrentMenu('risk'),
        showDrafts: () => selectInventoryFocus('drafts'),
        openWorkshopDebit: () => setShowWorkshopDebitModal(true),
        openPhysicalInventory: () => setCurrentMenu('physical-inventory'),
        openMovements: () => setCurrentMenu('audit'),
        openReception: openReceptionModal,
        openCustomerIssue: openCustomerIssueModal,
        openPurchases: goToPurchases,
        consumeReservation: consumeWorkshopReservation,
        cancelReservation: cancelWorkshopReservation,
    };
    const locationUsageLabels = {
        internal: 'Stock physique',
        production: 'Production atelier',
        supplier: 'Fournisseur virtuel',
        customer: 'Client virtuel',
        inventory: 'Inventaire virtuel',
    };
    const rootLocations = locations.filter(location => !location.parent_id);
    const physicalLocations = locations.filter(location => location.usage === 'internal');
    const internalRootLocations = rootLocations.filter(location => location.usage === 'internal');
    const virtualLocations = locations.filter(location => location.usage !== 'internal');
    const locationIdsWithStock = new Set(
        quants
            .filter(quant => Number(quant.quantity || 0) !== 0)
            .map(quant => quant.location_id)
    );
    const internalLocationsWithStock = physicalLocations.filter(location => locationIdsWithStock.has(location.id));
    const unclearInternalLocations = physicalLocations.filter(location => !getLocationQuality(location).exploitable);
    const exploitableInternalLocations = physicalLocations.filter(location => getLocationQuality(location).exploitable);
    const locationStockCoverage = physicalLocations.length
        ? Math.round((internalLocationsWithStock.length / physicalLocations.length) * 100)
        : 0;
    const inventoryPageMenus = ['catalog', 'stock', 'services', 'drafts'];
    const isInventoryPage = inventoryPageMenus.includes(currentMenu);
    const effectiveViewMode = currentMenu === 'catalog' ? 'list' : viewMode;
    const selectedProduct = products.find(product => product.id === selectedProductId);
    const selectedProductSummary = selectedProduct ? getProductSummary(selectedProduct) : null;
    const selectedProductLocationRows = selectedProduct ? getProductLocationRows(selectedProduct) : [];
    const selectedProductZoning = selectedProduct ? getProductZoningSummary(selectedProduct) : null;
    const selectedProductPrimaryLocations = selectedProductLocationRows
        .filter(row => Number(row.quantity || 0) > 0)
        .sort((a, b) => Number(b.quantity || 0) - Number(a.quantity || 0))
        .slice(0, 3);
    const selectedProductHasUnclearLocation = selectedProduct ? productHasUnclearLocation(selectedProduct) : false;
    const selectedProductMovements = selectedProduct ? getProductMovements(selectedProduct) : [];
    const selectedProductReservations = selectedProduct ? getProductReservations(selectedProduct) : [];
    const selectedProductVariantIds = new Set((selectedProduct?.variants || []).map(variant => variant.id));
    const selectedProductPurchases = selectedProduct ? purchases.filter(purchase =>
        (purchase.lines || []).some(line => selectedProductVariantIds.has(line.variant_id))
    ) : [];
    const activeSupplierFixContext = selectedProduct && supplierFixContext?.productId === selectedProduct.id ? supplierFixContext : null;
    const selectedProductSupplierInDirectory = selectedProduct?.supplier
        ? supplierDirectory.some(supplier =>
            supplier.is_active !== false
            && String(supplier.name || '').trim().toUpperCase() === String(selectedProduct.supplier || '').trim().toUpperCase()
        )
        : false;
    const supplierResolutionSimilarProducts = selectedProduct
        ? products.filter(product => {
            if (product.id === selectedProduct.id || String(product.product_type || 'stockable').toLowerCase() === 'service') return false;
            const currentSupplier = String(selectedProduct.supplier || '').trim().toUpperCase();
            const detectedSupplier = String(activeSupplierFixContext?.suggestedSupplier || '').trim().toUpperCase();
            const productSupplier = String(product.supplier || '').trim().toUpperCase();
            const productReference = String(product.reference_base || '').trim().toUpperCase();
            return (
                (currentSupplier && productSupplier === currentSupplier)
                || (detectedSupplier && productSupplier === detectedSupplier)
                || (detectedSupplier && productReference.startsWith(`${detectedSupplier}:`))
            );
        }).slice(0, 50)
        : [];
    const selectedLocation = locations.find(location => location.id === selectedLocationId);
    const selectedLocationStockRows = selectedLocation ? getLocationStockRows(selectedLocation) : [];
    const selectedLocationMovements = selectedLocation ? getLocationMovements(selectedLocation) : [];
    const selectedLocationInventorySessions = selectedLocation ? getLocationInventorySessions(selectedLocation) : [];
    const selectedLocationChildren = selectedLocation ? locations.filter(location => location.parent_id === selectedLocation.id) : [];
    const selectedLocationQuality = selectedLocation ? getLocationQuality(selectedLocation) : null;
    const selectedLocationSummary = selectedLocationStockRows.reduce((summary, row) => ({
        physicalStock: summary.physicalStock + Number(row.quantity || 0),
        reserved: summary.reserved + Number(row.reservedQuantity || 0),
        available: summary.available + Number(row.availableQuantity || 0),
        valuation: summary.valuation + Number(row.valuation || 0),
    }), { physicalStock: 0, reserved: 0, available: 0, valuation: 0 });
    const activeStockLocation = activeLocationId === 'global' ? null : locations.find(location => location.id === activeLocationId);
    const activeStockLocationIds = activeStockLocation ? getLocationDescendantIds(activeStockLocation.id) : null;
    const stockRealRows = quants
        .filter(quant => Number(quant.quantity || 0) !== 0)
        .map(quant => {
            const { product, variant } = getVariantContext(quant.variant_id);
            const quantLocation = locations.find(item => item.id === quant.location_id);
            const reservedQuantity = quant.reserved_quantity != null
                ? Number(quant.reserved_quantity)
                : Number(variant?.reserved_quantity || 0);
            const availableQuantity = quant.available_quantity != null
                ? Number(quant.available_quantity)
                : Math.max(Number(quant.quantity || 0) - reservedQuantity, 0);
            return {
                ...quant,
                product,
                variant,
                location: quantLocation,
                locationName: quantLocation ? getFullLocationName(quantLocation) : 'Emplacement inconnu',
                locationQuality: quantLocation ? getLocationQuality(quantLocation) : null,
                reservedQuantity,
                availableQuantity,
                valuation: Number(quant.quantity || 0) * Number(variant?.cost_price || 0),
            };
        })
        .filter(row => row.location?.usage === 'internal')
        .filter(row => !activeStockLocationIds || activeStockLocationIds.includes(row.location_id))
        .filter(row => {
            if (!searchTerm) return true;
            const term = searchTerm.toLowerCase();
            return String(row.product?.name || '').toLowerCase().includes(term)
                || String(row.product?.reference_base || '').toLowerCase().includes(term)
                || String(row.variant?.reference || '').toLowerCase().includes(term)
                || String(row.locationName || '').toLowerCase().includes(term)
                || String(row.product?.supplier || '').toLowerCase().includes(term);
        })
        .sort((a, b) => `${a.locationName} ${a.product?.name || ''}`.localeCompare(`${b.locationName} ${b.product?.name || ''}`));
    const stockRealSummary = stockRealRows.reduce((summary, row) => ({
        physical: summary.physical + Number(row.quantity || 0),
        reserved: summary.reserved + Number(row.reservedQuantity || 0),
        available: summary.available + Number(row.availableQuantity || 0),
        valuation: summary.valuation + Number(row.valuation || 0),
        unclear: summary.unclear + (row.locationQuality && !row.locationQuality.exploitable ? 1 : 0),
    }), { physical: 0, reserved: 0, available: 0, valuation: 0, unclear: 0 });
    const stockRealHydrating = currentMenu === 'stock'
        && stockRealRows.length === 0
        && (loadingProducts || loadingLocations || loadingQuants || fetchingQuants);
    const locationTemplates = [
        { label: 'Magasin', name: 'Magasin principal', usage: 'internal', hint: 'Zone racine pour réception et stockage courant.' },
        { label: 'Zone', name: 'Zone ALU', usage: 'internal', hint: 'Famille matière ou zone physique de rangement.' },
        { label: 'Rack', name: 'Rack ALU A', usage: 'internal', hint: 'Travée, étagère ou support visible atelier.' },
        { label: 'Casier', name: 'Casier A1', usage: 'internal', hint: 'Position finale où l’opérateur prend la pièce.' },
        { label: 'Atelier', name: 'Zone préparation atelier', usage: 'production', hint: 'Zone de remise interne avant débit réel.' },
    ];
    const locationControlRows = physicalLocations
        .map(location => {
            const descendantIds = getLocationDescendantIds(location.id);
            const stockRows = quants.filter(quant => descendantIds.includes(quant.location_id) && Number(quant.quantity || 0) !== 0);
            const quality = getLocationQuality(location);
            const childrenCount = locations.filter(child => child.parent_id === location.id).length;
            const physicalQuantity = stockRows.reduce((sum, quant) => sum + Number(quant.quantity || 0), 0);
            const reservedQuantity = stockRows.reduce((sum, quant) => sum + Number(quant.reserved_quantity || 0), 0);
            const score = quality.exploitable ? 100 : Math.max(20, 80 - (quality.issues || []).length * 20 - (childrenCount === 0 ? 10 : 0));
            const priority = quality.exploitable
                ? (stockRows.length > 0 ? 'active' : 'ready')
                : (stockRows.length > 0 ? 'fix_with_stock' : 'fix_empty');
            return {
                location,
                quality,
                childrenCount,
                stockLineCount: stockRows.length,
                physicalQuantity,
                reservedQuantity,
                availableQuantity: Math.max(physicalQuantity - reservedQuantity, 0),
                score,
                priority,
            };
        })
        .sort((a, b) => {
            const priorityWeight = { fix_with_stock: 0, fix_empty: 1, active: 2, ready: 3 };
            return (priorityWeight[a.priority] ?? 9) - (priorityWeight[b.priority] ?? 9)
                || a.score - b.score
                || getFullLocationName(a.location).localeCompare(getFullLocationName(b.location), 'fr', { sensitivity: 'base' });
        });
    const locationPlanScore = physicalLocations.length
        ? Math.round((exploitableInternalLocations.length / physicalLocations.length) * 100)
        : 0;
    const criticalLocationRows = locationControlRows.filter(row => !row.quality.exploitable).slice(0, 6);
    const openLocationTemplateForm = (template) => {
        setLocationForm({ name: template.name, usage: template.usage, parent_id: '' });
        setShowLocationManagerModal(true);
        window.setTimeout(() => locationNameInputRef.current?.focus(), 80);
    };
    const locationFormIssues = getLocationNameIssues(locationForm.name);
    const transferSourceLocation = locations.find(location => String(location.id) === String(transferData.sourceLocId));
    const transferTargetLocation = locations.find(location => String(location.id) === String(transferData.targetLocId));
    const transferTargetQuality = transferTargetLocation ? getLocationQuality(transferTargetLocation) : null;
    const transferVariantContext = transferData.variant ? getVariantContext(transferData.variant.id) : { product: null, variant: null };
    const transferSourceQuant = quants.find(quant =>
        quant.variant_id === transferData.variant?.id
        && String(quant.location_id) === String(transferData.sourceLocId)
    );
    const transferSourceAvailable = Number(transferSourceQuant?.available_quantity ?? transferSourceQuant?.quantity ?? 0);
    const transferQuantityValid = Number(transferData.qty || 0) > 0 && Number(transferData.qty || 0) <= transferSourceAvailable;
    const transferBlocked = !transferData.variant || !transferData.sourceLocId || !transferData.targetLocId || !transferQuantityValid || !transferTargetQuality?.exploitable;
    const receptionTargetLocation = locations.find(location => String(location.id) === String(receptionData.targetLocId));
    const receptionTargetQuality = receptionTargetLocation ? getLocationQuality(receptionTargetLocation) : null;
    const receptionVariantContext = receptionData.variant ? getVariantContext(receptionData.variant.id) : { product: null, variant: null };
    const receptionQuantityValid = Number(receptionData.qty || 0) > 0;
    const receptionBlocked = !receptionData.variant || !receptionData.targetLocId || !receptionQuantityValid || !receptionTargetQuality?.exploitable;
    const stockNavGroups = [
        {
            label: 'Accueil',
            items: [
                { key: 'management-home', label: 'Parcours', Icon: LayoutGrid, tone: 'slate', onClick: () => setCurrentMenu('management-home') },
            ],
        },
        {
            label: 'Atelier',
            items: [
                ...(stockPermissions.reserveWorkshop || stockPermissions.consumeWorkshop ? [
                    { key: 'workshop', label: 'Débit atelier', Icon: ArrowRight, count: reservations.length, tone: 'amber', onClick: () => setCurrentMenu('workshop') },
                ] : []),
            ],
        },
        {
            label: 'Priorités',
            items: [
                { key: 'todo', label: 'À traiter', Icon: AlertTriangle, count: todoTotal, tone: 'slate', onClick: selectTodo },
                { key: 'risk', label: 'Stock à risque', Icon: AlertTriangle, count: riskTotal, tone: 'red', onClick: () => setCurrentMenu('risk') },
            ],
        },
        {
            label: 'Référentiel',
            items: [
                { key: 'catalog', label: 'Catalogue', Icon: Package, tone: 'blue', onClick: () => selectInventoryFocus('catalog') },
                { key: 'stock', label: 'Stock réel', Icon: MapPin, tone: 'emerald', onClick: () => selectInventoryFocus('stock') },
                { key: 'services', label: 'Prestations', Icon: FileEdit, tone: 'emerald', onClick: () => selectInventoryFocus('services') },
                { key: 'drafts', label: 'Brouillons', Icon: FileEdit, count: totalDraftCount, tone: 'amber', onClick: () => selectInventoryFocus('drafts') },
                { key: 'locations', label: 'Zones & emplacements', Icon: MapPin, tone: 'blue', onClick: () => setCurrentMenu('locations') },
            ],
        },
        {
            label: 'Flux & contrôle',
            items: [
                { key: 'audit', label: 'Mouvements', Icon: Layers, tone: 'blue', onClick: () => setCurrentMenu('audit') },
                { key: 'physical-inventory', label: 'Inventaire physique', Icon: ClipboardCheck, tone: 'blue', onClick: () => setCurrentMenu('physical-inventory') },
                { key: 'import-export', label: 'Import / Export', Icon: Download, tone: 'blue', onClick: () => setCurrentMenu('import-export') },
                ...(isAdmin ? [
                    { key: 'valuation', label: 'Valorisation', Icon: TrendingUp, tone: 'blue', onClick: () => setCurrentMenu('valuation') },
                ] : []),
            ],
        },
    ];
    const activeNavItem = stockNavGroups
        .flatMap(group => group.items.map(item => ({ ...item, group: group.label })))
        .find(item => item.key === currentMenu);
    const stockPageCopy = {
        'management-home': {
            title: 'Parcours stock',
            subtitle: 'Commencer par le flux atelier, puis ouvrir les outils seulement quand ils servent l’action.',
        },
        workshop: {
            title: 'Débit atelier',
            subtitle: 'Préparer, remettre et consommer la matière réellement utilisée en fabrication.',
        },
        todo: {
            title: 'À traiter',
            subtitle: 'Ruptures, brouillons, réservations et inventaires à arbitrer en priorité.',
        },
        risk: {
            title: 'Stock à risque',
            subtitle: 'Articles sous seuil ou critiques à sécuriser avant promesse client.',
        },
        catalog: {
            title: 'Catalogue articles',
            subtitle: 'Créer, qualifier et retrouver les références exploitables par l’atelier.',
        },
        stock: {
            title: 'Stock réel',
            subtitle: 'Contrôler les quantités disponibles par article, variante et emplacement physique.',
        },
        services: {
            title: 'Prestations',
            subtitle: 'Gérer les lignes de service hors stock physique.',
        },
        drafts: {
            title: 'Brouillons catalogue',
            subtitle: 'Compléter les références importées avant exploitation industrielle.',
        },
        locations: {
            title: 'Zones & emplacements',
            subtitle: 'Structurer magasin, zones, racks et casiers avant réception ou inventaire.',
        },
        audit: {
            title: 'Mouvements stock',
            subtitle: 'Auditer les entrées, sorties, transferts, débits atelier et ajustements.',
        },
        'physical-inventory': {
            title: 'Inventaire physique',
            subtitle: 'Compter une zone réelle, justifier les écarts puis valider les ajustements.',
        },
        'import-export': {
            title: 'Import / Export',
            subtitle: 'Importer les fichiers stock et exporter les états d’inventaire.',
        },
        valuation: {
            title: 'Valorisation stock',
            subtitle: 'Suivre la valeur du stock et les impacts financiers des écarts.',
        },
    };
    const editProductActivationIssues = editProductForm
        ? getCatalogActivationIssues({
            ...editProductForm,
            variants: editProductForm.variants_snapshot || [],
        })
        : [];
    const editProductTargetStatus = String(editProductForm?.catalog_status || '').toUpperCase();
    const editProductOriginalStatus = String(editProductForm?.original_catalog_status || editProductTargetStatus || 'DRAFT').toUpperCase();
    const editProductAllowedStatuses = editProductForm
        ? Array.from(new Set([
            editProductOriginalStatus,
            ...(CATALOG_STATUS_ACTIONS[editProductOriginalStatus] || []).map(action => action.status),
        ]))
        : [];
    const editProductStatusChanged = Boolean(editProductForm)
        && editProductTargetStatus !== editProductOriginalStatus;
    const editProductNeedsReason = editProductStatusChanged && ['BLOCKED', 'ARCHIVED'].includes(editProductTargetStatus);
    const editProductSaveBlocked = Boolean(editProductForm)
        && (
            (editProductStatusChanged && editProductTargetStatus === 'ACTIVE' && editProductActivationIssues.length > 0)
            || (editProductNeedsReason && !String(editProductForm.qualification_reason || '').trim())
        );
    const selectedProductActivationIssues = selectedProduct ? getCatalogActivationIssues(selectedProduct) : [];
    const compactCatalogMode = ['catalog', 'drafts'].includes(currentMenu);
    const currentStockPage = stockPageCopy[currentMenu] || { title: activeNavItem?.label || 'Gestion stock', subtitle: 'Gérer le catalogue, les emplacements, les mouvements et les inventaires.' };
    const HeaderIcon = isDashboardSurface ? Box : (activeNavItem?.Icon || Archive);
    const surfaceTitle = isDashboardSurface ? 'Pilotage stock' : currentStockPage.title;
    const surfaceSubtitle = isDashboardSurface
        ? 'Voir les priorités, alertes, réservations et inventaires à traiter.'
        : currentStockPage.subtitle;
    const showStockSearch = !isDashboardSurface && ['catalog', 'stock', 'services', 'drafts'].includes(currentMenu);
    const switchStockSurface = (targetSurface) => {
        if (targetSurface === surface) return;
        const targetView = targetSurface === 'dashboard' ? 'stock_dashboard' : 'stock';
        if (location.pathname === '/manager') {
            navigate(`/manager?view=${targetView}`);
            return;
        }
        navigate(targetSurface === 'dashboard' ? '/stock/dashboard' : '/stock');
    };
    const stockPrimaryAction = !isDashboardSurface ? ({
        'management-home': reservations.length > 0
            ? { label: 'Traiter le débit atelier', onClick: () => navigateStockMenu('workshop'), Icon: ArrowRight }
            : { label: 'Organiser les emplacements', onClick: () => navigateStockMenu('locations'), Icon: MapPin },
        workshop: (stockPermissions.reserveWorkshop || stockPermissions.consumeWorkshop)
            ? { label: 'Importer un débit', onClick: () => setShowWorkshopDebitModal(true), Icon: Download }
            : null,
        catalog: stockPermissions.qualifyCatalog
            ? { label: 'Nouvel article', onClick: () => openNewProductModal('stockable'), Icon: Plus }
            : null,
        stock: stockPermissions.receive
            ? { label: 'Entrée stock', onClick: openReceptionModal, Icon: Truck }
            : null,
        services: stockPermissions.qualifyCatalog
            ? { label: 'Nouvelle prestation', onClick: () => openNewProductModal('service'), Icon: Plus }
            : null,
        drafts: stockPermissions.qualifyCatalog
            ? { label: 'Importer brouillons', onClick: () => setShowImportModal(true), Icon: FileText }
            : null,
        locations: canManageLocations
            ? { label: 'Créer une zone', onClick: () => setAddingSubLocTo('root'), Icon: Plus }
            : null,
        audit: stockPermissions.receive
            ? { label: 'Entrée stock', onClick: openReceptionModal, Icon: Truck }
            : null,
        'import-export': { label: 'Importer un fichier', onClick: () => setShowImportModal(true), Icon: Download },
    })[currentMenu] : null;
    const PrimaryActionIcon = stockPrimaryAction?.Icon;

    return (
        <div className="w-full h-[calc(100vh-80px)] font-sans flex flex-col overflow-hidden bg-white border-y border-slate-200/80 animate-fade-in relative">
            <datalist id="stock-location-paths">
                {internalLocations.map(location => (
                    <option key={location.id} value={getFullLocationName(location)} />
                ))}
            </datalist>
            <div className={`${isDashboardSurface ? 'flex min-h-0 flex-1 flex-col' : 'shrink-0'} border-b border-slate-200 bg-white`}>
                <div className={`px-6 ${compactCatalogMode ? 'py-2' : 'py-4'}`}>
                    <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="min-w-0">
                            <h3 className="font-black flex items-center gap-3 tracking-tight text-xl text-slate-950">
                                <HeaderIcon className="text-blue-600 w-5 h-5" /> {surfaceTitle}
                            </h3>
                            <p className="text-sm font-bold text-slate-500 mt-0.5">
                                {surfaceSubtitle}
                            </p>
                            <div className="mt-2">
                                <button
                                    type="button"
                                    onClick={() => setStockGuidanceExpanded(prev => !prev)}
                                    className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-emerald-700 hover:bg-emerald-100"
                                >
                                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                                    Ontologie active · stock → atelier
                                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${stockGuidanceExpanded ? 'rotate-180' : ''}`} />
                                </button>
                                {stockGuidanceExpanded && (
                                    <OntologyGuidance
                                        ontology={ontologyQuery.data}
                                        title="Garde-fou stock / atelier"
                                        subtitle="Le stock réel est consommé uniquement après réservation, préparation atelier et lancement fabrication."
                                        entityCodes={['stock_item', 'stock_reservation', 'workshop_preparation', 'production_order', 'real_workshop_debit']}
                                        permissionEntities={['stock_reservation', 'workshop_preparation', 'real_workshop_debit']}
                                        eventCodes={['stock_reserved', 'workshop_prepared', 'stock_consumed']}
                                        compact
                                        className={`${compactCatalogMode ? 'hidden xl:block mt-2 max-w-3xl' : 'mt-2 max-w-4xl'}`}
                                    />
                                )}
                            </div>
                        </div>

                        <div className="flex flex-1 flex-wrap items-center justify-end gap-2 min-w-[280px]">
                            {stockPrimaryAction && (
                                <button
                                    type="button"
                                    onClick={stockPrimaryAction.onClick}
                                    className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-black text-white shadow-sm hover:bg-slate-800"
                                >
                                    {PrimaryActionIcon && <PrimaryActionIcon className="h-4 w-4" />}
                                    {stockPrimaryAction.label}
                                </button>
                            )}
                            <div className="flex items-center rounded-xl border border-slate-200 bg-slate-50 p-1">
                                <button
                                    type="button"
                                    onClick={() => switchStockSurface('dashboard')}
                                    className={`rounded-lg px-3 py-2 text-xs font-black transition-all ${isDashboardSurface ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:bg-white hover:text-slate-900'}`}
                                >
                                    Pilotage
                                </button>
                                <button
                                    type="button"
                                    onClick={() => switchStockSurface('management')}
                                    className={`rounded-lg px-3 py-2 text-xs font-black transition-all ${!isDashboardSurface ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-500 hover:bg-white hover:text-slate-900'}`}
                                >
                                    Gestion
                                </button>
                            </div>
                            <div className={`${showStockSearch ? 'relative' : 'hidden'} w-full max-w-lg`}>
                                <Search className="w-4 h-4 text-slate-400 absolute left-4 top-3.5" />
                                <input
                                    type="text"
                                    placeholder="Rechercher produit, référence, fournisseur..."
                                    value={searchTerm}
                                    onChange={(e) => {
                                        setSearchTerm(e.target.value);
                                        if (!inventoryPageMenus.includes(currentMenu)) {
                                            setCurrentMenu('catalog');
                                            setInventoryFocus('catalog');
                                            setShowDraftOnly(false);
                                        }
                                    }}
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl py-3 pl-11 pr-4 text-sm font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500/30 placeholder-slate-400"
                                />
                            </div>
                            {isInventoryPage && currentMenu !== 'catalog' && (
                                <div className="flex items-center bg-slate-50 rounded-xl p-1 border border-slate-200">
                                    <button
                                        onClick={() => setViewMode('list')}
                                        className={`px-3 py-2 rounded-lg flex items-center justify-center transition-all ${effectiveViewMode === 'list' ? 'bg-white shadow border border-slate-200 text-slate-800' : 'text-slate-400 hover:text-slate-600'}`}
                                        title="Vue liste"
                                    >
                                        <List className="w-4 h-4" />
                                    </button>
                                    <button
                                        onClick={() => setViewMode('kanban')}
                                        className={`px-3 py-2 rounded-lg flex items-center justify-center transition-all ${effectiveViewMode === 'kanban' ? 'bg-white shadow border border-slate-200 text-slate-800' : 'text-slate-400 hover:text-slate-600'}`}
                                        title="Vue cartes"
                                    >
                                        <LayoutGrid className="w-4 h-4" />
                                    </button>
                                </div>
                            )}
                            <button
                                onClick={() => queryClient.invalidateQueries()}
                                title="Actualiser"
                                className="px-3 py-2.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-all flex items-center justify-center gap-2 font-black text-sm border border-slate-200 bg-white"
                            >
                                <RefreshCw className="w-4 h-4" />
                                <span className="hidden xl:inline">Actualiser</span>
                            </button>
                        </div>
                    </div>
                </div>

                {isDashboardSurface && (
                    <StockPilotageDashboard
                        todoTotal={todoTotal}
                        riskTotal={riskTotal}
                        productsCount={products.length}
                        locationsCount={physicalLocations.length}
                        reservationsCount={reservations.length}
                        inventoryCount={openInventorySessions.length}
                        draftCount={totalDraftCount}
                        valuation={totalValuation}
                        canSeeValuation={isAdmin}
                        criticalNeeds={criticalPurchaseNeeds}
                        blockedNeeds={blockedPurchaseNeeds}
                        reservations={reservations}
                        openInventorySessions={openInventorySessions}
                        openPurchases={openPurchases}
                        catalogQualityStats={catalogQualityStats}
                        loadingRisks={loadingPurchaseNeeds}
                        onOpenManagement={() => switchStockSurface('management')}
                    />
                )}

                <div className={`${isDashboardSurface ? 'hidden' : ''} border-t border-slate-100 bg-slate-50/70 px-6 py-2`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-slate-500">
                        <span>
                            Vous êtes dans <span className="font-black text-slate-900">{activeNavItem?.label || 'Inventaire & Stock'}</span>
                            {activeNavItem?.group ? <span> · {activeNavItem.group}</span> : null}
                        </span>
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                            Lecture claire : prioriser → mouvementer → compter → auditer
                        </span>
                    </div>
                </div>

            </div>

            {/* MAIN CONTENT : GRID / AUDIT */}
            <div className={`${isDashboardSurface ? 'hidden' : ''} flex-1 flex flex-col bg-white relative min-h-0`}>

                {currentMenu === 'management-home' ? (
                    <div className="flex-1 overflow-y-auto bg-white p-4">
                        <StockManagementHome
                            productsCount={products.length}
                            stockCount={groupedData.length}
                            movementCount={transactions.length}
                            inventoryCount={openInventorySessions.length}
                            draftCount={totalDraftCount}
                            reservationsCount={reservations.length}
                            locationsCount={physicalLocations.length}
                            reservations={reservations}
                            workshopPreparations={workshopPreparations}
                            canUseWorkshop={stockPermissions.reserveWorkshop || stockPermissions.consumeWorkshop}
                            currentMenu={currentMenu}
                            onCatalog={() => selectInventoryFocus('catalog')}
                            onStock={() => selectInventoryFocus('stock')}
                            onWorkshop={() => setCurrentMenu('workshop')}
                            onMovements={() => setCurrentMenu('audit')}
                            onInventory={() => setCurrentMenu('physical-inventory')}
                            onLocations={() => setCurrentMenu('locations')}
                        />
                    </div>
                ) : currentMenu === 'stock' && (
                    <div className="px-6 py-3 bg-white border-b border-slate-200 shrink-0">
                        <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
                            <div>
                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Filtrer par emplacement</p>
                            </div>
                            <div className="flex items-center gap-2">
                                {canManageLocations && (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => setAddingSubLocTo('root')}
                                            className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-xs font-black inline-flex items-center gap-1"
                                            title="Créer rapidement une zone"
                                        >
                                            <Plus className="w-3.5 h-3.5" />
                                            Zone
                                        </button>
                                        <button
                                            onClick={() => setShowLocationManagerModal(true)}
                                            className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black inline-flex items-center gap-2"
                                        >
                                            <MapPin className="w-4 h-4" />
                                            Gérer les zones
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>

                        <div className="grid grid-cols-1 gap-2 md:grid-cols-3 xl:grid-cols-6">
                            <div
                                onClick={() => {
                                    setActiveLocationId('global');
                                    setInventoryFocus('stock');
                                    setShowDraftOnly(false);
                                    setSearchTerm('');
                                }}
                                className={`flex items-center gap-3 rounded-xl border p-3 cursor-pointer transition-all ${activeLocationId === 'global' ? 'bg-blue-50 border-blue-200 text-blue-700 shadow-sm' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`}
                            >
                                <MapPin className={`h-4 w-4 ${activeLocationId === 'global' ? 'text-blue-600' : 'text-slate-400'}`} />
                                <div className="min-w-0">
                                    <p className="truncate text-sm font-black tracking-wide">Vue globale</p>
                                    <p className="text-[10px] font-black uppercase tracking-widest opacity-60">
                                        {Number(groupedData.length || 0).toLocaleString('fr-FR')} fiche(s)
                                    </p>
                                </div>
                            </div>

                            {addingSubLocTo === 'root' && (
                                <div className="p-2 rounded-xl border border-blue-200 bg-blue-50">
                                    <input
                                        autoFocus
                                        value={newSubLocName}
                                        onChange={e=>setNewSubLocName(e.target.value)}
                                        onBlur={() => setAddingSubLocTo(null)}
                                        onKeyDown={e => {
                                            if (e.key === 'Escape') setAddingSubLocTo(null);
                                            if (e.key === 'Enter') handleAddSubLocation(e, 'root');
                                        }}
                                        className="w-full text-sm p-2 bg-white border border-blue-200 rounded-xl text-slate-900 placeholder-slate-400 outline-none focus:ring-2 focus:ring-blue-500/30 transition-all"
                                        placeholder="Nom Entrepôt + Entrée"
                                    />
                                </div>
                            )}

                            {internalRootLocations.slice(0, 10).map(rootLoc => {
                                const descendantIds = getLocationDescendantIds(rootLoc.id);
                                const stockLineCount = quants.filter(quant => descendantIds.includes(quant.location_id) && Number(quant.quantity || 0) !== 0).length;
                                const isActive = activeLocationId === rootLoc.id;
                                return (
                                    <button
                                        key={rootLoc.id}
                                        type="button"
                                        onClick={() => {
                                            setActiveLocationId(rootLoc.id);
                                            setInventoryFocus('stock');
                                            setShowDraftOnly(false);
                                            setSearchTerm('');
                                        }}
                                        className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-all ${isActive ? 'border-blue-200 bg-blue-50 text-blue-700 shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`}
                                    >
                                        <FolderOpen className={`h-4 w-4 shrink-0 ${isActive ? 'text-blue-600' : 'text-slate-400'}`} />
                                        <div className="min-w-0">
                                            <p className="truncate text-sm font-black">{rootLoc.name}</p>
                                            <p className="text-[10px] font-black uppercase tracking-widest opacity-60">
                                                {Number(stockLineCount || 0).toLocaleString('fr-FR')} ligne(s)
                                            </p>
                                        </div>
                                    </button>
                                );
                            })}
                            {internalRootLocations.length > 10 && (
                                <button
                                    type="button"
                                    onClick={() => setShowLocationManagerModal(true)}
                                    className="rounded-xl border border-slate-200 bg-white p-3 text-left text-sm font-black text-slate-500 hover:bg-slate-50"
                                >
                                    +{internalRootLocations.length - 10} autre(s) zone(s)
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {currentMenu === 'location-detail' && !selectedLocation ? (
                    <div className="flex-1 overflow-y-auto w-full bg-slate-50 p-6">
                        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
                            <p className="text-[10px] uppercase tracking-widest font-black text-amber-700">Fiche zone indisponible</p>
                            <h2 className="mt-2 text-2xl font-black text-amber-950">Cette zone n’est plus disponible dans le référentiel chargé.</h2>
                            <p className="mt-2 text-sm font-bold text-amber-800">
                                La liste a peut-être été rafraîchie ou l’emplacement a été renommé/supprimé. Revenez au plan des zones pour reprendre.
                            </p>
                            <button
                                type="button"
                                onClick={closeLocationDetail}
                                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-black text-white hover:bg-slate-800"
                            >
                                <ArrowLeft className="w-4 h-4" />
                                Retour zones
                            </button>
                        </div>
                    </div>
                ) : currentMenu === 'location-detail' && selectedLocation ? (
                    <div className="flex-1 overflow-y-auto w-full bg-slate-50">
                        <div className="w-full p-6 space-y-6">
                            <div className="border border-slate-200 bg-white overflow-hidden shadow-sm">
                                <div className="px-6 py-5 bg-slate-950 text-white flex flex-wrap items-start justify-between gap-4">
                                    <div className="min-w-0">
                                        <button
                                            type="button"
                                            onClick={closeLocationDetail}
                                            className="mb-4 inline-flex items-center gap-2 rounded-xl bg-white/10 hover:bg-white/15 px-3 py-2 text-xs font-black text-slate-200 transition-colors"
                                        >
                                            <ArrowLeft className="w-4 h-4" />
                                            Retour zones
                                        </button>
                                        <div className="flex flex-wrap items-center gap-2 mb-3">
                                            <span className="rounded-lg bg-white/10 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-blue-100">
                                                {locationUsageLabels[selectedLocation.usage] || selectedLocation.usage}
                                            </span>
                                            {selectedLocationQuality && (
                                                <span className={`rounded-lg px-3 py-1 text-[10px] font-black uppercase tracking-widest ${
                                                    selectedLocationQuality.exploitable
                                                        ? 'bg-emerald-500/20 text-emerald-100'
                                                        : 'bg-amber-500/20 text-amber-100'
                                                }`}>
                                                    {selectedLocationQuality.exploitable ? 'Exploitable atelier' : `À clarifier · ${selectedLocationQuality.role}`}
                                                </span>
                                            )}
                                            {selectedLocationChildren.length > 0 && (
                                                <span className="rounded-lg bg-white/10 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-slate-200">
                                                    {selectedLocationChildren.length} sous-zone(s)
                                                </span>
                                            )}
                                        </div>
                                        <h2 className="text-3xl font-black leading-tight truncate">{selectedLocation.name}</h2>
                                        <p className="mt-2 text-sm font-bold text-slate-300">{getFullLocationName(selectedLocation)}</p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setActiveLocationId(selectedLocation.id);
                                                setInventoryFocus('stock');
                                                setShowDraftOnly(false);
                                                setSearchTerm('');
                                                setCurrentMenu('stock');
                                            }}
                                            className="px-4 py-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-sm font-black inline-flex items-center gap-2"
                                        >
                                            <Box className="w-4 h-4" />
                                            Voir stock réel
                                        </button>
                                        {stockPermissions.receive && selectedLocation.usage === 'internal' && (
                                            <button
                                                type="button"
                                                onClick={() => openReceptionForLocation(selectedLocation)}
                                                className="px-4 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-sm font-black inline-flex items-center gap-2 shadow-sm"
                                            >
                                                <Truck className="w-4 h-4" />
                                                Entrée stock ici
                                            </button>
                                        )}
                                        {canManageLocations && (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => openSubLocationForm(selectedLocation)}
                                                    className="px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-black inline-flex items-center gap-2 shadow-sm"
                                                >
                                                    <Plus className="w-4 h-4" />
                                                    Sous-zone
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => startEditLocation(selectedLocation)}
                                                    className="px-4 py-3 rounded-xl bg-white text-slate-950 text-sm font-black inline-flex items-center gap-2 shadow-sm"
                                                >
                                                    <Edit3 className="w-4 h-4" />
                                                    Renommer
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </div>

                                <div className="p-6 space-y-6">
                                    {selectedLocationQuality && !selectedLocationQuality.exploitable && (
                                        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                                            <div className="flex flex-wrap items-start justify-between gap-3">
                                                <div>
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-amber-700">Qualité emplacement</p>
                                                    <h3 className="mt-1 text-base font-black text-amber-950">Cette zone n’est pas encore pleinement exploitable atelier</h3>
                                                    <div className="mt-2 flex flex-wrap gap-1.5">
                                                        {(selectedLocationQuality.issues || []).map(issue => (
                                                            <span key={issue} className="rounded-md bg-white px-2.5 py-1 text-[10px] font-black uppercase tracking-wide text-amber-700">
                                                                {issue}
                                                            </span>
                                                        ))}
                                                    </div>
                                                </div>
                                                <span className="rounded-xl bg-white px-3 py-2 text-xs font-black uppercase tracking-widest text-amber-700">
                                                    {selectedLocationQuality.role}
                                                </span>
                                            </div>
                                        </div>
                                    )}
                                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                                            <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Stock physique</p>
                                            <p className="mt-2 text-3xl font-black text-slate-950">{formatQty(selectedLocationSummary.physicalStock)}</p>
                                        </div>
                                        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 shadow-sm">
                                            <p className="text-[10px] uppercase tracking-widest font-black text-amber-700">Réservé</p>
                                            <p className="mt-2 text-3xl font-black text-amber-700">{formatQty(selectedLocationSummary.reserved)}</p>
                                        </div>
                                        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 shadow-sm">
                                            <p className="text-[10px] uppercase tracking-widest font-black text-emerald-700">Disponible</p>
                                            <p className="mt-2 text-3xl font-black text-emerald-700">{formatQty(selectedLocationSummary.available)}</p>
                                        </div>
                                        {isAdmin && (
                                            <div className="rounded-2xl border border-slate-200 bg-slate-950 p-4 shadow-sm text-white">
                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-300">Valorisation</p>
                                                <p className="mt-2 text-3xl font-black">{selectedLocationSummary.valuation.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}</p>
                                            </div>
                                        )}
                                    </div>

                                    <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-6">
                                        <div className="space-y-6 min-w-0">
                                            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                                                    <div>
                                                        <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Contenu stock</p>
                                                        <h3 className="text-lg font-black text-slate-950">Articles présents dans cette zone</h3>
                                                    </div>
                                                    <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-600">
                                                        {selectedLocationStockRows.length} référence(s)
                                                    </span>
                                                </div>
                                                {selectedLocationStockRows.length > 0 ? (
                                                    <div className="divide-y divide-slate-100">
                                                        {selectedLocationStockRows.map(row => (
                                                            <div key={`${row.variant_id}-${row.location_id}`} className="grid grid-cols-1 md:grid-cols-[1fr_150px_130px_120px] gap-3 px-5 py-4 items-center">
                                                                <div className="min-w-0">
                                                                    <button
                                                                        type="button"
                                                                        onClick={(event) => row.product && openProductDetail(event, row.product)}
                                                                        className="text-left font-black text-slate-900 hover:text-blue-700 transition-colors"
                                                                    >
                                                                        {row.product?.name || 'Produit inconnu'}
                                                                    </button>
                                                                    <p className="text-xs font-mono font-bold text-slate-400">{row.variant?.reference || `Variante #${row.variant_id}`}</p>
                                                                    <p className="text-[11px] font-bold text-slate-400">{row.locationName}</p>
                                                                </div>
                                                                <div>
                                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Physique</p>
                                                                    <p className="text-lg font-black text-slate-950">{formatQty(row.quantity)}</p>
                                                                </div>
                                                                <div>
                                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Disponible</p>
                                                                    <p className="text-lg font-black text-emerald-600">{formatQty(row.availableQuantity)}</p>
                                                                </div>
                                                                <div className="flex items-center justify-end gap-2">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => row.variant && handlePrintBarcode(row.variant.id)}
                                                                        className="p-2 rounded-xl border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
                                                                        title="Imprimer l'étiquette"
                                                                        disabled={!row.variant}
                                                                    >
                                                                        <Hash className="w-4 h-4" />
                                                                    </button>
                                                                    {stockPermissions.transfer && row.variant && selectedLocation.usage === 'internal' && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => openTransferModal(row.variant, row.location_id)}
                                                                            className="px-3 py-2 rounded-xl bg-slate-900 text-white text-xs font-black inline-flex items-center gap-1.5"
                                                                        >
                                                                            Transférer <ArrowRight className="w-3.5 h-3.5" />
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                ) : (
                                                    <div className="px-5 py-10 text-center">
                                                        <MapPin className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                                                        <p className="font-black text-slate-600">Aucun article stocké ici.</p>
                                                        <p className="text-sm font-bold text-slate-400 mt-1">Réceptionnez du stock ou transférez une référence vers cet emplacement.</p>
                                                    </div>
                                                )}
                                            </div>

                                            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                                                    <div>
                                                        <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Mouvements récents</p>
                                                        <h3 className="text-lg font-black text-slate-950">Entrées, sorties et transferts</h3>
                                                    </div>
                                                    <button type="button" onClick={() => setCurrentMenu('audit')} className="text-xs font-black text-blue-600 hover:text-blue-700">
                                                        Audit global
                                                    </button>
                                                </div>
                                                {selectedLocationMovements.length > 0 ? (
                                                    <div className="divide-y divide-slate-100">
                                                        {selectedLocationMovements.map(tx => {
                                                            const isIncoming = tx.location_dest_id && getLocationDescendantIds(selectedLocation.id).includes(tx.location_dest_id);
                                                            // Les emplacements virtuels (fournisseur/client) n'ont
                                                            // pas de nom côté backend : libellé lisible selon le sens.
                                                            const fromLabel = tx.location_from_name || (isIncoming ? 'Fournisseurs' : selectedLocation.name);
                                                            const toLabel = tx.location_to_name || (isIncoming ? selectedLocation.name : 'Clients');
                                                            return (
                                                                <div key={tx.id} className="grid grid-cols-1 md:grid-cols-[140px_1fr_90px] gap-3 px-5 py-4 items-center">
                                                                    <div>
                                                                        <p className="text-xs font-black text-slate-700">{new Date(tx.created_at).toLocaleDateString('fr-FR')}</p>
                                                                        <p className="text-[10px] font-mono text-slate-400">{new Date(tx.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</p>
                                                                    </div>
                                                                    <div className="min-w-0">
                                                                        <div className="flex flex-wrap items-center gap-2">
                                                                            <span className={`rounded-lg px-2 py-1 text-[10px] font-black uppercase ${isIncoming ? 'bg-emerald-50 text-emerald-700' : 'bg-orange-50 text-orange-700'}`}>
                                                                                {isIncoming ? 'Entrée zone' : 'Sortie zone'}
                                                                            </span>
                                                                            <span className="rounded-lg bg-slate-100 px-2 py-1 text-[10px] font-black uppercase text-slate-600">{tx.transaction_type || tx.movement_kind || 'Mouvement'}</span>
                                                                            <span className="truncate text-[11px] font-mono font-bold text-slate-400">{tx.reference}</span>
                                                                        </div>
                                                                        <p className="mt-1 text-xs font-bold text-slate-500 truncate">{tx.notes || `${fromLabel} -> ${toLabel}`}</p>
                                                                    </div>
                                                                    <p className={`text-right text-lg font-black ${isIncoming ? 'text-emerald-600' : 'text-orange-600'}`}>
                                                                        {isIncoming ? '+' : '-'}{formatQty(Math.abs(Number(tx.quantity_change || 0)))}
                                                                    </p>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                ) : (
                                                    <div className="px-5 py-8 text-center text-sm font-bold text-slate-400">
                                                        Aucun mouvement récent sur cette zone.
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        <div className="space-y-6">
                                            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                <div className="px-5 py-4 border-b border-slate-100">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Sous-zones</p>
                                                    <h3 className="text-lg font-black text-slate-950">Organisation interne</h3>
                                                </div>
                                                <div className="p-4 space-y-2 max-h-[320px] overflow-y-auto">
                                                    {selectedLocationChildren.length > 0 ? selectedLocationChildren.map(child => (
                                                        <button
                                                            key={child.id}
                                                            type="button"
                                                            onClick={(event) => openLocationDetail(event, child)}
                                                            className="w-full rounded-xl border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-200 p-3 text-left transition-colors"
                                                        >
                                                            <p className="font-black text-slate-900">{child.name}</p>
                                                            <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">{locationUsageLabels[child.usage] || child.usage}</p>
                                                        </button>
                                                    )) : (
                                                        <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm font-bold text-slate-400 text-center">Aucune sous-zone.</p>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                <div className="px-5 py-4 border-b border-slate-100">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Inventaires liés</p>
                                                    <h3 className="text-lg font-black text-slate-950">Contrôles physiques</h3>
                                                </div>
                                                <div className="p-4 space-y-2">
                                                    {selectedLocationInventorySessions.length > 0 ? selectedLocationInventorySessions.map(session => (
                                                        <button
                                                            key={session.id}
                                                            type="button"
                                                            onClick={() => setCurrentMenu('physical-inventory')}
                                                            className="w-full rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 p-3 text-left transition-colors"
                                                        >
                                                            <div className="flex items-center justify-between gap-2">
                                                                <p className="font-black text-slate-900">{session.name || session.reference}</p>
                                                                <span className="rounded-lg bg-white px-2 py-1 text-[10px] font-black uppercase text-slate-500 border border-slate-200">{session.status || '-'}</span>
                                                            </div>
                                                            <p className="text-[11px] font-bold text-slate-400 mt-1">{session.lines?.length || 0} ligne(s)</p>
                                                        </button>
                                                    )) : (
                                                        <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm font-bold text-slate-400 text-center">Aucune campagne liée.</p>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Actions utiles</p>
                                                <div className="mt-4 grid grid-cols-1 gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setActiveLocationId(selectedLocation.id);
                                                            setCurrentMenu('stock');
                                                            setInventoryFocus('stock');
                                                        }}
                                                        className="rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-4 py-3 text-sm font-black text-slate-700 inline-flex items-center justify-center gap-2"
                                                    >
                                                        <Box className="w-4 h-4" />
                                                        Voir comme filtre stock
                                                    </button>
                                                    {stockPermissions.validateInventory && selectedLocation.usage === 'internal' && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setCurrentMenu('physical-inventory')}
                                                            className="rounded-xl border border-blue-100 bg-blue-50 hover:bg-blue-100 px-4 py-3 text-sm font-black text-blue-700 inline-flex items-center justify-center gap-2"
                                                        >
                                                            <ClipboardCheck className="w-4 h-4" />
                                                            Lancer / ouvrir inventaire
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                ) : currentMenu === 'product-detail' && !selectedProduct ? (
                    <div className="flex-1 overflow-y-auto w-full bg-slate-50 p-6">
                        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
                            <p className="text-[10px] uppercase tracking-widest font-black text-amber-700">Fiche article indisponible</p>
                            <h2 className="mt-2 text-2xl font-black text-amber-950">Cet article n’est plus disponible dans le catalogue chargé.</h2>
                            <p className="mt-2 text-sm font-bold text-amber-800">
                                La liste a peut-être été rafraîchie ou le filtre courant ne contient plus cette référence. Revenez au catalogue pour reprendre.
                            </p>
                            <button
                                type="button"
                                onClick={closeProductDetail}
                                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-black text-white hover:bg-slate-800"
                            >
                                <ArrowLeft className="w-4 h-4" />
                                Retour catalogue
                            </button>
                        </div>
                    </div>
                ) : currentMenu === 'product-detail' && selectedProduct ? (
                    <div className="flex-1 overflow-y-auto w-full bg-slate-50">
                        <div className="w-full p-6 space-y-6">
                            <div className="border border-slate-200 bg-white overflow-hidden shadow-sm">
                                <div className="px-6 py-5 bg-slate-950 text-white flex flex-wrap items-start justify-between gap-4">
                                    <div className="min-w-0">
                                        <button
                                            type="button"
                                            onClick={closeProductDetail}
                                            className="mb-4 inline-flex items-center gap-2 rounded-xl bg-white/10 hover:bg-white/15 px-3 py-2 text-xs font-black text-slate-200 transition-colors"
                                        >
                                            <ArrowLeft className="w-4 h-4" />
                                            Retour inventaire
                                        </button>
                                        <div className="flex flex-wrap items-center gap-2 mb-3">
                                            <span className="rounded-lg bg-white/10 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-blue-100">
                                                {selectedProduct.product_type === 'service' ? 'Prestation' : 'Article stock'}
                                            </span>
                                            <span className={`rounded-lg border px-3 py-1 text-[10px] font-black uppercase tracking-widest ${CATALOG_STATUS_META[selectedProduct.catalog_status]?.className || CATALOG_STATUS_META.DRAFT.className}`}>
                                                {CATALOG_STATUS_META[selectedProduct.catalog_status]?.label || 'Brouillon'}
                                            </span>
                                        </div>
                                        <h2 className="text-3xl font-black leading-tight truncate">{selectedProduct.name}</h2>
                                        <p className="mt-2 text-sm font-bold text-slate-300">
                                            {selectedProduct.reference_base} · {selectedProduct.supplier || 'Fournisseur non renseigné'} · {selectedProduct.category || 'Catégorie non renseignée'} · {selectedProduct.material_type || 'Matière non renseignée'}
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {stockPermissions.qualifyCatalog && (CATALOG_STATUS_ACTIONS[selectedProduct.catalog_status || 'DRAFT'] || []).map(action => (
                                            <button
                                                key={action.status}
                                                type="button"
                                                onClick={() => changeCatalogStatus(selectedProduct, action)}
                                                className={`px-4 py-3 rounded-xl text-sm font-black ${
                                                    action.primary
                                                        ? 'bg-blue-600 hover:bg-blue-500 text-white'
                                                        : action.danger
                                                            ? 'bg-red-50 hover:bg-red-100 text-red-700'
                                                            : 'bg-white/10 hover:bg-white/15 text-white'
                                                }`}
                                            >
                                                {action.label}
                                            </button>
                                        ))}
                                        {selectedProduct.technical_doc_url && (
                                            <a
                                                href={selectedProduct.technical_doc_url}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="px-4 py-3 rounded-xl bg-white/10 hover:bg-white/15 text-white text-sm font-black inline-flex items-center gap-2"
                                            >
                                                <FileText className="w-4 h-4" />
                                                Fiche technique
                                            </a>
                                        )}
                                        {stockPermissions.qualifyCatalog && (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={(event) => openAddVariant(event, selectedProduct)}
                                                    className="px-4 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-sm font-black inline-flex items-center gap-2 shadow-sm"
                                                >
                                                    <Plus className="w-4 h-4" />
                                                    Variante
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={(event) => openEditProduct(event, selectedProduct)}
                                                    className="px-4 py-3 rounded-xl bg-white text-slate-950 text-sm font-black inline-flex items-center gap-2 shadow-sm"
                                                >
                                                    <Edit3 className="w-4 h-4" />
                                                    Modifier
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </div>

                                {selectedProductActivationIssues.length > 0 && selectedProduct.catalog_status !== 'ACTIVE' && (
                                    <div className="mx-6 mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                                        <div className="flex flex-wrap items-start justify-between gap-3">
                                            <div>
                                                <p className="text-[10px] font-black uppercase tracking-widest text-amber-700">Cycle de qualification contrôlé</p>
                                                <h3 className="mt-1 text-base font-black text-amber-950">Activation verrouillée tant que la fiche est incomplète</h3>
                                                <p className="mt-1 text-xs font-bold text-amber-700">
                                                    Complétez les points ci-dessous, puis activez la fiche avec un commentaire de qualification.
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={(event) => openGuidedProductQualification(event, selectedProduct)}
                                                className="rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-black text-white hover:bg-amber-500"
                                            >
                                                Qualifier maintenant
                                            </button>
                                        </div>
                                        <div className="mt-3 flex flex-wrap gap-1.5">
                                            {selectedProductActivationIssues.map(issue => (
                                                <span key={issue} className="rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-[10px] font-black uppercase tracking-wide text-amber-700">
                                                    {issue}
                                                </span>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {activeSupplierFixContext && (
                                    <div className="mx-6 mt-6 rounded-2xl border border-red-200 bg-red-50 p-4">
                                        <div className="flex flex-wrap items-start justify-between gap-4">
                                            <div className="max-w-3xl">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-red-700">Réapprovisionnement bloqué</p>
                                                <h3 className="mt-1 text-base font-black text-red-950">Fournisseur à créer, rapprocher ou corriger avant demande d’achat</h3>
                                                <p className="mt-1 text-xs font-bold text-red-700">
                                                    {activeSupplierFixContext.reference || selectedProduct.reference_base} · besoin net {formatQty(activeSupplierFixContext.netNeedQuantity)} · suggéré {formatQty(activeSupplierFixContext.suggestedQuantity)}
                                                </p>
                                                <p className="mt-2 text-sm font-bold text-red-800">
                                                    {activeSupplierFixContext.blockedReason}
                                                </p>
                                                <div className="mt-3 flex flex-wrap gap-1.5">
                                                    <span className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[10px] font-black uppercase tracking-wide text-red-700">
                                                        détecté : {activeSupplierFixContext.suggestedSupplier || 'à renseigner'}
                                                    </span>
                                                    <span className={`rounded-lg border px-2.5 py-1 text-[10px] font-black uppercase tracking-wide ${
                                                        selectedProductSupplierInDirectory
                                                            ? 'border-emerald-200 bg-white text-emerald-700'
                                                            : 'border-red-200 bg-white text-red-700'
                                                    }`}>
                                                        {selectedProductSupplierInDirectory ? 'fournisseur lié' : 'absent du référentiel'}
                                                    </span>
                                                </div>
                                            </div>
                                            <div className="flex flex-wrap gap-2">
                                                {stockPermissions.qualifyCatalog && (
                                                    <button
                                                        type="button"
                                                        onClick={() => openSupplierResolutionAssistant(selectedProduct, activeSupplierFixContext)}
                                                        className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-black text-white hover:bg-red-500"
                                                    >
                                                        Assistant fournisseur
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={goToPurchases}
                                                    className="rounded-xl border border-red-200 bg-white px-4 py-2.5 text-sm font-black text-red-700 hover:bg-red-100"
                                                >
                                                    Ouvrir achats
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                <div className="p-6 grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-6">
                                    <div className="space-y-4">
                                        <div className="rounded-2xl border border-slate-200 bg-white p-4">
                                            <div className="aspect-square rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-center overflow-hidden">
                                                {selectedProduct.image_url ? (
                                                    <img src={selectedProduct.image_url} alt={selectedProduct.name} className="w-full h-full object-cover" />
                                                ) : (
                                                    <Image className="w-12 h-12 text-slate-300" />
                                                )}
                                            </div>
                                        </div>
                                        <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
	                                            <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Repères</p>
                                            <div>
                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Unité</p>
                                                <p className="font-black text-slate-900">{selectedProduct.unit || 'pce'}</p>
                                            </div>
                                            <div>
                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Gammes compatibles</p>
                                                <p className="text-sm font-bold text-slate-600">{selectedProduct.compatible_series || 'Non renseigné'}</p>
                                            </div>
	                                            <div>
	                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Déclinaisons</p>
	                                                <p className="font-black text-slate-900">{selectedProduct.variants?.length || 0}</p>
	                                            </div>
	                                        </div>
                                            <div className="rounded-2xl border border-slate-200 bg-white p-4">
                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Actions utiles</p>
                                                <div className="mt-4 grid grid-cols-1 gap-2">
                                                    {stockPermissions.receive && selectedProduct.variants?.[0] && (
                                                        <button
                                                            type="button"
                                                            onClick={() => openReceptionForVariant(selectedProduct.variants[0])}
                                                            className="rounded-xl border border-emerald-100 bg-emerald-50 hover:bg-emerald-100 px-4 py-3 text-sm font-black text-emerald-700 inline-flex items-center justify-center gap-2"
                                                        >
                                                            <Truck className="w-4 h-4" />
                                                            Entrée stock
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => setCurrentMenu('audit')}
                                                        className="rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-4 py-3 text-sm font-black text-slate-700 inline-flex items-center justify-center gap-2"
                                                    >
                                                        <Layers className="w-4 h-4" />
                                                        Voir mouvements
                                                    </button>
                                                    {stockPermissions.qualifyCatalog && (
                                                        <button
                                                            type="button"
                                                            onClick={(event) => openEditProduct(event, selectedProduct)}
                                                            className="rounded-xl border border-blue-100 bg-blue-50 hover:bg-blue-100 px-4 py-3 text-sm font-black text-blue-700 inline-flex items-center justify-center gap-2"
                                                        >
                                                            <Edit3 className="w-4 h-4" />
                                                            Modifier la fiche
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
	                                    </div>

                                    <div className="space-y-6 min-w-0">
                                        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Stock physique</p>
                                                <p className="mt-2 text-3xl font-black text-slate-950">{formatQty(selectedProductSummary.physicalStock)}</p>
                                            </div>
                                            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 shadow-sm">
                                                <p className="text-[10px] uppercase tracking-widest font-black text-amber-700">Réservé</p>
                                                <p className="mt-2 text-3xl font-black text-amber-700">{formatQty(selectedProductSummary.reserved)}</p>
                                            </div>
                                            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 shadow-sm">
                                                <p className="text-[10px] uppercase tracking-widest font-black text-emerald-700">Disponible</p>
                                                <p className="mt-2 text-3xl font-black text-emerald-700">{formatQty(selectedProductSummary.available)}</p>
                                            </div>
                                            {isAdmin && (
                                                <div className="rounded-2xl border border-slate-200 bg-slate-950 p-4 shadow-sm text-white">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-300">Valorisation</p>
                                                    <p className="mt-2 text-3xl font-black">{selectedProductSummary.valuation.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}</p>
                                                </div>
                                            )}
                                        </div>

                                        <div className="rounded-2xl border border-blue-100 bg-blue-50/70 p-5">
                                            <div className="flex flex-wrap items-start justify-between gap-4">
                                                <div>
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-blue-700">Zonage article</p>
                                                    <h3 className="mt-1 text-lg font-black text-slate-950">Où ranger et où prendre cet article ?</h3>
                                                    <p className="mt-1 text-sm font-bold text-slate-600">
                                                        Le réel vient des mouvements stock. Le repère cible se configure sur les variantes.
                                                    </p>
                                                </div>
                                                <div className="flex flex-wrap gap-2">
                                                    {stockPermissions.qualifyCatalog && selectedProduct.variants?.[0] && (
                                                        <button
                                                            type="button"
                                                            onClick={(event) => openEditVariant(event, selectedProduct.variants[0])}
                                                            className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-black text-white hover:bg-blue-500"
                                                        >
                                                            Configurer zonage
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => setCurrentMenu('locations')}
                                                        className="rounded-xl border border-blue-200 bg-white px-4 py-2.5 text-sm font-black text-blue-700 hover:bg-blue-50"
                                                    >
                                                        Gérer le plan
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
                                                <div className="rounded-2xl border border-white bg-white p-4">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Emplacements réels</p>
                                                    <p className="mt-2 text-3xl font-black text-slate-950">{selectedProductZoning.realLocationCount}</p>
                                                    <p className="text-xs font-bold text-slate-500">zone(s) contenant du stock</p>
                                                </div>
                                                <div className="rounded-2xl border border-white bg-white p-4">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Exploitables atelier</p>
                                                    <p className="mt-2 text-3xl font-black text-emerald-700">{selectedProductZoning.exploitableCount}</p>
                                                    <p className="text-xs font-bold text-slate-500">rack, casier ou zone atelier</p>
                                                </div>
                                                <div className={`rounded-2xl border p-4 ${selectedProductZoning.hasConfiguredTarget ? 'border-blue-100 bg-white' : 'border-amber-200 bg-amber-50'}`}>
                                                    <p className={`text-[10px] uppercase tracking-widest font-black ${selectedProductZoning.hasConfiguredTarget ? 'text-blue-700' : 'text-amber-700'}`}>Cible fiche</p>
                                                    <p className="mt-2 text-sm font-black text-slate-950 break-words">
                                                        {selectedProductZoning.indicativeLocations[0] || 'À configurer'}
                                                    </p>
                                                    <p className="mt-1 text-xs font-bold text-slate-500">
                                                        {selectedProductZoning.indicativeLocations.length > 1
                                                            ? `${selectedProductZoning.indicativeLocations.length} repères selon variante`
                                                            : 'emplacement cible indicatif'}
                                                    </p>
                                                </div>
                                            </div>
                                            {selectedProductHasUnclearLocation && (
                                                <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-4">
                                                    <div className="flex flex-wrap items-start justify-between gap-3">
                                                        <div>
                                                            <p className="text-[10px] uppercase tracking-widest font-black text-red-700">Emplacement à fiabiliser</p>
                                                            <p className="mt-1 text-sm font-black text-red-950">
                                                                Du stock existe, mais aucun rack/casier exploitable atelier n’est clairement identifié.
                                                            </p>
                                                            <p className="mt-1 text-xs font-bold text-red-700">
                                                                Rattachez l’article à un emplacement précis pour éviter les erreurs de préparation.
                                                            </p>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() => setCurrentMenu('locations')}
                                                            className="rounded-xl bg-white px-3 py-2 text-xs font-black uppercase tracking-widest text-red-700 hover:bg-red-100"
                                                        >
                                                            Corriger
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                            {selectedProductPrimaryLocations.length > 0 ? (
                                                <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
                                                    {selectedProductPrimaryLocations.map((row, index) => (
                                                        <button
                                                            key={`${row.variant_id}-${row.location_id}-primary`}
                                                            type="button"
                                                            onClick={(event) => openLocationDetail(event, row.location)}
                                                            className="rounded-2xl border border-white bg-white p-4 text-left shadow-sm hover:border-blue-200 hover:bg-blue-50"
                                                        >
                                                            <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">
                                                                {index === 0 ? 'Emplacement principal' : 'Autre emplacement'}
                                                            </p>
                                                            <p className="mt-1 font-black text-slate-950">{row.locationName}</p>
                                                            <div className="mt-2 flex flex-wrap gap-1.5">
                                                                <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-slate-600">{row.variant?.reference || 'Référence inconnue'}</span>
                                                                <span className={`rounded-md px-2 py-1 text-[10px] font-black uppercase tracking-wide ${
                                                                    getLocationQuality(row.location).exploitable
                                                                        ? 'bg-emerald-50 text-emerald-700'
                                                                        : 'bg-amber-50 text-amber-700'
                                                                }`}>
                                                                    {getLocationQuality(row.location).exploitable ? 'Exploitable atelier' : getLocationQuality(row.location).role}
                                                                </span>
                                                            </div>
                                                            <div className="mt-3 flex items-end justify-between gap-3">
                                                                <p className="text-2xl font-black text-blue-700">{formatQty(row.quantity)}</p>
                                                                <span className="text-[10px] font-black uppercase tracking-widest text-blue-600">
                                                                    Voir zone
                                                                </span>
                                                            </div>
                                                        </button>
                                                    ))}
                                                </div>
                                            ) : (
                                                <div className="mt-4 rounded-2xl border border-dashed border-blue-200 bg-white p-4 text-sm font-bold text-blue-700">
                                                    Aucun emplacement physique alimenté. Réceptionnez l’article dans une zone réelle ou rattachez-le lors du prochain comptage.
                                                </div>
                                            )}
                                        </div>

                                        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                            <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                                                <div>
	                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Contenu stock</p>
                                                    <h3 className="text-lg font-black text-slate-950">Où se trouve cet article ?</h3>
                                                </div>
                                                {stockPermissions.receive && selectedProduct.variants?.[0] && (
                                                    <button
                                                        type="button"
                                                        onClick={() => openReceptionForVariant(selectedProduct.variants[0])}
                                                        className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-black inline-flex items-center gap-2"
                                                    >
                                                        <Truck className="w-4 h-4" />
                                                        Entrée stock
                                                    </button>
                                                )}
                                            </div>
                                            {selectedProductLocationRows.length > 0 ? (
                                                <div className="divide-y divide-slate-100">
                                                    {selectedProductLocationRows.map(row => {
                                                        const reservedQuantity = Number(row.variant?.reserved_quantity || 0);
                                                        const availableQuantity = Number(row.variant?.available_quantity ?? Math.max(Number(row.quantity || 0) - reservedQuantity, 0));
                                                        return (
                                                            <div key={`${row.variant_id}-${row.location_id}`} className="grid grid-cols-1 md:grid-cols-[1fr_150px_130px_140px_120px] gap-3 px-5 py-4 items-center">
                                                                <div className="min-w-0">
                                                                    <p className="font-black text-slate-900 truncate">{row.locationName}</p>
                                                                    <p className="text-[10px] uppercase tracking-widest font-black text-blue-500">Chemin atelier complet</p>
                                                                    <p className="text-xs font-bold text-slate-400">{row.variant?.reference || 'Référence inconnue'}</p>
                                                                </div>
                                                                <div>
                                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Physique</p>
                                                                    <p className="text-lg font-black text-slate-950">{formatQty(row.quantity)}</p>
                                                                </div>
                                                                <div>
                                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Réservé</p>
                                                                    <p className="text-lg font-black text-amber-600">{formatQty(reservedQuantity)}</p>
                                                                </div>
                                                                <div>
                                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Disponible global</p>
                                                                    <p className="text-lg font-black text-emerald-600">{formatQty(availableQuantity)}</p>
                                                                </div>
                                                                <div className="flex items-center justify-end gap-2">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handlePrintBarcode(row.variant.id)}
                                                                        className="p-2 rounded-xl border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50"
                                                                        title="Imprimer l'étiquette"
                                                                    >
                                                                        <Hash className="w-4 h-4" />
                                                                    </button>
                                                                    {stockPermissions.transfer && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => openTransferModal(row.variant, row.location_id)}
                                                                            className="px-3 py-2 rounded-xl bg-slate-900 text-white text-xs font-black inline-flex items-center gap-1.5"
                                                                        >
                                                                            Transférer <ArrowRight className="w-3.5 h-3.5" />
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            ) : (
                                                <div className="px-5 py-8 text-center text-sm font-bold text-slate-400">
                                                    Aucun stock physique trouvé sur les emplacements internes.
                                                </div>
                                            )}
                                        </div>

                                        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                                            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                <div className="px-5 py-4 border-b border-slate-100">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Déclinaisons</p>
                                                    <h3 className="text-lg font-black text-slate-950">Références exploitables</h3>
                                                </div>
                                                <div className="divide-y divide-slate-100">
                                                    {(selectedProduct.variants || []).map(variant => {
                                                        const stock = getInternalStockForVariant(variant.id);
                                                        const reservedQuantity = Number(variant.reserved_quantity || 0);
                                                        const availableQuantity = Number(variant.available_quantity ?? Math.max(stock - reservedQuantity, 0));
                                                        return (
                                                            <div key={variant.id} className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                                                                <div>
                                                                    <p className="font-black text-slate-900">{variant.color || 'Standard'}</p>
                                                                    <p className="text-xs font-mono font-bold text-slate-400">{variant.reference}</p>
                                                                    {variant.supplier_reference && <p className="text-[11px] font-bold text-slate-400">Fournisseur : {variant.supplier_reference}</p>}
                                                                    <div className="mt-2 flex flex-wrap gap-1.5">
                                                                        {variant.finish && <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black text-slate-600">Finition {variant.finish}</span>}
                                                                        {variant.length_per_unit && <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black text-slate-600">{variant.length_per_unit} m</span>}
                                                                        {variant.conditioning && <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black text-slate-600">{variant.conditioning}</span>}
                                                                        {variant.units_per_package && <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black text-slate-600">{variant.units_per_package} / conditionnement</span>}
                                                                    </div>
                                                                </div>
                                                                <div className="flex items-center gap-2">
                                                                    <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-600">Stock {formatQty(stock)}</span>
                                                                    <span className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-black text-amber-700">Rés. {formatQty(reservedQuantity)}</span>
                                                                    <span className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-black text-emerald-700">Disp. {formatQty(availableQuantity)}</span>
                                                                    {stockPermissions.qualifyCatalog && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={(event) => openEditVariant(event, variant)}
                                                                            className="p-2 rounded-xl border border-slate-200 text-slate-500 hover:text-blue-600 hover:bg-blue-50"
                                                                            title="Modifier la variante"
                                                                        >
                                                                            <FileEdit className="w-4 h-4" />
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </div>

                                            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                <div className="px-5 py-4 border-b border-slate-100">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Réservations actives</p>
                                                    <h3 className="text-lg font-black text-slate-950">Stock bloqué</h3>
                                                </div>
                                                {selectedProductReservations.length > 0 ? (
                                                    <div className="divide-y divide-slate-100">
                                                        {selectedProductReservations.map(reservation => (
                                                            <div key={reservation.id || reservation.reference} className="px-5 py-4">
                                                                <div className="flex items-center justify-between gap-3">
                                                                    <p className="font-black text-slate-900">{reservation.reference || reservation.reservation_ref || `Réservation #${reservation.id}`}</p>
                                                                    <span className="rounded-lg bg-amber-50 text-amber-700 border border-amber-200 px-2 py-1 text-[10px] font-black uppercase">{reservation.status || 'active'}</span>
                                                                </div>
                                                                <p className="mt-1 text-xs font-bold text-slate-500">{reservation.source_label || reservation.sale_reference || reservation.order_reference || 'Document lié non renseigné'}</p>
                                                            </div>
                                                        ))}
                                                    </div>
                                                ) : (
                                                    <div className="px-5 py-8 text-center text-sm font-bold text-slate-400">
                                                        Aucune réservation active connue pour cet article.
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                                                <div>
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Traçabilité</p>
                                                    <h3 className="text-lg font-black text-slate-950">Derniers mouvements</h3>
                                                </div>
                                                <button type="button" onClick={() => setCurrentMenu('audit')} className="text-xs font-black text-blue-600 hover:text-blue-700">
                                                    Voir tous les mouvements
                                                </button>
                                            </div>
                                            {selectedProductMovements.length > 0 ? (
                                                <div className="divide-y divide-slate-100">
                                                    {selectedProductMovements.map(tx => {
                                                        const isNegative = Number(tx.quantity_change || 0) < 0 || tx.movement_kind === 'workshop_debit';
                                                        return (
                                                            <div key={tx.id} className="grid grid-cols-1 md:grid-cols-[140px_1fr_100px] gap-3 px-5 py-4 items-center">
                                                                <div>
                                                                    <p className="text-xs font-black text-slate-700">{new Date(tx.created_at).toLocaleDateString('fr-FR')}</p>
                                                                    <p className="text-[10px] font-mono text-slate-400">{new Date(tx.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</p>
                                                                </div>
                                                                <div className="min-w-0">
                                                                    <div className="flex flex-wrap items-center gap-2">
                                                                        <span className="rounded-lg bg-slate-100 px-2 py-1 text-[10px] font-black uppercase text-slate-600">{tx.transaction_type || tx.movement_kind || 'Mouvement'}</span>
                                                                        <span className="truncate text-[11px] font-mono font-bold text-slate-400">{tx.reference}</span>
                                                                    </div>
                                                                    <p className="mt-1 text-xs font-bold text-slate-500 truncate">{tx.notes || `${tx.location_from_name || 'Origine'} -> ${tx.location_to_name || 'Destination'}`}</p>
                                                                </div>
                                                                <p className={`text-right text-lg font-black ${isNegative ? 'text-orange-600' : 'text-emerald-600'}`}>
                                                                    {isNegative ? '' : '+'}{formatQty(tx.quantity_change)}
                                                                </p>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            ) : (
                                                <div className="px-5 py-8 text-center text-sm font-bold text-slate-400">
                                                    Aucun mouvement enregistré pour cet article.
                                                </div>
                                            )}
                                        </div>

                                        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                                            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                <div className="px-5 py-4 border-b border-slate-100">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Achats & fournisseur</p>
                                                    <div className="mt-1 flex flex-wrap items-center gap-2">
                                                        <h3 className="text-lg font-black text-slate-950">{selectedProduct.supplier || 'Fournisseur à renseigner'}</h3>
                                                        <span className={`rounded-lg border px-2.5 py-1 text-[10px] font-black uppercase tracking-wide ${
                                                            selectedProductSupplierInDirectory
                                                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                                : 'border-red-200 bg-red-50 text-red-700'
                                                        }`}>
                                                            {selectedProductSupplierInDirectory ? 'lié au référentiel' : 'à créer / rapprocher'}
                                                        </span>
                                                    </div>
                                                </div>
                                                <div className="p-5 space-y-3">
                                                    {!selectedProductSupplierInDirectory && (
                                                        <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                                                            <p className="text-sm font-black text-red-800">Demande d’achat bloquée tant que le fournisseur n’est pas clair.</p>
                                                            <p className="mt-1 text-xs font-bold text-red-700">
                                                                Renseignez un fournisseur existant ou créez-le dans le référentiel achats, puis relancez Stock à risque.
                                                            </p>
                                                            <div className="mt-3 flex flex-wrap gap-2">
                                                                {stockPermissions.qualifyCatalog && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => openSupplierResolutionAssistant(selectedProduct, activeSupplierFixContext)}
                                                                        className="rounded-xl bg-red-600 px-3 py-2 text-xs font-black text-white hover:bg-red-500"
                                                                    >
                                                                        Assistant fournisseur
                                                                    </button>
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    onClick={goToPurchases}
                                                                    className="rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-black text-red-700 hover:bg-red-100"
                                                                >
                                                                    Ouvrir référentiel achats
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}
                                                    <div className="flex items-center justify-between gap-3">
                                                        <span className="text-sm font-bold text-slate-500">Commandes liées</span>
                                                        <span className="text-xl font-black text-slate-950">{selectedProductPurchases.length}</span>
                                                    </div>
                                                    {selectedProductPurchases.slice(0, 4).map(purchase => (
                                                        <div key={purchase.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center justify-between gap-3">
                                                            <div>
                                                                <p className="text-sm font-black text-slate-900">{purchase.reference || `Commande #${purchase.id}`}</p>
                                                                <p className="text-xs font-bold text-slate-400">{purchase.supplier_name || selectedProduct.supplier}</p>
                                                            </div>
                                                            <span className="rounded-lg bg-white border border-slate-200 px-2 py-1 text-[10px] font-black uppercase text-slate-600">{purchase.status || 'ouverte'}</span>
                                                        </div>
                                                    ))}
                                                    {selectedProductPurchases.length === 0 && (
                                                        <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm font-bold text-slate-400 text-center">Aucune commande fournisseur liée.</p>
                                                    )}
                                                </div>
                                            </div>

                                            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                <div className="px-5 py-4 border-b border-slate-100">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Documents</p>
                                                    <h3 className="text-lg font-black text-slate-950">Dossier technique</h3>
                                                </div>
                                                <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                    {selectedProduct.technical_doc_url ? (
                                                        <a href={selectedProduct.technical_doc_url} target="_blank" rel="noreferrer" className="rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm font-black text-blue-700 inline-flex items-center gap-2">
                                                            <FileText className="w-4 h-4" /> Fiche technique
                                                        </a>
                                                    ) : (
                                                        <div className="rounded-xl border border-dashed border-slate-200 p-4 text-sm font-bold text-slate-400">Fiche technique absente</div>
                                                    )}
                                                    {selectedProduct.image_url ? (
                                                        <a href={selectedProduct.image_url} target="_blank" rel="noreferrer" className="rounded-xl border border-violet-100 bg-violet-50 p-4 text-sm font-black text-violet-700 inline-flex items-center gap-2">
                                                            <Image className="w-4 h-4" /> Image produit
                                                        </a>
                                                    ) : (
                                                        <div className="rounded-xl border border-dashed border-slate-200 p-4 text-sm font-bold text-slate-400">Image produit absente</div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                            <div className="px-5 py-4 border-b border-slate-100">
                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Gouvernance catalogue</p>
                                                <h3 className="text-lg font-black text-slate-950">Historique des modifications</h3>
                                            </div>
                                            {productHistory.length > 0 ? (
                                                <div className="divide-y divide-slate-100">
                                                    {productHistory.map(entry => (
                                                        <div key={entry.id} className="grid grid-cols-1 md:grid-cols-[160px_1fr_180px] gap-3 px-5 py-4">
                                                            <div>
                                                                <p className="text-xs font-black text-slate-700">{new Date(entry.created_at).toLocaleDateString('fr-FR')}</p>
                                                                <p className="text-[10px] font-mono text-slate-400">{new Date(entry.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</p>
                                                            </div>
                                                            <div>
                                                                <p className="text-sm font-black text-slate-900">{entry.action?.replaceAll('_', ' ')}</p>
                                                                <p className="mt-1 text-xs font-bold text-slate-500">
                                                                    {entry.reason || Object.keys(entry.changes || {}).join(', ') || 'Modification enregistrée'}
                                                                </p>
                                                            </div>
                                                            <p className="text-xs font-black text-slate-500 md:text-right">{entry.author || 'Système'}</p>
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                <div className="px-5 py-8 text-center text-sm font-bold text-slate-400">Aucune modification auditée pour le moment.</div>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                ) : currentMenu === 'todo' ? (
                    <div className="flex-1 overflow-y-auto w-full relative p-6 bg-slate-50">
                        <StockTodoView
                            userRole={user?.role}
                            isManager={isManager}
                            isAdmin={isAdmin}
                            permissions={stockPermissions}
                            roleFilter={todoRoleFilter}
                            setRoleFilter={setTodoRoleFilter}
                            counts={todoCounts}
                            lowStockVariants={lowStockVariants}
                            draftProducts={draftProducts}
                            reservations={reservations}
                            openInventorySessions={openInventorySessions}
                            openPurchases={openPurchases}
                            recentManualAdjustments={recentManualAdjustments}
                            actions={todoActions}
                            reservationActionId={reservationActionId}
                        />
                    </div>
                ) : currentMenu === 'risk' ? (
                    <div className="flex-1 overflow-y-auto w-full relative p-6 bg-slate-50">
                        <StockRiskView
                            loading={loadingPurchaseNeeds}
                            needs={purchaseNeeds}
                            summary={purchaseRiskSummary}
                            criticalNeeds={criticalPurchaseNeeds}
                            blockedNeeds={blockedPurchaseNeeds}
                            coveredNeeds={coveredPurchaseNeeds}
                            longLeadTimeNeeds={longLeadTimeNeeds}
                            replenishmentNeeds={replenishmentNeeds}
                            onOpenPurchases={goToPurchases}
                            canCreatePurchaseRequest={stockPermissions.requestPurchases}
                            riskActionVariantId={riskActionVariantId}
                            onCreatePurchaseRequest={createPurchaseRequestFromRisk}
                            onCreateGroupedPurchaseRequests={createGroupedPurchaseRequestsFromRisk}
                            groupPurchaseRequestSaving={groupPurchaseRequestSaving}
                            onResolveBlockedNeed={openSupplierFixFromRisk}
                            onOpenProduct={(productId) => {
                                const product = products.find(item => item.id === productId);
                                if (product) openProductDetail(null, product);
                            }}
                        />
                    </div>
                ) : currentMenu === 'workshop' ? (
                    <div className="flex-1 overflow-y-auto w-full relative bg-slate-50">
                        <div className="w-full p-6 space-y-6">
                            <div className="border border-amber-200 bg-white overflow-hidden shadow-sm">
                                <div className="px-6 py-6 bg-gradient-to-r from-amber-50 via-orange-50 to-white border-b border-amber-100 flex flex-wrap items-start justify-between gap-5">
                                    <div>
                                        <p className="text-[10px] uppercase font-black tracking-[0.24em] text-amber-700 mb-2">Poste atelier · démarrage direct</p>
                                        <h2 className="text-3xl font-black text-slate-950 flex items-center gap-3">
                                            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-500 text-white shadow-sm">
                                                <ArrowRight className="w-6 h-6" />
                                            </span>
                                            Débit atelier
                                        </h2>
                                        <p className="text-sm font-bold text-slate-600 mt-1 max-w-3xl">
                                            Point d’entrée des équipes atelier : importer un débit, contrôler la réservation, préparer le bon magasin, remettre à l’atelier, puis consommer au débit réel.
                                        </p>
                                    </div>
                                </div>
                                <div className="grid grid-cols-1 gap-3 p-6 border-b border-slate-100 lg:grid-cols-[1.1fr_2fr]">
                                    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
                                        <p className="text-[10px] uppercase tracking-[0.22em] font-black text-amber-700">À traiter maintenant</p>
                                        <div className="mt-2 flex items-end justify-between gap-4">
                                            <div>
                                                <p className="text-4xl font-black text-amber-900">{reservations.length}</p>
                                                <p className="text-xs font-black uppercase tracking-widest text-amber-700">débit(s) atelier ouvert(s)</p>
                                            </div>
                                            <ArrowRight className="h-8 w-8 text-amber-500" />
                                        </div>
                                        <p className="text-sm font-bold text-amber-800 mt-3">
                                            L’opérateur part d’ici : aucun besoin d’ouvrir le catalogue pour traiter un bon atelier.
                                        </p>
                                    </div>
                                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                                        {[
                                            ['1', 'Importer', 'Débit atelier PDF / dossier validé', 'bg-white text-slate-900 border-slate-200'],
                                            ['2', 'Préparer', 'Créer le bon magasin et les lignes', 'bg-blue-50 text-blue-900 border-blue-100'],
                                            ['3', 'Remettre', 'Sortir vers zone atelier interne', 'bg-amber-50 text-amber-900 border-amber-100'],
                                            ['4', 'Consommer', 'Débit réel seulement après lancement', 'bg-emerald-50 text-emerald-900 border-emerald-100'],
                                        ].map(([step, title, detail, className]) => (
                                            <div key={step} className={`rounded-2xl border p-4 ${className}`}>
                                                <p className="text-[10px] font-black uppercase tracking-widest opacity-60">Étape {step}</p>
                                                <p className="mt-1 text-lg font-black">{title}</p>
                                                <p className="mt-1 text-xs font-bold opacity-70">{detail}</p>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                                <div className="p-6">
                                    <div className="rounded-2xl border border-slate-200 bg-slate-50 overflow-hidden">
                                        <div className="px-5 py-4 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
                                            <div>
                                                <p className="text-xs uppercase tracking-widest font-black text-amber-600">File atelier</p>
                                                <h3 className="text-xl font-black text-slate-900">Débits à préparer / remettre / consommer</h3>
                                                <p className="mt-1 text-xs font-bold text-slate-500">Chaque ligne garde le bon ordre : réserver → préparer → remettre → lancer fabrication → débit réel.</p>
                                            </div>
                                            <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-500">
                                                {reservations.length} débit(s)
                                            </span>
                                        </div>
                                        {reservations.length > 0 ? (
                                            <div className="divide-y divide-slate-200">
                                                {reservations.map(reservation => {
                                                    const totalReserved = reservation.lines?.reduce((sum, line) => sum + (line.reserved_quantity || 0), 0) || 0;
                                                    const preparation = workshopPreparations.find(item => item.reservation_id === reservation.id);
                                                    const preparedQuantity = preparation?.lines?.reduce((sum, line) => sum + Number(line.prepared_quantity || 0), 0) || 0;
                                                    const productionLaunched = isReservationProductionLaunched(reservation);
                                                    const preparationStatus = {
                                                        draft: 'En préparation',
                                                        ready: 'Prêt à remettre',
                                                        handed_over: 'Remis à l’atelier',
                                                        consumed: 'Consommé',
                                                        returned: 'Retourné au magasin',
                                                        cancelled: 'Annulé',
                                                    }[preparation?.status] || 'Bon à créer';
                                                    return (
                                                        <div key={reservation.id} className="p-5 bg-white">
                                                            <div className="flex flex-wrap items-start justify-between gap-4">
                                                                <div className="min-w-0">
                                                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Bon atelier</p>
                                                                    <p className="font-black text-slate-950 break-all">{reservation.order_reference || reservation.project_reference || reservation.reference}</p>
                                                                    <p className="text-sm font-bold text-slate-500 mt-1">{reservation.lines?.length || 0} ligne(s) · {totalReserved.toLocaleString('fr-FR')} réservé</p>
                                                                </div>
                                                                <div className="flex flex-wrap items-center gap-2">
                                                                    {[
                                                                        ['Réservé', true],
                                                                        ['Préparé', ['ready', 'handed_over', 'consumed'].includes(preparation?.status)],
                                                                        ['Remis atelier', ['handed_over', 'consumed'].includes(preparation?.status)],
                                                                        ['Fabrication lancée', productionLaunched],
                                                                    ].map(([label, done]) => (
                                                                        <span key={label} className={`rounded-full border px-3 py-1 text-[10px] font-black uppercase tracking-widest ${done ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-slate-50 text-slate-400'}`}>
                                                                            {done ? '✓ ' : ''}{label}
                                                                        </span>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                            <div className="mt-3 flex flex-wrap items-center justify-between gap-4">
                                                                <div>
                                                                <div className="mt-2 flex flex-wrap items-center gap-2">
                                                                    <span className={`rounded-lg px-2 py-1 text-[10px] font-black uppercase ${
                                                                        preparation?.status === 'handed_over'
                                                                            ? 'bg-blue-50 text-blue-700'
                                                                            : preparation?.status === 'ready'
                                                                                ? 'bg-emerald-50 text-emerald-700'
                                                                                : 'bg-amber-50 text-amber-700'
                                                                    }`}>
                                                                        {preparation?.reference ? `${preparation.reference} · ${preparationStatus}` : preparationStatus}
                                                                    </span>
                                                                    {preparation && (
                                                                        <span className="text-xs font-bold text-slate-500">
                                                                            {preparedQuantity.toLocaleString('fr-FR')} / {totalReserved.toLocaleString('fr-FR')} préparé
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                </div>
                                                            <div className="flex flex-wrap gap-2">
                                                                {!preparation && (
                                                                    <button onClick={() => createWorkshopPreparation(reservation)} disabled={!stockPermissions.transfer || reservationActionId === reservation.id} className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 text-white text-sm font-black">
                                                                        Créer bon atelier
                                                                    </button>
                                                                )}
                                                                {preparation?.status === 'draft' && (
                                                                    <button onClick={() => prepareAllWorkshopLines(reservation, preparation)} disabled={!stockPermissions.transfer || reservationActionId === reservation.id} className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:bg-slate-300 text-white text-sm font-black">
                                                                        Préparer toutes les lignes
                                                                    </button>
                                                                )}
                                                                {preparation?.status === 'ready' && (
                                                                    <button onClick={() => handOverWorkshopPreparation(reservation, preparation)} disabled={!stockPermissions.transfer || reservationActionId === reservation.id} className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 text-white text-sm font-black">
                                                                        Remettre à l’atelier
                                                                    </button>
                                                                )}
                                                                {preparation?.status === 'handed_over' && (
                                                                    <>
                                                                        {productionLaunched ? (
                                                                            <button onClick={() => consumeWorkshopReservation(reservation)} disabled={!stockPermissions.consumeWorkshop || reservationActionId === reservation.id} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white text-sm font-black">
                                                                                Débit réel
                                                                            </button>
                                                                        ) : (
                                                                            <button type="button" disabled className="px-4 py-2 rounded-xl bg-slate-200 text-slate-500 text-sm font-black cursor-not-allowed" title="Lancez la fabrication depuis la commande avant le débit réel.">
                                                                                Fabrication à lancer
                                                                            </button>
                                                                        )}
                                                                        <button onClick={() => returnWorkshopPreparation(reservation, preparation)} disabled={!stockPermissions.transfer || reservationActionId === reservation.id} className="px-4 py-2 rounded-xl bg-white hover:bg-slate-50 disabled:bg-slate-100 text-slate-700 text-sm font-black border border-slate-200">
                                                                            Retour magasin
                                                                        </button>
                                                                    </>
                                                                )}
                                                                {preparation && (
                                                                    <button onClick={() => downloadFileWithFeedback(`/v2/pdf/workshop-preparation/${preparation.id}`, `${preparation.reference}.pdf`)} className="px-3 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 text-sm font-black border border-slate-200" title="Télécharger le bon PDF">
                                                                        <Download className="w-4 h-4" />
                                                                    </button>
                                                                )}
                                                                <button onClick={() => cancelWorkshopReservation(reservation)} disabled={!stockPermissions.reserveWorkshop || reservationActionId === reservation.id} className="px-4 py-2 rounded-xl bg-white hover:bg-slate-50 disabled:bg-slate-100 text-slate-700 text-sm font-black border border-slate-200">
                                                                    Annuler
                                                                </button>
                                                            </div>
                                                        </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        ) : (
                                            <div className="p-10 text-center bg-white">
                                                <Check className="w-10 h-10 mx-auto text-emerald-400 mb-3" />
                                                <p className="font-black text-slate-700">Aucune réservation atelier ouverte.</p>
                                                <p className="text-sm font-bold text-slate-400 mt-1">Importez un débit atelier quand un devis ou ordre est prêt.</p>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                ) : currentMenu === 'import-export' ? (
                    <div className="flex-1 overflow-y-auto w-full relative bg-slate-50">
                        <div className="w-full p-6">
                            <div className="border border-slate-200 bg-white overflow-hidden shadow-sm">
                                <div className="px-6 py-5 bg-slate-900 text-white flex flex-wrap items-start justify-between gap-4">
                                    <div>
                                        <p className="text-[10px] uppercase font-black tracking-widest text-blue-200 mb-2">Données stock</p>
                                        <h2 className="text-2xl font-black flex items-center gap-3">
                                            <Download className="w-6 h-6 text-blue-300" />
                                            Import / Export
                                        </h2>
                                        <p className="text-sm font-bold text-slate-300 mt-1 max-w-3xl">
                                            Centralisez ici les imports PIM, la mise à jour des brouillons catalogue et les exports d’inventaire.
                                        </p>
                                    </div>
                                </div>
                                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 p-6">
                                    <button
                                        type="button"
                                        onClick={() => setShowImportModal(true)}
                                        className="text-left rounded-2xl border border-blue-100 bg-blue-50 hover:bg-blue-100 p-5 transition-colors"
                                    >
                                        <FileText className="w-6 h-6 text-blue-600 mb-4" />
                                        <p className="font-black text-slate-950">Importer catalogue / stock</p>
                                        <p className="text-sm font-bold text-slate-600 mt-1">Template PIM, brouillons catalogue et fichiers Excel.</p>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleExportExcel}
                                        className="text-left rounded-2xl border border-orange-100 bg-orange-50 hover:bg-orange-100 p-5 transition-colors"
                                    >
                                        <Download className="w-6 h-6 text-orange-600 mb-4" />
                                        <p className="font-black text-slate-950">Exporter inventaire</p>
                                        <p className="text-sm font-bold text-slate-600 mt-1">Télécharger l’état courant du stock au format Excel.</p>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => selectInventoryFocus('drafts')}
                                        className="text-left rounded-2xl border border-amber-100 bg-amber-50 hover:bg-amber-100 p-5 transition-colors"
                                    >
                                        <FileEdit className="w-6 h-6 text-amber-600 mb-4" />
                                        <p className="font-black text-slate-950">Qualifier les brouillons</p>
                                        <p className="text-sm font-bold text-slate-600 mt-1">{totalDraftCount} fiche(s) catalogue à compléter.</p>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                ) : currentMenu === 'locations' ? (
                    <div className="flex-1 overflow-y-auto w-full relative bg-slate-50">
                        <div className="w-full p-6 space-y-6">
                            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
                                <div className="px-6 py-5 bg-white border-b border-slate-100 flex flex-wrap items-start justify-between gap-4">
                                    <div>
                                        <p className="text-[10px] uppercase font-black tracking-[0.24em] text-blue-600 mb-2">Plan de rangement stock</p>
                                        <h2 className="text-2xl font-black text-slate-950 flex items-center gap-3">
                                            <MapPin className="w-6 h-6 text-blue-600" />
                                            Zones & emplacements
                                        </h2>
                                        <p className="text-sm font-bold text-slate-500 mt-1 max-w-3xl">
                                            Rendre chaque pièce retrouvable : zone claire, stock rattaché, comptage possible et fiche accessible.
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        {canManageLocations && (
                                            <button
                                                type="button"
                                                onClick={() => setAddingSubLocTo('root')}
                                                className="px-4 py-3 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-sm font-black inline-flex items-center gap-2"
                                            >
                                                <Plus className="w-4 h-4" />
                                                Créer une zone
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => setCurrentMenu('physical-inventory')}
                                            className="px-4 py-3 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-sm font-black inline-flex items-center gap-2"
                                        >
                                            <ClipboardCheck className="w-4 h-4" />
                                            Compter
                                        </button>
                                        {canManageLocations && (
                                            <button
                                                type="button"
                                                onClick={() => setShowLocationManagerModal(true)}
                                                className="px-4 py-3 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-sm font-black inline-flex items-center gap-2"
                                            >
                                                <Edit3 className="w-4 h-4" />
                                                Gestion avancée
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 gap-3 p-6 border-b border-slate-100 md:grid-cols-2 xl:grid-cols-5">
                                    <div className="rounded-2xl border border-slate-200 bg-slate-950 p-4 text-white">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-slate-300">Score plan</p>
                                        <p className="text-3xl font-black mt-2">{locationPlanScore}%</p>
                                        <p className="text-xs font-bold text-slate-300 mt-1">Part exploitable pour stock et inventaire.</p>
                                    </div>
                                    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Zones physiques</p>
                                        <p className="text-3xl font-black text-slate-950 mt-2">{physicalLocations.length}</p>
                                        <p className="text-xs font-bold text-slate-500 mt-1">Lieux où ranger ou prendre une pièce.</p>
                                    </div>
                                    <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-blue-600">Avec stock</p>
                                        <p className="text-3xl font-black text-blue-700 mt-2">{internalLocationsWithStock.length}</p>
                                        <p className="text-xs font-bold text-blue-700 mt-1">{locationStockCoverage}% du plan contient du stock réel.</p>
                                    </div>
                                    <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-4">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-emerald-700">Exploitables</p>
                                        <p className="text-3xl font-black text-emerald-800 mt-2">{exploitableInternalLocations.length}</p>
                                        <p className="text-xs font-bold text-emerald-700 mt-1">Racks, casiers ou zones atelier précises.</p>
                                    </div>
                                    <div className="rounded-2xl border border-amber-100 bg-amber-50 p-4">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-amber-700">À clarifier</p>
                                        <p className="text-3xl font-black text-amber-800 mt-2">{unclearInternalLocations.length}</p>
                                        <p className="text-xs font-bold text-amber-700 mt-1">Lieux trop vagues ou incomplets.</p>
                                    </div>
                                </div>

                                {addingSubLocTo === 'root' && canManageLocations && (
                                    <div className="px-6 py-4 border-b border-blue-100 bg-blue-50">
                                        <div className="max-w-xl">
                                            <p className="text-[10px] uppercase tracking-widest font-black text-blue-700 mb-2">Créer une zone principale</p>
                                            <input
                                                autoFocus
                                                value={newSubLocName}
                                                onChange={event => setNewSubLocName(event.target.value)}
                                                onBlur={() => setAddingSubLocTo(null)}
                                                onKeyDown={event => {
                                                    if (event.key === 'Escape') setAddingSubLocTo(null);
                                                    if (event.key === 'Enter') handleAddSubLocation(event, 'root');
                                                }}
                                                className="w-full text-sm p-3 bg-white border border-blue-200 rounded-xl text-slate-900 font-bold placeholder-slate-400 outline-none focus:ring-2 focus:ring-blue-500/30 transition-all"
                                                placeholder="Ex: Stock atelier ALU, Zone vitrage, Rack quincaillerie... Entrée pour créer"
                                            />
                                        </div>
                                    </div>
                                )}

                                <div className="grid grid-cols-1 gap-6 p-6 xl:grid-cols-[1fr_380px]">
                                    <div className="space-y-6">
                                        <section className="rounded-2xl border border-emerald-100 bg-emerald-50 overflow-hidden">
                                            <div className="p-5 border-b border-emerald-100 bg-gradient-to-r from-emerald-50 to-blue-50 flex flex-wrap items-center justify-between gap-4">
                                                <div>
                                                    <p className="text-[10px] uppercase tracking-[0.24em] font-black text-emerald-700">Prochaine action</p>
                                                    <h3 className="text-xl font-black text-slate-950 mt-1">
                                                        {physicalLocations.length === 0
                                                            ? 'Créer le premier plan de rangement'
                                                            : criticalLocationRows.length > 0
                                                                ? `Corriger ${criticalLocationRows.length} zone(s) prioritaire(s)`
                                                                : 'Le plan est exploitable pour stock et inventaire'}
                                                    </h3>
                                                    <p className="text-sm font-bold text-slate-600 mt-1 max-w-3xl">
                                                        {physicalLocations.length === 0
                                                            ? 'Commencez par les lieux réellement utilisés par l’atelier avant de recevoir ou compter.'
                                                            : criticalLocationRows.length > 0
                                                                ? 'Priorité aux zones qui contiennent du stock ou bloquent une lecture fiable du stock réel.'
                                                                : 'Les réceptions, transferts et comptages peuvent s’appuyer sur des emplacements clairs.'}
                                                    </p>
                                                </div>
                                                <div className="rounded-2xl border border-emerald-200 bg-white px-5 py-3">
                                                    <p className="text-[10px] uppercase tracking-widest font-black text-emerald-700">Fiabilité</p>
                                                    <p className="text-2xl font-black text-emerald-800">{locationPlanScore}%</p>
                                                </div>
                                            </div>
                                            <div className="grid grid-cols-1 gap-3 p-5 lg:grid-cols-4">
                                                {[
                                                    { step: 1, label: 'Créer', hint: 'Magasin, zone ou atelier réel.' },
                                                    { step: 2, label: 'Préciser', hint: 'Rack, casier ou position exploitable.' },
                                                    { step: 3, label: 'Rattacher', hint: 'Stock, fiches et réceptions.' },
                                                    { step: 4, label: 'Compter', hint: 'Inventaire sur zone claire.' },
                                                ].map(item => (
                                                    <div key={item.step} className="rounded-xl border border-white bg-white/80 p-4">
                                                        <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-emerald-100 text-xs font-black text-emerald-800">{item.step}</span>
                                                        <p className="mt-3 font-black text-slate-950">{item.label}</p>
                                                        <p className="mt-1 text-xs font-bold text-slate-500">{item.hint}</p>
                                                    </div>
                                                ))}
                                            </div>
                                        </section>

                                        <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                            <div className="p-5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                                                <div>
                                                    <p className="text-[10px] uppercase tracking-[0.24em] font-black text-blue-600">Plan opérationnel</p>
                                                    <h3 className="text-xl font-black text-slate-950">Zones à piloter</h3>
                                                    <p className="text-sm font-bold text-slate-500 mt-1">Chaque ligne indique si la zone est prête, contient du stock et quelles actions lancer.</p>
                                                </div>
                                                <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-black text-slate-600">
                                                    {locationControlRows.length} zone(s)
                                                </span>
                                            </div>
                                            <div className="divide-y divide-slate-100">
                                                {locationControlRows.map(row => {
                                                    const statusMeta = row.quality.exploitable
                                                        ? { label: row.stockLineCount > 0 ? 'Exploitable avec stock' : 'Prête', className: 'bg-emerald-50 text-emerald-700 border-emerald-100' }
                                                        : { label: row.stockLineCount > 0 ? 'À corriger avant mouvement' : 'À préciser', className: 'bg-amber-50 text-amber-700 border-amber-100' };
                                                    return (
                                                        <div key={row.location.id} className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1.4fr)_120px_120px_220px] lg:items-center">
                                                            <button
                                                                type="button"
                                                                onClick={(event) => openLocationDetail(event, row.location)}
                                                                className="text-left min-w-0"
                                                            >
                                                                <p className="font-black text-slate-950 truncate">{getFullLocationName(row.location)}</p>
                                                                <div className="mt-2 flex flex-wrap gap-1.5">
                                                                    <span className={`rounded-lg border px-2 py-1 text-[10px] uppercase tracking-wide font-black ${statusMeta.className}`}>
                                                                        {statusMeta.label}
                                                                    </span>
                                                                    <span className="rounded-lg border border-slate-100 bg-slate-50 px-2 py-1 text-[10px] uppercase tracking-wide font-black text-slate-500">
                                                                        {row.quality.role}
                                                                    </span>
                                                                    {(row.quality.issues || []).slice(0, 2).map(issue => (
                                                                        <span key={issue} className="rounded-lg border border-red-100 bg-red-50 px-2 py-1 text-[10px] uppercase tracking-wide font-black text-red-600">
                                                                            {issue}
                                                                        </span>
                                                                    ))}
                                                                </div>
                                                            </button>
                                                            <div>
                                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Stock</p>
                                                                <p className="mt-1 text-lg font-black text-slate-950">{row.stockLineCount}</p>
                                                                <p className="text-xs font-bold text-slate-400">{row.physicalQuantity} unité(s)</p>
                                                            </div>
                                                            <div>
                                                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Disponible</p>
                                                                <p className="mt-1 text-lg font-black text-blue-700">{row.availableQuantity}</p>
                                                                <p className="text-xs font-bold text-slate-400">{row.childrenCount} sous-zone(s)</p>
                                                            </div>
                                                            <div className="flex flex-wrap gap-2 lg:justify-end">
                                                                <button
                                                                    type="button"
                                                                    onClick={(event) => openLocationDetail(event, row.location)}
                                                                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-black text-slate-700 hover:bg-slate-50"
                                                                >
                                                                    Fiche
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setActiveLocationId(row.location.id);
                                                                        setInventoryFocus('stock');
                                                                        setShowDraftOnly(false);
                                                                        setSearchTerm('');
                                                                        setCurrentMenu('stock');
                                                                    }}
                                                                    className="rounded-xl bg-slate-950 px-3 py-2 text-xs font-black text-white hover:bg-slate-800"
                                                                >
                                                                    Stock
                                                                </button>
                                                                {canManageLocations && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => openSubLocationForm(row.location)}
                                                                        className="rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-xs font-black text-blue-700 hover:bg-blue-100"
                                                                    >
                                                                        Sous-zone
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                                {locationControlRows.length === 0 && (
                                                    <div className="p-10 text-center">
                                                        <MapPin className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                                                        <p className="font-black text-slate-600">Aucun emplacement physique configuré.</p>
                                                        <p className="text-sm font-bold text-slate-400 mt-1">Créez un premier magasin ou rack avant réception, transfert ou inventaire.</p>
                                                    </div>
                                                )}
                                            </div>
                                        </section>
                                    </div>

                                    <aside className="space-y-4">
                                        <div className="rounded-2xl border border-amber-100 bg-amber-50 p-5">
                                            <div className="flex items-start justify-between gap-3">
                                                <div>
                                                    <p className="text-xs uppercase tracking-widest font-black text-amber-700">File de correction</p>
                                                    <h3 className="font-black text-amber-950 mt-1">{unclearInternalLocations.length} zone(s) à clarifier</h3>
                                                    <p className="mt-1 text-sm font-bold text-amber-800">
                                                        À traiter avant inventaire ou réappro si le stock est rattaché à un lieu vague.
                                                    </p>
                                                </div>
                                                <span className="rounded-xl bg-white px-3 py-2 text-xl font-black text-amber-900">{unclearInternalLocations.length}</span>
                                            </div>
                                            <div className="mt-4 space-y-2 max-h-72 overflow-y-auto pr-1">
                                                {criticalLocationRows.map(row => (
                                                    <button
                                                        key={row.location.id}
                                                        type="button"
                                                        onClick={(event) => openLocationDetail(event, row.location)}
                                                        className="w-full rounded-xl border border-amber-100 bg-white p-3 text-left hover:bg-amber-100/40"
                                                    >
                                                        <p className="font-black text-slate-900">{getFullLocationName(row.location)}</p>
                                                        <p className="mt-1 text-xs font-bold text-slate-500">{row.stockLineCount} ligne(s) stock · score {row.score}%</p>
                                                        <div className="mt-2 flex flex-wrap gap-1.5">
                                                            {(row.quality.issues || []).slice(0, 3).map(issue => (
                                                                <span key={issue} className="rounded-md bg-red-50 px-2 py-1 text-[10px] uppercase tracking-wide font-black text-red-700">{issue}</span>
                                                            ))}
                                                        </div>
                                                    </button>
                                                ))}
                                                {criticalLocationRows.length === 0 && (
                                                    <p className="rounded-xl border border-dashed border-emerald-200 bg-white p-4 text-center text-sm font-bold text-emerald-700">
                                                        Aucun blocage prioritaire sur les emplacements.
                                                    </p>
                                                )}
                                            </div>
                                        </div>

                                        <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                            <p className="text-xs uppercase tracking-widest font-black text-slate-400">Arborescence</p>
                                            <h3 className="font-black text-slate-900 mt-1">Plan complet</h3>
                                            <div className="mt-4 rounded-2xl border border-slate-100 bg-slate-50 p-3 space-y-2 max-h-96 overflow-y-auto">
                                                {internalRootLocations.map(location => (
                                                    canManageLocations ? renderManagedLocationTree(location) : renderLocationTree(location)
                                                ))}
                                                {internalRootLocations.length === 0 && (
                                                    <p className="rounded-xl border border-dashed border-slate-200 bg-white p-4 text-sm font-bold text-slate-400 text-center">
                                                        Aucun lieu physique.
                                                    </p>
                                                )}
                                            </div>
                                        </div>

                                        <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                            <p className="text-xs uppercase tracking-widest font-black text-slate-400">Modèles</p>
                                            <h3 className="font-black text-slate-900 mt-1">Créer vite</h3>
                                            <div className="mt-4 grid grid-cols-1 gap-2">
                                                {locationTemplates.map(template => (
                                                    <button
                                                        key={template.label}
                                                        type="button"
                                                        disabled={!canManageLocations}
                                                        onClick={() => openLocationTemplateForm(template)}
                                                        className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-left hover:border-blue-200 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                                                    >
                                                        <p className="font-black text-slate-950">{template.label}</p>
                                                        <p className="text-xs font-bold text-slate-500 mt-0.5">{template.hint}</p>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>

                                        <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                            <div className="flex items-center justify-between gap-3 mb-4">
                                                <div>
                                                    <p className="text-xs uppercase tracking-widest font-black text-slate-400">Lieux système</p>
                                                    <h3 className="font-black text-slate-900">Virtuels</h3>
                                                </div>
                                                {canManageLocations && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setShowLocationManagerModal(true)}
                                                        className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-black text-slate-600 hover:bg-slate-50"
                                                    >
                                                        Modifier
                                                    </button>
                                                )}
                                            </div>
                                            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                                                {virtualLocations.map(location => (
                                                    <div key={location.id} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                                                        <p className="font-black text-slate-900">{getFullLocationName(location)}</p>
                                                        <p className="text-[10px] uppercase tracking-widest font-black text-slate-400 mt-1">
                                                            {locationUsageLabels[location.usage] || location.usage}
                                                        </p>
                                                    </div>
                                                ))}
                                                {virtualLocations.length === 0 && (
                                                    <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm font-bold text-slate-400 text-center">
                                                        Aucun lieu virtuel configuré.
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                    </aside>
                                </div>
                            </div>
                        </div>
                    </div>
                ) : currentMenu === 'audit' ? (
                    <div className="flex-1 overflow-y-auto w-full relative p-6">
                        <AuditLogs transactions={transactions} locations={locations} />
                    </div>
                ) : currentMenu === 'physical-inventory' ? (
                    <div className="flex-1 overflow-y-auto w-full relative p-6 bg-slate-50">
                        <PhysicalInventoryView
                            sessions={inventorySessions}
                            products={products}
                            locations={locations}
                            quants={quants}
                            canCount={stockPermissions.countInventory}
                            canValidate={stockPermissions.validateInventory}
                            canApproveValue={stockPermissions.approveInventoryValue}
                            currentUsername={user?.username}
                            queryClient={queryClient}
                        />
                    </div>
                ) : currentMenu === 'valuation' ? (
                    <div className="flex-1 overflow-y-auto w-full relative bg-slate-50">
                        <StockValuationView products={products} locations={locations} quants={quants} />
                    </div>
                ) : currentMenu === 'management-home' ? null : (
                    <>
                        {/* HEADER INFO */}
                <div className="px-6 py-3 bg-white border-b border-slate-200 shrink-0 flex flex-wrap justify-between items-center gap-4">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{inventoryTitle}</p>
                        <h2 className="text-xl font-black text-slate-900 tracking-tight">
                            {stockRealHydrating
                                ? 'Chargement du stock réel…'
                                : `${groupedData.length.toLocaleString('fr-FR')} fiche(s) affichée(s)`}
                        </h2>
                    </div>

                    <div className="flex flex-wrap gap-2">
                        {activeLocationId === 'global' && currentMenu !== 'services' && isAdmin && (
                            <div className="px-4 py-2 rounded-xl border border-slate-200 bg-slate-50 flex items-center gap-3">
                                <span className="text-[10px] uppercase font-black tracking-widest text-slate-400">Valorisation</span>
                                <span className="text-lg font-black text-slate-950">{totalValuation.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</span>
                            </div>
                        )}
                        {(showLowStockOnly || showDraftOnly || isCatalogQualificationFilterActive) && (
                            <button
                                onClick={() => {
                                    setShowLowStockOnly(false);
                                    setShowDraftOnly(false);
                                    setCatalogQuickFilter('all');
                                    setCatalogSourceFilter('all');
                                    const targetFocus = currentMenu === 'stock' ? 'stock' : 'catalog';
                                    setInventoryFocus(targetFocus);
                                    setCurrentMenu(targetFocus);
                                    setSearchTerm('');
                                }}
                                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 font-black text-xs uppercase tracking-widest"
                            >
                                Tous
                            </button>
                        )}
                        {currentMenu === 'stock' && (
                            <>
                                {stockPermissions.adjust && (
                                    <button onClick={openCustomerIssueModal} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-black shadow-sm">
                                        <ArrowRight className="w-4 h-4"/> Sortie stock
                                    </button>
                                )}
                                <button
                                    onClick={() => {
                                        setShowLowStockOnly(prev => !prev);
                                        setShowDraftOnly(false);
                                        setInventoryFocus('stock');
                                        setSearchTerm('');
                                    }}
                                    className={`px-4 py-2 rounded-xl border inline-flex items-center gap-2 transition-all ${showLowStockOnly ? 'bg-red-600 border-red-600 hover:bg-red-500 text-white' : totalLowStockCount > 0 ? 'bg-white border-red-200 hover:bg-red-50 text-red-600' : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-500'}`}
                                >
                                    <span className="text-[10px] uppercase font-black tracking-widest opacity-70">{showLowStockOnly ? 'Filtre actif' : 'Ruptures'}</span>
                                    <span className="text-lg font-black tracking-tight">{totalLowStockCount}</span>
                                </button>
                            </>
                        )}
                        {currentMenu === 'drafts' && (
                            <div className="px-4 py-2 rounded-xl border border-amber-200 bg-amber-50 text-amber-700 inline-flex items-center gap-2">
                                <span className="text-[10px] uppercase font-black tracking-widest">Brouillons</span>
                                <span className="text-lg font-black tracking-tight">{totalDraftCount}</span>
                            </div>
                        )}
                    </div>
                </div>

                {/* THE GRID / LIST */}
                <div className="flex-1 overflow-y-auto w-full relative p-4 bg-white">
                    {catalogQualificationVisible && (
                        <CatalogQualificationPanel
                            stats={catalogQualityStats}
                            rows={catalogQualificationRows}
                            activeQuickFilter={catalogQuickFilter}
                            activeSourceFilter={catalogSourceFilter}
                            onQuickFilter={setCatalogQuickFilter}
                            onSourceFilter={setCatalogSourceFilter}
                            onOpenProduct={openProductDetail}
                            onQualifyProduct={openGuidedProductQualification}
                            onEditFirstVariant={(event, product) => openEditVariant(event, (product.variants || [])[0])}
                            expanded={catalogQualificationExpanded}
                            onToggleExpanded={() => setCatalogQualificationExpanded(prev => !prev)}
                            canEdit={stockPermissions.qualifyCatalog}
                        />
                    )}

                    {currentMenu === 'stock' && (
                        <div className="space-y-4">
                            <div className="rounded-3xl border border-slate-200 bg-slate-50 p-5">
                                <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                                    <div>
                                        <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">Stock réel exploitable</p>
                                        <h3 className="mt-1 text-2xl font-black text-slate-950">
                                            {activeStockLocation ? getFullLocationName(activeStockLocation) : 'Vue globale par emplacement'}
                                        </h3>
                                        <p className="mt-1 max-w-3xl text-sm font-bold text-slate-500">
                                            Lecture terrain : chaque ligne correspond à une quantité physique dans une zone réelle. La fiche article reste disponible, mais le contrôle part d’abord de l’emplacement.
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        {stockPermissions.receive && (
                                            <button type="button" onClick={openReceptionModal} className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-black text-white hover:bg-emerald-500">
                                                <Truck className="h-4 w-4" />
                                                Entrée stock
                                            </button>
                                        )}
                                        {stockPermissions.adjust && (
                                            <button type="button" onClick={openCustomerIssueModal} className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-black text-white hover:bg-slate-800">
                                                <ArrowRight className="h-4 w-4" />
                                                Sortie stock
                                            </button>
                                        )}
                                    </div>
                                </div>
                                <div className="mt-5 grid grid-cols-2 gap-3 xl:grid-cols-5">
                                    {[
                                        ['Lignes physiques', stockRealRows.length, 'référence + zone', 'slate'],
                                        ['Physique', formatQty(stockRealSummary.physical), 'quantité comptée', 'blue'],
                                        ['Disponible', formatQty(stockRealSummary.available), 'après réservations', 'emerald'],
                                        ['Réservé', formatQty(stockRealSummary.reserved), 'atelier / client', 'amber'],
                                        ['Zones à clarifier', stockRealSummary.unclear, 'rangement fragile', stockRealSummary.unclear ? 'red' : 'slate'],
                                    ].map(([label, value, helper, tone]) => (
                                        <div key={label} className={`rounded-2xl border p-4 ${
                                            tone === 'emerald' ? 'border-emerald-100 bg-emerald-50 text-emerald-700'
                                                : tone === 'amber' ? 'border-amber-100 bg-amber-50 text-amber-700'
                                                    : tone === 'red' ? 'border-red-100 bg-red-50 text-red-700'
                                                        : tone === 'blue' ? 'border-blue-100 bg-blue-50 text-blue-700'
                                                            : 'border-slate-200 bg-white text-slate-700'
                                        }`}>
                                            <p className="text-[10px] font-black uppercase tracking-widest opacity-70">{label}</p>
                                            <p className="mt-1 text-2xl font-black text-slate-950">{value}</p>
                                            <p className="mt-1 text-[11px] font-black uppercase tracking-wide opacity-70">{helper}</p>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {stockRealHydrating ? (
                                <div className="flex h-64 flex-col items-center justify-center rounded-3xl border-2 border-dashed border-blue-100 bg-blue-50/40">
                                    <RefreshCw className="mb-4 h-10 w-10 animate-spin text-blue-500" />
                                    <p className="text-center font-black text-slate-700">
                                        Chargement du stock réel
                                    </p>
                                    <p className="mt-1 text-center text-sm font-bold text-slate-500">
                                        Les quantités physiques, réservations et emplacements sont en cours de synchronisation.
                                    </p>
                                </div>
                            ) : stockRealRows.length === 0 ? (
                                <div className="flex h-64 flex-col items-center justify-center rounded-3xl border-2 border-dashed border-slate-200 bg-white">
                                    <Box className="mb-4 h-12 w-12 text-slate-300" />
                                    <p className="text-center font-bold text-slate-400">
                                        Aucun stock physique trouvé avec le filtre actuel.<br />
                                        <span className="text-sm font-medium italic">Changez d’emplacement ou réinitialisez la recherche.</span>
                                    </p>
                                </div>
                            ) : (
                                <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
                                    <div className="hidden grid-cols-[1.2fr_1.4fr_110px_110px_110px_130px] gap-4 border-b border-slate-200 bg-slate-50 px-5 py-3 text-[10px] font-black uppercase tracking-widest text-slate-400 xl:grid">
                                        <span>Emplacement</span>
                                        <span>Article / variante</span>
                                        <span className="text-right">Physique</span>
                                        <span className="text-right">Réservé</span>
                                        <span className="text-right">Disponible</span>
                                        <span className="text-right">Action</span>
                                    </div>
                                    <div className="divide-y divide-slate-100">
                                        {stockRealRows.map(row => {
                                            const isEditing = editingQuant?.variantId === row.variant?.id && editingQuant?.locId === row.location_id;
                                            const locationIsClean = row.locationQuality?.exploitable !== false;
                                            return (
                                                <div key={`${row.variant_id}-${row.location_id}`} className="grid grid-cols-1 gap-3 px-5 py-4 transition-colors hover:bg-slate-50 xl:grid-cols-[1.2fr_1.4fr_110px_110px_110px_130px] xl:items-center">
                                                    <div className="min-w-0">
                                                        <button
                                                            type="button"
                                                            onClick={(event) => row.location && openLocationDetail(event, row.location, { returnMenu: 'stock' })}
                                                            className="truncate text-left text-sm font-black text-slate-900 hover:text-blue-700"
                                                        >
                                                            {row.locationName}
                                                        </button>
                                                        <div className="mt-1 flex flex-wrap gap-1.5">
                                                            <span className={`rounded-lg border px-2 py-1 text-[10px] font-black uppercase tracking-wide ${
                                                                locationIsClean
                                                                    ? 'border-emerald-100 bg-emerald-50 text-emerald-700'
                                                                    : 'border-amber-100 bg-amber-50 text-amber-700'
                                                            }`}>
                                                                {locationIsClean ? 'Zone claire' : 'À clarifier'}
                                                            </span>
                                                            <span className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-black uppercase tracking-wide text-slate-500">
                                                                {locationUsageLabels[row.location?.usage] || row.location?.usage || 'Zone'}
                                                            </span>
                                                        </div>
                                                    </div>
                                                    <div className="min-w-0">
                                                        <button
                                                            type="button"
                                                            onClick={(event) => row.product && openProductDetail(event, row.product, { returnMenu: 'stock' })}
                                                            className="truncate text-left text-base font-black text-slate-950 hover:text-blue-700"
                                                        >
                                                            {row.product?.name || 'Produit inconnu'}
                                                        </button>
                                                        <p className="mt-0.5 truncate text-xs font-mono font-bold text-slate-400">
                                                            {row.variant?.reference || `Variante #${row.variant_id}`} · {row.product?.supplier || 'Fournisseur non renseigné'}
                                                        </p>
                                                    </div>
                                                    <div className="text-right">
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 xl:hidden">Physique</p>
                                                        {isEditing ? (
                                                            <input
                                                                autoFocus
                                                                type="number"
                                                                value={quantInputValue}
                                                                onChange={(event) => setQuantInputValue(event.target.value)}
                                                                onKeyDown={handleQuantInputKeyDown}
                                                                onBlur={submitQuantEdit}
                                                                className="w-24 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-right text-lg font-black text-blue-700 outline-none focus:ring-2 focus:ring-blue-500/30"
                                                            />
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                onClick={() => stockPermissions.adjust && row.variant && startEditingQuant(row.variant.id, row.location_id, row.quantity)}
                                                                disabled={!stockPermissions.adjust || !row.variant}
                                                                className={`rounded-xl px-3 py-2 text-lg font-black ${
                                                                    stockPermissions.adjust && row.variant
                                                                        ? 'text-slate-950 hover:bg-blue-50 hover:text-blue-700'
                                                                        : 'cursor-not-allowed text-slate-500'
                                                                }`}
                                                                title={stockPermissions.adjust ? 'Modifier la quantité physique sur cet emplacement' : 'Modification non autorisée'}
                                                            >
                                                                {formatQty(row.quantity)}
                                                            </button>
                                                        )}
                                                    </div>
                                                    <div className="text-right">
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 xl:hidden">Réservé</p>
                                                        <p className={`text-lg font-black ${row.reservedQuantity > 0 ? 'text-amber-600' : 'text-slate-400'}`}>{formatQty(row.reservedQuantity)}</p>
                                                    </div>
                                                    <div className="text-right">
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 xl:hidden">Disponible</p>
                                                        <p className={`text-lg font-black ${row.availableQuantity > 0 ? 'text-emerald-600' : 'text-red-500'}`}>{formatQty(row.availableQuantity)}</p>
                                                    </div>
                                                    <div className="flex items-center justify-end gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={() => row.variant && handlePrintBarcode(row.variant.id)}
                                                            className="rounded-xl border border-slate-200 bg-white p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-900"
                                                            title="Imprimer l'étiquette"
                                                            disabled={!row.variant}
                                                        >
                                                            <Hash className="h-4 w-4" />
                                                        </button>
                                                        {stockPermissions.transfer && row.variant && (
                                                            <button
                                                                type="button"
                                                                onClick={() => openTransferModal(row.variant, row.location_id)}
                                                                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-black text-white hover:bg-slate-800"
                                                            >
                                                                Transférer <ArrowRight className="h-3.5 w-3.5" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {currentMenu !== 'stock' && groupedData.length === 0 && (
                        <div className="flex flex-col items-center justify-center h-64 border-2 border-dashed border-slate-200 rounded-3xl m-6">
                            <Box className="w-12 h-12 text-slate-300 mb-4" />
                            <p className="text-center text-slate-400 font-bold">
                                {inventoryFocus === 'services' ? 'Aucune prestation trouvée avec le filtre actuel.' : 'Aucun produit trouvé avec le filtre actuel.'} <br/> <span className="text-sm font-medium italic">Réinitialisez les filtres ou changez d'emplacement.</span>
                            </p>
                        </div>
                    )}

                    {currentMenu !== 'stock' && effectiveViewMode === 'list' && groupedData.length > 0 && (
                        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                            <table className="w-full text-left border-collapse">
                                <thead className="bg-slate-50/80 backdrop-blur-md border-b border-slate-200/60 sticky top-0 z-10">
                                    <tr>
                                        <th className="py-4 px-6 text-[10px] font-black text-slate-400 uppercase tracking-widest w-[34%]">Article</th>
                                        <th className="py-4 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Fournisseur</th>
                                        <th className="py-4 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Zonage</th>
                                        <th className="py-4 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Statut</th>
                                        <th className="py-4 px-4 text-[10px] font-black text-slate-400 uppercase tracking-widest text-right">Stock total</th>
                                        <th className="py-4 px-6 text-[10px] font-black text-slate-400 uppercase tracking-widest text-right">Action</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                    {groupedData.map(({ product, variants }) => {
                                        const isExpanded = expandedProducts[product.id];
                                        const draftProduct = isDraftProduct(product);
                                        const catalogQuality = getCatalogQuality(product);
                                        const catalogSource = getCatalogSource(product);
                                        const zoningSummary = getProductZoningSummary(product);
                                        const totalProductStock = variants.reduce((sum, variant) => sum + Number(variant.stockToDisplay || 0), 0);
                                        const statusMeta = CATALOG_STATUS_META[String(product.catalog_status || (draftProduct ? 'DRAFT' : 'ACTIVE')).toUpperCase()] || CATALOG_STATUS_META.ACTIVE;
                                        return (
                                            <React.Fragment key={product.id}>
                                                <tr className="group hover:bg-slate-50 transition-colors cursor-pointer border-l-4 border-l-transparent hover:border-l-blue-400" onClick={() => toggleExpand(product.id)}>
                                                    <td className="py-4 px-6 flex items-center gap-4">
                                                        <button className="text-slate-400 bg-white shadow-sm p-1 rounded-md border border-slate-100 group-hover:text-blue-500 transition-colors">
                                                            {isExpanded ? <ChevronDown className="w-5 h-5"/> : <ChevronRight className="w-5 h-5"/>}
                                                        </button>
                                                        <div className="w-12 h-12 rounded-xl flex items-center justify-center bg-slate-50 border border-slate-200 shrink-0 overflow-hidden relative">
                                                            {product.image_url ?
                                                                <img src={product.image_url} alt={product.name} className="w-full h-full object-cover" /> :
                                                                <Image className="w-5 h-5 text-slate-300" />
                                                            }
                                                        </div>
                                                        <div>
                                                            <div className="flex items-center gap-2">
                                                                <p className="font-bold text-slate-800 text-lg group-hover:text-blue-700 transition-colors">{product.name}</p>
                                                            </div>
                                                            <div className="flex items-center gap-2 mt-0.5">
                                                                <p className="text-xs font-bold text-slate-400">Réf : {product.reference_base}</p>
                                                                {product.technical_doc_url && (
                                                                    <a href={product.technical_doc_url} target="_blank" rel="noreferrer" title="Voir Fiche Technique (PDF)" className="text-xs text-blue-500 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 p-1 rounded-md transition-colors" onClick={e => e.stopPropagation()}>
                                                                        <FileText className="w-3.5 h-3.5" />
                                                                    </a>
                                                                )}
                                                                {product.compatible_series && (
                                                                    <span className="text-[9px] uppercase font-black bg-blue-50 text-blue-500 px-1.5 py-0.5 rounded-md border border-blue-100">Gammes: {product.compatible_series}</span>
                                                                )}
                                                            </div>
                                                            {inventoryFocus !== 'services' && (
                                                                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                                                    <span className="text-[9px] uppercase font-black bg-slate-100 text-slate-500 px-2 py-1 rounded-md border border-slate-200">Source {catalogSource}</span>
                                                                    <span className={`text-[9px] uppercase font-black px-2 py-1 rounded-md border ${catalogQuality.score >= 80 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : catalogQuality.score >= 55 ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
                                                                        Qualité {catalogQuality.score}%
                                                                    </span>
                                                                    {catalogQuality.missing.slice(0, 3).map(item => (
                                                                        <span key={item} className="text-[9px] uppercase font-black bg-white text-slate-400 px-2 py-1 rounded-md border border-slate-200">À compléter: {item}</span>
                                                                    ))}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td className="py-4 px-4">
                                                        {inventoryFocus === 'services' ? (
                                                            <span className="bg-emerald-50 text-emerald-700 px-3 py-1.5 rounded-lg text-xs uppercase tracking-wide font-black border border-emerald-100">{product.unit || 'forfait'}</span>
                                                        ) : product.supplier ? (
                                                            <span className="bg-slate-100 text-slate-700 px-3 py-1.5 rounded-lg text-xs uppercase tracking-wide font-black border border-slate-200">{product.supplier}</span>
                                                        ) : (
                                                            <span className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-1.5 text-xs font-black text-amber-700">À renseigner</span>
                                                        )}
                                                    </td>
                                                    <td className="py-4 px-4">
                                                        {inventoryFocus === 'services' ? (
                                                            <span className="text-xs font-bold text-slate-400">Non stocké</span>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => openProductDetail(e, product)}
                                                                className={`max-w-[280px] rounded-xl border px-3 py-2 text-left transition-colors ${
                                                                    zoningSummary.hasUnclearStock
                                                                        ? 'border-red-200 bg-red-50 hover:bg-red-100'
                                                                        : zoningSummary.primaryRow
                                                                            ? 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100'
                                                                            : zoningSummary.hasConfiguredTarget
                                                                                ? 'border-blue-200 bg-blue-50 hover:bg-blue-100'
                                                                                : 'border-amber-200 bg-amber-50 hover:bg-amber-100'
                                                                }`}
                                                            >
                                                                <span className={`block text-[9px] uppercase tracking-widest font-black ${
                                                                    zoningSummary.hasUnclearStock
                                                                        ? 'text-red-700'
                                                                        : zoningSummary.primaryRow
                                                                            ? 'text-emerald-700'
                                                                            : zoningSummary.hasConfiguredTarget
                                                                                ? 'text-blue-700'
                                                                                : 'text-amber-700'
                                                                }`}>
                                                                    {zoningSummary.hasUnclearStock
                                                                        ? 'À clarifier'
                                                                        : zoningSummary.primaryRow
                                                                            ? `${zoningSummary.realLocationCount} zone(s) réelle(s)`
                                                                            : zoningSummary.hasConfiguredTarget
                                                                                ? 'Cible configurée'
                                                                                : 'Zonage absent'}
                                                                </span>
                                                                <span className="mt-1 block truncate text-xs font-black text-slate-900">
                                                                    {zoningSummary.primaryRow?.locationName
                                                                        || zoningSummary.indicativeLocations[0]
                                                                        || 'Configurer emplacement cible'}
                                                                </span>
                                                            </button>
                                                        )}
                                                    </td>
                                                    <td className="py-4 px-4">
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <span className={`rounded-lg border px-3 py-1.5 text-xs font-black uppercase tracking-wide ${statusMeta.className}`}>{statusMeta.label}</span>
                                                            <span className={`rounded-lg border px-3 py-1.5 text-xs font-black ${catalogQuality.score >= 80 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : catalogQuality.score >= 55 ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
                                                                {catalogQuality.score}%
                                                            </span>
                                                        </div>
                                                    </td>
                                                    <td className="py-4 px-4 text-right">
                                                        <p className={`text-xl font-black ${totalProductStock > 0 ? 'text-emerald-600' : 'text-slate-400'}`}>
                                                            {inventoryFocus === 'services' ? '-' : formatQty(totalProductStock)}
                                                        </p>
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                                                            {variants.length} {variants.length > 1 ? 'déclinaisons' : 'déclinaison'}
                                                        </p>
                                                    </td>
                                                    <td className="py-4 px-6 text-right">
                                                        <div className="flex flex-wrap items-center justify-end gap-2">
                                                            <button
                                                                type="button"
                                                                onClick={(e) => openProductDetail(e, product)}
                                                                className="px-3 py-1.5 bg-slate-900 text-white hover:bg-slate-800 rounded-lg border border-slate-900 transition-colors text-xs font-bold shadow-sm flex items-center gap-1"
                                                                title="Ouvrir la fiche article"
                                                            >
                                                                <Box className="w-3.5 h-3.5"/> Fiche
                                                            </button>
                                                            {stockPermissions.qualifyCatalog && (
                                                                <>
                                                                    <button
                                                                        onClick={(e) => { e.stopPropagation(); openAddVariant(e, product); }}
                                                                        className="hidden xl:flex px-3 py-1.5 bg-emerald-50 text-emerald-600 hover:bg-emerald-600 hover:text-white rounded-lg border border-emerald-200 transition-colors text-xs font-bold shadow-sm items-center gap-1"
                                                                        title="Ajouter une déclinaison"
                                                                    >
                                                                        <Plus className="w-3.5 h-3.5"/> Ajouter Variante
                                                                    </button>
                                                                    <button
                                                                        onClick={(e) => { e.stopPropagation(); openEditProduct(e, product); }}
                                                                        className="hidden 2xl:flex px-3 py-1.5 bg-slate-50 text-slate-600 hover:bg-slate-200 hover:text-slate-800 rounded-lg border border-slate-200 transition-colors text-xs font-bold shadow-sm items-center gap-1"
                                                                    >
                                                                        <Edit3 className="w-3.5 h-3.5"/> Modifier
                                                                    </button>
                                                                    <button
                                                                        onClick={(e) => openGuidedProductQualification(e, product)}
                                                                        className="hidden xl:flex px-3 py-1.5 bg-blue-50 text-blue-600 hover:bg-blue-600 hover:text-white rounded-lg border border-blue-200 transition-colors text-xs font-bold shadow-sm items-center gap-1"
                                                                    >
                                                                        <Check className="w-3.5 h-3.5"/> Qualifier
                                                                    </button>
                                                                </>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>

                                                {/* EXPANDED VARIANTS SUB-TABLE */}
                                                {isExpanded && variants.map((v) => {
                                                    const isEditing = editingQuant?.variantId === v.variantId && editingQuant?.locId === v.locId;
                                                    const canEditInline = activeLocationId !== 'global';
                                                    const variantTransactions = getVariantTransactions(v.variantId);
                                                    return (
                                                        <tr key={v.variantId} className="bg-slate-50/40 transition-colors border-l-4 border-l-blue-400">
                                                            <td colSpan="6" className="py-0 px-0">
                                                                <div className="pl-24 pr-6 py-4 border-b border-slate-100/50 hover:bg-white transition-colors group/var">
                                                                    <div className="flex items-center justify-between">
                                                                        <div className="flex flex-col">
                                                                            <span className="font-bold text-slate-900 text-[15px] group-hover/var:text-blue-600 transition-colors">{v.variantLabel}</span>
                                                                            <div className="flex items-center gap-2">
                                                                                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest mt-0.5">{v.variantRef}</span>
                                                                                {v.fullVariant.location && (
                                                                                    <div className="text-[10px] font-black bg-orange-50 text-orange-600 px-1.5 py-0.5 rounded-md flex items-center gap-1 border border-orange-100 mt-0.5" title="Chemin de Rangement (Allée/Rayon)">
                                                                                        <MapPin className="w-2.5 h-2.5"/> {v.fullVariant.location}
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        </div>
                                                                        <div className="flex items-center gap-6">
                                                                            {/* QUANTITY : INLINE EDIT */}
                                                                            {inventoryFocus !== 'services' && (
                                                                                <div className="hidden lg:flex items-center gap-2">
                                                                                    <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-right shadow-sm min-w-[84px]">
                                                                                        <p className="text-[9px] font-black uppercase text-slate-400 tracking-widest">Réservé</p>
                                                                                        <p className={`text-sm font-black ${v.reservedQuantity > 0 ? 'text-amber-600' : 'text-slate-400'}`}>
                                                                                            {formatQty(v.reservedQuantity)}
                                                                                        </p>
                                                                                    </div>
                                                                                    <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-right shadow-sm min-w-[96px]">
                                                                                        <p className="text-[9px] font-black uppercase text-slate-400 tracking-widest">Disponible</p>
                                                                                        <p className={`text-sm font-black ${v.availableQuantity > 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                                                                                            {formatQty(v.availableQuantity)}
                                                                                        </p>
                                                                                    </div>
                                                                                </div>
                                                                            )}
                                                                            <div className="text-right flex items-center gap-3 bg-white border border-slate-200 shadow-sm rounded-xl pr-1 overflow-hidden">
                                                                                <span className="text-[9px] font-black uppercase text-slate-400 tracking-widest pl-3 bg-slate-50 h-full py-2 border-r border-slate-100">{inventoryFocus === 'services' ? 'Prix HT' : 'STOCK'}</span>
                                                                                {isEditing ? (
                                                                                    <input
                                                                                        autoFocus type="number" value={quantInputValue} onChange={(e) => setQuantInputValue(e.target.value)} onKeyDown={handleQuantInputKeyDown} onBlur={submitQuantEdit} className="w-20 text-center py-1 border-none text-lg font-black bg-blue-50 text-blue-700 outline-none focus:ring-0"
                                                                                    />
                                                                                ) : (
                                                                                    <div
                                                                                        className={`inline-block px-3 py-1 min-w-[3.5rem] text-center border-2 border-transparent hover:border-blue-200 hover:bg-blue-50 transition-colors font-black text-lg rounded-lg mx-1 ${inventoryFocus === 'services' ? 'text-emerald-600' : v.stockToDisplay > 0 ? 'text-emerald-600' : 'text-slate-400'} ${inventoryFocus === 'services' || !canEditInline || !stockPermissions.adjust ? 'cursor-not-allowed opacity-50' : 'cursor-text'}`}
                                                                                        onClick={() => (canEditInline && stockPermissions.adjust) && startEditingQuant(v.variantId, v.locId, v.stockToDisplay)}
                                                                                        title={inventoryFocus === 'services' ? "Le tarif se modifie depuis la fiche variante" : (canEditInline && stockPermissions.adjust) ? "1-Clic : Double-tapez pour modifier le stock direct" : "Impossible (Vue globale ou permissions insuffisantes)"}
                                                                                    >
                                                                                        {inventoryFocus === 'services' ? (v.fullVariant.cost_price || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }) : formatQty(v.stockToDisplay)}
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                            {/* ROW ACTIONS */}
                                                                            <div className="w-auto flex items-center gap-2 justify-end opacity-0 group-hover/var:opacity-100 transition-opacity">
                                                                                <button onClick={(e) => { e.stopPropagation(); handlePrintBarcode(v.variantId); }} className="text-slate-400 hover:text-slate-700 bg-white border border-slate-200 hover:border-slate-300 px-2 py-1.5 rounded-lg flex items-center shadow-sm" title="Imprimer Code-barre"><Hash className="w-3.5 h-3.5"/></button>
                                                                                {(stockPermissions.qualifyCatalog || stockPermissions.transfer) && (
                                                                                    <>
                                                                                        {stockPermissions.qualifyCatalog && (
                                                                                            <button onClick={(e) => openEditVariant(e, v.fullVariant)} className="text-slate-400 hover:text-blue-600 bg-white border border-slate-200 hover:border-blue-300 px-2 py-1.5 rounded-lg flex items-center shadow-sm" title="Modifier Variante"><FileEdit className="w-3.5 h-3.5"/></button>
                                                                                        )}
                                                                                        {stockPermissions.transfer && activeLocationId !== 'global' && (
                                                                                            <button onClick={() => openTransferModal(v.fullVariant, activeLocationId)} className="bg-slate-800 border border-slate-700 hover:bg-slate-700 text-white px-3 py-1.5 rounded-lg text-xs font-black flex items-center gap-1.5 shadow-md">
                                                                                                Trsf <ArrowRight className="w-3.5 h-3.5"/>
                                                                                            </button>
                                                                                        )}
                                                                                    </>
                                                                                )}
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                    <div className="mt-4 rounded-2xl border border-slate-200 bg-white overflow-hidden">
                                                                        <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
                                                                            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Historique mouvements</span>
                                                                            <span className="text-[10px] font-bold text-slate-400">{variantTransactions.length ? `${variantTransactions.length} récent(s)` : 'Aucun mouvement'}</span>
                                                                        </div>
                                                                        {variantTransactions.length > 0 ? (
                                                                            <div className="divide-y divide-slate-100">
                                                                                {variantTransactions.map(tx => {
                                                                                    const isWorkshopDebit = tx.movement_kind === 'workshop_debit' || tx.reference?.startsWith('DEBIT-ATELIER');
                                                                                    return (
                                                                                        <div key={tx.id} className="grid grid-cols-[150px_1fr_90px] gap-3 px-4 py-3 items-center">
                                                                                            <div>
                                                                                                <p className="text-[11px] font-black text-slate-600">{new Date(tx.created_at).toLocaleDateString('fr-FR')}</p>
                                                                                                <p className="text-[10px] text-slate-400 font-mono">{new Date(tx.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</p>
                                                                                            </div>
                                                                                            <div className="min-w-0">
                                                                                                <div className="flex items-center gap-2">
                                                                                                    <span className={`text-[10px] font-black uppercase px-2 py-1 rounded-md ${isWorkshopDebit ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>
                                                                                                        {isWorkshopDebit ? 'Débit atelier réel' : tx.transaction_type}
                                                                                                    </span>
                                                                                                    <span className="text-[10px] font-mono text-slate-400 truncate">{tx.reference}</span>
                                                                                                </div>
                                                                                                {tx.notes && <p className="text-[11px] text-slate-500 mt-1 truncate">{tx.notes}</p>}
                                                                                            </div>
                                                                                            <div className={`text-right text-sm font-black ${isWorkshopDebit ? 'text-orange-600' : tx.quantity_change > 0 ? 'text-emerald-600' : 'text-blue-600'}`}>
                                                                                                {isWorkshopDebit ? '-' : tx.quantity_change > 0 ? '+' : ''}{tx.quantity_change}
                                                                                            </div>
                                                                                        </div>
                                                                                    );
                                                                                })}
                                                                            </div>
                                                                        ) : (
                                                                            <p className="px-4 py-3 text-xs font-bold text-slate-400">Aucun mouvement enregistré pour cette référence.</p>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </React.Fragment>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}

                    {currentMenu !== 'stock' && effectiveViewMode === 'kanban' && groupedData.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-6">
                            {groupedData.map(({ product, variants }) => {
                                const totalStock = variants.reduce((acc, v) => acc + (v.stockToDisplay || 0), 0);
                                const isLowStock = false; // Add logic if needed
                                const draftProduct = isDraftProduct(product);
                                const catalogQuality = getCatalogQuality(product);
                                const catalogSource = getCatalogSource(product);

                                return (
                                    <div key={product.id} className="bg-white rounded-3xl border border-slate-200 overflow-hidden hover:shadow-xl hover:-translate-y-1 transition-all duration-300 flex flex-col group cursor-pointer" onClick={() => toggleExpand(product.id)}>
                                        <div className="h-48 w-full bg-slate-50 relative overflow-hidden border-b border-slate-100">
                                            {product.image_url ? (
                                                <img src={product.image_url} alt={product.name} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                                            ) : (
                                                <div className="w-full h-full flex flex-col items-center justify-center text-slate-300">
                                                    <Image className="w-12 h-12 mb-2 opacity-50" />
                                                    <span className="text-xs font-bold uppercase tracking-widest">Sans Image</span>
                                                </div>
                                            )}
                                            <div className="absolute top-3 left-3 px-2.5 py-1 bg-white/90 backdrop-blur border border-white/50 rounded-lg shadow-sm text-[10px] font-black tracking-wider text-slate-700 uppercase">
                                                {product.category || product.material_type}
                                            </div>
                                            {draftProduct && (
                                                <div className="absolute top-3 right-3 px-2.5 py-1 bg-amber-100 text-amber-700 border border-amber-200 rounded-lg shadow-sm text-[10px] font-black tracking-wider uppercase">
                                                    Brouillon
                                                </div>
                                            )}
                                        </div>
                                        <div className="p-5 flex-1 flex flex-col">
                                            <p className="text-xs font-bold text-slate-400 mb-1">{product.reference_base}</p>
                                            <h3 className="font-black text-lg text-slate-800 leading-tight mb-4 group-hover:text-blue-600 transition-colors">{product.name}</h3>
                                            {inventoryFocus !== 'services' && (
                                                <div className="mb-4 flex flex-wrap gap-1.5">
                                                    <span className="text-[9px] uppercase font-black bg-slate-100 text-slate-500 px-2 py-1 rounded-md border border-slate-200">Source {catalogSource}</span>
                                                    <span className={`text-[9px] uppercase font-black px-2 py-1 rounded-md border ${catalogQuality.score >= 80 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : catalogQuality.score >= 55 ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
                                                        Qualité {catalogQuality.score}%
                                                    </span>
                                                </div>
                                            )}

                                            <div className="mt-auto space-y-3">
                                                <div className="flex items-end justify-between items-center py-2 border-t border-slate-100 mt-2">
                                                    <div>
                                                        <p className="text-[10px] uppercase text-slate-400 font-bold mb-0.5">{inventoryFocus === 'services' ? 'Tarif indicatif' : 'Stock Total'}</p>
                                                        <p className={`font-black text-xl leading-none ${isLowStock ? 'text-red-500' : 'text-emerald-500'}`}>{inventoryFocus === 'services' ? ((variants[0]?.fullVariant?.cost_price || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })) : totalStock.toFixed(0)} {inventoryFocus !== 'services' && <span className="text-sm font-bold text-slate-400">{product.unit || 'pce'}</span>}</p>
                                                    </div>
                                                    <div className="bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-100">
                                                        <span className="text-xs font-bold text-slate-500 flex items-center gap-1.5"><Layers className="w-3.5 h-3.5" /> {variants.length} réf.</span>
                                                    </div>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={(e) => openProductDetail(e, product)}
                                                    className="w-full rounded-xl bg-slate-900 hover:bg-slate-800 text-white py-2.5 text-sm font-black inline-flex items-center justify-center gap-2"
                                                >
                                                    <Box className="w-4 h-4" />
                                                    Ouvrir la fiche
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </>
            )}
            </div>
            {/* -------- LOCATION MANAGER POPUP -------- */}
            {showLocationManagerModal && (
                <div className="fixed inset-0 bg-slate-950/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl w-full max-w-5xl max-h-[90vh] border border-slate-100 overflow-hidden flex flex-col">
                        <div className="px-6 py-5 bg-slate-900 text-white flex items-start justify-between gap-4">
                            <div>
                                <p className="text-[10px] uppercase font-black tracking-widest text-blue-200 mb-2">Entrepôt & rangement</p>
                                <h3 className="text-2xl font-black flex items-center gap-3">
                                    <MapPin className="w-6 h-6 text-blue-300" />
                                    Gestion des zones
                                </h3>
                                <p className="text-sm font-bold text-slate-300 mt-1">
                                    Les zones servent à ranger, transférer, compter et geler le stock pendant inventaire.
                                </p>
                            </div>
                            <button onClick={() => setShowLocationManagerModal(false)} className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white">
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] overflow-hidden">
                            <form onSubmit={handleCreateManagedLocation} className="p-6 border-r border-slate-100 bg-slate-50 space-y-4">
                                <div>
                                    <p className="text-xs uppercase tracking-widest font-black text-slate-400">Créer une zone</p>
                                    <p className="text-sm font-bold text-slate-600 mt-1">
                                        {locationForm.parent_id
                                            ? `Sous-zone de ${locations.find(location => String(location.id) === String(locationForm.parent_id))?.name || 'la zone sélectionnée'}`
                                            : 'Créez une zone principale directement exploitable par réception, transfert et inventaire.'}
                                    </p>
                                </div>
                                <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
                                    <p className="text-[10px] uppercase tracking-widest font-black text-blue-700">Structure conseillée</p>
                                    <p className="mt-1 text-sm font-black text-slate-950">Magasin → Zone → Rack → Casier</p>
                                    <p className="mt-1 text-xs font-bold text-blue-700">
                                        Utilisez des noms courts, visibles par l’atelier : Rack ALU A, Casier A1, Zone vitrage.
                                    </p>
                                </div>
                                <label className="block space-y-1">
                                    <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">Nom</span>
                                    <input
                                        ref={locationNameInputRef}
                                        value={locationForm.name}
                                        onChange={event => setLocationForm(prev => ({ ...prev, name: event.target.value }))}
                                        placeholder={locationForm.parent_id ? "Ex: Rack A, Casier A1, Niveau bas" : "Ex: Magasin principal, Zone ALU"}
                                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-black outline-none focus:ring-2 focus:ring-blue-500"
                                    />
                                    <p className="text-xs font-bold text-slate-400">
                                        Évitez les noms flous type “divers” ou “stock” : l’opérateur doit pouvoir trouver la zone sans demander.
                                    </p>
                                    {locationFormIssues.length > 0 && locationForm.name.trim() && (
                                        <div className="mt-2 flex flex-wrap gap-1.5">
                                            {locationFormIssues.map(issue => (
                                                <span key={issue} className="rounded-md bg-red-50 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-red-700">
                                                    {issue}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">Parent</span>
                                    <select
                                        value={locationForm.parent_id}
                                        onChange={event => {
                                            const parent = locations.find(location => String(location.id) === event.target.value);
                                            setLocationForm(prev => ({ ...prev, parent_id: event.target.value, usage: parent?.usage || prev.usage }));
                                        }}
                                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                    >
                                        <option value="">Zone principale</option>
                                        {locations.map(location => (
                                            <option key={location.id} value={location.id}>{getFullLocationName(location)}</option>
                                        ))}
                                    </select>
                                </label>
                                <label className="block space-y-1">
                                    <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">Type</span>
                                    <select
                                        value={locationForm.usage}
                                        onChange={event => setLocationForm(prev => ({ ...prev, usage: event.target.value }))}
                                        disabled={Boolean(locationForm.parent_id)}
                                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100 disabled:text-slate-400"
                                    >
                                        <option value="internal">Stock interne</option>
                                        <option value="production">Production atelier</option>
                                        <option value="supplier">Fournisseur virtuel</option>
                                        <option value="customer">Client virtuel</option>
                                        <option value="inventory">Inventaire virtuel</option>
                                    </select>
                                    {locationForm.parent_id && (
                                        <p className="text-xs font-bold text-slate-400">Une sous-zone hérite du type de son parent.</p>
                                    )}
                                </label>
                                <button
                                    type="submit"
                                    disabled={!locationForm.name.trim() || locationFormIssues.length > 0}
                                    className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 text-white font-black"
                                >
                                    Créer la zone
                                </button>
                                <div className="rounded-2xl border border-amber-100 bg-amber-50 p-4 text-sm font-bold text-amber-800">
                                    Conseil : nommez les zones comme l’atelier parle réellement. Un opérateur doit pouvoir trouver la zone sans interprétation.
                                </div>
                            </form>

                            <div className="p-6 overflow-y-auto max-h-[70vh] space-y-4">
                                <div className="flex items-center justify-between gap-4">
                                    <div>
                                        <p className="text-xs uppercase tracking-widest font-black text-slate-400">Arborescence</p>
                                        <h4 className="text-xl font-black text-slate-900">Zones actives</h4>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => queryClient.invalidateQueries({ queryKey: ['locations'] })}
                                        className="px-3 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs font-black inline-flex items-center gap-2"
                                    >
                                        <RefreshCw className="w-4 h-4" />
                                        Actualiser
                                    </button>
                                </div>
                                <div className="space-y-2">
                                    {locations.filter(location => !location.parent_id).map(location => renderManagedLocationTree(location))}
                                    {locations.length === 0 && (
                                        <div className="rounded-2xl border border-dashed border-slate-200 p-8 text-center">
                                            <MapPin className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                                            <p className="font-black text-slate-500">Aucune zone active.</p>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}
            {/* -------- TRANSFER POPUP -------- */}
            {showTransferModal && (
                <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl p-6 max-w-3xl w-full border border-slate-100">
                        <div className="flex items-center gap-3 mb-5 border-b border-slate-100 pb-4">
                            <div className="w-12 h-12 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 shadow-inner">
                                <ArrowRight className="w-6 h-6" />
                            </div>
                            <div>
                                <p className="text-[10px] uppercase tracking-[0.24em] font-black text-blue-600">Transfert stock guidé</p>
                                <h3 className="font-black text-2xl text-slate-800">Déplacer une quantité entre deux emplacements</h3>
                                <p className="text-sm font-medium text-slate-500">Source claire → destination exploitable → quantité disponible → mouvement tracé.</p>
                            </div>
                            <button onClick={()=>setShowTransferModal(false)} className="ml-auto text-slate-400 hover:bg-slate-100 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="space-y-4">
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                                {[
                                    ['1', 'Source', Boolean(transferSourceLocation)],
                                    ['2', 'Destination', Boolean(transferTargetQuality?.exploitable)],
                                    ['3', 'Quantité', transferQuantityValid],
                                    ['4', 'Confirmer', !transferBlocked],
                                ].map(([step, label, done]) => (
                                    <div key={step} className={`rounded-2xl border p-3 ${done ? 'border-blue-200 bg-blue-50 text-blue-800' : 'border-slate-200 bg-slate-50 text-slate-500'}`}>
                                        <p className="text-[10px] uppercase tracking-widest font-black">Étape {step}</p>
                                        <p className="mt-1 font-black">{done ? '✓ ' : ''}{label}</p>
                                    </div>
                                ))}
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">1 · Source</p>
                                    <p className="mt-1 text-sm font-black text-slate-950">{transferVariantContext.product?.name || 'Article sélectionné'}</p>
                                    <p className="mt-1 text-xs font-mono font-bold text-slate-500">{transferData.variant?.reference || '-'}</p>
                                    <div className="mt-3 rounded-xl border border-white bg-white p-3">
                                        <p className="text-xs font-black uppercase tracking-widest text-slate-400">Depuis</p>
                                        <p className="mt-1 text-sm font-black text-slate-900">{transferSourceLocation ? getFullLocationName(transferSourceLocation) : 'Source non renseignée'}</p>
                                        <p className="mt-2 text-2xl font-black text-blue-700">{transferSourceAvailable.toLocaleString('fr-FR')}</p>
                                        <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Disponible</p>
                                    </div>
                                </div>
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">2 · Destination exploitable</label>
                                    <select
                                        className={`w-full rounded-xl border p-3 font-bold outline-none focus:ring-2 focus:ring-blue-500 ${
                                            transferTargetQuality && !transferTargetQuality.exploitable
                                                ? 'border-red-200 bg-red-50 text-red-700'
                                                : 'border-slate-200 bg-white text-slate-700'
                                        }`}
                                        value={transferData.targetLocId} onChange={e=>setTransferData({...transferData, targetLocId: e.target.value})}
                                    >
                                        <option value="">-- Choisir un rack, casier ou emplacement atelier --</option>
                                        {operationTargetLocations.map(l => (
                                            <option key={l.id} value={l.id} disabled={l.id === transferData.sourceLocId}>
                                                {getFullLocationName(l)}
                                            </option>
                                        ))}
                                    </select>
                                    {transferTargetQuality && (
                                        <div className={`mt-2 rounded-xl border p-3 text-xs font-bold ${
                                            transferTargetQuality.exploitable
                                                ? 'border-blue-200 bg-blue-50 text-blue-700'
                                                : 'border-red-200 bg-red-50 text-red-700'
                                        }`}>
                                            {transferTargetQuality.exploitable
                                                ? `Destination exploitable atelier · ${transferTargetQuality.role}`
                                                : `Destination non exploitable : ${(transferTargetQuality.issues || []).join(', ') || transferTargetQuality.role}`}
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-black text-blue-600 uppercase tracking-widest mb-1.5">3 · Quantité à transférer</label>
                                    <input
                                        type="number"
                                        min="0"
                                        max={transferSourceAvailable || undefined}
                                        className={`w-full rounded-xl border p-3 font-black text-2xl text-center outline-none focus:ring-2 focus:ring-blue-500 ${
                                            transferData.qty && !transferQuantityValid
                                                ? 'border-red-200 bg-red-50 text-red-700'
                                                : 'border-blue-200 bg-blue-50 text-blue-700'
                                        }`}
                                        value={transferData.qty} onChange={e=>setTransferData({...transferData, qty: e.target.value})} placeholder="0"
                                        autoFocus
                                        onKeyDown={e => e.key === 'Enter' && !transferBlocked && submitTransfer()}
                                    />
                                    {transferData.qty && !transferQuantityValid && (
                                        <p className="mt-2 text-xs font-bold text-red-600">
                                            Quantité invalide ou supérieure au disponible ({transferSourceAvailable.toLocaleString('fr-FR')}).
                                        </p>
                                    )}
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Commentaire transfert</label>
                                    <input
                                        value={transferData.comment}
                                        onChange={e=>setTransferData({...transferData, comment: e.target.value})}
                                        className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                                        placeholder="Ex: regroupement rack, préparation inventaire..."
                                    />
                                </div>
                            </div>

                            <div className="rounded-2xl border border-slate-200 bg-white p-4">
                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Confirmation</p>
                                <p className="mt-1 text-sm font-bold text-slate-600">
                                    {transferBlocked
                                        ? 'Complétez une destination exploitable et une quantité disponible avant validation.'
                                        : `${Number(transferData.qty).toLocaleString('fr-FR')} unité(s) de ${transferData.variant?.reference} seront transférées vers ${getFullLocationName(transferTargetLocation)}.`}
                                </p>
                            </div>

                            <button onClick={submitTransfer} disabled={transferBlocked} className="w-full py-4 bg-blue-600 disabled:bg-slate-300 disabled:cursor-not-allowed hover:bg-blue-500 text-white rounded-xl font-black shadow-md flex justify-center items-center gap-2 mt-2">
                                Valider le transfert
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* -------- RECEPTION MODAL -------- */}
            {showReceptionModal && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl p-6 max-w-3xl w-full border border-slate-100">
                        <div className="flex items-center gap-3 mb-5 border-b border-slate-100 pb-4">
                            <div className="w-12 h-12 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 shadow-inner">
                                <Truck className="w-6 h-6" />
                            </div>
                            <div>
                                <p className="text-[10px] uppercase tracking-[0.24em] font-black text-emerald-600">Réception stock guidée</p>
                                <h3 className="font-black text-2xl text-slate-800">Ranger une entrée dans un emplacement clair</h3>
                                <p className="text-sm font-medium text-slate-500">Article → emplacement final → quantité → lot/commentaire → mouvement tracé.</p>
                            </div>
                            <button onClick={()=>setShowReceptionModal(false)} className="ml-auto text-slate-400 hover:bg-slate-100 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="space-y-5">
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                                {[
                                    ['1', 'Article', Boolean(receptionData.variant)],
                                    ['2', 'Emplacement', Boolean(receptionTargetQuality?.exploitable)],
                                    ['3', 'Quantité', receptionQuantityValid],
                                    ['4', 'Confirmer', !receptionBlocked],
                                ].map(([step, label, done]) => (
                                    <div key={step} className={`rounded-2xl border p-3 ${done ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-slate-50 text-slate-500'}`}>
                                        <p className="text-[10px] uppercase tracking-widest font-black">Étape {step}</p>
                                        <p className="mt-1 font-black">{done ? '✓ ' : ''}{label}</p>
                                    </div>
                                ))}
                            </div>

                            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 flex items-center justify-between">
                                    <span>1 · Article à réceptionner</span>
                                </label>
                                <div className="mb-2 relative">
                                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                                    <input
                                        type="text"
                                        placeholder="Rechercher (Nom, Réf, Gencod)..."
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 pl-10 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-emerald-500"
                                        value={receptionSearch}
                                        onChange={(e) => setReceptionSearch(e.target.value)}
                                    />
                                </div>
                                <select
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-700 outline-none focus:ring-2 focus:ring-emerald-500"
                                    onChange={e => {
                                        const v = products.flatMap(p => p.variants).find(vx => vx.id === parseInt(e.target.value));
                                        setReceptionData({...receptionData, variant: v});
                                    }}
                                    value={receptionData.variant?.id || ''}
                                >
                                    <option value="">-- Choisir parmi les résultats --</option>
                                    {products.map(p => {
                                        const filteredVariants = p.variants.filter(v =>
                                            !receptionSearch
                                            || p.name.toLowerCase().includes(receptionSearch.toLowerCase())
                                            || p.reference_base.toLowerCase().includes(receptionSearch.toLowerCase())
                                            || v.reference.toLowerCase().includes(receptionSearch.toLowerCase())
                                            || (v.barcode && v.barcode.includes(receptionSearch))
                                        );
                                        if (filteredVariants.length === 0) return null;
                                        return (
                                            <optgroup key={p.id} label={p.name}>
                                                {filteredVariants.map(v => <option key={v.id} value={v.id}>{v.reference} ({v.color || 'Std'})</option>)}
                                            </optgroup>
                                        );
                                    })}
                                </select>
                                {receptionData.variant && (
                                    <div className="mt-3 rounded-xl border border-emerald-100 bg-white p-3">
                                        <p className="text-sm font-black text-slate-900">
                                            {receptionVariantContext.product?.name || 'Article sélectionné'}
                                        </p>
                                        <p className="mt-1 text-xs font-mono font-bold text-slate-500">
                                            {receptionData.variant.reference}
                                            {receptionVariantContext.product?.supplier ? ` · ${receptionVariantContext.product.supplier}` : ''}
                                        </p>
                                    </div>
                                )}
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">2 · Emplacement final obligatoire</label>
                                    <select
                                        className={`w-full rounded-xl border p-3 font-bold outline-none focus:ring-2 focus:ring-emerald-500 ${
                                            receptionTargetQuality && !receptionTargetQuality.exploitable
                                                ? 'border-red-200 bg-red-50 text-red-700'
                                                : 'border-slate-200 bg-slate-50 text-slate-700'
                                        }`}
                                        value={receptionData.targetLocId} onChange={e=>setReceptionData({...receptionData, targetLocId: e.target.value})}
                                    >
                                        <option value="">- Choisir un rack, casier ou emplacement atelier -</option>
                                        {operationTargetLocations.map(l => (
                                            <option key={l.id} value={l.id}>
                                                {getFullLocationName(l)}
                                            </option>
                                        ))}
                                    </select>
                                    {receptionTargetQuality && (
                                        <div className={`mt-2 rounded-xl border p-3 text-xs font-bold ${
                                            receptionTargetQuality.exploitable
                                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                                : 'border-red-200 bg-red-50 text-red-700'
                                        }`}>
                                            {receptionTargetQuality.exploitable
                                                ? `Emplacement exploitable atelier · ${receptionTargetQuality.role}`
                                                : `Emplacement non exploitable : ${(receptionTargetQuality.issues || []).join(', ') || receptionTargetQuality.role}`}
                                        </div>
                                    )}
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-emerald-500 uppercase tracking-widest mb-1.5">3 · Quantité reçue</label>
                                    <input
                                        type="number"
                                        className="w-full bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl p-3 font-black text-2xl text-center outline-none focus:ring-2 focus:ring-emerald-500 shadow-inner placeholder-emerald-300"
                                        value={receptionData.qty} onChange={e=>setReceptionData({...receptionData, qty: e.target.value})} placeholder="0"
                                    />
                                    {!receptionQuantityValid && receptionData.qty && (
                                        <p className="mt-2 text-xs font-bold text-red-600">La quantité doit être supérieure à zéro.</p>
                                    )}
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">4 · Lot / BL / repère fournisseur</label>
                                    <input
                                        value={receptionData.lot}
                                        onChange={e=>setReceptionData({...receptionData, lot: e.target.value})}
                                        className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-emerald-500"
                                        placeholder="Ex: BL-2026-0042, lot fournisseur..."
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Commentaire réception</label>
                                    <input
                                        value={receptionData.comment}
                                        onChange={e=>setReceptionData({...receptionData, comment: e.target.value})}
                                        className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-emerald-500"
                                        placeholder="Ex: réception complète, contrôle visuel OK..."
                                    />
                                </div>
                            </div>

                            <div className="rounded-2xl border border-slate-200 bg-white p-4">
                                <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Confirmation</p>
                                <p className="mt-1 text-sm font-bold text-slate-600">
                                    {receptionBlocked
                                        ? 'Complétez l’article, l’emplacement exploitable et la quantité avant validation.'
                                        : `${Number(receptionData.qty).toLocaleString('fr-FR')} unité(s) de ${receptionData.variant?.reference} seront rangées dans ${getFullLocationName(receptionTargetLocation)}.`}
                                </p>
                            </div>

                            <button onClick={submitReception} disabled={receptionBlocked} className="w-full py-4 mt-2 bg-emerald-600 disabled:bg-slate-300 disabled:cursor-not-allowed hover:bg-emerald-500 text-white rounded-xl font-black shadow-md flex justify-center items-center gap-2 text-lg">
                                Valider l'entrée en stock
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* -------- CUSTOMER ISSUE MODAL -------- */}
            {showCustomerIssueModal && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-xl w-full border border-slate-100">
                        <div className="flex items-center gap-3 mb-6 border-b border-slate-100 pb-4">
                            <div className="w-12 h-12 rounded-full bg-slate-900 flex items-center justify-center text-white shadow-inner">
                                <ArrowRight className="w-6 h-6" />
                            </div>
                            <div>
                                <h3 className="font-black text-2xl text-slate-800">Sortie stock manuelle</h3>
                                <p className="text-sm font-medium text-slate-500">Débiter un stock hors devis/BL, avec motif obligatoire.</p>
                            </div>
                            <button onClick={()=>setShowCustomerIssueModal(false)} className="ml-auto text-slate-400 hover:bg-slate-100 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 mb-5 text-sm font-bold text-amber-800">
                            Pour une vente signée, utilisez plutôt la fiche devis : elle créera la sortie client et le bon de livraison liés.
                            Cette sortie est réservée aux cas exceptionnels : casse, prélèvement client sans devis, régularisation ou don.
                        </div>

                        <div className="space-y-5">
                            <div>
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">
                                    Article à sortir
                                </label>
                                <div className="mb-2 relative">
                                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                                    <input
                                        type="text"
                                        placeholder="Rechercher (Nom, Réf, Gencod)..."
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-2.5 pl-10 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-slate-900"
                                        value={customerIssueSearch}
                                        onChange={(e) => setCustomerIssueSearch(e.target.value)}
                                    />
                                </div>
                                <select
                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-700 outline-none focus:ring-2 focus:ring-slate-900"
                                    onChange={e => {
                                        const v = products.flatMap(p => p.variants || []).find(vx => vx.id === parseInt(e.target.value));
                                        setCustomerIssueData({...customerIssueData, variant: v});
                                    }}
                                    value={customerIssueData.variant?.id || ''}
                                >
                                    <option value="">-- Choisir parmi les résultats --</option>
                                    {products
                                        .filter(p => (p.product_type || 'stockable').toLowerCase() !== 'service')
                                        .map(p => {
                                            const filteredVariants = (p.variants || []).filter(v =>
                                                !customerIssueSearch
                                                || p.name.toLowerCase().includes(customerIssueSearch.toLowerCase())
                                                || p.reference_base.toLowerCase().includes(customerIssueSearch.toLowerCase())
                                                || v.reference.toLowerCase().includes(customerIssueSearch.toLowerCase())
                                                || (v.barcode && v.barcode.includes(customerIssueSearch))
                                            );
                                            if (filteredVariants.length === 0) return null;
                                            return (
                                                <optgroup key={p.id} label={p.name}>
                                                    {filteredVariants.map(v => <option key={v.id} value={v.id}>{v.reference} ({v.color || 'Std'})</option>)}
                                                </optgroup>
                                            );
                                        })}
                                </select>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Sortir depuis</label>
                                    <select
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-700 outline-none focus:ring-2 focus:ring-slate-900"
                                        value={customerIssueData.sourceLocId} onChange={e=>setCustomerIssueData({...customerIssueData, sourceLocId: e.target.value})}
                                    >
                                        <option value="">- Emplacement physique -</option>
                                        {locations.filter(l => l.usage === 'internal').map(l => (
                                            <option key={l.id} value={l.id}>{getFullLocationName(l)}</option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-red-500 uppercase tracking-widest mb-1.5">Quantité à sortir</label>
                                    <input
                                        type="number"
                                        className="w-full bg-red-50 border border-red-200 text-red-700 rounded-xl p-3 font-black text-2xl text-center outline-none focus:ring-2 focus:ring-red-500 shadow-inner placeholder-red-300"
                                        value={customerIssueData.qty} onChange={e=>setCustomerIssueData({...customerIssueData, qty: e.target.value})} placeholder="0"
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Motif obligatoire</label>
                                <textarea
                                    className="w-full min-h-[92px] bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-700 outline-none focus:ring-2 focus:ring-slate-900"
                                    value={customerIssueData.reason}
                                    onChange={e=>setCustomerIssueData({...customerIssueData, reason: e.target.value})}
                                    placeholder="Ex: remise client comptoir, casse constatée, régularisation inventaire..."
                                />
                            </div>

                            <button
                                onClick={submitCustomerIssue}
                                disabled={!customerIssueData.variant || !customerIssueData.sourceLocId || !customerIssueData.qty || !customerIssueData.reason.trim()}
                                className="w-full py-4 mt-2 bg-slate-900 disabled:bg-slate-300 disabled:cursor-not-allowed hover:bg-slate-800 text-white rounded-xl font-black shadow-md flex justify-center items-center gap-2 text-lg"
                            >
                                <ArrowRight className="w-5 h-5" />
                                Valider la sortie stock
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* -------- SUPPLIER RESOLUTION ASSISTANT -------- */}
            {showSupplierResolutionModal && selectedProduct && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-2xl w-full border border-slate-100">
                        <div className="flex items-start gap-3 mb-6 border-b border-slate-100 pb-4">
                            <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center text-red-600 shadow-inner">
                                <Truck className="w-6 h-6" />
                            </div>
                            <div>
                                <p className="text-[10px] uppercase tracking-[0.24em] font-black text-red-600">Assistant fournisseur</p>
                                <h3 className="font-black text-2xl text-slate-800">Débloquer le réapprovisionnement</h3>
                                <p className="text-sm font-medium text-slate-500">
                                    Créez ou rapprochez le fournisseur, puis rattachez la fiche article pour relancer le calcul réappro.
                                </p>
                            </div>
                            <button onClick={()=>setShowSupplierResolutionModal(false)} className="ml-auto text-slate-400 hover:bg-slate-100 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 mb-5">
                            <p className="text-xs font-black uppercase tracking-widest text-red-700">Article à débloquer</p>
                            <p className="mt-1 text-lg font-black text-red-950">{selectedProduct.name}</p>
                            <p className="mt-1 text-xs font-mono font-black text-red-700">
                                {activeSupplierFixContext?.reference || selectedProduct.reference_base} · fournisseur actuel : {selectedProduct.supplier || 'non renseigné'}
                            </p>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <button
                                type="button"
                                onClick={() => setSupplierResolutionForm({...supplierResolutionForm, mode: 'link'})}
                                className={`rounded-2xl border p-4 text-left ${
                                    supplierResolutionForm.mode === 'link'
                                        ? 'border-blue-300 bg-blue-50 text-blue-900'
                                        : 'border-slate-200 bg-slate-50 text-slate-600'
                                }`}
                            >
                                <p className="text-[10px] font-black uppercase tracking-widest">Option 1</p>
                                <p className="mt-1 font-black">Rapprocher un fournisseur existant</p>
                                <p className="mt-1 text-xs font-bold opacity-75">À privilégier pour CORTIZO, TECHNAL/HYDRO, GEZE…</p>
                            </button>
                            <button
                                type="button"
                                onClick={() => setSupplierResolutionForm({...supplierResolutionForm, mode: 'create'})}
                                className={`rounded-2xl border p-4 text-left ${
                                    supplierResolutionForm.mode === 'create'
                                        ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                                        : 'border-slate-200 bg-slate-50 text-slate-600'
                                }`}
                            >
                                <p className="text-[10px] font-black uppercase tracking-widest">Option 2</p>
                                <p className="mt-1 font-black">Créer le fournisseur détecté</p>
                                <p className="mt-1 text-xs font-bold opacity-75">À utiliser seulement si le fournisseur n’existe pas encore.</p>
                            </button>
                        </div>

                        <div className="mt-5 space-y-4">
                            <div>
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Fournisseur cible</label>
                                {supplierResolutionForm.mode === 'link' ? (
                                    <select
                                        value={supplierResolutionForm.supplierName}
                                        onChange={e => setSupplierResolutionForm({...supplierResolutionForm, supplierName: e.target.value})}
                                        className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                                    >
                                        <option value="">-- Choisir dans le référentiel --</option>
                                        {supplierDirectory.filter(supplier => supplier.is_active !== false).map(supplier => (
                                            <option key={supplier.id || supplier.name} value={supplier.name}>{supplier.name}</option>
                                        ))}
                                    </select>
                                ) : (
                                    <input
                                        value={supplierResolutionForm.supplierName}
                                        onChange={e => setSupplierResolutionForm({...supplierResolutionForm, supplierName: e.target.value})}
                                        className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-bold text-slate-700 outline-none focus:ring-2 focus:ring-emerald-500"
                                        placeholder="Ex: CORTIZO, GEZE, TECHNAL/HYDRO..."
                                    />
                                )}
                            </div>

                            <label className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                <input
                                    type="checkbox"
                                    checked={supplierResolutionForm.applySimilar}
                                    onChange={e => setSupplierResolutionForm({...supplierResolutionForm, applySimilar: e.target.checked})}
                                    className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                />
                                <span>
                                    <span className="block text-sm font-black text-slate-800">
                                        Appliquer aussi aux références similaires visibles
                                    </span>
                                    <span className="mt-1 block text-xs font-bold text-slate-500">
                                        {supplierResolutionSimilarProducts.length} fiche(s) candidate(s) avec fournisseur/référence proche. À cocher seulement si le rapprochement est sûr.
                                    </span>
                                </span>
                            </label>

                            {supplierResolutionForm.applySimilar && supplierResolutionSimilarProducts.length > 0 && (
                                <div className="max-h-32 overflow-auto rounded-2xl border border-slate-200 bg-white p-3">
                                    {supplierResolutionSimilarProducts.slice(0, 12).map(product => (
                                        <p key={product.id} className="text-xs font-bold text-slate-500 py-1">
                                            {product.reference_base} · {product.name}
                                        </p>
                                    ))}
                                </div>
                            )}

                            <textarea
                                value={supplierResolutionForm.notes}
                                onChange={e => setSupplierResolutionForm({...supplierResolutionForm, notes: e.target.value})}
                                className="w-full min-h-[82px] rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                                placeholder="Commentaire de rapprochement fournisseur..."
                            />

                            <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4 text-sm font-bold text-blue-800">
                                Après validation, revenez sur Stock à risque : la ligne doit passer de “bloquée” à “Créer demande d’achat” si le fournisseur est actif.
                            </div>

                            <button
                                type="button"
                                onClick={submitSupplierResolution}
                                disabled={supplierResolutionSaving || !supplierResolutionForm.supplierName.trim()}
                                className="w-full rounded-xl bg-slate-900 px-5 py-4 text-sm font-black text-white shadow-md hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed"
                            >
                                {supplierResolutionSaving
                                    ? 'Rapprochement en cours...'
                                    : `Valider pour ${supplierResolutionForm.applySimilar ? supplierResolutionSimilarProducts.length + 1 : 1} fiche(s)`}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* -------- EDIT PRODUCT MODAL -------- */}
            {showEditProductModal && editProductForm && (
                <div
                    className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
                    onPaste={e => handlePaste(e, setEditProductForm, editProductForm)}
                >
                    <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-lg w-full border border-slate-100">
                        <div className="flex justify-between items-center mb-6">
                            <h3 className="font-black text-2xl">Modifier Famille</h3>
                            <button onClick={()=>setShowEditProductModal(false)} className="bg-slate-100 hover:bg-slate-200 p-2 rounded-full text-slate-500"><X className="w-5 h-5"/></button>
                        </div>
                        <div className="space-y-4">
                            {editProductForm.qualification_source && (
                                <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
                                    <div className="flex items-start justify-between gap-3">
                                        <div>
                                            <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">Assistant qualification</p>
                                            <p className="mt-1 text-sm font-black text-blue-950">Source détectée : {editProductForm.qualification_source}</p>
                                            <p className="mt-1 text-xs font-bold text-blue-700">
                                                Complétez fournisseur, famille, unité et statut avant exploitation stock/atelier.
                                            </p>
                                        </div>
                                        <span className="rounded-xl bg-white px-3 py-2 text-[10px] font-black uppercase tracking-widest text-blue-700 shadow-sm">
                                            Fiche guidée
                                        </span>
                                    </div>
                                    {editProductActivationIssues.length > 0 && (
                                        <div className="mt-3 flex flex-wrap gap-1.5">
                                            {editProductActivationIssues.map(item => (
                                                <span key={item} className="rounded-lg border border-blue-200 bg-white px-2 py-1 text-[9px] font-black uppercase tracking-wide text-blue-700">
                                                    À compléter : {item}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Réf Parent</label>
                                <input value={editProductForm.reference_base} onChange={e=>setEditProductForm({...editProductForm, reference_base: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl" />
                            </div>
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Nom Long</label>
                                <input value={editProductForm.name} onChange={e=>setEditProductForm({...editProductForm, name: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl" />
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Famille / catégorie</label>
                                    <select value={editProductForm.category} onChange={e=>setEditProductForm({...editProductForm, category: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold">
                                        <option value="">Sélectionner...</option>
                                        {catalogCategoryOptions.map(category => <option key={category} value={category}>{category}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Matière</label>
                                    <select value={editProductForm.material_type} onChange={e=>setEditProductForm({...editProductForm, material_type: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold">
                                        <option value="">Sélectionner...</option>
                                        {materialOptions.map(material => <option key={material} value={material}>{material}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Unité</label>
                                    <select value={editProductForm.unit} onChange={e=>setEditProductForm({...editProductForm, unit: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold">
                                        <option value="">Sélectionner...</option>
                                        {stockUnitOptions.map(unit => <option key={unit} value={unit}>{unit}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Fournisseur</label>
                                    <select value={editProductForm.supplier} onChange={e=>setEditProductForm({...editProductForm, supplier: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold">
                                        <option value="">Aucun / à qualifier</option>
                                        {editProductForm.supplier && !supplierOptions.includes(editProductForm.supplier) && <option value={editProductForm.supplier}>{editProductForm.supplier}</option>}
                                        {supplierOptions.map(supplier => <option key={supplier} value={supplier}>{supplier}</option>)}
                                    </select>
                                </div>
                            </div>
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Gammes Compatibles (Séparées par virgule)</label>
                                <input value={editProductForm.compatible_series} onChange={e=>setEditProductForm({...editProductForm, compatible_series: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl" />
                            </div>
                            <div className="rounded-xl border border-blue-100 bg-blue-50 p-3">
                                <label className="text-xs font-black text-blue-800 mb-1 block">Statut catalogue</label>
                                <select value={editProductForm.catalog_status} onChange={e=>setEditProductForm({...editProductForm, catalog_status: e.target.value})} className="w-full rounded-xl border border-blue-100 bg-white p-3 text-sm font-black text-blue-900">
                                    {editProductAllowedStatuses.map(status => (
                                        <option key={status} value={status}>{CATALOG_STATUS_META[status]?.label || status}</option>
                                    ))}
                                    {!CATALOG_STATUS_META[editProductForm.catalog_status] && <option value={editProductForm.catalog_status}>{editProductForm.catalog_status}</option>}
                                </select>
                                <p className="mt-2 text-xs font-bold text-blue-600">
                                    Passez en actif seulement quand la référence, la famille, l’unité, le fournisseur et les seuils sont fiables.
                                </p>
                                {editProductStatusChanged && (
                                    <div className="mt-3 rounded-xl border border-blue-100 bg-white p-3">
                                        <label className="mb-1 block text-xs font-black text-blue-800">
                                            {editProductNeedsReason ? 'Motif obligatoire' : 'Commentaire de qualification'}
                                        </label>
                                        <textarea
                                            value={editProductForm.qualification_reason}
                                            onChange={e=>setEditProductForm({...editProductForm, qualification_reason: e.target.value})}
                                            className="w-full min-h-[82px] rounded-xl border border-blue-100 bg-blue-50 p-3 text-sm font-bold text-blue-950 outline-none focus:ring-2 focus:ring-blue-500"
                                            placeholder={editProductNeedsReason ? 'Expliquez pourquoi la fiche est bloquée ou archivée…' : 'Ex: famille, fournisseur, unité et seuils contrôlés.'}
                                        />
                                        {editProductTargetStatus === 'ACTIVE' && editProductActivationIssues.length > 0 && (
                                            <p className="mt-2 text-xs font-black text-red-600">
                                                Activation verrouillée : complétez d’abord les champs listés ci-dessus.
                                            </p>
                                        )}
                                    </div>
                                )}
                            </div>
                            <div className="col-span-2 border-t border-slate-100 my-2 pt-4 flex gap-4">
                                <div className="flex-1">
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Type d'Article</label>
                                    <select value={editProductForm.product_type} onChange={e=>setEditProductForm({...editProductForm, product_type: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700">
                                        <option value="stockable">Article Stockable (Inventaire)</option>
                                        <option value="consumable">Consommable (Sans suivi fin)</option>
                                        <option value="service">Service (Pose, Main d'oeuvre)</option>
                                    </select>
                                </div>
                                <div className="flex-1">
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Image Produit (Optionnel)</label>
                                    <input type="file" accept="image/*" onChange={e => handleFileInput(e, setEditProductForm, editProductForm, 'image_url')} className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl" />
                                    {editProductForm.image_url && <p className="text-xs text-emerald-500 mt-1 font-bold">Image chargée ✓</p>}
                                </div>
                                <div className="flex-1">
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Fiche Technique (PDF)</label>
                                    <input type="file" accept="application/pdf,image/*" onChange={e => handleFileInput(e, setEditProductForm, editProductForm, 'technical_doc_url')} className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl" />
                                    {editProductForm.technical_doc_url && <p className="text-xs text-blue-500 mt-1 font-bold">Doc chargée ✓</p>}
                                </div>
                            </div>
                            <div className="col-span-2 flex items-center bg-slate-50 border border-slate-200 rounded-xl px-4 mt-2 py-2">
                                <label className="flex items-center gap-3 cursor-pointer w-full">
                                    <input type="checkbox" checked={editProductForm.available_in_pos} onChange={e=>setEditProductForm({...editProductForm, available_in_pos: e.target.checked})} className="w-5 h-5 rounded border-slate-300 text-blue-600 focus:ring-blue-500" />
                                    <span className="font-bold text-sm text-slate-700">Visible dans l'Application Vente (PDV)</span>
                                </label>
                            </div>

                        </div>
                        <button
                            onClick={submitEditProduct}
                            disabled={editProductSaveBlocked}
                            className="w-full mt-6 py-4 bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-xl font-black text-lg shadow-lg"
                        >
                            {editProductStatusChanged ? 'Enregistrer et tracer le statut' : 'Enregistrer'}
                        </button>
                    </div>
                </div>
            )}

            {/* -------- EDIT VARIANT MODAL -------- */}
            {showEditVariantModal && editVariantForm && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-lg w-full border border-slate-100">
                        <div className="flex justify-between items-center mb-6">
                            <h3 className="font-black text-2xl">Modifier Variante</h3>
                            <button onClick={()=>setShowEditVariantModal(false)} className="bg-slate-100 hover:bg-slate-200 p-2 rounded-full text-slate-500"><X className="w-5 h-5"/></button>
                        </div>
                        <div className="space-y-4">
                            <div>
                                <label className="text-xs font-black text-emerald-500 mb-1 block">Référence Exacte (Interne)</label>
                                <input value={editVariantForm.reference} onChange={e=>setEditVariantForm({...editVariantForm, reference: e.target.value})} className="w-full p-3 bg-emerald-50 text-emerald-700 font-bold border border-emerald-200 rounded-xl" />
                            </div>
                            <div>
                                <label className="text-xs font-black text-blue-500 mb-1 block">Code Barre / EAN13</label>
                                <input value={editVariantForm.barcode} onChange={e=>setEditVariantForm({...editVariantForm, barcode: e.target.value})} className="w-full p-3 bg-blue-50 text-blue-700 font-mono border border-blue-200 rounded-xl" placeholder="Scanner..." />
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Réf fournisseur</label>
                                    <input value={editVariantForm.supplier_reference} onChange={e=>setEditVariantForm({...editVariantForm, supplier_reference: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Longueur / unité</label>
                                    <input type="number" value={editVariantForm.length_per_unit} onChange={e=>setEditVariantForm({...editVariantForm, length_per_unit: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" placeholder="6500" />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Couleur</label>
                                    <input list="specs-list" value={editVariantForm.color} onChange={e=>setEditVariantForm({...editVariantForm, color: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl uppercase" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Finition</label>
                                    <input value={editVariantForm.finish} onChange={e=>setEditVariantForm({...editVariantForm, finish: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl" placeholder="Anodisé, laqué..." />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Conditionnement</label>
                                    <input value={editVariantForm.conditioning} onChange={e=>setEditVariantForm({...editVariantForm, conditioning: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl" placeholder="Carton, palette, lot..." />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Unités / conditionnement</label>
                                    <input type="number" min="0" value={editVariantForm.units_per_package} onChange={e=>setEditVariantForm({...editVariantForm, units_per_package: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Prix Achat (€)</label>
                                    <input type="number" value={editVariantForm.cost_price} onChange={e=>setEditVariantForm({...editVariantForm, cost_price: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Seuil d'alerte (Qté)</label>
                                    <input type="number" value={editVariantForm.min_threshold} onChange={e=>setEditVariantForm({...editVariantForm, min_threshold: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                            </div>
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Emplacement cible indicatif</label>
                                <input
                                    list="stock-location-paths"
                                    value={editVariantForm.location}
                                    onChange={e=>setEditVariantForm({...editVariantForm, location: e.target.value})}
                                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl uppercase"
                                    placeholder="Ex: Magasin > Rack ALU > Casier A1"
                                />
                                <p className="mt-1 text-xs font-bold text-slate-400">
                                    Pour le stock réel, privilégier réception, transfert ou inventaire physique sur une zone existante.
                                </p>
                            </div>
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Image Spécifique Variante (Optionnel)</label>
                                <input type="file" accept="image/*" onChange={e => handleFileInput(e, setEditVariantForm, editVariantForm, 'image_url')} className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl" />
                                {editVariantForm.image_url && <p className="text-xs text-emerald-500 mt-1 font-bold">Image chargée ✓</p>}
                            </div>
                        </div>
                        <button onClick={submitEditVariant} className="w-full mt-6 py-4 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-black text-lg shadow-lg mb-6">Enregistrer Modifications</button>

                        <div className="border-t border-slate-200 pt-6">
                            <ChatterWidget modelName="variant" recordId={editVariantForm.id} />
                        </div>
                    </div>
                </div>
            )}

            {/* -------- ADD VARIANT MODAL -------- */}
            {showAddVariantModal && addVariantForm && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-lg w-full border border-slate-100">
                        <div className="flex justify-between items-center mb-6">
                            <div>
                                <h3 className="font-black text-2xl">Nouvelle Déclinaison</h3>
                                <p className="text-sm font-bold text-slate-500">Pour : {addVariantForm.productName}</p>
                            </div>
                            <button onClick={()=>setShowAddVariantModal(false)} className="bg-slate-100 hover:bg-slate-200 p-2 rounded-full text-slate-500"><X className="w-5 h-5"/></button>
                        </div>
                        <div className="space-y-4">
                            <div>
                                <label className="text-xs font-black text-emerald-500 mb-1 block">Référence Exacte (Interne)</label>
                                <input autoFocus value={addVariantForm.reference} onChange={e=>setAddVariantForm({...addVariantForm, reference: e.target.value})} className="w-full p-3 bg-emerald-50 text-emerald-700 font-bold border border-emerald-200 rounded-xl" />
                            </div>
                            <div>
                                <label className="text-xs font-black text-blue-500 mb-1 block">Code Barre / EAN13</label>
                                <input value={addVariantForm.barcode} onChange={e=>setAddVariantForm({...addVariantForm, barcode: e.target.value})} className="w-full p-3 bg-blue-50 text-blue-700 font-mono border border-blue-200 rounded-xl" placeholder="Scanner..." />
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Couleur</label>
                                    <input list="specs-list" value={addVariantForm.color} onChange={e=>setAddVariantForm({...addVariantForm, color: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl uppercase" placeholder="RAL 9016" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Finition</label>
                                    <input value={addVariantForm.finish} onChange={e=>setAddVariantForm({...addVariantForm, finish: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl" placeholder="Anodisé" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Réf fournisseur</label>
                                    <input value={addVariantForm.supplier_reference} onChange={e=>setAddVariantForm({...addVariantForm, supplier_reference: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Longueur / unité</label>
                                    <input type="number" min="0" step="0.001" value={addVariantForm.length_per_unit} onChange={e=>setAddVariantForm({...addVariantForm, length_per_unit: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Conditionnement</label>
                                    <input value={addVariantForm.conditioning} onChange={e=>setAddVariantForm({...addVariantForm, conditioning: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Unités / conditionnement</label>
                                    <input type="number" min="0" value={addVariantForm.units_per_package} onChange={e=>setAddVariantForm({...addVariantForm, units_per_package: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Prix Achat (€)</label>
                                    <input type="number" value={addVariantForm.cost_price} onChange={e=>setAddVariantForm({...addVariantForm, cost_price: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-slate-400 mb-1 block">Seuil d'alerte (Qté)</label>
                                    <input type="number" value={addVariantForm.min_threshold} onChange={e=>setAddVariantForm({...addVariantForm, min_threshold: e.target.value})} className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-mono" />
                                </div>
                            </div>
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Emplacement cible indicatif</label>
                                <input
                                    list="stock-location-paths"
                                    value={addVariantForm.location}
                                    onChange={e=>setAddVariantForm({...addVariantForm, location: e.target.value})}
                                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl uppercase"
                                    placeholder="Ex: Magasin > Rack ALU > Casier A1"
                                />
                                <p className="mt-1 text-xs font-bold text-slate-400">
                                    Cette indication aide la fiche produit ; les quantités réelles restent pilotées par réception, transfert et comptage.
                                </p>
                            </div>
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Image Spécifique Variante (Optionnel)</label>
                                <input type="file" accept="image/*" onChange={e => handleFileInput(e, setAddVariantForm, addVariantForm, 'image_url')} className="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl" />
                                {addVariantForm.image_url && <p className="text-xs text-emerald-500 mt-1 font-bold">Image chargée ✓</p>}
                            </div>
                        </div>
                        <button onClick={submitAddVariant} className="w-full mt-6 py-4 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-black text-lg shadow-lg">Ajouter au catalogue</button>
                    </div>
                </div>
            )}

            {/* -------- NEW PRODUCT MODAL (QUICK) -------- */}
            {showNewProductModal && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 backdrop-blur-sm sm:p-4"
                    onPaste={e => handlePaste(e, setNewProductForm, newProductForm)}
                >
                    <div className="flex max-h-[calc(100vh-1rem)] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl sm:max-h-[calc(100vh-2rem)]">
                        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 px-4 py-4 sm:px-6">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-widest text-blue-600">Catalogue articles</p>
                                <h3 className="mt-1 text-xl font-black text-slate-900">
                                    {newProductForm.product_type === 'service' ? 'Nouvelle prestation' : 'Nouvel article'}
                                </h3>
                                <p className="mt-1 text-sm font-semibold text-slate-500">
                                    Créez la fiche article et sa première variante sans mouvementer le stock.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowNewProductModal(false)}
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500 hover:bg-slate-200"
                                aria-label="Fermer"
                            >
                                <X className="h-5 w-5"/>
                            </button>
                        </div>

                        <div className="shrink-0 border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
                            <div className="inline-flex w-full rounded-lg border border-slate-200 bg-white p-1 sm:w-auto">
                                {[
                                    ['stockable', 'Article stocké'],
                                    ['consumable', 'Consommable'],
                                    ['service', 'Prestation'],
                                ].map(([value, label]) => (
                                    <button
                                        key={value}
                                        type="button"
                                        onClick={() => {
                                            const nextForm = defaultNewProductForm(value);
                                            setNewProductForm({
                                                ...nextForm,
                                                reference_base: newProductForm.reference_base,
                                                name: newProductForm.name,
                                            });
                                        }}
                                        className={`min-w-0 flex-1 rounded-md px-3 py-2 text-sm font-black transition-colors sm:flex-none ${
                                            newProductForm.product_type === value
                                                ? 'bg-slate-900 text-white'
                                                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                                        }`}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
                            <div className="space-y-7">
                                <section>
                                    <div className="mb-4 flex items-center gap-3">
                                        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                                            <Package className="h-4 w-4" />
                                        </div>
                                        <div>
                                            <h4 className="font-black text-slate-900">Identité article</h4>
                                            <p className="text-xs font-semibold text-slate-500">Référencement et classement dans le catalogue.</p>
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
                                        <div className="xl:col-span-1">
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Référence famille *</label>
                                            <input
                                                value={newProductForm.reference_base}
                                                onChange={e => setNewProductForm({...newProductForm, reference_base: e.target.value})}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono font-bold uppercase text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                                placeholder="CORTIZO:202004"
                                            />
                                        </div>
                                        <div className="md:col-span-1 xl:col-span-3">
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Désignation commerciale *</label>
                                            <input
                                                value={newProductForm.name}
                                                onChange={e => setNewProductForm({...newProductForm, name: e.target.value})}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-bold text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                                placeholder="Dormant 70 mm, paumelle, joint..."
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">
                                                {newProductForm.product_type === 'service' ? 'Famille de prestation *' : 'Famille / catégorie *'}
                                            </label>
                                            <select
                                                value={newProductForm.category}
                                                onChange={e => setNewProductForm({...newProductForm, category: e.target.value})}
                                                className="w-full rounded-lg border border-slate-200 bg-white p-3 font-bold text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                            >
                                                <option value="">Sélectionner...</option>
                                                {newProductForm.product_type === 'service'
                                                    ? <option value="SERVICE">SERVICE</option>
                                                    : catalogCategoryOptions.map(category => <option key={category} value={category}>{category}</option>)
                                                }
                                            </select>
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Matière *</label>
                                            <select
                                                value={newProductForm.material_type}
                                                onChange={e => setNewProductForm({...newProductForm, material_type: e.target.value})}
                                                disabled={newProductForm.product_type === 'service'}
                                                className="w-full rounded-lg border border-slate-200 bg-white p-3 font-bold text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100 disabled:text-slate-400"
                                            >
                                                {newProductForm.product_type === 'service'
                                                    ? <option value="SERVICE">SERVICE</option>
                                                    : <>
                                                        <option value="">Sélectionner...</option>
                                                        {materialOptions.map(material => <option key={material} value={material}>{material}</option>)}
                                                    </>
                                                }
                                            </select>
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Unité de gestion *</label>
                                            <select
                                                value={newProductForm.unit}
                                                onChange={e => setNewProductForm({...newProductForm, unit: e.target.value})}
                                                className="w-full rounded-lg border border-slate-200 bg-white p-3 font-bold text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                            >
                                                <option value="">Sélectionner...</option>
                                                {(newProductForm.product_type === 'service'
                                                    ? ['forfait', 'heure', 'jour', 'ml', 'm2', 'u']
                                                    : stockUnitOptions
                                                ).map(unit => <option key={unit} value={unit}>{unit}</option>)}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Fournisseur principal</label>
                                            <select
                                                value={newProductForm.supplier}
                                                onChange={e => setNewProductForm({...newProductForm, supplier: e.target.value})}
                                                disabled={newProductForm.product_type === 'service'}
                                                className="w-full rounded-lg border border-slate-200 bg-white p-3 font-bold text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100 disabled:text-slate-400"
                                            >
                                                <option value="">Aucun / à qualifier</option>
                                                {supplierOptions.map(supplier => <option key={supplier} value={supplier}>{supplier}</option>)}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Gamme ou série compatible</label>
                                            <input
                                                value={newProductForm.compatible_series}
                                                onChange={e => setNewProductForm({...newProductForm, compatible_series: e.target.value})}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-bold text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                                                placeholder="COR 60, COR 70..."
                                            />
                                        </div>
                                    </div>
                                </section>

                                <section className="border-t border-slate-200 pt-6">
                                    <div className="mb-4 flex items-center gap-3">
                                        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                                            <Hash className="h-4 w-4" />
                                        </div>
                                        <div>
                                            <h4 className="font-black text-slate-900">
                                                {newProductForm.product_type === 'service' ? 'Tarification' : 'Première variante'}
                                            </h4>
                                            <p className="text-xs font-semibold text-slate-500">
                                                {newProductForm.product_type === 'service'
                                                    ? 'Référence et prix conseillé de la prestation.'
                                                    : 'Référence exploitable pour les achats, le scan et le stock.'}
                                            </p>
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
                                        <div className="xl:col-span-2">
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">
                                                {newProductForm.product_type === 'service' ? 'Référence prestation *' : 'Référence variante *'}
                                            </label>
                                            <input
                                                value={newProductForm.variant_ref}
                                                onChange={e => setNewProductForm({...newProductForm, variant_ref: e.target.value})}
                                                className="w-full rounded-lg border border-emerald-200 bg-emerald-50 p-3 font-mono font-bold uppercase text-emerald-800 outline-none focus:ring-2 focus:ring-emerald-100"
                                                placeholder={newProductForm.product_type === 'service' ? 'SERV-POSE-001' : 'CORTIZO:202004-BLANC'}
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Référence fournisseur</label>
                                            <input
                                                value={newProductForm.supplier_reference}
                                                onChange={e => setNewProductForm({...newProductForm, supplier_reference: e.target.value})}
                                                disabled={newProductForm.product_type === 'service'}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono font-bold text-slate-700 outline-none focus:border-blue-500 disabled:text-slate-400"
                                                placeholder="202004"
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Code-barres / EAN</label>
                                            <input
                                                value={newProductForm.barcode}
                                                onChange={e => setNewProductForm({...newProductForm, barcode: e.target.value})}
                                                disabled={newProductForm.product_type === 'service'}
                                                className="w-full rounded-lg border border-blue-200 bg-blue-50 p-3 font-mono text-blue-800 outline-none focus:ring-2 focus:ring-blue-100 disabled:text-slate-400"
                                                placeholder="Scanner ou saisir"
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Couleur</label>
                                            <input
                                                list="specs-list"
                                                value={newProductForm.color}
                                                onChange={e => setNewProductForm({...newProductForm, color: e.target.value})}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-bold uppercase text-slate-700 outline-none focus:border-blue-500"
                                                placeholder="RAL 9016"
                                            />
                                            <datalist id="specs-list">
                                                {appConfigs.filter(config => config.category === 'specs').map(config => (
                                                    <option key={config.id} value={config.value} />
                                                ))}
                                            </datalist>
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Finition</label>
                                            <input
                                                value={newProductForm.finish}
                                                onChange={e => setNewProductForm({...newProductForm, finish: e.target.value})}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-bold text-slate-700 outline-none focus:border-blue-500"
                                                placeholder="Anodisé, laqué..."
                                            />
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">
                                                {newProductForm.product_type === 'service' ? 'Prix HT conseillé (€)' : 'Prix d’achat HT (€)'}
                                            </label>
                                            <input
                                                type="number"
                                                min="0"
                                                step="0.01"
                                                value={newProductForm.cost_price}
                                                onChange={e => setNewProductForm({...newProductForm, cost_price: e.target.value})}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono font-bold text-slate-800 outline-none focus:border-blue-500"
                                                placeholder="0,00"
                                            />
                                        </div>
                                        {newProductForm.product_type !== 'service' && (
                                            <div>
                                                <label className="mb-1.5 block text-xs font-black text-slate-500">Longueur par unité (m)</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="0.001"
                                                    value={newProductForm.length_per_unit}
                                                    onChange={e => setNewProductForm({...newProductForm, length_per_unit: e.target.value})}
                                                    className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono font-bold text-slate-800 outline-none focus:border-blue-500"
                                                    placeholder="6,50"
                                                />
                                            </div>
                                        )}
                                        {newProductForm.product_type !== 'service' && (
                                            <div>
                                                <label className="mb-1.5 block text-xs font-black text-slate-500">Conditionnement</label>
                                                <input
                                                    value={newProductForm.conditioning}
                                                    onChange={e => setNewProductForm({...newProductForm, conditioning: e.target.value})}
                                                    className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-bold text-slate-800 outline-none focus:border-blue-500"
                                                    placeholder="Carton, palette, lot..."
                                                />
                                            </div>
                                        )}
                                        {newProductForm.product_type !== 'service' && (
                                            <div>
                                                <label className="mb-1.5 block text-xs font-black text-slate-500">Unités / conditionnement</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="1"
                                                    value={newProductForm.units_per_package}
                                                    onChange={e => setNewProductForm({...newProductForm, units_per_package: e.target.value})}
                                                    className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono font-bold text-slate-800 outline-none focus:border-blue-500"
                                                    placeholder="1"
                                                />
                                            </div>
                                        )}
                                        {newProductForm.product_type !== 'service' && (
                                            <div>
                                                <label className="mb-1.5 block text-xs font-black text-slate-500">Seuil d’alerte</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="0.01"
                                                    value={newProductForm.min_threshold}
                                                    onChange={e => setNewProductForm({...newProductForm, min_threshold: e.target.value})}
                                                    className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono font-bold text-slate-800 outline-none focus:border-blue-500"
                                                    placeholder="0"
                                                />
                                            </div>
                                        )}
                                        {newProductForm.product_type !== 'service' && (
                                            <div className="md:col-span-2">
                                                <label className="mb-1.5 block text-xs font-black text-slate-500">Emplacement cible indicatif</label>
                                                <input
                                                    list="stock-location-paths"
                                                    value={newProductForm.location}
                                                    onChange={e => setNewProductForm({...newProductForm, location: e.target.value})}
                                                    className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 font-bold uppercase text-slate-700 outline-none focus:border-blue-500"
                                                    placeholder="Ex: Magasin > Rack ALU > Casier A1"
                                                />
                                                <p className="mt-1 text-xs font-semibold text-slate-400">
                                                    Repère de rangement pour l’atelier. Les quantités seront ensuite affectées par réception, transfert ou inventaire physique.
                                                </p>
                                            </div>
                                        )}
                                    </div>
                                </section>

                                <section className="border-t border-slate-200 pt-6">
                                    <div className="mb-4 flex items-center gap-3">
                                        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
                                            <FileText className="h-4 w-4" />
                                        </div>
                                        <div>
                                            <h4 className="font-black text-slate-900">Documents & diffusion</h4>
                                            <p className="text-xs font-semibold text-slate-500">Éléments utiles au magasin, aux achats et à la vente.</p>
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Image article</label>
                                            <input
                                                type="file"
                                                accept="image/*"
                                                onChange={e => handleFileInput(e, setNewProductForm, newProductForm, 'image_url')}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2 text-sm"
                                            />
                                            {newProductForm.image_url && <p className="mt-1 text-xs font-bold text-emerald-600">Image chargée</p>}
                                        </div>
                                        <div>
                                            <label className="mb-1.5 block text-xs font-black text-slate-500">Fiche technique</label>
                                            <input
                                                type="file"
                                                accept="application/pdf,image/*"
                                                onChange={e => handleFileInput(e, setNewProductForm, newProductForm, 'technical_doc_url')}
                                                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2 text-sm"
                                            />
                                            {newProductForm.technical_doc_url && <p className="mt-1 text-xs font-bold text-blue-600">Document chargé</p>}
                                        </div>
                                        <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 md:col-span-2">
                                            <input
                                                type="checkbox"
                                                checked={newProductForm.available_in_pos}
                                                onChange={e => setNewProductForm({...newProductForm, available_in_pos: e.target.checked})}
                                                className="h-5 w-5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="text-sm font-bold text-slate-700">Disponible dans le Point de Vente (PDV)</span>
                                        </label>
                                    </div>
                                </section>
                            </div>
                        </div>

                        <div className="flex shrink-0 flex-col-reverse gap-3 border-t border-slate-200 bg-white px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                            <p className="text-xs font-semibold text-slate-500">
                                Le stock initial reste à zéro. Utilisez ensuite une réception ou un inventaire physique.
                            </p>
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowNewProductModal(false)}
                                    className="h-11 flex-1 rounded-lg border border-slate-200 px-5 text-sm font-black text-slate-600 hover:bg-slate-50 sm:flex-none"
                                >
                                    Annuler
                                </button>
                                <button
                                    type="button"
                                    onClick={handleQuickCreateProduct}
                                    disabled={!newProductForm.name || !newProductForm.reference_base || !newProductForm.variant_ref || !newProductForm.category || !newProductForm.material_type || !newProductForm.unit}
                                    className="h-11 flex-1 rounded-lg bg-emerald-600 px-5 text-sm font-black text-white shadow-sm hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-300 sm:flex-none"
                                >
                                    {newProductForm.product_type === 'service' ? 'Créer la prestation' : 'Créer l’article'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* -------- WORKSHOP DEBIT RESERVATION MODAL -------- */}
            {showWorkshopDebitModal && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-4xl w-full border border-slate-100">
                        <div className="flex justify-between items-start mb-6">
                            <div>
                                <h3 className="font-black text-2xl flex items-center gap-2">
                                    <ArrowRight className="w-6 h-6 text-amber-500" />
                                    Réservation débit atelier
                                </h3>
                                <p className="text-sm font-bold text-slate-500 mt-1">Progers TXT, Orgadata Débit optimisé PDF</p>
                            </div>
                            <button onClick={()=>setShowWorkshopDebitModal(false)} className="bg-slate-100 hover:bg-slate-200 p-2 rounded-full text-slate-500"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="grid grid-cols-3 gap-4 mb-5">
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Contexte workflow</label>
                                <select
                                    value={workshopContextValue}
                                    onChange={e => {
                                        setWorkshopContextValue(e.target.value);
                                        setWorkshopPreview(null);
                                    }}
                                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
                                >
                                    <option value="">Sélectionner...</option>
                                    {(workshopContexts.sales || []).map(s => (
                                        <option key={`sale-${s.id}`} value={`sale:${s.id}`}>
                                            Devis - {s.label}{s.is_reservable ? "" : " (prévisualisation)"}
                                        </option>
                                    ))}
                                    {(workshopContexts.production_orders || []).map(o => (
                                        <option key={`production-${o.id}`} value={`production:${o.id}`}>
                                            Atelier - {o.label}
                                        </option>
                                    ))}
                                </select>
                                {(workshopContexts.sales || []).length === 0 && (workshopContexts.production_orders || []).length === 0 && (
                                    <p className="text-xs font-bold text-amber-600 mt-2">
                                        Aucun contexte trouvé. La prévisualisation reste possible sans réservation.
                                    </p>
                                )}
                            </div>
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Emplacement source</label>
                                <select
                                    value={effectiveWorkshopSourceLocation}
                                    onChange={e => {
                                        setWorkshopSourceLocation(e.target.value);
                                        setWorkshopPreview(null);
                                    }}
                                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
                                >
                                    {internalLocations.map(l => (
                                        <option key={l.id} value={l.name}>{l.name}</option>
                                    ))}
                                </select>
                                <p className="text-[10px] font-bold text-slate-400 mt-1">La réservation sera ancrée sur cet emplacement.</p>
                            </div>
                            <div>
                                <label className="text-xs font-black text-slate-400 mb-1 block">Fichiers atelier</label>
                                <input
                                    type="file"
                                    multiple
                                    accept=".txt,.pdf"
                                    onChange={e => {
                                        setWorkshopFiles(Array.from(e.target.files || []));
                                        setWorkshopPreview(null);
                                    }}
                                    className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-700"
                                />
                            </div>
                        </div>

                        <div className="flex gap-3 mb-6">
                            <button
                                onClick={submitWorkshopPreview}
                                disabled={workshopLoading || workshopFiles.length === 0}
                                className="px-5 py-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white rounded-xl font-black shadow-lg"
                            >
                                {workshopLoading ? "Analyse..." : "Prévisualiser"}
                            </button>
                            <button
                                onClick={submitWorkshopReservation}
                                disabled={workshopLoading || !workshopPreview}
                                className="px-5 py-3 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-white rounded-xl font-black shadow-lg"
                            >
                                Réserver le stock
                            </button>
                            {workshopPreview && (workshopPreview.summary.stock_match_status?.not_found || 0) > 0 && (
                                <button
                                    onClick={createWorkshopDraftProducts}
                                    disabled={workshopLoading}
                                    className="px-5 py-3 bg-red-50 hover:bg-red-100 disabled:opacity-40 text-red-700 border border-red-200 rounded-xl font-black"
                                >
                                    Créer brouillons catalogue
                                </button>
                            )}
                        </div>

                        {workshopPreview && (
                            <div className="grid grid-cols-4 gap-3">
                                {workshopPreview.issues?.length > 0 && (
                                    <div className="col-span-4 bg-amber-50 border border-amber-200 rounded-2xl p-4">
                                        <p className="text-xs font-black text-amber-700 uppercase mb-2">Contrôles workflow</p>
                                        <div className="space-y-1">
                                            {workshopPreview.issues.map((issue, idx) => (
                                                <p key={idx} className={`text-sm font-bold ${issue.severity === 'error' ? 'text-red-700' : 'text-amber-700'}`}>
                                                    {issue.message || issue.code}
                                                </p>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4">
                                    <span className="text-[10px] font-black text-slate-400 uppercase">Lignes</span>
                                    <p className="text-2xl font-black text-slate-900">{workshopPreview.summary.debit_lines || 0}</p>
                                </div>
                                <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4">
                                    <span className="text-[10px] font-black text-emerald-600 uppercase">OK</span>
                                    <p className="text-2xl font-black text-emerald-700">{workshopPreview.summary.stock_match_status?.ok || 0}</p>
                                </div>
                                <div className="bg-red-50 border border-red-100 rounded-2xl p-4">
                                    <span className="text-[10px] font-black text-red-600 uppercase">Inconnues</span>
                                    <p className="text-2xl font-black text-red-700">{workshopPreview.summary.stock_match_status?.not_found || 0}</p>
                                </div>
                                <div className="bg-orange-50 border border-orange-100 rounded-2xl p-4">
                                    <span className="text-[10px] font-black text-orange-600 uppercase">Manques</span>
                                    <p className="text-2xl font-black text-orange-700">{workshopPreview.summary.stock_match_status?.shortage || 0}</p>
                                </div>

                                <div className="col-span-4 border border-slate-200 rounded-2xl overflow-hidden max-h-80 overflow-y-auto">
                                    <table className="w-full text-left">
                                        <thead className="bg-slate-50 sticky top-0">
                                            <tr>
                                                <th className="px-4 py-3 text-[10px] font-black text-slate-400 uppercase">Référence</th>
                                                <th className="px-4 py-3 text-[10px] font-black text-slate-400 uppercase">Produit</th>
                                                <th className="px-4 py-3 text-[10px] font-black text-slate-400 uppercase text-right">Demandé</th>
                                                <th className="px-4 py-3 text-[10px] font-black text-slate-400 uppercase text-right">Disponible</th>
                                                <th className="px-4 py-3 text-[10px] font-black text-slate-400 uppercase text-center">Statut</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {workshopPreview.stock_matches?.map((line, idx) => (
                                                <tr key={`${line.reference}-${idx}`} className="hover:bg-slate-50">
                                                    <td className="px-4 py-3 font-mono font-black text-sm">{line.supplier}/{line.reference}</td>
                                                    <td className="px-4 py-3 text-sm font-bold text-slate-700">{line.product_name || "Non trouvé"}</td>
                                                    <td className="px-4 py-3 text-sm font-black text-right">{line.requested_quantity} {line.unit}</td>
                                                    <td className="px-4 py-3 text-sm font-black text-right">{line.available_quantity}</td>
                                                    <td className="px-4 py-3 text-center">
                                                        <span className={`px-2 py-1 rounded-lg text-[10px] font-black uppercase ${line.status === 'ok' ? 'bg-emerald-100 text-emerald-700' : line.status === 'shortage' ? 'bg-orange-100 text-orange-700' : 'bg-red-100 text-red-700'}`}>
                                                            {line.status}
                                                        </span>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* -------- IMPORT EXCEL MODAL -------- */}
            {showImportModal && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-lg w-full border border-slate-100 flex flex-col items-center">
                        <div className="w-full flex justify-between items-center mb-6">
                            <h3 className="font-black text-2xl flex items-center gap-2">
                                <FileText className="w-6 h-6 text-slate-800" />
                                Import de Masse (PIM)
                            </h3>
                            <button onClick={()=>setShowImportModal(false)} className="bg-slate-100 hover:bg-slate-200 p-2 rounded-full text-slate-500"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 mb-8 w-full">
                            <p className="text-sm font-medium text-slate-600 mb-4 font-sans">
                                Générez et remplissez le template officiel pour importer de multiples familles de produits et leurs déclinaisons instantanément.
                            </p>
                            <button type="button" onClick={downloadPimTemplate} className="w-full inline-flex font-bold justify-center items-center gap-2 py-3 bg-white border border-slate-300 shadow-sm hover:bg-slate-50 rounded-xl text-slate-700 transition-colors">
                                Télécharger le Template (.xlsx)
                            </button>
                        </div>

                        <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 mb-8 w-full">
                            <p className="text-sm font-bold text-amber-800 mb-3">
                                Exporter les brouillons catalogue, les compléter, puis réimporter le fichier sans toucher aux quantités.
                            </p>
                            <button type="button" onClick={downloadDraftCatalogExport} className="w-full inline-flex font-bold justify-center items-center gap-2 py-3 bg-white border border-amber-200 shadow-sm hover:bg-amber-100 rounded-xl text-amber-800 transition-colors">
                                Télécharger les brouillons (.xlsx)
                            </button>
                            <form onSubmit={submitDraftCatalogImport} className="mt-4 space-y-3">
                                <label className="border-2 border-dashed border-amber-300 bg-white hover:bg-amber-50 transition-colors rounded-2xl flex flex-col items-center justify-center py-6 cursor-pointer group">
                                    <FileText className="w-8 h-8 text-amber-500 mb-2" />
                                    <span className="font-bold text-amber-800">{draftCatalogFile ? draftCatalogFile.name : "Sélectionner le fichier brouillons complété"}</span>
                                    <span className="text-xs text-amber-700/70 font-medium mt-1">MMG_Brouillons_Catalogue.xlsx</span>
                                    <input type="file" accept=".xlsx" className="hidden" onChange={(event) => setDraftCatalogFile(event.target.files?.[0] || null)} />
                                </label>
                                <button type="submit" disabled={!draftCatalogFile || draftCatalogImporting} className="w-full py-3 bg-amber-500 hover:bg-amber-400 disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-xl font-black shadow-lg">
                                    {draftCatalogImporting ? "Import des brouillons..." : "Mettre à jour les brouillons"}
                                </button>
                            </form>
                        </div>

                        <form onSubmit={submitImportFile} className="w-full space-y-4 text-center">
                            <label className="border-2 border-dashed border-blue-300 bg-blue-50 hover:bg-blue-100 transition-colors rounded-2xl flex flex-col items-center justify-center py-10 cursor-pointer group">
                                <FileText className="w-10 h-10 text-blue-400 group-hover:text-blue-500 mb-3 transition-colors" />
                                <span className="font-bold text-blue-700">{massImportFile ? massImportFile.name : "Sélectionner un fichier PIM"}</span>
                                <span className="text-xs text-blue-500/70 font-medium mt-1">Format natif .xlsx</span>
                                <input type="file" accept=".xlsx" className="hidden" onChange={(event) => setMassImportFile(event.target.files?.[0] || null)} />
                            </label>

                            <button type="submit" disabled={!massImportFile} className="w-full py-4 bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-xl font-black text-lg shadow-lg">Importer le template PIM</button>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}

function StockPilotageDashboard({
    todoTotal,
    riskTotal,
    productsCount,
    locationsCount,
    reservationsCount,
    inventoryCount,
    draftCount,
    valuation,
    canSeeValuation,
    criticalNeeds = [],
    blockedNeeds = [],
    reservations = [],
    openInventorySessions = [],
    openPurchases = [],
    catalogQualityStats = {},
    loadingRisks,
    onOpenManagement,
}) {
    const formatCurrency = value => Number(value || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
    const formatQty = value => Number(value || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
    const topRisks = [...criticalNeeds, ...blockedNeeds]
        .filter(Boolean)
        .sort((a, b) => {
            const rank = { CRITICAL: 0, URGENT: 1, TO_PLAN: 2, COVERED: 3 };
            return (rank[String(a.priority || '').toUpperCase()] ?? 9) - (rank[String(b.priority || '').toUpperCase()] ?? 9)
                || Number(b.net_need_quantity || 0) - Number(a.net_need_quantity || 0);
        })
        .slice(0, 5);
    const visibleReservations = reservations.slice(0, 4);
    const visibleInventories = openInventorySessions.slice(0, 4);
    const visiblePurchases = openPurchases.slice(0, 3);
    const qualityAlerts = [
        { label: 'Brouillons', value: draftCount, tone: 'amber' },
        { label: 'À identifier', value: catalogQualityStats.toIdentify || 0, tone: 'red' },
        { label: 'Sans fournisseur', value: catalogQualityStats.missingSupplier || 0, tone: 'amber' },
        { label: 'Sans seuil', value: catalogQualityStats.missingThreshold || 0, tone: 'blue' },
    ];
    const recommendations = [
        riskTotal > 0 && {
            title: 'Sécuriser les articles critiques',
            detail: `${riskTotal} référence(s) à risque détectée(s). Vérifier commande, fournisseur ou substitution.`,
            tone: 'red',
        },
        reservationsCount > 0 && {
            title: 'Contrôler les réservations atelier',
            detail: `${reservationsCount} réservation(s) ouverte(s) : préparer avant lancement et débit réel.`,
            tone: 'amber',
        },
        inventoryCount > 0 && {
            title: 'Clôturer les inventaires ouverts',
            detail: `${inventoryCount} campagne(s) à terminer ou valider pour fiabiliser le stock réel.`,
            tone: 'blue',
        },
        draftCount > 0 && {
            title: 'Qualifier le catalogue',
            detail: `${draftCount} brouillon(s) à compléter avant exploitation industrielle fiable.`,
            tone: 'amber',
        },
    ].filter(Boolean);
    const decisionCards = [
        {
            label: 'Priorités ouvertes',
            value: todoTotal,
            detail: 'Ruptures, brouillons, réservations et inventaires à traiter.',
            Icon: AlertTriangle,
            tone: riskTotal > 0 ? 'red' : 'slate',
        },
        {
            label: 'Stock à risque',
            value: riskTotal,
            detail: 'Références sous seuil ou à sécuriser avant promesse client.',
            Icon: TrendingUp,
            tone: riskTotal > 0 ? 'amber' : 'emerald',
        },
        {
            label: 'Réservations atelier',
            value: reservationsCount,
            detail: 'Flux matière à préparer avant lancement et débit réel.',
            Icon: ArrowRight,
            tone: reservationsCount > 0 ? 'amber' : 'slate',
        },
        {
            label: 'Inventaires ouverts',
            value: inventoryCount,
            detail: 'Campagnes de comptage à terminer ou valider.',
            Icon: ClipboardCheck,
            tone: inventoryCount > 0 ? 'blue' : 'slate',
        },
    ];
    const toneClasses = {
        red: 'border-red-200 bg-red-50 text-red-950',
        amber: 'border-amber-200 bg-amber-50 text-amber-950',
        blue: 'border-blue-200 bg-blue-50 text-blue-950',
        emerald: 'border-emerald-200 bg-emerald-50 text-emerald-950',
        slate: 'border-slate-200 bg-slate-50 text-slate-950',
    };
    const pillToneClasses = {
        red: 'bg-red-50 text-red-700 border-red-100',
        amber: 'bg-amber-50 text-amber-700 border-amber-100',
        blue: 'bg-blue-50 text-blue-700 border-blue-100',
        emerald: 'bg-emerald-50 text-emerald-700 border-emerald-100',
        slate: 'bg-slate-50 text-slate-600 border-slate-200',
    };

    return (
        <div className="flex-1 overflow-y-auto bg-slate-50 px-6 py-5">
            <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
                <div className="space-y-5">
                    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                        <div className="flex flex-wrap items-start justify-between gap-4">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-[0.24em] text-blue-600">Cockpit décisionnel</p>
                                <h2 className="mt-1 text-2xl font-black tracking-tight text-slate-950">Ce qui demande une décision stock maintenant</h2>
                                <p className="mt-2 max-w-3xl text-sm font-bold text-slate-500">
                                    Le pilotage ne sert pas à gérer les fiches : il résume les risques, priorités et flux à arbitrer.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={onOpenManagement}
                                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-black text-white shadow-sm hover:bg-slate-800"
                            >
                                Ouvrir la gestion stock
                                <ArrowRight className="h-4 w-4" />
                            </button>
                        </div>

                        <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                            {decisionCards.map(card => {
                                const Icon = card.Icon;
                                return (
                                    <article key={card.label} className={`rounded-3xl border p-5 ${toneClasses[card.tone]}`}>
                                        <div className="flex items-start justify-between gap-3">
                                            <div>
                                                <p className="text-[10px] font-black uppercase tracking-widest opacity-60">{card.label}</p>
                                                <p className="mt-3 text-4xl font-black tracking-tight">{Number(card.value || 0).toLocaleString('fr-FR')}</p>
                                            </div>
                                            <span className="rounded-2xl bg-white/70 p-3 shadow-sm">
                                                <Icon className="h-5 w-5" />
                                            </span>
                                        </div>
                                        <p className="mt-4 min-h-[44px] text-sm font-bold opacity-75">{card.detail}</p>
                                    </article>
                                );
                            })}
                        </div>
                    </section>

                    <section className="grid gap-5 2xl:grid-cols-[1fr_420px]">
                        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                            <div className="flex items-start justify-between gap-4">
                                <div>
                                    <p className="text-[10px] font-black uppercase tracking-widest text-red-500">Top risques matière</p>
                                    <h3 className="mt-1 text-xl font-black text-slate-950">Articles à sécuriser en priorité</h3>
                                </div>
                                <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-500">
                                    {loadingRisks ? 'Analyse...' : `${topRisks.length} ligne(s)`}
                                </span>
                            </div>
                            <div className="mt-4 space-y-3">
                                {topRisks.length > 0 ? topRisks.map((need, index) => (
                                    <div key={`${need.variant_id || need.reference || index}`} className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
                                        <div className="flex flex-wrap items-start justify-between gap-3">
                                            <div className="min-w-0">
                                                <p className="truncate font-black text-slate-950">{need.reference || need.variant_reference || need.item_name || `Référence #${need.variant_id || index + 1}`}</p>
                                                <p className="mt-1 text-xs font-bold text-slate-500">{need.product_name || need.supplier || 'Fournisseur à vérifier'}</p>
                                            </div>
                                            <span className={`rounded-lg border px-2.5 py-1 text-[10px] font-black uppercase ${String(need.priority || '').toUpperCase() === 'CRITICAL' ? pillToneClasses.red : pillToneClasses.amber}`}>
                                                {need.priority || 'À traiter'}
                                            </span>
                                        </div>
                                        <div className="mt-3 grid grid-cols-3 gap-2 text-xs font-black text-slate-600">
                                            <span>Besoin {formatQty(need.net_need_quantity)}</span>
                                            <span>Dispo {formatQty(need.available_quantity)}</span>
                                            <span>Délai {need.supplier_lead_time_days ? `${need.supplier_lead_time_days} j` : '—'}</span>
                                        </div>
                                    </div>
                                )) : (
                                    <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-5 text-sm font-bold text-emerald-700">
                                        Aucun risque matière critique remonté pour le moment.
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                            <p className="text-[10px] font-black uppercase tracking-widest text-blue-600">Actions recommandées</p>
                            <h3 className="mt-1 text-xl font-black text-slate-950">Prochaines décisions</h3>
                            <div className="mt-4 space-y-3">
                                {recommendations.length > 0 ? recommendations.map(action => (
                                    <div key={action.title} className={`rounded-2xl border p-4 ${pillToneClasses[action.tone]}`}>
                                        <p className="font-black">{action.title}</p>
                                        <p className="mt-1 text-xs font-bold opacity-80">{action.detail}</p>
                                    </div>
                                )) : (
                                    <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-5 text-sm font-bold text-emerald-700">
                                        Aucun arbitrage urgent : surveiller les prochains mouvements et comptages.
                                    </div>
                                )}
                                <button
                                    type="button"
                                    onClick={onOpenManagement}
                                    className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-black text-slate-700 hover:bg-slate-50"
                                >
                                    Passer en gestion pour exécuter
                                </button>
                            </div>
                        </div>
                    </section>

                    <section className="grid gap-5 2xl:grid-cols-2">
                        <InsightList
                            title="Flux atelier à surveiller"
                            eyebrow="Réservations"
                            empty="Aucune réservation atelier ouverte."
                            items={visibleReservations}
                            renderItem={(reservation, index) => ({
                                title: reservation.reference || reservation.document_reference || `Réservation #${reservation.id || index + 1}`,
                                detail: reservation.sale_reference || reservation.client_name || reservation.status || 'À préparer avant débit réel',
                                meta: `${(reservation.lines || reservation.items || []).length} ligne(s)`,
                                tone: 'amber',
                            })}
                        />
                        <InsightList
                            title="Inventaires à terminer"
                            eyebrow="Comptage"
                            empty="Aucune campagne d’inventaire ouverte."
                            items={visibleInventories}
                            renderItem={(session, index) => ({
                                title: session.name || session.reference || `Inventaire #${session.id || index + 1}`,
                                detail: session.location?.name || session.status || 'Campagne ouverte',
                                meta: `${(session.lines || []).length} ligne(s)`,
                                tone: 'blue',
                            })}
                        />
                    </section>

                    {visiblePurchases.length > 0 && (
                        <InsightList
                            title="Achats ouverts impactant le stock"
                            eyebrow="Approvisionnement"
                            empty=""
                            items={visiblePurchases}
                            renderItem={(purchase, index) => ({
                                title: purchase.reference || `Commande achat #${purchase.id || index + 1}`,
                                detail: purchase.supplier_name || purchase.supplier || purchase.status || 'Commande ouverte',
                                meta: purchase.expected_date ? new Date(purchase.expected_date).toLocaleDateString('fr-FR') : 'Date à confirmer',
                                tone: 'emerald',
                            })}
                        />
                    )}
                </div>

                <aside className="space-y-4">
                    <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Santé référentiel</p>
                        <div className="mt-4 space-y-3">
                            <div className="flex items-center justify-between rounded-2xl bg-slate-50 px-4 py-3">
                                <span className="text-sm font-black text-slate-600">Articles catalogue</span>
                                <span className="text-lg font-black text-slate-950">{Number(productsCount || 0).toLocaleString('fr-FR')}</span>
                            </div>
                            <div className="flex items-center justify-between rounded-2xl bg-amber-50 px-4 py-3">
                                <span className="text-sm font-black text-amber-700">Brouillons à qualifier</span>
                                <span className="text-lg font-black text-amber-800">{Number(draftCount || 0).toLocaleString('fr-FR')}</span>
                            </div>
                            <div className="flex items-center justify-between rounded-2xl bg-emerald-50 px-4 py-3">
                                <span className="text-sm font-black text-emerald-700">Zones physiques</span>
                                <span className="text-lg font-black text-emerald-800">{Number(locationsCount || 0).toLocaleString('fr-FR')}</span>
                            </div>
                            {canSeeValuation && (
                                <div className="flex items-center justify-between rounded-2xl bg-blue-50 px-4 py-3">
                                    <span className="text-sm font-black text-blue-700">Valorisation</span>
                                    <span className="text-lg font-black text-blue-800">
                                        {Number(valuation || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}
                                    </span>
                                </div>
                            )}
                        </div>
                        <div className="mt-4 grid grid-cols-2 gap-2">
                            {qualityAlerts.map(alert => (
                                <div key={alert.label} className={`rounded-2xl border px-3 py-2 ${pillToneClasses[alert.tone]}`}>
                                    <p className="text-[9px] font-black uppercase tracking-widest opacity-70">{alert.label}</p>
                                    <p className="mt-1 text-lg font-black">{Number(alert.value || 0).toLocaleString('fr-FR')}</p>
                                </div>
                            ))}
                        </div>
                    </div>

                    <div className="rounded-3xl border border-slate-200 bg-slate-950 p-5 text-white shadow-sm">
                        <p className="text-[10px] font-black uppercase tracking-widest text-white/50">Règle métier</p>
                        <h3 className="mt-2 text-lg font-black">Piloter ≠ gérer</h3>
                        <p className="mt-2 text-sm font-bold text-white/70">
                            Le dashboard donne la décision. La page gestion exécute : catalogue, mouvements, comptage et audit.
                        </p>
                    </div>
                </aside>
            </div>
        </div>
    );
}

function InsightList({ title, eyebrow, empty, items, renderItem }) {
    return (
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{eyebrow}</p>
                    <h3 className="mt-1 text-xl font-black text-slate-950">{title}</h3>
                </div>
                <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-500">
                    {items.length}
                </span>
            </div>
            <div className="mt-4 space-y-3">
                {items.length > 0 ? items.map((item, index) => {
                    const rendered = renderItem(item, index);
                    const tone = rendered.tone || 'slate';
                    const toneClass = {
                        amber: 'border-amber-100 bg-amber-50 text-amber-800',
                        blue: 'border-blue-100 bg-blue-50 text-blue-800',
                        emerald: 'border-emerald-100 bg-emerald-50 text-emerald-800',
                        slate: 'border-slate-100 bg-slate-50 text-slate-700',
                    }[tone] || 'border-slate-100 bg-slate-50 text-slate-700';
                    return (
                        <div key={`${rendered.title}-${index}`} className={`rounded-2xl border p-4 ${toneClass}`}>
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="truncate font-black">{rendered.title}</p>
                                    <p className="mt-1 text-xs font-bold opacity-75">{rendered.detail}</p>
                                </div>
                                <span className="rounded-lg bg-white/70 px-2.5 py-1 text-[10px] font-black uppercase">
                                    {rendered.meta}
                                </span>
                            </div>
                        </div>
                    );
                }) : (
                    <div className="rounded-2xl border border-slate-100 bg-slate-50 p-5 text-sm font-bold text-slate-500">
                        {empty}
                    </div>
                )}
            </div>
        </div>
    );
}

function StockManagementHome({
    productsCount,
    stockCount,
    movementCount,
    inventoryCount,
    draftCount,
    reservationsCount,
    locationsCount,
    reservations = [],
    workshopPreparations = [],
    canUseWorkshop,
    currentMenu,
    onCatalog,
    onStock,
    onWorkshop,
    onMovements,
    onInventory,
    onLocations,
}) {
    const secondaryCards = [
        {
            key: 'catalog',
            title: 'Articles / catalogue',
            detail: 'Créer, qualifier et retrouver une référence.',
            metric: productsCount,
            suffix: draftCount > 0 ? `${draftCount} brouillon(s)` : 'catalogue',
            Icon: Package,
            tone: 'blue',
            action: 'Gérer les articles',
            onClick: onCatalog,
        },
        {
            key: 'stock',
            title: 'Stock réel',
            detail: 'Contrôler les quantités par zone physique.',
            metric: stockCount,
            suffix: 'fiche(s) visibles',
            Icon: MapPin,
            tone: 'emerald',
            action: 'Voir le stock',
            onClick: onStock,
        },
        {
            key: 'audit',
            title: 'Mouvements',
            detail: 'Comprendre entrées, sorties, transferts et débits.',
            metric: movementCount,
            suffix: 'mouvement(s)',
            Icon: Layers,
            tone: 'slate',
            action: 'Auditer',
            onClick: onMovements,
        },
        {
            key: 'physical-inventory',
            title: 'Inventaire physique',
            detail: 'Créer une campagne, compter, justifier, valider.',
            metric: inventoryCount,
            suffix: 'ouverte(s)',
            Icon: ClipboardCheck,
            tone: 'amber',
            action: 'Compter',
            onClick: onInventory,
        },
        {
            key: 'locations',
            title: 'Zones & emplacements',
            detail: 'Structurer magasin, racks, casiers et zones atelier.',
            metric: locationsCount,
            suffix: 'zone(s) physique(s)',
            Icon: MapPin,
            tone: 'blue',
            action: 'Organiser',
            onClick: onLocations,
        },
    ].filter(Boolean);
    const workshopSteps = [
        ['1', 'Importer', 'PDF débit / dossier validé'],
        ['2', 'Préparer', 'Réserver puis préparer le bon magasin'],
        ['3', 'Remettre', 'Sortir la matière vers l’atelier'],
        ['4', 'Consommer', 'Débit réel après lancement fabrication'],
    ];
    const urgentItems = [
        ['Débits ouverts', reservationsCount, reservationsCount > 0 ? 'À préparer ou consommer' : 'Aucun débit ouvert', 'amber'],
        ['Articles', productsCount, draftCount > 0 ? `${draftCount} brouillon(s) à qualifier` : 'Catalogue à jour', 'blue'],
        ['Inventaires', inventoryCount, inventoryCount > 0 ? 'Campagne ouverte' : 'Aucun comptage ouvert', 'slate'],
    ];
    const guidedReservations = [...reservations]
        .sort((a, b) => new Date(a.created_at || a.updated_at || 0) - new Date(b.created_at || b.updated_at || 0))
        .slice(0, 1)
        .map(reservation => {
            const preparation = workshopPreparations.find(item => item.reservation_id === reservation.id);
            const totalReserved = reservation.lines?.reduce((sum, line) => sum + Number(line.reserved_quantity || 0), 0) || 0;
            const productionLaunched = isReservationProductionLaunched(reservation);
            let nextAction = 'Créer bon atelier';
            let tone = 'blue';
            if (preparation?.status === 'draft') {
                nextAction = 'Préparer lignes';
                tone = 'amber';
            } else if (preparation?.status === 'ready') {
                nextAction = 'Remettre atelier';
                tone = 'blue';
            } else if (preparation?.status === 'handed_over' && productionLaunched) {
                nextAction = 'Consommer débit réel';
                tone = 'emerald';
            } else if (preparation?.status === 'handed_over') {
                nextAction = 'Lancer fabrication';
                tone = 'slate';
            }
            const contextOk = Boolean(reservation.sale_order_id || reservation.production_order_id || reservation.order_reference || reservation.sale_reference);
            return {
                reservation,
                preparation,
                totalReserved,
                productionLaunched,
                nextAction,
                tone,
                contextOk,
            };
        });
    const toneClasses = {
        blue: 'border-blue-100 bg-blue-50 text-blue-900',
        emerald: 'border-emerald-100 bg-emerald-50 text-emerald-900',
        slate: 'border-slate-200 bg-slate-50 text-slate-900',
        amber: 'border-amber-100 bg-amber-50 text-amber-900',
    };
    const activeKeys = {
        workshop: ['workshop'],
        catalog: ['catalog', 'drafts', 'services', 'product-detail'],
        stock: ['stock', 'locations', 'location-detail'],
        audit: ['audit'],
        'physical-inventory': ['physical-inventory'],
    };

    return (
        <section className="px-6 pb-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-[0.24em] text-slate-400">Accueil gestion stock</p>
                        <h3 className="text-base font-black text-slate-950">Priorité atelier : traiter le débit, puis utiliser les outils stock.</h3>
                    </div>
                    <p className="text-xs font-bold text-slate-500">Lecture simple : action principale → outils → audit</p>
                </div>

                <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_260px]">
                    <button
                        type="button"
                        onClick={onWorkshop}
                        disabled={!canUseWorkshop}
                        className={`group overflow-hidden rounded-2xl border text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md ${
                            canUseWorkshop
                                ? 'border-amber-200 bg-amber-50 text-amber-950'
                                : 'border-slate-200 bg-white text-slate-400'
                        }`}
                    >
                        <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_220px] lg:items-stretch">
                            <div className="min-w-0 flex-1">
                                <div className="mb-3 inline-flex items-center gap-2 rounded-full bg-amber-500 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-white shadow-sm">
                                    <ArrowRight className="h-3.5 w-3.5" />
                                    Départ atelier
                                </div>
                                <h4 className="text-xl font-black leading-tight text-slate-950">Commencer par le débit atelier</h4>
                                <p className="mt-1.5 max-w-2xl text-sm font-bold leading-relaxed text-slate-600">
                                    L’opérateur importe le bon de débit, prépare la matière, remet à l’atelier puis consomme uniquement au débit réel.
                                </p>
                                <div className="mt-4 grid gap-2 md:grid-cols-2 2xl:grid-cols-4">
                                    {workshopSteps.map(([step, title, detail]) => (
                                        <div key={step} className="rounded-xl border border-amber-100 bg-white px-3 py-2.5 shadow-sm">
                                            <div className="flex items-center gap-2">
                                                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-100 text-[10px] font-black text-amber-700">{step}</span>
                                                <p className="truncate text-sm font-black text-slate-950">{title}</p>
                                            </div>
                                            <p className="mt-1.5 text-xs font-bold leading-snug text-slate-500">{detail}</p>
                                        </div>
                                    ))}
                                </div>
                            </div>
                            <div className="flex flex-col justify-between rounded-2xl border border-amber-200 bg-white p-4">
                                <div>
                                    <p className="text-[10px] font-black uppercase tracking-widest text-amber-600">File en cours</p>
                                    <p className="mt-1 text-4xl font-black text-amber-900">{Number(reservationsCount || 0).toLocaleString('fr-FR')}</p>
                                    <p className="text-xs font-black uppercase tracking-widest text-amber-700">réservation(s) ouverte(s)</p>
                                </div>
                                <span className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-black text-white group-hover:bg-amber-600">
                                    Ouvrir débit atelier
                                    <ArrowRight className="h-4 w-4" />
                                </span>
                            </div>
                        </div>
                        <div className="border-t border-amber-100 bg-white/70 px-4 py-3">
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <p className="text-[10px] font-black uppercase tracking-[0.24em] text-amber-700">File guidée</p>
                                    <p className="text-xs font-bold text-slate-600">Prochain bon à traiter, avec la prochaine action visible.</p>
                                </div>
                                {reservationsCount > guidedReservations.length && (
                                    <span className="rounded-full bg-amber-100 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-amber-800">
                                        +{reservationsCount - guidedReservations.length} autre(s)
                                    </span>
                                )}
                            </div>
                            {guidedReservations.length > 0 ? (
                                <div className="grid gap-2">
                                    {guidedReservations.map(({ reservation, preparation, totalReserved, nextAction, tone, contextOk }) => {
                                        const toneClass = {
                                            amber: 'bg-amber-50 text-amber-800 border-amber-200',
                                            blue: 'bg-blue-50 text-blue-800 border-blue-200',
                                            emerald: 'bg-emerald-50 text-emerald-800 border-emerald-200',
                                            slate: 'bg-slate-50 text-slate-700 border-slate-200',
                                        }[tone];
                                        return (
                                            <div key={reservation.id || reservation.reference} className="rounded-xl border border-amber-100 bg-white p-3 shadow-sm">
                                                <div className="flex items-start justify-between gap-3">
                                                    <div className="min-w-0">
                                                        <p className="truncate text-sm font-black text-slate-950">
                                                            {reservation.order_reference || reservation.project_reference || reservation.reference || `Réservation #${reservation.id}`}
                                                        </p>
                                                        <p className="mt-1 text-xs font-bold text-slate-500">
                                                            {(reservation.lines?.length || 0).toLocaleString('fr-FR')} ligne(s) · {totalReserved.toLocaleString('fr-FR')} réservé
                                                        </p>
                                                    </div>
                                                    <span className={`shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-black uppercase tracking-wide ${toneClass}`}>
                                                        {nextAction}
                                                    </span>
                                                </div>
                                                <div className="mt-2 flex flex-wrap gap-1.5">
                                                    <span className={`rounded-md px-2 py-1 text-[10px] font-black uppercase tracking-wide ${
                                                        contextOk ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                                                    }`}>
                                                        {contextOk ? 'Dossier lié' : 'Dossier à vérifier'}
                                                    </span>
                                                    <span className="rounded-md bg-slate-100 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-slate-600">
                                                        {preparation?.reference || 'Bon à créer'}
                                                    </span>
                                                    {preparation?.status === 'handed_over' && !isReservationProductionLaunched(reservation) && (
                                                        <span className="rounded-md bg-orange-50 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-orange-700">
                                                            Fabrication non lancée
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="mt-3 flex items-center justify-end border-t border-slate-100 pt-3">
                                                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-950 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-white">
                                                        Traiter
                                                        <ArrowRight className="h-3.5 w-3.5" />
                                                    </span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div className="rounded-2xl border border-dashed border-amber-200 bg-white p-4 text-sm font-bold text-amber-800">
                                    Aucun débit ouvert : cliquez sur “Ouvrir débit atelier” pour importer le prochain bon.
                                </div>
                            )}
                        </div>
                    </button>

                    <div className="grid gap-3">
                        {urgentItems.map(([label, value, detail, tone]) => {
                            const toneClass = {
                                amber: 'border-amber-100 bg-amber-50 text-amber-900',
                                blue: 'border-blue-100 bg-blue-50 text-blue-900',
                                slate: 'border-slate-200 bg-white text-slate-900',
                            }[tone];
                            return (
                                <div key={label} className={`rounded-2xl border px-4 py-3 ${toneClass}`}>
                                    <div className="flex items-center justify-between gap-3 xl:flex-col xl:items-start">
                                        <div>
                                            <p className="text-[10px] font-black uppercase tracking-widest opacity-60">{label}</p>
                                            <p className="mt-1 text-2xl font-black">{Number(value || 0).toLocaleString('fr-FR')}</p>
                                        </div>
                                        <p className="max-w-[150px] text-right text-xs font-bold opacity-70 xl:text-left">{detail}</p>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div className="mt-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
                        <div>
                            <p className="text-[10px] font-black uppercase tracking-[0.24em] text-slate-400">Outils stock</p>
                            <p className="text-xs font-bold text-slate-600">À ouvrir quand il faut gérer le catalogue, contrôler, compter ou auditer.</p>
                        </div>
                    </div>
                    <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-5">
                        {secondaryCards.map(card => {
                        const Icon = card.Icon;
                        const active = (activeKeys[card.key] || [card.key]).includes(currentMenu);
                        return (
                            <button
                                key={card.key}
                                type="button"
                                onClick={card.onClick}
                                className={`rounded-xl border bg-white p-3 text-left transition-all hover:-translate-y-0.5 hover:shadow-sm ${
                                    active ? `${toneClasses[card.tone]} ring-2 ring-slate-900/10` : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                                }`}
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="text-sm font-black leading-snug">{card.title}</p>
                                        <p className="mt-1 text-xs font-bold leading-snug opacity-70">{card.detail}</p>
                                    </div>
                                    <span className="rounded-xl bg-white/70 p-2 shadow-sm">
                                        <Icon className="h-4 w-4" />
                                    </span>
                                </div>
                                <div className="mt-3 flex items-end justify-between gap-3">
                                    <div>
                                        <p className="text-2xl font-black">{Number(card.metric || 0).toLocaleString('fr-FR')}</p>
                                        <p className="text-[10px] font-black uppercase tracking-widest opacity-60">{card.suffix}</p>
                                    </div>
                                    <span className="rounded-lg bg-slate-950 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-white">
                                        {card.action}
                                    </span>
                                </div>
                            </button>
                        );
                        })}
                    </div>
                </div>
            </div>
        </section>
    );
}

function StockUXGuide({
    activeKey,
    todoTotal,
    riskTotal,
    productsCount,
    locationsCount,
    reservationsCount,
    inventoryCount,
    onTodo,
    onStock,
    onWorkshop,
    onInventory,
}) {
    const cards = [
        {
            key: 'todo',
            eyebrow: '1 · Prioriser',
            title: 'File à traiter',
            detail: 'Ruptures, brouillons, réservations et inventaires ouverts.',
            metric: todoTotal,
            suffix: 'point(s)',
            Icon: AlertTriangle,
            tone: riskTotal > 0 ? 'red' : 'slate',
            onClick: onTodo,
        },
        {
            key: 'stock',
            eyebrow: '2 · Exploiter',
            title: 'Stock réel',
            detail: 'Articles actifs, quantités disponibles et zones physiques.',
            metric: productsCount,
            suffix: `${locationsCount} zone(s)`,
            Icon: Package,
            tone: 'emerald',
            onClick: onStock,
        },
        {
            key: 'workshop',
            eyebrow: '3 · Atelier',
            title: 'Réservations',
            detail: 'Préparer, remettre, puis consommer seulement au débit réel.',
            metric: reservationsCount,
            suffix: 'ouverte(s)',
            Icon: ArrowRight,
            tone: reservationsCount > 0 ? 'amber' : 'slate',
            onClick: onWorkshop,
        },
        {
            key: 'physical-inventory',
            eyebrow: '4 · Contrôler',
            title: 'Inventaire physique',
            detail: 'Compter le réel, justifier les écarts et valider les ajustements.',
            metric: inventoryCount,
            suffix: 'campagne(s)',
            Icon: ClipboardCheck,
            tone: inventoryCount > 0 ? 'blue' : 'slate',
            onClick: onInventory,
        },
    ];
    const toneClasses = {
        slate: 'border-slate-200 bg-white text-slate-900',
        red: 'border-red-200 bg-red-50 text-red-950',
        blue: 'border-blue-200 bg-blue-50 text-blue-950',
        emerald: 'border-emerald-200 bg-emerald-50 text-emerald-950',
        amber: 'border-amber-200 bg-amber-50 text-amber-950',
    };
    const iconClasses = {
        slate: 'bg-slate-100 text-slate-600',
        red: 'bg-red-100 text-red-700',
        blue: 'bg-blue-100 text-blue-700',
        emerald: 'bg-emerald-100 text-emerald-700',
        amber: 'bg-amber-100 text-amber-700',
    };

    return (
        <div className="px-4 sm:px-6 pb-2">
            <div className="grid gap-2 md:grid-cols-2 2xl:grid-cols-4">
                {cards.map(card => {
                    const Icon = card.Icon;
                    const active = activeKey === card.key;
                    return (
                        <button
                            key={card.key}
                            type="button"
                            onClick={card.onClick}
                            className={`group rounded-2xl border px-4 py-3 text-left transition-all hover:-translate-y-0.5 hover:shadow-sm ${toneClasses[card.tone]} ${active ? 'ring-2 ring-blue-500/30' : ''}`}
                        >
                            <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="text-[10px] font-black uppercase tracking-[0.22em] opacity-60">{card.eyebrow}</p>
                                    <h4 className="mt-0.5 font-black">{card.title}</h4>
                                </div>
                                <span className={`rounded-xl p-2 ${iconClasses[card.tone]}`}>
                                    <Icon className="h-4 w-4" />
                                </span>
                            </div>
                            <div className="mt-2 flex items-end justify-between gap-3">
                                <span className="text-2xl font-black leading-none">{Number(card.metric || 0).toLocaleString('fr-FR')}</span>
                                <span className="text-[10px] font-black uppercase tracking-widest opacity-60">{card.suffix}</span>
                            </div>
                            <p className="mt-2 hidden text-xs font-bold leading-relaxed opacity-70 xl:block">{card.detail}</p>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function InventoryCountingGuide({
    selectedVariant,
    selectedLocation,
    expectedQuantity,
    countedQuantity,
    variance,
    isBlindCounting,
    pendingCount,
    recountCount,
    varianceCount,
    unjustifiedVarianceCount,
    okCount,
    totalLines,
    nextLine,
    currentLineNeedsReason,
    canCount,
    busy,
    onFocusLine,
    onClear,
}) {
    const hasSelection = Boolean(selectedVariant && selectedLocation);
    const varianceTone = isBlindCounting
        ? 'slate'
        : variance === null
            ? 'slate'
            : Math.abs(variance) < 0.000001
                ? 'emerald'
                : 'amber';
    const toneClasses = {
        slate: 'border-slate-200 bg-white text-slate-900',
        emerald: 'border-emerald-200 bg-emerald-50 text-emerald-950',
        amber: 'border-amber-200 bg-amber-50 text-amber-950',
    };
    const stepItems = [
        { label: 'À compter', value: pendingCount, className: 'bg-slate-100 text-slate-700' },
        { label: 'Recompte', value: recountCount, className: 'bg-red-100 text-red-700' },
        { label: 'Écart', value: varianceCount, className: 'bg-amber-100 text-amber-700' },
        { label: 'À justifier', value: unjustifiedVarianceCount, className: 'bg-orange-100 text-orange-700' },
        { label: 'OK', value: okCount, className: 'bg-emerald-100 text-emerald-700' },
    ];
    const operatorSteps = ['Créer', 'Compter', 'Justifier', 'Valider'];

    return (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-4 flex flex-wrap gap-2">
                {operatorSteps.map((step, index) => (
                    <span
                        key={step}
                        className={`rounded-full border px-3 py-1 text-[10px] font-black uppercase tracking-widest ${
                            index === 1
                                ? 'border-blue-200 bg-blue-50'
                                : index === 2 && (varianceCount > 0 || currentLineNeedsReason || unjustifiedVarianceCount > 0)
                                    ? 'border-amber-200 bg-amber-50'
                                    : 'border-slate-100 bg-slate-50'
                        }`}
                    >
                        {index + 1}. {step}
                    </span>
                ))}
            </div>
            <div className="flex flex-col gap-4 xl:flex-row xl:items-stretch xl:justify-between">
                <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-black uppercase tracking-[0.24em] text-blue-600">Comptage guidé</p>
                    <h5 className="mt-1 text-lg font-black text-slate-950">Comptage par emplacement</h5>
                    <p className="mt-1 text-xs font-bold text-slate-500">
                        Chargez une ligne ou scannez un article pour commencer.
                    </p>
                    <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-3 2xl:grid-cols-5">
                        {stepItems.map(item => (
                            <div key={item.label} className="rounded-xl border border-slate-100 bg-slate-50 p-2.5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{item.label}</p>
                                <p className={`mt-1 inline-flex min-w-10 justify-center rounded-lg px-2 py-1 text-base font-black ${item.className}`}>
                                    {Number(item.value || 0).toLocaleString('fr-FR')}
                                </p>
                            </div>
                        ))}
                    </div>
                </div>

                <div className="grid min-w-0 gap-3 lg:grid-cols-2 xl:w-[54%]">
                    <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
                        <p className="text-[10px] font-black uppercase tracking-widest text-blue-600">Prochaine action</p>
                        {nextLine ? (
                            <>
                                <p className="mt-2 truncate font-black text-slate-950">{nextLine.variant?.reference || `Variante #${nextLine.variant_id}`}</p>
                                <p className="text-xs font-bold text-slate-600">{nextLine.location?.name || `Lieu #${nextLine.location_id}`}</p>
                                <button
                                    type="button"
                                    onClick={() => onFocusLine(nextLine)}
                                    disabled={!canCount || busy}
                                    className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-3 text-sm font-black text-white hover:bg-blue-500 disabled:bg-slate-300"
                                >
                                    {nextLine.status === 'recount' ? 'Charger le recompte' : 'Charger la ligne suivante'}
                                </button>
                            </>
                        ) : (
                            <div className="mt-3 rounded-xl border border-emerald-100 bg-white p-4 text-sm font-bold text-emerald-700">
                                Toutes les lignes prévues sont traitées. Vous pouvez vérifier les écarts ou valider.
                            </div>
                        )}
                    </div>

                    <div className={`rounded-2xl border p-4 ${toneClasses[varianceTone]}`}>
                        <p className="text-[10px] font-black uppercase tracking-widest opacity-60">Contrôle immédiat</p>
                        {hasSelection ? (
                            <>
                                <p className="mt-2 truncate font-black">{selectedVariant.reference} · {selectedLocation.name}</p>
                                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                                    <div className="rounded-xl bg-white/70 p-2">
                                        <p className="text-[9px] font-black uppercase tracking-widest opacity-50">Système</p>
                                        <p className="font-black">{isBlindCounting ? '•••' : Number(expectedQuantity || 0).toLocaleString('fr-FR')}</p>
                                    </div>
                                    <div className="rounded-xl bg-white/70 p-2">
                                        <p className="text-[9px] font-black uppercase tracking-widest opacity-50">Compté</p>
                                        <p className="font-black">{countedQuantity === null ? '—' : Number(countedQuantity).toLocaleString('fr-FR')}</p>
                                    </div>
                                    <div className="rounded-xl bg-white/70 p-2">
                                        <p className="text-[9px] font-black uppercase tracking-widest opacity-50">Écart</p>
                                        <p className="font-black">
                                            {isBlindCounting ? '•••' : variance === null ? '—' : `${variance > 0 ? '+' : ''}${Number(variance).toLocaleString('fr-FR')}`}
                                        </p>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={onClear}
                                    disabled={busy}
                                    className="mt-3 text-xs font-black text-slate-500 underline disabled:opacity-40"
                                >
                                    Effacer la sélection
                                </button>
                            </>
                        ) : (
                            <div className="mt-3 rounded-xl border border-dashed border-slate-200 bg-white/70 p-4 text-sm font-bold text-slate-500">
                                Scannez une référence ou chargez la prochaine ligne pour afficher le contrôle.
                            </div>
                        )}
                        {currentLineNeedsReason && (
                            <div className="mt-3 rounded-xl border border-amber-200 bg-white p-3 text-xs font-black text-amber-800">
                                Garde-fou actif : motif obligatoire avant ajout de cette ligne.
                            </div>
                        )}
                    </div>
                </div>
            </div>
            {totalLines > 0 && (
                <p className="mt-4 text-xs font-bold text-slate-400">
                    Parcours recommandé : charger la prochaine ligne → scanner ou confirmer la référence → saisir la quantité réelle → ajouter → passer à la suivante.
                </p>
            )}
        </section>
    );
}

function InventoryValidationReviewPanel({
    session,
    impactLines,
    summary,
    priorityAnomalyCount,
    recommendedRecountCount,
    canViewExpected,
    busy,
    onClose,
    onConfirm,
}) {
    const formatQty = value => Number(value || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
    const formatMoney = value => Number(value || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
    const shownLines = impactLines.slice(0, 6);
    const isApplyAfterApproval = session?.status === 'pending_approval' && session?.finance_approved_at;
    return (
        <section className="rounded-3xl border border-emerald-200 bg-emerald-50/60 p-5 shadow-sm">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.24em] text-emerald-700">Revue avant ajustement</p>
                    <h5 className="mt-1 text-xl font-black text-slate-950">
                        {isApplyAfterApproval ? 'Appliquer les ajustements approuvés' : 'Valider les écarts comptés'}
                    </h5>
                    <p className="mt-1 max-w-3xl text-sm font-bold text-slate-600">
                        Ces lignes créeront des mouvements de stock traçables sur la campagne {session?.reference}. Le stock réel sera modifié seulement après confirmation.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={busy}
                        className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-black text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                        Continuer à vérifier
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        disabled={busy}
                        className="rounded-xl bg-emerald-600 px-5 py-3 text-sm font-black text-white hover:bg-emerald-500 disabled:bg-slate-300"
                    >
                        {busy ? 'Application...' : isApplyAfterApproval ? 'Appliquer au stock' : 'Valider cette campagne'}
                    </button>
                </div>
            </div>

            <div className="mt-5 grid gap-3 md:grid-cols-4">
                <div className="rounded-2xl border border-white bg-white p-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Lignes avec écart</p>
                    <p className="mt-2 text-2xl font-black text-slate-950">{impactLines.length}</p>
                </div>
                <div className="rounded-2xl border border-white bg-white p-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Entrées stock</p>
                    <p className="mt-2 text-2xl font-black text-blue-700">+{formatQty(summary.positiveQty)}</p>
                </div>
                <div className="rounded-2xl border border-white bg-white p-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Sorties stock</p>
                    <p className="mt-2 text-2xl font-black text-amber-700">-{formatQty(summary.negativeQty)}</p>
                </div>
                <div className="rounded-2xl border border-white bg-white p-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Valeur absolue</p>
                    <p className="mt-2 text-2xl font-black text-slate-950">
                        {canViewExpected ? formatMoney(session?.absolute_variance_value ?? summary.absoluteValue) : 'Masquée'}
                    </p>
                </div>
            </div>

            {(priorityAnomalyCount > 0 || recommendedRecountCount > 0 || summary.missingReasons > 0) && (
                <div className="mt-4 rounded-2xl border border-amber-200 bg-white p-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-amber-600">Points de contrôle</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                        {priorityAnomalyCount > 0 && <span className="rounded-lg bg-red-50 px-3 py-1 text-xs font-black text-red-700">{priorityAnomalyCount} anomalie(s) prioritaire(s)</span>}
                        {recommendedRecountCount > 0 && <span className="rounded-lg bg-orange-50 px-3 py-1 text-xs font-black text-orange-700">{recommendedRecountCount} recompte(s) conseillé(s)</span>}
                        {summary.missingReasons > 0 && <span className="rounded-lg bg-amber-50 px-3 py-1 text-xs font-black text-amber-700">{summary.missingReasons} motif(s) manquant(s)</span>}
                    </div>
                </div>
            )}

            <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="grid grid-cols-[1.3fr_1fr_100px_1fr] gap-3 border-b border-slate-100 bg-slate-50 px-4 py-3 text-[10px] font-black uppercase tracking-widest text-slate-400">
                    <span>Référence</span>
                    <span>Emplacement</span>
                    <span className="text-right">Écart</span>
                    <span>Motif</span>
                </div>
                {shownLines.map(line => (
                    <div key={line.id} className="grid grid-cols-[1.3fr_1fr_100px_1fr] gap-3 border-b border-slate-100 px-4 py-3 text-sm last:border-b-0">
                        <div className="min-w-0">
                            <p className="truncate font-black text-slate-900">{line.variant?.reference || `Variante #${line.variant_id}`}</p>
                            <p className="truncate text-xs font-bold text-slate-400">{line.variant?.product_name || line.variant?.color || 'Article stock'}</p>
                        </div>
                        <p className="truncate font-bold text-slate-600">{line.location?.name || `Lieu #${line.location_id}`}</p>
                        <p className={`text-right font-black ${Number(line.variance_quantity || 0) > 0 ? 'text-blue-700' : 'text-amber-700'}`}>
                            {Number(line.variance_quantity || 0) > 0 ? '+' : ''}{formatQty(line.variance_quantity)}
                        </p>
                        <p className="truncate font-bold text-slate-600">{line.reason || 'Motif non renseigné'}</p>
                    </div>
                ))}
                {impactLines.length === 0 && (
                    <div className="px-4 py-6 text-center text-sm font-bold text-emerald-700">
                        Aucun écart : la validation clôture la campagne sans mouvement d'ajustement.
                    </div>
                )}
            </div>
            {impactLines.length > shownLines.length && (
                <p className="mt-2 text-xs font-bold text-slate-500">
                    {impactLines.length - shownLines.length} autre(s) ligne(s) avec écart restent visibles dans le tableau complet.
                </p>
            )}
        </section>
    );
}

function StockRiskView({
    loading,
    needs,
    summary,
    criticalNeeds,
    blockedNeeds,
    coveredNeeds,
    longLeadTimeNeeds,
    replenishmentNeeds = [],
    onOpenPurchases,
    canCreatePurchaseRequest,
    riskActionVariantId,
    onCreatePurchaseRequest,
    onCreateGroupedPurchaseRequests,
    groupPurchaseRequestSaving,
    onResolveBlockedNeed,
    onOpenProduct,
}) {
    const [selectedNeedIds, setSelectedNeedIds] = useState([]);
    const formatQty = value => Number(value || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
    const priorityLabel = priority => ({
        CRITICAL: 'Rupture',
        URGENT: 'Sous seuil',
        TO_PLAN: 'À planifier',
        COVERED: 'Couvert',
    }[String(priority || '').toUpperCase()] || 'À surveiller');
    const priorityClass = priority => ({
        CRITICAL: 'bg-red-100 text-red-700 border-red-200',
        URGENT: 'bg-amber-100 text-amber-700 border-amber-200',
        TO_PLAN: 'bg-blue-100 text-blue-700 border-blue-200',
        COVERED: 'bg-emerald-100 text-emerald-700 border-emerald-200',
    }[String(priority || '').toUpperCase()] || 'bg-slate-100 text-slate-600 border-slate-200');
    const formatOrigins = origins => {
        const labels = {
            OUT_OF_STOCK: 'rupture',
            UNDER_MIN_THRESHOLD: 'seuil bas',
            ACTIVE_RESERVATIONS: 'réservations',
            OPEN_PURCHASE_ORDER: 'commande ouverte',
            OPEN_PURCHASE_REQUEST: "demande d'achat",
        };
        return (origins || []).map(origin => labels[origin] || origin).join(' · ') || 'stock à surveiller';
    };

    const sortedNeeds = [...(needs || [])].sort((a, b) => {
        const rank = { CRITICAL: 0, URGENT: 1, TO_PLAN: 2, COVERED: 3 };
        return (rank[a.priority] ?? 9) - (rank[b.priority] ?? 9)
            || Number(b.net_need_quantity || 0) - Number(a.net_need_quantity || 0)
            || String(a.supplier || '').localeCompare(String(b.supplier || ''));
    });
    const replenishmentQueue = [...replenishmentNeeds]
        .filter(need => Number(need.net_need_quantity || 0) > 0)
        .sort((a, b) => {
            const rank = { CRITICAL: 0, URGENT: 1, TO_PLAN: 2, COVERED: 3 };
            return (rank[String(a.priority || '').toUpperCase()] ?? 9) - (rank[String(b.priority || '').toUpperCase()] ?? 9)
                || String(a.supplier || 'ZZZ').localeCompare(String(b.supplier || 'ZZZ'))
                || Number(b.net_need_quantity || 0) - Number(a.net_need_quantity || 0);
        });
    const supplierBuckets = replenishmentQueue.reduce((acc, need) => {
        const key = need.supplier || 'Fournisseur à renseigner';
        if (!acc[key]) {
            acc[key] = {
                supplier: key,
                lines: 0,
                quantity: 0,
                blocked: 0,
                critical: 0,
                leadTime: 0,
                sample: [],
            };
        }
        acc[key].lines += 1;
        acc[key].quantity += Number(need.suggested_quantity || need.net_need_quantity || 0);
        acc[key].blocked += need.is_orderable ? 0 : 1;
        acc[key].critical += String(need.priority || '').toUpperCase() === 'CRITICAL' ? 1 : 0;
        acc[key].leadTime = Math.max(acc[key].leadTime, Number(need.supplier_lead_time_days || 0));
        if (acc[key].sample.length < 3) acc[key].sample.push(need.reference || need.product_name || `#${need.variant_id}`);
        return acc;
    }, {});
    const supplierPlans = Object.values(supplierBuckets)
        .sort((a, b) => b.critical - a.critical || b.quantity - a.quantity || a.supplier.localeCompare(b.supplier))
        .slice(0, 5);
    const orderableNeeds = sortedNeeds.filter(need =>
        need.is_orderable
        && Number(need.net_need_quantity || 0) > 0
        && Number(need.suggested_quantity || need.net_need_quantity || 0) > 0
    );
    const selectedNeeds = orderableNeeds.filter(need => selectedNeedIds.includes(need.variant_id));
    const selectedGroups = selectedNeeds.reduce((acc, need) => {
        const supplier = need.supplier || 'Sans fournisseur';
        if (!acc[supplier]) acc[supplier] = { supplier, lines: 0, quantity: 0 };
        acc[supplier].lines += 1;
        acc[supplier].quantity += Number(need.suggested_quantity || need.net_need_quantity || 0);
        return acc;
    }, {});
    const toggleNeedSelection = (need) => {
        if (!need?.variant_id) return;
        setSelectedNeedIds(prev => (
            prev.includes(need.variant_id)
                ? prev.filter(id => id !== need.variant_id)
                : [...prev, need.variant_id]
        ));
    };
    const selectSupplierNeeds = (supplier) => {
        const ids = orderableNeeds
            .filter(need => need.supplier === supplier)
            .map(need => need.variant_id);
        setSelectedNeedIds(prev => Array.from(new Set([...prev, ...ids])));
    };
    const selectAllOrderableNeeds = () => setSelectedNeedIds(orderableNeeds.map(need => need.variant_id));
    const clearSelectedNeeds = () => setSelectedNeedIds([]);
    const submitGroupedSelection = async () => {
        const ok = await onCreateGroupedPurchaseRequests?.(selectedNeeds);
        if (ok) clearSelectedNeeds();
    };

    return (
        <div className="w-full space-y-4">
            <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
                <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.24em] text-red-500">Pilotage intelligent stock</p>
                    <h2 className="mt-1 text-2xl font-black tracking-tight text-slate-950">Stock à risque</h2>
                    <p className="mt-1 max-w-3xl text-sm font-bold text-slate-500">
                        Ruptures futures, seuils bas, fournisseurs bloquants, commandes entrantes et recommandations d'achat priorisées.
                    </p>
                </div>
                <div className="flex flex-wrap gap-3">
                    <button
                        type="button"
                        onClick={onOpenPurchases}
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-black text-white shadow-sm hover:bg-slate-800"
                    >
                        <Truck className="h-4 w-4" />
                        Aller aux achats
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-6">
                <RiskMetric title="Critiques" value={summary.critical_count || criticalNeeds.length} tone="red" detail="Disponible nul ou négatif" />
                <RiskMetric title="Sous seuil" value={summary.urgent_count || 0} tone="amber" detail="À sécuriser avant promesse" />
                <RiskMetric title="Bloqués" value={summary.blocked_count || blockedNeeds.length} tone="rose" detail="Fournisseur absent/bloqué" />
                <RiskMetric title="Couverts" value={summary.covered_count || coveredNeeds.length} tone="emerald" detail="Commande ou demande ouverte" />
                <RiskMetric title="Délai long" value={longLeadTimeNeeds.length} tone="blue" detail="Fournisseur >= 14 jours" />
                <RiskMetric title="À arbitrer" value={replenishmentQueue.length} tone="emerald" detail="Ligne(s) achat" />
            </div>

            <section className="rounded-2xl border border-blue-200 bg-blue-50/70 p-3 shadow-sm">
                <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                    <div className="min-w-0">
                        <p className="text-[10px] font-black uppercase tracking-[0.24em] text-blue-700">Demandes groupées</p>
                        <p className="mt-1 text-sm font-bold text-blue-900/70">
                            Sélectionner les lignes prêtes, puis créer une demande par fournisseur.
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={selectAllOrderableNeeds}
                                disabled={orderableNeeds.length === 0}
                                className="rounded-xl bg-white px-3 py-2 text-xs font-black text-blue-700 shadow-sm hover:bg-blue-100 disabled:text-slate-400"
                            >
                                Tout sélectionner ({orderableNeeds.length})
                            </button>
                            <button
                                type="button"
                                onClick={clearSelectedNeeds}
                                disabled={selectedNeeds.length === 0}
                                className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-black text-blue-700 hover:bg-white disabled:text-slate-400"
                            >
                                Vider sélection
                            </button>
                            {supplierPlans.filter(plan => !plan.blocked).slice(0, 4).map(plan => (
                                <button
                                    key={plan.supplier}
                                    type="button"
                                    onClick={() => selectSupplierNeeds(plan.supplier)}
                                    className="rounded-xl border border-blue-100 bg-white px-3 py-2 text-xs font-black text-slate-700 hover:text-blue-700"
                                >
                                    + {plan.supplier}
                                </button>
                            ))}
                        <span className="rounded-xl border border-blue-200 bg-white px-3 py-2 text-xs font-black text-blue-700">
                            {selectedNeeds.length} ligne(s) · {Object.keys(selectedGroups).length} fournisseur(s)
                        </span>
                        <button
                            type="button"
                            onClick={submitGroupedSelection}
                            disabled={!canCreatePurchaseRequest || selectedNeeds.length === 0 || groupPurchaseRequestSaving}
                            className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-black text-white shadow-sm hover:bg-blue-500 disabled:bg-slate-300 disabled:text-slate-500"
                        >
                            {groupPurchaseRequestSaving ? 'Création...' : 'Créer demandes'}
                        </button>
                        {!canCreatePurchaseRequest && (
                            <p className="text-xs font-bold text-amber-600">Permission achats requise.</p>
                        )}
                    </div>
                </div>
            </section>

            <div className="grid grid-cols-1 gap-6 2xl:grid-cols-[1fr_420px]">
                <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
                        <div>
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Priorités articles</p>
                            <h3 className="text-xl font-black text-slate-950">Références à sécuriser</h3>
                        </div>
                        <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-600">
                            {sortedNeeds.length} ligne(s)
                        </span>
                    </div>

                    {loading ? (
                        <div className="p-10 text-center text-sm font-black text-slate-400">Analyse des risques stock...</div>
                    ) : sortedNeeds.length === 0 ? (
                        <div className="p-10 text-center">
                            <Check className="mx-auto mb-3 h-10 w-10 text-emerald-400" />
                            <p className="font-black text-slate-700">Aucun stock à risque détecté.</p>
                            <p className="mt-1 text-sm font-bold text-slate-400">Les articles actifs semblent couverts par le stock et les approvisionnements.</p>
                        </div>
                    ) : (
                        <div className="divide-y divide-slate-100">
                            {sortedNeeds.map(need => (
                                <div key={need.variant_id} className="grid grid-cols-1 gap-4 px-5 py-4 xl:grid-cols-[42px_1.2fr_140px_140px_150px_170px] xl:items-center">
                                    <div>
                                        {need.is_orderable && Number(need.net_need_quantity || 0) > 0 ? (
                                            <label className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100">
                                                <input
                                                    type="checkbox"
                                                    checked={selectedNeedIds.includes(need.variant_id)}
                                                    onChange={() => toggleNeedSelection(need)}
                                                    className="h-4 w-4 rounded border-blue-300 text-blue-600 focus:ring-blue-500"
                                                    title="Ajouter à la demande groupée"
                                                />
                                            </label>
                                        ) : (
                                            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-100 bg-slate-50 text-slate-300">
                                                —
                                            </span>
                                        )}
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className={`rounded-lg border px-2 py-1 text-[10px] font-black uppercase tracking-widest ${priorityClass(need.priority)}`}>
                                                {priorityLabel(need.priority)}
                                            </span>
                                            {need.supplier_status === 'BLOCKED' && (
                                                <span className="rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-[10px] font-black uppercase tracking-widest text-red-700">
                                                    fournisseur bloqué
                                                </span>
                                            )}
                                            {Number(need.supplier_lead_time_days || 0) > 0 && (
                                                <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-black uppercase tracking-widest text-slate-500">
                                                    {need.supplier_lead_time_days} j
                                                </span>
                                            )}
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => onOpenProduct?.(need.product_id)}
                                            className="mt-2 block text-left text-base font-black text-slate-950 hover:text-blue-700"
                                        >
                                            {need.product_name}
                                        </button>
                                        <p className="mt-1 text-xs font-mono font-black text-slate-400">{need.reference}</p>
                                        <p className="mt-2 text-xs font-bold text-slate-500">{need.reason || formatOrigins(need.origins)}</p>
                                    </div>

                                    <RiskQty label="Disponible" value={need.available_quantity} tone={Number(need.available_quantity || 0) <= 0 ? 'red' : 'slate'} />
                                    <RiskQty label="Réservé" value={need.reserved_quantity} tone={Number(need.reserved_quantity || 0) > 0 ? 'amber' : 'slate'} />
                                    <div>
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">À acheter net</p>
                                        <p className="mt-1 text-lg font-black text-slate-950">{formatQty(need.net_need_quantity)}</p>
                                        <p className="text-[11px] font-bold text-slate-400">suggéré {formatQty(need.suggested_quantity)}</p>
                                    </div>
                                    <div className="space-y-2">
                                        <p className="truncate text-xs font-black uppercase tracking-widest text-slate-400">{need.supplier || 'Sans fournisseur'}</p>
                                        <p className={`text-xs font-bold ${need.is_orderable ? 'text-slate-500' : 'text-red-600'}`}>
                                            {need.blocked_reason || need.recommended_action || (need.is_orderable ? 'Prêt pour demande achat.' : 'Fournisseur à créer ou rapprocher.')}
                                        </p>
                                        {need.is_orderable && Number(need.net_need_quantity || 0) > 0 ? (
                                            <button
                                                type="button"
                                                onClick={() => onCreatePurchaseRequest?.(need)}
                                                disabled={!canCreatePurchaseRequest || riskActionVariantId === need.variant_id}
                                                className="w-full rounded-xl bg-emerald-600 px-3 py-2 text-xs font-black text-white hover:bg-emerald-500 disabled:bg-slate-300 disabled:text-slate-500"
                                            >
                                                {riskActionVariantId === need.variant_id ? 'Création...' : "Créer demande d'achat"}
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={() => onResolveBlockedNeed?.(need)}
                                                className="w-full rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-black text-red-700 hover:bg-red-100"
                                            >
                                                {need.supplier ? 'Corriger fournisseur' : 'Renseigner fournisseur'}
                                            </button>
                                        )}
                                        {need.is_orderable && !canCreatePurchaseRequest && (
                                            <p className="text-[11px] font-bold text-amber-600">Permission achats requise.</p>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>

                <aside className="space-y-4">
                    <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-widest text-emerald-700">Plan par fournisseur</p>
                                <h3 className="mt-1 text-lg font-black text-slate-950">Regrouper avant d’acheter</h3>
                            </div>
                            <button
                                type="button"
                                onClick={onOpenPurchases}
                                className="rounded-xl bg-emerald-600 px-3 py-2 text-xs font-black text-white hover:bg-emerald-500"
                            >
                                Achats
                            </button>
                        </div>
                        <div className="mt-4 space-y-3">
                            {supplierPlans.length > 0 ? supplierPlans.map(plan => (
                                <div key={plan.supplier} className="rounded-2xl border border-emerald-100 bg-white p-4">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className="truncate font-black text-slate-950">{plan.supplier}</p>
                                            <p className="mt-1 text-xs font-bold text-slate-500">{plan.sample.join(' · ')}</p>
                                        </div>
                                        <span className={`rounded-lg px-2 py-1 text-[10px] font-black uppercase ${plan.blocked ? 'bg-red-50 text-red-700' : 'bg-emerald-100 text-emerald-700'}`}>
                                            {plan.blocked ? `${plan.blocked} bloqué(s)` : 'prêt'}
                                        </span>
                                    </div>
                                    <div className="mt-3 grid grid-cols-3 gap-2 text-xs font-black text-slate-500">
                                        <span>{plan.lines} ligne(s)</span>
                                        <span>{formatQty(plan.quantity)} à acheter</span>
                                        <span>{plan.leadTime ? `${plan.leadTime} j` : 'délai —'}</span>
                                    </div>
                                </div>
                            )) : (
                                <div className="rounded-2xl border border-emerald-100 bg-white p-4 text-sm font-bold text-emerald-700">
                                    Aucun réapprovisionnement net à lancer.
                                </div>
                            )}
                        </div>
                    </section>

                    <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
                        <p className="text-[10px] font-black uppercase tracking-widest text-amber-700">Lecture métier</p>
                        <h3 className="mt-1 text-lg font-black text-slate-950">Ce que le système surveille</h3>
                        <div className="mt-4 space-y-3 text-sm font-bold text-amber-900">
                            <p>Stock disponible sous le seuil mini ou à zéro.</p>
                            <p>Quantités déjà réservées pour ventes ou atelier.</p>
                            <p>Commandes fournisseur et demandes d'achat déjà ouvertes.</p>
                            <p>Fournisseurs absents, bloqués ou avec délai long.</p>
                        </div>
                    </section>

                    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Approvisionnement</p>
                        <h3 className="mt-1 text-lg font-black text-slate-950">Couverture achats</h3>
                        <div className="mt-4 grid grid-cols-2 gap-3">
                            <RiskMini label="Entrant fournisseur" value={summary.incoming_purchase_quantity} />
                            <RiskMini label="Demandes achat" value={summary.open_purchase_request_quantity} />
                            <RiskMini label="Quantité suggérée" value={summary.suggested_quantity} />
                            <RiskMini label="Fournisseurs" value={summary.suppliers_count} />
                        </div>
                    </section>
                </aside>
            </div>
        </div>
    );
}

function RiskMetric({ title, value, detail, tone }) {
    const toneClass = {
        red: 'border-red-200 bg-red-50 text-red-700',
        amber: 'border-amber-200 bg-amber-50 text-amber-700',
        rose: 'border-rose-200 bg-rose-50 text-rose-700',
        emerald: 'border-emerald-200 bg-emerald-50 text-emerald-700',
        blue: 'border-blue-200 bg-blue-50 text-blue-700',
    }[tone] || 'border-slate-200 bg-white text-slate-700';
    return (
        <div className={`rounded-2xl border px-4 py-3 shadow-sm ${toneClass}`}>
            <p className="text-[10px] font-black uppercase tracking-widest opacity-80">{title}</p>
            <p className="mt-1 text-2xl font-black">{Number(value || 0).toLocaleString('fr-FR')}</p>
            <p className="mt-1 text-xs font-bold opacity-80">{detail}</p>
        </div>
    );
}

function RiskQty({ label, value, tone }) {
    const valueClass = tone === 'red' ? 'text-red-600' : tone === 'amber' ? 'text-amber-600' : 'text-slate-950';
    return (
        <div>
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</p>
            <p className={`mt-1 text-lg font-black ${valueClass}`}>{Number(value || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}</p>
        </div>
    );
}

function RiskMini({ label, value }) {
    return (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</p>
            <p className="mt-1 text-lg font-black text-slate-950">{Number(value || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}</p>
        </div>
    );
}

function StockTodoView({
    userRole,
    isManager,
    isAdmin,
    permissions,
    roleFilter,
    setRoleFilter,
    counts,
    lowStockVariants,
    draftProducts,
    reservations,
    openInventorySessions,
    openPurchases,
    recentManualAdjustments,
    actions,
    reservationActionId,
}) {
    const roleTabs = [
        { id: 'me', label: 'Mes actions', helper: 'priorités utiles à mon profil' },
        { id: 'stock', label: 'Magasin', helper: 'ruptures, réceptions, transferts' },
        { id: 'atelier', label: 'Atelier', helper: 'réservations et débits réels' },
        { id: 'catalogue', label: 'Catalogue', helper: 'fiches à qualifier' },
        { id: 'achats', label: 'Achats', helper: 'commandes à recevoir' },
        { id: 'manager', label: 'Pilotage', helper: 'inventaire, audit, anomalies' },
    ];

    const normalizedRole = String(userRole || '').toUpperCase();
    const isPersonalMatch = itemRole => {
        if (isAdmin || isManager) return true;
        if (normalizedRole.includes('ATELIER')) return itemRole === 'atelier';
        if (normalizedRole.includes('PURCHASE') || normalizedRole.includes('ACHAT')) return itemRole === 'achats';
        return ['stock', 'catalogue'].includes(itemRole);
    };

    const formatDate = value => {
        if (!value) return 'Date non prévue';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return 'Date non prévue';
        return date.toLocaleDateString('fr-FR');
    };

    const cards = [
        {
            id: 'low-stock',
            role: 'stock',
            priority: counts.lowStock > 0 ? 'urgent' : 'ok',
            icon: AlertTriangle,
            title: 'Ruptures / seuils bas',
            metric: counts.lowStock,
            subtitle: counts.lowStock > 0 ? 'Variantes à sécuriser avant promesse client ou atelier.' : 'Aucune rupture visible.',
            actionLabel: 'Voir les ruptures',
            onAction: actions.showLowStock,
            canAct: true,
        },
        {
            id: 'reservations',
            role: 'atelier',
            priority: counts.reservations > 0 ? 'warning' : 'ok',
            icon: ArrowRight,
            title: 'Débits atelier à confirmer',
            metric: counts.reservations,
            subtitle: counts.reservations > 0 ? 'Stock réservé virtuellement, en attente de débit réel atelier.' : 'Aucune réservation atelier ouverte.',
            actionLabel: 'Ouvrir débit atelier',
            onAction: actions.openWorkshopDebit,
            canAct: permissions.reserveWorkshop,
        },
        {
            id: 'drafts',
            role: 'catalogue',
            priority: counts.drafts > 0 ? 'warning' : 'ok',
            icon: FileEdit,
            title: 'Fiches à qualifier',
            metric: counts.drafts,
            subtitle: counts.drafts > 0 ? 'Références créées sans fiche complète ni stock exploitable.' : 'Catalogue qualifié.',
            actionLabel: 'Qualifier les fiches',
            onAction: actions.showDrafts,
            canAct: permissions.qualifyCatalog,
        },
        {
            id: 'inventory',
            role: 'manager',
            priority: counts.inventory > 0 ? 'normal' : 'ok',
            icon: ClipboardCheck,
            title: 'Inventaires ouverts',
            metric: counts.inventory,
            subtitle: counts.inventory > 0 ? `${counts.inventoryIssues || 0} écart(s) ou ligne(s) à surveiller.` : 'Aucune campagne ouverte.',
            actionLabel: 'Ouvrir inventaire',
            onAction: actions.openPhysicalInventory,
            canAct: permissions.countInventory || permissions.validateInventory,
        },
        {
            id: 'purchases',
            role: 'achats',
            priority: counts.purchases > 0 ? 'normal' : 'ok',
            icon: Truck,
            title: 'Réceptions fournisseur',
            metric: counts.purchases,
            subtitle: counts.purchases > 0 ? 'Commandes fournisseur en attente ou partielles.' : 'Rien à réceptionner.',
            actionLabel: 'Aller aux achats',
            onAction: actions.openPurchases,
            canAct: permissions.receivePurchases,
        },
    ];

    const visibleCards = cards.filter(card => roleFilter === 'me' ? isPersonalMatch(card.role) : card.role === roleFilter);
    const visibleLowStock = roleFilter === 'me' || roleFilter === 'stock' ? lowStockVariants.slice(0, 5) : [];
    const visibleReservations = roleFilter === 'me' || roleFilter === 'atelier' ? reservations.slice(0, 5) : [];
    const visibleDrafts = roleFilter === 'me' || roleFilter === 'catalogue' ? draftProducts.slice(0, 5) : [];
    const visiblePurchases = roleFilter === 'me' || roleFilter === 'achats' ? openPurchases.slice(0, 5) : [];
    const visibleInventory = roleFilter === 'me' || roleFilter === 'manager' ? openInventorySessions.slice(0, 4) : [];
    const hasDetailedActions = visibleLowStock.length || visibleReservations.length || visibleDrafts.length || visiblePurchases.length || visibleInventory.length;

    const priorityClasses = {
        urgent: 'border-red-200 bg-red-50 text-red-700',
        warning: 'border-amber-200 bg-amber-50 text-amber-700',
        normal: 'border-blue-200 bg-blue-50 text-blue-700',
        ok: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    };
    const workflowCards = [
        {
            id: 'receive',
            Icon: Truck,
            title: 'Recevoir',
            subtitle: 'Entrée stock, réception fournisseur, rangement.',
            badge: `${counts.purchases || 0} commande(s) à suivre`,
            primaryLabel: 'Entrée stock',
            onPrimary: actions.openReception,
            canPrimary: permissions.receive,
            secondaryLabel: 'Achats',
            onSecondary: actions.openPurchases,
            canSecondary: permissions.receivePurchases || permissions.requestPurchases,
            tone: 'emerald',
        },
        {
            id: 'issue',
            Icon: ArrowRight,
            title: 'Sortir',
            subtitle: 'Sortie client, débit atelier ou correction documentée.',
            badge: `${counts.reservations || 0} réservation(s) atelier`,
            primaryLabel: 'Sortie stock',
            onPrimary: actions.openCustomerIssue,
            canPrimary: permissions.issueCustomer,
            secondaryLabel: 'Débit atelier',
            onSecondary: actions.openWorkshopDebit,
            canSecondary: permissions.reserveWorkshop || permissions.consumeWorkshop,
            tone: 'slate',
        },
        {
            id: 'control',
            Icon: ClipboardCheck,
            title: 'Contrôler',
            subtitle: 'Inventaire physique, écarts, audit des mouvements.',
            badge: `${counts.inventory || 0} inventaire(s) ouvert(s)`,
            primaryLabel: 'Inventaire',
            onPrimary: actions.openPhysicalInventory,
            canPrimary: permissions.countInventory || permissions.validateInventory,
            secondaryLabel: 'Mouvements',
            onSecondary: actions.openMovements,
            canSecondary: true,
            tone: 'blue',
        },
        {
            id: 'prepare',
            Icon: AlertTriangle,
            title: 'Préparer',
            subtitle: 'Ruptures futures, brouillons et demandes d’achat.',
            badge: `${counts.lowStock || 0} risque(s) stock`,
            primaryLabel: 'Stock à risque',
            onPrimary: actions.openRisk,
            canPrimary: true,
            secondaryLabel: 'Brouillons',
            onSecondary: actions.showDrafts,
            canSecondary: permissions.qualifyCatalog,
            tone: 'amber',
        },
    ];
    const workflowToneClasses = {
        emerald: {
            frame: 'border-emerald-200 bg-emerald-50/70',
            icon: 'bg-emerald-600 text-white',
            primary: 'bg-emerald-600 hover:bg-emerald-500 text-white',
            badge: 'bg-emerald-100 text-emerald-700',
        },
        slate: {
            frame: 'border-slate-200 bg-white',
            icon: 'bg-slate-900 text-white',
            primary: 'bg-slate-900 hover:bg-slate-800 text-white',
            badge: 'bg-slate-100 text-slate-600',
        },
        blue: {
            frame: 'border-blue-200 bg-blue-50/70',
            icon: 'bg-blue-600 text-white',
            primary: 'bg-blue-600 hover:bg-blue-500 text-white',
            badge: 'bg-blue-100 text-blue-700',
        },
        amber: {
            frame: 'border-amber-200 bg-amber-50/70',
            icon: 'bg-amber-500 text-white',
            primary: 'bg-amber-500 hover:bg-amber-400 text-white',
            badge: 'bg-amber-100 text-amber-700',
        },
    };

    return (
        <div className="w-full space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.22em] text-blue-600 mb-1">File d'actions stock</p>
                    <h2 className="text-2xl font-black text-slate-900 tracking-tight">À traiter maintenant</h2>
                    <p className="text-sm font-bold text-slate-500 mt-1">
                        Les priorités sont regroupées par rôle pour éviter de chercher l'action dans le catalogue.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button disabled={!permissions.receive} onClick={actions.openReception} className="px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-black shadow-sm inline-flex items-center gap-2">
                        <Truck className="w-4 h-4" />
                        Réceptionner
                    </button>
                    <button onClick={actions.openMovements} className="px-4 py-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-black inline-flex items-center gap-2">
                        <Layers className="w-4 h-4" />
                        Voir mouvements
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-4 gap-3">
                {workflowCards.map(card => {
                    const Icon = card.Icon;
                    const tone = workflowToneClasses[card.tone] || workflowToneClasses.slate;
                    return (
                        <div key={card.id} className={`rounded-2xl border p-4 shadow-sm ${tone.frame}`}>
                            <div className="flex items-start justify-between gap-3">
                                <div className="flex items-center gap-3 min-w-0">
                                    <span className={`w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0 ${tone.icon}`}>
                                        <Icon className="w-5 h-5" />
                                    </span>
                                    <div className="min-w-0">
                                        <h3 className="font-black text-slate-900 leading-tight">{card.title}</h3>
                                        <p className="text-xs font-bold text-slate-500 mt-0.5 leading-snug">{card.subtitle}</p>
                                    </div>
                                </div>
                                <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-black ${tone.badge}`}>{card.badge}</span>
                            </div>
                            <div className="mt-4 flex flex-wrap gap-2">
                                <button
                                    onClick={card.onPrimary}
                                    disabled={!card.canPrimary}
                                    className={`px-3 py-2 rounded-xl text-xs font-black disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed ${tone.primary}`}
                                >
                                    {card.primaryLabel}
                                </button>
                                {card.secondaryLabel && (
                                    <button
                                        onClick={card.onSecondary}
                                        disabled={!card.canSecondary}
                                        className="px-3 py-2 rounded-xl text-xs font-black bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                                    >
                                        {card.secondaryLabel}
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                    <p className="text-[10px] font-black uppercase tracking-[0.22em] text-slate-400">Filtrer par rôle</p>
                    <span className="text-[11px] font-black text-slate-400">{visibleCards.length} priorité(s) affichée(s)</span>
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                {roleTabs.map(tab => (
                    <button
                        key={tab.id}
                        onClick={() => setRoleFilter(tab.id)}
                        className={`shrink-0 px-4 py-3 rounded-2xl border text-left transition-all ${roleFilter === tab.id ? 'bg-slate-900 border-slate-900 text-white shadow-md' : 'bg-white border-slate-200 text-slate-600 hover:border-blue-200 hover:text-blue-700'}`}
                    >
                        <span className="block text-sm font-black">{tab.label}</span>
                        <span className={`block text-[10px] font-bold mt-0.5 ${roleFilter === tab.id ? 'text-white/60' : 'text-slate-400'}`}>{tab.helper}</span>
                    </button>
                ))}
                </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
                {visibleCards.map(card => {
                    const Icon = card.icon;
                    return (
                        <button
                            key={card.id}
                            onClick={card.onAction}
                            disabled={!card.canAct}
                            className={`text-left rounded-2xl border p-4 shadow-sm hover:shadow-md transition-all disabled:opacity-60 disabled:cursor-not-allowed ${priorityClasses[card.priority]}`}
                        >
                            <div className="flex items-start justify-between gap-3">
                                <Icon className="w-5 h-5 shrink-0" />
                                <span className="text-3xl font-black leading-none">{card.metric}</span>
                            </div>
                            <h3 className="font-black text-slate-900 mt-4">{card.title}</h3>
                            <p className="text-xs font-bold text-slate-600 mt-1 min-h-[2.5rem]">{card.subtitle}</p>
                            <span className="inline-flex items-center gap-1 text-xs font-black mt-4">
                                {card.canAct ? card.actionLabel : 'Permission requise'}
                                <ArrowRight className="w-3.5 h-3.5" />
                            </span>
                        </button>
                    );
                })}
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-[1.5fr_1fr] gap-5">
                <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                        <div>
                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Actions attendues</p>
                            <h3 className="font-black text-slate-900">Liste opérationnelle</h3>
                        </div>
                        <span className="text-xs font-black text-slate-400">{hasDetailedActions ? 'Priorisée automatiquement' : 'Rien d’urgent'}</span>
                    </div>
                    <div className="divide-y divide-slate-100">
                        {visibleReservations.map(reservation => (
                            <TodoRow
                                key={`rsv-${reservation.id}`}
                                badge="Atelier"
                                badgeClass="bg-amber-100 text-amber-700"
                                title={`Débit réel à confirmer ${reservation.reference || ''}`}
                                subtitle={reservation.order_reference || 'Réservation atelier active'}
                                meta={
                                    isReservationProductionLaunched(reservation)
                                        ? `${reservation.lines?.length || 0} ligne(s) réservée(s)`
                                        : `${reservation.lines?.length || 0} ligne(s) réservée(s) · fabrication à lancer`
                                }
                                actionLabel={isReservationProductionLaunched(reservation) ? 'Débiter' : 'Fabrication à lancer'}
                                onAction={() => actions.consumeReservation(reservation)}
                                secondaryLabel="Annuler"
                                onSecondary={() => actions.cancelReservation(reservation)}
                                disabled={
                                    reservationActionId === reservation.id
                                    || !permissions.consumeWorkshop
                                    || !isReservationProductionLaunched(reservation)
                                }
                                secondaryDisabled={reservationActionId === reservation.id || !permissions.reserveWorkshop}
                            />
                        ))}
                        {visibleLowStock.map(item => (
                            <TodoRow
                                key={`low-${item.variant.id}`}
                                badge="Magasin"
                                badgeClass="bg-red-100 text-red-700"
                                title={item.product.name}
                                subtitle={item.variant.reference}
                                meta={`Disponible ${item.availableQuantity} / seuil ${item.minThreshold}`}
                                actionLabel="Réceptionner"
                                onAction={actions.openReception}
                                disabled={!permissions.receive}
                            />
                        ))}
                        {visibleDrafts.map(product => (
                            <TodoRow
                                key={`draft-${product.id}`}
                                badge="Catalogue"
                                badgeClass="bg-amber-100 text-amber-700"
                                title={product.name}
                                subtitle={product.reference_base}
                                meta="Fiche incomplète avant exploitation stock"
                                actionLabel="Qualifier"
                                onAction={actions.showDrafts}
                                disabled={!permissions.qualifyCatalog}
                            />
                        ))}
                        {visiblePurchases.map(po => (
                            <TodoRow
                                key={`po-${po.id}`}
                                badge="Achats"
                                badgeClass="bg-blue-100 text-blue-700"
                                title={po.reference || `Commande #${po.id}`}
                                subtitle={po.supplier || 'Fournisseur non renseigné'}
                                meta={`Statut ${po.status || '-'} · prévu ${formatDate(po.expected_date)}`}
                                actionLabel="Ouvrir achats"
                                onAction={actions.openPurchases}
                                disabled={!permissions.receivePurchases}
                            />
                        ))}
                        {visibleInventory.map(session => (
                            <TodoRow
                                key={`inv-${session.id}`}
                                badge="Inventaire"
                                badgeClass="bg-indigo-100 text-indigo-700"
                                title={session.name || `Campagne #${session.id}`}
                                subtitle={session.zone_locked ? 'Zone gelée pendant comptage' : 'Campagne ouverte'}
                                meta={`Statut ${session.status || '-'}${session.lines?.length ? ` · ${session.lines.length} ligne(s)` : ''}`}
                                actionLabel="Ouvrir"
                                onAction={actions.openPhysicalInventory}
                                disabled={!permissions.countInventory && !permissions.validateInventory}
                            />
                        ))}
                        {!hasDetailedActions && (
                            <div className="p-10 text-center">
                                <Check className="w-10 h-10 mx-auto text-emerald-400 mb-3" />
                                <p className="font-black text-slate-700">Aucune action urgente pour cette vue.</p>
                                <p className="text-sm font-bold text-slate-400 mt-1">Le stock peut être consulté dans Articles & stock.</p>
                            </div>
                        )}
                    </div>
                </div>

                <div className="space-y-4">
                    <div className="rounded-2xl border border-slate-200 bg-white p-5">
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-3">Règle d’usage</p>
                        <div className="space-y-3">
                            <RoleRule icon={Truck} title="Magasin" text="réceptionne, range, transfère et traite les ruptures." />
                            <RoleRule icon={ArrowRight} title="Atelier" text="prépare et remet le bon, puis confirme le débit réel après lancement fabrication." />
                            <RoleRule icon={FileEdit} title="Catalogue" text="qualifie les brouillons avant toute exploitation stock." />
                            <RoleRule icon={ClipboardCheck} title="Manager" text="valide les inventaires, lit les écarts et audite les mouvements." />
                        </div>
                    </div>
                    <div className="rounded-2xl border border-slate-200 bg-white p-5">
                        <div className="flex items-center justify-between gap-3 mb-4">
                            <div>
                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Contrôle</p>
                                <h3 className="font-black text-slate-900">Derniers ajustements</h3>
                            </div>
                            {isAdmin && (
                                <button onClick={actions.openMovements} className="text-xs font-black text-blue-600 hover:text-blue-700">Audit</button>
                            )}
                        </div>
                        <div className="space-y-2">
                            {recentManualAdjustments.length > 0 ? recentManualAdjustments.map(tx => (
                                <div key={tx.id || tx.reference} className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                    <p className="font-black text-sm text-slate-800">{tx.item_name || tx.reference}</p>
                                    <p className="text-xs font-bold text-slate-500">{tx.business_reason || tx.source_screen || 'Mouvement inventaire'} · {formatDate(tx.created_at)}</p>
                                </div>
                            )) : (
                                <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-4 text-sm font-bold text-emerald-700">
                                    Aucun ajustement manuel récent à vérifier.
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

function TodoRow({ badge, badgeClass, title, subtitle, meta, actionLabel, onAction, secondaryLabel, onSecondary, disabled = false, secondaryDisabled = disabled }) {
    return (
        <div className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-slate-50 transition-colors">
            <div className="min-w-0">
                <div className="flex items-center gap-2 mb-1">
                    <span className={`px-2 py-1 rounded-lg text-[10px] font-black uppercase ${badgeClass}`}>{badge}</span>
                    <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Action attendue</span>
                </div>
                <p className="font-black text-slate-900 truncate">{title}</p>
                <p className="text-sm font-bold text-slate-500 truncate">{subtitle}</p>
                <p className="text-xs font-bold text-slate-400 mt-1">{meta}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
                {secondaryLabel && (
                    <button onClick={onSecondary} disabled={secondaryDisabled} className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:bg-slate-100 disabled:text-slate-400 text-slate-700 text-xs font-black">
                        {secondaryLabel}
                    </button>
                )}
                <button onClick={onAction} disabled={disabled} className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-black inline-flex items-center gap-2">
                    {actionLabel}
                    <ArrowRight className="w-3.5 h-3.5" />
                </button>
            </div>
        </div>
    );
}

function RoleRule({ icon: Icon, title, text }) {
    return (
        <div className="flex gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                <Icon className="w-4 h-4" />
            </div>
            <div>
                <p className="font-black text-sm text-slate-900">{title}</p>
                <p className="text-xs font-bold text-slate-500">{text}</p>
            </div>
        </div>
    );
}

function CatalogQualificationPanel({
    stats,
    rows,
    activeQuickFilter,
    activeSourceFilter,
    onQuickFilter,
    onSourceFilter,
    onOpenProduct,
    onQualifyProduct,
    onEditFirstVariant,
    expanded,
    onToggleExpanded,
    canEdit,
}) {
    const quickFilters = [
        { key: 'all', label: 'Tout', value: stats.total, tone: 'slate' },
        { key: 'to_identify', label: 'À identifier', value: stats.toIdentify, tone: 'red' },
        { key: 'draft', label: 'Brouillons', value: stats.drafts, tone: 'amber' },
        { key: 'missing_supplier', label: 'Sans fournisseur', value: stats.missingSupplier, tone: 'orange' },
        { key: 'missing_threshold', label: 'Sans seuil', value: stats.missingThreshold, tone: 'blue' },
        { key: 'missing_location', label: 'Sans emplacement clair', value: stats.missingLocation, tone: 'orange' },
        { key: 'active', label: 'Actifs', value: stats.active, tone: 'emerald' },
        { key: 'blocked', label: 'Bloqués', value: stats.blocked, tone: 'slate' },
    ];
    const sourceFilters = ['all', 'CORTIZO', 'TECHNAL', 'SEPALUMIC', 'MMG', 'AUTRE'];
    const toneClasses = {
        slate: 'border-slate-200 bg-white text-slate-700',
        red: 'border-red-200 bg-red-50 text-red-700',
        amber: 'border-amber-200 bg-amber-50 text-amber-700',
        orange: 'border-orange-200 bg-orange-50 text-orange-700',
        blue: 'border-blue-200 bg-blue-50 text-blue-700',
        emerald: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    };
    const qualityClass = (score) => (
        score >= 80
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : score >= 55
                ? 'bg-amber-50 text-amber-700 border-amber-200'
                : 'bg-red-50 text-red-700 border-red-200'
    );

    return (
        <div className="mb-4 rounded-3xl border border-slate-200 bg-slate-50/80 p-4 shadow-sm">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                <div className="min-w-0">
                    <p className="text-[10px] font-black uppercase tracking-[0.24em] text-blue-500">Référentiel stock</p>
                    <h3 className="mt-1 text-lg font-black text-slate-900">Catalogue à qualifier proprement</h3>
                    <p className="mt-1 max-w-3xl text-xs font-bold leading-relaxed text-slate-500">
                        Priorise les références brouillon, inconnues ou incomplètes avant comptage, réservation ou lancement atelier.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {sourceFilters.map(source => {
                        const active = activeSourceFilter === source;
                        const value = source === 'all' ? stats.total : (stats.sources[source] || 0);
                        return (
                            <button
                                key={source}
                                type="button"
                                onClick={() => onSourceFilter(source)}
                                className={`rounded-xl border px-3 py-2 text-left transition-all ${active ? 'border-slate-900 bg-slate-900 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-blue-200 hover:text-blue-700'}`}
                            >
                                <span className="flex items-center gap-2">
                                    <span className="text-xs font-black">{source === 'all' ? 'Toutes sources' : source}</span>
                                    <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-[10px] font-black text-slate-700">{value}</span>
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
                {quickFilters.map(filter => {
                    const active = activeQuickFilter === filter.key;
                    return (
                        <button
                            key={filter.key}
                            type="button"
                            onClick={() => onQuickFilter(filter.key)}
                            className={`rounded-xl border px-3 py-2 text-left transition-all ${active ? 'border-blue-500 bg-blue-600 text-white shadow-sm' : toneClasses[filter.tone]}`}
                        >
                            <span className="text-[10px] font-black uppercase tracking-widest opacity-70">{filter.label}</span>
                            <span className="ml-2 text-sm font-black">{Number(filter.value || 0).toLocaleString('fr-FR')}</span>
                        </button>
                    );
                })}
            </div>

            <div className="mt-4 rounded-2xl border border-white bg-white p-3">
                <div className="flex items-center justify-between gap-3">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Actions rapides</p>
                        <p className="text-xs font-bold text-slate-500">
                            {expanded ? 'Les fiches les moins qualifiées remontent ici en premier.' : `${rows.length} fiche(s) prioritaire(s) masquée(s) pour garder la liste visible.`}
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                    {!canEdit && (
                        <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-slate-400">
                            Lecture seule
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={onToggleExpanded}
                        className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-slate-600 hover:bg-slate-100"
                    >
                        {expanded ? 'Masquer' : 'Afficher'}
                    </button>
                    </div>
                </div>
                {expanded && rows.length === 0 ? (
                    <div className="mt-3 rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-700">
                        Catalogue propre sur les filtres courants : aucune fiche prioritaire à qualifier.
                    </div>
                ) : expanded ? (
                    <div className="mt-3 grid gap-2 lg:grid-cols-2">
                        {rows.map(row => (
                            <div
                                key={row.product.id}
                                role="button"
                                tabIndex={0}
                                onClick={(event) => onOpenProduct(event, row.product)}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter' || event.key === ' ') {
                                        event.preventDefault();
                                        onOpenProduct(event, row.product);
                                    }
                                }}
                                className="rounded-2xl border border-slate-200 bg-white p-3 text-left transition-all hover:border-blue-200 hover:bg-blue-50/40"
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-black text-slate-900">{row.product.name}</p>
                                        <p className="mt-0.5 text-[10px] font-black uppercase tracking-widest text-slate-400">{row.product.reference_base || 'Sans référence'} · {row.source}</p>
                                    </div>
                                    <span className={`shrink-0 rounded-xl border px-2.5 py-1 text-[10px] font-black ${qualityClass(row.quality.score)}`}>
                                        {row.quality.score}%
                                    </span>
                                </div>
                                <div className="mt-3 flex flex-wrap gap-1.5">
                                    {row.quality.missing.length > 0 ? row.quality.missing.slice(0, 4).map(item => (
                                        <span key={item} className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[9px] font-black uppercase tracking-wide text-slate-500">
                                            {item}
                                        </span>
                                    )) : (
                                        <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[9px] font-black uppercase tracking-wide text-emerald-700">
                                            fiche exploitable
                                        </span>
                                    )}
                                </div>
                                {canEdit && (
                                    <div className="mt-3 flex flex-wrap gap-2">
                                        <button
                                            type="button"
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                onQualifyProduct(event, row.product);
                                            }}
                                            className="inline-flex items-center rounded-lg bg-blue-600 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-white"
                                        >
                                            Qualifier fiche
                                        </button>
                                        {row.missingThreshold && (row.product.variants || []).length > 0 && (
                                            <button
                                                type="button"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    onEditFirstVariant(event, row.product);
                                                }}
                                                className="inline-flex items-center rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-amber-700"
                                            >
                                                Renseigner seuil
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function PhysicalInventoryView({
    sessions: initialSessions,
    products,
    locations,
    quants,
    canCount,
    canValidate,
    canApproveValue,
    currentUsername,
    queryClient,
}) {
    const [sessionSearch, setSessionSearch] = useState('');
    const [sessionStatusFilter, setSessionStatusFilter] = useState('');
    const [includeArchived, setIncludeArchived] = useState(false);
    const [sessionOffset, setSessionOffset] = useState(0);
    const [inventoryRefreshNonce, setInventoryRefreshNonce] = useState(0);
    const sessionLimit = 25;
    const { data: sessionPage = { items: initialSessions, total: initialSessions.length } } = useQuery({
        queryKey: ['inventory-sessions-page', sessionOffset, sessionSearch, sessionStatusFilter, includeArchived],
        queryFn: async () => {
            const params = new URLSearchParams({
                limit: String(sessionLimit),
                offset: String(sessionOffset),
                include_archived: String(includeArchived),
            });
            if (sessionSearch.trim()) params.set('search', sessionSearch.trim());
            if (sessionStatusFilter) params.set('status', sessionStatusFilter);
            const res = await api.get(`/v2/stock/inventory-sessions-page?${params.toString()}`);
            return res.data;
        },
    });
    const fetchInventoryIntelligence = async (nonce = inventoryRefreshNonce) => {
        const params = nonce ? { _: nonce } : undefined;
        const res = await api.get('/v2/stock/inventory-intelligence', { params });
        return res.data;
    };
    const { data: inventoryIntelligence = { score: 0, priority: 'low', summary: {}, zones: [], items: [] } } = useQuery({
        queryKey: ['inventory-intelligence', inventoryRefreshNonce],
        queryFn: async () => {
            const res = await api.get('/v2/stock/inventory-intelligence', {
                params: inventoryRefreshNonce ? { _: inventoryRefreshNonce } : undefined,
            });
            return res.data;
        },
        enabled: canCount || canValidate,
    });
    const sessions = sessionPage.items || [];
    const getFullLocationName = (loc) => {
        if (!loc.parent_id) return loc.name;
        const parent = locations.find(l => l.id === loc.parent_id);
        return parent ? `${getFullLocationName(parent)} > ${loc.name}` : loc.name;
    };
    const vagueLocationWords = ['divers', 'stock', 'test', 'zone', 'autre', 'temp', 'temporary', 'vrac', 'inconnu', 'unknown'];
    const getLocationRole = (loc) => {
        const label = `${loc?.name || ''} ${getFullLocationName(loc || {})}`.toLowerCase();
        if (loc?.usage === 'production' || label.includes('atelier') || label.includes('préparation') || label.includes('preparation')) return 'Zone atelier';
        if (label.includes('casier') || label.includes('case') || label.includes('bac') || /\b[a-z]\d+\b/i.test(label)) return 'Casier final';
        if (label.includes('rack') || label.includes('travée') || label.includes('travee') || label.includes('étag') || label.includes('etag')) return 'Rack';
        return loc?.parent_id ? 'Zone parent' : 'Magasin';
    };
    const isInventoryReadyLocation = (loc) => {
        if (!loc || loc.usage !== 'internal' || loc.is_active === false) return false;
        const normalizedName = String(loc.name || '').trim().toLowerCase();
        const firstWord = normalizedName.split(' ')[0];
        const compactSlot = /^[a-z]\d+$/i.test(normalizedName);
        const role = getLocationRole(loc);
        const hasChildren = locations.some(child => child.parent_id === loc.id && child.is_active !== false);
        if (!normalizedName) return false;
        if (normalizedName.length < 3 && !compactSlot) return false;
        if (vagueLocationWords.includes(normalizedName) || vagueLocationWords.filter(word => word !== 'zone').includes(firstWord)) return false;
        return ['Rack', 'Casier final', 'Zone atelier'].includes(role) || hasChildren;
    };
    const { data: inventoryUsers = [] } = useQuery({
        queryKey: ['inventory-users'],
        queryFn: async () => {
            const res = await api.get('/v2/stock/inventory-counters');
            return res.data;
        },
        enabled: canValidate,
    });
    const [selectedSessionId, setSelectedSessionId] = useState(initialSessions[0]?.id || null);
    const [newSession, setNewSession] = useState({
        name: '',
        location_id: '',
        notes: '',
        include_all_variants: false,
        blind_counting: false,
        inventory_type: 'full',
        scheduled_for: '',
        cycle_frequency_days: '',
        approval_threshold_value: '',
        assigned_usernames: [],
    });
    const [showNewSessionAdvanced, setShowNewSessionAdvanced] = useState(false);
    const [lineForm, setLineForm] = useState({ variant_id: '', location_id: '', counted_quantity: '', reason: '' });
    const [scanValue, setScanValue] = useState('');
    const [evidenceFile, setEvidenceFile] = useState(null);
    const [syncError, setSyncError] = useState('');
    const [validationReviewOpen, setValidationReviewOpen] = useState(false);
    const [cancelReviewOpen, setCancelReviewOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const newSessionFormRef = useRef(null);
    const offlineQueueKey = `mmg.inventory.pending.${currentUsername || 'anonymous'}`;
    const [offlineQueue, setOfflineQueue] = useState(() => {
        try {
            return JSON.parse(window.localStorage.getItem(offlineQueueKey) || '[]');
        } catch {
            return [];
        }
    });

    const internalLocations = locations.filter(location => location.usage === 'internal' && location.is_active !== false);
    const inventoryReadyLocations = internalLocations.filter(isInventoryReadyLocation);
    const selectedNewSessionLocation = internalLocations.find(location => String(location.id) === String(newSession.location_id));
    const canCreateSession = canValidate && !busy && Boolean(newSession.name.trim()) && Boolean(newSession.location_id) && isInventoryReadyLocation(selectedNewSessionLocation);
    const selectedSession = sessions.find(session => session.id === selectedSessionId)
        || initialSessions.find(session => session.id === selectedSessionId)
        || sessions[0]
        || initialSessions[0]
        || null;
    const countLocations = React.useMemo(() => {
        if (!selectedSession?.location_id) return internalLocations;
        const ids = new Set([selectedSession.location_id]);
        const children = new Map();
        for (const location of locations) {
            if (!children.has(location.parent_id)) children.set(location.parent_id, []);
            children.get(location.parent_id).push(location.id);
        }
        for (const id of ids) for (const child of children.get(id) || []) ids.add(child);
        return internalLocations.filter(location => ids.has(location.id));
    }, [locations, selectedSession?.location_id]);
    const defaultCountLocation = countLocations.length === 1 ? countLocations[0].id : '';
    const selectedLocationId = countLocations.find(loc => String(loc.id) === String(lineForm.location_id))?.id || defaultCountLocation;
    useEffect(() => {
        setLineForm({ variant_id: '', location_id: '', counted_quantity: '', reason: '' });
        setScanValue('');
        setEvidenceFile(null);
    }, [selectedSession?.id]);
    const stockVariants = products
        .filter(product => (product.product_type || 'stockable') !== 'service')
        .flatMap(product => (product.variants || []).map(variant => ({
            ...variant,
            product_name: product.name,
            supplier: product.supplier,
            unit: product.unit,
        })));
    const selectedVariant = stockVariants.find(variant => String(variant.id) === String(lineForm.variant_id));
    const selectedLocation = internalLocations.find(location => String(location.id) === String(selectedLocationId));
    const expectedQuantity = selectedVariant && selectedLocation
        ? quants
            .filter(quant => quant.variant_id === selectedVariant.id && quant.location_id === selectedLocation.id)
            .reduce((sum, quant) => sum + Number(quant.quantity || 0), 0)
        : 0;
    const countedQuantity = lineForm.counted_quantity === '' ? null : Number(lineForm.counted_quantity);
    const variance = countedQuantity === null ? null : countedQuantity - expectedQuantity;
    const hasRecountLines = Boolean(selectedSession?.lines?.some(line => line.status === 'recount'));
    const hasPendingLines = Boolean(selectedSession?.lines?.some(line => line.status === 'pending'));
    const isBlindCounting = Boolean(selectedSession?.blind_counting && ['draft', 'counting', 'pending_approval'].includes(selectedSession?.status));
    const totalLines = selectedSession?.lines?.length || 0;
    const countedLines = (selectedSession?.lines || []).filter(line => line.status !== 'pending').length;
    const pendingLines = (selectedSession?.lines || []).filter(line => line.status === 'pending');
    const recountLines = (selectedSession?.lines || []).filter(line => line.status === 'recount');
    const varianceLines = (selectedSession?.lines || []).filter(line => line.status === 'variance');
    const unjustifiedVarianceLines = varianceLines.filter(line => !String(line.reason || '').trim());
    const okLines = (selectedSession?.lines || []).filter(line => ['ok', 'validated'].includes(line.status));
    const nextGuidedLine = recountLines[0] || pendingLines[0] || null;
    const currentLineNeedsReason = !isBlindCounting
        && variance !== null
        && Math.abs(Number(variance || 0)) > 0.000001
        && !String(lineForm.reason || '').trim();
    const canSubmitCountLine = canCount
        && !busy
        && Boolean(lineForm.variant_id)
        && Boolean(selectedLocationId)
        && lineForm.counted_quantity !== ''
        && !currentLineNeedsReason;
    const rankedInventoryLines = [...(selectedSession?.lines || [])].sort((left, right) => {
        const scoreDifference = Number(right.anomaly_score ?? -1) - Number(left.anomaly_score ?? -1);
        if (scoreDifference !== 0) return scoreDifference;
        return Number(left.id || 0) - Number(right.id || 0);
    });
    const priorityAnomalyCount = (selectedSession?.lines || []).filter(
        line => ['critical', 'high'].includes(line.anomaly_priority)
    ).length;
    const recommendedRecountCount = (selectedSession?.lines || []).filter(
        line => line.recount_recommended
    ).length;
    const validationImpactLines = (selectedSession?.lines || [])
        .filter(line => Math.abs(Number(line.variance_quantity || 0)) > 0.000001);
    const validationImpactSummary = validationImpactLines.reduce((acc, line) => {
        const varianceQty = Number(line.variance_quantity || 0);
        const varianceValue = Number(line.variance_value || 0);
        if (varianceQty > 0) acc.positiveQty += varianceQty;
        if (varianceQty < 0) acc.negativeQty += Math.abs(varianceQty);
        acc.netValue += varianceValue;
        acc.absoluteValue += Math.abs(varianceValue);
        if (!String(line.reason || '').trim()) acc.missingReasons += 1;
        return acc;
    }, {
        positiveQty: 0,
        negativeQty: 0,
        netValue: 0,
        absoluteValue: 0,
        missingReasons: 0,
    });

    const matchVariantFromScan = (value) => {
        const needle = value.trim().toLowerCase();
        if (!needle) return { variant: null, error: "Saisissez une référence ou un code-barres." };
        const exactMatches = stockVariants.filter(variant => [
            variant.reference,
            variant.barcode,
            variant.supplier_reference,
        ].some(field => String(field || '').trim().toLowerCase() === needle));
        if (exactMatches.length === 1) return { variant: exactMatches[0], error: null };
        if (exactMatches.length > 1) {
            return { variant: null, error: `${exactMatches.length} références correspondent exactement. Sélectionnez l'article dans la liste.` };
        }
        const partialMatches = stockVariants.filter(variant => [
            variant.reference,
            variant.barcode,
            variant.supplier_reference,
            variant.product_name,
            variant.supplier,
        ].some(field => String(field || '').toLowerCase().includes(needle)));
        if (partialMatches.length === 1) return { variant: partialMatches[0], error: null };
        if (partialMatches.length > 1) {
            return { variant: null, error: `${partialMatches.length} références possibles. Affinez la recherche.` };
        }
        return { variant: null, error: "Référence introuvable dans le catalogue stock." };
    };

    const refreshInventory = async () => {
        const nextInventoryNonce = Date.now();
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['inventory-sessions'] }),
            queryClient.invalidateQueries({ queryKey: ['inventory-sessions-page'] }),
            queryClient.invalidateQueries({ queryKey: ['quants'] }),
            queryClient.invalidateQueries({ queryKey: ['products'] }),
            queryClient.invalidateQueries({ queryKey: ['transactions'] }),
            queryClient.invalidateQueries({ queryKey: ['inventory-intelligence'] }),
        ]);
        await Promise.all([
            queryClient.refetchQueries({ queryKey: ['inventory-sessions'], type: 'active' }),
            queryClient.refetchQueries({ queryKey: ['inventory-sessions-page'], type: 'active' }),
            queryClient.refetchQueries({ queryKey: ['quants'], type: 'active' }),
            queryClient.refetchQueries({ queryKey: ['products'], type: 'active' }),
            queryClient.refetchQueries({ queryKey: ['transactions'], type: 'active' }),
        ]);
        await queryClient.fetchQuery({
            queryKey: ['inventory-intelligence', nextInventoryNonce],
            queryFn: () => fetchInventoryIntelligence(nextInventoryNonce),
            staleTime: 0,
        });
        setInventoryRefreshNonce(nextInventoryNonce);
    };

    const createSession = async (event) => {
        event.preventDefault();
        if (!canCreateSession) return;
        setBusy(true);
        try {
            const payload = {
                name: newSession.name.trim(),
                location_id: newSession.location_id ? Number(newSession.location_id) : null,
                notes: newSession.notes || null,
                zone_locked: true,
                include_all_variants: newSession.include_all_variants,
                blind_counting: newSession.blind_counting,
                inventory_type: newSession.inventory_type,
                scheduled_for: newSession.scheduled_for ? new Date(newSession.scheduled_for).toISOString() : null,
                cycle_frequency_days: newSession.inventory_type === 'cycle' && newSession.cycle_frequency_days
                    ? Number(newSession.cycle_frequency_days)
                    : null,
                approval_threshold_value: newSession.approval_threshold_value === ''
                    ? null
                    : Number(newSession.approval_threshold_value),
                assigned_usernames: newSession.assigned_usernames,
            };
            const res = await api.post('/v2/stock/inventory-sessions', payload);
            setSelectedSessionId(res.data.id);
            setNewSession({
                name: '',
                location_id: '',
                notes: '',
                include_all_variants: false,
                blind_counting: false,
                inventory_type: 'full',
                scheduled_for: '',
                cycle_frequency_days: '',
                approval_threshold_value: '',
                assigned_usernames: [],
            });
            setSessionOffset(0);
            await refreshInventory();
        } catch (error) {
            alert(error.response?.data?.detail || "Création de campagne impossible.");
        } finally {
            setBusy(false);
        }
    };

    const persistOfflineQueue = (nextQueue) => {
        setOfflineQueue(nextQueue);
        window.localStorage.setItem(offlineQueueKey, JSON.stringify(nextQueue));
    };

    const operationId = () => (
        window.crypto?.randomUUID?.()
        || `inv-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );

    const queueCount = (sessionId, payload) => {
        const nextQueue = [
            ...offlineQueue,
            {
                id: payload.client_operation_id,
                session_id: sessionId,
                payload,
                created_at: new Date().toISOString(),
            },
        ];
        persistOfflineQueue(nextQueue);
        setSyncError('');
    };

    const syncOfflineQueue = async () => {
        if (!offlineQueue.length || busy || !navigator.onLine) return;
        setBusy(true);
        setSyncError('');
        let remaining = [];
        for (let index = 0; index < offlineQueue.length; index += 1) {
            const item = offlineQueue[index];
            try {
                await api.post(`/v2/stock/inventory-sessions/${item.session_id}/lines`, item.payload);
            } catch (error) {
                remaining = offlineQueue.slice(index);
                const detail = error.response?.data?.detail;
                setSyncError(
                    typeof detail === 'object'
                        ? detail.message || "Conflit de synchronisation."
                        : detail || "Synchronisation interrompue."
                );
                break;
            }
        }
        persistOfflineQueue(remaining);
        await refreshInventory();
        setBusy(false);
    };

    useEffect(() => {
        const handleOnline = () => {
            if (offlineQueue.length) syncOfflineQueue();
        };
        window.addEventListener('online', handleOnline);
        return () => window.removeEventListener('online', handleOnline);
    }, [offlineQueue.length, busy]);

    const submitLine = async (event) => {
        event.preventDefault();
        if (!selectedSession || !lineForm.variant_id || !selectedLocationId || lineForm.counted_quantity === '' || busy) return;
        if (currentLineNeedsReason) {
            alert("Un motif est obligatoire avant d'enregistrer une ligne avec écart.");
            return;
        }
        const existingLine = (selectedSession.lines || []).find(line => (
            String(line.variant_id) === String(lineForm.variant_id)
            && String(line.location_id) === String(selectedLocationId)
        ));
        const payload = {
            variant_id: Number(lineForm.variant_id),
            location_id: Number(selectedLocationId),
            counted_quantity: Number(lineForm.counted_quantity),
            reason: lineForm.reason || null,
            expected_version: existingLine?.version || null,
            client_operation_id: operationId(),
        };
        if (!navigator.onLine) {
            queueCount(selectedSession.id, payload);
            if (evidenceFile) {
                alert("La saisie est conservée hors ligne. Le justificatif devra être joint après synchronisation.");
            }
            setLineForm({ variant_id: '', location_id: defaultCountLocation, counted_quantity: '', reason: '' });
            setEvidenceFile(null);
            return;
        }
        setBusy(true);
        try {
            const lineResponse = await api.post(
                `/v2/stock/inventory-sessions/${selectedSession.id}/lines`,
                payload
            );
            if (evidenceFile) {
                const attachment = new FormData();
                attachment.append('file', evidenceFile);
                await api.post(
                    `/v2/stock/inventory-sessions/${selectedSession.id}/lines/${lineResponse.data.id}/attachments`,
                    attachment
                );
            }
            setLineForm({ variant_id: '', location_id: defaultCountLocation, counted_quantity: '', reason: '' });
            setEvidenceFile(null);
            setSyncError('');
            await refreshInventory();
        } catch (error) {
            if (!error.response) {
                queueCount(selectedSession.id, payload);
                alert("Connexion perdue : la saisie est conservée localement et sera synchronisée au retour du réseau.");
            } else {
                const detail = error.response?.data?.detail;
                const message = typeof detail === 'object'
                    ? detail.message || "Conflit de comptage."
                    : detail || "Saisie de comptage impossible.";
                setSyncError(message);
                alert(message);
                if (error.response.status === 409) await refreshInventory();
            }
        } finally {
            setBusy(false);
        }
    };

    const handleScanSubmit = (event) => {
        event.preventDefault();
        const result = matchVariantFromScan(scanValue);
        if (!result.variant) {
            alert(result.error);
            return;
        }
        const variant = result.variant;
        setLineForm(prev => ({ ...prev, variant_id: String(variant.id) }));
        setScanValue(variant.reference || scanValue);
    };

    const focusLine = (line) => {
        setLineForm(prev => ({
            ...prev,
            variant_id: String(line.variant_id),
            location_id: String(line.location_id),
            counted_quantity: '',
            reason: line.reason || '',
        }));
        setScanValue(line.variant?.reference || '');
    };

    const requestRecount = async (line) => {
        if (!selectedSession || busy) return;
        const suggestedNotes = line.recount_notes
            || line.anomaly_reasons?.join(' · ')
            || line.reason
            || "";
        const notes = window.prompt("Pourquoi demander un recompte ?", suggestedNotes);
        if (notes === null) return;
        setBusy(true);
        try {
            await api.post(`/v2/stock/inventory-sessions/${selectedSession.id}/lines/${line.id}/recount`, { notes });
            await refreshInventory();
        } catch (error) {
            alert(error.response?.data?.detail || "Demande de recompte impossible.");
        } finally {
            setBusy(false);
        }
    };

    const exportSession = async () => {
        if (!selectedSession || busy) return;
        setBusy(true);
        try {
            const res = await api.get(`/v2/stock/inventory-sessions/${selectedSession.id}/export`, { responseType: 'blob' });
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const link = document.createElement('a');
            link.href = url;
            link.setAttribute('download', `${selectedSession.reference}-rapport-inventaire.xlsx`);
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.URL.revokeObjectURL(url);
        } catch (error) {
            alert(error.response?.data?.detail || "Export inventaire impossible.");
        } finally {
            setBusy(false);
        }
    };

    const validateSession = async () => {
        if (!selectedSession || busy) return;
        setBusy(true);
        try {
            const response = await api.post(`/v2/stock/inventory-sessions/${selectedSession.id}/validate`);
            setValidationReviewOpen(false);
            await refreshInventory();
            if (response.data.status === 'pending_approval') {
                alert(`Le seuil de ${Number(response.data.approval_threshold_value || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })} est dépassé. Approbation Finance/Manager requise.`);
            }
        } catch (error) {
            alert(error.response?.data?.detail || "Validation impossible.");
        } finally {
            setBusy(false);
        }
    };

    const approveSessionValue = async () => {
        if (!selectedSession || busy) return;
        if (!window.confirm(`Approuver l'écart valorisé de ${Number(selectedSession.absolute_variance_value || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })} ?`)) return;
        setBusy(true);
        try {
            await api.post(`/v2/stock/inventory-sessions/${selectedSession.id}/approve-value`);
            await refreshInventory();
        } catch (error) {
            alert(error.response?.data?.detail || "Approbation impossible.");
        } finally {
            setBusy(false);
        }
    };

    const startSession = async () => {
        if (!selectedSession || busy) return;
        setBusy(true);
        try {
            await api.post(`/v2/stock/inventory-sessions/${selectedSession.id}/start`);
            await refreshInventory();
        } catch (error) {
            alert(error.response?.data?.detail || "Démarrage impossible.");
        } finally {
            setBusy(false);
        }
    };

    const toggleArchiveSession = async () => {
        if (!selectedSession || busy) return;
        const action = selectedSession.archived_at ? 'restore' : 'archive';
        setBusy(true);
        try {
            await api.post(`/v2/stock/inventory-sessions/${selectedSession.id}/${action}`);
            await refreshInventory();
        } catch (error) {
            alert(error.response?.data?.detail || "Archivage impossible.");
        } finally {
            setBusy(false);
        }
    };

    const cancelSession = async () => {
        if (!selectedSession || busy) return;
        setBusy(true);
        try {
            await api.post(`/v2/stock/inventory-sessions/${selectedSession.id}/cancel`);
            setCancelReviewOpen(false);
            await refreshInventory();
        } catch (error) {
            alert(error.response?.data?.detail || "Annulation impossible.");
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => {
        setValidationReviewOpen(false);
        setCancelReviewOpen(false);
    }, [selectedSession?.id, selectedSession?.status]);

    const statusLabel = {
        scheduled: 'Planifiée',
        draft: 'Brouillon',
        counting: 'Comptage',
        pending_approval: 'Approbation',
        validated: 'Validée',
        cancelled: 'Annulée',
    };
    const lineStatusLabel = {
        pending: 'À compter',
        counted: 'Compté',
        ok: 'OK',
        variance: 'Écart',
        recount: 'À recompter',
        validated: 'Validé',
    };
    const lineStatusClass = {
        pending: 'bg-slate-50 text-slate-500 border-slate-200',
        counted: 'bg-blue-50 text-blue-700 border-blue-100',
        ok: 'bg-emerald-50 text-emerald-700 border-emerald-100',
        variance: 'bg-amber-50 text-amber-700 border-amber-100',
        recount: 'bg-red-50 text-red-700 border-red-100',
        validated: 'bg-blue-50 text-blue-700 border-blue-100',
    };
    const anomalyPriorityLabel = {
        critical: 'Critique',
        high: 'Élevée',
        medium: 'Moyenne',
        low: 'Faible',
        none: 'Conforme',
        pending: 'À analyser',
    };
    const anomalyPriorityClass = {
        critical: 'bg-red-100 text-red-800 border-red-200',
        high: 'bg-orange-50 text-orange-700 border-orange-200',
        medium: 'bg-amber-50 text-amber-700 border-amber-200',
        low: 'bg-blue-50 text-blue-700 border-blue-100',
        none: 'bg-emerald-50 text-emerald-700 border-emerald-100',
        pending: 'bg-slate-50 text-slate-500 border-slate-200',
    };
    const intelligencePriorityLabel = {
        critical: 'Critique',
        high: 'Élevé',
        medium: 'À surveiller',
        low: 'Stable',
    };
    const intelligenceToneClass = {
        critical: 'border-red-200 bg-red-50 text-red-700',
        high: 'border-orange-200 bg-orange-50 text-orange-700',
        medium: 'border-amber-200 bg-amber-50 text-amber-700',
        low: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    };
    const intelligenceActionLabel = {
        terminer_campagne: 'Terminer campagne',
        clarifier_zone: 'Clarifier zone',
        compter_zone: 'Préparer comptage',
        compter_ou_recompter: 'Recompter',
        securiser_achat: 'Sécuriser achat',
        surveiller: 'Surveiller',
    };
    const topIntelligenceZones = (inventoryIntelligence.zones || []).slice(0, 3);
    const topIntelligenceItems = (inventoryIntelligence.items || []).slice(0, 3);
    const prepareInventoryFromZone = (zone) => {
        if (!zone?.location_id || !canValidate) return;
        setNewSession(prev => ({
            ...prev,
            name: `Contrôle ciblé - ${zone.name || zone.full_name || 'zone prioritaire'}`,
            location_id: String(zone.location_id),
            notes: [
                `Priorité inventaire ${zone.score || 0}/100.`,
                ...(zone.reasons || []),
            ].join(' '),
            inventory_type: 'cycle',
            include_all_variants: false,
        }));
        setShowNewSessionAdvanced(true);
        window.requestAnimationFrame(() => {
            newSessionFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
    };

    return (
        <div className="w-full space-y-6">
            <div className="bg-white border border-slate-200 shadow-sm overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-widest text-blue-600">Campagnes d’inventaire</p>
                        <h3 className="text-lg font-black text-slate-900">Compter, justifier, valider</h3>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                        <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200">
                            <p className="text-[10px] uppercase font-black tracking-widest text-slate-400">Campagnes</p>
                            <p className="text-lg font-black text-slate-900">{sessionPage.total ?? sessions.length}</p>
                        </div>
                        <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-100">
                            <p className="text-[10px] uppercase font-black tracking-widest text-amber-500">En cours</p>
                            <p className="text-lg font-black text-amber-700">{sessions.filter(s => ['draft', 'counting'].includes(s.status)).length}</p>
                        </div>
                        <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-100">
                            <p className="text-[10px] uppercase font-black tracking-widest text-emerald-500">Validées</p>
                            <p className="text-lg font-black text-emerald-700">{sessions.filter(s => s.status === 'validated').length}</p>
                        </div>
                    </div>
                </div>

                <div className="grid grid-cols-1 xl:grid-cols-[360px_minmax(0,1fr)] min-h-[620px]">
                    <aside className="border-r border-slate-100 bg-slate-50/80 p-5 space-y-4">
                        <form ref={newSessionFormRef} onSubmit={createSession} className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
                            <div>
                                <p className="text-xs font-black uppercase tracking-widest text-blue-600">Compter une zone</p>
                                <h4 className="mt-1 text-lg font-black text-slate-950">Nouvelle campagne</h4>
                                <p className="mt-1 text-xs font-bold text-slate-500">
                                    Choisissez la zone où les équipes vont compter.
                                </p>
                            </div>
                            <label htmlFor="inventory-name" className="block text-sm font-bold">1. Nom de la campagne</label>
                            <input id="inventory-name"
                                value={newSession.name}
                                onChange={event => setNewSession(prev => ({ ...prev, name: event.target.value }))}
                                placeholder="Nom du comptage"
                                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                disabled={!canValidate || busy}
                            />
                            <label htmlFor="inventory-area" className="block text-sm font-bold">2. Zone à compter</label>
                            <select id="inventory-area"
                                value={newSession.location_id}
                                onChange={event => setNewSession(prev => ({ ...prev, location_id: event.target.value }))}
                                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                disabled={!canValidate || busy}
                            >
                                <option value="">Choisir une zone</option>
                                {inventoryReadyLocations.map(location => (
                                    <option key={location.id} value={location.id}>{getFullLocationName(location)}</option>
                                ))}
                            </select>
                            {inventoryReadyLocations.length === 0 ? (
                                <div className="rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-[11px] font-black text-red-700">
                                    Créez d'abord au moins une zone interne claire dans le référentiel des zones.
                                </div>
                            ) : (
                                <div className={`rounded-xl border px-3 py-2 text-[11px] font-black ${selectedNewSessionLocation ? 'border-amber-100 bg-amber-50 text-amber-700' : 'border-slate-100 bg-slate-50 text-slate-500'}`}>
                                    {selectedNewSessionLocation
                                        ? isInventoryReadyLocation(selectedNewSessionLocation)
                                            ? `${getFullLocationName(selectedNewSessionLocation)} et ses sous-zones : mouvements bloqués dès le démarrage, jusqu’à validation ou annulation.`
                                            : "Cette zone doit être clarifiée avant comptage."
                                        : "Sélectionnez l'emplacement réel à isoler pour le comptage."}
                                </div>
                            )}
                            <button
                                type="button"
                                onClick={() => setShowNewSessionAdvanced(prev => !prev)}
                                className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-600 hover:bg-slate-100"
                            >
                                <span>Paramètres avancés</span>
                                <ChevronDown className={`h-4 w-4 transition-transform ${showNewSessionAdvanced ? 'rotate-180' : ''}`} />
                            </button>
                            {showNewSessionAdvanced && (
                                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                                    <div className="grid grid-cols-2 gap-2">
                                        <select
                                            value={newSession.inventory_type}
                                            onChange={event => setNewSession(prev => ({ ...prev, inventory_type: event.target.value }))}
                                            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                            disabled={!canValidate || busy}
                                        >
                                            <option value="full">Inventaire complet</option>
                                            <option value="cycle">Inventaire cyclique</option>
                                        </select>
                                        <input
                                            type="number"
                                            min="0"
                                            step="0.01"
                                            value={newSession.approval_threshold_value}
                                            onChange={event => setNewSession(prev => ({ ...prev, approval_threshold_value: event.target.value }))}
                                            placeholder="Seuil approb. €"
                                            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                            disabled={!canValidate || busy}
                                        />
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        <input
                                            type="datetime-local"
                                            value={newSession.scheduled_for}
                                            onChange={event => setNewSession(prev => ({ ...prev, scheduled_for: event.target.value }))}
                                            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                            disabled={!canValidate || busy}
                                            title="Laisser vide pour démarrer immédiatement"
                                        />
                                        <input
                                            type="number"
                                            min="1"
                                            max="366"
                                            value={newSession.cycle_frequency_days}
                                            onChange={event => setNewSession(prev => ({ ...prev, cycle_frequency_days: event.target.value }))}
                                            placeholder="Cycle (jours)"
                                            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100"
                                            disabled={!canValidate || busy || newSession.inventory_type !== 'cycle'}
                                        />
                                    </div>
                                    {inventoryUsers.length > 0 && (
                                        <label className="block space-y-1">
                                            <span className="text-[10px] uppercase font-black tracking-widest text-slate-400">Compteurs affectés</span>
                                            <select
                                                multiple
                                                value={newSession.assigned_usernames}
                                                onChange={event => setNewSession(prev => ({
                                                    ...prev,
                                                    assigned_usernames: Array.from(event.target.selectedOptions).map(option => option.value),
                                                }))}
                                                className="w-full min-h-[76px] rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                                disabled={!canValidate || busy}
                                            >
                                                {inventoryUsers.filter(item => item.is_active !== false).map(item => (
                                                    <option key={item.id} value={item.username}>
                                                        {[item.first_name, item.last_name].filter(Boolean).join(' ') || item.username} · {item.role}
                                                    </option>
                                                ))}
                                            </select>
                                            <span className="text-[10px] font-bold text-slate-400">Aucune sélection = tous les compteurs autorisés.</span>
                                        </label>
                                    )}
                                    <input
                                        value={newSession.notes}
                                        onChange={event => setNewSession(prev => ({ ...prev, notes: event.target.value }))}
                                        placeholder="Note optionnelle"
                                        className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                        disabled={!canValidate || busy}
                                    />
                                    <label className="flex items-start gap-2 text-xs font-bold text-slate-600 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={newSession.include_all_variants}
                                            onChange={event => setNewSession(prev => ({ ...prev, include_all_variants: event.target.checked }))}
                                            className="mt-0.5"
                                            disabled={!canValidate || busy}
                                        />
                                        <span>Inclure toutes les variantes actives pour détecter les oublis</span>
                                    </label>
                                    <label className="flex items-start gap-2 text-xs font-bold text-slate-600 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={newSession.blind_counting}
                                            onChange={event => setNewSession(prev => ({ ...prev, blind_counting: event.target.checked }))}
                                            className="mt-0.5"
                                            disabled={!canValidate || busy}
                                        />
                                        <span>Comptage aveugle</span>
                                    </label>
                                </div>
                            )}
                            <button
                                type="submit"
                                disabled={!canCreateSession}
                                className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 text-white font-black text-sm"
                            >
                                {!newSession.name.trim() ? 'Saisir le nom de la campagne' : newSession.location_id ? 'Créer la campagne' : 'Choisir une zone'}
                            </button>
                        </form>

                        <div className="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
                            <input
                                value={sessionSearch}
                                onChange={event => {
                                    setSessionSearch(event.target.value);
                                    setSessionOffset(0);
                                }}
                                placeholder="Rechercher campagne..."
                                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold outline-none focus:ring-2 focus:ring-blue-500"
                            />
                            <div className="grid grid-cols-[1fr_auto] gap-2">
                                <select
                                    value={sessionStatusFilter}
                                    onChange={event => {
                                        setSessionStatusFilter(event.target.value);
                                        setSessionOffset(0);
                                    }}
                                    className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold"
                                >
                                    <option value="">Tous statuts</option>
                                    <option value="scheduled">Planifiées</option>
                                    <option value="draft">Brouillons</option>
                                    <option value="counting">Comptages</option>
                                    <option value="pending_approval">À approuver</option>
                                    <option value="validated">Validées</option>
                                    <option value="cancelled">Annulées</option>
                                </select>
                                <label className="inline-flex items-center gap-1 text-[10px] font-black text-slate-500">
                                    <input
                                        type="checkbox"
                                        checked={includeArchived}
                                        onChange={event => {
                                            setIncludeArchived(event.target.checked);
                                            setSessionOffset(0);
                                        }}
                                    />
                                    Archives
                                </label>
                            </div>
                        </div>

                        <div className="space-y-2">
                            {sessions.map(session => {
                                const isSelected = selectedSession?.id === session.id;
                                return (
                                    <button
                                        key={session.id}
                                        onClick={() => setSelectedSessionId(session.id)}
                                        className={`w-full text-left rounded-2xl border p-4 transition-all ${isSelected ? 'bg-slate-900 text-white border-slate-900 shadow-lg' : 'bg-white text-slate-700 border-slate-200 hover:border-blue-200'}`}
                                    >
                                        <div className="flex justify-between gap-3">
                                            <p className="font-black text-sm">{session.name}</p>
                                            <span className={`text-[9px] font-black uppercase px-2 py-1 rounded-lg ${session.status === 'validated' ? 'bg-emerald-100 text-emerald-700' : session.status === 'cancelled' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>
                                                {statusLabel[session.status] || session.status}
                                            </span>
                                        </div>
                                        <p className={`text-[11px] font-mono mt-1 ${isSelected ? 'text-slate-300' : 'text-slate-400'}`}>{session.reference}</p>
                                        <p className={`text-xs font-bold mt-2 ${isSelected ? 'text-slate-200' : 'text-slate-500'}`}>
                                            {session.location?.name || 'Tous emplacements'} - {session.lines?.length || 0} ligne(s)
                                        </p>
                                        {session.assigned_usernames?.length > 0 && (
                                            <p className={`text-[10px] font-bold mt-1 ${isSelected ? 'text-blue-200' : 'text-blue-600'}`}>
                                                {session.assigned_usernames.join(', ')}
                                            </p>
                                        )}
                                        {session.zone_locked && ['draft', 'counting', 'pending_approval'].includes(session.status) && (
                                            <p className={`text-[10px] font-black uppercase mt-2 ${isSelected ? 'text-amber-200' : 'text-amber-600'}`}>
                                                Zone gelée
                                            </p>
                                        )}
                                    </button>
                                );
                            })}
                            {sessions.length === 0 && (
                                <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-6 text-center text-sm font-bold text-slate-400">
                                    Aucune campagne créée.
                                </div>
                            )}
                            {sessionPage.total > sessionLimit && (
                                <div className="flex items-center justify-between gap-2 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => setSessionOffset(Math.max(0, sessionOffset - sessionLimit))}
                                        disabled={sessionOffset === 0}
                                        className="px-3 py-2 rounded-lg border border-slate-200 bg-white disabled:opacity-40 text-xs font-black"
                                    >
                                        Précédent
                                    </button>
                                    <span className="text-[10px] font-black text-slate-400">
                                        {sessionOffset + 1}–{Math.min(sessionOffset + sessionLimit, sessionPage.total)} / {sessionPage.total}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setSessionOffset(sessionOffset + sessionLimit)}
                                        disabled={sessionOffset + sessionLimit >= sessionPage.total}
                                        className="px-3 py-2 rounded-lg border border-slate-200 bg-white disabled:opacity-40 text-xs font-black"
                                    >
                                        Suivant
                                    </button>
                                </div>
                            )}
                        </div>
                    </aside>

                    <main className="min-w-0 p-4 space-y-4">
                        <details>
                            <summary className="cursor-pointer rounded-xl bg-slate-100 p-4 text-sm font-bold text-slate-800">Priorités de comptage et zones à vérifier</summary>
                        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
                            <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-5">
                                <div className="space-y-3">
                                    <div>
                                        <p className="text-[10px] uppercase font-black tracking-widest text-blue-600">Intelligence inventaire</p>
                                        <h4 className="text-lg font-black text-slate-950">Quoi compter maintenant</h4>
                                        <p className="mt-1 text-xs font-bold text-slate-500">
                                            Ces suggestions tiennent compte des mouvements récents et des écarts constatés.
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        {(inventoryIntelligence.ontology_signals || []).slice(0, 7).map(signal => (
                                            <span key={signal} className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[10px] font-black uppercase tracking-widest text-slate-500">
                                                {signal}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                                <div className={`min-w-[180px] rounded-2xl border px-4 py-3 ${intelligenceToneClass[inventoryIntelligence.priority] || intelligenceToneClass.low}`}>
                                    <p className="text-[10px] uppercase font-black tracking-widest opacity-80">Score inventaire</p>
                                    <p className="mt-1 text-3xl font-black">{Number(inventoryIntelligence.score || 0)}/100</p>
                                    <p className="text-xs font-black uppercase opacity-80">{intelligencePriorityLabel[inventoryIntelligence.priority] || 'Stable'}</p>
                                    {topIntelligenceZones[0] && (
                                        <button
                                            type="button"
                                            onClick={() => prepareInventoryFromZone(topIntelligenceZones[0])}
                                            disabled={!canValidate}
                                            className="mt-3 w-full rounded-xl bg-slate-950 px-3 py-2 text-xs font-black text-white transition hover:bg-slate-800 disabled:bg-slate-300"
                                        >
                                            Préparer la zone #1
                                        </button>
                                    )}
                                </div>
                            </div>
                            <div className="mt-5 grid grid-cols-2 lg:grid-cols-5 gap-3">
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                                    <p className="text-[10px] uppercase font-black tracking-widest text-slate-400">Zones</p>
                                    <p className="mt-1 text-xl font-black text-slate-950">{inventoryIntelligence.summary?.zones_analyzed || 0}</p>
                                </div>
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                                    <p className="text-[10px] uppercase font-black tracking-widest text-slate-400">Articles</p>
                                    <p className="mt-1 text-xl font-black text-slate-950">{inventoryIntelligence.summary?.items_analyzed || 0}</p>
                                </div>
                                <div className="rounded-2xl border border-orange-100 bg-orange-50 px-4 py-3">
                                    <p className="text-[10px] uppercase font-black tracking-widest text-orange-500">Priorités</p>
                                    <p className="mt-1 text-xl font-black text-orange-700">
                                        {(inventoryIntelligence.summary?.high_priority_zones || 0) + (inventoryIntelligence.summary?.high_priority_items || 0)}
                                    </p>
                                </div>
                                <div className="rounded-2xl border border-amber-100 bg-amber-50 px-4 py-3">
                                    <p className="text-[10px] uppercase font-black tracking-widest text-amber-500">Zones floues</p>
                                    <p className="mt-1 text-xl font-black text-amber-700">{inventoryIntelligence.summary?.unclear_zones || 0}</p>
                                </div>
                                <div className="rounded-2xl border border-blue-100 bg-blue-50 px-4 py-3">
                                    <p className="text-[10px] uppercase font-black tracking-widest text-blue-500">Campagnes</p>
                                    <p className="mt-1 text-xl font-black text-blue-700">{inventoryIntelligence.summary?.open_inventory_sessions || 0}</p>
                                </div>
                            </div>
                            <div className="mt-5 grid grid-cols-1 xl:grid-cols-2 gap-4">
                                <div className="rounded-2xl border border-slate-200 overflow-hidden">
                                    <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-2">
                                        <MapPin className="h-4 w-4 text-blue-600" />
                                        <p className="text-sm font-black text-slate-950">Zones à compter / clarifier</p>
                                    </div>
                                    <div className="divide-y divide-slate-100">
                                        {topIntelligenceZones.length > 0 ? topIntelligenceZones.map(zone => (
                                            <div key={zone.location_id} className="px-4 py-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <p className="text-sm font-black text-slate-900">{zone.full_name || zone.name}</p>
                                                        <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-black uppercase text-slate-500">
                                                            {intelligenceActionLabel[zone.recommended_action] || 'Action'}
                                                        </span>
                                                    </div>
                                                    <p className="mt-1 text-xs font-bold text-slate-500">{zone.reasons?.join(' · ') || zone.role}</p>
                                                    <p className="mt-1 text-[11px] font-bold text-slate-400">
                                                        {Number(zone.variant_count || 0).toLocaleString('fr-FR')} référence(s) · {Number(zone.stock_value || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}
                                                    </p>
                                                </div>
                                                <div className="flex shrink-0 items-center gap-2">
                                                    <span className={`rounded-xl border px-3 py-1 text-xs font-black ${intelligenceToneClass[zone.priority] || intelligenceToneClass.low}`}>
                                                        {zone.score}/100
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={() => prepareInventoryFromZone(zone)}
                                                        disabled={!canValidate}
                                                        className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-black text-blue-700 transition hover:bg-blue-100 disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                                                    >
                                                        Préparer
                                                    </button>
                                                </div>
                                            </div>
                                        )) : (
                                            <div className="px-4 py-5 text-sm font-bold text-slate-400">Aucune zone prioritaire détectée.</div>
                                        )}
                                    </div>
                                </div>
                                <div className="rounded-2xl border border-slate-200 overflow-hidden">
                                    <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-2">
                                        <Package className="h-4 w-4 text-blue-600" />
                                        <p className="text-sm font-black text-slate-950">Articles à fiabiliser</p>
                                    </div>
                                    <div className="divide-y divide-slate-100">
                                        {topIntelligenceItems.length > 0 ? topIntelligenceItems.map(item => (
                                            <div key={item.variant_id} className="px-4 py-3 flex items-start justify-between gap-4">
                                                <div>
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <p className="text-sm font-black text-slate-900">{item.reference}</p>
                                                        <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-black uppercase text-slate-500">
                                                            {intelligenceActionLabel[item.recommended_action] || 'Action'}
                                                        </span>
                                                    </div>
                                                    <p className="mt-1 text-xs font-bold text-slate-500">{item.reasons?.join(' · ') || item.product_name}</p>
                                                    <p className="mt-1 text-[11px] font-bold text-slate-400">
                                                        Disponible {Number(item.available_quantity || 0).toLocaleString('fr-FR')} · réservé {Number(item.reserved_quantity || 0).toLocaleString('fr-FR')}
                                                    </p>
                                                </div>
                                                <span className={`shrink-0 rounded-xl border px-3 py-1 text-xs font-black ${intelligenceToneClass[item.priority] || intelligenceToneClass.low}`}>
                                                    {item.score}/100
                                                </span>
                                            </div>
                                        )) : (
                                            <div className="px-4 py-5 text-sm font-bold text-slate-400">Aucun article prioritaire détecté.</div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </section>
                        </details>
                        {!selectedSession ? (
                            <div className="p-6 flex flex-col items-start gap-3 text-left border-2 border-dashed border-slate-200 rounded-3xl">
                                <ClipboardCheck className="w-12 h-12 text-slate-300 mb-3" />
                                <p className="font-black text-slate-600">Avant de commencer</p>
                                <ol className="space-y-4 text-base text-slate-700">
                                    <li><b>1. Choisissez la zone.</b> Vérifiez les rayons inclus avant de bloquer les mouvements.</li>
                                    <li><b>2. Répartissez le travail.</b> Dans les paramètres avancés, choisissez les compteurs et le comptage à l’aveugle si nécessaire.</li>
                                    <li><b>3. Comptez par emplacement.</b> Saisissez le total réellement présent, y compris zéro si le casier est vide.</li>
                                </ol>
                                <p className="rounded-lg bg-amber-50 p-3 text-sm font-bold text-amber-900">La validation des écarts peut modifier le stock immédiatement. Vérifiez le rapport avant de valider.</p>
                            </div>
                        ) : (
                            <>
                                <div className="rounded-3xl border border-slate-200 bg-white p-5 flex flex-col lg:flex-row lg:flex-wrap lg:items-center lg:justify-between gap-4">
                                    <div>
                                        <p className="text-[10px] uppercase font-black tracking-widest text-slate-400">Campagne sélectionnée</p>
                                        <h4 className="text-xl font-black text-slate-900">{selectedSession.name}</h4>
                                        <p className="text-sm font-bold text-slate-500 mt-1">
                                            {selectedSession.reference} - {selectedSession.location?.name || 'Tous emplacements internes'}
                                        </p>
                                        <div className="flex flex-wrap gap-2 mt-3">
                                            <span className={`inline-flex items-center px-3 py-1 rounded-full text-[10px] uppercase font-black border ${selectedSession.zone_locked && ['draft', 'counting', 'pending_approval'].includes(selectedSession.status) ? 'bg-amber-50 text-amber-700 border-amber-100' : 'bg-slate-50 text-slate-500 border-slate-200'}`}>
                                                {selectedSession.zone_locked && ['draft', 'counting', 'pending_approval'].includes(selectedSession.status) ? 'Zone gelée' : 'Zone libérée'}
                                            </span>
                                            <span className="inline-flex items-center px-3 py-1 rounded-full text-[10px] uppercase font-black border bg-blue-50 text-blue-700 border-blue-100">
                                                {selectedSession.inventory_type === 'cycle' ? 'Cyclique' : 'Complet'}
                                            </span>
                                            {selectedSession.blind_counting && (
                                                <span className="inline-flex items-center px-3 py-1 rounded-full text-[10px] uppercase font-black border bg-violet-50 text-violet-700 border-violet-100">
                                                    Comptage aveugle
                                                </span>
                                            )}
                                            {hasRecountLines && (
                                                <span className="inline-flex items-center px-3 py-1 rounded-full text-[10px] uppercase font-black border bg-red-50 text-red-700 border-red-100">
                                                    Recompte requis
                                                </span>
                                            )}
                                            {selectedSession.finance_approved_at && (
                                                <span className="inline-flex items-center px-3 py-1 rounded-full text-[10px] uppercase font-black border bg-emerald-50 text-emerald-700 border-emerald-100">
                                                    Valeur approuvée · {selectedSession.finance_approved_by}
                                                </span>
                                            )}
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-3 max-w-2xl">
                                            <div className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
                                                <p className="text-[9px] uppercase font-black text-slate-400">Écart net valorisé</p>
                                                <p className="text-sm font-black text-slate-900">{selectedSession.can_view_expected ? Number(selectedSession.total_variance_value || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }) : 'Masqué'}</p>
                                            </div>
                                            <div className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
                                                <p className="text-[9px] uppercase font-black text-slate-400">Valeur absolue</p>
                                                <p className="text-sm font-black text-slate-900">{selectedSession.can_view_expected ? Number(selectedSession.absolute_variance_value || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }) : 'Masqué'}</p>
                                            </div>
                                            <div className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
                                                <p className="text-[9px] uppercase font-black text-slate-400">Compteurs</p>
                                                <p className="text-xs font-black text-slate-900">{selectedSession.assigned_usernames?.join(', ') || 'Tous autorisés'}</p>
                                            </div>
                                        </div>
                                        {totalLines > 0 && (
                                            <div className="mt-3 max-w-sm">
                                                <div className="flex justify-between text-[10px] uppercase font-black tracking-widest text-slate-400">
                                                    <span>Progression</span>
                                                    <span>{countedLines}/{totalLines} lignes comptées</span>
                                                </div>
                                                <div className="h-2 mt-1 rounded-full bg-slate-100 overflow-hidden">
                                                    <div
                                                        className={`h-full rounded-full transition-all ${countedLines === totalLines ? 'bg-emerald-500' : 'bg-blue-500'}`}
                                                        style={{ width: `${Math.round((countedLines / totalLines) * 100)}%` }}
                                                    />
                                                </div>
                                            </div>
                                        )}
                                        {selectedSession.can_view_expected ? (
                                            <div className="mt-3 max-w-2xl rounded-2xl border border-indigo-100 bg-indigo-50/60 px-4 py-3">
                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <div>
                                                        <p className="text-[10px] uppercase font-black tracking-widest text-indigo-500">Analyse automatique</p>
                                                        <p className="text-xs font-bold text-indigo-900">Classement explicable, sans ajustement automatique du stock.</p>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <span className="rounded-lg border border-red-100 bg-white px-2.5 py-1 text-[10px] font-black text-red-700">
                                                            {priorityAnomalyCount} prioritaire(s)
                                                        </span>
                                                        <span className="rounded-lg border border-orange-100 bg-white px-2.5 py-1 text-[10px] font-black text-orange-700">
                                                            {recommendedRecountCount} recompte(s) conseillé(s)
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="mt-3 max-w-2xl rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3">
                                                <p className="text-[10px] uppercase font-black tracking-widest text-violet-500">Analyse protégée</p>
                                                <p className="text-xs font-bold text-violet-900">Le classement sera révélé avec les écarts afin de préserver le comptage aveugle.</p>
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap gap-2 justify-end">
                                        <button onClick={exportSession} disabled={!canValidate || busy || !selectedSession.lines?.length} title={!canValidate ? 'Réservé à la validation d\'inventaire' : undefined} className="px-4 py-3 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50 font-black text-sm inline-flex items-center gap-2">
                                            <Download className="w-4 h-4" />
                                            Rapport
                                        </button>
                                        {selectedSession.status === 'scheduled' && (
                                            <button onClick={startSession} disabled={!canValidate || busy} className="px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 text-white font-black text-sm">
                                                Démarrer
                                            </button>
                                        )}
                                        {['draft', 'counting'].includes(selectedSession.status) && (
                                            <>
                                                <button onClick={() => setCancelReviewOpen(true)} disabled={!canValidate || busy} className="px-4 py-3 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50 font-black text-sm">
                                                    Annuler
                                                </button>
                                                <button onClick={() => setValidationReviewOpen(true)} disabled={!canValidate || busy || !selectedSession.lines?.length || hasRecountLines || hasPendingLines || unjustifiedVarianceLines.length > 0} title={hasPendingLines ? 'Toutes les lignes doivent être comptées avant validation' : unjustifiedVarianceLines.length > 0 ? 'Chaque écart doit avoir un motif avant validation' : undefined} className="px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-black text-sm">
                                                    Revoir et valider
                                                </button>
                                            </>
                                        )}
                                        {selectedSession.status === 'pending_approval' && !selectedSession.finance_approved_at && (
                                            <button onClick={approveSessionValue} disabled={!canApproveValue || busy} title={!canApproveValue ? 'Permission Finance/Manager requise' : undefined} className="px-4 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-300 text-white font-black text-sm">
                                                Approuver la valeur
                                            </button>
                                        )}
                                        {selectedSession.status === 'pending_approval' && selectedSession.finance_approved_at && (
                                            <button onClick={() => setValidationReviewOpen(true)} disabled={!canValidate || busy} className="px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 text-white font-black text-sm">
                                                Revoir et appliquer
                                            </button>
                                        )}
                                        {['validated', 'cancelled'].includes(selectedSession.status) && canValidate && (
                                            <button onClick={toggleArchiveSession} disabled={busy} className="px-4 py-3 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50 font-black text-sm">
                                                {selectedSession.archived_at ? 'Restaurer' : 'Archiver'}
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {(offlineQueue.length > 0 || syncError) && (
                                    <div className={`rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${syncError ? 'bg-red-50 border-red-100' : 'bg-amber-50 border-amber-100'}`}>
                                        <div>
                                            <p className={`text-sm font-black ${syncError ? 'text-red-700' : 'text-amber-700'}`}>
                                                {offlineQueue.length} saisie(s) en attente de synchronisation
                                            </p>
                                            <p className="text-xs font-bold text-slate-500 mt-1">
                                                {syncError || "Les saisies sont conservées sur cet appareil avec un identifiant idempotent."}
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={syncOfflineQueue}
                                            disabled={busy || !navigator.onLine || offlineQueue.length === 0}
                                            className="px-4 py-2 rounded-xl bg-slate-900 disabled:bg-slate-300 text-white text-xs font-black"
                                        >
                                            Synchroniser
                                        </button>
                                    </div>
                                )}

                                {validationReviewOpen && (
                                    <InventoryValidationReviewPanel
                                        session={selectedSession}
                                        impactLines={validationImpactLines}
                                        summary={validationImpactSummary}
                                        priorityAnomalyCount={priorityAnomalyCount}
                                        recommendedRecountCount={recommendedRecountCount}
                                        canViewExpected={selectedSession.can_view_expected}
                                        busy={busy}
                                        onClose={() => setValidationReviewOpen(false)}
                                        onConfirm={validateSession}
                                    />
                                )}

                                {cancelReviewOpen && (
                                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
                                        <div className="w-full max-w-xl overflow-hidden rounded-3xl bg-white shadow-2xl ring-1 ring-slate-900/10">
                                            <div className="border-b border-slate-100 bg-rose-50 px-6 py-5">
                                                <div className="flex items-start justify-between gap-4">
                                                    <div>
                                                        <p className="text-[10px] font-black uppercase tracking-[0.28em] text-rose-500">Annulation inventaire</p>
                                                        <h4 className="mt-2 text-2xl font-black text-slate-950">Annuler cette campagne ?</h4>
                                                        <p className="mt-1 text-sm font-bold text-slate-600">
                                                            Aucun mouvement de stock ne sera créé. La zone sera libérée après annulation.
                                                        </p>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => setCancelReviewOpen(false)}
                                                        disabled={busy}
                                                        className="rounded-xl bg-white p-2 text-slate-500 shadow-sm hover:bg-slate-100 disabled:opacity-50"
                                                        aria-label="Fermer"
                                                    >
                                                        <X className="h-5 w-5" />
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="space-y-4 px-6 py-5">
                                                <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
                                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Campagne sélectionnée</p>
                                                    <p className="mt-1 text-lg font-black text-slate-950">{selectedSession.name}</p>
                                                    <p className="mt-1 text-sm font-bold text-slate-500">
                                                        {selectedSession.reference} · {selectedSession.location?.name || 'Tous emplacements internes'}
                                                    </p>
                                                </div>
                                                <div className="grid grid-cols-3 gap-3">
                                                    <div className="rounded-2xl border border-slate-100 bg-white p-3">
                                                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Lignes</p>
                                                        <p className="text-xl font-black text-slate-950">{totalLines}</p>
                                                    </div>
                                                    <div className="rounded-2xl border border-slate-100 bg-white p-3">
                                                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Comptées</p>
                                                        <p className="text-xl font-black text-slate-950">{countedLines}</p>
                                                    </div>
                                                    <div className="rounded-2xl border border-slate-100 bg-white p-3">
                                                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Écarts</p>
                                                        <p className="text-xl font-black text-slate-950">{varianceLines.length}</p>
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="flex flex-col-reverse gap-3 border-t border-slate-100 bg-white px-6 py-5 sm:flex-row sm:justify-end">
                                                <button
                                                    type="button"
                                                    onClick={() => setCancelReviewOpen(false)}
                                                    disabled={busy}
                                                    className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-black text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                                                >
                                                    Garder la campagne
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={cancelSession}
                                                    disabled={busy}
                                                    className="rounded-xl bg-rose-600 px-5 py-3 text-sm font-black text-white hover:bg-rose-500 disabled:bg-slate-300"
                                                >
                                                    {busy ? 'Annulation...' : 'Confirmer l’annulation'}
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {['draft', 'counting'].includes(selectedSession.status) && (
                                    <InventoryCountingGuide
                                        selectedVariant={selectedVariant}
                                        selectedLocation={selectedLocation}
                                        expectedQuantity={expectedQuantity}
                                        countedQuantity={countedQuantity}
                                        variance={variance}
                                        isBlindCounting={isBlindCounting}
                                        pendingCount={pendingLines.length}
                                        recountCount={recountLines.length}
                                        varianceCount={varianceLines.length}
                                        unjustifiedVarianceCount={unjustifiedVarianceLines.length}
                                        okCount={okLines.length}
                                        totalLines={totalLines}
                                        nextLine={nextGuidedLine}
                                        currentLineNeedsReason={currentLineNeedsReason}
                                        canCount={canCount}
                                        busy={busy}
                                        onFocusLine={focusLine}
                                        onClear={() => {
                                            setLineForm({ variant_id: '', location_id: defaultCountLocation, counted_quantity: '', reason: '' });
                                            setScanValue('');
                                            setEvidenceFile(null);
                                        }}
                                    />
                                )}

                                {['draft', 'counting'].includes(selectedSession.status) && (
                                    <form onSubmit={submitLine} className="rounded-3xl border border-blue-100 bg-blue-50/40 p-5">
                                        <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                                            <div>
                                                <p className="text-[10px] uppercase font-black tracking-widest text-blue-600">Saisie rapide</p>
                                                <h5 className="font-black text-slate-950">Scanner, contrôler, enregistrer</h5>
                                            </div>
                                            <p className="text-xs font-bold text-slate-500">Entrée sélectionne la référence. Vérifiez le rayon avant d’enregistrer.</p>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end">
                                        <label className="space-y-1">
                                            <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">Scan / recherche tablette</span>
                                            <input
                                                value={scanValue}
                                                onChange={event => setScanValue(event.target.value)}
                                                onKeyDown={event => {
                                                    if (event.key === 'Enter') {
                                                        event.preventDefault();
                                                        handleScanSubmit(event);
                                                    }
                                                }}
                                                placeholder="Scanner ou taper une réf."
                                                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                                disabled={!canCount || busy}
                                            />
                                        </label>
                                        <label className="space-y-1">
                                            <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">Article compté</span>
                                            <select
                                                value={lineForm.variant_id}
                                                onChange={event => setLineForm(prev => ({ ...prev, variant_id: event.target.value }))}
                                                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                                disabled={!canCount || busy}
                                            >
                                                <option value="">Sélectionner une référence</option>
                                                {stockVariants.map(variant => (
                                                    <option key={variant.id} value={variant.id}>{variant.reference} - {variant.product_name}</option>
                                                ))}
                                            </select>
                                        </label>
                                        <label className="space-y-1">
                                            <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">Emplacement</span>
                                            <select
                                                value={selectedLocationId}
                                                onChange={event => setLineForm(prev => ({ ...prev, location_id: event.target.value }))}
                                                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                                disabled={!canCount || busy || countLocations.length === 1}
                                            >
                                                <option value="">Choisir le rayon</option>
                                                {countLocations.map(location => (
                                                    <option key={location.id} value={location.id}>{getFullLocationName(location)}</option>
                                                ))}
                                            </select>
                                        </label>
                                        <label className="space-y-1">
                                            <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">Compté</span>
                                            <input
                                                type="number"
                                                min="0"
                                                step="0.01"
                                                value={lineForm.counted_quantity}
                                                onChange={event => setLineForm(prev => ({ ...prev, counted_quantity: event.target.value }))}
                                                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-black outline-none focus:ring-2 focus:ring-blue-500"
                                                disabled={!canCount || busy}
                                            />
                                        </label>
                                        <label className="space-y-1">
                                            <span className="text-[10px] uppercase font-black tracking-widest text-slate-500">Motif écart</span>
                                            <input
                                                value={lineForm.reason}
                                                onChange={event => setLineForm(prev => ({ ...prev, reason: event.target.value }))}
                                                placeholder="Casse, erreur, retour..."
                                                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-blue-500"
                                                disabled={!canCount || busy}
                                            />
                                        </label>
                                        <button
                                            type="submit"
                                            disabled={!canSubmitCountLine}
                                            title={currentLineNeedsReason ? "Motif obligatoire pour enregistrer un écart" : undefined}
                                            className="px-5 py-3 rounded-xl bg-[#066B9F] hover:bg-sky-900 disabled:bg-slate-300 text-white font-black text-sm"
                                        >
                                            Enregistrer le comptage
                                        </button>
                                        {currentLineNeedsReason && (
                                            <div className="col-span-full rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-black text-amber-800">
                                                Écart détecté : renseignez le motif avant d’enregistrer. Le stock ne sera ajusté qu’après validation finale de la campagne.
                                            </div>
                                        )}
                                        <label className="col-span-full rounded-xl border border-dashed border-slate-300 bg-white px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                                            <span>
                                                <span className="block text-[10px] uppercase font-black tracking-widest text-slate-500">Justificatif optionnel</span>
                                                <span className="block text-[11px] font-bold text-slate-400">Photo, PDF ou texte · 10 Mo maximum</span>
                                            </span>
                                            <input
                                                type="file"
                                                accept="image/*,application/pdf,text/plain"
                                                onChange={event => setEvidenceFile(event.target.files?.[0] || null)}
                                                className="text-xs font-bold text-slate-600"
                                                disabled={!canCount || busy}
                                            />
                                        </label>
                                        {selectedVariant && selectedLocation && (
                                            <div className="col-span-full grid grid-cols-3 gap-3 text-sm">
                                                <div className="rounded-xl bg-white border border-slate-200 p-3">
                                                    <p className="text-[10px] uppercase font-black text-slate-400">Système</p>
                                                    <p className="text-xl font-black text-slate-900">{isBlindCounting ? '•••' : expectedQuantity.toLocaleString('fr-FR')}</p>
                                                </div>
                                                <div className="rounded-xl bg-white border border-slate-200 p-3">
                                                    <p className="text-[10px] uppercase font-black text-slate-400">Compté</p>
                                                    <p className="text-xl font-black text-slate-900">{countedQuantity === null ? '-' : countedQuantity.toLocaleString('fr-FR')}</p>
                                                </div>
                                                <div className={`rounded-xl border p-3 ${isBlindCounting ? 'bg-slate-50 border-slate-200' : variance === null || variance === 0 ? 'bg-emerald-50 border-emerald-100' : variance > 0 ? 'bg-blue-50 border-blue-100' : 'bg-amber-50 border-amber-100'}`}>
                                                    <p className="text-[10px] uppercase font-black text-slate-400">Écart</p>
                                            <p className="text-xl font-black text-slate-900">{isBlindCounting ? '•••' : variance === null ? '-' : `${variance > 0 ? '+' : ''}${variance.toLocaleString('fr-FR')}`}</p>
                                        </div>
                                    </div>
                                )}
                                        </div>
                                    </form>
                                )}

                                <div className="bg-white rounded-3xl border border-slate-200 overflow-x-auto">
                                    <table className="w-full min-w-[1280px] text-left">
                                        <thead className="bg-slate-50 border-b border-slate-100">
                                            <tr>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400">Référence</th>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400">Emplacement</th>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400 text-right">Système</th>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400 text-right">Compté</th>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400 text-right">Écart</th>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400">Statut</th>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400">Analyse</th>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400">Motif</th>
                                                <th className="px-5 py-4 text-[10px] uppercase font-black tracking-widest text-slate-400 text-right">Action</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {rankedInventoryLines.map(line => (
                                                <tr key={line.id} className="hover:bg-slate-50">
                                                    <td className="px-5 py-4">
                                                        <p className="font-black text-sm text-slate-900">{line.variant?.reference || `Variante #${line.variant_id}`}</p>
                                                        <p className="text-xs font-bold text-slate-400">{line.variant?.color || 'Standard'}</p>
                                                    </td>
                                                    <td className="px-5 py-4 text-sm font-bold text-slate-600">{line.location?.name || `Lieu #${line.location_id}`}</td>
                                                    <td className="px-5 py-4 text-right font-black text-slate-700">
                                                        {isBlindCounting ? '•••' : Number(line.expected_quantity ?? 0).toLocaleString('fr-FR')}
                                                    </td>
                                                    <td className="px-5 py-4 text-right font-black text-slate-900">
                                                        {line.counted_quantity === null || line.counted_quantity === undefined ? '—' : Number(line.counted_quantity).toLocaleString('fr-FR')}
                                                    </td>
                                                    <td className={`px-5 py-4 text-right font-black ${isBlindCounting || line.variance_quantity === null || line.variance_quantity === undefined ? 'text-slate-400' : line.variance_quantity === 0 ? 'text-emerald-600' : line.variance_quantity > 0 ? 'text-blue-600' : 'text-amber-700'}`}>
                                                        {isBlindCounting ? '•••' : line.variance_quantity === null || line.variance_quantity === undefined ? '—' : `${line.variance_quantity > 0 ? '+' : ''}${Number(line.variance_quantity).toLocaleString('fr-FR')}`}
                                                    </td>
                                                    <td className="px-5 py-4">
                                                        <span className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-[10px] uppercase font-black ${lineStatusClass[line.status] || 'bg-slate-50 text-slate-600 border-slate-200'}`}>
                                                            {lineStatusLabel[line.status] || line.status || 'OK'}
                                                        </span>
                                                        {line.recount_notes && (
                                                            <p className="text-[11px] font-bold text-red-500 mt-1">{line.recount_notes}</p>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 max-w-[260px]">
                                                        {line.anomaly_priority ? (
                                                            <>
                                                                <span className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-[10px] uppercase font-black ${anomalyPriorityClass[line.anomaly_priority] || anomalyPriorityClass.pending}`}>
                                                                    {anomalyPriorityLabel[line.anomaly_priority] || line.anomaly_priority}
                                                                    {line.anomaly_score !== null && line.anomaly_score !== undefined ? ` · ${line.anomaly_score}/100` : ''}
                                                                </span>
                                                                {line.recount_recommended && (
                                                                    <p className="mt-1 text-[10px] font-black text-red-600">Recompte conseillé</p>
                                                                )}
                                                                {line.anomaly_reasons?.length > 0 && (
                                                                    <p className="mt-1 text-[10px] font-bold leading-relaxed text-slate-500">
                                                                        {line.anomaly_reasons.join(' · ')}
                                                                    </p>
                                                                )}
                                                            </>
                                                        ) : (
                                                            <span className="text-xs font-bold text-slate-400">Masquée</span>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 text-sm font-bold text-slate-500">
                                                        <p>{line.reason || '-'}</p>
                                                        {line.counted_by && <p className="text-[10px] text-slate-400 mt-1">Par {line.counted_by} · v{line.version || 1}</p>}
                                                        {!isBlindCounting && line.variance_value !== null && line.variance_value !== undefined && (
                                                            <p className="text-[10px] text-indigo-600 mt-1">{Number(line.variance_value).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}</p>
                                                        )}
                                                        {line.attachments?.length > 0 && (
                                                            <div className="mt-1 flex flex-wrap gap-1">
                                                                {line.attachments.map(attachment => (
                                                                    <a
                                                                        key={attachment.id}
                                                                        href={attachment.url}
                                                                        target="_blank"
                                                                        rel="noreferrer"
                                                                        className="text-[10px] text-blue-600 underline"
                                                                    >
                                                                        {attachment.filename}
                                                                    </a>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="px-5 py-4 text-right">
                                                        {['draft', 'counting'].includes(selectedSession.status) && line.status === 'pending' && (
                                                            <button
                                                                type="button"
                                                                onClick={() => focusLine(line)}
                                                                disabled={!canCount || busy}
                                                                className="px-3 py-2 rounded-lg border border-blue-100 bg-blue-50 text-blue-700 hover:bg-blue-100 disabled:opacity-50 text-xs font-black"
                                                            >
                                                                Saisir
                                                            </button>
                                                        )}
                                                        {['draft', 'counting'].includes(selectedSession.status) && line.status === 'recount' && (
                                                            <button
                                                                type="button"
                                                                onClick={() => focusLine(line)}
                                                                disabled={!canCount || busy}
                                                                className="px-3 py-2 rounded-lg border border-red-100 bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-50 text-xs font-black"
                                                            >
                                                                Recompter
                                                            </button>
                                                        )}
                                                        {['draft', 'counting'].includes(selectedSession.status) && line.status !== 'pending' && line.status !== 'recount' && line.status !== 'validated' && Math.abs(Number(line.variance_quantity || 0)) > 0.000001 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => requestRecount(line)}
                                                                disabled={!canValidate || busy}
                                                                className="px-3 py-2 rounded-lg border border-red-100 bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-50 text-xs font-black"
                                                            >
                                                                Demander recompte
                                                            </button>
                                                        )}
                                                    </td>
                                                </tr>
                                            ))}
                                            {(!selectedSession.lines || selectedSession.lines.length === 0) && (
                                                <tr>
                                                    <td colSpan="9" className="py-12 text-center text-sm font-bold text-slate-400">
                                                        Aucune ligne dans cette campagne. Scannez ou ajoutez les références réellement vérifiées.
                                                    </td>
                                                </tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </>
                        )}
                    </main>
                </div>
            </div>
        </div>
    );
}

// Composant AuditLogs
function AuditLogs({ transactions }) {
    const [movementFilter, setMovementFilter] = useState('all');
    const [selectedMovementId, setSelectedMovementId] = useState(null);
    const filteredTransactions = movementFilter === 'workshop_debit'
        ? transactions.filter(tx => tx.movement_kind === 'workshop_debit' || tx.reference?.startsWith('DEBIT-ATELIER'))
        : transactions;
    const selectedMovement = filteredTransactions.find(tx => tx.id === selectedMovementId) || filteredTransactions[0] || null;
    const parseRoute = (transactionType = '') => {
        const parts = String(transactionType || '').split('➔').map(part => part.trim());
        return {
            from: parts[0] || 'Origine non renseignée',
            to: parts[1] || 'Destination non renseignée',
        };
    };
    const getMovementLabel = (tx) => {
        if (!tx) return 'Mouvement';
        if (tx.movement_kind === 'workshop_debit' || tx.reference?.startsWith('DEBIT-ATELIER')) return 'Débit atelier réel';
        if (tx.source_screen === 'sales.customer_delivery') return 'Sortie client';
        if (tx.source_screen === 'stock.manual_customer_issue') return 'Sortie stock manuelle';
        if (tx.source_screen === 'sales.customer_return') return 'Retour client';
        if (tx.source_screen === 'purchases.receipt') return 'Réception fournisseur';
        if (tx.source_screen === 'stock.physical_inventory') return 'Inventaire physique';
        if (tx.source_screen === 'stock.manual_transaction') return 'Mouvement manuel';
        return tx.transaction_type || 'Mouvement stock';
    };
    const getMovementTone = (tx) => {
        if (!tx) return 'slate';
        if (tx.movement_kind === 'workshop_debit' || tx.source_screen === 'sales.customer_delivery' || tx.source_screen === 'stock.manual_customer_issue') return 'orange';
        if (tx.source_screen === 'sales.customer_return' || tx.source_screen === 'purchases.receipt') return 'emerald';
        if (tx.source_screen === 'stock.physical_inventory') return 'blue';
        return 'slate';
    };
    const selectedRoute = selectedMovement ? parseRoute(selectedMovement.transaction_type) : null;
    const selectedTone = getMovementTone(selectedMovement);
    const exportAudit = async () => {
        const res = await api.get('/v2/stock/transactions/export', { responseType: 'blob' });
        const url = window.URL.createObjectURL(new Blob([res.data]));
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', 'stock-audit.xlsx');
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.URL.revokeObjectURL(url);
    };

    return (
        <div className="bg-white border border-slate-200 shadow-sm overflow-hidden w-full">
            <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap justify-between items-center gap-3 bg-slate-50">
                <div>
                    <h3 className="font-black text-base flex items-center gap-2">
                        <Layers className="w-5 h-5 text-slate-800" />
                        Journal d’audit
                    </h3>
                    <p className="text-xs font-bold text-slate-500 mt-0.5">{filteredTransactions.length} mouvement(s) affiché(s).</p>
                </div>
                <div className="flex items-center gap-2">
                    <div className="flex bg-white border border-slate-200 rounded-xl p-1 shadow-sm">
                        <button
                            onClick={() => setMovementFilter('all')}
                            className={`px-4 py-2 rounded-lg text-xs font-black transition-all ${movementFilter === 'all' ? 'bg-slate-900 text-white' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                            Tous
                        </button>
                        <button
                            onClick={() => setMovementFilter('workshop_debit')}
                            className={`px-4 py-2 rounded-lg text-xs font-black transition-all ${movementFilter === 'workshop_debit' ? 'bg-amber-500 text-white' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                            Débits atelier
                        </button>
                    </div>
                    <button
                        onClick={exportAudit}
                        className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-black inline-flex items-center gap-2 shadow-sm hover:bg-slate-800"
                    >
                        <Download className="w-4 h-4" />
                        Export audit
                    </button>
                </div>
            </div>

            {selectedMovement && (
                <div className="p-6 border-b border-slate-100 bg-white">
                    <div className="rounded-3xl border border-slate-200 overflow-hidden shadow-sm">
                        <div className={`px-6 py-5 text-white flex flex-wrap items-start justify-between gap-4 ${selectedTone === 'orange' ? 'bg-orange-600' : selectedTone === 'emerald' ? 'bg-emerald-700' : selectedTone === 'blue' ? 'bg-blue-700' : 'bg-slate-950'}`}>
                            <div className="min-w-0">
                                <p className="text-[10px] uppercase font-black tracking-widest text-white/70 mb-2">Fiche mouvement stock</p>
                                <h3 className="text-2xl font-black leading-tight">{getMovementLabel(selectedMovement)}</h3>
                                <p className="mt-2 text-sm font-bold text-white/80">
                                    {selectedMovement.reference || `TX-#${selectedMovement.id}`} · {new Date(selectedMovement.created_at).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })}
                                </p>
                            </div>
                            <div className="text-right">
                                <p className="text-[10px] uppercase font-black tracking-widest text-white/70">Impact quantité</p>
                                <p className="text-4xl font-black">
                                    {Number(selectedMovement.quantity_change || 0) > 0 ? '+' : ''}{selectedMovement.quantity_change}
                                </p>
                            </div>
                        </div>

                        <div className="p-6 grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-6 bg-slate-50">
                            <div className="space-y-4">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Article impacté</p>
                                        <p className="mt-2 text-lg font-black text-slate-950">{selectedMovement.item_name || 'Produit inconnu'}</p>
                                        <p className="text-xs font-mono font-bold text-slate-400 mt-1">Variante #{selectedMovement.variant_id || '-'}</p>
                                    </div>
                                    <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                        <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Responsable</p>
                                        <p className="mt-2 text-lg font-black text-slate-950">{selectedMovement.author || 'Non renseigné'}</p>
                                        <p className="text-xs font-bold text-slate-400 mt-1">{selectedMovement.source_screen || 'Écran source non renseigné'}</p>
                                    </div>
                                </div>

                                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400 mb-4">Flux de stock</p>
                                    <div className="grid grid-cols-[1fr_auto_1fr] gap-4 items-center">
                                        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                            <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Origine</p>
                                            <p className="mt-1 font-black text-slate-900">{selectedRoute.from}</p>
                                        </div>
                                        <ArrowRight className="w-6 h-6 text-slate-300" />
                                        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                            <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Destination</p>
                                            <p className="mt-1 font-black text-slate-900">{selectedRoute.to}</p>
                                        </div>
                                    </div>
                                </div>

                                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Pourquoi ce mouvement existe ?</p>
                                    <p className="mt-2 text-sm font-bold text-slate-700">
                                        {selectedMovement.business_reason || selectedMovement.notes || 'Raison métier non renseignée.'}
                                    </p>
                                    {selectedMovement.notes && selectedMovement.business_reason && (
                                        <p className="mt-3 rounded-xl bg-slate-50 border border-slate-100 p-3 text-xs font-bold text-slate-500">{selectedMovement.notes}</p>
                                    )}
                                </div>
                            </div>

                            <div className="space-y-4">
                                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Document lié</p>
                                    <div className="mt-3 rounded-2xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="font-black text-slate-950">{selectedMovement.document_reference || 'Aucun document référencé'}</p>
                                        <p className="text-xs font-bold text-slate-400 mt-1">{selectedMovement.document_type || 'Type non renseigné'}</p>
                                    </div>
                                </div>

                                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Audit technique</p>
                                    <div className="mt-3 space-y-2 text-xs font-bold text-slate-600">
                                        <div className="flex justify-between gap-3"><span>ID mouvement</span><span className="font-mono text-slate-900">{selectedMovement.id}</span></div>
                                        <div className="flex justify-between gap-3"><span>Type</span><span className="font-mono text-slate-900">{selectedMovement.movement_kind || '-'}</span></div>
                                        <div className="flex justify-between gap-3"><span>Écran</span><span className="font-mono text-slate-900 text-right">{selectedMovement.source_screen || '-'}</span></div>
                                        <div className="flex justify-between gap-3"><span>Horodatage</span><span className="font-mono text-slate-900 text-right">{new Date(selectedMovement.created_at).toLocaleString('fr-FR')}</span></div>
                                    </div>
                                </div>

                                <div className="rounded-2xl border border-slate-200 bg-white p-5">
                                    <p className="text-[10px] uppercase tracking-widest font-black text-slate-400">Actions utiles</p>
                                    <div className="mt-4 grid grid-cols-1 gap-2">
                                        <button
                                            type="button"
                                            onClick={() => setSelectedMovementId(null)}
                                            className="rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-4 py-3 text-sm font-black text-slate-700 inline-flex items-center justify-center gap-2"
                                        >
                                            <X className="w-4 h-4" />
                                            Revenir au dernier mouvement
                                        </button>
                                        <button
                                            type="button"
                                            onClick={exportAudit}
                                            className="rounded-xl border border-slate-900 bg-slate-900 hover:bg-slate-800 px-4 py-3 text-sm font-black text-white inline-flex items-center justify-center gap-2"
                                        >
                                            <Download className="w-4 h-4" />
                                            Export audit
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            <div className="w-full p-0">
                <table className="w-full text-left border-collapse">
                    <thead className="bg-slate-50 sticky top-0 z-10">
                        <tr>
                            <th className="px-6 py-4 text-xs font-black text-slate-400 uppercase tracking-widest border-b border-slate-100">Date & Heure</th>
                            <th className="px-6 py-4 text-xs font-black text-slate-400 uppercase tracking-widest border-b border-slate-100">Référence</th>
                            <th className="px-6 py-4 text-xs font-black text-slate-400 uppercase tracking-widest border-b border-slate-100">Produit Impacté</th>
                            <th className="px-6 py-4 text-xs font-black text-slate-400 uppercase tracking-widest border-b border-slate-100 text-center">Mouvement</th>
                            <th className="px-6 py-4 text-xs font-black text-slate-400 uppercase tracking-widest border-b border-slate-100 text-center">Qté</th>
                        </tr>
                    </thead>
                    <tbody>
                        {filteredTransactions.map(tx => {
                            const isWorkshopDebit = tx.movement_kind === 'workshop_debit' || tx.reference?.startsWith('DEBIT-ATELIER');
                            return (
                                <tr
                                    key={tx.id}
                                    onClick={() => setSelectedMovementId(tx.id)}
                                    className={`hover:bg-slate-50 border-b border-slate-50 transition-colors cursor-pointer ${selectedMovement?.id === tx.id ? 'bg-blue-50/60' : ''}`}
                                >
                                    <td className="px-6 py-4 text-sm text-slate-600 font-medium">
                                        {new Date(tx.created_at).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })}
                                        <div className="text-[10px] text-slate-400 font-mono mt-1">{tx.author}</div>
                                    </td>
                                    <td className="px-6 py-4 text-sm font-mono text-slate-500 font-bold">
                                        {tx.reference || `TX-#${tx.id}`}
                                        <button
                                            type="button"
                                            onClick={(event) => { event.stopPropagation(); setSelectedMovementId(tx.id); }}
                                            className="ml-2 rounded-lg bg-slate-100 hover:bg-slate-200 px-2 py-1 text-[10px] font-black text-slate-600"
                                        >
                                            Fiche
                                        </button>
                                    </td>
                                    <td className="px-6 py-4">
                                        <span className="font-bold text-slate-800 text-[13px] block">{tx.item_name}</span>
                                        {(tx.document_reference || tx.business_reason) && (
                                            <span className="text-[10px] text-slate-500 block mt-1">
                                                {tx.document_reference && <b>{tx.document_reference}</b>}
                                                {tx.document_reference && tx.business_reason && ' · '}
                                                {tx.business_reason}
                                            </span>
                                        )}
                                        {tx.notes && <span className="text-[10px] italic text-slate-400 line-clamp-1">{tx.notes}</span>}
                                    </td>
                                    <td className="px-6 py-4 text-center">
                                        <span className={`${isWorkshopDebit ? 'bg-amber-100 text-amber-700 border border-amber-200' : 'bg-slate-100 text-slate-600'} px-3 py-1 rounded-full text-xs font-bold uppercase whitespace-nowrap`}>
                                            {isWorkshopDebit ? 'Débit atelier réel' : tx.transaction_type}
                                        </span>
                                    </td>
                                    <td className="px-6 py-4 text-center">
                                        <span className={`font-black ${isWorkshopDebit ? 'text-orange-600' : tx.quantity_change > 0 ? 'text-emerald-500' : 'text-blue-500'}`}>
                                            {isWorkshopDebit ? '-' : tx.quantity_change > 0 ? '+' : ''}{tx.quantity_change}
                                        </span>
                                    </td>
                                </tr>
                            );
                        })}
                        {filteredTransactions.length === 0 && (
                            <tr>
                                <td colSpan="5" className="text-center py-12 text-slate-400 font-bold">Aucun mouvement enregistré.</td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
