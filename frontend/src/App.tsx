import { ShieldCheck } from 'lucide-react';
import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { hydrateSession } from './api/client';
import type { UserRole } from './api/types';
import { Layout } from './components/Layout';
import { ToastViewport } from './components/ui/ToastViewport';
import { AdjustmentsAndReportsPage } from './features/adjustments/AdjustmentsAndReportsPage';
import { LoginPage } from './features/auth/LoginPage';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { EmployeesPage } from './features/employees/EmployeesPage';
import { MasterPage } from './features/master/MasterPage';
import { PunchPage } from './features/punch/PunchPage';
import { TotemPage } from './features/punch/TotemPage';
import { useAuthStore } from './store/authStore';

function ProtectedRoute({
  children,
  allowedRoles,
}: {
  children: React.ReactNode;
  allowedRoles?: UserRole[];
}) {
  const { user, accessToken, isHydrated } = useAuthStore();

  if (!isHydrated) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] flex flex-col items-center justify-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm animate-pulse">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <p className="text-sm font-medium text-slate-500">Verificando sessão...</p>
      </div>
    );
  }
  if (!user || !accessToken) {
    return <Navigate to="/login" replace />;
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    const fallback =
      user.role === 'ADM_MASTER'
        ? '/master'
        : user.role === 'ADM'
          ? '/dashboard'
          : user.role === 'TOTEM'
            ? '/totem'
            : '/ponto';
    return <Navigate to={fallback} replace />;
  }
  return <>{children}</>;
}

function HomeRedirect() {
  const { user, isHydrated } = useAuthStore();
  if (!isHydrated) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'ADM_MASTER') return <Navigate to="/master" replace />;
  if (user.role === 'ADM') return <Navigate to="/dashboard" replace />;
  if (user.role === 'TOTEM') return <Navigate to="/totem" replace />;
  return <Navigate to="/ponto" replace />;
}

export function App() {
  useEffect(() => {
    hydrateSession();
  }, []);

  return (
    <BrowserRouter>
      <ToastViewport />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/totem"
          element={
            <ProtectedRoute allowedRoles={['TOTEM']}>
              <TotemPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <Layout />
            </ProtectedRoute>
          }
        >
          <Route index element={<HomeRedirect />} />
          <Route
            path="dashboard"
            element={
              <ProtectedRoute allowedRoles={['ADM']}>
                <DashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="colaboradores"
            element={
              <ProtectedRoute allowedRoles={['ADM']}>
                <EmployeesPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="ajustes"
            element={
              <ProtectedRoute allowedRoles={['ADM']}>
                <AdjustmentsAndReportsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="ponto"
            element={
              <ProtectedRoute allowedRoles={['ADM', 'FUNCIONARIO']}>
                <PunchPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="master"
            element={
              <ProtectedRoute allowedRoles={['ADM_MASTER']}>
                <MasterPage />
              </ProtectedRoute>
            }
          />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
