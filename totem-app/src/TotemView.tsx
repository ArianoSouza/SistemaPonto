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
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  getServerHealth,
  identifyByFace,
  identifyByPin,
  logoutTotem,
  punchWithFace,
  punchWithPin,
} from './api';
import { FaceLivenessCamera } from './FaceLivenessCamera';
import { captureNativeOrWebGps } from './gps';
import { playSuccessChime } from './sound';
import {
  type AuthUser,
  formatTimeShort,
  type GeoCoords,
  PUNCH_LABELS,
  type TimeEntry,
  type TotemFacialIdentifyInfo,
  type TotemIdentifyInfo,
} from './types';

interface TotemViewProps {
  user: AuthUser;
  onLoggedOut: () => void;
}

type IdentifiedState =
  | { method: 'PIN'; info: TotemIdentifyInfo }
  | { method: 'FACIAL'; info: TotemFacialIdentifyInfo };

export function TotemView({ user, onLoggedOut }: TotemViewProps) {
  const [authMode, setAuthMode] = useState<'FACIAL' | 'PIN'>('FACIAL');
  const [facialFailures, setFacialFailures] = useState(0);
  const [pin, setPin] = useState('');
  const [identified, setIdentified] = useState<IdentifiedState | null>(null);
  const [coords, setCoords] = useState<GeoCoords | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  const [identifying, setIdentifying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ entry: TimeEntry; name: string } | null>(null);
  const [nowDisplay, setNowDisplay] = useState<Date>(new Date());
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const receiptTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    const syncClock = async () => {
      try {
        const health = await getServerHealth();
        if (!active) return;
        setClockOffsetMs(new Date(health.server_time_utc).getTime() - Date.now());
        setServerOnline(true);
      } catch {
        if (active) setServerOnline(false);
      }
    };
    void syncClock();
    const pollId = window.setInterval(() => void syncClock(), 60_000);
    window.addEventListener('online', syncClock);
    return () => {
      active = false;
      window.clearInterval(pollId);
      window.removeEventListener('online', syncClock);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (receiptTimerRef.current !== null) {
        window.clearTimeout(receiptTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNowDisplay(new Date(Date.now() + clockOffsetMs)), 1000);
    return () => clearInterval(id);
  }, [clockOffsetMs]);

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
    const interval = setInterval(() => {
      void captureGps();
    }, 5 * 60_000);
    return () => clearInterval(interval);
  }, [captureGps]);

  const runIdentifyPin = async (rawPin: string) => {
    setError(null);
    setIdentifying(true);
    try {
      const info = await identifyByPin(rawPin);
      setIdentified({ method: 'PIN', info });
      setReceipt(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
      setPin('');
    } finally {
      setIdentifying(false);
    }
  };

  const runIdentifyFace = useCallback(async (imageBase64: string) => {
    setError(null);
    setIdentifying(true);
    try {
      const info = await identifyByFace(imageBase64);
      setIdentified({ method: 'FACIAL', info });
      setReceipt(null);
      setFacialFailures(0);
    } catch (err) {
      setFacialFailures((n) => n + 1);
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setIdentifying(false);
    }
  }, []);

  const handlePinChange = (nextVal: string) => {
    const clean = nextVal.replace(/\D/g, '').slice(0, 6);
    setPin(clean);
    setError(null);
    if (clean.length === 6) {
      void runIdentifyPin(clean);
    }
  };

  const handleDigitClick = (digit: string) => {
    if (pin.length >= 6 || identifying) return;
    handlePinChange(pin + digit);
  };

  const handleIdentifySubmit = (e: FormEvent) => {
    e.preventDefault();
    if (pin.length === 6 && !identifying) {
      void runIdentifyPin(pin);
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
      const entry =
        identified.method === 'FACIAL'
          ? await punchWithFace({
              facial_confirmation_token: identified.info.facial_confirmation_token,
              expected_user_id: identified.info.user_id,
              latitude: coords.latitude,
              longitude: coords.longitude,
              geo_accuracy_meters: coords.accuracy,
              client_reported_at: new Date().toISOString(),
            })
          : await punchWithPin({
              pin,
              expected_user_id: identified.info.user_id,
              latitude: coords.latitude,
              longitude: coords.longitude,
              geo_accuracy_meters: coords.accuracy,
              client_reported_at: new Date().toISOString(),
            });
      playSuccessChime();
      setReceipt({ entry, name: identified.info.full_name });
      setIdentified(null);
      setPin('');
      setFacialFailures(0);
      if (receiptTimerRef.current !== null) {
        window.clearTimeout(receiptTimerRef.current);
      }
      receiptTimerRef.current = window.setTimeout(() => {
        setReceipt(null);
        receiptTimerRef.current = null;
      }, 8000);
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
    <div className="min-h-[100dvh] w-full bg-[#F4F6FA] flex flex-col justify-between p-3 sm:p-5 select-none">
      {/* Top Bar */}
      <div className="mx-auto w-full max-w-4xl flex items-center justify-between shrink-0 pt-1">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-xs">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <span className="text-sm font-bold tracking-tight text-slate-900 truncate">
            PontoSync <span className="font-normal text-slate-400">•</span>{' '}
            <span className="font-medium text-slate-600">{user.full_name}</span>
          </span>
          <span
            className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ${
              serverOnline === false
                ? 'bg-rose-50 text-rose-700 ring-rose-600/20'
                : 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
            }`}
          >
            {serverOnline === false ? (
              <>
                <WifiOff className="h-3 w-3" />
                Offline
              </>
            ) : (
              <>
                <Wifi className="h-3 w-3" />
                Online
              </>
            )}
          </span>
        </div>

        <button
          type="button"
          onClick={handleExit}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 active:bg-slate-100"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sair
        </button>
      </div>

      {/* Main Card */}
      <div className="mx-auto w-full max-w-4xl flex-1 flex items-center justify-center py-3">
        <div className="w-full rounded-3xl border border-slate-200/90 bg-white shadow-[0_20px_50px_rgba(15,23,42,0.08)] overflow-hidden grid grid-cols-1 md:grid-cols-12">
          {/* Left: Clock + Receipt + GPS */}
          <div className="md:col-span-5 bg-slate-50/80 border-b md:border-b-0 md:border-r border-slate-200/80 p-5 sm:p-7 flex flex-col justify-between gap-4">
            <div className="text-center md:text-left">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[11px] font-semibold text-blue-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Horário Oficial • Brasília
              </div>
              <p className="mt-2.5 text-4xl sm:text-5xl font-bold tracking-tight text-slate-950 font-mono tabular-nums">
                {spClock}
              </p>
              <p className="mt-1 text-xs capitalize text-slate-500">{spDate}</p>
            </div>

            <div className="space-y-3">
              {receipt ? (
                <div className="relative overflow-hidden rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900 space-y-1.5 animate-scale-pop">
                  <div className="flex items-center gap-2 font-bold text-emerald-800 text-sm">
                    <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                    <span className="truncate">{receipt.name}</span>
                  </div>
                  <p>
                    <strong>{PUNCH_LABELS[receipt.entry.entry_type]}</strong> às{' '}
                    <strong className="font-mono">
                      {formatTimeShort(receipt.entry.recorded_at_local)}
                    </strong>{' '}
                    • {receipt.entry.auth_method} • NSR #{receipt.entry.nsr}
                  </p>
                  <p className="font-mono text-[10px] text-emerald-700/80 truncate">
                    SHA-256: {receipt.entry.record_hash}
                  </p>
                  <div className="absolute inset-x-0 bottom-0 h-1 bg-emerald-200/70">
                    <div
                      className="h-full origin-left bg-emerald-500"
                      style={{ animation: 'receiptBar 8000ms linear forwards' }}
                    />
                  </div>
                </div>
              ) : (
                <div className="hidden md:block rounded-2xl border border-slate-200/80 bg-white p-4 text-xs text-slate-600 space-y-1.5">
                  <p className="font-semibold text-slate-900">Como bater o ponto</p>
                  <p className="text-slate-500">1. Olhe para a câmera (ou digite seu PIN).</p>
                  <p className="text-slate-500">2. Confira seu nome e matrícula.</p>
                  <p className="text-slate-500">3. Toque em Confirmar Ponto.</p>
                </div>
              )}

              {/* GPS nativo */}
              <div className="rounded-xl bg-white border border-slate-200/90 px-3.5 py-2.5 flex items-center justify-between text-xs">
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
                  className="ml-2 shrink-0 inline-flex items-center gap-1 rounded-lg bg-slate-50 border border-slate-200 px-2 py-1 text-[11px] font-semibold text-blue-700"
                >
                  <LocateFixed className={`h-3 w-3 ${geoLoading ? 'animate-spin' : ''}`} />
                  GPS
                </button>
              </div>
            </div>
          </div>

          {/* Right: Facial / PIN or Confirmation */}
          <div className="md:col-span-7 p-5 sm:p-7 flex flex-col justify-center">
            {identified ? (
              <div className="space-y-4 animate-scale-pop">
                <div className="rounded-2xl border border-blue-200 bg-blue-50/60 p-6 text-center space-y-2">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm">
                    <UserCheck className="h-6 w-6" />
                  </div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-blue-600">
                    Confirme sua identidade ({identified.method})
                  </p>
                  <h2 className="text-2xl font-bold tracking-tight text-slate-950">
                    {identified.info.full_name}
                  </h2>
                  <p className="text-sm font-mono text-slate-600">
                    Matrícula: {identified.info.employee_code || 'Não informada'}
                  </p>
                  {identified.method === 'FACIAL' && (
                    <p className="text-xs font-semibold text-emerald-700">
                      Confiança facial: {(Number(identified.info.facial_confidence) * 100).toFixed(1)}%
                    </p>
                  )}
                  <div className="pt-2">
                    {identified.info.next_expected_entry ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-xs font-bold text-blue-800 shadow-2xs ring-1 ring-blue-200">
                        <Clock className="h-3.5 w-3.5 text-blue-600" />
                        Marcação: {PUNCH_LABELS[identified.info.next_expected_entry]}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-4 py-1.5 text-xs font-bold text-amber-800">
                        Jornada do dia já concluída
                      </span>
                    )}
                  </div>
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={handleCancelConfirmation}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-3.5 text-sm font-semibold text-slate-700 active:bg-slate-100"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    Não sou eu
                  </button>
                  <button
                    type="button"
                    disabled={confirming || !coords || !identified.info.next_expected_entry}
                    onClick={() => void handleConfirmPunch()}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3.5 text-sm font-bold text-white shadow-[0_4px_14px_rgba(5,150,105,0.3)] active:scale-[0.98] disabled:opacity-50"
                  >
                    <Fingerprint className="h-5 w-5" />
                    {confirming ? 'Registrando...' : 'Confirmar Ponto'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100/90 p-1 ring-1 ring-slate-200/70">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('FACIAL');
                      setError(null);
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                      authMode === 'FACIAL'
                        ? 'bg-white text-slate-950 shadow-2xs ring-1 ring-slate-200/70'
                        : 'text-slate-600'
                    }`}
                  >
                    <ScanFace className={`h-4 w-4 ${authMode === 'FACIAL' ? 'text-blue-600' : ''}`} />
                    Facial
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('PIN');
                      setError(null);
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                      authMode === 'PIN'
                        ? 'bg-white text-slate-950 shadow-2xs ring-1 ring-slate-200/70'
                        : 'text-slate-600'
                    }`}
                  >
                    <KeyRound className={`h-4 w-4 ${authMode === 'PIN' ? 'text-blue-600' : ''}`} />
                    Digitar PIN
                  </button>
                </div>

                {authMode === 'FACIAL' ? (
                  <div className="space-y-2.5">
                    <FaceLivenessCamera busy={identifying} onCapture={runIdentifyFace} />
                    {facialFailures >= 3 && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-center justify-between gap-2">
                        <span>Não reconheceu após 3 tentativas?</span>
                        <button
                          type="button"
                          onClick={() => {
                            setAuthMode('PIN');
                            setError(null);
                          }}
                          className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white"
                        >
                          Usar PIN
                        </button>
                      </div>
                    )}
                    {error && (
                      <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                        <span>{error}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleIdentifySubmit} className="space-y-3.5">
                    <div className="space-y-2">
                      <p className="text-center text-xs font-semibold text-slate-500">
                        Digite seu PIN de 6 dígitos
                      </p>
                      <div className="flex items-center justify-center gap-2.5 py-1">
                        {Array.from({ length: 6 }).map((_, i) => {
                          const filled = i < pin.length;
                          return (
                            <div
                              key={i}
                              className={`flex h-11 w-10 items-center justify-center rounded-xl border text-lg font-bold transition-all ${
                                filled
                                  ? 'border-blue-500 bg-blue-50 text-blue-700 scale-105'
                                  : 'border-slate-200 bg-slate-50 text-slate-300'
                              }`}
                            >
                              {filled ? '●' : '○'}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2.5">
                      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                        <button
                          key={digit}
                          type="button"
                          onClick={() => handleDigitClick(digit)}
                          className="rounded-xl border border-slate-200 bg-white py-3.5 text-xl font-bold text-slate-800 shadow-2xs active:bg-blue-50 active:border-blue-300 active:scale-95 transition"
                        >
                          {digit}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => handlePinChange('')}
                        className="rounded-xl border border-slate-200 bg-slate-50 py-3.5 text-xs font-semibold text-slate-600 active:bg-slate-200 active:scale-95 transition"
                      >
                        Limpar
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDigitClick('0')}
                        className="rounded-xl border border-slate-200 bg-white py-3.5 text-xl font-bold text-slate-800 shadow-2xs active:bg-blue-50 active:border-blue-300 active:scale-95 transition"
                      >
                        0
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePinChange(pin.slice(0, -1))}
                        className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-slate-50 py-3.5 text-slate-700 active:bg-slate-200 active:scale-95 transition"
                      >
                        <Delete className="h-5 w-5" />
                      </button>
                    </div>

                    {error && (
                      <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                        <span>{error}</span>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={identifying || pin.length !== 6}
                      className="w-full rounded-xl bg-blue-600 py-3 text-sm font-semibold text-white shadow-xs active:scale-[0.98] disabled:opacity-50"
                    >
                      {identifying ? 'Identificando...' : 'Continuar'}
                    </button>
                  </form>
                )}
              </div>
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
