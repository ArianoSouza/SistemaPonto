import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Delete,
  Fingerprint,
  KeyRound,
  LocateFixed,
  LogOut,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, identifyByPin, logoutTotem, punchWithPin } from './api';
import { captureNativeOrWebGps } from './gps';
import {
  type AuthUser,
  formatTimeShort,
  type GeoCoords,
  PUNCH_LABELS,
  type TimeEntry,
  type TotemIdentifyInfo,
} from './types';

interface TotemViewProps {
  user: AuthUser;
  onLoggedOut: () => void;
}

export function TotemView({ user, onLoggedOut }: TotemViewProps) {
  const [pin, setPin] = useState('');
  const [identified, setIdentified] = useState<TotemIdentifyInfo | null>(null);
  const [coords, setCoords] = useState<GeoCoords | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  const [identifying, setIdentifying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ entry: TimeEntry; name: string } | null>(null);
  const [nowDisplay, setNowDisplay] = useState<Date>(new Date());

  useEffect(() => {
    const id = setInterval(() => setNowDisplay(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const captureGps = useCallback(async () => {
    setGeoError(null);
    setGeoLoading(true);
    try {
      const next = await captureNativeOrWebGps();
      setCoords(next);
    } catch (err) {
      setGeoError((err as Error).message || 'GPS indisponível.');
    } finally {
      setGeoLoading(false);
    }
  }, []);

  useEffect(() => {
    void captureGps();
    // Atualiza GPS silenciosamente a cada 5 minutos para manter coordenada fresca
    const interval = setInterval(() => {
      void captureGps();
    }, 5 * 60_000);
    return () => clearInterval(interval);
  }, [captureGps]);

  const runIdentify = async (rawPin: string) => {
    setError(null);
    setIdentifying(true);
    try {
      const info = await identifyByPin(rawPin);
      setIdentified(info);
      setReceipt(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
      setPin('');
    } finally {
      setIdentifying(false);
    }
  };

  const handlePinChange = (nextVal: string) => {
    const clean = nextVal.replace(/\D/g, '').slice(0, 6);
    setPin(clean);
    setError(null);
    if (clean.length === 6) {
      void runIdentify(clean);
    }
  };

  const handleDigitClick = (digit: string) => {
    if (pin.length >= 6 || identifying) return;
    handlePinChange(pin + digit);
  };

  const handleIdentifySubmit = (e: FormEvent) => {
    e.preventDefault();
    if (pin.length === 6 && !identifying) {
      void runIdentify(pin);
    }
  };

  const handleConfirmPunch = async () => {
    if (!identified) return;
    if (!coords) {
      setError('Aguarde a captura do GPS ou toque no botão GPS para atualizar.');
      return;
    }
    setError(null);
    setConfirming(true);
    try {
      const entry = await punchWithPin({
        pin,
        expected_user_id: identified.user_id,
        latitude: coords.latitude,
        longitude: coords.longitude,
        geo_accuracy_meters: coords.accuracy,
        client_reported_at: new Date().toISOString(),
      });
      setReceipt({ entry, name: identified.full_name });
      setIdentified(null);
      setPin('');
      setTimeout(() => setReceipt(null), 8000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setConfirming(false);
    }
  };

  const handleCancelConfirmation = () => {
    setIdentified(null);
    setPin('');
    setError(null);
  };

  const handleExit = async () => {
    await logoutTotem();
    onLoggedOut();
  };

  const spClock = nowDisplay.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZone: 'America/Sao_Paulo',
  });
  const spDate = nowDisplay.toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'America/Sao_Paulo',
  });

  return (
    <div className="min-h-[100dvh] w-full bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 flex flex-col justify-between p-3 sm:p-5 select-none">
      {/* Barra superior */}
      <div className="mx-auto w-full max-w-4xl flex items-center justify-between text-slate-300 shrink-0 pt-1">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="h-5 w-5 text-indigo-400 shrink-0" />
          <span className="text-sm font-semibold text-white truncate">
            PontoSync • {user.full_name}
          </span>
        </div>

        <button
          type="button"
          onClick={handleExit}
          className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-medium text-slate-200 active:bg-white/20"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sair
        </button>
      </div>

      {/* Painel central */}
      <div className="mx-auto w-full max-w-4xl flex-1 flex items-center justify-center py-3">
        <div className="w-full rounded-3xl bg-white shadow-2xl overflow-hidden grid grid-cols-1 md:grid-cols-12">
          {/* Coluna Esquerda: Relogio + GPS + Comprovante */}
          <div className="md:col-span-5 bg-slate-50 border-b md:border-b-0 md:border-r border-slate-200/80 p-5 sm:p-7 flex flex-col justify-between gap-4">
            <div className="text-center md:text-left">
              <p className="text-[11px] font-bold uppercase tracking-widest text-indigo-600">
                Horário Oficial • Brasília
              </p>
              <p className="mt-1 text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
                {spClock}
              </p>
              <p className="mt-1 text-xs capitalize text-slate-500">{spDate}</p>
            </div>

            <div className="space-y-3">
              {receipt ? (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-emerald-800 text-sm">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span className="truncate">{receipt.name}</span>
                  </div>
                  <p>
                    <strong>{PUNCH_LABELS[receipt.entry.entry_type]}</strong> às{' '}
                    <strong>{formatTimeShort(receipt.entry.recorded_at_local)}</strong> • NSR #
                    {receipt.entry.nsr}
                  </p>
                  <p className="font-mono text-[10px] text-emerald-700 truncate">
                    SHA-256: {receipt.entry.record_hash}
                  </p>
                </div>
              ) : (
                <div className="hidden md:block rounded-2xl border border-slate-200/80 bg-white p-4 text-xs text-slate-600 space-y-1.5">
                  <p className="font-semibold text-slate-800">Como bater o ponto:</p>
                  <p>1. Digite seu PIN pessoal de 6 dígitos.</p>
                  <p>2. Confira seu nome e matrícula na tela.</p>
                  <p>3. Toque em Confirmar Ponto.</p>
                </div>
              )}

              {/* GPS nativo */}
              <div className="rounded-xl bg-white border border-slate-200 px-3 py-2.5 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <MapPin
                    className={`h-4 w-4 shrink-0 ${coords ? 'text-emerald-600' : 'text-amber-500'}`}
                  />
                  {coords ? (
                    <span className="font-mono text-emerald-700 truncate">
                      GPS ativo (±{coords.accuracy}m)
                    </span>
                  ) : (
                    <span className="text-rose-600 truncate">
                      {geoLoading ? 'Obtendo GPS...' : geoError || 'GPS indisponível'}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void captureGps()}
                  disabled={geoLoading}
                  className="ml-2 shrink-0 inline-flex items-center gap-1 font-semibold text-indigo-600"
                >
                  <LocateFixed className="h-3.5 w-3.5" />
                  GPS
                </button>
              </div>
            </div>
          </div>

          {/* Coluna Direita: Teclado PIN ou Confirmacao */}
          <div className="md:col-span-7 p-5 sm:p-7 flex flex-col justify-center">
            {identified ? (
              <div className="space-y-4">
                <div className="rounded-2xl border-2 border-indigo-200 bg-indigo-50/70 p-5 text-center space-y-1.5">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-indigo-600 text-white shadow-sm">
                    <UserCheck className="h-5 w-5" />
                  </div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                    Confirme sua identidade
                  </p>
                  <h2 className="text-2xl font-bold text-slate-900">{identified.full_name}</h2>
                  <p className="text-sm font-mono font-semibold text-slate-600">
                    Matrícula: {identified.employee_code || 'Não informada'}
                  </p>
                  <div className="pt-2">
                    {identified.next_expected_entry ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-1 text-xs font-bold text-indigo-800 shadow-xs ring-1 ring-indigo-200">
                        <Clock className="h-3.5 w-3.5" />
                        Marcação: {PUNCH_LABELS[identified.next_expected_entry]}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3.5 py-1 text-xs font-bold text-amber-800">
                        Todas as 4 marcações do dia já registradas
                      </span>
                    )}
                  </div>
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={handleCancelConfirmation}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white py-3.5 text-sm font-semibold text-slate-700 active:bg-slate-100"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    Não sou eu
                  </button>
                  <button
                    type="button"
                    disabled={confirming || !coords || !identified.next_expected_entry}
                    onClick={() => void handleConfirmPunch()}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3.5 text-sm font-bold text-white shadow-md active:scale-[0.98] disabled:opacity-50"
                  >
                    <Fingerprint className="h-5 w-5" />
                    {confirming ? 'Registrando...' : 'Confirmar Ponto'}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleIdentifySubmit} className="space-y-3">
                <div>
                  <label className="block text-center text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                    Digite seu PIN de 6 dígitos
                  </label>
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-slate-400" />
                    <input
                      type="password"
                      readOnly
                      value={pin}
                      placeholder="••••••"
                      className="w-full rounded-xl border border-slate-300 bg-slate-50 pl-12 pr-4 py-3 text-center text-2xl tracking-[0.5em] font-mono focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handleDigitClick(digit)}
                      className="rounded-xl border border-slate-200 bg-slate-50 py-3.5 text-xl font-bold text-slate-800 active:bg-indigo-100 active:scale-95 transition"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => handlePinChange('')}
                    className="rounded-xl border border-slate-200 bg-slate-100 py-3.5 text-xs font-semibold text-slate-600 active:bg-slate-200"
                  >
                    Limpar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDigitClick('0')}
                    className="rounded-xl border border-slate-200 bg-slate-50 py-3.5 text-xl font-bold text-slate-800 active:bg-indigo-100 active:scale-95 transition"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePinChange(pin.slice(0, -1))}
                    className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-slate-100 py-3.5 text-slate-700 active:bg-slate-200"
                  >
                    <Delete className="h-5 w-5" />
                  </button>
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={identifying || pin.length !== 6}
                  className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm disabled:opacity-50"
                >
                  {identifying ? 'Identificando...' : 'Continuar'}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>

      <p className="text-center text-[11px] text-slate-400 shrink-0 pb-1">
        Terminal isolado (TOTEM APK) • Sem acesso administrativo
      </p>
    </div>
  );
}
