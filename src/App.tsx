import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Layout } from './components/Layout';
import {
  FullScreenAuthLoader,
  ProtectedRoute,
  PublicOnlyRoute,
} from './components/ProtectedRoute';
import { AuthProvider, useAuth } from './context/AuthContext';
import { useNotifications } from './context/NotificationContext';
import { getExpiryStatus, isLowStock } from './lib/format';
import { loadWorkspaceData, type PharmacyWorkspaceData } from './lib/store';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import {
  InventoryPage,
  type InventoryAlertFilter,
} from './pages/InventoryPage';
import { PatientsPage } from './pages/PatientsPage';
import { PosPage } from './pages/PosPage';
import { SalesHistoryPage } from './pages/SalesHistoryPage';
import { SettingsPage } from './pages/SettingsPage';
import { SuppliersPage } from './pages/SuppliersPage';
import type { PharmacyProfile } from './types';

const VALID_FILTERS = new Set<InventoryAlertFilter>([
  'all',
  'expired',
  'expiring',
  'low-stock',
  'archived',
]);

function AuthenticatedShell() {
  const { user, signOut } = useAuth();
  const notify = useNotifications();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [workspace, setWorkspace] = useState<PharmacyWorkspaceData | null>(null);
  const [dataError, setDataError] = useState('');

  const userId = user?.id;

  const fetchWorkspace = useCallback(async (uid: string) => {
    setDataError('');
    try {
      const data = await loadWorkspaceData(uid);
      setWorkspace(data);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : 'Could not load pharmacy data.'
      );
    }
  }, []);

  useEffect(() => {
    if (userId) {
      void fetchWorkspace(userId);
    } else {
      setWorkspace(null);
    }
  }, [userId, fetchWorkspace]);

  const handleRefresh = useCallback(async () => {
    if (!userId) return;
    await fetchWorkspace(userId);
  }, [userId, fetchWorkspace]);

  const handleSignOut = useCallback(async () => {
    try {
      await signOut();
      setWorkspace(null);
      notify.info('Signed out', 'You have been logged out safely.');
      navigate('/login', { replace: true });
    } catch (err) {
      notify.notifyError('Sign out', err);
    }
  }, [signOut, navigate, notify]);

  const handleProfileSaved = useCallback((updated: PharmacyProfile) => {
    setWorkspace((prev) => (prev ? { ...prev, profile: updated } : prev));
  }, []);

  const handleGoToInventory = useCallback(
    (filter: InventoryAlertFilter) => {
      if (filter === 'all') {
        navigate('/medicines');
      } else {
        navigate(`/medicines?filter=${filter}`);
      }
    },
    [navigate]
  );

  const inventoryFilter = useMemo<InventoryAlertFilter>(() => {
    const raw = searchParams.get('filter') as InventoryAlertFilter | null;
    return raw && VALID_FILTERS.has(raw) ? raw : 'all';
  }, [searchParams]);

  const handleAlertFilterChange = useCallback(
    (filter: InventoryAlertFilter) => {
      if (filter === 'all') {
        setSearchParams({}, { replace: true });
      } else {
        setSearchParams({ filter }, { replace: true });
      }
    },
    [setSearchParams]
  );

  const activeMedicines = useMemo(
    () => (workspace?.medicines ?? []).filter((m) => !m.is_archived),
    [workspace]
  );

  const alertCount = useMemo(() => {
    return activeMedicines.filter(
      (m) =>
        getExpiryStatus(m.expiry_date) !== 'ok' || isLowStock(m.stock_quantity)
    ).length;
  }, [activeMedicines]);

  if (!user) return null;

  if (!workspace) {
    if (dataError) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-[#f4f8f9] p-6 text-center dark:bg-[#0b1220]">
          <div className="w-full max-w-md rounded-3xl border border-red-200 bg-white p-6 shadow-sm dark:border-red-800/70 dark:bg-slate-900">
            <AlertCircle className="mx-auto mb-3 h-10 w-10 text-red-600 dark:text-red-400" />
            <h1 className="text-xl font-extrabold text-slate-900 dark:text-slate-100">
              Could not load data
            </h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{dataError}</p>
            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void fetchWorkspace(user.id)}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-teal-700 px-5 text-sm font-extrabold text-white hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500"
              >
                <RefreshCw className="h-4 w-4" />
                Try Again
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="inline-flex min-h-11 items-center justify-center rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Log Out
              </button>
            </div>
          </div>
        </div>
      );
    }

    return <FullScreenAuthLoader message="Opening your pharmacy..." />;
  }

  return (
    <Layout
      profile={workspace.profile}
      onSignOut={() => void handleSignOut()}
      alertCount={alertCount}
    >
      <Routes>
        <Route index element={<Navigate to="/pos" replace />} />
        <Route
          path="pos"
          element={
            <PosPage
              profile={workspace.profile}
              medicines={activeMedicines}
              patients={workspace.patients}
              onSaleCompleted={async () => {
                await handleRefresh();
              }}
            />
          }
        />
        <Route
          path="dashboard"
          element={
            <DashboardPage
              profile={workspace.profile}
              medicines={activeMedicines}
              sales={workspace.sales}
              onGoToPos={() => navigate('/pos')}
              onGoToInventory={handleGoToInventory}
            />
          }
        />
        <Route
          path="medicines"
          element={
            <InventoryPage
              key={inventoryFilter}
              profile={workspace.profile}
              medicines={workspace.medicines}
              suppliers={workspace.suppliers}
              patients={workspace.patients}
              initialAlertFilter={inventoryFilter}
              onAlertFilterChange={handleAlertFilterChange}
              onSellMedicine={(med) =>
                navigate(`/pos?sell=${encodeURIComponent(med.id)}`)
              }
              onRefresh={handleRefresh}
            />
          }
        />
        <Route
          path="sales"
          element={
            <SalesHistoryPage
              profile={workspace.profile}
              sales={workspace.sales}
              patients={workspace.patients}
              onRefresh={handleRefresh}
            />
          }
        />
        <Route
          path="suppliers"
          element={
            <SuppliersPage
              profile={workspace.profile}
              suppliers={workspace.suppliers}
              medicines={activeMedicines}
              onRefresh={handleRefresh}
            />
          }
        />
        <Route
          path="patients"
          element={
            <PatientsPage
              patients={workspace.patients}
              sales={workspace.sales}
              onRefresh={handleRefresh}
            />
          }
        />
        <Route
          path="settings"
          element={
            <SettingsPage
              profile={workspace.profile}
              onSaved={handleProfileSaved}
              onSignOut={() => void handleSignOut()}
            />
          }
        />
        <Route path="*" element={<Navigate to="/pos" replace />} />
      </Routes>
    </Layout>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          {/* Public-only Auth Routes */}
          <Route element={<PublicOnlyRoute />}>
            <Route path="/login" element={<AuthPage initialMode="login" />} />
            <Route path="/signup" element={<AuthPage initialMode="signup" />} />
          </Route>

          {/* Protected Pharmacy App Routes */}
          <Route element={<ProtectedRoute />}>
            <Route path="/*" element={<AuthenticatedShell />} />
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
