import {
  Building2,
  ClipboardCheck,
  Clock,
  LayoutDashboard,
  LogOut,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuthStore } from '../store/authStore';
import { toast } from '../store/toastStore';
import { Avatar } from './ui/Avatar';

export function Layout() {
  const { user, clearSession } = useAuthStore();
  const navigate = useNavigate();
  const [clockText, setClockText] = useState(() =>
    new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'America/Sao_Paulo',
    })
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      setClockText(
        new Date().toLocaleTimeString('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'America/Sao_Paulo',
        })
      );
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignora erro de rede ao sair
    } finally {
      clearSession();
      toast.info('Sessão encerrada', 'Você saiu da sua conta com segurança.');
      navigate('/login');
    }
  };

  const navItems = [
    ...(user?.role === 'ADM'
      ? [
          { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
          { to: '/colaboradores', label: 'Colaboradores', icon: Users },
          { to: '/ajustes', label: 'RH & Relatórios', icon: ClipboardCheck },
        ]
      : []),
    ...(user?.role === 'ADM' || user?.role === 'FUNCIONARIO'
      ? [{ to: '/ponto', label: 'Bater Ponto', icon: Clock }]
      : []),
    ...(user?.role === 'ADM_MASTER'
      ? [{ to: '/master', label: 'Organizações', icon: Building2 }]
      : []),
  ];

  const roleLabel =
    user?.role === 'ADM_MASTER'
      ? 'Superadmin'
      : user?.role === 'ADM'
        ? 'Administrador'
        : 'Colaborador';

  return (
    <div className="min-h-screen bg-[#F7F8FA] flex flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1380px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          {/* Brand + Nav */}
          <div className="flex items-center gap-6 min-w-0">
            <div className="flex items-center gap-2.5 shrink-0">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-[0_2px_8px_rgba(37,99,235,0.28)]">
                <ShieldCheck className="h-[18px] w-[18px]" />
              </div>
              <div className="leading-tight">
                <span className="text-[15px] font-bold tracking-tight text-slate-900">
                  PontoSync
                </span>
                <span className="block text-[11px] font-medium text-slate-400">
                  Ponto & Jornadas
                </span>
              </div>
            </div>

            <div className="hidden md:block h-5 w-px bg-slate-200/80" />

            <nav className="hidden md:flex items-center gap-1 rounded-xl bg-slate-100/75 p-1 ring-1 ring-slate-200/60">
              {navItems.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    `inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-[13px] font-medium transition-all ${
                      isActive
                        ? 'bg-white text-slate-950 shadow-[0_1px_2px_rgba(15,23,42,0.08)] ring-1 ring-slate-200/70'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      <Icon
                        className={`h-4 w-4 ${isActive ? 'text-blue-600' : 'text-slate-400'}`}
                      />
                      {label}
                    </>
                  )}
                </NavLink>
              ))}
            </nav>
          </div>

          {/* Right cluster: clock pill + profile + logout */}
          <div className="flex items-center gap-3 shrink-0">
            <div
              title="Horário de Brasília"
              className="hidden lg:inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-600 tabular-nums"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span className="font-mono font-semibold text-slate-700">{clockText}</span>
              <span className="text-[10px] text-slate-400">BRT</span>
            </div>

            <div className="flex items-center gap-2.5 pl-1">
              <Avatar name={user?.full_name || 'PS'} size="sm" />
              <div className="hidden sm:block text-left leading-tight">
                <p className="text-[13px] font-semibold text-slate-900 max-w-[160px] truncate">
                  {user?.full_name}
                </p>
                <p className="text-[11px] font-medium text-slate-500">{roleLabel}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleLogout}
              title="Encerrar sessão"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 hover:border-slate-300 active:scale-[0.98] transition cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          </div>
        </div>

        {/* Mobile nav */}
        <div className="flex md:hidden gap-1.5 overflow-x-auto border-t border-slate-100 bg-white/95 px-4 py-2">
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  isActive
                    ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-600/15'
                    : 'text-slate-600 hover:bg-slate-100'
                }`
              }
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </NavLink>
          ))}
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1380px] flex-1 px-4 py-6 sm:px-6 lg:px-8 animate-fade-in">
        <Outlet />
      </main>
    </div>
  );
}
