export const PLIAGE_LEAD_ROLE = 'WORKSHOP_PLIAGE_LEAD';
export const PVC_PLIAGE_LEAD_ROLE = 'WORKSHOP_PVC_PLIAGE_LEAD';
export const ALU_LEAD_ROLE = 'WORKSHOP_ALU_LEAD';
export const ACIER_LEAD_ROLE = 'WORKSHOP_ACIER_LEAD';
export const ACIER_HOME = '/atelier/acier';
export const SHUTTERS_HOME = '/atelier/volet-roulant';
export const ALU_HOME = '/atelier/alu';
export const SCOPED_WORKSHOP_ROLES = [PLIAGE_LEAD_ROLE, PVC_PLIAGE_LEAD_ROLE, ALU_LEAD_ROLE, ACIER_LEAD_ROLE];
export const PVC_HOME = '/atelier/pvc';
export const PLIAGE_HOME = '/atelier/pliage';

const STOCK_HOME_ROLES = new Set(['MAGASINIER', 'CHEF_STOCK']);
const ATELIER_HOME_ROLES = new Set(['OPERATOR', 'DEBIT_OPERATOR', 'QUALITY_CONTROLLER', 'WORKSHOP_LEAD']);
const MANAGER_ROLES = new Set(['ADMIN', 'MANAGER', 'SUPER_ADMIN']);

const MANAGER_VIEW_PERMISSIONS = {
    'atelier-production': ['PROD_VIEW', 'SALES_EDIT', 'planning:assign'],
    'workshop-dispatch': ['PROD_VIEW', 'SALES_EDIT', 'planning:assign'],
    schedule: 'PLANNING_VIEW',
    planning_resources: 'PLANNING_RESOURCE_MANAGE',
    crm: 'SALES_VIEW',
    sales: 'SALES_VIEW',
    'sale-detail': 'SALES_VIEW',
    pos: 'SALES_EDIT',
    accounting: 'ACC_VIEW',
    stock_dashboard: ['STOCK_VIEW', 'inventory.approve_value'],
    stock: ['STOCK_VIEW', 'inventory.approve_value'],
    purchases: 'PURCHASES_VIEW',
};

export function getUserRoles(user) {
    return Array.from(new Set([
        user?.role,
        ...(Array.isArray(user?.roles) ? user.roles : []),
    ].filter(Boolean)));
}

export function userHasRole(user, role) {
    return getUserRoles(user).includes(role);
}

export function userHasAnyRole(user, allowedRoles) {
    const roles = new Set(getUserRoles(user));
    return allowedRoles.some(role => roles.has(role));
}

export function userHasPermission(user, permission) {
    const permissions = user?.permissions || [];
    return permissions.includes('*') || permissions.includes(permission);
}

export function canAccessManagerView(user, view) {
    if (getUserRoles(user).some(role => MANAGER_ROLES.has(role))) return true;
    const permission = MANAGER_VIEW_PERMISSIONS[view];
    if (Array.isArray(permission)) return permission.some(item => userHasPermission(user, item));
    if (permission) return userHasPermission(user, permission);
    return false;
}

export function getDefaultManagerView(user) {
    const roles = getUserRoles(user);
    if (roles.some(role => MANAGER_ROLES.has(role))) return 'atelier-production';
    if (roles.includes('WORKSHOP_LEAD') && userHasPermission(user, 'PROD_VIEW')) return 'workshop-dispatch';
    if (roles.includes('FINANCE') && userHasPermission(user, 'ACC_VIEW')) return 'accounting';
    if (roles.includes('TECHNICO_COMMERCIAL') && userHasPermission(user, 'SALES_VIEW')) return 'crm';
    if (userHasPermission(user, 'SALES_VIEW')) return 'crm';
    if (userHasPermission(user, 'ACC_VIEW')) return 'accounting';
    if (userHasPermission(user, 'PURCHASES_VIEW')) return 'purchases';
    if (userHasPermission(user, 'inventory.approve_value')) return 'stock_dashboard';
    if (userHasPermission(user, 'STOCK_VIEW')) return 'stock_dashboard';
    if (userHasPermission(user, 'SALES_EDIT')) return 'workshop-dispatch';
    return null;
}

export function isAtelierRole(role) {
    return ATELIER_HOME_ROLES.has(role);
}

export function isAtelierUser(user) {
    return getUserRoles(user).some(role => ATELIER_HOME_ROLES.has(role));
}

export function shouldUseStockMobile() {
    if (typeof window === 'undefined') return false;
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches
        || window.navigator.standalone === true;
    const mobileViewport = window.matchMedia?.('(max-width: 820px)').matches;
    const touchDevice = window.matchMedia?.('(pointer: coarse)').matches;
    return standalone || (mobileViewport && touchDevice);
}

export function getDefaultPathForUser(user) {
    const roles = getUserRoles(user);
    if (roles.includes(ACIER_LEAD_ROLE)) return ACIER_HOME;
    if (roles.includes(ALU_LEAD_ROLE)) return ALU_HOME;
    if (roles.includes(PVC_PLIAGE_LEAD_ROLE)) return PVC_HOME;
    if (roles.includes(PLIAGE_LEAD_ROLE)) return PLIAGE_HOME;
    if (roles.some(role => MANAGER_ROLES.has(role))) {
        return userHasPermission(user, 'SALES_EDIT') ? '/bureau' : '/manager';
    }
    if (roles.includes('WORKSHOP_LEAD') && userHasPermission(user, 'PROD_VIEW')) return '/manager?view=workshop-dispatch';
    if (
        roles.includes('TECHNICO_COMMERCIAL')
        || roles.includes('FINANCE')
        || (userHasPermission(user, 'SALES_VIEW') && userHasPermission(user, 'STOCK_VIEW'))
    ) {
        const view = getDefaultManagerView(user);
        if (view) return `/manager?view=${view}`;
    }
    if (roles.includes('SALES')) return '/crm';
    if (userHasPermission(user, 'ACC_VIEW')) return '/manager?view=accounting';
    if (userHasPermission(user, 'PURCHASES_VIEW')) return '/manager?view=purchases';
    if (roles.some(role => STOCK_HOME_ROLES.has(role))) return shouldUseStockMobile() ? '/stock-mobile' : '/stock/dashboard';
    if (roles.some(role => ATELIER_HOME_ROLES.has(role))) {
        if (userHasPermission(user, 'PROD_VIEW')) return '/workshop/tasks';
        const firstStation = Array.isArray(user?.stations) && user.stations.length > 0 ? user.stations[0] : null;
        const stationCode = typeof firstStation === 'string' ? firstStation : firstStation?.code;
        return `/dashboard/${stationCode || 'PVC_DEBIT'}`;
    }
    if (getDefaultManagerView(user) === 'workshop-dispatch') return '/manager?view=workshop-dispatch';
    return '/dashboard/PVC_DEBIT';
}
