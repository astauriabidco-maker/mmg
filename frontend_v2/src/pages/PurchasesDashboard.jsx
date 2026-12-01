import React, { useEffect, useState } from 'react';
import { ShoppingCart, Plus, FileText, Search, ArrowRight, CheckCircle, PackageOpen, X, Truck, Users, Phone, Mail, MapPin, Sparkles, BrainCircuit, Building2, Globe2, AlertTriangle, Layers } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import api from '../services/api';
import { downloadFileWithFeedback } from '../services/pdf';
const getStatusColor = (status) => {
    switch (status) {
        case 'DRAFT': return 'bg-slate-100 text-slate-600';
        case 'SENT': return 'bg-blue-100 text-blue-700';
        case 'PARTIAL': return 'bg-orange-100 text-orange-700';
        case 'RECEIVED': return 'bg-emerald-100 text-emerald-700';
        case 'CANCELLED': return 'bg-red-100 text-red-700';
        default: return 'bg-slate-100 text-slate-600';
    }
};

const UNKNOWN_SUPPLIER = 'Fournisseur à qualifier';
const PURCHASE_MENU_TO_TAB = {
    dashboard: 'dashboard',
    needs: 'ai',
    orders: 'orders',
    requests: 'requests',
    suppliers: 'suppliers',
    disputes: 'disputes',
    ai: 'ai',
};
const TAB_TO_PURCHASE_MENU = {
    dashboard: 'dashboard',
    ai: 'needs',
    orders: 'orders',
    requests: 'requests',
    suppliers: 'suppliers',
    disputes: 'disputes',
};

const disputeStatusLabel = (status) => ({
    OPEN: 'Ouvert',
    IN_PROGRESS: 'En traitement',
    RESOLVED: 'Résolu',
})[status] || status || 'À traiter';

const disputeCategoryLabel = (category) => ({
    DELAY: 'Retard',
    QUANTITY: 'Quantité',
    QUALITY: 'Non conforme',
    PRICE: 'Prix',
    DOCUMENT: 'Document',
    OTHER: 'Autre',
})[category] || category || 'Autre';

const disputeSeverityLabel = (severity) => ({
    LOW: 'Faible',
    MEDIUM: 'Moyen',
    HIGH: 'Élevé',
    CRITICAL: 'Critique',
})[severity] || severity || 'Moyen';

const isSupplierDisputeOpen = (dispute) => ['OPEN', 'IN_PROGRESS'].includes(dispute?.status);
const isSupplierDisputeOverdue = (dispute) => (
    isSupplierDisputeOpen(dispute)
    && dispute?.due_date
    && new Date(dispute.due_date) < new Date()
);

const computeSupplierQualityScore = ({ supplier, orders = [], disputes = [], lateOrders = [], toInvoiceOrders = [] }) => {
    const openDisputes = disputes.filter(isSupplierDisputeOpen);
    const resolvedDisputes = disputes.filter(dispute => dispute.status === 'RESOLVED');
    const qualityDisputes = disputes.filter(dispute => dispute.category === 'QUALITY');
    const quantityDisputes = disputes.filter(dispute => dispute.category === 'QUANTITY');
    const partialOrders = orders.filter(order => order.status === 'PARTIAL');
    const receivedOrders = orders.filter(order => order.status === 'RECEIVED');
    const activeOrders = orders.filter(order => !['CANCELLED'].includes(order.status));
    const blockingDisputes = openDisputes.filter(dispute =>
        ['HIGH', 'BLOCKING', 'CRITICAL'].includes(dispute.severity)
        || dispute.blocks_receipt
        || dispute.blocks_payment
    );
    const paymentBlockers = openDisputes.filter(dispute => dispute.blocks_payment);
    const disputedOrderIds = new Set(
        disputes
            .filter(dispute => ['QUALITY', 'QUANTITY'].includes(dispute.category) && dispute.purchase_order_id)
            .map(dispute => dispute.purchase_order_id)
    );
    const conformingReceivedOrders = receivedOrders.filter(order => !disputedOrderIds.has(order.id));
    const conformityRate = receivedOrders.length > 0
        ? Math.round((conformingReceivedOrders.length / receivedOrders.length) * 1000) / 10
        : null;
    const deliveryRate = activeOrders.length > 0
        ? Math.round((receivedOrders.length / activeOrders.length) * 1000) / 10
        : null;
    const penalties = [
        { code: 'supplier.blocked', label: 'Fournisseur bloqué', count: supplier?.supplier_status === 'BLOCKED' ? 1 : 0, weight: 40 },
        { code: 'late_orders', label: 'Commandes en retard', count: lateOrders.length, weight: 8 },
        { code: 'open_disputes', label: 'Litiges ouverts', count: openDisputes.length, weight: 10 },
        { code: 'blocking_disputes', label: 'Litiges bloquants', count: blockingDisputes.length, weight: 12 },
        { code: 'quality_disputes', label: 'Non-conformités qualité', count: qualityDisputes.length, weight: 8 },
        { code: 'quantity_disputes', label: 'Écarts de quantité', count: quantityDisputes.length, weight: 6 },
        { code: 'partial_orders', label: 'Réceptions partielles', count: partialOrders.length, weight: 4 },
        { code: 'payment_blockers', label: 'Paiements bloqués', count: paymentBlockers.length, weight: 8 },
        { code: 'invoice_to_match', label: 'Factures à rapprocher', count: toInvoiceOrders.length, weight: 3 },
    ]
        .filter(item => item.count > 0)
        .map(item => ({ ...item, points: item.count * item.weight }));
    const score = Math.max(0, 100 - penalties.reduce((sum, item) => sum + item.points, 0));
    if (score >= 85) {
        return {
            score,
            label: 'Fiable',
            tone: 'emerald',
            recommendation: 'Commander normalement, surveillance standard.',
            conformityRate,
            deliveryRate,
            openDisputes,
            resolvedDisputes,
            qualityDisputes,
            quantityDisputes,
            blockingDisputes,
            paymentBlockers,
            partialOrders,
            penalties,
        };
    }
    if (score >= 70) {
        return {
            score,
            label: 'À surveiller',
            tone: 'orange',
            recommendation: 'Commander possible, contrôler délais et factures ouvertes.',
            conformityRate,
            deliveryRate,
            openDisputes,
            resolvedDisputes,
            qualityDisputes,
            quantityDisputes,
            blockingDisputes,
            paymentBlockers,
            partialOrders,
            penalties,
        };
    }
    if (score >= 50) {
        return {
            score,
            label: 'Risque fournisseur',
            tone: 'red',
            recommendation: 'Commander avec validation achats et suivi rapproché.',
            conformityRate,
            deliveryRate,
            openDisputes,
            resolvedDisputes,
            qualityDisputes,
            quantityDisputes,
            blockingDisputes,
            paymentBlockers,
            partialOrders,
            penalties,
        };
    }
    return {
        score,
        label: 'Critique',
        tone: 'red',
        recommendation: 'Éviter tout nouvel engagement avant résolution des points bloquants.',
        conformityRate,
        deliveryRate,
        openDisputes,
        resolvedDisputes,
        qualityDisputes,
        quantityDisputes,
        blockingDisputes,
        paymentBlockers,
        partialOrders,
        penalties,
    };
};

const priorityLabel = (priority) => ({
    CRITICAL: 'Critique',
    URGENT: 'Urgent',
    TO_PLAN: 'À prévoir',
    COVERED: 'Couvert',
    NORMAL: 'Normal',
})[priority] || priority || 'À traiter';

const priorityTone = (priority) => ({
    CRITICAL: {
        card: 'bg-red-50 border-red-100',
        rail: 'bg-red-500',
        badge: 'bg-red-100 text-red-700',
    },
    URGENT: {
        card: 'bg-orange-50 border-orange-100',
        rail: 'bg-orange-500',
        badge: 'bg-orange-100 text-orange-700',
    },
    TO_PLAN: {
        card: 'bg-indigo-50 border-indigo-100',
        rail: 'bg-indigo-500',
        badge: 'bg-indigo-100 text-indigo-700',
    },
    COVERED: {
        card: 'bg-emerald-50 border-emerald-100',
        rail: 'bg-emerald-500',
        badge: 'bg-emerald-100 text-emerald-700',
    },
    NORMAL: {
        card: 'bg-slate-50 border-slate-200',
        rail: 'bg-slate-400',
        badge: 'bg-slate-100 text-slate-600',
    },
})[priority] || {
    card: 'bg-indigo-50 border-indigo-100',
    rail: 'bg-indigo-500',
    badge: 'bg-indigo-100 text-indigo-700',
};

const normalizePurchaseNeeds = (payload, variants, suppliers) => {
    const rawNeeds = Array.isArray(payload) ? payload : payload?.needs || [];
    const supplierByName = new Map(suppliers.map(s => [String(s.name || '').toUpperCase(), s]));
    return rawNeeds.map((need) => {
        const variant = variants.find(v => String(v.id) === String(need.variant_id));
        const reference = need.reference || variant?.reference || '';
        const parsedSupplier = reference.includes(':') ? reference.split(':')[0] : '';
        const supplier = need.supplier || variant?.product_supplier || parsedSupplier || UNKNOWN_SUPPLIER;
        const supplierRecord = supplierByName.get(String(supplier).toUpperCase());
        const priority = need.priority || (Number(need.current_stock || 0) <= 0 ? 'CRITICAL' : 'URGENT');
        const suggestedQuantity = Number(need.suggested_quantity ?? need.net_need_quantity ?? need.quantity_to_order ?? need.recommended_quantity ?? 0);
        const isCatalogDraft = (need.catalog_status || variant?.catalog_status || '').toUpperCase().includes('DRAFT');
        const isBlockedSupplier = supplierRecord?.supplier_status === 'BLOCKED';
        const hasSupplier = supplier && supplier !== UNKNOWN_SUPPLIER;
        const hasVariant = Boolean(need.variant_id || variant?.id);
        const canOrder = Boolean(need.is_orderable ?? need.can_order ?? true) && hasVariant && hasSupplier && !isCatalogDraft && !isBlockedSupplier && suggestedQuantity > 0;
        const blockedReason = !hasSupplier
            ? 'Fournisseur non renseigné'
            : !hasVariant
                ? 'Variante catalogue introuvable'
                : isCatalogDraft
                    ? 'Article brouillon à qualifier'
                    : isBlockedSupplier
                        ? 'Fournisseur bloqué'
                        : suggestedQuantity <= 0
                            ? 'Quantité suggérée invalide'
                            : '';
        return {
            ...need,
            variant_id: need.variant_id || variant?.id,
            product_id: need.product_id || variant?.product_id,
            reference,
            product_name: need.product_name || variant?.product_name || 'Article stock',
            product_reference_base: need.product_reference_base || variant?.product_reference_base || reference.split(':').pop() || reference,
            product_category: need.product_category ?? variant?.product_category ?? null,
            product_material_type: need.product_material_type || variant?.product_material_type || 'AUTRE',
            product_unit: need.product_unit || variant?.product_unit || 'u',
            product_type: need.product_type || variant?.product_type || 'stockable',
            product_available_in_pos: Boolean(need.product_available_in_pos ?? variant?.product_available_in_pos ?? false),
            product_image_url: need.product_image_url ?? variant?.product_image_url ?? null,
            product_technical_doc_url: need.product_technical_doc_url ?? variant?.product_technical_doc_url ?? null,
            product_compatible_series: need.product_compatible_series ?? variant?.product_compatible_series ?? null,
            catalog_status: need.catalog_status || variant?.catalog_status || 'ACTIVE',
            supplier,
            supplier_status: supplierRecord?.supplier_status || null,
            variant_reference: need.variant_reference || variant?.reference || reference,
            variant_supplier_reference: need.variant_supplier_reference ?? variant?.supplier_reference ?? null,
            variant_color: need.variant_color ?? variant?.color ?? null,
            variant_finish: need.variant_finish ?? variant?.finish ?? null,
            variant_length_per_unit: need.variant_length_per_unit ?? variant?.length_per_unit ?? null,
            variant_conditioning: need.variant_conditioning ?? variant?.conditioning ?? null,
            variant_units_per_package: need.variant_units_per_package ?? variant?.units_per_package ?? null,
            variant_quantity_in_stock: Number(need.variant_quantity_in_stock ?? variant?.quantity_in_stock ?? 0),
            variant_image_url: need.variant_image_url ?? variant?.image_url ?? null,
            variant_location: need.variant_location ?? variant?.location ?? null,
            current_stock: Number(need.current_stock ?? need.available_stock ?? need.available_quantity ?? variant?.quantity_in_stock ?? 0),
            physical_quantity: Number(need.physical_quantity ?? 0),
            exploitable_physical_quantity: Number(need.exploitable_physical_quantity ?? need.physical_quantity ?? 0),
            unclear_stock_quantity: Number(need.unclear_stock_quantity ?? 0),
            total_available_quantity: Number(need.total_available_quantity ?? need.available_quantity ?? 0),
            unclear_locations: need.unclear_locations || [],
            reserved_stock: Number(need.reserved_stock ?? need.reserved_quantity ?? 0),
            min_threshold: Number(need.min_threshold ?? need.threshold ?? variant?.min_threshold ?? 0),
            incoming_purchase_quantity: Number(need.incoming_purchase_quantity ?? 0),
            open_purchase_request_quantity: Number(need.open_purchase_request_quantity ?? 0),
            net_need_quantity: Number(need.net_need_quantity ?? suggestedQuantity),
            suggested_quantity: suggestedQuantity,
            priority,
            origin: need.origin || need.source || 'Seuil stock',
            reason: need.reason || 'Besoin calculé depuis stock disponible et seuil mini.',
            unit_price: Number(need.unit_price ?? need.cost_price ?? variant?.cost_price ?? 0),
            can_order: canOrder,
            blocked_reason: need.blocked_reason || blockedReason,
        };
    });
};

const groupNeedsBySupplier = (needs) => Object.values(needs.reduce((acc, need) => {
    const key = need.supplier || UNKNOWN_SUPPLIER;
    if (!acc[key]) {
        acc[key] = {
            supplier: key,
            needs: [],
            critical_count: 0,
            urgent_count: 0,
            total_quantity: 0,
            orderable_count: 0,
        };
    }
    acc[key].needs.push(need);
    acc[key].critical_count += need.priority === 'CRITICAL' ? 1 : 0;
    acc[key].urgent_count += need.priority === 'URGENT' ? 1 : 0;
    acc[key].total_quantity += Number(need.suggested_quantity || 0);
    acc[key].orderable_count += need.can_order ? 1 : 0;
    return acc;
}, {})).sort((a, b) => b.critical_count - a.critical_count || b.urgent_count - a.urgent_count || a.supplier.localeCompare(b.supplier));

const formatSupplierMoney = (amount, currency = 'EUR') => (
    amount === null || amount === undefined || amount === ''
        ? 'Non renseigné'
        : Number(amount || 0).toLocaleString('fr-FR', { style: 'currency', currency })
);

const buildPurchaseConditionAlerts = (supplier, totalAmount, expectedDate, lines = [], variants = []) => {
    if (!supplier) return [];
    const alerts = [];
    const currency = supplier.default_currency || 'EUR';
    const minimum = Number(supplier.minimum_order_amount || 0);
    const franco = Number(supplier.free_shipping_threshold || 0);
    const leadTime = Number(supplier.lead_time_days || 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (minimum > 0 && totalAmount > 0 && totalAmount < minimum) {
        alerts.push(`Minimum non atteint : ${formatSupplierMoney(totalAmount, currency)} / ${formatSupplierMoney(minimum, currency)}.`);
    }
    if (franco > 0 && totalAmount > 0 && totalAmount < franco) {
        alerts.push(`Franco non atteint : ${formatSupplierMoney(totalAmount, currency)} / ${formatSupplierMoney(franco, currency)}.`);
    }
    if (leadTime > 0 && expectedDate) {
        const requested = new Date(expectedDate);
        requested.setHours(0, 0, 0, 0);
        const requestedDays = Math.ceil((requested - today) / 86400000);
        if (requestedDays < leadTime) alerts.push(`Délai demandé J+${Math.max(requestedDays, 0)} sous le standard fournisseur ${leadTime} j.`);
    }
    if (supplier.price_valid_until) {
        const validUntil = new Date(supplier.price_valid_until);
        validUntil.setHours(0, 0, 0, 0);
        if (validUntil < today) alerts.push(`Tarif fournisseur expiré le ${validUntil.toLocaleDateString('fr-FR')}.`);
    }
    const selectedSupplierName = String(supplier.name || '').trim();
    const offCatalogLine = lines.find(line => {
        const variant = variants.find(v => String(v.id) === String(line.variant_id));
        return variant?.product_supplier && selectedSupplierName && variant.product_supplier !== selectedSupplierName;
    });
    if (offCatalogLine) alerts.push('Au moins une ligne utilise un fournisseur différent du fournisseur préféré article.');
    if (supplier.supplier_status === 'TO_QUALIFY') alerts.push('Fournisseur à qualifier : validation achats recommandée.');
    return alerts;
};

export default function PurchasesDashboard() {
    const [searchParams, setSearchParams] = useSearchParams();
    const requestedPurchaseMenu = searchParams.get('purchaseMenu') || 'dashboard';
    const [currentTab, setCurrentTabState] = useState(PURCHASE_MENU_TO_TAB[requestedPurchaseMenu] || 'dashboard'); // dashboard, orders, requests, suppliers, disputes, ai

    useEffect(() => {
        const nextTab = PURCHASE_MENU_TO_TAB[requestedPurchaseMenu] || 'dashboard';
        setCurrentTabState(prev => prev === nextTab ? prev : nextTab);
    }, [requestedPurchaseMenu]);

    const setCurrentTab = (tab) => {
        const nextTab = PURCHASE_MENU_TO_TAB[TAB_TO_PURCHASE_MENU[tab]] || tab || 'dashboard';
        setCurrentTabState(nextTab);
        const next = new URLSearchParams(searchParams);
        next.set('view', 'purchases');
        next.set('purchaseMenu', TAB_TO_PURCHASE_MENU[nextTab] || 'dashboard');
        setSearchParams(next, { replace: true });
    };

    // Orders state
    const [searchTerm, setSearchTerm] = useState("");
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [selectedPO, setSelectedPO] = useState(null);
    const [conversionRequest, setConversionRequest] = useState(null);
    const [conversionSaving, setConversionSaving] = useState(false);
    const [showReceiveModal, setShowReceiveModal] = useState(false);
    const [showSupplierInvoiceModal, setShowSupplierInvoiceModal] = useState(false);
    const [selectedSupplierInvoice, setSelectedSupplierInvoice] = useState(null);
    const [selectedSupplierDispute, setSelectedSupplierDispute] = useState(null);
    const [supplierPaymentTarget, setSupplierPaymentTarget] = useState(null);
    const [supplierPaymentForm, setSupplierPaymentForm] = useState({ amount: '', method: 'TRANSFER', reference: '', notes: '' });
    const [showDisputeModal, setShowDisputeModal] = useState(false);
    const [disputeForm, setDisputeForm] = useState({
        supplier: '',
        purchase_order_id: null,
        supplier_invoice_id: null,
        title: '',
        category: 'OTHER',
        severity: 'MEDIUM',
        description: '',
        expected_quantity: '',
        received_quantity: '',
        expected_unit_price: '',
        invoiced_unit_price: '',
        expected_action: 'INFO',
        due_date: '',
        blocks_receipt: false,
        blocks_payment: false,
        impact_summary: '',
    });

    // Suppliers state
    const [selectedSupplierId, setSelectedSupplierId] = useState(null);

    // Smart purchasing state

    // Suppliers state
    const [showSupplierModal, setShowSupplierModal] = useState(false);
    const emptySupplierForm = {
        name: '',
        contact_name: '',
        email: '',
        phone: '',
        address: '',
        country: 'France',
        tax_id: '',
        supplier_status: 'ACTIVE',
        supplier_category: 'ALUMINIUM',
        default_currency: 'EUR',
        incoterm: '',
        delivery_terms: '',
        website: '',
        payment_terms: '',
        lead_time_days: '',
        minimum_order_amount: '',
        free_shipping_threshold: '',
        default_discount_percent: '',
        price_valid_until: '',
        preferred_families: '',
        preferred_contact_method: 'email',
        notes: '',
    };
    const [newSupplier, setNewSupplier] = useState(emptySupplierForm);
    const [showNeedQualificationModal, setShowNeedQualificationModal] = useState(false);
    const [needQualificationSaving, setNeedQualificationSaving] = useState(false);
    const [needQualification, setNeedQualification] = useState(null);
    const [needQualificationForm, setNeedQualificationForm] = useState({
        mode: 'link',
        supplierName: '',
        unitPrice: '',
        supplierReference: '',
        minThreshold: '',
        notes: '',
    });

    // Create form
    const emptyPOForm = { supplier: '', expected_date: '', notes: '', global_discount_percent: 0, lines: [] };
    const [newPO, setNewPO] = useState(emptyPOForm);
    const [createMode, setCreateMode] = useState('order');

    // Receive form
    const [receiveTargetLoc, setReceiveTargetLoc] = useState('');
    const [receiveLines, setReceiveLines] = useState([]);
    const [receiveDeliveryNoteRef, setReceiveDeliveryNoteRef] = useState('');
    const [receiveComment, setReceiveComment] = useState('');
    const [supplierInvoiceRef, setSupplierInvoiceRef] = useState('');
    const [supplierInvoiceDueDate, setSupplierInvoiceDueDate] = useState('');
    const [supplierInvoiceNotes, setSupplierInvoiceNotes] = useState('');
    const [supplierInvoiceLines, setSupplierInvoiceLines] = useState([]);

    const queryClient = useQueryClient();
    const userPermissions = JSON.parse(localStorage.getItem('permissions') || '[]');
    const can = (permission) => userPermissions.includes('*') || userPermissions.includes(permission);
    const canCreatePurchaseOrder = can('purchases.order');
    const canCreatePurchaseRequest = can('purchases.request');
    const canApprovePurchaseRequest = can('purchases.approve');
    const canManageSupplierInvoices = can('purchases.invoice.manage');
    const canManageSupplierPayments = can('purchases.payments.manage');

    const { data: purchases = [] } = useQuery({
        queryKey: ['purchases'],
        queryFn: async () => {
            const res = await api.get('/v2/purchases/');
            return res.data;
        }
    });

    const { data: purchaseRequests = [], refetch: refetchPurchaseRequests } = useQuery({
        queryKey: ['purchase-requests'],
        queryFn: async () => {
            const res = await api.get('/v2/purchases/requests');
            return res.data;
        }
    });

    const { data: supplierDisputes = [] } = useQuery({
        queryKey: ['supplier-disputes'],
        queryFn: async () => {
            const res = await api.get('/v2/purchases/disputes');
            return res.data;
        }
    });

    const { data: purchaseDashboard = { summary: {}, actions: [] } } = useQuery({
        queryKey: ['purchase-dashboard'],
        queryFn: async () => {
            const res = await api.get('/v2/purchases/dashboard');
            return res.data;
        }
    });

    const { data: supplierOperations = { summary: {}, top_risks: [], recommendations: [] } } = useQuery({
        queryKey: ['supplier-operations-dashboard'],
        queryFn: async () => {
            const res = await api.get('/v2/suppliers/operations-dashboard');
            return res.data;
        }
    });

    const { data: suppliers = [] } = useQuery({
        queryKey: ['suppliers', 'v2'],
        queryFn: async () => {
            const res = await api.get('/v2/suppliers/');
            return res.data;
        }
    });

    const { data: variantsData = [] } = useQuery({
        queryKey: ['variants'],
        queryFn: async () => {
            const stockRes = await api.get('/v2/stock/products');
            const flatVariants = [];
            stockRes.data.forEach(p => {
                p.variants.forEach(v => {
                    flatVariants.push({
                        ...v,
                        product_name: p.name,
                        product_supplier: p.supplier,
                        product_reference_base: p.reference_base,
                        product_category: p.category,
                        product_material_type: p.material_type,
                        product_unit: p.unit,
                        product_type: p.product_type,
                        product_available_in_pos: p.available_in_pos,
                        product_image_url: p.image_url,
                        product_technical_doc_url: p.technical_doc_url,
                        product_compatible_series: p.compatible_series,
                        catalog_status: p.catalog_status,
                    });
                });
            });
            return flatVariants;
        }
    });

    const { data: locationsData = [] } = useQuery({
        queryKey: ['locations'],
        queryFn: async () => {
            const locRes = await api.get('/v2/stock/locations');
            return locRes.data.filter(l => l.usage === 'internal');
        }
    });

    const { data: aiRecommendations = { summary: {}, needs: [], groups: [] }, isLoading: loadingAi, refetch: refetchAiRecommendations } = useQuery({
        queryKey: ['purchase-needs'],
        queryFn: async () => {
            try {
                const res = await api.get('/v2/purchases/needs');
                return res.data;
            } catch (error) {
                const fallback = await api.get('/v2/purchases/ai-recommendations');
                return {
                    summary: {
                        needs_count: fallback.data.length,
                        critical_count: fallback.data.length,
                        urgent_count: 0,
                        to_plan_count: 0,
                        blocked_count: 0,
                        suppliers_count: 0,
                    },
                    needs: fallback.data.map(item => ({
                        ...item,
                        product_name: item.product_name,
                        supplier: null,
                        suggested_quantity: item.suggested_quantity,
                        priority: 'CRITICAL',
                        reason: item.reason,
                        is_orderable: true,
                    })),
                    groups: [],
                };
            }
        },
        enabled: currentTab === 'ai' || currentTab === 'dashboard'
    });

    const availableVariants = variantsData;
    const locations = locationsData;
    const getFullLocationName = (loc) => {
        if (!loc) return '';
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
    const getLocationQuality = (loc) => {
        if (!loc) return { role: 'Inconnu', exploitable: false, issues: ['emplacement absent'], fullName: '' };
        const normalizedName = String(loc.name || '').trim().toLowerCase();
        const firstWord = normalizedName.split(' ')[0];
        const compactSlot = /^[a-z]\d+$/i.test(normalizedName);
        const role = getLocationRole(loc);
        const issues = [];
        if (loc.usage !== 'internal' && loc.usage !== 'production') issues.push('lieu virtuel');
        if (!normalizedName) issues.push('nom absent');
        if (normalizedName && normalizedName.length < 3 && !compactSlot) issues.push('nom trop court');
        if (vagueLocationWords.includes(normalizedName) || vagueLocationWords.filter(word => word !== 'zone').includes(firstWord)) issues.push('nom trop vague');
        if (['Magasin', 'Zone parent'].includes(role)) issues.push('rack, casier ou zone atelier à préciser');
        return { role, exploitable: issues.length === 0 && ['Rack', 'Casier final', 'Zone atelier'].includes(role), issues, fullName: getFullLocationName(loc) };
    };
    const exploitableReceiptLocations = locations.filter(location => getLocationQuality(location).exploitable);
    const selectedSupplier = suppliers.find(s => s.name === newPO.supplier);
    const poGrossTotal = newPO.lines.reduce((sum, line) => {
        const qty = parseFloat(line.quantity || 0);
        const price = parseFloat(line.unit_price || 0);
        return sum + (Number.isFinite(qty) && Number.isFinite(price) ? qty * price : 0);
    }, 0);
    const poLineDiscountTotal = newPO.lines.reduce((sum, line) => {
        const qty = parseFloat(line.quantity || 0);
        const price = parseFloat(line.unit_price || 0);
        const discount = Math.max(0, Math.min(parseFloat(line.discount_percent || 0), 100));
        const gross = Number.isFinite(qty) && Number.isFinite(price) ? qty * price : 0;
        return sum + gross * (discount / 100);
    }, 0);
    const poAfterLineDiscount = poGrossTotal - poLineDiscountTotal;
    const poGlobalDiscountPercent = Math.max(0, Math.min(parseFloat(newPO.global_discount_percent || 0), 100));
    const poGlobalDiscountAmount = poAfterLineDiscount * (poGlobalDiscountPercent / 100);
    const poSubtotal = poAfterLineDiscount - poGlobalDiscountAmount;
    const validLines = newPO.lines.filter(line => line.variant_id && parseFloat(line.quantity || 0) > 0).length;
    const purchaseConditionAlerts = buildPurchaseConditionAlerts(selectedSupplier, poSubtotal, newPO.expected_date, newPO.lines, availableVariants);
    const purchaseNeeds = normalizePurchaseNeeds(aiRecommendations, availableVariants, suppliers);
    const filteredPurchaseNeeds = purchaseNeeds.filter(need => {
        const term = searchTerm.toLowerCase();
        return !term
            || need.product_name.toLowerCase().includes(term)
            || need.reference.toLowerCase().includes(term)
            || need.supplier.toLowerCase().includes(term)
            || need.reason.toLowerCase().includes(term);
    });
    const purchaseNeedGroups = groupNeedsBySupplier(filteredPurchaseNeeds);
    const purchaseNeedsSummary = {
        needs_count: purchaseNeeds.length,
        critical_count: purchaseNeeds.filter(need => need.priority === 'CRITICAL').length,
        urgent_count: purchaseNeeds.filter(need => need.priority === 'URGENT').length,
        blocked_count: purchaseNeeds.filter(need => !need.can_order).length,
        suppliers_count: groupNeedsBySupplier(purchaseNeeds).length,
        ...(Array.isArray(aiRecommendations) ? {} : aiRecommendations.summary || {}),
    };
    const suppliersByName = new Map(suppliers.map(s => [String(s.name || '').trim().toUpperCase(), s]));

    const openNeedQualification = (need) => {
        const parsedSupplier = String(need.reference || '').includes(':') ? String(need.reference).split(':')[0] : '';
        const proposedSupplier = [need.supplier, need.product_supplier, parsedSupplier]
            .find(value => value && value !== UNKNOWN_SUPPLIER && String(value).toUpperCase() !== 'AUTRE') || '';
        const supplierRecord = suppliersByName.get(String(proposedSupplier).trim().toUpperCase());
        setNeedQualification(need);
        setNeedQualificationForm({
            mode: supplierRecord ? 'link' : 'create',
            supplierName: supplierRecord?.name || proposedSupplier,
            unitPrice: Number(need.unit_price || 0) > 0 ? String(need.unit_price) : '',
            supplierReference: need.variant_supplier_reference || String(need.reference || '').split(':').pop() || '',
            minThreshold: Number(need.min_threshold || 0) > 0 ? String(need.min_threshold) : '',
            notes: '',
        });
        setShowNeedQualificationModal(true);
    };

    const buildProductQualificationPayload = (need, supplierName) => ({
        reference_base: need.product_reference_base || String(need.reference || '').split(':').pop() || need.product_name || 'ARTICLE',
        name: need.product_name || 'Article stock',
        category: need.product_category || null,
        material_type: need.product_material_type || need.product_category || 'AUTRE',
        unit: need.product_unit || 'u',
        supplier: supplierName,
        product_type: need.product_type || 'stockable',
        available_in_pos: Boolean(need.product_available_in_pos),
        image_url: need.product_image_url || null,
        technical_doc_url: need.product_technical_doc_url || null,
        compatible_series: need.product_compatible_series || null,
        catalog_status: need.catalog_status || 'ACTIVE',
    });

    const buildVariantQualificationPayload = (need) => ({
        reference: need.variant_reference || need.reference || '',
        color: need.variant_color || null,
        finish: need.variant_finish || null,
        length_per_unit: need.variant_length_per_unit === '' ? null : need.variant_length_per_unit,
        conditioning: need.variant_conditioning || null,
        units_per_package: need.variant_units_per_package === '' ? null : need.variant_units_per_package,
        supplier_reference: needQualificationForm.supplierReference.trim() || need.variant_supplier_reference || null,
        cost_price: needQualificationForm.unitPrice === '' ? (Number(need.unit_price || 0) > 0 ? Number(need.unit_price) : null) : Number(needQualificationForm.unitPrice),
        quantity_in_stock: Number(need.variant_quantity_in_stock ?? need.current_stock ?? 0),
        min_threshold: needQualificationForm.minThreshold === '' ? Number(need.min_threshold || 0) : Number(needQualificationForm.minThreshold),
        image_url: need.variant_image_url || null,
        location: need.variant_location || null,
    });

    const activateProductForPurchasing = async (need) => {
        const status = String(need.catalog_status || 'ACTIVE').toUpperCase();
        if (status === 'DRAFT') {
            await api.post(`/v2/stock/products/${need.product_id}/status`, {
                status: 'TO_QUALIFY',
                reason: 'Qualification fournisseur/prix depuis besoins achats.',
            });
            await api.post(`/v2/stock/products/${need.product_id}/status`, {
                status: 'ACTIVE',
                reason: 'Besoin achat qualifié et prêt à commander.',
            });
        } else if (status === 'TO_QUALIFY') {
            await api.post(`/v2/stock/products/${need.product_id}/status`, {
                status: 'ACTIVE',
                reason: 'Besoin achat qualifié et prêt à commander.',
            });
        }
    };

    const handleQualifyPurchaseNeed = async () => {
        const need = needQualification;
        const supplierName = needQualificationForm.supplierName.trim();
        if (!need?.product_id || !need?.variant_id) {
            alert("Impossible de qualifier : fiche produit ou variante introuvable.");
            return;
        }
        if (!supplierName) {
            alert("Renseignez un fournisseur pour rendre le besoin commandable.");
            return;
        }
        const existingSupplier = suppliersByName.get(supplierName.toUpperCase());
        setNeedQualificationSaving(true);
        try {
            if (needQualificationForm.mode === 'create' && !existingSupplier) {
                const supplierCategory = ['ALUMINIUM', 'PVC', 'QUINCAILLERIE', 'VITRAGE', 'TRANSPORT', 'SOUS_TRAITANCE', 'AUTRE'].includes(String(need.product_category || '').toUpperCase())
                    ? String(need.product_category).toUpperCase()
                    : 'AUTRE';
                await api.post('/v2/suppliers/', {
                    ...emptySupplierForm,
                    name: supplierName,
                    supplier_status: 'ACTIVE',
                    supplier_category: supplierCategory,
                    notes: needQualificationForm.notes.trim() || `Créé depuis qualification besoin achat ${need.reference}.`,
                });
            }
            await api.put(`/v2/stock/products/${need.product_id}`, buildProductQualificationPayload(need, supplierName));
            await api.put(`/v2/stock/variants/${need.variant_id}`, buildVariantQualificationPayload(need));
            await activateProductForPurchasing(need);
            queryClient.invalidateQueries(['suppliers', 'v2']);
            queryClient.invalidateQueries(['variants']);
            queryClient.invalidateQueries(['purchase-needs']);
            await refetchAiRecommendations();
            setShowNeedQualificationModal(false);
            setNeedQualification(null);
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors de la qualification du besoin achat.");
        } finally {
            setNeedQualificationSaving(false);
        }
    };

    const preparePOFromNeeds = (needs, supplierName = '') => {
        const targetSupplier = supplierName && supplierName !== UNKNOWN_SUPPLIER ? supplierName : (needs[0]?.supplier || '');
        const nextMode = canCreatePurchaseRequest ? 'request' : canCreatePurchaseOrder ? 'order' : 'request';
        setNewPO({
            ...emptyPOForm,
            supplier: targetSupplier === UNKNOWN_SUPPLIER ? '' : targetSupplier,
            notes: `${nextMode === 'order' ? 'Commande' : 'Demande'} préparée depuis les besoins achats réels (${needs.length} ligne(s)) : seuil bas, rupture, réservation ou commande client.`,
            lines: needs.map(need => ({
                variant_id: need.variant_id,
                quantity: need.suggested_quantity,
                unit_price: need.unit_price || 0,
                discount_percent: 0,
                need_priority: need.priority,
                need_reason: `${priorityLabel(need.priority)} · ${need.reason || 'Besoin achat calculé.'}`,
            })),
        });
        setCreateMode(nextMode);
        setCurrentTab(nextMode === 'order' ? 'orders' : 'requests');
        setSelectedPO(null);
        setShowCreateModal(true);
    };

    const openCreatePOForSupplier = (supplierName = '') => {
        setCreateMode(canCreatePurchaseRequest ? 'request' : 'order');
        setNewPO({
            ...emptyPOForm,
            supplier: supplierName,
            notes: supplierName ? `${canCreatePurchaseRequest ? 'Demande' : 'Commande'} fournisseur ${supplierName}` : '',
        });
        setCurrentTab(canCreatePurchaseRequest ? 'requests' : 'orders');
        setSelectedPO(null);
        setShowCreateModal(true);
    };

    const openDisputeModal = ({ supplier, purchaseOrderId = null, title = '' }) => {
        setDisputeForm({
            supplier: supplier || '',
            purchase_order_id: purchaseOrderId,
            supplier_invoice_id: null,
            title,
            category: 'OTHER',
            severity: 'MEDIUM',
            description: '',
            expected_quantity: '',
            received_quantity: '',
            expected_unit_price: '',
            invoiced_unit_price: '',
            expected_action: 'INFO',
            due_date: '',
            blocks_receipt: false,
            blocks_payment: false,
            impact_summary: '',
        });
        setShowDisputeModal(true);
    };

    const handleCreateDispute = async () => {
        if (!disputeForm.supplier || !disputeForm.title.trim()) return;
        try {
            await api.post('/v2/purchases/disputes', {
                ...disputeForm,
                title: disputeForm.title.trim(),
                description: disputeForm.description.trim() || null,
                expected_quantity: disputeForm.expected_quantity === '' ? null : Number(disputeForm.expected_quantity),
                received_quantity: disputeForm.received_quantity === '' ? null : Number(disputeForm.received_quantity),
                expected_unit_price: disputeForm.expected_unit_price === '' ? null : Number(disputeForm.expected_unit_price),
                invoiced_unit_price: disputeForm.invoiced_unit_price === '' ? null : Number(disputeForm.invoiced_unit_price),
                due_date: disputeForm.due_date || null,
                impact_summary: disputeForm.impact_summary.trim() || null,
            });
            setShowDisputeModal(false);
            queryClient.invalidateQueries(['supplier-disputes']);
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            if (selectedPO?.id) await openPODetails(selectedPO.id);
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors de la création du litige fournisseur.");
        }
    };

    const handleStartDispute = async (disputeId) => {
        try {
            await api.post(`/v2/purchases/disputes/${disputeId}/start`);
            queryClient.invalidateQueries(['supplier-disputes']);
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            if (selectedPO?.id) await openPODetails(selectedPO.id);
            return true;
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors de la prise en charge du litige.");
            return false;
        }
    };

    const handleResolveDispute = async (disputeId) => {
        const resolution = window.prompt("Compte rendu de résolution du litige :");
        if (!resolution || !resolution.trim()) return;
        try {
            await api.post(`/v2/purchases/disputes/${disputeId}/resolve`, { resolution_notes: resolution.trim() });
            queryClient.invalidateQueries(['supplier-disputes']);
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            if (selectedPO?.id) await openPODetails(selectedPO.id);
            return true;
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors de la résolution du litige.");
            return false;
        }
    };

    const handleDownloadPOPDF = async (po) => {
        if (!po?.id) return;
        await downloadFileWithFeedback(`/v2/purchases/${po.id}/pdf`, `bon-fournisseur-${po.reference}.pdf`);
    };

    const handleRemindSupplier = async (poId) => {
        try {
            const note = window.prompt("Message de relance fournisseur :", "");
            const res = await api.post(`/v2/purchases/${poId}/remind`, {
                channel: 'email',
                message: note && note.trim() ? note.trim() : null,
                include_pdf: true,
                send_email: true,
            });
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            if (selectedPO?.id === poId) await openPODetails(poId);
            const status = res.data?.status;
            if (status === 'SENT') {
                alert("Relance fournisseur envoyée avec le bon fournisseur en pièce jointe.");
            } else if (status === 'SKIPPED') {
                alert("Relance préparée mais non envoyée : SMTP non configuré.");
            } else if (status === 'FAILED') {
                alert(res.data?.reminder?.error_message || "Relance non envoyée.");
            } else {
                alert("Relance fournisseur enregistrée.");
            }
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors de la relance fournisseur.");
        }
    };

    const handleCreateSupplier = async () => {
        try {
            const payload = {
                ...newSupplier,
                lead_time_days: newSupplier.lead_time_days === '' ? null : parseInt(newSupplier.lead_time_days, 10),
                minimum_order_amount: newSupplier.minimum_order_amount === '' ? null : Number(newSupplier.minimum_order_amount),
                free_shipping_threshold: newSupplier.free_shipping_threshold === '' ? null : Number(newSupplier.free_shipping_threshold),
                default_discount_percent: newSupplier.default_discount_percent === '' ? 0 : Number(newSupplier.default_discount_percent),
                price_valid_until: newSupplier.price_valid_until || null,
                preferred_families: newSupplier.preferred_families.trim() || null,
            };
            await api.post('/v2/suppliers/', payload);
            setShowSupplierModal(false);
            setNewSupplier(emptySupplierForm);
            queryClient.invalidateQueries(['suppliers', 'v2']);
        } catch (err) {
            console.error(err);
            alert("Erreur lors de la création du fournisseur.");
        }
    };

    const handleCreatePO = async () => {
        try {
            const lines = newPO.lines
                .filter(l => l.variant_id && parseFloat(l.quantity || 0) > 0)
                .map(l => ({
                variant_id: l.variant_id,
                quantity: parseFloat(l.quantity),
                unit_price: parseFloat(l.unit_price),
                discount_percent: Math.max(0, Math.min(parseFloat(l.discount_percent || 0), 100)),
                need_priority: l.need_priority || null,
                need_reason: l.need_reason || null,
            }));
            const endpoint = createMode === 'request' ? '/v2/purchases/requests' : '/v2/purchases/';
            await api.post(endpoint, {
                ...newPO,
                sensitivity_reason: createMode === 'request' ? 'Demande à valider avant engagement fournisseur' : undefined,
                lines
            });
            setShowCreateModal(false);
            setNewPO(emptyPOForm);
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-requests']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            if (createMode === 'request') {
                setCurrentTab('requests');
            }
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || `Erreur lors de la création ${createMode === 'request' ? 'de la demande' : 'de la commande'}.`);
        }
    };

    const handleApprovePurchaseRequest = async (requestId) => {
        try {
            await api.post(`/v2/purchases/requests/${requestId}/approve`);
            queryClient.invalidateQueries(['purchase-requests']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            await refetchPurchaseRequests();
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors de la validation de la demande.");
        }
    };

    const handleRejectPurchaseRequest = async (requestId) => {
        const reason = window.prompt("Motif du refus achat :");
        if (!reason || !reason.trim()) return;
        try {
            await api.post(`/v2/purchases/requests/${requestId}/reject`, { reason: reason.trim() });
            queryClient.invalidateQueries(['purchase-requests']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            await refetchPurchaseRequests();
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors du refus de la demande.");
        }
    };

    const openPurchaseRequestConversion = (request) => {
        setConversionRequest(request);
    };

    const handleConvertPurchaseRequest = async (requestId) => {
        setConversionSaving(true);
        try {
            const res = await api.post(`/v2/purchases/requests/${requestId}/convert`);
            queryClient.invalidateQueries(['purchase-requests']);
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            await refetchPurchaseRequests();
            setConversionRequest(null);
            if (res.data?.purchase_order?.id) {
                await openPODetails(res.data.purchase_order.id);
                setCurrentTab('orders');
            }
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors de la conversion en bon fournisseur.");
        } finally {
            setConversionSaving(false);
        }
    };

    const handleReceivePO = async () => {
        if (!receiveTargetLoc) {
            alert("Veuillez sélectionner un emplacement de destination.");
            return;
        }
        if (!receiveTargetQuality?.exploitable) {
            alert("Choisissez un rack, casier ou emplacement atelier exploitable avant de réceptionner.");
            return;
        }
        const lines = receiveLines
            .map(line => ({ line_id: line.line_id, quantity: parseFloat(line.quantity || 0) }))
            .filter(line => line.quantity > 0);
        if (lines.length === 0) {
            alert("Veuillez saisir au moins une quantité à réceptionner.");
            return;
        }
        try {
            await api.post(`/v2/purchases/${selectedPO.id}/receive`, {
                target_location_id: parseInt(receiveTargetLoc),
                delivery_note_reference: receiveDeliveryNoteRef.trim() || null,
                notes: receiveComment.trim() || null,
                lines
            });
            setShowReceiveModal(false);
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            await openPODetails(selectedPO.id);
            alert(`Réception effectuée : ${receiveQuantityTotal.toLocaleString('fr-FR')} unité(s) rangée(s) dans ${receiveTargetQuality.fullName}.`);
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors de la réception.");
        }
    };

    const openPODetails = async (po_id) => {
        try {
            const res = await api.get(`/v2/purchases/${po_id}`);
            setSelectedPO(res.data);
            return res.data;
        } catch (err) {
            console.error(err);
            return null;
        }
    };

    const openSupplierInvoiceDetail = async (invoice, purchaseOrder = selectedPO) => {
        if (!invoice) return;
        let po = purchaseOrder;
        if ((!po || po.id !== invoice.purchase_order_id) && invoice.purchase_order_id) {
            po = await openPODetails(invoice.purchase_order_id);
        }
        const fullInvoice = po?.supplier_invoices?.find(item => item.id === (invoice.id || invoice.invoice_id)) || invoice;
        setSelectedSupplierInvoice({ invoice: fullInvoice, purchaseOrder: po });
    };

    const openSupplierDisputeDetail = async (dispute, purchaseOrder = selectedPO) => {
        if (!dispute) return;
        let po = purchaseOrder;
        if ((!po || po.id !== dispute.purchase_order_id) && dispute.purchase_order_id) {
            po = await openPODetails(dispute.purchase_order_id);
        }
        const fullDispute = po?.disputes?.find(item => item.id === dispute.id) || dispute;
        const linkedInvoice = po?.supplier_invoices?.find(invoice => invoice.id === fullDispute.supplier_invoice_id) || null;
        setSelectedSupplierDispute({ dispute: fullDispute, purchaseOrder: po, invoice: linkedInvoice });
    };

    const addLineToPO = () => {
        setNewPO({ ...newPO, lines: [...newPO.lines, { variant_id: '', quantity: 1, unit_price: 0, discount_percent: 0 }] });
    };

    const updateLine = (index, field, value) => {
        const newLines = [...newPO.lines];
        newLines[index][field] = value;
        if (field === 'variant_id') {
            const variant = availableVariants.find(v => String(v.id) === String(value));
            if (variant && (!newLines[index].unit_price || parseFloat(newLines[index].unit_price) === 0)) {
                newLines[index].unit_price = variant.cost_price || 0;
            }
        }
        setNewPO({ ...newPO, lines: newLines });
    };

    const removeLine = (index) => {
        const newLines = [...newPO.lines];
        newLines.splice(index, 1);
        setNewPO({ ...newPO, lines: newLines });
    };

    const openReceiveModal = () => {
        const lines = (selectedPO?.lines || [])
            .map(line => {
                const remaining = Math.max((line.quantity || 0) - (line.quantity_received || 0), 0);
                return {
                    line_id: line.id,
                    product_name: line.product_name,
                    variant_ref: line.variant_ref,
                    ordered: line.quantity || 0,
                    received: line.quantity_received || 0,
                    remaining,
                    quantity: remaining,
                };
            })
            .filter(line => line.remaining > 0);
        setReceiveTargetLoc('');
        setReceiveDeliveryNoteRef('');
        setReceiveComment('');
        setReceiveLines(lines);
        setShowReceiveModal(true);
    };

    const updateReceiveLine = (lineId, value) => {
        setReceiveLines(lines => lines.map(line => (
            line.line_id === lineId
                ? { ...line, quantity: Math.min(Math.max(parseFloat(value || 0), 0), line.remaining) }
                : line
        )));
    };

    const receiveQuantityTotal = receiveLines.reduce((sum, line) => sum + (parseFloat(line.quantity || 0) || 0), 0);
    const receiveTargetLocation = locations.find(location => String(location.id) === String(receiveTargetLoc));
    const receiveTargetQuality = receiveTargetLocation ? getLocationQuality(receiveTargetLocation) : null;
    const receiveActiveLines = receiveLines.filter(line => parseFloat(line.quantity || 0) > 0);
    const receiveBlocked = !receiveTargetLoc || !receiveTargetQuality?.exploitable || receiveQuantityTotal <= 0;

    const openSupplierInvoiceModal = () => {
        if (!canManageSupplierInvoices) return;
        const lines = (selectedPO?.lines || [])
            .map(line => ({
                line_id: line.id,
                product_name: line.product_name,
                variant_ref: line.variant_ref,
                received: line.quantity_received || 0,
                invoiced: line.quantity_invoiced || 0,
                invoiceable: line.quantity_invoiceable || 0,
                ordered_unit_price: Number(line.unit_price || 0),
                invoiced_unit_price: Number(line.unit_price || 0),
                discount_percent: Number(line.discount_percent || 0),
                quantity: line.quantity_invoiceable || 0,
            }))
            .filter(line => line.invoiceable > 0);
        setSupplierInvoiceRef('');
        setSupplierInvoiceDueDate('');
        setSupplierInvoiceNotes('');
        setSupplierInvoiceLines(lines);
        setShowSupplierInvoiceModal(true);
    };

    const updateSupplierInvoiceLine = (lineId, value) => {
        setSupplierInvoiceLines(lines => lines.map(line => (
            line.line_id === lineId
                ? { ...line, quantity: Math.min(Math.max(parseFloat(value || 0), 0), line.invoiceable) }
                : line
        )));
    };
    const updateSupplierInvoiceLinePrice = (lineId, value) => {
        setSupplierInvoiceLines(lines => lines.map(line => (
            line.line_id === lineId
                ? { ...line, invoiced_unit_price: Math.max(parseFloat(value || 0), 0) }
                : line
        )));
    };

    const supplierInvoiceQuantityTotal = supplierInvoiceLines.reduce((sum, line) => sum + (parseFloat(line.quantity || 0) || 0), 0);
    const supplierInvoiceAmountTotal = supplierInvoiceLines.reduce((sum, line) => {
        const qty = parseFloat(line.quantity || 0) || 0;
        const price = parseFloat(line.invoiced_unit_price || 0) || 0;
        const discount = Math.max(0, Math.min(parseFloat(line.discount_percent || 0) || 0, 100));
        return sum + qty * price * (1 - discount / 100);
    }, 0);
    const supplierInvoicePriceWarnings = supplierInvoiceLines.filter(line => {
        const qty = parseFloat(line.quantity || 0) || 0;
        const expected = Number(line.ordered_unit_price || 0);
        const actual = Number(line.invoiced_unit_price || 0);
        return qty > 0 && Math.abs(actual - expected) > 0.01;
    });
    const supplierInvoiceReady = supplierInvoiceQuantityTotal > 0 && supplierInvoicePriceWarnings.length === 0;

    const openSupplierInvoicePriceDispute = (line) => {
        setShowSupplierInvoiceModal(false);
        setDisputeForm({
            supplier: selectedPO?.supplier || '',
            purchase_order_id: selectedPO?.id || null,
            supplier_invoice_id: null,
            title: `Écart prix facture ${line.variant_ref}`,
            category: 'PRICE',
            severity: 'HIGH',
            description: `Prix attendu ${Number(line.ordered_unit_price || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}, prix facturé ${Number(line.invoiced_unit_price || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}.`,
            expected_quantity: '',
            received_quantity: '',
            expected_unit_price: Number(line.ordered_unit_price || 0),
            invoiced_unit_price: Number(line.invoiced_unit_price || 0),
            expected_action: 'PRICE_CORRECTION',
            due_date: '',
            blocks_receipt: false,
            blocks_payment: true,
            impact_summary: 'Paiement suspendu jusqu’à correction du prix fournisseur.',
        });
        setShowDisputeModal(true);
    };

    const handleCreateSupplierInvoice = async () => {
        const lines = supplierInvoiceLines
            .map(line => ({
                purchase_order_line_id: line.line_id,
                quantity: parseFloat(line.quantity || 0),
                unit_price: Number(line.invoiced_unit_price || 0)
            }))
            .filter(line => line.quantity > 0);
        if (lines.length === 0) {
            alert("Veuillez saisir au moins une quantité facturée.");
            return;
        }
        if (supplierInvoicePriceWarnings.length > 0) {
            alert("Écart prix détecté : ouvrez un litige prix ou corrigez le prix facturé avant rapprochement.");
            return;
        }
        try {
            const res = await api.post(`/v2/purchases/${selectedPO.id}/supplier-invoices`, {
                supplier_reference: supplierInvoiceRef,
                due_date: supplierInvoiceDueDate || null,
                notes: supplierInvoiceNotes,
                lines,
            });
            setShowSupplierInvoiceModal(false);
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            await openPODetails(selectedPO.id);
            alert("Facture fournisseur rapprochée avec les réceptions. Vous pouvez maintenant la payer si aucun litige ne bloque.");
            if (res.data && canManageSupplierPayments) {
                openSupplierPaymentModal(res.data);
            }
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors du rapprochement facture fournisseur.");
        }
    };

    const openSupplierPaymentModal = (invoice) => {
        if (!canManageSupplierPayments) return;
        const remaining = Number(invoice.remaining_amount ?? Math.max(Number(invoice.total_amount || 0) - Number(invoice.paid_amount || 0), 0));
        setSupplierPaymentTarget(invoice);
        setSupplierPaymentForm({
            amount: remaining ? remaining.toFixed(2) : '',
            method: 'TRANSFER',
            reference: '',
            notes: '',
        });
    };

    const handlePaySupplierInvoice = async () => {
        if (!supplierPaymentTarget) return;
        const amount = Number(supplierPaymentForm.amount || 0);
        if (amount <= 0) return alert("Montant de paiement invalide.");
        try {
            await api.post(`/v2/purchases/supplier-invoices/${supplierPaymentTarget.id}/pay`, {
                amount,
                method: supplierPaymentForm.method,
                reference: supplierPaymentForm.reference.trim() || null,
                notes: supplierPaymentForm.notes.trim() || null,
            });
            setSupplierPaymentTarget(null);
            setSelectedSupplierInvoice(null);
            queryClient.invalidateQueries(['purchases']);
            queryClient.invalidateQueries(['purchase-dashboard']);
            if (selectedPO?.id) await openPODetails(selectedPO.id);
            alert("Paiement fournisseur enregistré.");
        } catch (err) {
            console.error(err);
            alert(err.response?.data?.detail || "Erreur lors du paiement fournisseur.");
        }
    };


    const filteredPurchases = purchases.filter(p =>
        p.reference.toLowerCase().includes(searchTerm.toLowerCase()) ||
        p.supplier.toLowerCase().includes(searchTerm.toLowerCase())
    );
    const conversionLines = conversionRequest?.lines || [];
    const conversionWarnings = conversionRequest ? [
        !conversionRequest.supplier && 'Fournisseur manquant.',
        conversionLines.length === 0 && 'Aucune ligne à convertir.',
        conversionLines.some(line => !line.variant_id) && 'Certaines lignes ne sont pas liées à une variante stock.',
        conversionLines.some(line => Number(line.quantity || 0) <= 0) && 'Certaines quantités sont nulles ou invalides.',
        conversionLines.some(line => Number(line.unit_price || 0) <= 0) && 'Prix fournisseur à zéro : à compléter sur le bon avant envoi.',
    ].filter(Boolean) : [];
    const conversionTotalQuantity = conversionLines.reduce((sum, line) => sum + Number(line.quantity || 0), 0);
    const conversionTotalAmount = conversionLines.reduce((sum, line) => sum + Number(line.line_total || 0), 0);
    const conversionCanProceed = conversionRequest?.status === 'APPROVED'
        && Boolean(conversionRequest?.supplier)
        && conversionLines.length > 0
        && conversionLines.every(line => Number(line.quantity || 0) > 0);
    const showContextRail = false;

    return (
        <div className="w-full h-[calc(100vh-80px)] font-sans flex overflow-hidden bg-white border-y border-slate-200/80 animate-fade-in relative">

            {/* LEFT RAIL : CONTEXTUAL LIST */}
            {showContextRail && (
            <div className="w-[360px] bg-white border-r border-slate-200 flex flex-col items-stretch h-full shadow-xl z-20 relative">
                <div className="p-5 border-b border-slate-200 flex flex-col gap-4 relative z-10 bg-white">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">
                            {currentTab === 'orders' ? 'Commandes' : 'Fournisseurs'}
                        </p>
                        <h3 className="font-black text-slate-900 flex items-center gap-3 tracking-tight text-lg mt-1">
                            <ShoppingCart className="text-blue-600 w-5 h-5"/>
                            {currentTab === 'orders' ? 'Commandes fournisseur' : 'Fournisseurs'}
                        </h3>
                    </div>

                    <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                        <input
                            type="text"
                            placeholder={currentTab === 'orders' ? "Rechercher Bon de Commande..." : "Rechercher Fournisseur..."}
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                            className="w-full bg-slate-50 border border-slate-200 rounded-xl py-2.5 pl-10 pr-4 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                        />
                    </div>
                    {currentTab === 'orders' && (
                        <button onClick={() => openCreatePOForSupplier()} className="w-full py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-black shadow-md flex justify-center items-center gap-2 transition-all hover:-translate-y-0.5">
                            <Plus className="w-5 h-5"/> {canCreatePurchaseOrder ? 'Créer Commande' : 'Créer Demande'}
                        </button>
                    )}
                    {currentTab === 'suppliers' && (
                        <button onClick={() => setShowSupplierModal(true)} className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-black shadow-md flex justify-center items-center gap-2 transition-all hover:-translate-y-0.5">
                            <Plus className="w-5 h-5"/> Nv. Fournisseur
                        </button>
                    )}
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                    {currentTab === 'orders' && (
                        <>
                            {filteredPurchases.map(po => (
                                <div
                                    key={po.id}
                                    onClick={() => openPODetails(po.id)}
                                    className={`p-4 rounded-xl cursor-pointer border-2 transition-all ${selectedPO?.id === po.id ? 'bg-blue-50 border-blue-500 shadow-md' : 'bg-white border-slate-100 hover:border-slate-300 shadow-sm'}`}
                                >
                                    <div className="flex justify-between items-start mb-2">
                                        <span className="font-black text-slate-900">{po.reference}</span>
                                        <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-md ${getStatusColor(po.status)}`}>{po.status}</span>
                                    </div>
                                    <div className="flex justify-between items-center text-sm">
                                        <span className="font-bold text-slate-600">{po.supplier}</span>
                                        <span className="font-black text-slate-800">{po.total_amount.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</span>
                                    </div>
                                    <div className="text-xs text-slate-400 mt-2 font-medium flex items-center gap-1">
                                        <FileText className="w-3 h-3"/> {po.lines_count} Lignes
                                    </div>
                                    {(po.contract_alerts || []).some(alert => ['WARNING', 'BLOCKING'].includes(alert.severity)) && (
                                        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-black text-amber-800 flex items-center gap-2">
                                            <AlertTriangle className="w-3.5 h-3.5" />
                                            Conditions fournisseur à vérifier
                                        </div>
                                    )}
                                </div>
                            ))}
                            {filteredPurchases.length === 0 && (
                                <div className="text-center py-10 text-slate-400 font-bold">Aucune commande trouvée.</div>
                            )}
                        </>
                    )}
                    {currentTab === 'suppliers' && (
                        <>
                            {suppliers.filter(s => s.name.toLowerCase().includes(searchTerm.toLowerCase())).map(sup => (
                                <div
                                    key={sup.id}
                                    onClick={() => setSelectedSupplierId(sup.id)}
                                    className={`p-4 rounded-xl cursor-pointer border-2 transition-all ${selectedSupplierId === sup.id ? 'bg-emerald-50 border-emerald-500 shadow-md' : 'bg-white border-slate-100 hover:border-slate-300 shadow-sm'}`}
                                >
                                    <h4 className="font-black text-slate-800 text-lg flex items-center gap-2"><Truck className="w-4 h-4 text-emerald-500"/> {sup.name}</h4>
                                    <div className="mt-3 space-y-1">
                                        {sup.contact_name && <p className="text-xs text-slate-500 flex items-center gap-2"><Users className="w-3.5 h-3.5"/> {sup.contact_name}</p>}
                                        {sup.phone && <p className="text-xs text-slate-500 flex items-center gap-2"><Phone className="w-3.5 h-3.5"/> {sup.phone}</p>}
                                        {sup.email && <p className="text-xs text-slate-500 flex items-center gap-2"><Mail className="w-3.5 h-3.5"/> {sup.email}</p>}
                                    </div>
                                </div>
                            ))}
                            {suppliers.length === 0 && (
                                <div className="text-center py-10 text-slate-400 font-bold">Aucun fournisseur trouvé.</div>
                            )}
                        </>
                    )}
                </div>
            </div>
            )}

            {/* MAIN AREA : PO DETAILS */}
            <div className="flex-1 flex flex-col bg-slate-50 relative overflow-y-auto">
                {currentTab === 'dashboard' ? (
                    <PurchaseDashboardOverview
                        dashboard={purchaseDashboard}
                        supplierOperations={supplierOperations}
                        setCurrentTab={setCurrentTab}
                        setSelectedSupplierId={setSelectedSupplierId}
                        openPODetails={openPODetails}
                        openSupplierInvoiceDetail={openSupplierInvoiceDetail}
                        openSupplierDisputeDetail={openSupplierDisputeDetail}
                        handleRemindSupplier={handleRemindSupplier}
                        disputes={supplierDisputes}
                        purchaseNeedsSummary={purchaseNeedsSummary}
                    />
                ) : currentTab === 'requests' ? (
                        <PurchaseRequestsView
                            requests={purchaseRequests}
                            canApprove={canApprovePurchaseRequest}
                            canOrder={canCreatePurchaseOrder}
                            onApprove={handleApprovePurchaseRequest}
                            onReject={handleRejectPurchaseRequest}
                            onConvert={openPurchaseRequestConversion}
                        />
                ) : currentTab === 'disputes' ? (
                    <SupplierDisputesBoard
                        disputes={supplierDisputes}
                        purchases={purchases}
                        openSupplierDisputeDetail={openSupplierDisputeDetail}
                        openDisputeModal={openDisputeModal}
                        onStartDispute={handleStartDispute}
                        onResolveDispute={handleResolveDispute}
                    />
                ) : currentTab === 'ai' ? (
                    <SmartPurchasingView
                        needs={filteredPurchaseNeeds}
                        groups={purchaseNeedGroups}
                        summary={purchaseNeedsSummary}
                        loading={loadingAi}
                        refetch={refetchAiRecommendations}
                        preparePOFromNeeds={preparePOFromNeeds}
                        openNeedQualification={openNeedQualification}
                        canCreatePurchaseOrder={canCreatePurchaseOrder}
                    />
                ) : currentTab === 'suppliers' ? (
                    selectedSupplierId ? (
                        <SupplierProfile
                            sup={suppliers.find(s => s.id === selectedSupplierId)}
                            purchases={purchases}
                            disputes={supplierDisputes}
                            openPODetails={openPODetails}
                            setCurrentTab={setCurrentTab}
                            openCreatePOForSupplier={openCreatePOForSupplier}
                            openDisputeModal={openDisputeModal}
                            openSupplierDisputeDetail={openSupplierDisputeDetail}
                            onStartDispute={handleStartDispute}
                            onResolveDispute={handleResolveDispute}
                        />
                    ) : (
                        <div className="p-8 w-full">
                            <div className="bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden">
                                <div className="px-8 py-6 border-b border-slate-100 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-5">
                                    <div>
                                        <p className="text-[10px] font-black uppercase tracking-widest text-emerald-500">Référentiel fournisseurs</p>
                                        <h2 className="text-3xl font-black text-slate-950 flex items-center gap-3 mt-1">
                                            <Truck className="w-7 h-7 text-emerald-600" /> Fournisseurs
                                        </h2>
                                        <p className="text-sm font-bold text-slate-500 mt-1">Sélectionner un fournisseur pour ouvrir sa fiche, ses commandes et ses litiges.</p>
                                    </div>
                                    <button onClick={() => setShowSupplierModal(true)} className="px-5 py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-black shadow-lg flex items-center justify-center gap-2">
                                        <Plus className="w-5 h-5"/> Nouveau fournisseur
                                    </button>
                                </div>
                                <div className="p-8 space-y-5">
                                    <div className="relative max-w-2xl">
                                        <Search className="w-5 h-5 text-slate-400 absolute left-4 top-4" />
                                        <input
                                            type="text"
                                            placeholder="Rechercher fournisseur, contact, email..."
                                            value={searchTerm}
                                            onChange={e => setSearchTerm(e.target.value)}
                                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl py-4 pl-12 pr-4 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-emerald-500"
                                        />
                                    </div>
                                    <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                                        {suppliers.filter(s => s.name.toLowerCase().includes(searchTerm.toLowerCase())).map(sup => (
                                            <button
                                                key={sup.id}
                                                onClick={() => setSelectedSupplierId(sup.id)}
                                                className="text-left p-5 rounded-2xl border border-slate-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/40 shadow-sm transition-all"
                                            >
                                                <h4 className="font-black text-slate-900 text-xl flex items-center gap-2">
                                                    <Truck className="w-5 h-5 text-emerald-500"/> {sup.name}
                                                </h4>
                                                <div className="mt-4 space-y-2">
                                                    {sup.contact_name && <p className="text-sm font-bold text-slate-500 flex items-center gap-2"><Users className="w-4 h-4"/> {sup.contact_name}</p>}
                                                    {sup.phone && <p className="text-sm font-bold text-slate-500 flex items-center gap-2"><Phone className="w-4 h-4"/> {sup.phone}</p>}
                                                    {sup.email && <p className="text-sm font-bold text-slate-500 flex items-center gap-2"><Mail className="w-4 h-4"/> {sup.email}</p>}
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                    {suppliers.length === 0 && (
                                        <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-slate-50 py-20 text-center text-slate-400 font-black">
                                            Aucun fournisseur trouvé.
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )
                ) : selectedPO ? (
                    <div className="p-8 w-full">
                        <div className="bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden">
                            <div className="px-8 py-6 border-b border-slate-100 bg-slate-900 text-white flex justify-between items-start relative overflow-hidden">
                                <div className="absolute top-0 right-0 w-48 h-48 bg-blue-500/20 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2"></div>
                                <div className="relative z-10">
                                    <div className="flex items-center gap-3 mb-2">
                                        <h2 className="text-3xl font-black tracking-tight">{selectedPO.reference}</h2>
                                        <span className={`text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-md ${getStatusColor(selectedPO.status)} border border-white/20`}>{selectedPO.status}</span>
                                    </div>
                                    <p className="text-lg font-medium text-slate-300">Fournisseur : <span className="font-bold text-white">{selectedPO.supplier}</span></p>
                                </div>
                                <div className="relative z-10 text-right flex flex-col justify-end items-end gap-2">
                                    <span className="text-sm font-bold text-slate-400">Total Commande</span>
                                    <span className="text-4xl font-black tracking-tight text-emerald-400">{selectedPO.total_amount.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</span>
                                    <span className={`text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-md ${selectedPO.supplier_invoice_status === 'FULL' ? 'bg-emerald-100 text-emerald-700' : selectedPO.supplier_invoice_status === 'PARTIAL' ? 'bg-orange-100 text-orange-700' : 'bg-slate-100 text-slate-600'}`}>
                                        Facture fournisseur {selectedPO.supplier_invoice_status === 'FULL' ? 'rapprochée' : selectedPO.supplier_invoice_status === 'PARTIAL' ? 'partielle' : 'à rapprocher'}
                                    </span>
                                    <span className="text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-md bg-blue-100 text-blue-700">
                                        {selectedPO.next_action || 'Contrôle achat'}
                                    </span>
                                    <div className="mt-2 flex flex-wrap justify-end gap-2">
                                        <button
                                            onClick={() => handleDownloadPOPDF(selectedPO)}
                                            className="px-3 py-2 rounded-xl bg-white/10 border border-white/15 text-white hover:bg-white/20 text-xs font-black flex items-center gap-2"
                                        >
                                            <FileText className="w-4 h-4" /> PDF bon
                                        </button>
                                        {Number(selectedPO.quantity_remaining || 0) > 0 && (
                                            <button
                                                onClick={() => handleRemindSupplier(selectedPO.id)}
                                                className="px-3 py-2 rounded-xl bg-amber-400/15 border border-amber-200/20 text-amber-100 hover:bg-amber-400/25 text-xs font-black"
                                            >
                                                Envoyer relance
                                            </button>
                                        )}
                                    </div>
                                    <button
                                        onClick={() => openDisputeModal({ supplier: selectedPO.supplier, purchaseOrderId: selectedPO.id, title: `Litige ${selectedPO.reference}` })}
                                        className="mt-2 px-3 py-2 rounded-xl bg-red-500/15 border border-red-300/20 text-red-100 hover:bg-red-500/25 text-xs font-black"
                                    >
                                        Déclarer litige
                                    </button>
                                </div>
                            </div>

                            <div className="p-8">
                                <div className="grid grid-cols-2 xl:grid-cols-5 gap-4 mb-8">
                                    <div className="rounded-2xl bg-blue-50 border border-blue-100 p-4">
                                        <p className="text-[10px] font-black text-blue-400 uppercase tracking-widest">Commandé</p>
                                        <p className="text-2xl font-black text-blue-700">{Number(selectedPO.quantity_ordered ?? (selectedPO.lines || []).reduce((sum, line) => sum + Number(line.quantity || 0), 0)).toLocaleString('fr-FR')}</p>
                                    </div>
                                    <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-4">
                                        <p className="text-[10px] font-black text-emerald-500 uppercase tracking-widest">Réceptionné</p>
                                        <p className="text-2xl font-black text-emerald-700">{Number(selectedPO.quantity_received || 0).toLocaleString('fr-FR')}</p>
                                    </div>
                                    <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4">
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Reste à recevoir</p>
                                        <p className="text-2xl font-black text-slate-800">{Number(selectedPO.quantity_remaining || 0).toLocaleString('fr-FR')}</p>
                                    </div>
                                    <div className="rounded-2xl bg-orange-50 border border-orange-100 p-4">
                                        <p className="text-[10px] font-black text-orange-500 uppercase tracking-widest">Facturé fournisseur</p>
                                        <p className="text-2xl font-black text-orange-700">{Number(selectedPO.quantity_invoiced || 0).toLocaleString('fr-FR')}</p>
                                    </div>
                                    <div className="rounded-2xl bg-amber-50 border border-amber-100 p-4">
                                        <p className="text-[10px] font-black text-amber-500 uppercase tracking-widest">À rapprocher</p>
                                        <p className="text-2xl font-black text-amber-700">{Number(selectedPO.quantity_invoiceable || 0).toLocaleString('fr-FR')}</p>
                                    </div>
                                </div>

                                <h4 className="font-black text-sm text-slate-400 uppercase tracking-widest mb-4">Lignes de Commande</h4>
                                <table className="w-full text-left border-collapse">
                                    <thead className="bg-slate-50 border-b border-slate-200">
                                        <tr>
                                            <th className="py-3 px-4 text-[10px] font-black text-slate-500 uppercase tracking-widest">Produit</th>
                                            <th className="py-3 px-4 text-[10px] font-black text-slate-500 uppercase tracking-widest text-right">Prix Unitaire</th>
                                            <th className="py-3 px-4 text-[10px] font-black text-slate-500 uppercase tracking-widest text-center">Commandé</th>
                                            <th className="py-3 px-4 text-[10px] font-black text-slate-500 uppercase tracking-widest text-center">Reçu</th>
                                            <th className="py-3 px-4 text-[10px] font-black text-slate-500 uppercase tracking-widest text-center">Reste</th>
                                            <th className="py-3 px-4 text-[10px] font-black text-slate-500 uppercase tracking-widest text-center">Facturé</th>
                                            <th className="py-3 px-4 text-[10px] font-black text-slate-500 uppercase tracking-widest text-right">Total Ligne</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                            {selectedPO.lines && selectedPO.lines.map((line, idx) => (
                                            <tr key={idx} className="hover:bg-slate-50 transition-colors">
                                                <td className="py-4 px-4">
                                                    <span className="font-bold text-slate-800 block text-sm">{line.product_name}</span>
                                                    <span className="text-[10px] font-black text-slate-400 uppercase">{line.variant_ref}</span>
                                                </td>
                                                <td className="py-4 px-4 text-right font-mono text-sm">
                                                    {line.unit_price} €
                                                    {(line.discount_percent || 0) > 0 && <div className="text-[10px] text-emerald-600 font-black">-{line.discount_percent}%</div>}
                                                </td>
                                                <td className="py-4 px-4 text-center font-black text-blue-600 text-lg">{line.quantity}</td>
                                                <td className="py-4 px-4 text-center font-black text-emerald-600 text-lg">{line.quantity_received}</td>
                                                <td className="py-4 px-4 text-center font-black text-slate-700 text-lg">{line.quantity_remaining || 0}</td>
                                                <td className="py-4 px-4 text-center">
                                                    <span className={`inline-flex px-2.5 py-1 rounded-lg text-sm font-black ${line.quantity_invoiced >= line.quantity_received && line.quantity_received > 0 ? 'bg-emerald-50 text-emerald-700' : line.quantity_invoiced > 0 ? 'bg-orange-50 text-orange-700' : 'bg-slate-50 text-slate-500'}`}>
                                                        {line.quantity_invoiced || 0}
                                                    </span>
                                                </td>
                                                <td className="py-4 px-4 text-right font-black text-slate-800 text-sm">{(line.line_total ?? line.quantity * line.unit_price).toLocaleString('fr-FR', {style:'currency', currency:'EUR'})}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>

                                <div className="mt-8 rounded-2xl border border-blue-100 bg-blue-50 p-5">
                                    <div className="flex items-center justify-between mb-4">
                                        <div>
                                            <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">Relances fournisseur</p>
                                            <h4 className="font-black text-blue-950">Historique email et suivi d'envoi</h4>
                                        </div>
                                        {Number(selectedPO.quantity_remaining || 0) > 0 && (
                                            <button onClick={() => handleRemindSupplier(selectedPO.id)} className="px-4 py-3 rounded-xl bg-blue-600 text-white font-black text-sm hover:bg-blue-500">
                                                Envoyer une relance
                                            </button>
                                        )}
                                    </div>
                                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                                        {(selectedPO.supplier_reminders || []).map(reminder => (
                                            <div key={reminder.id} className="rounded-xl bg-white border border-blue-100 p-4">
                                                <div className="flex items-start justify-between gap-3">
                                                    <div>
                                                        <p className="font-black text-slate-900">{reminder.subject || 'Relance fournisseur'}</p>
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                                                            {reminder.recipient || 'Sans destinataire'} · {new Date(reminder.created_at).toLocaleString('fr-FR')}
                                                        </p>
                                                    </div>
                                                    <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg ${
                                                        reminder.status === 'SENT' ? 'bg-emerald-100 text-emerald-700'
                                                            : reminder.status === 'FAILED' ? 'bg-red-100 text-red-700'
                                                                : reminder.status === 'SKIPPED' ? 'bg-amber-100 text-amber-700'
                                                                    : 'bg-slate-100 text-slate-600'
                                                    }`}>
                                                        {reminder.status}
                                                    </span>
                                                </div>
                                                {reminder.error_message && (
                                                    <p className="mt-2 text-xs font-bold text-red-600">{reminder.error_message}</p>
                                                )}
                                                <p className="mt-3 text-xs font-medium text-slate-600 line-clamp-3 whitespace-pre-line">{reminder.message}</p>
                                            </div>
                                        ))}
                                        {(selectedPO.supplier_reminders || []).length === 0 && (
                                            <div className="rounded-xl bg-white border border-blue-100 p-4 text-sm font-bold text-blue-400">
                                                Aucune relance fournisseur enregistrée pour ce bon.
                                            </div>
                                        )}
                                    </div>
                                </div>

                                <div className="mt-8 grid grid-cols-1 xl:grid-cols-[1fr_280px_280px] gap-4">
                                    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
                                        <div className="flex items-center justify-between mb-4">
                                            <div>
                                                <h4 className="font-black text-slate-900">Factures fournisseur rapprochées</h4>
                                                <p className="text-xs font-bold text-slate-500">Contrôle : une facture ne peut pas dépasser les quantités réceptionnées.</p>
                                            </div>
                                            <span className="text-xs font-black text-slate-400">{selectedPO.supplier_invoices?.length || 0} facture(s)</span>
                                        </div>
                                        <div className="space-y-2">
                                            {(selectedPO.supplier_invoices || []).map(invoice => (
                                                <div key={invoice.id} className="bg-white border border-slate-200 rounded-xl p-3 flex items-center justify-between">
                                                    <button onClick={() => openSupplierInvoiceDetail(invoice, selectedPO)} className="text-left">
                                                        <p className="font-black text-slate-900">{invoice.supplier_reference || invoice.reference}</p>
                                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{invoice.reference} · {new Date(invoice.issue_date).toLocaleDateString('fr-FR')}</p>
                                                        <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest mt-1">
                                                            Payé {Number(invoice.paid_amount || 0).toLocaleString('fr-FR', {style:'currency', currency:'EUR'})}
                                                            {' '}· Reste {Number(invoice.remaining_amount || 0).toLocaleString('fr-FR', {style:'currency', currency:'EUR'})}
                                                        </p>
                                                    </button>
                                                    <div className="text-right">
                                                        <p className="font-black text-slate-900">{Number(invoice.total_amount || 0).toLocaleString('fr-FR', {style:'currency', currency:'EUR'})}</p>
                                                        <p className="text-[10px] font-black text-orange-600 uppercase tracking-widest">{invoice.status}</p>
                                                        <button onClick={() => openSupplierInvoiceDetail(invoice, selectedPO)} className="mt-2 mr-2 px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-[10px] font-black uppercase tracking-widest hover:bg-slate-200">
                                                            Fiche
                                                        </button>
                                                        {canManageSupplierPayments && Number(invoice.remaining_amount || 0) > 0 && (
                                                            <button onClick={() => openSupplierPaymentModal(invoice)} className="mt-2 px-3 py-1.5 rounded-lg bg-emerald-100 text-emerald-700 text-[10px] font-black uppercase tracking-widest hover:bg-emerald-200">
                                                                Payer
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            ))}
                                            {(selectedPO.supplier_invoices || []).length === 0 && (
                                                <div className="text-sm font-bold text-slate-400">Aucune facture fournisseur rapprochée pour ce bon.</div>
                                            )}
                                        </div>
                                    </div>
                                    <div className="rounded-2xl border border-orange-100 bg-orange-50 p-5">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-orange-500 mb-2">Reste facturable</p>
                                        <p className="text-3xl font-black text-orange-700">{Math.max(Number(selectedPO.quantity_received || 0) - Number(selectedPO.quantity_invoiced || 0), 0).toLocaleString('fr-FR')}</p>
                                        <button onClick={openSupplierInvoiceModal} disabled={!canManageSupplierInvoices || Math.max(Number(selectedPO.quantity_received || 0) - Number(selectedPO.quantity_invoiced || 0), 0) <= 0} className="mt-4 w-full px-4 py-3 rounded-xl bg-orange-600 disabled:bg-slate-300 text-white font-black hover:bg-orange-500">
                                            Rapprocher facture
                                        </button>
                                    </div>
                                    <div className="rounded-2xl border border-red-100 bg-red-50 p-5">
                                        <div className="flex items-start justify-between gap-3 mb-3">
                                            <div>
                                                <p className="text-[10px] font-black uppercase tracking-widest text-red-500">Litiges</p>
                                                <h4 className="font-black text-red-950">Écarts fournisseur</h4>
                                            </div>
                                            <button onClick={() => openDisputeModal({ supplier: selectedPO.supplier, purchaseOrderId: selectedPO.id, title: `Litige ${selectedPO.reference}` })} className="text-xs font-black text-red-700 bg-white border border-red-100 px-3 py-2 rounded-xl">
                                                Ajouter
                                            </button>
                                        </div>
                                        <div className="space-y-2">
                                            {(selectedPO.disputes || []).length > 0 ? selectedPO.disputes.map(dispute => (
                                                <div key={dispute.id} className="rounded-xl bg-white border border-red-100 p-3">
                                                    <div className="flex items-start justify-between gap-3">
                                                        <button onClick={() => openSupplierDisputeDetail(dispute, selectedPO)} className="text-left">
                                                            <p className="font-black text-sm text-red-950">{dispute.title}</p>
                                                            <p className="text-[10px] font-black uppercase tracking-widest text-red-500">{dispute.reference} · {dispute.category} · {dispute.severity} · {dispute.status}</p>
                                                        </button>
                                                        <div className="flex flex-wrap gap-1 justify-end">
                                                            {dispute.blocks_receipt && <span className="text-[9px] font-black uppercase tracking-widest bg-red-100 text-red-700 px-2 py-1 rounded-md">bloque réception</span>}
                                                            {dispute.blocks_payment && <span className="text-[9px] font-black uppercase tracking-widest bg-orange-100 text-orange-700 px-2 py-1 rounded-md">bloque facture</span>}
                                                        </div>
                                                    </div>
                                                    {dispute.impact_summary && <p className="mt-2 text-xs font-bold text-red-700">{dispute.impact_summary}</p>}
                                                    {(dispute.expected_quantity !== null || dispute.received_quantity !== null || dispute.expected_unit_price !== null || dispute.invoiced_unit_price !== null) && (
                                                        <div className="mt-3 grid grid-cols-2 gap-2 text-[10px] font-black uppercase tracking-widest text-slate-500">
                                                            {dispute.expected_quantity !== null && <span>Attendu: {Number(dispute.expected_quantity).toLocaleString('fr-FR')}</span>}
                                                            {dispute.received_quantity !== null && <span>Reçu: {Number(dispute.received_quantity).toLocaleString('fr-FR')}</span>}
                                                            {dispute.expected_unit_price !== null && <span>Prix attendu: {Number(dispute.expected_unit_price).toLocaleString('fr-FR', {style:'currency', currency:'EUR'})}</span>}
                                                            {dispute.invoiced_unit_price !== null && <span>Prix facturé: {Number(dispute.invoiced_unit_price).toLocaleString('fr-FR', {style:'currency', currency:'EUR'})}</span>}
                                                        </div>
                                                    )}
                                                    {dispute.expected_action && <p className="mt-2 text-[10px] font-black uppercase tracking-widest text-slate-500">Action attendue: {dispute.expected_action}</p>}
                                                    {dispute.status !== 'RESOLVED' && (
                                                        <div className="mt-3 flex flex-wrap gap-2">
                                                            <button onClick={() => openSupplierDisputeDetail(dispute, selectedPO)} className="text-[10px] font-black text-slate-700 bg-slate-100 px-2 py-1 rounded-lg">
                                                                Fiche
                                                            </button>
                                                            {dispute.status === 'OPEN' && (
                                                                <button onClick={() => handleStartDispute(dispute.id)} className="text-[10px] font-black text-blue-700 bg-blue-100 px-2 py-1 rounded-lg">
                                                                    Prendre en charge
                                                                </button>
                                                            )}
                                                            <button onClick={() => handleResolveDispute(dispute.id)} className="text-[10px] font-black text-emerald-700 bg-emerald-100 px-2 py-1 rounded-lg">
                                                                Résoudre
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            )) : (
                                                <p className="text-sm font-bold text-red-400">Aucun litige sur ce bon.</p>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {(selectedPO.status === 'DRAFT' || selectedPO.status === 'SENT' || selectedPO.status === 'PARTIAL') && (
                                    <div className="mt-8 flex justify-end">
                                        <button onClick={openReceiveModal} className="px-6 py-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl shadow-lg shadow-emerald-500/30 transition-all font-black flex items-center gap-2">
                                            <PackageOpen className="w-5 h-5"/> Réceptionner les Articles
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                ) : (
                    currentTab === 'orders' ? (
                        <div className="p-8 w-full">
                            <div className="bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden">
                                <div className="px-8 py-6 border-b border-slate-100 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-5">
                                    <div>
                                        <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">Commandes fournisseurs</p>
                                        <h2 className="text-3xl font-black text-slate-950 flex items-center gap-3 mt-1">
                                            <ShoppingCart className="w-7 h-7 text-blue-600" /> Commandes fournisseur
                                        </h2>
                                        <p className="text-sm font-bold text-slate-500 mt-1">Suivre les bons, réceptions, factures rapprochées et litiges fournisseur.</p>
                                    </div>
                                    <button onClick={() => openCreatePOForSupplier()} className="px-5 py-4 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white font-black shadow-lg flex items-center justify-center gap-2">
                                        <Plus className="w-5 h-5"/> {canCreatePurchaseOrder ? 'Créer commande' : 'Créer demande'}
                                    </button>
                                </div>
                                <div className="p-8 space-y-5">
                                    <div className="relative max-w-2xl">
                                        <Search className="w-5 h-5 text-slate-400 absolute left-4 top-4" />
                                        <input
                                            type="text"
                                            placeholder="Rechercher bon de commande, fournisseur..."
                                            value={searchTerm}
                                            onChange={e => setSearchTerm(e.target.value)}
                                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl py-4 pl-12 pr-4 text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                    </div>
                                    <div className="grid grid-cols-1 xl:grid-cols-2 2xl:grid-cols-3 gap-4">
                                        {filteredPurchases.map(po => (
                                            <button
                                                key={po.id}
                                                onClick={() => openPODetails(po.id)}
                                                className="text-left p-5 rounded-2xl border border-slate-200 bg-white hover:border-blue-300 hover:bg-blue-50/40 shadow-sm transition-all"
                                            >
                                                <div className="flex justify-between items-start gap-3">
                                                    <div>
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Bon fournisseur</p>
                                                        <h4 className="font-black text-slate-950 text-xl mt-1">{po.reference}</h4>
                                                    </div>
                                                    <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-md ${getStatusColor(po.status)}`}>{po.status}</span>
                                                </div>
                                                <div className="mt-5 grid grid-cols-2 gap-3">
                                                    <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Fournisseur</p>
                                                        <p className="font-black text-slate-900 mt-1 truncate">{po.supplier}</p>
                                                    </div>
                                                    <div className="rounded-xl bg-blue-50 border border-blue-100 p-3">
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-blue-400">Montant</p>
                                                        <p className="font-black text-blue-700 mt-1">{po.total_amount.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</p>
                                                    </div>
                                                </div>
                                                <p className="text-xs text-slate-400 mt-4 font-black uppercase tracking-widest flex items-center gap-1">
                                                    <FileText className="w-3 h-3"/> {po.lines_count} ligne(s)
                                                </p>
                                                {(po.contract_alerts || []).some(alert => ['WARNING', 'BLOCKING'].includes(alert.severity)) && (
                                                    <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-black text-amber-800 flex items-center gap-2">
                                                        <AlertTriangle className="w-3.5 h-3.5" />
                                                        Conditions fournisseur à vérifier
                                                    </div>
                                                )}
                                            </button>
                                        ))}
                                    </div>
                                    {filteredPurchases.length === 0 && (
                                        <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-slate-50 py-20 text-center text-slate-400 font-black">
                                            Aucune commande trouvée.
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="flex-1 flex flex-col items-center justify-center text-slate-400">
                            <ShoppingCart className="w-24 h-24 text-slate-200 mb-6" />
                            <h2 className="text-2xl font-black text-slate-500">Aucune commande sélectionnée</h2>
                            <p className="font-medium mt-2">Sélectionnez un bon de commande pour voir les détails.</p>
                        </div>
                    )
                )}
            </div>

            {/* PURCHASE REQUEST CONVERSION CONTROL */}
            {conversionRequest && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full border border-slate-100 max-h-[92vh] flex flex-col overflow-hidden">
                        <div className="px-8 py-6 bg-blue-950 text-white flex flex-wrap items-start justify-between gap-4">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-[0.24em] text-blue-200">Commande fournisseur assistée</p>
                                <h3 className="mt-1 text-3xl font-black">Contrôler avant création du bon fournisseur</h3>
                                <p className="mt-2 text-sm font-bold text-blue-100">
                                    La demande validée sera convertie sans ressaisie : fournisseur, lignes, quantités, notes et traçabilité.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setConversionRequest(null)}
                                className="rounded-full bg-white/10 p-2 text-blue-100 hover:bg-white/20"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="overflow-y-auto p-8 space-y-5">
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Demande</p>
                                    <p className="mt-1 text-lg font-black text-slate-950">{conversionRequest.reference}</p>
                                </div>
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Fournisseur</p>
                                    <p className="mt-1 text-lg font-black text-slate-950">{conversionRequest.supplier || 'Manquant'}</p>
                                </div>
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Lignes</p>
                                    <p className="mt-1 text-lg font-black text-slate-950">{conversionLines.length}</p>
                                </div>
                                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Quantité totale</p>
                                    <p className="mt-1 text-lg font-black text-slate-950">{conversionTotalQuantity.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}</p>
                                </div>
                            </div>

                            <div className={`rounded-2xl border p-4 ${conversionCanProceed ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800'}`}>
                                <div className="flex items-start gap-3">
                                    {conversionCanProceed ? <CheckCircle className="mt-0.5 h-5 w-5" /> : <AlertTriangle className="mt-0.5 h-5 w-5" />}
                                    <div>
                                        <p className="font-black">
                                            {conversionCanProceed ? 'Conversion autorisée' : 'Conversion à corriger avant engagement'}
                                        </p>
                                        <p className="mt-1 text-sm font-bold opacity-80">
                                            {conversionCanProceed
                                                ? 'Le bon fournisseur peut être créé. Les prix à zéro restent signalés pour contrôle avant envoi.'
                                                : 'Le fournisseur, les lignes et les quantités doivent être valides avant création du bon.'}
                                        </p>
                                    </div>
                                </div>
                            </div>

                            {conversionWarnings.length > 0 && (
                                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-amber-700">Points à vérifier</p>
                                    <ul className="mt-2 space-y-1 text-sm font-bold text-amber-800">
                                        {conversionWarnings.map(warning => (
                                            <li key={warning}>• {warning}</li>
                                        ))}
                                    </ul>
                                </div>
                            )}

                            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                                <div className="grid grid-cols-[1fr_90px_110px_120px] gap-3 border-b border-slate-100 bg-slate-50 px-4 py-3 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                    <span>Article</span>
                                    <span className="text-right">Qté</span>
                                    <span className="text-right">Prix unit.</span>
                                    <span className="text-right">Total</span>
                                </div>
                                <div className="divide-y divide-slate-100">
                                    {conversionLines.map(line => (
                                        <div key={line.id} className="grid grid-cols-[1fr_90px_110px_120px] gap-3 px-4 py-3 items-center">
                                            <div className="min-w-0">
                                                <p className="truncate font-black text-slate-900">{line.product_name || 'Article'}</p>
                                                <p className="mt-1 text-[10px] font-mono font-black uppercase text-slate-400">{line.variant_ref || `Variante #${line.variant_id}`}</p>
                                                {line.need_reason && <p className="mt-1 text-xs font-bold text-slate-500">{line.need_reason}</p>}
                                            </div>
                                            <p className={`text-right font-black ${Number(line.quantity || 0) <= 0 ? 'text-red-600' : 'text-slate-900'}`}>
                                                {Number(line.quantity || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}
                                            </p>
                                            <p className={`text-right font-black ${Number(line.unit_price || 0) <= 0 ? 'text-amber-600' : 'text-slate-900'}`}>
                                                {Number(line.unit_price || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}
                                            </p>
                                            <p className="text-right font-black text-slate-900">
                                                {Number(line.line_total || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}
                                            </p>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Traçabilité</p>
                                <p className="mt-1 text-sm font-bold text-slate-600">
                                    Le bon fournisseur reprendra les lignes de {conversionRequest.reference}. La demande passera en statut converti et conservera le lien vers le bon créé.
                                </p>
                                <p className="mt-2 text-sm font-black text-slate-900">
                                    Total estimé actuel : {conversionTotalAmount.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}
                                </p>
                            </div>
                        </div>

                        <div className="px-8 py-5 bg-white border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                            <button
                                type="button"
                                onClick={() => setConversionRequest(null)}
                                className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 font-black hover:bg-slate-50"
                            >
                                Annuler
                            </button>
                            <button
                                type="button"
                                onClick={() => handleConvertPurchaseRequest(conversionRequest.id)}
                                disabled={!canCreatePurchaseOrder || !conversionCanProceed || conversionSaving}
                                className="px-8 py-4 rounded-xl bg-blue-600 text-white font-black shadow-lg hover:bg-blue-500 disabled:bg-slate-300 disabled:cursor-not-allowed"
                            >
                                {conversionSaving ? 'Création du bon...' : 'Créer le bon fournisseur'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* CREATE MODAL */}
            {showCreateModal && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-6xl w-full border border-slate-100 max-h-[92vh] flex flex-col overflow-hidden">
                        <div className="px-8 py-6 bg-slate-900 text-white flex justify-between items-start">
                            <div>
                                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-300/20 text-blue-200 text-[10px] font-black uppercase tracking-widest mb-3">
                                    <Plus className="w-3.5 h-3.5" /> {createMode === 'request' ? 'Demande achat' : 'Achat fournisseur'}
                                </div>
                                <h3 className="font-black text-3xl">{createMode === 'request' ? "Nouvelle demande d'achat" : 'Nouveau bon de commande'}</h3>
                                <p className="text-sm font-medium text-slate-300 mt-1">
                                    {createMode === 'request'
                                        ? "La demande devra être validée avant création du bon fournisseur."
                                        : "Sélection fournisseur, articles, prix et conditions avant validation."}
                                </p>
                            </div>
                            <button onClick={()=>setShowCreateModal(false)} className="text-slate-300 hover:bg-white/10 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="flex-1 overflow-y-auto bg-slate-50">
                            <div className="grid grid-cols-1 xl:grid-cols-[1.45fr_0.75fr] gap-6 p-8">
                                <div className="space-y-6">
                                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            <div>
                                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Fournisseur</label>
                                                <select value={newPO.supplier} onChange={e=>setNewPO({...newPO, supplier: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-blue-500">
                                                    <option value="">Choisir un fournisseur</option>
                                                    {suppliers.map(s => (
                                                        <option key={s.id} value={s.name}>{s.name}</option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div>
                                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Livraison prévue</label>
                                                <input type="date" value={newPO.expected_date} onChange={e=>setNewPO({...newPO, expected_date: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-blue-500"/>
                                            </div>
                                        </div>
                                        {selectedSupplier && (
                                            <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
                                                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Contact</p>
                                                    <p className="font-black text-slate-800 truncate">{selectedSupplier.contact_name || selectedSupplier.email || 'Non renseigné'}</p>
                                                </div>
                                                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Délai moyen</p>
                                                    <p className="font-black text-slate-800">{selectedSupplier.lead_time_days ? `${selectedSupplier.lead_time_days} jours` : 'Non renseigné'}</p>
                                                </div>
                                                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Paiement</p>
                                                    <p className="font-black text-slate-800 truncate">{selectedSupplier.payment_terms || 'Non renseigné'}</p>
                                                </div>
                                                <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-3">
                                                    <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">Minimum</p>
                                                    <p className="font-black text-emerald-900">{formatSupplierMoney(selectedSupplier.minimum_order_amount, selectedSupplier.default_currency || 'EUR')}</p>
                                                </div>
                                                <div className="rounded-xl bg-blue-50 border border-blue-100 p-3">
                                                    <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest">Franco</p>
                                                    <p className="font-black text-blue-900">{formatSupplierMoney(selectedSupplier.free_shipping_threshold, selectedSupplier.default_currency || 'EUR')}</p>
                                                </div>
                                                <div className="rounded-xl bg-indigo-50 border border-indigo-100 p-3">
                                                    <p className="text-[10px] font-black text-indigo-600 uppercase tracking-widest">Tarif valable</p>
                                                    <p className="font-black text-indigo-900">{selectedSupplier.price_valid_until ? new Date(selectedSupplier.price_valid_until).toLocaleDateString('fr-FR') : 'Non renseigné'}</p>
                                                </div>
                                            </div>
                                        )}
                                        {purchaseConditionAlerts.length > 0 && (
                                            <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                                                <h5 className="font-black text-amber-900 flex items-center gap-2">
                                                    <AlertTriangle className="w-4 h-4" /> Commande hors conditions à vérifier
                                                </h5>
                                                <ul className="mt-2 space-y-1 text-sm font-bold text-amber-800 list-disc pl-5">
                                                    {purchaseConditionAlerts.map((alert, index) => <li key={index}>{alert}</li>)}
                                                </ul>
                                            </div>
                                        )}
                                    </div>

                                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                                        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                                            <div>
                                                <h4 className="font-black text-slate-900">Articles commandés</h4>
                                                <p className="text-xs font-medium text-slate-500">{validLines}/{newPO.lines.length} ligne(s) prêtes</p>
                                            </div>
                                            <button type="button" onClick={addLineToPO} className="text-sm bg-blue-600 text-white px-4 py-2 rounded-xl font-black hover:bg-blue-500 flex items-center gap-2 shadow-sm">
                                                <Plus className="w-4 h-4"/> Ajouter une ligne
                                            </button>
                                        </div>
                                        <div className="p-4 space-y-3">
                                            {newPO.lines.map((line, idx) => {
                                                const variant = availableVariants.find(v => String(v.id) === String(line.variant_id));
                                                const quantity = parseFloat(line.quantity || 0) || 0;
                                                const unitPrice = parseFloat(line.unit_price || 0) || 0;
                                                const lineDiscount = Math.max(0, Math.min(parseFloat(line.discount_percent || 0), 100));
                                                const grossLineTotal = quantity * unitPrice;
                                                const lineTotal = grossLineTotal * (1 - lineDiscount / 100);
                                                return (
                                                    <div key={idx} className="grid grid-cols-[1fr_90px_120px_96px_128px_40px] gap-3 items-center bg-slate-50 p-3 rounded-xl border border-slate-200">
                                                        <div>
                                                            <select value={line.variant_id} onChange={e=>updateLine(idx, 'variant_id', e.target.value)} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                                                                <option value="">Sélectionner un article du catalogue</option>
                                                                {availableVariants.map(v => (
                                                                    <option key={v.id} value={v.id}>{v.product_name} - {v.reference}</option>
                                                                ))}
                                                            </select>
                                                            {variant && (
                                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mt-1">
                                                                    {variant.reference} · stock actuel {variant.quantity_in_stock ?? 0}
                                                                </p>
                                                            )}
                                                        </div>
                                                        <div>
                                                            <label className="block text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Qté</label>
                                                            <input type="number" min="0" placeholder="Qté" value={line.quantity} onChange={e=>updateLine(idx, 'quantity', e.target.value)} className="w-full bg-white border border-slate-200 rounded-xl p-3 text-center font-black text-blue-600 outline-none focus:ring-2 focus:ring-blue-500"/>
                                                        </div>
                                                        <div>
                                                            <label className="block text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Prix négocié</label>
                                                            <input type="number" min="0" step="0.01" placeholder="Prix U." value={line.unit_price} onChange={e=>updateLine(idx, 'unit_price', e.target.value)} className="w-full bg-white border border-slate-200 rounded-xl p-3 text-center font-mono font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"/>
                                                        </div>
                                                        <div>
                                                            <label className="block text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Remise %</label>
                                                            <input type="number" min="0" max="100" step="0.1" value={line.discount_percent || 0} onChange={e=>updateLine(idx, 'discount_percent', e.target.value)} className="w-full bg-white border border-slate-200 rounded-xl p-3 text-center font-black text-emerald-600 outline-none focus:ring-2 focus:ring-emerald-500"/>
                                                        </div>
                                                        <div className="text-right pr-2">
                                                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Net ligne</p>
                                                            {lineDiscount > 0 && <p className="text-[10px] text-slate-400 line-through">{grossLineTotal.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</p>}
                                                            <p className="font-black text-slate-900">{lineTotal.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</p>
                                                        </div>
                                                        <button onClick={() => removeLine(idx)} className="p-2 text-red-400 hover:bg-red-50 rounded-lg"><X className="w-4 h-4"/></button>
                                                    </div>
                                                );
                                            })}
                                            {newPO.lines.length === 0 && (
                                                <button onClick={addLineToPO} className="w-full border-2 border-dashed border-slate-200 rounded-2xl py-10 text-slate-400 hover:text-blue-600 hover:border-blue-200 hover:bg-blue-50 font-black">
                                                    Ajouter le premier article
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Notes internes / conditions</label>
                                        <textarea value={newPO.notes} onChange={e=>setNewPO({...newPO, notes: e.target.value})} className="w-full min-h-[90px] bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-blue-500 resize-none" placeholder="Référence fournisseur, urgence, consigne de livraison, conditions négociées..."/>
                                    </div>
                                </div>

                                <aside className="space-y-4">
                                    <div className="bg-slate-900 text-white rounded-2xl p-6 shadow-xl">
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Net commande HT</p>
                                        <p className="text-4xl font-black">{poSubtotal.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</p>
                                        <div className="mt-5">
                                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Remise globale %</label>
                                            <input
                                                type="number"
                                                min="0"
                                                max="100"
                                                step="0.1"
                                                value={newPO.global_discount_percent}
                                                onChange={e=>setNewPO({...newPO, global_discount_percent: e.target.value})}
                                                className="w-full bg-white/10 border border-white/10 rounded-xl p-3 text-white font-black outline-none focus:ring-2 focus:ring-blue-400"
                                            />
                                        </div>
                                        <div className="mt-5 space-y-2 text-sm font-bold text-slate-300">
                                            <div className="flex justify-between"><span>Brut articles</span><span>{poGrossTotal.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</span></div>
                                            <div className="flex justify-between"><span>Remises lignes</span><span>-{poLineDiscountTotal.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</span></div>
                                            <div className="flex justify-between"><span>Remise globale</span><span>-{poGlobalDiscountAmount.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</span></div>
                                        </div>
                                        <div className="mt-5 grid grid-cols-2 gap-3">
                                            <div className="bg-white/10 rounded-xl p-3">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Lignes</p>
                                                <p className="text-xl font-black">{newPO.lines.length}</p>
                                            </div>
                                            <div className="bg-white/10 rounded-xl p-3">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Prêtes</p>
                                                <p className="text-xl font-black">{validLines}</p>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
                                        <h4 className="font-black text-slate-900 mb-3">Contrôles avant validation</h4>
                                        <div className="space-y-3 text-sm font-bold">
                                            <div className={`flex items-center gap-2 ${newPO.supplier ? 'text-emerald-600' : 'text-slate-400'}`}>
                                                <CheckCircle className="w-4 h-4" /> Fournisseur sélectionné
                                            </div>
                                            <div className={`flex items-center gap-2 ${validLines > 0 ? 'text-emerald-600' : 'text-slate-400'}`}>
                                                <CheckCircle className="w-4 h-4" /> Au moins une ligne exploitable
                                            </div>
                                            <div className={`flex items-center gap-2 ${poSubtotal >= 0 ? 'text-emerald-600' : 'text-slate-400'}`}>
                                                <CheckCircle className="w-4 h-4" /> Montant calculé
                                            </div>
                                        </div>
                                    </div>
                                </aside>
                            </div>
                        </div>

                        <div className="px-8 py-5 bg-white border-t border-slate-100 flex justify-between items-center">
                            <button onClick={()=>setShowCreateModal(false)} className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 font-black hover:bg-slate-50">Annuler</button>
                            <button onClick={handleCreatePO} disabled={!newPO.supplier || validLines === 0} className="px-8 py-4 bg-blue-600 disabled:bg-slate-300 hover:bg-blue-500 text-white rounded-xl font-black shadow-lg flex justify-center items-center gap-2 text-lg shrink-0">
                                {createMode === 'request' ? "Soumettre la demande" : "Valider la commande"}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* RECEIVE MODAL */}
            {showReceiveModal && selectedPO && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-5xl w-full border border-slate-100 overflow-hidden max-h-[92vh] flex flex-col">
                        <div className="px-8 py-6 bg-emerald-950 text-white flex justify-between items-start">
                            <div>
                                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-300/20 text-emerald-100 text-[10px] font-black uppercase tracking-widest mb-3">
                                    <Truck className="w-3.5 h-3.5"/> Réception depuis commande fournisseur
                                </div>
                                <h3 className="font-black text-3xl">Réceptionner, ranger, rendre disponible</h3>
                                <p className="text-sm font-bold text-emerald-100 mt-1">
                                    {selectedPO.reference} · {selectedPO.supplier} · commande → emplacement clair → stock disponible
                                </p>
                            </div>
                            <button onClick={()=>setShowReceiveModal(false)} className="text-emerald-100 hover:bg-white/10 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="overflow-y-auto p-8 space-y-6 bg-slate-50">
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                                {[
                                    ['1', 'Bon fournisseur', Boolean(selectedPO)],
                                    ['2', 'Lignes reçues', receiveActiveLines.length > 0],
                                    ['3', 'Emplacement final', Boolean(receiveTargetQuality?.exploitable)],
                                    ['4', 'Mouvement tracé', !receiveBlocked],
                                ].map(([step, label, ok]) => (
                                    <div key={step} className={`rounded-2xl border p-4 ${ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-white border-slate-200 text-slate-500'}`}>
                                        <p className="text-[10px] font-black uppercase tracking-widest">Étape {step}</p>
                                        <p className="mt-1 font-black">{label}</p>
                                    </div>
                                ))}
                            </div>

                            <div className="grid grid-cols-1 xl:grid-cols-[1fr_280px] gap-4">
                                <div className="bg-white rounded-2xl border border-slate-200 p-5">
                                    <div className="flex items-center justify-between gap-4 mb-4">
                                        <div>
                                            <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">Rangement obligatoire</p>
                                            <h4 className="font-black text-slate-950 text-lg">Où ranger les pièces reçues ?</h4>
                                            <p className="text-xs font-bold text-slate-500">Choisir un rack, casier ou emplacement atelier final. Pas de zone vague.</p>
                                        </div>
                                        {receiveTargetQuality && (
                                            <span className={`px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest ${receiveTargetQuality.exploitable ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                                                {receiveTargetQuality.exploitable ? 'Exploitable atelier' : 'À corriger'}
                                            </span>
                                        )}
                                    </div>
                                    <select
                                        value={receiveTargetLoc}
                                        onChange={e=>setReceiveTargetLoc(e.target.value)}
                                        className={`w-full bg-slate-50 border rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500 ${receiveTargetQuality && !receiveTargetQuality.exploitable ? 'border-red-300 text-red-700' : 'border-slate-200'}`}
                                    >
                                        <option value="">Choisir un rack, casier ou emplacement atelier</option>
                                        {exploitableReceiptLocations.map(l => (
                                            <option key={l.id} value={l.id}>
                                                {getFullLocationName(l)}
                                            </option>
                                        ))}
                                    </select>
                                    {receiveTargetQuality && (
                                        <p className={`mt-3 text-sm font-bold ${receiveTargetQuality.exploitable ? 'text-emerald-700' : 'text-red-700'}`}>
                                            {receiveTargetQuality.exploitable
                                                ? `Destination validée · ${receiveTargetQuality.role} · ${receiveTargetQuality.fullName}`
                                                : `Destination non exploitable : ${(receiveTargetQuality.issues || []).join(', ')}`}
                                        </p>
                                    )}
                                </div>
                                <div className="bg-emerald-600 text-white rounded-2xl p-5 shadow-lg flex flex-col justify-between">
                                    <div>
                                        <p className="text-[10px] font-black text-emerald-100 uppercase tracking-widest">Total reçu maintenant</p>
                                        <p className="text-4xl font-black mt-2">{receiveQuantityTotal.toLocaleString('fr-FR')}</p>
                                        <p className="text-xs font-bold text-emerald-100 mt-1">{receiveActiveLines.length} ligne(s) mouvementée(s)</p>
                                    </div>
                                    <p className="mt-6 text-xs font-bold text-emerald-100">
                                        Le stock sera disponible immédiatement dans l’emplacement choisi.
                                    </p>
                                </div>
                            </div>

                            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                                    <div>
                                        <h4 className="font-black text-slate-900">Lignes à réceptionner</h4>
                                        <p className="text-xs font-medium text-slate-500">Saisissez uniquement les quantités réellement arrivées.</p>
                                    </div>
                                    <button
                                        onClick={() => setReceiveLines(lines => lines.map(line => ({ ...line, quantity: line.remaining })))}
                                        className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 text-sm font-black hover:bg-slate-50"
                                    >
                                        Tout recevoir
                                    </button>
                                </div>
                                <div className="divide-y divide-slate-100">
                                    {receiveLines.map(line => (
                                        <div key={line.line_id} className="grid grid-cols-[1fr_110px_110px_130px] gap-4 items-center px-5 py-4">
                                            <div>
                                                <p className="font-black text-slate-900">{line.product_name}</p>
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{line.variant_ref}</p>
                                            </div>
                                            <div className="text-center">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Commandé</p>
                                                <p className="font-black text-slate-800">{Number(line.ordered || 0).toLocaleString('fr-FR')}</p>
                                            </div>
                                            <div className="text-center">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Reste</p>
                                                <p className="font-black text-orange-600">{Number(line.remaining || 0).toLocaleString('fr-FR')}</p>
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Reçu maintenant</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    max={line.remaining}
                                                    step="0.01"
                                                    value={line.quantity}
                                                    onChange={e => updateReceiveLine(line.line_id, e.target.value)}
                                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 text-center font-black text-emerald-600 outline-none focus:ring-2 focus:ring-emerald-500"
                                                />
                                            </div>
                                        </div>
                                    ))}
                                    {receiveLines.length === 0 && (
                                        <div className="p-10 text-center text-slate-400 font-black">
                                            Toutes les lignes de ce bon sont déjà réceptionnées.
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="bg-white rounded-2xl border border-slate-200 p-5">
                                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Bon de livraison fournisseur</label>
                                    <input
                                        value={receiveDeliveryNoteRef}
                                        onChange={e => setReceiveDeliveryNoteRef(e.target.value)}
                                        placeholder="Ex: BL fournisseur, colis, transporteur..."
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold outline-none focus:ring-2 focus:ring-emerald-500"
                                    />
                                </div>
                                <div className="bg-white rounded-2xl border border-slate-200 p-5">
                                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Commentaire réception</label>
                                    <input
                                        value={receiveComment}
                                        onChange={e => setReceiveComment(e.target.value)}
                                        placeholder="Ex: réception complète, contrôle visuel OK..."
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold outline-none focus:ring-2 focus:ring-emerald-500"
                                    />
                                </div>
                            </div>

                            <div className={`rounded-2xl border p-5 ${receiveBlocked ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'}`}>
                                <div className="flex items-start gap-3">
                                    {receiveBlocked ? <AlertTriangle className="w-5 h-5 mt-0.5" /> : <CheckCircle className="w-5 h-5 mt-0.5" />}
                                    <div>
                                        <p className="font-black">{receiveBlocked ? 'Réception à compléter' : 'Réception prête à valider'}</p>
                                        <p className="mt-1 text-sm font-bold opacity-80">
                                            {receiveBlocked
                                                ? 'Sélectionnez un emplacement final exploitable et au moins une quantité reçue.'
                                                : `${receiveQuantityTotal.toLocaleString('fr-FR')} unité(s) seront ajoutées au stock disponible dans ${receiveTargetQuality.fullName}.`}
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="px-8 py-5 bg-white border-t border-slate-100 flex justify-between items-center">
                            <button onClick={()=>setShowReceiveModal(false)} className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 font-black hover:bg-slate-50">Annuler</button>
                            <button onClick={handleReceivePO} disabled={receiveBlocked} className="px-8 py-4 bg-emerald-600 disabled:bg-slate-300 disabled:cursor-not-allowed hover:bg-emerald-500 text-white rounded-xl font-black shadow-lg flex justify-center items-center gap-2 text-lg">
                                Valider réception et ranger en stock
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* SUPPLIER INVOICE MODAL */}
            {canManageSupplierInvoices && showSupplierInvoiceModal && selectedPO && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full border border-slate-100 overflow-hidden">
                        <div className="px-8 py-6 bg-slate-900 text-white flex justify-between items-start">
                            <div>
                                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-orange-500/10 border border-orange-300/20 text-orange-200 text-[10px] font-black uppercase tracking-widest mb-3">
                                    <FileText className="w-3.5 h-3.5"/> Facture fournisseur
                                </div>
                                <h3 className="font-black text-3xl">Rapprocher une facture</h3>
                                <p className="text-sm font-medium text-slate-300 mt-1">{selectedPO.reference} · {selectedPO.supplier}</p>
                            </div>
                            <button onClick={()=>setShowSupplierInvoiceModal(false)} className="text-slate-300 hover:bg-white/10 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="p-8 space-y-6 bg-slate-50">
                            <div className="grid grid-cols-1 md:grid-cols-[1fr_220px_180px] gap-4">
                                <div className="bg-white rounded-2xl border border-slate-200 p-5">
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Référence facture fournisseur</label>
                                    <input value={supplierInvoiceRef} onChange={e=>setSupplierInvoiceRef(e.target.value)} placeholder="Ex: FAC-CORTIZO-2026-0716" className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-orange-500"/>
                                </div>
                                <div className="bg-white rounded-2xl border border-slate-200 p-5">
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Échéance</label>
                                    <input type="date" value={supplierInvoiceDueDate} onChange={e=>setSupplierInvoiceDueDate(e.target.value)} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-orange-500"/>
                                </div>
                                <div className="bg-orange-600 text-white rounded-2xl p-5 shadow-lg">
                                    <p className="text-[10px] font-black text-orange-100 uppercase tracking-widest">Quantité facturée</p>
                                    <p className="text-3xl font-black mt-2">{supplierInvoiceQuantityTotal.toLocaleString('fr-FR')}</p>
                                    <p className="text-xs font-bold text-orange-100 mt-1">{supplierInvoiceLines.filter(l => parseFloat(l.quantity || 0) > 0).length} ligne(s)</p>
                                </div>
                            </div>

                            <div className={`rounded-2xl border p-5 ${supplierInvoiceReady ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
                                <div className="flex items-start gap-3">
                                    {supplierInvoiceReady ? <CheckCircle className="w-5 h-5 mt-0.5" /> : <AlertTriangle className="w-5 h-5 mt-0.5" />}
                                    <div>
                                        <p className="font-black">{supplierInvoiceReady ? 'Facture prête à rapprocher' : 'Contrôle facture à terminer'}</p>
                                        <p className="mt-1 text-sm font-bold opacity-80">
                                            {supplierInvoiceReady
                                                ? `Quantités reçues contrôlées, prix conformes au bon. Montant estimé : ${supplierInvoiceAmountTotal.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}.`
                                                : 'Les quantités doivent venir des réceptions. Tout écart de prix doit être corrigé ou transformé en litige bloquant paiement.'}
                                        </p>
                                    </div>
                                </div>
                            </div>

                            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                                    <div>
                                        <h4 className="font-black text-slate-900">Lignes reçues à facturer</h4>
                                        <p className="text-xs font-medium text-slate-500">Le maximum correspond au réceptionné moins le déjà facturé. Le prix facturé doit rester conforme au bon.</p>
                                    </div>
                                    <button
                                        onClick={() => setSupplierInvoiceLines(lines => lines.map(line => ({ ...line, quantity: line.invoiceable })))}
                                        className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 text-sm font-black hover:bg-slate-50"
                                    >
                                        Tout facturer
                                    </button>
                                </div>
                                <div className="divide-y divide-slate-100">
                                    {supplierInvoiceLines.map(line => (
                                        <div key={line.line_id} className="grid grid-cols-[1fr_90px_100px_120px_120px_150px] gap-4 items-center px-5 py-4">
                                            <div>
                                                <p className="font-black text-slate-900">{line.product_name}</p>
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{line.variant_ref}</p>
                                            </div>
                                            <div className="text-center">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Reçu</p>
                                                <p className="font-black text-emerald-700">{Number(line.received || 0).toLocaleString('fr-FR')}</p>
                                            </div>
                                            <div className="text-center">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Facturable</p>
                                                <p className="font-black text-orange-600">{Number(line.invoiceable || 0).toLocaleString('fr-FR')}</p>
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Facturé</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    max={line.invoiceable}
                                                    step="0.01"
                                                    value={line.quantity}
                                                    onChange={e => updateSupplierInvoiceLine(line.line_id, e.target.value)}
                                                    className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 text-center font-black text-orange-600 outline-none focus:ring-2 focus:ring-orange-500"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Prix facture</label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="0.01"
                                                    value={line.invoiced_unit_price}
                                                    onChange={e => updateSupplierInvoiceLinePrice(line.line_id, e.target.value)}
                                                    className={`w-full bg-slate-50 border rounded-xl p-3 text-center font-black outline-none focus:ring-2 focus:ring-orange-500 ${Math.abs(Number(line.invoiced_unit_price || 0) - Number(line.ordered_unit_price || 0)) > 0.01 ? 'border-red-300 text-red-600' : 'border-slate-200 text-slate-800'}`}
                                                />
                                                <p className="mt-1 text-[10px] font-bold text-slate-400 text-center">
                                                    Bon : {Number(line.ordered_unit_price || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })}
                                                </p>
                                            </div>
                                            <div className="text-right">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Contrôle</p>
                                                {Math.abs(Number(line.invoiced_unit_price || 0) - Number(line.ordered_unit_price || 0)) > 0.01 ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => openSupplierInvoicePriceDispute(line)}
                                                        className="mt-1 px-3 py-2 rounded-xl bg-red-100 text-red-700 text-xs font-black hover:bg-red-200"
                                                    >
                                                        Créer litige prix
                                                    </button>
                                                ) : (
                                                    <span className="mt-1 inline-flex px-3 py-2 rounded-xl bg-emerald-50 text-emerald-700 text-xs font-black">
                                                        Prix OK
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                    {supplierInvoiceLines.length === 0 && (
                                        <div className="p-10 text-center text-slate-400 font-black">
                                            Rien à facturer : aucune réception non facturée.
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="bg-white rounded-2xl border border-slate-200 p-5">
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Notes rapprochement</label>
                                <textarea value={supplierInvoiceNotes} onChange={e=>setSupplierInvoiceNotes(e.target.value)} className="w-full min-h-[80px] bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-orange-500 resize-none" placeholder="Écart de prix, frais de port, remarque comptable..."/>
                            </div>
                        </div>

                        <div className="px-8 py-5 bg-white border-t border-slate-100 flex justify-between items-center">
                            <button onClick={()=>setShowSupplierInvoiceModal(false)} className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 font-black hover:bg-slate-50">Annuler</button>
                            <button onClick={handleCreateSupplierInvoice} disabled={!supplierInvoiceReady} className="px-8 py-4 bg-orange-600 disabled:bg-slate-300 disabled:cursor-not-allowed hover:bg-orange-500 text-white rounded-xl font-black shadow-lg flex justify-center items-center gap-2 text-lg">
                                Valider rapprochement et ouvrir paiement
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* SUPPLIER PAYMENT MODAL */}
            {canManageSupplierPayments && supplierPaymentTarget && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-xl w-full border border-slate-100 overflow-hidden">
                        <div className="px-8 py-6 bg-emerald-950 text-white flex justify-between items-start">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-widest text-emerald-200 mb-2">Paiement fournisseur</p>
                                <h3 className="font-black text-3xl">{supplierPaymentTarget.supplier_reference || supplierPaymentTarget.reference}</h3>
                                <p className="text-sm font-bold text-emerald-100 mt-1">
                                    Reste à payer {Number(supplierPaymentTarget.remaining_amount || 0).toLocaleString('fr-FR', {style:'currency', currency:'EUR'})}
                                </p>
                            </div>
                            <button onClick={()=>setSupplierPaymentTarget(null)} className="text-emerald-100 hover:bg-white/10 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>
                        <div className="p-8 bg-slate-50 space-y-5">
                            <div>
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Montant payé</label>
                                <input type="number" min="0" step="0.01" value={supplierPaymentForm.amount} onChange={e=>setSupplierPaymentForm({...supplierPaymentForm, amount: e.target.value})} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-black text-emerald-700 text-xl outline-none focus:ring-2 focus:ring-emerald-500"/>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Méthode</label>
                                    <select value={supplierPaymentForm.method} onChange={e=>setSupplierPaymentForm({...supplierPaymentForm, method: e.target.value})} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500">
                                        <option value="TRANSFER">Virement</option>
                                        <option value="CHEQUE">Chèque</option>
                                        <option value="CARD">Carte</option>
                                        <option value="CASH">Espèces</option>
                                        <option value="OTHER">Autre</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Référence paiement</label>
                                    <input value={supplierPaymentForm.reference} onChange={e=>setSupplierPaymentForm({...supplierPaymentForm, reference: e.target.value})} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="Réf. banque, chèque..."/>
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Notes paiement</label>
                                <textarea value={supplierPaymentForm.notes} onChange={e=>setSupplierPaymentForm({...supplierPaymentForm, notes: e.target.value})} className="w-full min-h-[90px] bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500 resize-none" placeholder="Remarque comptable, échéance, justificatif..."/>
                            </div>
                        </div>
                        <div className="px-8 py-5 bg-white border-t border-slate-100 flex justify-between items-center">
                            <button onClick={()=>setSupplierPaymentTarget(null)} className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 font-black hover:bg-slate-50">Annuler</button>
                            <button onClick={handlePaySupplierInvoice} className="px-8 py-4 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-black shadow-lg flex justify-center items-center gap-2 text-lg">
                                Enregistrer paiement
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {selectedSupplierInvoice && (
                <SupplierInvoiceDetailModal
                    invoice={selectedSupplierInvoice.invoice}
                    purchaseOrder={selectedSupplierInvoice.purchaseOrder}
                    disputes={(selectedSupplierInvoice.purchaseOrder?.disputes || []).filter(dispute => (
                        dispute.supplier_invoice_id === selectedSupplierInvoice.invoice.id
                        || (!dispute.supplier_invoice_id && dispute.purchase_order_id === selectedSupplierInvoice.purchaseOrder?.id)
                    ))}
                    onClose={() => setSelectedSupplierInvoice(null)}
                    onPay={canManageSupplierPayments ? openSupplierPaymentModal : null}
                    onOpenPO={openPODetails}
                    onOpenDispute={openSupplierDisputeDetail}
                />
            )}

            {selectedSupplierDispute && (
                <SupplierDisputeDetailModal
                    dispute={selectedSupplierDispute.dispute}
                    purchaseOrder={selectedSupplierDispute.purchaseOrder}
                    invoice={selectedSupplierDispute.invoice}
                    onClose={() => setSelectedSupplierDispute(null)}
                    onOpenPO={openPODetails}
                    onStart={handleStartDispute}
                    onResolve={handleResolveDispute}
                />
            )}

            {/* SUPPLIER DISPUTE MODAL */}
            {showDisputeModal && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-5xl w-full border border-slate-100 overflow-hidden">
                        <div className="px-8 py-6 bg-red-950 text-white flex justify-between items-start">
                            <div>
                                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-500/15 border border-red-300/20 text-red-100 text-[10px] font-black uppercase tracking-widest mb-3">
                                    <AlertTriangle className="w-3.5 h-3.5"/> Litige fournisseur
                                </div>
                                <h3 className="font-black text-3xl">Déclarer un litige</h3>
                                <p className="text-sm font-medium text-red-100 mt-1">
                                    {disputeForm.supplier || 'Fournisseur'} {disputeForm.purchase_order_id ? '· lié au bon sélectionné' : ''}
                                </p>
                            </div>
                            <button onClick={()=>setShowDisputeModal(false)} className="text-red-100 hover:bg-white/10 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="p-8 bg-slate-50 space-y-6 max-h-[70vh] overflow-y-auto">
                            <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_0.8fr] gap-5">
                                <div className="rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Identification</p>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Fournisseur</label>
                                        <input value={disputeForm.supplier} onChange={e=>setDisputeForm({...disputeForm, supplier: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500" placeholder="Nom fournisseur"/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Catégorie</label>
                                        <select value={disputeForm.category} onChange={e=>setDisputeForm({...disputeForm, category: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500">
                                            <option value="DELAY">Retard livraison</option>
                                            <option value="QUANTITY">Quantité manquante</option>
                                            <option value="QUALITY">Article non conforme</option>
                                            <option value="PRICE">Prix facture différent</option>
                                            <option value="DOCUMENT">Document manquant</option>
                                            <option value="OTHER">Autre</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Objet du litige</label>
                                        <input value={disputeForm.title} onChange={e=>setDisputeForm({...disputeForm, title: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500" placeholder="Ex: Quantité manquante, prix facture incohérent..."/>
                                    </div>
                                </div>
                                <div className="rounded-2xl bg-red-50 border border-red-100 p-5 space-y-4">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-red-500">Impact opérationnel</p>
                                    <div>
                                        <label className="block text-xs font-black text-red-400 uppercase tracking-widest mb-1.5">Sévérité</label>
                                        <select value={disputeForm.severity} onChange={e=>setDisputeForm({...disputeForm, severity: e.target.value})} className="w-full bg-white border border-red-100 rounded-xl p-3 font-bold text-red-950 outline-none focus:ring-2 focus:ring-red-500">
                                            <option value="LOW">Faible</option>
                                            <option value="MEDIUM">Moyenne</option>
                                            <option value="HIGH">Haute</option>
                                            <option value="BLOCKING">Bloquant</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-red-400 uppercase tracking-widest mb-1.5">Action attendue</label>
                                        <select value={disputeForm.expected_action} onChange={e=>setDisputeForm({...disputeForm, expected_action: e.target.value})} className="w-full bg-white border border-red-100 rounded-xl p-3 font-bold text-red-950 outline-none focus:ring-2 focus:ring-red-500">
                                            <option value="INFO">Information fournisseur</option>
                                            <option value="REDELIVER">Relivrer le manquant</option>
                                            <option value="REPLACE">Remplacer / reprendre</option>
                                            <option value="PRICE_CORRECTION">Corriger le prix</option>
                                            <option value="CREDIT_NOTE">Émettre un avoir</option>
                                            <option value="OTHER">Autre action</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-red-400 uppercase tracking-widest mb-1.5">Échéance attendue</label>
                                        <input type="date" value={disputeForm.due_date} onChange={e=>setDisputeForm({...disputeForm, due_date: e.target.value})} className="w-full bg-white border border-red-100 rounded-xl p-3 font-bold text-red-950 outline-none focus:ring-2 focus:ring-red-500"/>
                                    </div>
                                    <label className="flex items-center gap-3 rounded-xl bg-white border border-red-100 p-3 text-sm font-black text-red-900">
                                        <input type="checkbox" checked={disputeForm.blocks_receipt} onChange={e=>setDisputeForm({...disputeForm, blocks_receipt: e.target.checked})} className="w-4 h-4"/>
                                        Bloquer les prochaines réceptions
                                    </label>
                                    <label className="flex items-center gap-3 rounded-xl bg-white border border-red-100 p-3 text-sm font-black text-red-900">
                                        <input type="checkbox" checked={disputeForm.blocks_payment} onChange={e=>setDisputeForm({...disputeForm, blocks_payment: e.target.checked})} className="w-4 h-4"/>
                                        Bloquer le rapprochement facture
                                    </label>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Quantité attendue</label>
                                    <input type="number" min="0" step="0.01" value={disputeForm.expected_quantity} onChange={e=>setDisputeForm({...disputeForm, expected_quantity: e.target.value})} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500"/>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Quantité reçue</label>
                                    <input type="number" min="0" step="0.01" value={disputeForm.received_quantity} onChange={e=>setDisputeForm({...disputeForm, received_quantity: e.target.value})} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500"/>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Prix attendu</label>
                                    <input type="number" min="0" step="0.01" value={disputeForm.expected_unit_price} onChange={e=>setDisputeForm({...disputeForm, expected_unit_price: e.target.value})} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500"/>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Prix facturé</label>
                                    <input type="number" min="0" step="0.01" value={disputeForm.invoiced_unit_price} onChange={e=>setDisputeForm({...disputeForm, invoiced_unit_price: e.target.value})} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500"/>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Impact résumé</label>
                                <input value={disputeForm.impact_summary} onChange={e=>setDisputeForm({...disputeForm, impact_summary: e.target.value})} className="w-full bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500" placeholder="Ex: chantier bloqué, paiement suspendu, relivraison attendue..."/>
                            </div>
                            <div>
                                <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Description détaillée</label>
                                <textarea value={disputeForm.description} onChange={e=>setDisputeForm({...disputeForm, description: e.target.value})} className="w-full min-h-[120px] bg-white border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-500 resize-none" placeholder="Décrire l'écart constaté, les pièces concernées et l'action attendue."/>
                            </div>
                        </div>

                        <div className="px-8 py-5 bg-white border-t border-slate-100 flex justify-between items-center">
                            <button onClick={()=>setShowDisputeModal(false)} className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 font-black hover:bg-slate-50">Annuler</button>
                            <button onClick={handleCreateDispute} disabled={!disputeForm.supplier || !disputeForm.title.trim()} className="px-8 py-4 bg-red-600 disabled:bg-slate-300 hover:bg-red-500 text-white rounded-xl font-black shadow-lg flex justify-center items-center gap-2 text-lg">
                                Ouvrir le litige
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* NEED QUALIFICATION MODAL */}
            {showNeedQualificationModal && needQualification && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-3xl w-full border border-slate-100 overflow-hidden">
                        <div className="px-8 py-6 border-b border-slate-100 flex items-start justify-between gap-5">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-widest text-amber-500">Qualification achat</p>
                                <h3 className="font-black text-2xl text-slate-950 mt-1">Rendre le besoin commandable</h3>
                                <p className="text-sm font-bold text-slate-500 mt-1">{needQualification.product_name} · {needQualification.reference}</p>
                            </div>
                            <button onClick={()=>setShowNeedQualificationModal(false)} className="text-slate-400 hover:bg-slate-100 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="px-8 py-6 space-y-5">
                            <div className="rounded-2xl bg-amber-50 border border-amber-100 p-4">
                                <p className="text-xs font-black uppercase tracking-widest text-amber-600">Blocage actuel</p>
                                <p className="text-sm font-bold text-amber-900 mt-1">{needQualification.blocked_reason || 'Fournisseur, prix ou fiche catalogue à compléter avant commande.'}</p>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <label className={`rounded-2xl border p-4 cursor-pointer ${needQualificationForm.mode === 'link' ? 'border-indigo-300 bg-indigo-50' : 'border-slate-200 bg-white'}`}>
                                    <input
                                        type="radio"
                                        name="need-qualification-mode"
                                        value="link"
                                        checked={needQualificationForm.mode === 'link'}
                                        onChange={()=>setNeedQualificationForm({...needQualificationForm, mode: 'link'})}
                                        className="sr-only"
                                    />
                                    <p className="font-black text-slate-950">Lier fournisseur existant</p>
                                    <p className="text-xs font-bold text-slate-500 mt-1">À privilégier si le fournisseur existe déjà dans le référentiel.</p>
                                </label>
                                <label className={`rounded-2xl border p-4 cursor-pointer ${needQualificationForm.mode === 'create' ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-white'}`}>
                                    <input
                                        type="radio"
                                        name="need-qualification-mode"
                                        value="create"
                                        checked={needQualificationForm.mode === 'create'}
                                        onChange={()=>setNeedQualificationForm({...needQualificationForm, mode: 'create'})}
                                        className="sr-only"
                                    />
                                    <p className="font-black text-slate-950">Créer si absent</p>
                                    <p className="text-xs font-bold text-slate-500 mt-1">Crée une fiche fournisseur minimale puis rattache l'article.</p>
                                </label>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Fournisseur</label>
                                    <input
                                        list="need-qualification-suppliers"
                                        value={needQualificationForm.supplierName}
                                        onChange={e=>setNeedQualificationForm({...needQualificationForm, supplierName: e.target.value})}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                        placeholder="Ex: CORTIZO"
                                    />
                                    <datalist id="need-qualification-suppliers">
                                        {suppliers.map(supplier => <option key={`need-supplier-${supplier.id}`} value={supplier.name} />)}
                                    </datalist>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Référence fournisseur</label>
                                    <input
                                        value={needQualificationForm.supplierReference}
                                        onChange={e=>setNeedQualificationForm({...needQualificationForm, supplierReference: e.target.value})}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                        placeholder="Référence catalogue fournisseur"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Prix achat unitaire</label>
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        value={needQualificationForm.unitPrice}
                                        onChange={e=>setNeedQualificationForm({...needQualificationForm, unitPrice: e.target.value})}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                        placeholder="0,00"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5">Seuil mini</label>
                                    <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        value={needQualificationForm.minThreshold}
                                        onChange={e=>setNeedQualificationForm({...needQualificationForm, minThreshold: e.target.value})}
                                        className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                        placeholder="Seuil de réappro"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-3 gap-3">
                                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Besoin net</p>
                                    <p className="text-xl font-black text-slate-950">+{Number(needQualification.suggested_quantity || 0).toLocaleString('fr-FR')}</p>
                                </div>
                                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Stock exploitable</p>
                                    <p className="text-xl font-black text-slate-950">{Number(needQualification.current_stock || 0).toLocaleString('fr-FR')}</p>
                                </div>
                                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Priorité</p>
                                    <p className="text-xl font-black text-slate-950">{priorityLabel(needQualification.priority)}</p>
                                </div>
                            </div>
                        </div>

                        <div className="px-8 py-5 bg-slate-50 border-t border-slate-100 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                            <p className="text-xs font-bold text-slate-500">Après validation, le calcul des besoins est relancé pour rendre la ligne commandable si tout est cohérent.</p>
                            <div className="flex items-center gap-3">
                                <button onClick={()=>setShowNeedQualificationModal(false)} className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 font-black hover:bg-white">Annuler</button>
                                <button
                                    onClick={handleQualifyPurchaseNeed}
                                    disabled={needQualificationSaving || !needQualificationForm.supplierName.trim()}
                                    className="px-6 py-3 rounded-xl bg-indigo-600 disabled:bg-slate-300 text-white font-black hover:bg-indigo-500 flex items-center gap-2"
                                >
                                    {needQualificationSaving ? 'Qualification...' : 'Qualifier et recalculer'} <ArrowRight className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* SUPPLIER MODAL */}
            {showSupplierModal && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-3xl shadow-2xl max-w-4xl w-full border border-slate-100 overflow-hidden">
                        <div className="flex justify-between items-center mb-6">
                            <div className="px-8 pt-8">
                                <h3 className="font-black text-2xl flex items-center gap-3">
                                    <Truck className="w-6 h-6 text-emerald-600"/> Nouveau Fournisseur
                                </h3>
                                <p className="text-sm font-medium text-slate-500 mt-1">Créez une fiche exploitable pour achats, réception et suivi fournisseur.</p>
                            </div>
                            <button onClick={()=>setShowSupplierModal(false)} className="mr-6 mt-6 text-slate-400 hover:bg-slate-100 p-2 rounded-full"><X className="w-5 h-5"/></button>
                        </div>

                        <div className="px-8 pb-8 grid grid-cols-1 lg:grid-cols-[1.2fr_0.8fr] gap-6">
                            <div className="space-y-4">
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Nom d'entreprise requis</label>
                                    <input type="text" value={newSupplier.name} onChange={e=>setNewSupplier({...newSupplier, name: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="Ex: CORTIZO SA"/>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Contact principal</label>
                                        <input type="text" value={newSupplier.contact_name} onChange={e=>setNewSupplier({...newSupplier, contact_name: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="Nom prénom"/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Téléphone</label>
                                        <input type="text" value={newSupplier.phone} onChange={e=>setNewSupplier({...newSupplier, phone: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="+33..."/>
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Email achats</label>
                                        <input type="email" value={newSupplier.email} onChange={e=>setNewSupplier({...newSupplier, email: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="contact@..."/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Site web / portail</label>
                                        <input type="text" value={newSupplier.website} onChange={e=>setNewSupplier({...newSupplier, website: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="https://..."/>
                                    </div>
                                </div>
                                <div className="grid grid-cols-[1fr_180px] gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Adresse fournisseur</label>
                                        <input type="text" value={newSupplier.address} onChange={e=>setNewSupplier({...newSupplier, address: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="Adresse complète"/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Pays</label>
                                        <input list="supplier-country-options" type="text" value={newSupplier.country} onChange={e=>setNewSupplier({...newSupplier, country: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="France"/>
                                        <datalist id="supplier-country-options">
                                            <option value="France" />
                                            <option value="Espagne" />
                                            <option value="Italie" />
                                            <option value="Allemagne" />
                                            <option value="Portugal" />
                                            <option value="Belgique" />
                                            <option value="Cameroun" />
                                        </datalist>
                                    </div>
                                </div>
                            </div>

                            <div className="space-y-4">
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Statut fournisseur</label>
                                        <select value={newSupplier.supplier_status} onChange={e=>setNewSupplier({...newSupplier, supplier_status: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500">
                                            <option value="ACTIVE">Actif</option>
                                            <option value="TO_QUALIFY">À qualifier</option>
                                            <option value="STRATEGIC">Stratégique</option>
                                            <option value="BLOCKED">Bloqué</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Catégorie</label>
                                        <select value={newSupplier.supplier_category} onChange={e=>setNewSupplier({...newSupplier, supplier_category: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500">
                                            <option value="ALUMINIUM">Aluminium</option>
                                            <option value="PVC">PVC</option>
                                            <option value="QUINCAILLERIE">Quincaillerie</option>
                                            <option value="VITRAGE">Vitrage</option>
                                            <option value="TRANSPORT">Transport</option>
                                            <option value="SOUS_TRAITANCE">Sous-traitance</option>
                                            <option value="AUTRE">Autre</option>
                                        </select>
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">SIRET / TVA</label>
                                        <input type="text" value={newSupplier.tax_id} onChange={e=>setNewSupplier({...newSupplier, tax_id: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="FR..."/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Devise</label>
                                        <select value={newSupplier.default_currency} onChange={e=>setNewSupplier({...newSupplier, default_currency: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500">
                                            <option value="EUR">EUR</option>
                                            <option value="XAF">XAF</option>
                                            <option value="USD">USD</option>
                                            <option value="GBP">GBP</option>
                                        </select>
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Délai moyen</label>
                                        <input type="number" min="0" value={newSupplier.lead_time_days} onChange={e=>setNewSupplier({...newSupplier, lead_time_days: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="jours"/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Paiement</label>
                                        <input type="text" value={newSupplier.payment_terms} onChange={e=>setNewSupplier({...newSupplier, payment_terms: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="30j fin de mois"/>
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Minimum commande</label>
                                        <input type="number" min="0" step="0.01" value={newSupplier.minimum_order_amount} onChange={e=>setNewSupplier({...newSupplier, minimum_order_amount: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="€"/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Franco</label>
                                        <input type="number" min="0" step="0.01" value={newSupplier.free_shipping_threshold} onChange={e=>setNewSupplier({...newSupplier, free_shipping_threshold: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="€"/>
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Remise négociée</label>
                                        <input type="number" min="0" max="100" step="0.01" value={newSupplier.default_discount_percent} onChange={e=>setNewSupplier({...newSupplier, default_discount_percent: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="%"/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Validité tarifaire</label>
                                        <input type="date" value={newSupplier.price_valid_until} onChange={e=>setNewSupplier({...newSupplier, price_valid_until: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500"/>
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Familles préférées</label>
                                    <input type="text" value={newSupplier.preferred_families} onChange={e=>setNewSupplier({...newSupplier, preferred_families: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="PROFIL, ACCESSOIRE, QUINCAILLERIE..."/>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Incoterm</label>
                                        <input type="text" value={newSupplier.incoterm} onChange={e=>setNewSupplier({...newSupplier, incoterm: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="EXW, DAP, FCA..."/>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Contact préféré</label>
                                        <select value={newSupplier.preferred_contact_method} onChange={e=>setNewSupplier({...newSupplier, preferred_contact_method: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500">
                                            <option value="email">Email</option>
                                            <option value="phone">Téléphone</option>
                                            <option value="portal">Portail fournisseur</option>
                                        </select>
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Conditions livraison</label>
                                    <input type="text" value={newSupplier.delivery_terms} onChange={e=>setNewSupplier({...newSupplier, delivery_terms: e.target.value})} className="w-full bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500" placeholder="Franco, transporteur dédié, dépôt, palette..."/>
                                </div>
                                <div>
                                    <label className="block text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Notes achats</label>
                                    <textarea value={newSupplier.notes} onChange={e=>setNewSupplier({...newSupplier, notes: e.target.value})} className="w-full min-h-[94px] bg-slate-50 border border-slate-200 rounded-xl p-3 font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500 resize-none" placeholder="Conditions, gamme, interlocuteur, contraintes livraison..."/>
                                </div>
                            </div>
                        </div>

                        <div className="px-8 py-5 bg-slate-50 border-t border-slate-100 flex justify-between items-center">
                            <p className="text-xs font-bold text-slate-500">La fiche sera disponible pour les bons de commande et le suivi fournisseur.</p>
                            <button onClick={handleCreateSupplier} disabled={!newSupplier.name} className="px-8 py-4 bg-emerald-600 disabled:bg-slate-300 hover:bg-emerald-500 text-white rounded-xl font-black shadow-lg flex justify-center items-center gap-2 text-lg">
                                Enregistrer la fiche
                            </button>
                        </div>
                    </div>
                </div>
            )}

        </div>
    );
}

const SupplierInvoiceDetailModal = ({ invoice, purchaseOrder, disputes = [], onClose, onPay, onOpenPO, onOpenDispute }) => {
    const formatMoney = (amount) => Number(amount || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
    const remainingAmount = Number(invoice.remaining_amount || 0);
    const paidAmount = Number(invoice.paid_amount || 0);
    const totalAmount = Number(invoice.total_amount || 0);
    const paidRatio = totalAmount > 0 ? Math.min((paidAmount / totalAmount) * 100, 100) : 0;
    const isOverdue = invoice.due_date && remainingAmount > 0 && new Date(invoice.due_date) < new Date(new Date().toDateString());
    const paymentBlocked = disputes.some(dispute => dispute.blocks_payment && ['OPEN', 'IN_PROGRESS'].includes(dispute.status));

    return (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-3xl shadow-2xl max-w-6xl w-full border border-slate-100 max-h-[92vh] overflow-hidden flex flex-col">
                <div className="px-8 py-6 bg-slate-950 text-white flex justify-between items-start gap-6">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-widest text-indigo-200 mb-2">Fiche facture fournisseur</p>
                        <h3 className="font-black text-3xl">{invoice.supplier_reference || invoice.reference}</h3>
                        <p className="text-sm font-bold text-slate-300 mt-1">
                            {purchaseOrder?.supplier || invoice.supplier || 'Fournisseur'} · {invoice.reference}
                        </p>
                    </div>
                    <div className="flex items-start gap-3">
                        {purchaseOrder?.id && (
                            <button onClick={() => onOpenPO(purchaseOrder.id)} className="px-4 py-3 rounded-xl bg-white/10 border border-white/10 text-white font-black text-sm hover:bg-white/20">
                                Ouvrir le bon
                            </button>
                        )}
                        <button onClick={onClose} className="text-slate-300 hover:bg-white/10 p-2 rounded-full"><X className="w-5 h-5"/></button>
                    </div>
                </div>

                <div className="flex-1 overflow-y-auto bg-slate-50 p-8 space-y-6">
                    <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
                        <div className="rounded-2xl bg-white border border-slate-200 p-5">
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Total facture</p>
                            <p className="text-3xl font-black text-slate-950 mt-2">{formatMoney(totalAmount)}</p>
                        </div>
                        <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-5">
                            <p className="text-[10px] font-black uppercase tracking-widest text-emerald-500">Déjà payé</p>
                            <p className="text-3xl font-black text-emerald-700 mt-2">{formatMoney(paidAmount)}</p>
                        </div>
                        <div className={`rounded-2xl border p-5 ${remainingAmount > 0 ? 'bg-orange-50 border-orange-100' : 'bg-emerald-50 border-emerald-100'}`}>
                            <p className={`text-[10px] font-black uppercase tracking-widest ${remainingAmount > 0 ? 'text-orange-500' : 'text-emerald-500'}`}>Reste à payer</p>
                            <p className={`text-3xl font-black mt-2 ${remainingAmount > 0 ? 'text-orange-700' : 'text-emerald-700'}`}>{formatMoney(remainingAmount)}</p>
                        </div>
                        <div className={`rounded-2xl border p-5 ${paymentBlocked ? 'bg-rose-50 border-rose-100' : isOverdue ? 'bg-red-50 border-red-100' : 'bg-indigo-50 border-indigo-100'}`}>
                            <p className={`text-[10px] font-black uppercase tracking-widest ${paymentBlocked ? 'text-rose-500' : isOverdue ? 'text-red-500' : 'text-indigo-500'}`}>Statut paiement</p>
                            <p className={`text-2xl font-black mt-2 ${paymentBlocked ? 'text-rose-700' : isOverdue ? 'text-red-700' : 'text-indigo-700'}`}>
                                {paymentBlocked ? 'Bloqué' : remainingAmount <= 0 ? 'Payée' : isOverdue ? 'En retard' : 'À payer'}
                            </p>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-[1.2fr_0.8fr] gap-6">
                        <div className="space-y-6">
                            <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                                    <div>
                                        <h4 className="font-black text-slate-900">Lignes rapprochées</h4>
                                        <p className="text-xs font-bold text-slate-500">Quantités facturées issues des réceptions fournisseur.</p>
                                    </div>
                                    <span className="text-xs font-black text-slate-400">{invoice.lines?.length || 0} ligne(s)</span>
                                </div>
                                <div className="divide-y divide-slate-100">
                                    {(invoice.lines || []).map(line => (
                                        <div key={line.id} className="grid grid-cols-[1fr_90px_110px_120px] gap-4 items-center p-5">
                                            <div>
                                                <p className="font-black text-slate-900">{line.description}</p>
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Ligne achat #{line.purchase_order_line_id}</p>
                                            </div>
                                            <div className="text-center">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Qté</p>
                                                <p className="font-black text-slate-900">{Number(line.quantity || 0).toLocaleString('fr-FR')}</p>
                                            </div>
                                            <div className="text-right">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">PU HT</p>
                                                <p className="font-black text-slate-900">{formatMoney(line.unit_price)}</p>
                                            </div>
                                            <div className="text-right">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Total</p>
                                                <p className="font-black text-slate-950">{formatMoney(line.line_total)}</p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                                <div className="px-5 py-4 border-b border-slate-100">
                                    <h4 className="font-black text-slate-900">Historique paiements</h4>
                                    <p className="text-xs font-bold text-slate-500">Traçabilité des règlements enregistrés.</p>
                                </div>
                                <div className="divide-y divide-slate-100">
                                    {(invoice.payments || []).map(payment => (
                                        <div key={payment.id} className="p-5 flex items-center justify-between gap-4">
                                            <div>
                                                <p className="font-black text-slate-900">{payment.method || 'Paiement'}</p>
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                                                    {payment.payment_date ? new Date(payment.payment_date).toLocaleDateString('fr-FR') : 'Date non renseignée'} · {payment.created_by || 'Système'}
                                                </p>
                                                {payment.reference && <p className="text-xs font-bold text-slate-500 mt-1">{payment.reference}</p>}
                                            </div>
                                            <p className="font-black text-emerald-700">{formatMoney(payment.amount)}</p>
                                        </div>
                                    ))}
                                    {(invoice.payments || []).length === 0 && (
                                        <div className="p-6 text-sm font-bold text-slate-400">Aucun paiement enregistré.</div>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="space-y-6">
                            <div className="rounded-2xl bg-white border border-slate-200 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Informations</p>
                                <div className="space-y-3 text-sm font-bold text-slate-700">
                                    <div className="flex justify-between gap-4"><span>Émission</span><span>{invoice.issue_date ? new Date(invoice.issue_date).toLocaleDateString('fr-FR') : '-'}</span></div>
                                    <div className="flex justify-between gap-4"><span>Échéance</span><span>{invoice.due_date ? new Date(invoice.due_date).toLocaleDateString('fr-FR') : 'Sans échéance'}</span></div>
                                    <div className="flex justify-between gap-4"><span>Statut</span><span>{invoice.status}</span></div>
                                    <div className="flex justify-between gap-4"><span>Bon fournisseur</span><span>{purchaseOrder?.reference || '-'}</span></div>
                                </div>
                                <div className="mt-5 h-2 rounded-full bg-slate-100 overflow-hidden">
                                    <div className="h-full bg-emerald-500" style={{ width: `${paidRatio}%` }} />
                                </div>
                                {onPay && remainingAmount > 0 && (
                                    <button
                                        onClick={() => onPay(invoice)}
                                        disabled={paymentBlocked}
                                        className="mt-5 w-full px-5 py-4 rounded-xl bg-emerald-600 disabled:bg-slate-300 text-white font-black hover:bg-emerald-500"
                                    >
                                        {paymentBlocked ? 'Paiement bloqué' : 'Enregistrer paiement'}
                                    </button>
                                )}
                            </div>

                            <div className="rounded-2xl bg-red-50 border border-red-100 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-red-500 mb-3">Litiges liés</p>
                                <div className="space-y-3">
                                    {disputes.map(dispute => (
                                        <button key={dispute.id} onClick={() => onOpenDispute?.(dispute, purchaseOrder)} className="w-full text-left rounded-xl bg-white border border-red-100 p-4 hover:bg-red-50">
                                            <div className="flex items-start justify-between gap-3">
                                                <div>
                                                    <p className="font-black text-red-950">{dispute.title}</p>
                                                    <p className="text-[10px] font-black uppercase tracking-widest text-red-500">{dispute.reference} · {dispute.status}</p>
                                                </div>
                                                {dispute.blocks_payment && <span className="text-[9px] font-black uppercase tracking-widest bg-orange-100 text-orange-700 px-2 py-1 rounded-md">bloque paiement</span>}
                                            </div>
                                            {dispute.impact_summary && <p className="text-xs font-bold text-red-700 mt-2">{dispute.impact_summary}</p>}
                                        </button>
                                    ))}
                                    {disputes.length === 0 && (
                                        <p className="text-sm font-bold text-red-400">Aucun litige lié à cette facture.</p>
                                    )}
                                </div>
                            </div>

                            {invoice.notes && (
                                <div className="rounded-2xl bg-amber-50 border border-amber-100 p-5">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-amber-500 mb-2">Notes rapprochement</p>
                                    <p className="text-sm font-bold text-amber-900 whitespace-pre-line">{invoice.notes}</p>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

const SupplierDisputeDetailModal = ({ dispute, purchaseOrder, invoice, onClose, onOpenPO, onStart, onResolve }) => {
    const formatMoney = (amount) => Number(amount || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
    const [localDispute, setLocalDispute] = useState(dispute);
    const [attachmentFile, setAttachmentFile] = useState(null);
    const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
    useEffect(() => {
        setLocalDispute(dispute);
        setAttachmentFile(null);
    }, [dispute]);
    const attachments = localDispute.attachments || [];
    const events = localDispute.events || [];
    const isOpen = ['OPEN', 'IN_PROGRESS'].includes(localDispute.status);
    const quantityGap = localDispute.expected_quantity != null && localDispute.received_quantity != null
        ? Number(localDispute.expected_quantity || 0) - Number(localDispute.received_quantity || 0)
        : null;
    const priceGap = localDispute.expected_unit_price != null && localDispute.invoiced_unit_price != null
        ? Number(localDispute.invoiced_unit_price || 0) - Number(localDispute.expected_unit_price || 0)
        : null;
    const statusTone = localDispute.status === 'RESOLVED'
        ? 'bg-emerald-50 border-emerald-100 text-emerald-700'
        : localDispute.status === 'IN_PROGRESS'
            ? 'bg-blue-50 border-blue-100 text-blue-700'
            : 'bg-red-50 border-red-100 text-red-700';
    const proofRequired = ['QUALITY', 'QUANTITY'].includes(localDispute.category);
    const canResolve = !proofRequired || attachments.length > 0;
    const uploadAttachment = async () => {
        if (!attachmentFile) return;
        setIsUploadingAttachment(true);
        try {
            const form = new FormData();
            form.append('file', attachmentFile);
            const response = await api.post(`/v2/purchases/disputes/${localDispute.id}/attachments`, form, {
                headers: { 'Content-Type': 'multipart/form-data' },
            });
            setLocalDispute(response.data);
            setAttachmentFile(null);
        } catch (err) {
            alert(err.response?.data?.detail || "Erreur lors de l'ajout de la preuve.");
        } finally {
            setIsUploadingAttachment(false);
        }
    };
    const deleteAttachment = async (attachmentId) => {
        if (!window.confirm("Supprimer cette preuve du litige ?")) return;
        try {
            const response = await api.delete(`/v2/purchases/disputes/${localDispute.id}/attachments/${attachmentId}`);
            setLocalDispute(response.data);
        } catch (err) {
            alert(err.response?.data?.detail || "Erreur lors de la suppression de la preuve.");
        }
    };
    const resolveFromModal = async () => {
        if (!canResolve) {
            alert("Ajoutez au moins une preuve avant de résoudre un litige qualité ou quantité.");
            return;
        }
        try {
            const resolved = await onResolve?.(localDispute.id);
            if (resolved) onClose();
        } catch (err) {
            alert(err.response?.data?.detail || "Erreur lors de la résolution du litige.");
        }
    };

    return (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-3xl shadow-2xl max-w-6xl w-full border border-slate-100 max-h-[92vh] overflow-hidden flex flex-col">
                <div className="px-8 py-6 bg-red-950 text-white flex justify-between items-start gap-6">
                    <div>
                        <p className="text-[10px] font-black uppercase tracking-widest text-red-200 mb-2">Fiche litige fournisseur</p>
                        <h3 className="font-black text-3xl">{localDispute.title}</h3>
                        <p className="text-sm font-bold text-red-100 mt-1">
                            {localDispute.supplier} · {localDispute.reference}
                        </p>
                    </div>
                    <div className="flex items-start gap-3">
                        {purchaseOrder?.id && (
                            <button onClick={() => onOpenPO(purchaseOrder.id)} className="px-4 py-3 rounded-xl bg-white/10 border border-white/10 text-white font-black text-sm hover:bg-white/20">
                                Ouvrir le bon
                            </button>
                        )}
                        <button onClick={onClose} className="text-red-100 hover:bg-white/10 p-2 rounded-full"><X className="w-5 h-5"/></button>
                    </div>
                </div>

                <div className="flex-1 overflow-y-auto bg-slate-50 p-8 space-y-6">
                    <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
                        <div className={`rounded-2xl border p-5 ${statusTone}`}>
                            <p className="text-[10px] font-black uppercase tracking-widest opacity-70">Statut</p>
                            <p className="text-3xl font-black mt-2">{localDispute.status}</p>
                        </div>
                        <div className="rounded-2xl bg-white border border-slate-200 p-5">
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Catégorie</p>
                            <p className="text-2xl font-black text-slate-950 mt-2">{localDispute.category}</p>
                        </div>
                        <div className="rounded-2xl bg-orange-50 border border-orange-100 p-5">
                            <p className="text-[10px] font-black uppercase tracking-widest text-orange-500">Sévérité</p>
                            <p className="text-2xl font-black text-orange-700 mt-2">{localDispute.severity}</p>
                        </div>
                        <div className="rounded-2xl bg-slate-900 text-white p-5">
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Action attendue</p>
                            <p className="text-xl font-black mt-2">{localDispute.expected_action || 'À définir'}</p>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-[1.1fr_0.9fr] gap-6">
                        <div className="space-y-6">
                            <div className="rounded-2xl bg-white border border-slate-200 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Impact opérationnel</p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div className={`rounded-xl border p-4 ${localDispute.blocks_receipt ? 'bg-red-50 border-red-100' : 'bg-slate-50 border-slate-100'}`}>
                                        <p className={`text-[10px] font-black uppercase tracking-widest ${localDispute.blocks_receipt ? 'text-red-500' : 'text-slate-400'}`}>Réception</p>
                                        <p className={`font-black mt-1 ${localDispute.blocks_receipt ? 'text-red-700' : 'text-slate-700'}`}>
                                            {localDispute.blocks_receipt ? 'Bloquée' : 'Non bloquée'}
                                        </p>
                                    </div>
                                    <div className={`rounded-xl border p-4 ${localDispute.blocks_payment ? 'bg-orange-50 border-orange-100' : 'bg-slate-50 border-slate-100'}`}>
                                        <p className={`text-[10px] font-black uppercase tracking-widest ${localDispute.blocks_payment ? 'text-orange-500' : 'text-slate-400'}`}>Paiement</p>
                                        <p className={`font-black mt-1 ${localDispute.blocks_payment ? 'text-orange-700' : 'text-slate-700'}`}>
                                            {localDispute.blocks_payment ? 'Bloqué' : 'Non bloqué'}
                                        </p>
                                    </div>
                                </div>
                                {localDispute.impact_summary && (
                                    <div className="mt-4 rounded-xl bg-red-50 border border-red-100 p-4">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-red-500 mb-1">Résumé impact</p>
                                        <p className="font-bold text-red-950">{localDispute.impact_summary}</p>
                                    </div>
                                )}
                                {localDispute.description && (
                                    <div className="mt-4 rounded-xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1">Description</p>
                                        <p className="font-bold text-slate-700 whitespace-pre-line">{localDispute.description}</p>
                                    </div>
                                )}
                            </div>

                            <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                                <div className="px-5 py-4 border-b border-slate-100">
                                    <h4 className="font-black text-slate-900">Écarts constatés</h4>
                                    <p className="text-xs font-bold text-slate-500">Quantité, prix et correction attendue.</p>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-5">
                                    <div className="rounded-xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Qté attendue</p>
                                        <p className="font-black text-xl text-slate-900 mt-1">{localDispute.expected_quantity ?? '-'}</p>
                                    </div>
                                    <div className="rounded-xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Qté reçue</p>
                                        <p className="font-black text-xl text-slate-900 mt-1">{localDispute.received_quantity ?? '-'}</p>
                                    </div>
                                    <div className="rounded-xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Prix attendu</p>
                                        <p className="font-black text-xl text-slate-900 mt-1">{localDispute.expected_unit_price != null ? formatMoney(localDispute.expected_unit_price) : '-'}</p>
                                    </div>
                                    <div className="rounded-xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Prix facturé</p>
                                        <p className="font-black text-xl text-slate-900 mt-1">{localDispute.invoiced_unit_price != null ? formatMoney(localDispute.invoiced_unit_price) : '-'}</p>
                                    </div>
                                </div>
                                {(quantityGap !== null || priceGap !== null) && (
                                    <div className="px-5 pb-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        {quantityGap !== null && (
                                            <div className="rounded-xl bg-red-50 border border-red-100 p-4">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-red-500">Écart quantité</p>
                                                <p className="font-black text-red-700 mt-1">{quantityGap.toLocaleString('fr-FR')}</p>
                                            </div>
                                        )}
                                        {priceGap !== null && (
                                            <div className="rounded-xl bg-orange-50 border border-orange-100 p-4">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-orange-500">Écart prix unitaire</p>
                                                <p className="font-black text-orange-700 mt-1">{formatMoney(priceGap)}</p>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="space-y-6">
                            <div className="rounded-2xl bg-white border border-slate-200 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Documents liés</p>
                                <div className="space-y-3 text-sm font-bold text-slate-700">
                                    <div className="flex justify-between gap-4"><span>Bon fournisseur</span><span>{purchaseOrder?.reference || '-'}</span></div>
                                    <div className="flex justify-between gap-4"><span>Facture</span><span>{invoice?.supplier_reference || invoice?.reference || '-'}</span></div>
                                    <div className="flex justify-between gap-4"><span>Créé le</span><span>{localDispute.created_at ? new Date(localDispute.created_at).toLocaleDateString('fr-FR') : '-'}</span></div>
                                    <div className="flex justify-between gap-4"><span>Échéance</span><span>{localDispute.due_date ? new Date(localDispute.due_date).toLocaleDateString('fr-FR') : 'Non définie'}</span></div>
                                    <div className="flex justify-between gap-4"><span>Créé par</span><span>{localDispute.created_by || 'Système'}</span></div>
                                </div>
                            </div>

                            <div className="rounded-2xl bg-white border border-slate-200 p-5">
                                <div className="flex items-start justify-between gap-4 mb-4">
                                    <div>
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Preuves & documents</p>
                                        <p className="text-xs font-bold text-slate-500 mt-1">Photos, PDF, BL, facture ou note d'écart.</p>
                                    </div>
                                    {proofRequired && (
                                        <span className={`text-[9px] font-black uppercase tracking-widest px-2 py-1 rounded-md ${attachments.length ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                                            preuve obligatoire
                                        </span>
                                    )}
                                </div>
                                {localDispute.status !== 'RESOLVED' && (
                                    <div className="rounded-xl bg-slate-50 border border-dashed border-slate-300 p-4 mb-4">
                                        <input
                                            type="file"
                                            accept=".pdf,.png,.jpg,.jpeg,.webp,.txt"
                                            onChange={event => setAttachmentFile(event.target.files?.[0] || null)}
                                            className="block w-full text-sm font-bold text-slate-600 file:mr-4 file:rounded-lg file:border-0 file:bg-red-100 file:px-4 file:py-2 file:text-sm file:font-black file:text-red-700"
                                        />
                                        <button
                                            onClick={uploadAttachment}
                                            disabled={!attachmentFile || isUploadingAttachment}
                                            className="mt-3 w-full px-4 py-3 rounded-xl bg-red-600 disabled:bg-slate-300 text-white font-black hover:bg-red-500"
                                        >
                                            {isUploadingAttachment ? 'Ajout en cours...' : 'Ajouter la preuve'}
                                        </button>
                                    </div>
                                )}
                                <div className="space-y-2">
                                    {attachments.map(attachment => (
                                        <div key={attachment.id} className="rounded-xl bg-slate-50 border border-slate-100 p-3 flex items-center justify-between gap-3">
                                            <div>
                                                <p className="font-black text-slate-900">{attachment.original_filename}</p>
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                                                    {attachment.uploaded_by || 'Système'} · {attachment.uploaded_at ? new Date(attachment.uploaded_at).toLocaleDateString('fr-FR') : '-'} · {Math.ceil(Number(attachment.file_size || 0) / 1024)} Ko
                                                </p>
                                            </div>
                                            <div className="flex gap-2 shrink-0">
                                                <button onClick={() => downloadFileWithFeedback(`/v2/purchases/disputes/${localDispute.id}/attachments/${attachment.id}/download`, attachment.original_filename)} className="px-3 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 text-xs font-black hover:bg-slate-100">
                                                    Télécharger
                                                </button>
                                                {localDispute.status !== 'RESOLVED' && (
                                                    <button onClick={() => deleteAttachment(attachment.id)} className="px-3 py-2 rounded-lg bg-red-50 border border-red-100 text-red-700 text-xs font-black hover:bg-red-100">
                                                        Supprimer
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                    {attachments.length === 0 && (
                                        <p className="rounded-xl bg-amber-50 border border-amber-100 p-3 text-sm font-bold text-amber-800">
                                            Aucune preuve jointe. {proofRequired ? 'Une preuve est obligatoire avant résolution.' : 'Ajoutez une pièce si elle aide à comprendre le litige.'}
                                        </p>
                                    )}
                                </div>
                            </div>

                            <div className="rounded-2xl bg-white border border-slate-200 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Résolution</p>
                                {localDispute.status === 'RESOLVED' ? (
                                    <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-4">
                                        <p className="font-black text-emerald-800">Résolu le {localDispute.closed_at ? new Date(localDispute.closed_at).toLocaleDateString('fr-FR') : '-'}</p>
                                        <p className="text-xs font-bold text-emerald-700 mt-2 whitespace-pre-line">{localDispute.resolution_notes || 'Aucune note de résolution.'}</p>
                                    </div>
                                ) : (
                                    <div className="space-y-3">
                                        {localDispute.status === 'OPEN' && (
                                            <button onClick={async () => { const started = await onStart?.(localDispute.id); if (started) onClose(); }} className="w-full px-5 py-4 rounded-xl bg-blue-600 text-white font-black hover:bg-blue-500">
                                                Prendre en charge
                                            </button>
                                        )}
                                        <button onClick={resolveFromModal} disabled={!canResolve} className="w-full px-5 py-4 rounded-xl bg-emerald-600 disabled:bg-slate-300 text-white font-black hover:bg-emerald-500">
                                            Résoudre le litige
                                        </button>
                                        {!canResolve && (
                                            <p className="text-xs font-bold text-red-600">Ajoutez au moins une preuve avant résolution.</p>
                                        )}
                                    </div>
                                )}
                            </div>

                            <div className="rounded-2xl bg-white border border-slate-200 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Historique du litige</p>
                                <div className="space-y-3">
                                    {events.map(event => (
                                        <div key={event.id} className="pl-4 border-l-2 border-slate-200">
                                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{event.event_type} · {event.created_at ? new Date(event.created_at).toLocaleString('fr-FR') : '-'}</p>
                                            <p className="font-bold text-slate-800 mt-1">{event.message}</p>
                                            <p className="text-xs font-bold text-slate-400">{event.actor || 'Système'}</p>
                                        </div>
                                    ))}
                                    {events.length === 0 && (
                                        <p className="text-sm font-bold text-slate-400">Aucun événement historisé.</p>
                                    )}
                                </div>
                            </div>

                            <div className="rounded-2xl bg-amber-50 border border-amber-100 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-amber-600 mb-2">Règle métier</p>
                                <p className="text-sm font-bold text-amber-950">
                                    Un litige ouvert peut bloquer la réception ou le paiement. Une fois résolu, les actions associées redeviennent possibles selon le workflow du bon fournisseur.
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

const PurchaseDashboardOverview = ({ dashboard, supplierOperations = {}, setCurrentTab, setSelectedSupplierId, openPODetails, openSupplierInvoiceDetail, openSupplierDisputeDetail, handleRemindSupplier, disputes = [], purchaseNeedsSummary = {} }) => {
    const summary = dashboard?.summary || {};
    const supplierSummary = supplierOperations?.summary || {};
    const supplierRisks = supplierOperations?.top_risks || [];
    const supplierRecommendations = supplierOperations?.recommendations || [];
    const actions = dashboard?.actions || [];
    const paymentSchedule = dashboard?.payment_schedule || [];
    const cashOutForecast = dashboard?.cash_out_forecast || [];
    const formatMoney = (amount) => Number(amount || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
    const formatRate = (rate) => rate === null || rate === undefined ? '-' : `${Number(rate).toLocaleString('fr-FR')}%`;
    const openSupplier = (supplier) => {
        if (supplier?.supplier_id) {
            setSelectedSupplierId?.(supplier.supplier_id);
        }
        setCurrentTab('suppliers');
    };
    const netNeedsCount = purchaseNeedsSummary?.needs_count ?? 0;
    const blockedNeedsCount = purchaseNeedsSummary?.blocked_count ?? 0;
    const workflowCards = [
        {
            step: '1',
            title: 'Décider les besoins',
            detail: 'Stock, seuils, réservations et couverture fournisseur.',
            value: netNeedsCount,
            valueLabel: 'besoin(s) net(s)',
            tab: 'ai',
            tone: 'bg-indigo-50 border-indigo-100 text-indigo-700',
        },
        {
            step: '2',
            title: 'Valider les demandes',
            detail: 'Contrôler budget, fournisseur et conditions avant engagement.',
            value: summary.pending_requests || 0,
            valueLabel: 'à valider',
            tab: 'requests',
            tone: 'bg-amber-50 border-amber-100 text-amber-700',
        },
        {
            step: '3',
            title: 'Commander',
            detail: 'Suivre les bons ouverts, retards et conditions fournisseur.',
            value: summary.open_orders || 0,
            valueLabel: 'bon(s) ouvert(s)',
            tab: 'orders',
            tone: 'bg-blue-50 border-blue-100 text-blue-700',
        },
        {
            step: '4',
            title: 'Réceptionner',
            detail: 'Entrer le stock, rapprocher facture et bloquer les écarts.',
            value: summary.to_receive || 0,
            valueLabel: 'à réceptionner',
            tab: 'orders',
            tone: 'bg-emerald-50 border-emerald-100 text-emerald-700',
        },
        {
            step: '5',
            title: 'Traiter les blocages',
            detail: 'Fournisseurs, litiges, besoins non commandables et paiements.',
            value: (summary.open_disputes || 0) + blockedNeedsCount + (summary.supplier_invoices_blocked || 0),
            valueLabel: 'blocage(s)',
            tab: summary.open_disputes ? 'disputes' : blockedNeedsCount ? 'ai' : 'suppliers',
            tone: 'bg-rose-50 border-rose-100 text-rose-700',
        },
    ];
    const controlCards = [
        { label: 'Retards fournisseur', value: summary.late_orders || 0, tone: 'bg-red-50 border-red-100 text-red-700', tab: 'orders' },
        { label: 'Factures à rapprocher', value: summary.to_invoice || 0, tone: 'bg-orange-50 border-orange-100 text-orange-700', tab: 'orders' },
        { label: 'Factures à payer', value: summary.supplier_invoices_to_pay || 0, tone: 'bg-indigo-50 border-indigo-100 text-indigo-700', tab: 'orders' },
        { label: 'Hors conditions', value: summary.out_of_condition_orders || 0, tone: 'bg-yellow-50 border-yellow-100 text-yellow-700', tab: 'orders' },
    ];

    return (
        <div className="p-8 w-full space-y-6">
            <div className="bg-white rounded-3xl border border-slate-200 shadow-xl overflow-hidden">
                <div className="px-8 py-7 bg-slate-900 text-white flex flex-col 2xl:flex-row 2xl:items-start 2xl:justify-between gap-6">
                    <div>
                        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-300/20 text-blue-200 text-[10px] font-black uppercase tracking-widest mb-3">
                            <ShoppingCart className="w-3.5 h-3.5" /> Parcours achats & appro
                        </div>
                        <h2 className="text-3xl font-black tracking-tight">Transformer les besoins stock en commandes fiables</h2>
                        <p className="text-sm font-bold text-slate-300 mt-1">Décider quoi acheter, valider, commander, réceptionner, puis contrôler les écarts fournisseur.</p>
                    </div>
                    <div className="grid grid-cols-2 gap-3 min-w-[320px]">
                        <button onClick={() => setCurrentTab('ai')} className="rounded-2xl bg-white text-slate-950 px-5 py-4 text-left shadow-lg hover:bg-blue-50">
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Action départ</p>
                            <p className="font-black mt-1 flex items-center gap-2">Voir besoins nets <ArrowRight className="w-4 h-4" /></p>
                        </button>
                        <button onClick={() => setCurrentTab('orders')} className="rounded-2xl bg-white/10 border border-white/10 px-5 py-4 text-left hover:bg-white/15">
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Engagé HT</p>
                            <p className="font-black text-emerald-200 mt-1">{formatMoney(summary.amount_committed)}</p>
                        </button>
                    </div>
                </div>

                <div className="p-8">
                    <div className="rounded-3xl border border-blue-100 bg-blue-50/40 p-5">
                        <div className="flex flex-col xl:flex-row xl:items-end xl:justify-between gap-3 mb-5">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">Lecture métier</p>
                                <h3 className="text-2xl font-black text-slate-950 mt-1">Le bon ordre d'exécution</h3>
                                <p className="text-sm font-bold text-slate-600 mt-1">On part du besoin net, puis on engage uniquement ce qui est qualifié et réceptionnable.</p>
                            </div>
                            <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">Stock → besoin → demande → commande → réception → contrôle</p>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-5 gap-3">
                            {workflowCards.map(card => (
                                <button key={card.step} onClick={() => setCurrentTab(card.tab)} className={`text-left rounded-2xl border p-5 ${card.tone} hover:-translate-y-0.5 transition-transform`}>
                                    <div className="flex items-start justify-between gap-3">
                                        <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white shadow-sm text-sm font-black">{card.step}</span>
                                        <ArrowRight className="w-4 h-4 opacity-60" />
                                    </div>
                                    <h4 className="font-black text-slate-950 text-lg mt-4">{card.title}</h4>
                                    <p className="text-xs font-bold text-slate-600 mt-1 min-h-[42px]">{card.detail}</p>
                                    <p className="text-3xl font-black mt-4">{card.value}</p>
                                    <p className="text-[10px] font-black uppercase tracking-widest opacity-70">{card.valueLabel}</p>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="mt-6 grid grid-cols-2 xl:grid-cols-4 gap-4">
                        {controlCards.map(card => (
                            <button key={card.label} onClick={() => setCurrentTab(card.tab)} className={`text-left rounded-2xl border p-5 ${card.tone} hover:-translate-y-0.5 transition-transform`}>
                                <p className="text-[10px] font-black uppercase tracking-widest opacity-70">{card.label}</p>
                                <p className="text-3xl font-black mt-2">{card.value}</p>
                            </button>
                        ))}
                    </div>

                    <div className="mt-6 rounded-2xl border border-slate-200 bg-white overflow-hidden">
                        <div className="px-5 py-4 border-b border-slate-100 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Pilotage fournisseur opérationnel</p>
                                <h3 className="font-black text-slate-900 text-xl mt-1">Qui surveiller avant de commander, réceptionner ou payer ?</h3>
                                <p className="text-xs font-bold text-slate-500 mt-1">Score fournisseur, retards, litiges, fiabilité prix/quantités et montant bloqué.</p>
                            </div>
                            <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-center">
                                {[
                                    ['Score moyen', supplierSummary.average_score ?? '-', 'text-emerald-700'],
                                    ['À risque', supplierSummary.at_risk_suppliers || 0, 'text-orange-700'],
                                    ['Critiques', supplierSummary.critical_suppliers || 0, 'text-red-700'],
                                    ['Prix OK', formatRate(supplierSummary.price_match_rate), 'text-blue-700'],
                                    ['Bloqué', formatMoney(supplierSummary.amount_blocked), 'text-rose-700'],
                                ].map(([label, value, tone]) => (
                                    <div key={label} className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2">
                                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">{label}</p>
                                        <p className={`font-black mt-1 ${tone}`}>{value}</p>
                                    </div>
                                ))}
                            </div>
                        </div>

                        <div className="grid grid-cols-1 xl:grid-cols-[1.5fr_0.8fr] gap-0">
                            <div className="divide-y divide-slate-100 border-r border-slate-100">
                                {supplierRisks.slice(0, 5).map(supplier => (
                                    <button key={supplier.supplier} onClick={() => openSupplier(supplier)} className="w-full p-5 text-left hover:bg-slate-50 transition-colors flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg ${
                                                    supplier.score >= 85 ? 'bg-emerald-100 text-emerald-700'
                                                        : supplier.score >= 70 ? 'bg-orange-100 text-orange-700'
                                                            : 'bg-red-100 text-red-700'
                                                }`}>
                                                    Score {supplier.score} · {supplier.label}
                                                </span>
                                                {supplier.payment_blockers > 0 && <span className="text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg bg-rose-100 text-rose-700">paiement bloqué</span>}
                                                {supplier.late_orders > 0 && <span className="text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg bg-red-100 text-red-700">{supplier.late_orders} retard(s)</span>}
                                            </div>
                                            <h4 className="font-black text-slate-950 text-lg mt-2 truncate">{supplier.supplier}</h4>
                                            <p className="text-sm font-bold text-slate-500 mt-1">{supplier.recommendation}</p>
                                        </div>
                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0 text-center">
                                            <div className="rounded-xl bg-blue-50 border border-blue-100 px-3 py-2">
                                                <p className="text-[9px] font-black uppercase tracking-widest text-blue-400">Ouvertes</p>
                                                <p className="font-black text-blue-700">{supplier.open_orders}</p>
                                            </div>
                                            <div className="rounded-xl bg-rose-50 border border-rose-100 px-3 py-2">
                                                <p className="text-[9px] font-black uppercase tracking-widest text-rose-400">Litiges</p>
                                                <p className="font-black text-rose-700">{supplier.open_disputes}</p>
                                            </div>
                                            <div className="rounded-xl bg-emerald-50 border border-emerald-100 px-3 py-2">
                                                <p className="text-[9px] font-black uppercase tracking-widest text-emerald-500">Quantité</p>
                                                <p className="font-black text-emerald-700">{formatRate(supplier.quantity_conformity_rate)}</p>
                                            </div>
                                            <div className="rounded-xl bg-slate-900 text-white px-3 py-2">
                                                <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">À payer</p>
                                                <p className="font-black">{formatMoney(supplier.amount_to_pay)}</p>
                                            </div>
                                        </div>
                                    </button>
                                ))}
                                {supplierRisks.length === 0 && (
                                    <div className="p-8 text-center text-slate-400 font-bold">Aucun fournisseur à risque détecté.</div>
                                )}
                            </div>
                            <div className="p-5 bg-slate-50">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">Recommandations système</p>
                                <div className="space-y-3">
                                    {supplierRecommendations.map(recommendation => (
                                        <button
                                            key={recommendation.code}
                                            onClick={() => {
                                                if (recommendation.code === 'PAYMENT_BLOCKERS') setCurrentTab('disputes');
                                                else if (recommendation.code === 'LATE_SUPPLIERS') setCurrentTab('orders');
                                                else setCurrentTab('suppliers');
                                            }}
                                            className={`w-full rounded-xl border p-4 text-left ${
                                                recommendation.enabled
                                                    ? 'bg-white border-slate-200 text-slate-900 hover:border-slate-300'
                                                    : 'bg-white/60 border-slate-100 text-slate-400'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between gap-3">
                                                <span className="font-black">{recommendation.label}</span>
                                                <span className={`text-[10px] font-black px-2 py-1 rounded-lg ${recommendation.enabled ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-400'}`}>
                                                    {recommendation.count}
                                                </span>
                                            </div>
                                        </button>
                                    ))}
                                    <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-4">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Lecture rapide</p>
                                        <p className="text-sm font-bold text-emerald-950 mt-1">
                                            Priorité : litiges bloquants → retards → écarts prix → fournisseurs sous 70.
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="mt-6 grid grid-cols-1 xl:grid-cols-[0.9fr_1.4fr] gap-6">
                        <div className="rounded-2xl bg-slate-900 text-white p-5 shadow-lg">
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Cash-out prévisionnel</p>
                            <h3 className="font-black text-2xl mt-1">Décaissements fournisseur</h3>
                            <div className="mt-5 grid grid-cols-3 gap-3">
                                {cashOutForecast.map(item => (
                                    <div key={item.days} className="rounded-xl bg-white/10 border border-white/10 p-3">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{item.label}</p>
                                        <p className="font-black text-lg mt-1">{formatMoney(item.amount)}</p>
                                    </div>
                                ))}
                                {cashOutForecast.length === 0 && (
                                    <div className="col-span-3 rounded-xl bg-white/10 border border-white/10 p-4 text-sm font-bold text-slate-300">
                                        Aucun décaissement fournisseur prévisible.
                                    </div>
                                )}
                            </div>
                            <div className="mt-4 grid grid-cols-2 gap-3 text-sm font-black">
                                <div className="rounded-xl bg-red-500/10 border border-red-300/20 p-3 text-red-100">
                                    <p className="text-[10px] uppercase tracking-widest opacity-70">En retard</p>
                                    <p>{formatMoney(summary.amount_overdue)} · {summary.supplier_invoices_overdue || 0} facture(s)</p>
                                </div>
                                <div className="rounded-xl bg-rose-500/10 border border-rose-300/20 p-3 text-rose-100">
                                    <p className="text-[10px] uppercase tracking-widest opacity-70">Bloqué litige</p>
                                    <p>{formatMoney(summary.amount_blocked)} · {summary.supplier_invoices_blocked || 0} facture(s)</p>
                                </div>
                            </div>
                        </div>

                        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                                <div>
                                    <h3 className="font-black text-slate-900">Factures fournisseur à payer</h3>
                                    <p className="text-xs font-bold text-slate-500">Échéances, retards et blocages avant paiement.</p>
                                </div>
                                <span className="text-xs font-black text-slate-400">{paymentSchedule.length} ligne(s)</span>
                            </div>
                            <div className="divide-y divide-slate-100 max-h-[320px] overflow-y-auto">
                                {paymentSchedule.slice(0, 8).map(invoice => (
                                    <div key={invoice.invoice_id} className="p-4 flex items-center justify-between gap-4">
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg ${
                                                    invoice.is_blocked ? 'bg-rose-100 text-rose-700'
                                                        : invoice.is_overdue ? 'bg-red-100 text-red-700'
                                                            : 'bg-indigo-100 text-indigo-700'
                                                }`}>
                                                    {invoice.is_blocked ? 'Bloqué' : invoice.is_overdue ? 'En retard' : 'À payer'}
                                                </span>
                                                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                                                    {invoice.due_date ? new Date(invoice.due_date).toLocaleDateString('fr-FR') : 'Sans échéance'}
                                                </span>
                                            </div>
                                            <h4 className="font-black text-slate-900 mt-2">{invoice.supplier}</h4>
                                            <p className="text-xs font-bold text-slate-500">
                                                {invoice.supplier_reference || invoice.reference}
                                                {invoice.blocker_references?.length ? ` · litige ${invoice.blocker_references.join(', ')}` : ''}
                                            </p>
                                        </div>
                                        <div className="text-right shrink-0">
                                            <p className="font-black text-slate-900">{formatMoney(invoice.remaining_amount)}</p>
                                            {invoice.purchase_order_id && (
                                                <button onClick={() => openSupplierInvoiceDetail(invoice)} className="mt-2 px-3 py-2 rounded-xl bg-slate-900 text-white font-black text-xs hover:bg-slate-800">
                                                    Fiche facture
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                                {paymentSchedule.length === 0 && (
                                    <div className="p-8 text-center text-slate-400 font-bold">Aucune facture fournisseur à payer.</div>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="mt-8 grid grid-cols-1 xl:grid-cols-[1.4fr_0.8fr] gap-6">
                        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                                <div>
                                    <h3 className="font-black text-slate-900">Actions prioritaires</h3>
                                    <p className="text-xs font-bold text-slate-500">Les lignes viennent des commandes, demandes, litiges et factures à rapprocher.</p>
                                </div>
                                <span className="text-xs font-black text-slate-400">{actions.length} action(s)</span>
                            </div>
                            <div className="divide-y divide-slate-100">
                                {actions.slice(0, 10).map(action => (
                                    <div key={`${action.type}-${action.reference}-${action.purchase_order_id || action.purchase_request_id || action.dispute_id}`} className="p-5 flex items-center justify-between gap-4">
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg ${
                                                    action.type === 'LATE' ? 'bg-red-100 text-red-700'
                                                        : action.type === 'INVOICE' ? 'bg-orange-100 text-orange-700'
                                                            : action.type === 'DISPUTE' ? 'bg-rose-100 text-rose-700'
                                                                : 'bg-slate-100 text-slate-600'
                                                }`}>
                                                    {action.type}
                                                </span>
                                                {(action.late_days > 0 || action.overdue_days > 0) && <span className="text-[10px] font-black text-red-600">{action.late_days || action.overdue_days} jour(s) retard</span>}
                                            </div>
                                            <h4 className="font-black text-slate-900 mt-2">{action.label}</h4>
                                            <p className="text-xs font-bold text-slate-500">
                                                {action.supplier || 'Achats'} · {action.reference}
                                                {action.remaining_amount ? ` · ${formatMoney(action.remaining_amount)}` : ''}
                                            </p>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            {action.type === 'LATE' && action.purchase_order_id && (
                                                <button onClick={() => handleRemindSupplier(action.purchase_order_id)} className="px-3 py-2 rounded-xl bg-amber-100 text-amber-800 font-black text-xs hover:bg-amber-200">
                                                    Relancer
                                                </button>
                                            )}
                                            {action.type === 'DISPUTE' && action.dispute_id ? (
                                                <button onClick={() => {
                                                    const dispute = disputes.find(item => item.id === action.dispute_id);
                                                    if (dispute) openSupplierDisputeDetail?.(dispute);
                                                    else setCurrentTab('disputes');
                                                }} className="px-3 py-2 rounded-xl bg-red-600 text-white font-black text-xs hover:bg-red-500">
                                                    Fiche litige
                                                </button>
                                            ) : action.purchase_order_id ? (
                                                <button onClick={() => openPODetails(action.purchase_order_id)} className="px-3 py-2 rounded-xl bg-slate-900 text-white font-black text-xs hover:bg-slate-800">
                                                    Ouvrir
                                                </button>
                                            ) : (
                                                <button onClick={() => setCurrentTab(action.type === 'REQUEST' ? 'requests' : 'suppliers')} className="px-3 py-2 rounded-xl bg-slate-900 text-white font-black text-xs hover:bg-slate-800">
                                                    Traiter
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                                {actions.length === 0 && (
                                    <div className="p-8 text-center text-slate-400 font-bold">Aucune action fournisseur urgente.</div>
                                )}
                            </div>
                        </div>

                        <div className="space-y-4">
                            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Règle métier</p>
                                <h3 className="font-black text-slate-900">On ne paie que ce qui est reçu.</h3>
                                <p className="text-sm font-bold text-slate-600 mt-2">Le rapprochement facture fournisseur reste bloqué par les quantités réceptionnées. Les retards et litiges doivent être visibles avant paiement.</p>
                            </div>
                            <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-5">
                                <p className="text-[10px] font-black uppercase tracking-widest text-emerald-500 mb-2">Raccourcis</p>
                                <div className="grid grid-cols-1 gap-2">
                                    <button onClick={() => setCurrentTab('requests')} className="rounded-xl bg-white border border-emerald-100 px-4 py-3 text-left font-black text-emerald-800">Voir les demandes d'achat</button>
                                    <button onClick={() => setCurrentTab('orders')} className="rounded-xl bg-white border border-emerald-100 px-4 py-3 text-left font-black text-emerald-800">Voir les bons fournisseur</button>
                                    <button onClick={() => setCurrentTab('suppliers')} className="rounded-xl bg-white border border-emerald-100 px-4 py-3 text-left font-black text-emerald-800">Voir les fournisseurs</button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

const SupplierDisputesBoard = ({ disputes = [], purchases = [], openSupplierDisputeDetail, openDisputeModal, onStartDispute, onResolveDispute }) => {
    const [statusFilter, setStatusFilter] = useState('open');
    const [impactFilter, setImpactFilter] = useState('all');
    const formatDate = (date) => date ? new Date(date).toLocaleDateString('fr-FR') : '-';
    const purchaseById = new Map(purchases.map(po => [po.id, po]));
    const openDisputes = disputes.filter(isSupplierDisputeOpen);
    const overdueDisputes = disputes.filter(isSupplierDisputeOverdue);
    const receiptBlockers = openDisputes.filter(dispute => dispute.blocks_receipt);
    const paymentBlockers = openDisputes.filter(dispute => dispute.blocks_payment);
    const resolvedDisputes = disputes.filter(dispute => dispute.status === 'RESOLVED');
    const inProgressDisputes = disputes.filter(dispute => dispute.status === 'IN_PROGRESS');
    const filteredDisputes = disputes
        .filter(dispute => {
            if (statusFilter === 'open') return isSupplierDisputeOpen(dispute);
            if (statusFilter === 'overdue') return isSupplierDisputeOverdue(dispute);
            if (statusFilter === 'resolved') return dispute.status === 'RESOLVED';
            return true;
        })
        .filter(dispute => {
            if (impactFilter === 'receipt') return dispute.blocks_receipt;
            if (impactFilter === 'payment') return dispute.blocks_payment;
            if (impactFilter === 'critical') return ['HIGH', 'CRITICAL'].includes(dispute.severity);
            return true;
        })
        .sort((a, b) => {
            if (isSupplierDisputeOverdue(a) !== isSupplierDisputeOverdue(b)) return isSupplierDisputeOverdue(a) ? -1 : 1;
            if (a.status !== b.status) return a.status === 'OPEN' ? -1 : 1;
            return new Date(b.created_at || 0) - new Date(a.created_at || 0);
        });

    const kpis = [
        { label: 'Ouverts', value: openDisputes.length, tone: 'bg-red-50 border-red-100 text-red-700' },
        { label: 'En retard', value: overdueDisputes.length, tone: 'bg-orange-50 border-orange-100 text-orange-700' },
        { label: 'Bloque réception', value: receiptBlockers.length, tone: 'bg-rose-50 border-rose-100 text-rose-700' },
        { label: 'Bloque paiement', value: paymentBlockers.length, tone: 'bg-amber-50 border-amber-100 text-amber-700' },
        { label: 'En traitement', value: inProgressDisputes.length, tone: 'bg-blue-50 border-blue-100 text-blue-700' },
        { label: 'Résolus', value: resolvedDisputes.length, tone: 'bg-emerald-50 border-emerald-100 text-emerald-700' },
    ];

    return (
        <div className="p-8 w-full space-y-6">
            <div className="rounded-3xl bg-red-950 text-white border border-red-900 shadow-xl overflow-hidden">
                <div className="p-8 flex flex-col xl:flex-row xl:items-start xl:justify-between gap-6">
                    <div>
                        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-red-500/10 border border-red-300/20 text-red-100 text-[10px] font-black uppercase tracking-widest mb-3">
                            <AlertTriangle className="w-3.5 h-3.5" /> Pilotage litiges fournisseur
                        </div>
                        <h2 className="text-3xl font-black tracking-tight">Écarts, blocages et résolutions</h2>
                        <p className="text-sm font-bold text-red-100 mt-1">Suivre ce qui bloque les réceptions, les paiements et la qualité fournisseur.</p>
                    </div>
                    <button onClick={() => openDisputeModal({})} className="px-5 py-4 rounded-2xl bg-white text-red-950 font-black shadow-lg hover:bg-red-50 flex items-center gap-2">
                        <Plus className="w-5 h-5" /> Déclarer un litige
                    </button>
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 border-t border-white/10">
                    {kpis.map(kpi => (
                        <div key={kpi.label} className="p-5 border-r border-white/10 last:border-r-0">
                            <p className="text-[10px] font-black uppercase tracking-widest text-red-200">{kpi.label}</p>
                            <p className="text-4xl font-black mt-1">{kpi.value}</p>
                        </div>
                    ))}
                </div>
            </div>

            <div className="rounded-3xl bg-white border border-slate-200 shadow-xl overflow-hidden">
                <div className="px-6 py-5 border-b border-slate-100 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
                    <div>
                        <h3 className="font-black text-2xl text-slate-900">File litiges</h3>
                        <p className="text-sm font-bold text-slate-500">Priorisée par urgence, blocage et date de création.</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {[
                            ['open', 'Ouverts'],
                            ['overdue', 'En retard'],
                            ['resolved', 'Résolus'],
                            ['all', 'Tous'],
                        ].map(([value, label]) => (
                            <button key={value} onClick={() => setStatusFilter(value)} className={`px-4 py-2 rounded-xl text-xs font-black border ${statusFilter === value ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>
                                {label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap gap-2">
                    {[
                        ['all', 'Tous impacts'],
                        ['receipt', 'Réception bloquée'],
                        ['payment', 'Paiement bloqué'],
                        ['critical', 'Sévérité élevée'],
                    ].map(([value, label]) => (
                        <button key={value} onClick={() => setImpactFilter(value)} className={`px-4 py-2 rounded-xl text-xs font-black border ${impactFilter === value ? 'bg-red-600 text-white border-red-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-red-50'}`}>
                            {label}
                        </button>
                    ))}
                </div>

                <div className="divide-y divide-slate-100">
                    {filteredDisputes.map(dispute => {
                        const po = purchaseById.get(dispute.purchase_order_id);
                        const overdue = isSupplierDisputeOverdue(dispute);
                        return (
                            <div key={dispute.id} className={`p-6 flex flex-col 2xl:flex-row 2xl:items-center 2xl:justify-between gap-5 ${overdue ? 'bg-red-50/60' : 'bg-white'}`}>
                                <button onClick={() => openSupplierDisputeDetail(dispute, po)} className="text-left flex-1">
                                    <div className="flex flex-wrap items-center gap-2 mb-2">
                                        <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg ${
                                            dispute.status === 'RESOLVED' ? 'bg-emerald-100 text-emerald-700'
                                                : dispute.status === 'IN_PROGRESS' ? 'bg-blue-100 text-blue-700'
                                                    : 'bg-red-100 text-red-700'
                                        }`}>
                                            {disputeStatusLabel(dispute.status)}
                                        </span>
                                        <span className="text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg bg-slate-100 text-slate-600">{disputeCategoryLabel(dispute.category)}</span>
                                        <span className="text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg bg-orange-100 text-orange-700">{disputeSeverityLabel(dispute.severity)}</span>
                                        {overdue && <span className="text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-lg bg-red-600 text-white">En retard</span>}
                                    </div>
                                    <h4 className="font-black text-xl text-slate-950">{dispute.title}</h4>
                                    <p className="text-sm font-bold text-slate-500 mt-1">
                                        {dispute.supplier} · {dispute.reference}
                                        {po?.reference ? ` · ${po.reference}` : ''}
                                    </p>
                                    {dispute.impact_summary && <p className="text-sm font-bold text-red-700 mt-2">{dispute.impact_summary}</p>}
                                </button>
                                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 2xl:w-[560px]">
                                    <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Échéance</p>
                                        <p className={`font-black mt-1 ${overdue ? 'text-red-700' : 'text-slate-800'}`}>{formatDate(dispute.due_date)}</p>
                                    </div>
                                    <div className={`rounded-xl border p-3 ${dispute.blocks_receipt ? 'bg-red-50 border-red-100' : 'bg-slate-50 border-slate-100'}`}>
                                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Réception</p>
                                        <p className={`font-black mt-1 ${dispute.blocks_receipt ? 'text-red-700' : 'text-slate-500'}`}>{dispute.blocks_receipt ? 'Bloquée' : 'OK'}</p>
                                    </div>
                                    <div className={`rounded-xl border p-3 ${dispute.blocks_payment ? 'bg-amber-50 border-amber-100' : 'bg-slate-50 border-slate-100'}`}>
                                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Paiement</p>
                                        <p className={`font-black mt-1 ${dispute.blocks_payment ? 'text-amber-700' : 'text-slate-500'}`}>{dispute.blocks_payment ? 'Bloqué' : 'OK'}</p>
                                    </div>
                                    <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Action</p>
                                        <p className="font-black mt-1 text-slate-800">{dispute.expected_action || 'À définir'}</p>
                                    </div>
                                </div>
                                <div className="flex flex-wrap gap-2 2xl:justify-end">
                                    <button onClick={() => openSupplierDisputeDetail(dispute, po)} className="px-4 py-3 rounded-xl bg-slate-900 text-white font-black text-sm hover:bg-slate-800">
                                        Fiche litige
                                    </button>
                                    {dispute.status === 'OPEN' && (
                                        <button onClick={() => onStartDispute(dispute.id)} className="px-4 py-3 rounded-xl bg-blue-100 text-blue-700 font-black text-sm hover:bg-blue-200">
                                            Prendre en charge
                                        </button>
                                    )}
                                    {dispute.status !== 'RESOLVED' && (
                                        <button onClick={() => onResolveDispute(dispute.id)} className="px-4 py-3 rounded-xl bg-emerald-100 text-emerald-700 font-black text-sm hover:bg-emerald-200">
                                            Résoudre
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                    {filteredDisputes.length === 0 && (
                        <div className="p-12 text-center text-slate-400">
                            <AlertTriangle className="w-12 h-12 mx-auto text-slate-200 mb-3" />
                            <p className="font-black text-lg">Aucun litige dans ce filtre.</p>
                            <p className="text-sm font-bold mt-1">Changez le filtre ou déclarez un nouveau litige fournisseur.</p>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

const PurchaseRequestsView = ({ requests, canApprove, canOrder, onApprove, onReject, onConvert }) => {
    const pending = requests.filter(request => request.status === 'PENDING_APPROVAL');
    const approved = requests.filter(request => request.status === 'APPROVED');
    const closed = requests.filter(request => ['CONVERTED', 'REJECTED', 'CANCELLED'].includes(request.status));

    const renderRequest = (request) => (
        <div key={request.id} className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-100 flex flex-wrap items-start justify-between gap-3">
                <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Demande d'achat</p>
                    <h3 className="text-xl font-black text-slate-900">{request.reference}</h3>
                    <p className="text-sm font-bold text-slate-500">{request.supplier} · demandé par {request.requested_by || 'Système'}</p>
                </div>
                <div className="text-right">
                    <span className={`inline-flex px-3 py-1 rounded-lg text-xs font-black ${
                        request.status === 'PENDING_APPROVAL' ? 'bg-amber-100 text-amber-700'
                            : request.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-700'
                                : request.status === 'CONVERTED' ? 'bg-blue-100 text-blue-700'
                                    : 'bg-red-100 text-red-700'
                    }`}>{request.status}</span>
                    <p className="mt-2 text-2xl font-black text-slate-900">{Number(request.total_amount || 0).toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</p>
                </div>
            </div>
            <div className="p-5 grid grid-cols-1 lg:grid-cols-[1fr_220px] gap-4">
                <div className="space-y-3">
                    {(request.lines || []).map(line => (
                        <div key={line.id} className="grid grid-cols-[1fr_80px_100px] gap-3 items-center rounded-xl bg-slate-50 border border-slate-100 p-3">
                            <div>
                                {line.need_priority && (
                                    <span className={`inline-flex mb-1 text-[10px] px-2 py-1 rounded-lg font-black uppercase tracking-widest ${priorityTone(line.need_priority).badge}`}>
                                        {priorityLabel(line.need_priority)}
                                    </span>
                                )}
                                <p className="font-black text-slate-900">{line.product_name}</p>
                                <p className="text-[10px] font-mono font-black text-slate-400 uppercase">{line.variant_ref}</p>
                                {line.need_reason && (
                                    <p className="mt-1 text-xs font-bold text-slate-500">{line.need_reason}</p>
                                )}
                            </div>
                            <div className="text-center">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Qté</p>
                                <p className="font-black text-slate-900">{Number(line.quantity || 0).toLocaleString('fr-FR')}</p>
                            </div>
                            <div className="text-right">
                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Total</p>
                                <p className="font-black text-slate-900">{Number(line.line_total || 0).toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}</p>
                            </div>
                        </div>
                    ))}
                </div>
                <aside className="rounded-2xl border border-slate-200 bg-white p-4 h-fit">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Contrôle achat</p>
                    <p className="mt-2 text-sm font-bold text-slate-600">{request.sensitivity_reason || 'Validation achat requise avant engagement fournisseur.'}</p>
                    {request.rejection_reason && (
                        <p className="mt-3 rounded-xl bg-red-50 border border-red-100 p-3 text-xs font-bold text-red-700">{request.rejection_reason}</p>
                    )}
                    <div className="mt-4 space-y-2">
                        {request.status === 'PENDING_APPROVAL' && (
                            <>
                                <button disabled={!canApprove} onClick={() => onApprove(request.id)} className="w-full py-3 rounded-xl bg-emerald-600 disabled:bg-slate-300 text-white font-black">Valider</button>
                                <button disabled={!canApprove} onClick={() => onReject(request.id)} className="w-full py-3 rounded-xl border border-red-200 text-red-600 disabled:text-slate-400 disabled:border-slate-200 font-black">Refuser</button>
                            </>
                        )}
                        {request.status === 'APPROVED' && (
                            <button disabled={!canOrder} onClick={() => onConvert(request)} className="w-full py-3 rounded-xl bg-blue-600 disabled:bg-slate-300 text-white font-black">Contrôler puis créer le bon fournisseur</button>
                        )}
                        {request.purchase_order_id && (
                            <p className="text-xs font-bold text-blue-700 bg-blue-50 rounded-xl p-3">Bon fournisseur lié #{request.purchase_order_id}</p>
                        )}
                    </div>
                </aside>
            </div>
        </div>
    );

    return (
        <div className="p-8 w-full">
            <div className="bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden">
                <div className="px-8 py-6 border-b border-slate-100 bg-slate-900 text-white">
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-300/20 text-amber-200 text-[10px] font-black uppercase tracking-widest mb-3">
                        <FileText className="w-3.5 h-3.5" /> Validation achats
                    </div>
                    <h2 className="text-3xl font-black tracking-tight">Demandes d'achat</h2>
                    <p className="text-sm font-medium text-slate-300 mt-1">Aucun engagement fournisseur sans validation quand l'achat est sensible.</p>
                </div>
                <div className="p-8 space-y-8">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="rounded-2xl bg-amber-50 border border-amber-100 p-5">
                            <p className="text-[10px] font-black text-amber-500 uppercase tracking-widest">À valider</p>
                            <p className="text-3xl font-black text-amber-700">{pending.length}</p>
                        </div>
                        <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-5">
                            <p className="text-[10px] font-black text-emerald-500 uppercase tracking-widest">Validées</p>
                            <p className="text-3xl font-black text-emerald-700">{approved.length}</p>
                        </div>
                        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-5">
                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Traitées</p>
                            <p className="text-3xl font-black text-slate-900">{closed.length}</p>
                        </div>
                    </div>
                    <div className="space-y-5">
                        {requests.map(renderRequest)}
                        {requests.length === 0 && (
                            <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-slate-50 py-20 flex flex-col items-center justify-center text-slate-400 font-black">
                                <CheckCircle className="w-12 h-12 mb-4 text-emerald-400" />
                                Aucune demande d'achat à traiter.
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

const SmartPurchasingView = ({ needs, groups, summary, loading, refetch, preparePOFromNeeds, openNeedQualification, canCreatePurchaseOrder }) => {
    const blockedNeeds = needs.filter(need => !need.can_order);
    const criticalNeeds = needs.filter(need => need.priority === 'CRITICAL');
    const urgentNeeds = needs.filter(need => need.priority === 'URGENT');
    const firstOrderableGroup = groups.find(group => group.orderable_count > 0);
    const priorityWeight = { CRITICAL: 0, URGENT: 1, TO_PLAN: 2, NORMAL: 3 };
    const sortedNeeds = [...needs].sort((a, b) => {
        const priorityGap = (priorityWeight[a.priority] ?? 9) - (priorityWeight[b.priority] ?? 9);
        if (priorityGap !== 0) return priorityGap;
        if (a.can_order !== b.can_order) return a.can_order ? -1 : 1;
        return Number(b.suggested_quantity || 0) - Number(a.suggested_quantity || 0);
    });
    const orderableNeeds = needs.filter(need => need.can_order);
    const firstNeed = sortedNeeds[0];
    const primaryActionLabel = canCreatePurchaseOrder ? 'Créer bon fournisseur' : 'Créer demande';
    const lineActionLabel = canCreatePurchaseOrder ? 'Commander' : 'Demander';
    const formatNumber = value => Number(value || 0).toLocaleString('fr-FR');
    const readyGroups = groups.filter(group => group.orderable_count > 0);
    const blockedGroups = groups.filter(group => group.orderable_count === 0);
    const firstOrderableNeed = orderableNeeds[0];
    const nextDecision = firstOrderableNeed || firstNeed;
    const selectedSupplier = firstOrderableGroup?.supplier || nextDecision?.supplier || 'Aucun fournisseur prêt';
    const selectedSupplierNeeds = firstOrderableGroup?.needs?.filter(need => need.can_order) || [];
    const selectedSupplierQuantity = selectedSupplierNeeds.reduce((total, need) => total + Number(need.suggested_quantity || 0), 0);
    const needsByPriority = [
        { label: 'Critiques', value: summary.critical_count ?? criticalNeeds.length, tone: 'bg-red-50 border-red-100 text-red-700' },
        { label: 'Urgents', value: summary.urgent_count ?? urgentNeeds.length, tone: 'bg-orange-50 border-orange-100 text-orange-700' },
        { label: 'Commandables', value: orderableNeeds.length, tone: 'bg-emerald-50 border-emerald-100 text-emerald-700' },
        { label: 'À qualifier', value: summary.blocked_count ?? blockedNeeds.length, tone: 'bg-amber-50 border-amber-100 text-amber-700' },
    ];
    const buildNeedSignals = need => [
        { label: 'Exploitable', value: formatNumber(need.current_stock), tone: Number(need.current_stock || 0) <= 0 ? 'text-red-700 bg-red-50 border-red-100' : 'text-emerald-700 bg-emerald-50 border-emerald-100' },
        { label: 'Seuil', value: formatNumber(need.min_threshold), tone: 'text-slate-700 bg-slate-50 border-slate-100' },
        Number(need.reserved_stock || 0) > 0 && { label: 'Réservé', value: formatNumber(need.reserved_stock), tone: 'text-blue-700 bg-blue-50 border-blue-100' },
        Number(need.incoming_purchase_quantity || 0) > 0 && { label: 'Déjà commandé', value: formatNumber(need.incoming_purchase_quantity), tone: 'text-emerald-700 bg-emerald-50 border-emerald-100' },
        Number(need.open_purchase_request_quantity || 0) > 0 && { label: 'Demande ouverte', value: formatNumber(need.open_purchase_request_quantity), tone: 'text-indigo-700 bg-indigo-50 border-indigo-100' },
        Number(need.unclear_stock_quantity || 0) > 0 && { label: 'Stock flou', value: formatNumber(need.unclear_stock_quantity), tone: 'text-amber-700 bg-amber-50 border-amber-100' },
    ].filter(Boolean);
    const decisionText = nextDecision?.can_order
        ? `Commander chez ${nextDecision.supplier} : besoin net +${formatNumber(nextDecision.suggested_quantity)}.`
        : nextDecision
            ? `Qualifier avant achat : ${nextDecision.blocked_reason || 'donnée fournisseur incomplète'}.`
            : 'Aucun besoin achat prioritaire.';
    const renderNeedRow = (need, index, compact = false) => {
        const handleNeedAction = need.can_order ? () => preparePOFromNeeds([need], need.supplier) : () => openNeedQualification?.(need);
        return (
        <div key={`${compact ? 'compact' : 'need'}-${need.variant_id}-${need.reference}-${index}`} className="px-5 py-4 bg-white hover:bg-slate-50 transition-colors">
            <div className="grid grid-cols-1 xl:grid-cols-[44px_1fr_160px_140px] gap-4 items-start">
                <div className="h-10 w-10 rounded-full bg-slate-900 text-white flex items-center justify-center font-black">{index + 1}</div>
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className={`text-[10px] px-2 py-1 rounded-lg font-black uppercase tracking-widest ${priorityTone(need.priority).badge}`}>
                            {priorityLabel(need.priority)}
                        </span>
                        <span className="text-[10px] px-2 py-1 rounded-lg font-black uppercase tracking-widest bg-slate-100 text-slate-500">{need.supplier}</span>
                        <span className={`text-[10px] px-2 py-1 rounded-lg font-black uppercase tracking-widest ${need.can_order ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                            {need.can_order ? 'Prêt à commander' : 'À qualifier'}
                        </span>
                    </div>
                    <h4 className="font-black text-slate-950 mt-2">{need.product_name}</h4>
                    <p className="text-xs font-bold text-slate-500">{need.reference} · {need.reason}</p>
                    {!compact && (
                        <div className="mt-3 flex flex-wrap gap-2">
                            {buildNeedSignals(need).map(signal => (
                                <span key={`${need.variant_id}-${signal.label}`} className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-[10px] font-black uppercase tracking-widest ${signal.tone}`}>
                                    {signal.label} <strong className="text-sm tracking-normal">{signal.value}</strong>
                                </span>
                            ))}
                        </div>
                    )}
                    {!need.can_order && (
                        <p className="mt-3 rounded-xl bg-amber-50 border border-amber-100 px-3 py-2 text-xs font-black text-amber-800">
                            Blocage : {need.blocked_reason || 'qualification fournisseur ou fiche article à compléter'}
                        </p>
                    )}
                </div>
                <div className="rounded-xl bg-indigo-50 border border-indigo-100 p-3">
                    <p className="text-[10px] font-black uppercase tracking-widest text-indigo-400">Besoin net</p>
                    <p className="text-xl font-black text-indigo-700">+{formatNumber(need.suggested_quantity)}</p>
                    <p className="text-[10px] font-bold text-indigo-500 mt-1">seuil + réservations - stock - achats</p>
                </div>
                <button
                    onClick={handleNeedAction}
                    disabled={!need.can_order && !openNeedQualification}
                    className={`px-4 py-3 rounded-xl font-black flex items-center justify-center gap-2 ${
                        need.can_order
                            ? 'bg-slate-900 text-white hover:bg-slate-800'
                            : 'bg-amber-100 text-amber-800 hover:bg-amber-200 border border-amber-200'
                    } disabled:bg-slate-200 disabled:text-slate-400`}
                >
                    {need.can_order ? lineActionLabel : 'Qualifier'} <ArrowRight className="w-4 h-4" />
                </button>
            </div>
        </div>
        );
    };

    return (
        <div className="p-8 w-full">
            <div className="bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden">
                <div className="px-8 py-6 border-b border-slate-100 bg-slate-900 text-white flex flex-col 2xl:flex-row 2xl:items-start 2xl:justify-between gap-6 relative overflow-hidden">
                    <div className="relative z-10">
                        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/10 border border-indigo-300/20 text-indigo-200 text-[10px] font-black uppercase tracking-widest mb-3">
                            <BrainCircuit className="w-3.5 h-3.5" /> Besoins nets achats
                        </div>
                        <h2 className="text-3xl font-black tracking-tight">Décider quoi acheter maintenant</h2>
                        <p className="text-sm font-medium text-slate-300 mt-1">
                            Priorité article, stock exploitable, fournisseur et action de commande dans le même écran.
                        </p>
                    </div>
                    <div className="relative z-10 flex flex-wrap items-center gap-3">
                        {firstOrderableGroup && (
                            <button
                                onClick={() => preparePOFromNeeds(firstOrderableGroup.needs.filter(need => need.can_order), firstOrderableGroup.supplier)}
                                className="px-5 py-4 rounded-2xl bg-white text-slate-950 font-black shadow-lg hover:bg-indigo-50 flex items-center gap-2"
                            >
                                <Plus className="w-5 h-5" /> {primaryActionLabel} prioritaire
                            </button>
                        )}
                        <button onClick={() => refetch()} className="px-4 py-3 rounded-xl bg-white/10 hover:bg-white/15 text-white font-black flex items-center gap-2">
                            <BrainCircuit className="w-4 h-4" /> Recalculer
                        </button>
                    </div>
                </div>

                <div className="p-8 space-y-8">
                    <div className="grid grid-cols-2 xl:grid-cols-6 gap-4">
                        <div className="rounded-2xl bg-slate-900 text-white p-5 shadow-lg">
                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Besoins</p>
                            <p className="text-3xl font-black">{summary.needs_count ?? needs.length}</p>
                        </div>
                        {needsByPriority.map(card => (
                            <div key={card.label} className={`rounded-2xl border p-5 ${card.tone}`}>
                                <p className="text-[10px] font-black uppercase tracking-widest opacity-70">{card.label}</p>
                                <p className="text-3xl font-black">{card.value}</p>
                            </div>
                        ))}
                        <div className="rounded-2xl bg-indigo-50 border border-indigo-100 p-5">
                            <p className="text-[10px] font-black text-indigo-500 uppercase tracking-widest">Fournisseurs</p>
                            <p className="text-3xl font-black text-indigo-700">{summary.suppliers_count ?? groups.length}</p>
                        </div>
                    </div>

                    {loading ? (
                        <div className="rounded-3xl border-2 border-dashed border-indigo-100 bg-indigo-50/40 py-20 flex flex-col items-center justify-center text-indigo-500 font-black">
                            <BrainCircuit className="w-12 h-12 animate-pulse mb-4" />
                            Calcul des besoins achats...
                        </div>
                    ) : needs.length === 0 ? (
                        <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-slate-50 py-20 flex flex-col items-center justify-center text-slate-400 font-black">
                            <CheckCircle className="w-12 h-12 mb-4 text-emerald-400" />
                            Aucun achat prioritaire détecté.
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 2xl:grid-cols-[1fr_380px] gap-6">
                            <div className="space-y-5">
                                <div className="rounded-3xl border border-indigo-100 bg-indigo-50 overflow-hidden">
                                    <div className="px-6 py-5 grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-5 items-center">
                                        <div>
                                            <p className="text-[10px] font-black uppercase tracking-widest text-indigo-500">Décision immédiate</p>
                                            <h3 className="text-2xl font-black text-slate-950 mt-1">{decisionText}</h3>
                                            <p className="text-sm font-bold text-slate-600 mt-2">
                                                L'écran part des besoins nets, sépare ce qui est commandable de ce qui doit être qualifié, puis garde la commande modifiable par l'acheteur.
                                            </p>
                                        </div>
                                        <div className="rounded-2xl bg-white border border-indigo-100 p-4 shadow-sm">
                                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Fournisseur prioritaire</p>
                                            <p className="text-xl font-black text-slate-950 mt-1 truncate">{selectedSupplier}</p>
                                            <div className="mt-3 grid grid-cols-2 gap-2">
                                                <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                                                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Lignes</p>
                                                    <p className="text-2xl font-black text-slate-950">{formatNumber(selectedSupplierNeeds.length)}</p>
                                                </div>
                                                <div className="rounded-xl bg-indigo-50 border border-indigo-100 p-3">
                                                    <p className="text-[10px] font-black uppercase tracking-widest text-indigo-400">Qté</p>
                                                    <p className="text-2xl font-black text-indigo-700">+{formatNumber(selectedSupplierQuantity)}</p>
                                                </div>
                                            </div>
                                            {firstOrderableGroup && (
                                                <button
                                                    onClick={() => preparePOFromNeeds(selectedSupplierNeeds, firstOrderableGroup.supplier)}
                                                    className="mt-4 w-full px-4 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-black flex items-center justify-center gap-2"
                                                >
                                                    <Plus className="w-4 h-4" /> Préparer maintenant
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="rounded-3xl border border-slate-200 bg-slate-50 overflow-hidden">
                                    <div className="px-5 py-4 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
                                        <div>
                                            <p className="text-[10px] font-black uppercase tracking-widest text-blue-500">File intelligente</p>
                                            <h3 className="text-xl font-black text-slate-950">À traiter dans cet ordre</h3>
                                        </div>
                                        <p className="text-xs font-black text-slate-400">{sortedNeeds.length} ligne(s) calculée(s)</p>
                                    </div>
                                    <div className="divide-y divide-slate-200">
                                        {sortedNeeds.slice(0, 8).map((need, index) => renderNeedRow(need, index))}
                                    </div>
                                </div>

                                {readyGroups.length > 0 && (
                                    <div className="rounded-3xl border border-emerald-100 bg-emerald-50/40 overflow-hidden">
                                        <div className="px-5 py-4 border-b border-emerald-100">
                                            <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Prêt à transformer</p>
                                            <h3 className="text-xl font-black text-slate-950">Fournisseurs commandables</h3>
                                        </div>
                                        <div className="divide-y divide-emerald-100">
                                            {readyGroups.map(group => {
                                                const orderableGroupNeeds = group.needs.filter(need => need.can_order);
                                                const totalQuantity = orderableGroupNeeds.reduce((total, need) => total + Number(need.suggested_quantity || 0), 0);
                                                return (
                                                    <div key={`ready-${group.supplier}`} className="px-5 py-4 bg-white/80 grid grid-cols-1 xl:grid-cols-[1fr_160px_170px] gap-4 items-center">
                                                        <div>
                                                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Fournisseur</p>
                                                            <h3 className="text-xl font-black text-slate-900 flex items-center gap-2 mt-1">
                                                                <Truck className="w-5 h-5 text-emerald-600" /> {group.supplier}
                                                            </h3>
                                                            <p className="text-sm font-bold text-slate-500 mt-1">
                                                                {orderableGroupNeeds.length} ligne(s) prêtes, {blockedGroups.length > 0 ? 'les blocages restent séparés.' : 'aucun blocage fournisseur prioritaire.'}
                                                            </p>
                                                        </div>
                                                        <div className="rounded-xl bg-white border border-emerald-100 p-3">
                                                            <p className="text-[10px] font-black uppercase tracking-widest text-emerald-500">À acheter</p>
                                                            <p className="text-2xl font-black text-emerald-700">+{formatNumber(totalQuantity)}</p>
                                                        </div>
                                                        <button
                                                            onClick={() => preparePOFromNeeds(orderableGroupNeeds, group.supplier)}
                                                            className="px-4 py-3 rounded-xl bg-emerald-600 text-white font-black hover:bg-emerald-500 flex items-center justify-center gap-2"
                                                        >
                                                            <Plus className="w-4 h-4" /> {primaryActionLabel}
                                                        </button>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}

                                {blockedGroups.length > 0 && (
                                    <div className="rounded-3xl border border-amber-100 bg-amber-50/50 overflow-hidden">
                                        <div className="px-5 py-4 border-b border-amber-100">
                                            <p className="text-[10px] font-black uppercase tracking-widest text-amber-600">À rendre commandable</p>
                                            <h3 className="text-xl font-black text-slate-950">Blocages par fournisseur ou fiche article</h3>
                                        </div>
                                        <div className="divide-y divide-amber-100">
                                            {blockedGroups.map(group => (
                                                <div key={`blocked-${group.supplier}`} className="bg-white/85">
                                                    <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                                                        <div>
                                                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Qualification requise</p>
                                                            <h3 className="text-xl font-black text-slate-900 flex items-center gap-2 mt-1">
                                                                <AlertTriangle className="w-5 h-5 text-amber-600" /> {group.supplier}
                                                            </h3>
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            {group.critical_count > 0 && <span className="px-3 py-1 rounded-lg bg-red-100 text-red-700 text-xs font-black">{group.critical_count} critique(s)</span>}
                                                            <span className="px-3 py-1 rounded-lg bg-amber-100 text-amber-700 text-xs font-black">{group.needs.length} ligne(s) bloquée(s)</span>
                                                        </div>
                                                    </div>
                                                    <div className="divide-y divide-amber-100">
                                                        {group.needs.slice(0, 4).map((need, index) => renderNeedRow(need, index, true))}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>

                            <aside className="space-y-4">
                                {firstNeed && (
                                    <div className="rounded-2xl border border-indigo-100 bg-indigo-50 p-5 shadow-sm">
                                        <p className="text-[10px] font-black uppercase tracking-widest text-indigo-500">Prochaine décision</p>
                                        <h4 className="font-black text-slate-950 text-lg mt-2">{firstNeed.product_name}</h4>
                                        <p className="text-xs font-bold text-slate-500 mt-1">{firstNeed.reference}</p>
                                        <div className="mt-4 grid grid-cols-2 gap-2">
                                            <div className="rounded-xl bg-white border border-indigo-100 p-3">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Fournisseur</p>
                                                <p className="font-black text-slate-900 mt-1 truncate">{firstNeed.supplier}</p>
                                            </div>
                                            <div className="rounded-xl bg-white border border-indigo-100 p-3">
                                                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">À acheter</p>
                                                <p className="font-black text-indigo-700 mt-1">+{Number(firstNeed.suggested_quantity || 0).toLocaleString('fr-FR')}</p>
                                            </div>
                                        </div>
                                        <p className="text-sm font-bold text-indigo-900 mt-4">{firstNeed.reason}</p>
                                        {!firstNeed.can_order && (
                                            <p className="mt-3 rounded-xl bg-red-50 border border-red-100 p-3 text-xs font-black text-red-700">
                                                À qualifier avant commande : {firstNeed.blocked_reason}
                                            </p>
                                        )}
                                    </div>
                                )}
                                <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                                    <h4 className="font-black text-slate-900 flex items-center gap-2 mb-4">
                                        <Layers className="w-5 h-5 text-indigo-500" /> Règle de calcul
                                    </h4>
                                    <div className="space-y-3 text-sm font-bold text-slate-600">
                                        <p>Le besoin part du stock disponible, des seuils mini et des futures réservations quand l’API les fournit.</p>
                                        <p>Les articles brouillons, sans fournisseur ou avec fournisseur bloqué restent visibles mais non commandables.</p>
                                        <p>La commande générée reste modifiable : prix, remises, dates et quantités doivent être validés par l’acheteur.</p>
                                    </div>
                                </div>
                                <div className="rounded-2xl border border-amber-100 bg-amber-50 p-5">
                                    <h4 className="font-black text-amber-900 flex items-center gap-2 mb-3">
                                        <AlertTriangle className="w-5 h-5" /> À qualifier
                                    </h4>
                                    <p className="text-3xl font-black text-amber-700">{blockedNeeds.length}</p>
                                    <p className="text-sm font-bold text-amber-700 mt-1">besoin(s) visibles mais non transformables en commande automatiquement.</p>
                                </div>
                                {firstOrderableGroup && (
                                    <button
                                        onClick={() => preparePOFromNeeds(firstOrderableGroup.needs.filter(need => need.can_order), firstOrderableGroup.supplier)}
                                        className="w-full px-5 py-4 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-black shadow-lg flex items-center justify-center gap-2"
                                    >
                                        <Plus className="w-5 h-5" /> Préparer le fournisseur prioritaire
                                    </button>
                                )}
                            </aside>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

const SupplierProfile = ({ sup, purchases, disputes = [], openPODetails, setCurrentTab, openCreatePOForSupplier, openDisputeModal, openSupplierDisputeDetail, onStartDispute, onResolveDispute }) => {
    const [activeTab, setActiveTab] = useState('overview');

    const supOrders = purchases.filter(p => p.supplier === sup.name);
    const supDisputes = disputes.filter(dispute => dispute.supplier === sup.name);
    const openSupplierDisputes = supDisputes.filter(dispute => ['OPEN', 'IN_PROGRESS'].includes(dispute.status));
    const formatCurrency = (amount) => Number(amount || 0).toLocaleString('fr-FR', {style: 'currency', currency: sup.default_currency || 'EUR'});
    const orderedQty = (order) => Number(order.quantity_ordered ?? (order.lines || []).reduce((sum, line) => sum + Number(line.quantity || 0), 0));
    const remainingQty = (order) => Number(order.quantity_remaining ?? Math.max(orderedQty(order) - Number(order.quantity_received || 0), 0));
    const invoiceableQty = (order) => Number(order.quantity_invoiceable ?? Math.max(Number(order.quantity_received || 0) - Number(order.quantity_invoiced || 0), 0));
    const totalSpent = supOrders.reduce((sum, order) => sum + (order.total_amount || 0), 0);
    const totalOrders = supOrders.length;
    const receivedOrders = supOrders.filter(o => o.status === 'RECEIVED').length;
    const pendingOrders = supOrders.filter(o => o.status !== 'RECEIVED' && o.status !== 'CANCELLED').length;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const openOrders = supOrders.filter(o => !['RECEIVED', 'CANCELLED'].includes(o.status));
    const toReceiveOrders = supOrders.filter(o => !['RECEIVED', 'CANCELLED'].includes(o.status) && remainingQty(o) > 0);
    const toInvoiceOrders = supOrders.filter(o => invoiceableQty(o) > 0);
    const lateOrders = supOrders.filter(o => {
        if (!o.expected_date || ['RECEIVED', 'CANCELLED'].includes(o.status)) return false;
        const expected = new Date(o.expected_date);
        expected.setHours(0, 0, 0, 0);
        return expected < today;
    });
    const supplierStatus = sup.supplier_status || 'ACTIVE';
    const canOrder = supplierStatus !== 'BLOCKED';
    const statusLabels = {
        ACTIVE: 'Actif',
        TO_QUALIFY: 'À qualifier',
        STRATEGIC: 'Stratégique',
        BLOCKED: 'Bloqué',
    };
    const statusTone = supplierStatus === 'BLOCKED'
        ? 'bg-red-100 text-red-700 border-red-200'
        : supplierStatus === 'TO_QUALIFY'
            ? 'bg-amber-100 text-amber-800 border-amber-200'
            : supplierStatus === 'STRATEGIC'
                ? 'bg-indigo-100 text-indigo-700 border-indigo-200'
                : 'bg-emerald-100 text-emerald-700 border-emerald-200';
    const qualityScore = computeSupplierQualityScore({
        supplier: sup,
        orders: supOrders,
        disputes: supDisputes,
        lateOrders,
        toInvoiceOrders,
    });
    const qualityTone = qualityScore.tone === 'emerald'
        ? 'bg-emerald-100 text-emerald-700 border-emerald-200'
        : qualityScore.score >= 70
            ? 'bg-orange-100 text-orange-700 border-orange-200'
            : 'bg-red-100 text-red-700 border-red-200';
    const qualityHeroTone = qualityScore.tone === 'emerald'
        ? 'bg-emerald-950 text-white border-emerald-900'
        : qualityScore.score >= 70
            ? 'bg-orange-50 text-orange-950 border-orange-200'
            : 'bg-red-50 text-red-950 border-red-200';
    const committedAmount = openOrders.reduce((sum, order) => sum + Number(order.total_amount || 0), 0);
    const quantityToReceive = toReceiveOrders.reduce((sum, order) => sum + remainingQty(order), 0);
    const quantityToInvoice = toInvoiceOrders.reduce((sum, order) => sum + invoiceableQty(order), 0);
    const operationalOrders = [...new Map([...lateOrders, ...toReceiveOrders, ...toInvoiceOrders].map(order => [order.id, order])).values()]
        .sort((a, b) => {
            const aLate = lateOrders.some(order => order.id === a.id) ? 0 : 1;
            const bLate = lateOrders.some(order => order.id === b.id) ? 0 : 1;
            if (aLate !== bLate) return aLate - bLate;
            return new Date(a.expected_date || a.created_at || 0) - new Date(b.expected_date || b.created_at || 0);
        })
        .slice(0, 6);
    const openOrder = (order) => {
        setCurrentTab('orders');
        openPODetails(order.id);
    };
    const getOrderNextAction = (order) => {
        if (lateOrders.some(lateOrder => lateOrder.id === order.id)) return 'Relancer retard';
        if (remainingQty(order) > 0) return 'Réceptionner';
        if (invoiceableQty(order) > 0) return 'Rapprocher facture';
        return order.next_action || 'Voir commande';
    };
    const supplierTimeline = [
        ...supOrders
        .flatMap(order => {
            const events = [{
                key: `${order.id}-created`,
                date: order.order_date || order.created_at,
                label: 'Commande fournisseur',
                detail: `${order.reference} · ${formatCurrency(order.total_amount)}`,
                tone: 'blue',
            }];
            if (Number(order.quantity_received || 0) > 0) {
                events.push({
                    key: `${order.id}-received`,
                    date: order.expected_date || order.order_date || order.created_at,
                    label: order.status === 'RECEIVED' ? 'Réception complète' : 'Réception partielle',
                    detail: `${Number(order.quantity_received || 0).toLocaleString('fr-FR')} unité(s) reçue(s)`,
                    tone: order.status === 'RECEIVED' ? 'emerald' : 'orange',
                });
            }
            if (Number(order.quantity_invoiced || 0) > 0) {
                events.push({
                    key: `${order.id}-invoiced`,
                    date: order.order_date || order.created_at,
                    label: 'Facture rapprochée',
                    detail: `${Number(order.quantity_invoiced || 0).toLocaleString('fr-FR')} unité(s) facturée(s)`,
                    tone: 'slate',
                });
            }
            return events;
        }),
        ...supDisputes.map(dispute => ({
            key: `dispute-${dispute.id}`,
            date: dispute.created_at,
            label: dispute.status === 'RESOLVED' ? 'Litige résolu' : 'Litige fournisseur',
            detail: `${dispute.reference} · ${dispute.title}`,
            tone: dispute.status === 'RESOLVED' ? 'emerald' : 'red',
        })),
    ]
        .sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0))
        .slice(0, 6);

    // Average order value
    const avgOrderValue = totalOrders > 0 ? (totalSpent / totalOrders) : 0;
    const actionTiles = [
        {
            label: 'Créer demande',
            detail: canOrder ? 'Demande achat préremplie' : 'Fournisseur bloqué',
            value: '+',
            tone: 'slate',
            disabled: !canOrder,
            onClick: () => openCreatePOForSupplier(sup.name),
        },
        {
            label: 'À réceptionner',
            detail: `${quantityToReceive.toLocaleString('fr-FR')} unité(s) restantes`,
            value: toReceiveOrders.length,
            tone: 'emerald',
            disabled: toReceiveOrders.length === 0,
            onClick: () => openOrder(toReceiveOrders[0]),
        },
        {
            label: 'Factures à rapprocher',
            detail: `${quantityToInvoice.toLocaleString('fr-FR')} unité(s) facturables`,
            value: toInvoiceOrders.length,
            tone: 'orange',
            disabled: toInvoiceOrders.length === 0,
            onClick: () => openOrder(toInvoiceOrders[0]),
        },
        {
            label: 'Retards',
            detail: 'Commandes à relancer',
            value: lateOrders.length,
            tone: 'red',
            disabled: lateOrders.length === 0,
            onClick: () => openOrder(lateOrders[0]),
        },
        {
            label: 'Litiges',
            detail: 'Écarts fournisseur ouverts',
            value: openSupplierDisputes.length,
            tone: 'red',
            disabled: false,
            onClick: () => openDisputeModal?.({ supplier: sup.name, title: `Litige ${sup.name}` }),
        },
    ];
    const openWebsite = () => {
        if (!sup.website) return;
        const url = sup.website.startsWith('http') ? sup.website : `https://${sup.website}`;
        window.open(url, '_blank', 'noopener,noreferrer');
    };

    return (
        <div className="flex flex-col h-full bg-slate-50 relative overflow-hidden animate-fade-in">
            {/* TOP HEADER - Full Width */}
            <div className="bg-slate-900 text-white shrink-0 relative overflow-hidden">
                <div className="absolute top-0 right-0 w-96 h-96 bg-emerald-500/10 rounded-full blur-3xl -translate-y-1/2 translate-x-1/3"></div>
                <div className="absolute bottom-0 left-0 w-96 h-96 bg-blue-500/10 rounded-full blur-3xl translate-y-1/2 -translate-x-1/3"></div>

                <div className="px-10 pt-12 pb-6 relative z-10 max-w-6xl mx-auto w-full">
                    <div className="flex items-start gap-8">
                        <div className="w-28 h-28 rounded-3xl bg-gradient-to-br from-emerald-400 to-emerald-600 text-white flex items-center justify-center font-black text-5xl shadow-2xl shadow-emerald-500/30 border-4 border-emerald-300/30 shrink-0">
                            {sup.name.charAt(0).toUpperCase()}
                        </div>
                        <div className="flex-1 mt-2">
                            <div className="flex items-center gap-4 mb-2">
                                <h2 className="text-4xl font-black tracking-tight">{sup.name}</h2>
                                <span className={`border px-3 py-1 rounded-full text-xs font-black uppercase tracking-widest ${statusTone}`}>
                                    {statusLabels[supplierStatus] || supplierStatus}
                                </span>
                                {sup.supplier_category && (
                                    <span className="bg-white/10 text-slate-200 border border-white/10 px-3 py-1 rounded-full text-xs font-black uppercase tracking-widest">
                                        {sup.supplier_category}
                                    </span>
                                )}
                            </div>
                            <div className="flex items-center gap-6 text-slate-300 font-medium">
                                {sup.tax_id && (
                                    <div className="flex items-center gap-2">
                                        <Building2 className="w-4 h-4 text-slate-500" /> TVA/SIRET: {sup.tax_id}
                                    </div>
                                )}
                                {sup.country && (
                                    <div className="flex items-center gap-2">
                                        <Globe2 className="w-4 h-4 text-slate-500" /> {sup.country}
                                    </div>
                                )}
                                {sup.contact_name && (
                                    <div className="flex items-center gap-2">
                                        <Users className="w-4 h-4 text-slate-500" /> {sup.contact_name}
                                    </div>
                                )}
                            </div>
                        </div>
                        <div className="text-right mt-2 flex flex-col items-end">
                            <button onClick={() => canOrder && openCreatePOForSupplier(sup.name)} disabled={!canOrder} className="bg-white/10 hover:bg-white/20 disabled:opacity-50 disabled:cursor-not-allowed border border-white/10 text-white px-6 py-3 rounded-xl font-bold transition-all shadow-lg flex items-center gap-2">
                                <FileText className="w-4 h-4" /> Créer demande
                            </button>
                            <span className="text-xs text-slate-400 mt-3 font-medium">Créé le {new Date(sup.created_at || Date.now()).toLocaleDateString('fr-FR')}</span>
                        </div>
                    </div>

                    {/* Navigation Tabs */}
                    <div className="flex items-center gap-8 mt-10 border-b border-white/10">
                        <button onClick={() => setActiveTab('overview')} className={`pb-4 px-2 text-sm font-bold uppercase tracking-widest transition-all ${activeTab === 'overview' ? 'text-emerald-400 border-b-2 border-emerald-400' : 'text-slate-400 hover:text-slate-200'}`}>
                            Vue d'Ensemble
                        </button>
                        <button onClick={() => setActiveTab('orders')} className={`pb-4 px-2 text-sm font-bold uppercase tracking-widest transition-all ${activeTab === 'orders' ? 'text-emerald-400 border-b-2 border-emerald-400' : 'text-slate-400 hover:text-slate-200'}`}>
                            Commandes ({totalOrders})
                        </button>
                        <button onClick={() => setActiveTab('analytics')} className={`pb-4 px-2 text-sm font-bold uppercase tracking-widest transition-all ${activeTab === 'analytics' ? 'text-emerald-400 border-b-2 border-emerald-400' : 'text-slate-400 hover:text-slate-200'}`}>
                            Analytics
                        </button>
                    </div>
                </div>
            </div>

            {/* TAB CONTENT */}
            <div className="flex-1 overflow-y-auto">
                <div className="max-w-6xl mx-auto w-full p-10 space-y-8">

                    {activeTab === 'overview' && (
                        <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
                            <div className={`mb-8 rounded-3xl border p-6 shadow-sm ${canOrder ? 'bg-white border-slate-200' : 'bg-red-50 border-red-200'}`}>
                                <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-5">
                                    <div>
                                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Situation fournisseur</p>
                                        <h3 className="text-2xl font-black text-slate-900">
                                            {canOrder ? 'Fournisseur exploitable pour les achats' : 'Fournisseur bloqué'}
                                        </h3>
                                        <p className="text-sm font-bold text-slate-500 mt-1">
                                            {canOrder
                                                ? 'Contrôlez les commandes ouvertes, les réceptions et les factures à rapprocher.'
                                                : 'Aucune nouvelle commande ne doit être créée tant que le blocage n’est pas levé.'}
                                        </p>
                                    </div>
                                    <button onClick={() => canOrder && openCreatePOForSupplier(sup.name)} disabled={!canOrder} className="px-6 py-4 rounded-2xl bg-slate-900 disabled:bg-slate-300 text-white font-black shadow-lg flex items-center justify-center gap-2">
                                        <Plus className="w-5 h-5" /> Créer demande achat
                                    </button>
                                </div>
                                <div className="grid grid-cols-2 xl:grid-cols-5 gap-4 mt-6">
                                    <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Commandes ouvertes</p>
                                        <p className="text-3xl font-black text-slate-900 mt-1">{openOrders.length}</p>
                                    </div>
                                    <div className="rounded-2xl bg-blue-50 border border-blue-100 p-4">
                                        <p className="text-[10px] font-black text-blue-500 uppercase tracking-widest">À réceptionner</p>
                                        <p className="text-3xl font-black text-blue-700 mt-1">{quantityToReceive.toLocaleString('fr-FR')}</p>
                                        <p className="text-[10px] font-black text-blue-400 uppercase tracking-widest">{toReceiveOrders.length} commande(s)</p>
                                    </div>
                                    <div className="rounded-2xl bg-orange-50 border border-orange-100 p-4">
                                        <p className="text-[10px] font-black text-orange-500 uppercase tracking-widest">À facturer</p>
                                        <p className="text-3xl font-black text-orange-700 mt-1">{quantityToInvoice.toLocaleString('fr-FR')}</p>
                                        <p className="text-[10px] font-black text-orange-400 uppercase tracking-widest">{toInvoiceOrders.length} commande(s)</p>
                                    </div>
                                    <div className="rounded-2xl bg-red-50 border border-red-100 p-4">
                                        <p className="text-[10px] font-black text-red-500 uppercase tracking-widest">Retards</p>
                                        <p className="text-3xl font-black text-red-700 mt-1">{lateOrders.length}</p>
                                    </div>
                                    <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-4">
                                        <p className="text-[10px] font-black text-emerald-500 uppercase tracking-widest">Montant engagé</p>
                                        <p className="text-2xl font-black text-emerald-700 mt-1">{formatCurrency(committedAmount)}</p>
                                    </div>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 xl:grid-cols-[0.9fr_1.1fr] gap-8 mb-8">
                                <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                                    <div className="p-6 border-b border-slate-100 bg-slate-50">
                                        <h3 className="font-black text-slate-800 flex items-center gap-2"><ArrowRight className="w-5 h-5 text-slate-400"/> Actions directes</h3>
                                        <p className="text-xs font-bold text-slate-500 mt-1">Les raccourcis importants selon la situation du fournisseur.</p>
                                    </div>
                                    <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        {actionTiles.map(action => (
                                            <button
                                                key={action.label}
                                                onClick={action.onClick}
                                                disabled={action.disabled}
                                                className={`text-left rounded-2xl border p-4 transition-all disabled:opacity-45 disabled:cursor-not-allowed ${
                                                    action.tone === 'emerald' ? 'bg-emerald-50 border-emerald-100 hover:bg-emerald-100'
                                                    : action.tone === 'orange' ? 'bg-orange-50 border-orange-100 hover:bg-orange-100'
                                                    : action.tone === 'red' ? 'bg-red-50 border-red-100 hover:bg-red-100'
                                                    : 'bg-slate-50 border-slate-100 hover:bg-slate-100'
                                                }`}
                                            >
                                                <div className="flex items-start justify-between gap-3">
                                                    <div>
                                                        <p className="font-black text-slate-900">{action.label}</p>
                                                        <p className="text-xs font-bold text-slate-500 mt-1">{action.detail}</p>
                                                    </div>
                                                    <span className={`min-w-10 h-10 px-2 rounded-xl flex items-center justify-center font-black ${
                                                        action.tone === 'emerald' ? 'bg-emerald-600 text-white'
                                                        : action.tone === 'orange' ? 'bg-orange-600 text-white'
                                                        : action.tone === 'red' ? 'bg-red-600 text-white'
                                                        : 'bg-slate-900 text-white'
                                                    }`}>
                                                        {action.value}
                                                    </span>
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                                    <div className="p-6 border-b border-slate-100 bg-slate-50 flex items-center justify-between">
                                        <div>
                                            <h3 className="font-black text-slate-800 flex items-center gap-2"><PackageOpen className="w-5 h-5 text-slate-400"/> Commandes à traiter</h3>
                                            <p className="text-xs font-bold text-slate-500 mt-1">Retards, réceptions ouvertes et factures à rapprocher.</p>
                                        </div>
                                        <button onClick={() => setActiveTab('orders')} className="text-xs font-black text-blue-600 hover:text-blue-700">
                                            Voir tout
                                        </button>
                                    </div>
                                    <div className="divide-y divide-slate-100">
                                        {operationalOrders.map(order => (
                                            <button
                                                key={order.id}
                                                onClick={() => openOrder(order)}
                                                className="w-full p-4 text-left hover:bg-slate-50 transition-colors flex items-center justify-between gap-4"
                                            >
                                                <div>
                                                    <div className="flex items-center gap-2">
                                                        <p className="font-black text-slate-900">{order.reference}</p>
                                                        <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md ${getStatusColor(order.status)}`}>{order.status}</span>
                                                    </div>
                                                    <p className="text-xs font-bold text-slate-500 mt-1">
                                                        Reste à recevoir {remainingQty(order).toLocaleString('fr-FR')} · À rapprocher {invoiceableQty(order).toLocaleString('fr-FR')}
                                                    </p>
                                                    {order.expected_date && (
                                                        <p className={`text-[10px] font-black uppercase tracking-widest mt-1 ${lateOrders.some(lateOrder => lateOrder.id === order.id) ? 'text-red-600' : 'text-slate-400'}`}>
                                                            Livraison prévue {new Date(order.expected_date).toLocaleDateString('fr-FR')}
                                                        </p>
                                                    )}
                                                </div>
                                                <div className="text-right shrink-0">
                                                    <p className="font-black text-slate-900">{formatCurrency(order.total_amount)}</p>
                                                    <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest mt-1">{getOrderNextAction(order)}</p>
                                                </div>
                                            </button>
                                        ))}
                                        {operationalOrders.length === 0 && (
                                            <div className="p-8 text-center">
                                                <CheckCircle className="w-10 h-10 text-emerald-300 mx-auto mb-3" />
                                                <p className="font-black text-slate-700">Aucune action urgente</p>
                                                <p className="text-sm font-bold text-slate-400 mt-1">Pas de retard, pas de réception ouverte, pas de facture à rapprocher.</p>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* KPI Row */}
                            <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
                                <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                                    <div className="flex justify-between items-start mb-4">
                                        <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center">
                                            <ShoppingCart className="w-5 h-5 text-blue-600" />
                                        </div>
                                    </div>
                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Total Dépensé</p>
                                    <h3 className="text-2xl font-black text-slate-800">{formatCurrency(totalSpent)}</h3>
                                </div>

                                <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                                    <div className="flex justify-between items-start mb-4">
                                        <div className="w-10 h-10 rounded-xl bg-orange-50 flex items-center justify-center">
                                            <PackageOpen className="w-5 h-5 text-orange-600" />
                                        </div>
                                    </div>
                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Commandes en Cours</p>
                                    <h3 className="text-2xl font-black text-slate-800">{pendingOrders}</h3>
                                </div>

                                <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                                    <div className="flex justify-between items-start mb-4">
                                        <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center">
                                            <CheckCircle className="w-5 h-5 text-emerald-600" />
                                        </div>
                                    </div>
                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Total Réceptionné</p>
                                    <h3 className="text-2xl font-black text-slate-800">{receivedOrders}</h3>
                                </div>

                                <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm">
                                    <div className="flex justify-between items-start mb-4">
                                        <div className="w-10 h-10 rounded-xl bg-indigo-50 flex items-center justify-center">
                                            <Sparkles className="w-5 h-5 text-indigo-600" />
                                        </div>
                                    </div>
                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">Panier Moyen</p>
                                    <h3 className="text-2xl font-black text-slate-800">{formatCurrency(avgOrderValue)}</h3>
                                </div>
                            </div>

                            {/* Contact & Info */}
                            <div className="grid grid-cols-1 md:grid-cols-[1fr_0.8fr] gap-8">
                                <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                                    <div className="p-6 border-b border-slate-100 bg-slate-50">
                                        <h3 className="font-black text-slate-800 flex items-center gap-2"><Users className="w-5 h-5 text-slate-400"/> Contact & raccourcis</h3>
                                    </div>
                                    <div className="p-6 space-y-6">
                                        <div className="grid grid-cols-2 gap-3">
                                            <a href={sup.phone ? `tel:${sup.phone}` : undefined} className={`px-4 py-3 rounded-xl border text-sm font-black flex items-center justify-center gap-2 ${sup.phone ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'border-slate-100 bg-slate-50 text-slate-300 pointer-events-none'}`}>
                                                <Phone className="w-4 h-4" /> Appeler
                                            </a>
                                            <a href={sup.email ? `mailto:${sup.email}` : undefined} className={`px-4 py-3 rounded-xl border text-sm font-black flex items-center justify-center gap-2 ${sup.email ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100' : 'border-slate-100 bg-slate-50 text-slate-300 pointer-events-none'}`}>
                                                <Mail className="w-4 h-4" /> Écrire
                                            </a>
                                            <button onClick={openWebsite} disabled={!sup.website} className="px-4 py-3 rounded-xl border border-slate-200 bg-white text-slate-700 disabled:text-slate-300 disabled:bg-slate-50 text-sm font-black flex items-center justify-center gap-2 hover:bg-slate-50">
                                                <Building2 className="w-4 h-4" /> Portail
                                            </button>
                                            <a href={sup.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(sup.address)}` : undefined} target="_blank" rel="noreferrer" className={`px-4 py-3 rounded-xl border text-sm font-black flex items-center justify-center gap-2 ${sup.address ? 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50' : 'border-slate-100 bg-slate-50 text-slate-300 pointer-events-none'}`}>
                                                <MapPin className="w-4 h-4" /> Itinéraire
                                            </a>
                                        </div>
                                        <div className="flex items-center justify-between">
                                            <div className="flex items-center gap-4">
                                                <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center">
                                                    <Users className="w-5 h-5 text-slate-500" />
                                                </div>
                                                <div>
                                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-0.5">Contact Principal</p>
                                                    <p className="font-bold text-slate-800">{sup.contact_name || 'Non renseigné'}</p>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex items-center justify-between">
                                            <div className="flex items-center gap-4">
                                                <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center">
                                                    <Phone className="w-5 h-5 text-slate-500" />
                                                </div>
                                                <div>
                                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-0.5">Téléphone</p>
                                                    <p className="font-bold text-slate-800">{sup.phone || 'Non renseigné'}</p>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex items-center justify-between">
                                            <div className="flex items-center gap-4">
                                                <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center">
                                                    <Mail className="w-5 h-5 text-slate-500" />
                                                </div>
                                                <div>
                                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest mb-0.5">Email</p>
                                                    <p className="font-bold text-blue-600 hover:underline cursor-pointer">{sup.email || 'Non renseigné'}</p>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
                                    <div className="p-6 border-b border-slate-100 bg-slate-50">
                                        <h3 className="font-black text-slate-800 flex items-center gap-2"><MapPin className="w-5 h-5 text-slate-400"/> Conditions achats</h3>
                                    </div>
                                    <div className="p-6 flex-1">
                                        <div className="grid grid-cols-2 gap-4 mb-6">
                                            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Délai moyen</p>
                                                <p className="font-black text-slate-800">{sup.lead_time_days ? `${sup.lead_time_days} j` : 'Non renseigné'}</p>
                                            </div>
                                            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Paiement</p>
                                                <p className="font-black text-slate-800">{sup.payment_terms || 'Non renseigné'}</p>
                                            </div>
                                            <div className="bg-emerald-50 rounded-2xl p-4 border border-emerald-100">
                                                <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest mb-1">Minimum</p>
                                                <p className="font-black text-emerald-900">{formatSupplierMoney(sup.minimum_order_amount, sup.default_currency || 'EUR')}</p>
                                            </div>
                                            <div className="bg-blue-50 rounded-2xl p-4 border border-blue-100">
                                                <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest mb-1">Franco</p>
                                                <p className="font-black text-blue-900">{formatSupplierMoney(sup.free_shipping_threshold, sup.default_currency || 'EUR')}</p>
                                            </div>
                                            <div className="bg-indigo-50 rounded-2xl p-4 border border-indigo-100">
                                                <p className="text-[10px] font-black text-indigo-600 uppercase tracking-widest mb-1">Remise négociée</p>
                                                <p className="font-black text-indigo-900">{sup.default_discount_percent ? `${Number(sup.default_discount_percent).toLocaleString('fr-FR')} %` : 'Non renseigné'}</p>
                                            </div>
                                            <div className="bg-amber-50 rounded-2xl p-4 border border-amber-100">
                                                <p className="text-[10px] font-black text-amber-600 uppercase tracking-widest mb-1">Tarif valable</p>
                                                <p className="font-black text-amber-900">{sup.price_valid_until ? new Date(sup.price_valid_until).toLocaleDateString('fr-FR') : 'Non renseigné'}</p>
                                            </div>
                                            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Contact</p>
                                                <p className="font-black text-slate-800">{sup.preferred_contact_method || 'Non renseigné'}</p>
                                            </div>
                                            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Site</p>
                                                <p className="font-black text-slate-800 truncate">{sup.website || 'Non renseigné'}</p>
                                            </div>
                                            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Pays</p>
                                                <p className="font-black text-slate-800">{sup.country || 'Non renseigné'}</p>
                                            </div>
                                            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Catégorie</p>
                                                <p className="font-black text-slate-800">{sup.supplier_category || 'Non renseigné'}</p>
                                            </div>
                                            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Devise</p>
                                                <p className="font-black text-slate-800">{sup.default_currency || 'EUR'}</p>
                                            </div>
                                            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100">
                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Incoterm</p>
                                                <p className="font-black text-slate-800">{sup.incoterm || 'Non renseigné'}</p>
                                            </div>
                                        </div>
                                        {sup.delivery_terms && (
                                            <div className="bg-blue-50 border border-blue-100 rounded-2xl p-4 mb-6">
                                                <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest mb-1">Conditions livraison</p>
                                                <p className="font-bold text-blue-950">{sup.delivery_terms}</p>
                                            </div>
                                        )}
                                        {sup.preferred_families && (
                                            <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4 mb-6">
                                                <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest mb-1">Fournisseur préféré pour</p>
                                                <p className="font-bold text-emerald-950">{sup.preferred_families}</p>
                                            </div>
                                        )}
                                        <div className="text-center p-6 bg-slate-50 rounded-2xl border border-slate-100 mb-6">
                                            <MapPin className="w-8 h-8 text-slate-300 mx-auto mb-3" />
                                            <p className="font-bold text-slate-600">{sup.address || 'Aucune adresse renseignée.'}</p>
                                        </div>
                                        {sup.tax_id && (
                                            <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4 flex items-center gap-4">
                                                <Building2 className="w-6 h-6 text-emerald-500" />
                                                <div>
                                                    <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">Numéro SIRET / TVA</p>
                                                    <p className="font-black text-emerald-900">{sup.tax_id}</p>
                                                    {sup.country && <p className="text-xs font-bold text-emerald-700 mt-1">Pays fiscal : {sup.country}</p>}
                                                </div>
                                            </div>
                                        )}
                                        {sup.notes && (
                                            <div className="bg-amber-50 border border-amber-100 rounded-2xl p-4 mt-4">
                                                <p className="text-[10px] font-black text-amber-700 uppercase tracking-widest mb-2">Notes achats</p>
                                                <p className="font-bold text-amber-950 whitespace-pre-wrap">{sup.notes}</p>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>

                            <div className="mt-8 bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                                <div className="p-6 border-b border-slate-100 bg-slate-50 flex items-center justify-between">
                                    <div>
                                        <h3 className="font-black text-slate-800 flex items-center gap-2"><CheckCircle className="w-5 h-5 text-slate-400"/> Qualité fournisseur</h3>
                                        <p className="text-xs font-bold text-slate-500 mt-1">Score de confiance calculé depuis les retards, litiges, blocages et réceptions.</p>
                                    </div>
                                    <span className={`px-3 py-1 rounded-full border text-xs font-black uppercase tracking-widest ${qualityTone}`}>
                                        {qualityScore.label}
                                    </span>
                                </div>
                                <div className="p-6 grid grid-cols-1 xl:grid-cols-[0.8fr_1.2fr] gap-5">
                                    <div className={`rounded-3xl border p-6 ${qualityHeroTone}`}>
                                        <p className="text-[10px] font-black uppercase tracking-widest opacity-70">Score fournisseur</p>
                                        <div className="mt-3 flex items-end gap-2">
                                            <span className="text-6xl font-black leading-none">{qualityScore.score}</span>
                                            <span className="text-xl font-black opacity-70 mb-2">/100</span>
                                        </div>
                                        <p className="mt-4 font-black">{qualityScore.recommendation}</p>
                                        {qualityScore.penalties.length > 0 ? (
                                            <div className="mt-5 space-y-2">
                                                {qualityScore.penalties.slice(0, 4).map(penalty => (
                                                    <div key={penalty.code} className="flex items-center justify-between gap-3 rounded-2xl bg-white/70 border border-white/60 px-3 py-2 text-slate-800">
                                                        <span className="text-xs font-black">{penalty.label}</span>
                                                        <span className="text-xs font-black text-red-600">-{penalty.points}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        ) : (
                                            <div className="mt-5 rounded-2xl bg-white/70 border border-white/60 px-3 py-3 text-xs font-black text-slate-700">
                                                Aucun signal négatif visible.
                                            </div>
                                        )}
                                    </div>
                                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                                        <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-4">
                                            <p className="text-[10px] font-black text-emerald-500 uppercase tracking-widest">Conformité livraison</p>
                                            <p className="text-2xl font-black text-emerald-700 mt-1">
                                                {qualityScore.conformityRate === null ? '-' : `${qualityScore.conformityRate}%`}
                                            </p>
                                            <p className="text-[10px] font-black text-emerald-500 uppercase tracking-widest mt-1">réceptions sans litige qualité/quantité</p>
                                        </div>
                                        <div className="rounded-2xl bg-blue-50 border border-blue-100 p-4">
                                            <p className="text-[10px] font-black text-blue-500 uppercase tracking-widest">Commandes reçues</p>
                                            <p className="text-2xl font-black text-blue-700 mt-1">
                                                {qualityScore.deliveryRate === null ? '-' : `${qualityScore.deliveryRate}%`}
                                            </p>
                                            <p className="text-[10px] font-black text-blue-500 uppercase tracking-widest mt-1">{receivedOrders}/{supOrders.filter(o => o.status !== 'CANCELLED').length}</p>
                                        </div>
                                        <div className="rounded-2xl bg-red-50 border border-red-100 p-4">
                                            <p className="text-[10px] font-black text-red-500 uppercase tracking-widest">Retards ouverts</p>
                                            <p className="text-2xl font-black text-red-700 mt-1">{lateOrders.length}</p>
                                        </div>
                                        <div className="rounded-2xl bg-orange-50 border border-orange-100 p-4">
                                            <p className="text-[10px] font-black text-orange-500 uppercase tracking-widest">Paiements bloqués</p>
                                            <p className="text-2xl font-black text-orange-700 mt-1">{qualityScore.paymentBlockers.length}</p>
                                        </div>
                                        <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4">
                                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Réceptions partielles</p>
                                            <p className="text-2xl font-black text-slate-900 mt-1">{qualityScore.partialOrders.length}</p>
                                        </div>
                                        <div className="rounded-2xl bg-red-50 border border-red-100 p-4">
                                            <p className="text-[10px] font-black text-red-500 uppercase tracking-widest">Non-conformités</p>
                                            <p className="text-2xl font-black text-red-700 mt-1">{qualityScore.qualityDisputes.length}</p>
                                        </div>
                                        <div className="rounded-2xl bg-amber-50 border border-amber-100 p-4">
                                            <p className="text-[10px] font-black text-amber-600 uppercase tracking-widest">Écarts quantité</p>
                                            <p className="text-2xl font-black text-amber-700 mt-1">{qualityScore.quantityDisputes.length}</p>
                                        </div>
                                        <button
                                            onClick={() => openDisputeModal?.({ supplier: sup.name, title: `Litige ${sup.name}` })}
                                            className="rounded-2xl bg-red-50 border border-red-100 p-4 text-left hover:bg-red-100 transition-colors"
                                        >
                                            <p className="text-[10px] font-black text-red-500 uppercase tracking-widest">Litiges ouverts</p>
                                            <p className="text-2xl font-black text-red-700 mt-1">{qualityScore.openDisputes.length}</p>
                                            <p className="text-[10px] font-black text-red-500 uppercase tracking-widest mt-1">Déclarer</p>
                                        </button>
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 px-6 pb-6">
                                    <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Litiges résolus</p>
                                        <p className="text-2xl font-black text-slate-900 mt-1">{qualityScore.resolvedDisputes.length}</p>
                                    </div>
                                    <div className="rounded-2xl bg-red-50 border border-red-100 p-4">
                                        <p className="text-[10px] font-black text-red-500 uppercase tracking-widest">Litiges bloquants</p>
                                        <p className="text-2xl font-black text-red-700 mt-1">{qualityScore.blockingDisputes.length}</p>
                                    </div>
                                    <div className="rounded-2xl bg-orange-50 border border-orange-100 p-4">
                                        <p className="text-[10px] font-black text-orange-500 uppercase tracking-widest">Factures à rapprocher</p>
                                        <p className="text-2xl font-black text-orange-700 mt-1">{toInvoiceOrders.length}</p>
                                    </div>
                                    <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-4">
                                        <p className="text-[10px] font-black text-emerald-500 uppercase tracking-widest">Commandes reçues</p>
                                        <p className="text-2xl font-black text-emerald-700 mt-1">{receivedOrders}</p>
                                    </div>
                                    <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4">
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Commandes actives</p>
                                        <p className="text-2xl font-black text-slate-900 mt-1">{supOrders.filter(o => o.status !== 'CANCELLED').length}</p>
                                    </div>
                                </div>
                                {openSupplierDisputes.length > 0 && (
                                    <div className="px-6 pb-6 space-y-3">
                                        {openSupplierDisputes.slice(0, 4).map(dispute => (
                                            <div key={dispute.id} className="rounded-2xl border border-red-100 bg-red-50 p-4 flex items-start justify-between gap-4">
                                                <div>
                                                    <button onClick={() => openSupplierDisputeDetail?.(dispute)} className="text-left">
                                                        <p className="font-black text-red-950">{dispute.title}</p>
                                                        <p className="text-[10px] font-black uppercase tracking-widest text-red-500 mt-1">
                                                            {dispute.reference} · {dispute.category} · {dispute.severity} · {dispute.status}
                                                        </p>
                                                    </button>
                                                    <div className="mt-2 flex flex-wrap gap-1">
                                                        {dispute.blocks_receipt && <span className="text-[9px] font-black uppercase tracking-widest bg-white text-red-700 px-2 py-1 rounded-md">réception bloquée</span>}
                                                        {dispute.blocks_payment && <span className="text-[9px] font-black uppercase tracking-widest bg-white text-orange-700 px-2 py-1 rounded-md">facture bloquée</span>}
                                                        {dispute.expected_action && <span className="text-[9px] font-black uppercase tracking-widest bg-white text-slate-600 px-2 py-1 rounded-md">{dispute.expected_action}</span>}
                                                    </div>
                                                    {dispute.impact_summary && <p className="mt-2 text-xs font-bold text-red-700">{dispute.impact_summary}</p>}
                                                </div>
                                                <div className="flex flex-col gap-2 shrink-0">
                                                    <button onClick={() => openSupplierDisputeDetail?.(dispute)} className="px-3 py-2 rounded-xl bg-white border border-slate-100 text-slate-700 text-xs font-black hover:bg-slate-50">
                                                        Fiche
                                                    </button>
                                                    {dispute.status === 'OPEN' && (
                                                        <button onClick={() => onStartDispute?.(dispute.id)} className="px-3 py-2 rounded-xl bg-white border border-blue-100 text-blue-700 text-xs font-black hover:bg-blue-50">
                                                            Traiter
                                                        </button>
                                                    )}
                                                    <button onClick={() => onResolveDispute?.(dispute.id)} className="px-3 py-2 rounded-xl bg-white border border-red-100 text-emerald-700 text-xs font-black hover:bg-emerald-50">
                                                        Résoudre
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>

                            <div className="mt-8 bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
                                <div className="p-6 border-b border-slate-100 bg-slate-50">
                                    <h3 className="font-black text-slate-800 flex items-center gap-2"><FileText className="w-5 h-5 text-slate-400"/> Timeline fournisseur</h3>
                                    <p className="text-xs font-bold text-slate-500 mt-1">Derniers événements achats, réceptions et rapprochements.</p>
                                </div>
                                <div className="p-6 space-y-4">
                                    {supplierTimeline.map(event => (
                                        <div key={event.key} className="flex items-start gap-4">
                                            <div className={`w-3 h-3 rounded-full mt-2 ${event.tone === 'emerald' ? 'bg-emerald-500' : event.tone === 'orange' ? 'bg-orange-500' : event.tone === 'blue' ? 'bg-blue-500' : event.tone === 'red' ? 'bg-red-500' : 'bg-slate-400'}`}></div>
                                            <div className="flex-1 border-b border-slate-100 pb-4">
                                                <div className="flex items-center justify-between gap-4">
                                                    <p className="font-black text-slate-900">{event.label}</p>
                                                    <p className="text-xs font-bold text-slate-400">{event.date ? new Date(event.date).toLocaleDateString('fr-FR') : '-'}</p>
                                                </div>
                                                <p className="text-sm font-bold text-slate-500 mt-1">{event.detail}</p>
                                            </div>
                                        </div>
                                    ))}
                                    {supplierTimeline.length === 0 && (
                                        <p className="text-sm font-bold text-slate-400">Aucun événement fournisseur pour le moment.</p>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {activeTab === 'orders' && (
                        <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
                            {supOrders.length > 0 ? (
                                <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden">
                                    <table className="w-full text-left border-collapse">
                                        <thead className="bg-slate-50 border-b border-slate-200">
                                            <tr>
                                                <th className="py-4 px-6 text-[10px] font-black text-slate-500 uppercase tracking-widest">Référence</th>
                                                <th className="py-4 px-6 text-[10px] font-black text-slate-500 uppercase tracking-widest">Date / Lignes</th>
                                                <th className="py-4 px-6 text-[10px] font-black text-slate-500 uppercase tracking-widest text-center">Statut</th>
                                                <th className="py-4 px-6 text-[10px] font-black text-slate-500 uppercase tracking-widest text-right">Montant</th>
                                                <th className="py-4 px-6"></th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {supOrders.map(order => (
                                                <tr key={order.id} className="hover:bg-slate-50 transition-colors group">
                                                    <td className="py-4 px-6 font-black text-slate-900">{order.reference}</td>
                                                    <td className="py-4 px-6">
                                                        <span className="block font-bold text-slate-600">{new Date(order.created_at || Date.now()).toLocaleDateString('fr-FR')}</span>
                                                        <span className="text-xs text-slate-400 font-medium">{order.lines_count} articles</span>
                                                    </td>
                                                    <td className="py-4 px-6 text-center">
                                                        <span className={`text-[10px] font-black uppercase tracking-widest px-2.5 py-1 rounded-md ${getStatusColor(order.status)}`}>{order.status}</span>
                                                    </td>
                                                    <td className="py-4 px-6 text-right font-black text-slate-800">
                                                        {order.total_amount.toLocaleString('fr-FR', {style: 'currency', currency: 'EUR'})}
                                                    </td>
                                                    <td className="py-4 px-6 text-right">
                                                        <button
                                                            onClick={() => {
                                                                setCurrentTab('orders');
                                                                openPODetails(order.id);
                                                            }}
                                                            className="p-2 bg-white border border-slate-200 text-blue-600 hover:bg-blue-50 hover:border-blue-200 rounded-lg opacity-0 group-hover:opacity-100 transition-all shadow-sm flex items-center gap-2 ml-auto"
                                                        >
                                                            <ArrowRight className="w-4 h-4" /> Voir Détails
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <div className="bg-white rounded-3xl border border-slate-200 p-16 text-center flex flex-col items-center justify-center shadow-sm">
                                    <PackageOpen className="w-16 h-16 text-slate-200 mb-4" />
                                    <h3 className="font-black text-slate-800 text-2xl mb-2">Aucune commande</h3>
                                    <p className="font-medium text-slate-500 max-w-md">Vous n'avez pas encore passé de commande auprès de ce fournisseur.</p>
                                    <button onClick={() => canOrder && openCreatePOForSupplier(sup.name)} disabled={!canOrder} className="mt-6 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white px-6 py-3 rounded-xl font-black shadow-lg shadow-emerald-500/30 flex items-center gap-2 transition-all">
                                        <Plus className="w-5 h-5"/> Créer un Bon de Commande
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    {activeTab === 'analytics' && (
                        <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
                            <div className="bg-white rounded-3xl border border-slate-200 p-16 text-center flex flex-col items-center justify-center shadow-sm">
                                <BrainCircuit className="w-16 h-16 text-indigo-200 mb-4" />
                                <h3 className="font-black text-slate-800 text-2xl mb-2">Analyse SCM & Performance</h3>
                                <p className="font-medium text-slate-500 max-w-md">Les métriques avancées (délais de livraison moyens, taux de conformité, évolution des prix) seront bientôt disponibles pour ce fournisseur.</p>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
