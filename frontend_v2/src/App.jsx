import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './context/AuthContext';
import VisualFoundation from './components/VisualFoundation';
import FloatingInsightAssistant from './components/FloatingInsightAssistant';
import { ACIER_HOME, ACIER_LEAD_ROLE, SHUTTERS_HOME, ALU_HOME, ALU_LEAD_ROLE, getDefaultManagerView, getDefaultPathForUser, PLIAGE_HOME, PLIAGE_LEAD_ROLE, PVC_HOME, PVC_PLIAGE_LEAD_ROLE, userHasAnyRole, userHasRole } from './utils/roleNavigation';

const BureauPage = lazy(() => import('./pages/BureauPage'));
const FleetOffice = lazy(() => import('./pages/FleetOffice'));
const FleetKiosk = lazy(() => import('./pages/FleetKiosk'));
const FleetPhone = lazy(() => import('./pages/FleetPhotos').then(m => ({ default: m.FleetPhone })));
const WorkshopKioskPage = lazy(() => import('./pages/WorkshopKioskPage'));
const Login = lazy(() => import('./pages/Login'));
const OperatorDashboard = lazy(() => import('./pages/OperatorDashboard'));
const WorkshopTasksPage = lazy(() => import('./pages/WorkshopTasksPage'));
const WorkshopPliagePage = lazy(() => import('./components/WorkshopInternalActivities')
    .then(module => ({ default: module.WorkshopPliagePage })));
const WorkshopPvcPliagePage = lazy(() => import('./pages/WorkshopPvcPliagePage'));
const ManagerDashboard = lazy(() => import('./pages/ManagerDashboard'));
const CRMWorkspacePage = lazy(() => import('./pages/CRMWorkspacePage'));
const SaleDetailPage = lazy(() => import('./pages/SaleDetailPage'));
const ManualUpload = lazy(() => import('./pages/ManualUpload'));
const MMGDossiers = lazy(() => import('./pages/MMGDossiers'));
const MeasureMissionPage = lazy(() => import('./pages/MeasureMissionPage'));
const POSDashboard = lazy(() => import('./pages/POSDashboard'));
const StockDashboard = lazy(() => import('./pages/StockDashboard'));
const StockMobileDashboard = lazy(() => import('./pages/StockMobileDashboard'));
const ClientPortal = lazy(() => import('./pages/ClientPortal'));
const DriverDashboard = lazy(() => import('./pages/DriverDashboard'));
const SchedulePage = lazy(() => import('./pages/SchedulePage'));

const PageLoader = () => (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm font-bold text-slate-500">
        Chargement...
    </div>
);

const ProtectedRoute = ({ children }) => {
    const { user } = useAuth();
    if (!user) return <Navigate to={sessionStorage.getItem('mmg-workshop-kiosk') === '1' ? '/atelier' : '/login'} replace />;
    return children;
};

const RoleRoute = ({ children, allowedRoles }) => {
    const { user } = useAuth();
    if (!user) return <Navigate to={sessionStorage.getItem('mmg-workshop-kiosk') === '1' ? '/atelier' : '/login'} replace />;
    if (!userHasAnyRole(user, allowedRoles)) return <Navigate to="/dashboard" replace />;
    return children;
};

const PermissionRoute = ({ children, permission }) => {
    const { user } = useAuth();
    if (!user) return <Navigate to={sessionStorage.getItem('mmg-workshop-kiosk') === '1' ? '/atelier' : '/login'} replace />;
    const permissions = user.permissions || [];
    if (!permissions.includes('*') && !permissions.includes(permission)) {
        return <Navigate to="/dashboard" replace />;
    }
    return children;
};

const ManagerPortalRoute = ({ children }) => {
    const { user } = useAuth();
    if (!user) return <Navigate to={sessionStorage.getItem('mmg-workshop-kiosk') === '1' ? '/atelier' : '/login'} replace />;
    if (!getDefaultManagerView(user)) {
        return <Navigate to={getDefaultPathForUser(user)} replace />;
    }
    return children;
};

const SaleDetailRedirect = () => {
    const { saleId } = useParams();
    return <SaleDetailPage saleId={saleId} />;
};

const DefaultDashboardRedirect = () => {
    const { user } = useAuth();
    if (!user) return <Navigate to={sessionStorage.getItem('mmg-workshop-kiosk') === '1' ? '/atelier' : '/login'} replace />;
    return <Navigate to={getDefaultPathForUser(user)} replace />;
};

function UserRoutes({ children }) {
    const { user } = useAuth();
    const { pathname, search } = useLocation();
    if (user?.kiosk && user.workshopOperatorEnabled && pathname === '/workshop/tasks'
        && new URLSearchParams(search).get('atelier') === 'AUTRES'
        && userHasAnyRole(user, [ALU_LEAD_ROLE, ACIER_LEAD_ROLE, PVC_PLIAGE_LEAD_ROLE])) {
        return <WorkshopTasksPage workshop="AUTRES" />;
    }
    if (userHasAnyRole(user, [ALU_LEAD_ROLE, ACIER_LEAD_ROLE])) {
        const steel = userHasRole(user, ACIER_LEAD_ROLE);
        const home = steel ? ACIER_HOME : ALU_HOME;
        const material = steel ? 'ACIER' : 'ALU';
        return <Routes>
            <Route path={home} element={<WorkshopPvcPliagePage workshop={material} />} />
            {user.workshopOperatorEnabled && <Route path={home + '/mes-taches'}
                element={<WorkshopPvcPliagePage workshop={material} personal />} />}
            <Route path="*" element={<Navigate to={user.kiosk && pathname === '/workshop/tasks' ? home + '?vue=accueil' : home} replace />} />
        </Routes>;
    }
    if (userHasRole(user, PVC_PLIAGE_LEAD_ROLE)) {
        if (user.kiosk && !user.workshopAssignmentEnabled) {
            return <Routes>
                <Route path="/workshop/tasks" element={<WorkshopTasksPage />} />
                <Route path="*" element={<Navigate to={pathname.startsWith(PLIAGE_HOME) ? '/workshop/tasks?atelier=PLIAGE' : '/workshop/tasks'} replace />} />
            </Routes>;
        }
        const requestedWorkshop = new URLSearchParams(search).get('atelier');
        const startingWorkshop = user.managesShutters && requestedWorkshop === 'VOLET_ROULANT'
            ? SHUTTERS_HOME : ['PLIAGE', 'AUTRES'].includes(requestedWorkshop) ? PLIAGE_HOME : PVC_HOME;
        return (
            <Routes>
                {user.managesShutters && <>
                    <Route path={SHUTTERS_HOME} element={<WorkshopPvcPliagePage workshop="VOLET_ROULANT" />} />
                    {user.workshopOperatorEnabled && <Route path={SHUTTERS_HOME + '/mes-taches'}
                        element={<WorkshopPvcPliagePage workshop="VOLET_ROULANT" personal />} />}
                </>}
                <Route path={PVC_HOME} element={<WorkshopPvcPliagePage workshop="PVC" />} />
                <Route path={PLIAGE_HOME} element={<WorkshopPvcPliagePage workshop="PLIAGE" />} />
                {user.workshopOperatorEnabled && <>
                    <Route path={PVC_HOME + '/mes-taches'} element={<WorkshopPvcPliagePage workshop="PVC" personal />} />
                    <Route path={PLIAGE_HOME + '/mes-taches'} element={<WorkshopPvcPliagePage workshop="PLIAGE" personal />} />
                </>}
                <Route path="*" element={<Navigate to={user.kiosk ? startingWorkshop + '?vue=accueil' : PVC_HOME} replace />} />
            </Routes>
        );
    }
    if (!userHasRole(user, PLIAGE_LEAD_ROLE)) return children;
    return (
        <Routes>
            <Route path={PLIAGE_HOME} element={<WorkshopPliagePage />} />
            <Route path="*" element={<Navigate to={PLIAGE_HOME} replace />} />
        </Routes>
    );
}

const queryClient = new QueryClient();

export default function App() {
    if (['/parc-auto','/parc-photo'].includes(window.location.pathname)) {
        return <Suspense fallback={<PageLoader />}>{window.location.pathname === '/parc-auto' ? <FleetKiosk /> : <FleetPhone />}</Suspense>;
    }
    return (
        <QueryClientProvider client={queryClient}>
            <AuthProvider>
                <BrowserRouter>
                    <VisualFoundation />
                    <Suspense fallback={<PageLoader />}>
                        <UserRoutes>
                        <Routes>
                            <Route path="/login" element={<Login />} />
                            <Route path="/bureau" element={<RoleRoute allowedRoles={['ADMIN','MANAGER','SUPER_ADMIN']}><PermissionRoute permission="SALES_EDIT"><BureauPage /></PermissionRoute></RoleRoute>} />
                            <Route path="/parc" element={<RoleRoute allowedRoles={['ADMIN','MANAGER','SUPER_ADMIN']}><FleetOffice /></RoleRoute>} />
                            <Route path="/atelier" element={<WorkshopKioskPage />} />
                            {/* PUBLIC PORTAL ROUTE (NO AUTH REQUIRED) */}
                            <Route path="/portal/sign/:token" element={<ClientPortal />} />

                            <Route
                                path="/dashboard"
                                element={<DefaultDashboardRedirect />}
                            />
                            <Route
                                path="/dashboard/:stationId"
                                element={
                                    <ProtectedRoute>
                                        <OperatorDashboard />
                                    </ProtectedRoute>
                                }
                            />
                            <Route
                                path="/workshop/tasks"
                                element={
                                    <PermissionRoute permission="PROD_VIEW">
                                        <WorkshopTasksPage />
                                    </PermissionRoute>
                                }
                            />
                            <Route
                                path="/manager"
                                element={
                                    <ManagerPortalRoute>
                                        <ManagerDashboard />
                                    </ManagerPortalRoute>
                                }
                            />
                            <Route
                                path="/sales/:saleId"
                                element={
                                    <PermissionRoute permission="SALES_VIEW">
                                        <SaleDetailRedirect />
                                    </PermissionRoute>
                                }
                            />
                            <Route
                                path="/crm"
                                element={
                                    <PermissionRoute permission="SALES_VIEW">
                                        <CRMWorkspacePage />
                                    </PermissionRoute>
                                }
                            />
                            <Route
                                path="/mmg"
                                element={
                                    <PermissionRoute permission="SALES_VIEW">
                                        <MMGDossiers />
                                    </PermissionRoute>
                                }
                            />
                            <Route
                                path="/measure-missions/new"
                                element={
                                    <ProtectedRoute>
                                        <MeasureMissionPage />
                                    </ProtectedRoute>
                                }
                            />
                            <Route
                                path="/measure-missions/:missionId"
                                element={
                                    <ProtectedRoute>
                                        <MeasureMissionPage />
                                    </ProtectedRoute>
                                }
                            />
                            <Route
                                path="/upload"
                                element={
                                    <RoleRoute allowedRoles={['ADMIN', 'MANAGER']}>
                                        <ManualUpload />
                                    </RoleRoute>
                                }
                            />
                            <Route
                                path="/pos"
                                element={
                                    <ProtectedRoute>
                                        <POSDashboard />
                                    </ProtectedRoute>
                                }
                            />
                            <Route
                                path="/stock"
                                element={
                                    <ProtectedRoute>
                                        <StockDashboard surface="management" />
                                    </ProtectedRoute>
                                }
                            />
                            <Route
                                path="/stock/dashboard"
                                element={
                                    <ProtectedRoute>
                                        <StockDashboard surface="dashboard" />
                                    </ProtectedRoute>
                                }
                            />
                            <Route
                                path="/stock-mobile"
                                element={
                                    <ProtectedRoute>
                                        <StockMobileDashboard />
                                    </ProtectedRoute>
                                }
                            />
                            <Route
                                path="/planning"
                                element={
                                    <PermissionRoute permission="PLANNING_VIEW">
                                        <SchedulePage />
                                    </PermissionRoute>
                                }
                            />
                            <Route
                                path="/driver"
                                element={
                                    <ProtectedRoute>
                                        <DriverDashboard />
                                    </ProtectedRoute>
                                }
                            />
                            <Route path="*" element={<Navigate to="/dashboard" replace />} />
                        </Routes>
                        <FloatingInsightAssistant />
                        </UserRoutes>
                    </Suspense>
                </BrowserRouter>
            </AuthProvider>
        </QueryClientProvider>
    );
}
