import {
  ArrowRight,
  Clock,
  Eye,
  EyeOff,
  Lock,
  Mail,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import { useAuthStore } from '../../store/authStore';
import { toast } from '../../store/toastStore';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nowClock, setNowClock] = useState(() => new Date());

  const setSession = useAuthStore((s) => s.setSession);
  const navigate = useNavigate();

  useEffect(() => {
    const id = window.setInterval(() => setNowClock(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await api.login(email.trim(), password);
      setSession(data.access_token, data.user);
      toast.success(`Bem-vindo, ${data.user.full_name.split(' ')[0]}!`, 'Sessão autenticada com sucesso.');
      if (data.user.role === 'ADM_MASTER') {
        navigate('/master', { replace: true });
      } else if (data.user.role === 'ADM') {
        navigate('/dashboard', { replace: true });
      } else if (data.user.role === 'TOTEM') {
        navigate('/totem', { replace: true });
      } else {
        navigate('/ponto', { replace: true });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Falha ao conectar ao servidor.');
    } finally {
      setLoading(false);
    }
  };

  const formattedClock = nowClock.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: 'America/Sao_Paulo',
  });

  return (
    <div className="min-h-screen bg-[#F7F8FA] grid grid-cols-1 lg:grid-cols-12">
      {/* Left showcase panel */}
      <div className="hidden lg:flex lg:col-span-6 xl:col-span-7 relative overflow-hidden border-r border-slate-200/80 bg-white p-12 flex-col justify-between">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.45]"
          style={{
            backgroundImage:
              'radial-gradient(#cbd5e1 1px, transparent 1px)',
            backgroundSize: '24px 24px',
          }}
        />
        <div className="pointer-events-none absolute -top-32 -right-32 h-96 w-96 rounded-full bg-blue-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-32 -left-24 h-80 w-80 rounded-full bg-emerald-500/10 blur-3xl" />

        <div className="relative z-10 mx-auto flex h-full w-full max-w-xl flex-col justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-[0_4px_14px_rgba(37,99,235,0.3)]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <p className="text-base font-bold tracking-tight text-slate-900">PontoSync</p>
              <p className="text-xs text-slate-500">Gestão Inteligente de Ponto & Jornadas</p>
            </div>
          </div>

          <div className="space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200/80 bg-emerald-50/80 px-3 py-1 text-xs font-semibold text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Horário Oficial de Brasília •{' '}
              <span className="font-mono tabular-nums">{formattedClock}</span>
            </div>
            <h1 className="text-4xl font-bold tracking-tight text-slate-950 leading-[1.15]">
              Controle de ponto preciso, auditável e em tempo real.
            </h1>
            <p className="text-base text-slate-500 leading-relaxed">
              Reconhecimento facial offline com prova de vida, cálculo CLT automático (incluindo
              adicional noturno e banco de horas), fechamento de folha e relatórios completos.
            </p>

            <div className="grid grid-cols-2 gap-3.5 pt-2">
              <div className="rounded-2xl border border-slate-200/80 bg-white/90 p-4 shadow-2xs">
                <ScanFace className="h-5 w-5 text-blue-600 mb-2" />
                <p className="text-sm font-semibold text-slate-900">Reconhecimento Facial</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Prova de vida local e vetores 512D sem armazenar fotos cruas (LGPD).
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200/80 bg-white/90 p-4 shadow-2xs">
                <Clock className="h-5 w-5 text-emerald-600 mb-2" />
                <p className="text-sm font-semibold text-slate-900">Imutável & SHA-256</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Cadeia criptográfica com NSR sequencial e trilha de auditoria.
                </p>
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-400">
            Multi-tenant isolado • Sincronizado em America/Sao_Paulo
          </p>
        </div>
      </div>

      {/* Right login card */}
      <div className="lg:col-span-6 xl:col-span-5 flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-[400px] animate-fade-up">
          {/* Mobile brand */}
          <div className="mb-8 flex items-center justify-center gap-2.5 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <p className="text-lg font-bold tracking-tight text-slate-900">PontoSync</p>
              <p className="text-xs text-slate-500">Controle de Ponto & Jornadas</p>
            </div>
          </div>

          <div className="surface-card rounded-2xl p-7 sm:p-8">
            <div className="mb-6">
              <h2 className="text-xl font-bold tracking-tight text-slate-950">Entrar na conta</h2>
              <p className="mt-1 text-sm text-slate-500">
                Use seu e-mail corporativo e senha para acessar.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  E-mail corporativo
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type="email"
                    required
                    autoFocus
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="voce@empresa.com.br"
                    className="input-clean pl-10"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Senha
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="••••••••"
                    className="input-clean pl-10 pr-10"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 animate-fade-in">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white shadow-[0_2px_8px_rgba(37,99,235,0.28)] hover:bg-blue-700 active:scale-[0.98] disabled:opacity-60 transition cursor-pointer"
              >
                {loading ? (
                  <>
                    <span className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                    Autenticando...
                  </>
                ) : (
                  <>
                    Entrar no Sistema
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </form>
          </div>

          <p className="mt-5 text-center text-xs text-slate-400">
            Relógio oficial sincronizado no servidor • America/Sao_Paulo
          </p>
        </div>
      </div>
    </div>
  );
}
