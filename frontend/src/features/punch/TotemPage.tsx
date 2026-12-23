import { useMutation } from '@tanstack/react-query';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Delete,
  KeyRound,
  LocateFixed,
  LogOut,
  MapPin,
  Maximize2,
  Minimize2,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { TimeEntry, TotemFacialIdentifyInfo, TotemIdentifyInfo } from '../../api/types';
import { FaceCameraLiveness } from '../../components/FaceCameraLiveness';
import { useAuthStore } from '../../store/authStore';
import { formatTimeShort, PUNCH_LABELS } from '../../utils/format';
import { playSuccessChime } from '../../utils/sound';

interface GeoCoords {
  latitude: string;
  longitude: string;
  accuracy: string;
}

type IdentifiedState =
  | { method: 'PIN'; info: TotemIdentifyInfo }
  | { method: 'FACIAL'; info: TotemFacialIdentifyInfo };

export function TotemPage() {
  const { user, clearSession } = useAuthStore();
  const navigate = useNavigate();

  const [authMode, setAuthMode] = useState<'FACIAL' | 'PIN'>('FACIAL');
  const [facialFailures, setFacialFailures] = useState(0);
  const [pin, setPin] = useState('');
  const [identified, setIdentified] = useState<IdentifiedState | null>(null);
  const [coords, setCoords] = useState<GeoCoords | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  const [receipt, setReceipt] = useState<{ entry: TimeEntry; name: string } | null>(null);
  const [nowDisplay, setNowDisplay] = useState<Date>(new Date());
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const receiptTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    const syncClock = async () => {
      try {
        const health = await api.getHealth();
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

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignora bloqueio do navegador
    }
  };

  const captureGps = () => {
    setGeoError(null);
    if (!navigator.geolocation) {
      setGeoError('Geolocalização não suportada neste dispositivo.');
      return;
    }
    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({
          latitude: pos.coords.latitude.toFixed(7),
          longitude: pos.coords.longitude.toFixed(7),
          accuracy: pos.coords.accuracy.toFixed(2),
        });
        setGeoLoading(false);
      },
      (err) => {
        setGeoError(`GPS indisponível (${err.message}).`);
        setGeoLoading(false);
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 }
    );
  };

  useEffect(() => {
    captureGps();
  }, []);

  const identifyPinMutation = useMutation({
    mutationFn: (rawPin: string) => api.totemIdentifyByPin(rawPin),
    onSuccess: (info) => {
      setIdentified({ method: 'PIN', info });
      setReceipt(null);
    },
  });

  const identifyFaceMutation = useMutation({
    mutationFn: (imageBase64: string) => api.totemIdentifyByFace(imageBase64),
    onSuccess: (info) => {
      setIdentified({ method: 'FACIAL', info });
      setReceipt(null);
      setFacialFailures(0);
    },
    onError: () => {
      setFacialFailures((n) => n + 1);
    },
  });

  const confirmPunchMutation = useMutation({
    mutationFn: () => {
      if (!coords) throw new Error('Capture o GPS do totem antes de confirmar.');
      if (!identified) throw new Error('Colaborador não identificado.');
      if (identified.method === 'FACIAL') {
        return api.punchWithFace({
          facial_confirmation_token: identified.info.facial_confirmation_token,
          expected_user_id: identified.info.user_id,
          latitude: coords.latitude,
          longitude: coords.longitude,
          geo_accuracy_meters: coords.accuracy,
          client_reported_at: new Date().toISOString(),
        });
      }
      return api.punchWithPin({
        pin,
        expected_user_id: identified.info.user_id,
        latitude: coords.latitude,
        longitude: coords.longitude,
        geo_accuracy_meters: coords.accuracy,
        client_reported_at: new Date().toISOString(),
      });
    },
    onSuccess: (entry) => {
      const name = identified?.info.full_name || 'Colaborador';
      playSuccessChime();
      setReceipt({ entry, name });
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
    },
  });

  const handlePinChange = (nextVal: string) => {
    const clean = nextVal.replace(/\D/g, '').slice(0, 6);
    setPin(clean);
    identifyPinMutation.reset();
    confirmPunchMutation.reset();
    if (clean.length === 6) {
      identifyPinMutation.mutate(clean);
    }
  };

  const handleDigitClick = (digit: string) => {
    if (pin.length >= 6 || identifyPinMutation.isPending) return;
    handlePinChange(pin + digit);
  };

  const handleIdentifyPinSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (pin.length === 6) {
      identifyPinMutation.mutate(pin);
    }
  };

  const handleCancelConfirmation = () => {
    setIdentified(null);
    setPin('');
    identifyPinMutation.reset();
    identifyFaceMutation.reset();
    confirmPunchMutation.reset();
  };

  const handleExitTotem = async () => {
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // ignore
      }
    }
    try {
      await api.logout();
    } catch {
      // ignore
    } finally {
      clearSession();
      navigate('/login', { replace: true });
    }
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

  const activeError =
    confirmPunchMutation.error || identifyPinMutation.error || identifyFaceMutation.error;

  return (
    <div className="h-[100dvh] w-screen overflow-hidden bg-[#F4F6FA] relative flex flex-col justify-between p-3 sm:p-5 select-none">
      {/* Subtle decorative glow */}
      <div className="pointer-events-none absolute -top-32 right-0 h-80 w-80 rounded-full bg-blue-500/8 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 left-0 h-80 w-80 rounded-full bg-emerald-500/8 blur-3xl" />

      {/* Top status bar */}
      <div className="relative z-10 mx-auto w-full max-w-5xl flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-xs">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <span className="text-sm font-bold tracking-tight text-slate-900 truncate">
            PontoSync <span className="font-normal text-slate-400">•</span>{' '}
            <span className="font-medium text-slate-600">{user?.full_name || 'Modo Totem'}</span>
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ${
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

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleFullscreen}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 transition cursor-pointer"
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" />
                Sair Tela Cheia
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5" />
                Tela Cheia
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleExitTotem}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 shadow-2xs hover:bg-slate-50 hover:text-slate-900 transition cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Encerrar
          </button>
        </div>
      </div>

      {/* Main Kiosk Card */}
      <div className="relative z-10 mx-auto w-full max-w-5xl flex-1 min-h-0 flex items-center justify-center py-3">
        <div className="w-full max-h-full rounded-3xl border border-slate-200/90 bg-white shadow-[0_20px_50px_rgba(15,23,42,0.08)] overflow-hidden grid grid-cols-1 md:grid-cols-12">
          {/* Left Column: Clock + Instructions / Receipt + GPS */}
          <div className="md:col-span-5 bg-slate-50/80 border-b md:border-b-0 md:border-r border-slate-200/80 p-5 sm:p-7 flex flex-col justify-between gap-4">
            <div className="text-center md:text-left">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[11px] font-semibold text-blue-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Horário Oficial • Brasília
              </div>
              <p className="mt-3 text-4xl sm:text-5xl font-bold tracking-tight text-slate-950 font-mono tabular-nums">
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
                      style={{ animation: 'toastProgress 8000ms linear forwards' }}
                    />
                  </div>
                </div>
              ) : (
                <div className="hidden md:block rounded-2xl border border-slate-200/80 bg-white p-4 text-xs text-slate-600 space-y-2">
                  <p className="font-semibold text-slate-900">Como registrar o ponto</p>
                  <ol className="space-y-1.5 text-slate-500 list-decimal list-inside">
                    <li>Olhe para a câmera e realize a prova de vida (ou digite seu PIN).</li>
                    <li>Confira seu nome e a marcação exibida na tela.</li>
                    <li>Toque em <strong className="text-slate-700">Confirmar Ponto</strong>.</li>
                  </ol>
                </div>
              )}

              {/* GPS pill */}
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
                    <span className="text-rose-600 truncate">{geoError || 'Obtendo GPS...'}</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={captureGps}
                  disabled={geoLoading}
                  className="ml-2 shrink-0 inline-flex items-center gap-1 rounded-lg bg-slate-50 border border-slate-200 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 cursor-pointer"
                >
                  <LocateFixed className={`h-3 w-3 ${geoLoading ? 'animate-spin' : ''}`} />
                  GPS
                </button>
              </div>
            </div>
          </div>

          {/* Right Column: Auth or Confirmation */}
          <div className="md:col-span-7 p-5 sm:p-7 flex flex-col justify-center overflow-y-auto">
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

                {activeError && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                    <span>
                      {activeError instanceof ApiError
                        ? activeError.message
                        : (activeError as Error).message}
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={handleCancelConfirmation}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-3.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 active:scale-[0.98] transition cursor-pointer"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    Não sou eu
                  </button>
                  <button
                    type="button"
                    disabled={
                      confirmPunchMutation.isPending ||
                      !coords ||
                      !identified.info.next_expected_entry
                    }
                    onClick={() => confirmPunchMutation.mutate()}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3.5 text-sm font-bold text-white shadow-[0_4px_14px_rgba(5,150,105,0.3)] hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
                  >
                    <CheckCircle2 className="h-5 w-5" />
                    {confirmPunchMutation.isPending ? 'Registrando...' : 'Confirmar Ponto'}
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
                      identifyPinMutation.reset();
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition cursor-pointer ${
                      authMode === 'FACIAL'
                        ? 'bg-white text-slate-950 shadow-2xs ring-1 ring-slate-200/70'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <ScanFace className={`h-4 w-4 ${authMode === 'FACIAL' ? 'text-blue-600' : ''}`} />
                    Reconhecimento Facial
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('PIN');
                      identifyFaceMutation.reset();
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition cursor-pointer ${
                      authMode === 'PIN'
                        ? 'bg-white text-slate-950 shadow-2xs ring-1 ring-slate-200/70'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <KeyRound className={`h-4 w-4 ${authMode === 'PIN' ? 'text-blue-600' : ''}`} />
                    Digitar PIN
                  </button>
                </div>

                {authMode === 'FACIAL' ? (
                  <div className="space-y-2.5">
                    <FaceCameraLiveness
                      mode="liveness"
                      busy={identifyFaceMutation.isPending}
                      onCaptureSingle={(img) => identifyFaceMutation.mutate(img)}
                    />
                    {facialFailures >= 3 && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-center justify-between gap-2">
                        <span>Não reconheceu após 3 tentativas?</span>
                        <button
                          type="button"
                          onClick={() => setAuthMode('PIN')}
                          className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 cursor-pointer"
                        >
                          Usar PIN
                        </button>
                      </div>
                    )}
                    {activeError && (
                      <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                        <span>
                          {activeError instanceof ApiError
                            ? activeError.message
                            : (activeError as Error).message}
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <form onSubmit={handleIdentifyPinSubmit} className="space-y-3.5">
                    {/* Visual 6-dot PIN slots */}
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
                      {/* Hidden accessible input for keyboard typing */}
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={6}
                        autoFocus
                        value={pin}
                        onChange={(e) => handlePinChange(e.target.value)}
                        aria-label="PIN de 6 dígitos"
                        className="sr-only"
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                        <button
                          key={digit}
                          type="button"
                          onClick={() => handleDigitClick(digit)}
                          className="rounded-xl border border-slate-200 bg-white py-3 text-lg font-bold text-slate-800 shadow-2xs hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 active:scale-95 transition cursor-pointer"
                        >
                          {digit}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => handlePinChange('')}
                        className="rounded-xl border border-slate-200 bg-slate-50 py-3 text-xs font-semibold text-slate-600 hover:bg-slate-100 active:scale-95 transition cursor-pointer"
                      >
                        Limpar
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDigitClick('0')}
                        className="rounded-xl border border-slate-200 bg-white py-3 text-lg font-bold text-slate-800 shadow-2xs hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 active:scale-95 transition cursor-pointer"
                      >
                        0
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePinChange(pin.slice(0, -1))}
                        aria-label="Apagar dígito"
                        className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-slate-50 py-3 text-slate-700 hover:bg-slate-100 active:scale-95 transition cursor-pointer"
                      >
                        <Delete className="h-5 w-5" />
                      </button>
                    </div>

                    {activeError && (
                      <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                        <span>
                          {activeError instanceof ApiError
                            ? activeError.message
                            : (activeError as Error).message}
                        </span>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={identifyPinMutation.isPending || pin.length !== 6}
                      className="w-full rounded-xl bg-blue-600 py-3 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
                    >
                      {identifyPinMutation.isPending ? 'Identificando...' : 'Continuar'}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <p className="relative z-10 text-center text-[11px] text-slate-400 shrink-0">
        Terminal isolado (TOTEM) • Sem acesso administrativo
      </p>
    </div>
  );
}
