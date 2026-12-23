import {
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  Server,
  ShieldAlert,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { ApiError, loginTotem, testServerConnection } from './api';
import { getSavedServerUrl, saveServerUrl } from './storage';
import type { AuthUser } from './types';

interface LoginViewProps {
  onLoggedIn: (user: AuthUser) => void;
}

export function LoginView({ onLoggedIn }: LoginViewProps) {
  const [serverUrl, setServerUrl] = useState(getSavedServerUrl());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testOk, setTestOk] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleTestServer = async () => {
    setError(null);
    setTestOk(null);
    setTesting(true);
    try {
      const normalized = saveServerUrl(serverUrl);
      setServerUrl(normalized);
      const health = await testServerConnection(normalized);
      const hora = new Date(health.server_time_local).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZone: 'America/Sao_Paulo',
      });
      setTestOk(`Conectado! Servidor OK (${hora} Brasília)`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setTestOk(null);
    setLoading(true);
    try {
      const normalized = saveServerUrl(serverUrl);
      setServerUrl(normalized);
      const user = await loginTotem(email.trim(), password);
      onLoggedIn(user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] w-full bg-[#F4F6FA] flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-3xl border border-slate-200/90 bg-white shadow-[0_20px_50px_rgba(15,23,42,0.08)] p-6 sm:p-8 space-y-6 animate-scale-pop">
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-[0_4px_14px_rgba(37,99,235,0.28)]">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-slate-950">PontoSync Totem</h1>
          <p className="text-xs text-slate-500">
            Terminal dedicado para registro de ponto na empresa
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Endereco do servidor */}
          <div className="rounded-2xl bg-slate-50 border border-slate-200/90 p-3.5 space-y-2">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <Server className="h-3.5 w-3.5 text-blue-600" />
              Endereço do Servidor na Rede
            </label>
            <div className="flex gap-2">
              <input
                type="url"
                required
                value={serverUrl}
                onChange={(e) => {
                  setServerUrl(e.target.value);
                  setTestOk(null);
                }}
                placeholder="http://192.168.58.210:3000"
                className="flex-1 min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
              <button
                type="button"
                onClick={handleTestServer}
                disabled={testing}
                className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white active:scale-95 disabled:opacity-50"
              >
                <Wifi className="h-3.5 w-3.5" />
                {testing ? '...' : 'Testar'}
              </button>
            </div>
            {testOk && (
              <p className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {testOk}
              </p>
            )}
          </div>

          {/* Conta TOTEM */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                E-mail da conta TOTEM
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  type="email"
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="totem@empresa.com"
                  className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3 py-2.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Senha</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-10 py-2.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-blue-600 py-3 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(37,99,235,0.28)] active:scale-[0.98] disabled:opacity-50"
          >
            {loading ? 'Conectando...' : 'Ativar Terminal Totem'}
          </button>
        </form>

        <p className="text-center text-[11px] text-slate-400">
          App dedicado (APK) • Funciona 100% na rede local
        </p>
      </div>
    </div>
  );
}
