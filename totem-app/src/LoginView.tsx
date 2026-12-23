import { CheckCircle2, Lock, Mail, Server, ShieldAlert, ShieldCheck, Wifi } from 'lucide-react';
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
    <div className="min-h-[100dvh] w-full bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-3xl bg-white shadow-2xl p-6 sm:p-8 space-y-5">
        <div className="text-center space-y-1.5">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-md">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">PontoSync Totem</h1>
          <p className="text-xs text-slate-500">
            Terminal dedicado para registro de ponto na empresa
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Endereco do servidor */}
          <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <Server className="h-3.5 w-3.5 text-indigo-600" />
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
                placeholder="http://192.168.1.24:3000"
                className="flex-1 min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-800 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleTestServer}
                disabled={testing}
                className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-slate-800 px-3 py-2 text-xs font-semibold text-white active:scale-95 disabled:opacity-50"
              >
                <Wifi className="h-3.5 w-3.5" />
                {testing ? '...' : 'Testar'}
              </button>
            </div>
            {testOk && (
              <p className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {testOk}
              </p>
            )}
          </div>

          {/* Conta TOTEM */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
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
                  className="w-full rounded-xl border border-slate-300 pl-10 pr-3 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Senha</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-slate-300 pl-10 pr-3 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-bold text-white shadow-md active:scale-[0.99] disabled:opacity-50"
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
