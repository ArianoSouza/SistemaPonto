import {
  Building2,
  ClipboardCheck,
  Clock,
  LayoutDashboard,
  LogOut,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuthStore } from '../store/authStore';

export function Layout() {
  const { user, clearSession } = useAuthStore();
  const navigate = useNavigate();

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore network errors on logout
    } finally {
      clearSession();
      navigate('/login');
    }
  };

  const navItems = [
    ...(user?.role === 'ADM'
      ? [
          { to: '/dashboard', label: 'Dashboard Ao Vivo', icon: LayoutDashboard },
          { to: '/colaboradores', label: 'Colaboradores & Jornadas', icon: Users },
          { to: '/ajustes', label: 'Ajustes & Relatórios', icon: ClipboardCheck },
        ]
      : []),
    ...(user?.role === 'ADM' || user?.role === 'FUNCIONARIO'
      ? [{ to: '/ponto', label: 'Bater Ponto', icon: Clock }]
      : []),
    ...(user?.role === 'ADM_MASTER'
      ? [{ to: '/master', label: 'Organizações (Master)', icon: Building2 }]
      : []),
  ];

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-bold tracking-tight text-slate-900">PontoSync</p>
                <p className="text-[11px] text-slate-500">Controle de Ponto • Brasília</p>
              </div>
            </div>

            <nav className="hidden md:flex items-center gap-1">
              {navItems.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    `flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`
                  }
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </NavLink>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-right hidden sm:block">
              <p className="text-sm font-semibold text-slate-800 leading-tight">{user?.full_name}</p>
              <p className="text-xs text-slate-500">
                {user?.role === 'ADM_MASTER'
                  ? 'Superadministrador'
                  : user?.role === 'ADM'
                    ? 'Administrador'
                    : 'Colaborador'}
              </p>
            </div>
            <button
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 transition cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
              Sair
            </button>
          </div>
        </div>

        {/* Mobile nav */}
        <div className="flex md:hidden gap-1 overflow-x-auto border-t border-slate-100 px-3 py-2">
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                  isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600'
                }`
              }
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </NavLink>
          ))}
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}
