import { useMutation } from '@tanstack/react-query';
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
  Maximize2,
  Minimize2,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { TimeEntry, TotemIdentifyInfo } from '../../api/types';
import { useAuthStore } from '../../store/authStore';
import { formatTimeShort, PUNCH_LABELS } from '../../utils/format';

interface GeoCoords {
  latitude: string;
  longitude: string;
  accuracy: string;
}

export function TotemPage() {
  const { user, clearSession } = useAuthStore();
  const navigate = useNavigate();

  const [pin, setPin] = useState('');
  const [identified, setIdentified] = useState<TotemIdentifyInfo | null>(null);
  const [coords, setCoords] = useState<GeoCoords | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  const [receipt, setReceipt] = useState<{ entry: TimeEntry; name: string } | null>(null);
  const [nowDisplay, setNowDisplay] = useState<Date>(new Date());
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNowDisplay(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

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
      // navegador pode bloquear fullscreen fora de gesto do usuario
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

  const identifyMutation = useMutation({
    mutationFn: (rawPin: string) => api.totemIdentifyByPin(rawPin),
    onSuccess: (info) => {
      setIdentified(info);
      setReceipt(null);
    },
  });

  const confirmPunchMutation = useMutation({
    mutationFn: () => {
      if (!coords) throw new Error('Capture o GPS do totem antes de confirmar.');
      if (!identified) throw new Error('Colaborador não identificado.');
      return api.punchWithPin({
        pin,
        expected_user_id: identified.user_id,
        latitude: coords.latitude,
        longitude: coords.longitude,
        geo_accuracy_meters: coords.accuracy,
        client_reported_at: new Date().toISOString(),
      });
    },
    onSuccess: (entry) => {
      const name = identified?.full_name || 'Colaborador';
      setReceipt({ entry, name });
      setIdentified(null);
      setPin('');
      setTimeout(() => setReceipt(null), 8000);
    },
  });

  const handlePinChange = (nextVal: string) => {
    const clean = nextVal.replace(/\D/g, '').slice(0, 6);
    setPin(clean);
    identifyMutation.reset();
    confirmPunchMutation.reset();
    if (clean.length === 6) {
      identifyMutation.mutate(clean);
    }
  };

  const handleDigitClick = (digit: string) => {
    if (pin.length >= 6 || identifyMutation.isPending) return;
    handlePinChange(pin + digit);
  };

  const handleIdentifySubmit = (e: FormEvent) => {
    e.preventDefault();
    if (pin.length === 6) {
      identifyMutation.mutate(pin);
    }
  };

  const handleCancelConfirmation = () => {
    setIdentified(null);
    setPin('');
    identifyMutation.reset();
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

  const activeError = confirmPunchMutation.error || identifyMutation.error;

  return (
    <div className="h-[100dvh] w-screen overflow-hidden bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 flex flex-col justify-between p-3 sm:p-5 select-none">
      {/* Barra superior compacta */}
      <div className="mx-auto w-full max-w-4xl flex items-center justify-between text-slate-300 shrink-0">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-indigo-400" />
          <span className="text-sm font-semibold text-white">
            PontoSync • {user?.full_name || 'Modo Totem'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleFullscreen}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500/20 border border-indigo-400/30 px-3 py-1.5 text-xs font-semibold text-indigo-100 hover:bg-indigo-500/35 transition cursor-pointer"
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
            className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/20 transition cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Encerrar
          </button>
        </div>
      </div>

      {/* Painel central responsivo sem scroll (2 colunas em telas medias/grandes) */}
      <div className="mx-auto w-full max-w-4xl flex-1 min-h-0 flex items-center justify-center py-3">
        <div className="w-full max-h-full rounded-3xl bg-white shadow-2xl overflow-hidden grid grid-cols-1 md:grid-cols-12">
          {/* Coluna Esquerda: Relogio Oficial + GPS + Comprovante */}
          <div className="md:col-span-5 bg-slate-50 border-b md:border-b-0 md:border-r border-slate-200/80 p-5 sm:p-7 flex flex-col justify-between gap-4">
            <div className="text-center md:text-left">
              <p className="text-[11px] font-bold uppercase tracking-widest text-indigo-600">
                Horário Oficial • Brasília
              </p>
              <p className="mt-1.5 text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
                {spClock}
              </p>
              <p className="mt-1 text-xs capitalize text-slate-500">{spDate}</p>
            </div>

            {/* Comprovante ou instrucoes */}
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
                  <p>3. Toque em Confirmar e Bater Ponto.</p>
                </div>
              )}

              {/* GPS do terminal */}
              <div className="rounded-xl bg-white border border-slate-200 px-3 py-2 flex items-center justify-between text-xs">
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
                  className="ml-2 shrink-0 inline-flex items-center gap-1 font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                >
                  <LocateFixed className="h-3.5 w-3.5" />
                  GPS
                </button>
              </div>
            </div>
          </div>

          {/* Coluna Direita: Teclado PIN ou Tela de Confirmacao */}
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

                {activeError && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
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
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white py-3 text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    Não sou eu
                  </button>
                  <button
                    type="button"
                    disabled={
                      confirmPunchMutation.isPending || !coords || !identified.next_expected_entry
                    }
                    onClick={() => confirmPunchMutation.mutate()}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-bold text-white shadow-md hover:bg-emerald-700 disabled:opacity-50 transition cursor-pointer"
                  >
                    <Fingerprint className="h-5 w-5" />
                    {confirmPunchMutation.isPending ? 'Registrando...' : 'Confirmar Ponto'}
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
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      autoFocus
                      required
                      value={pin}
                      onChange={(e) => handlePinChange(e.target.value)}
                      placeholder="••••••"
                      className="w-full rounded-xl border border-slate-300 pl-12 pr-4 py-2.5 text-center text-2xl tracking-[0.5em] font-mono focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>
                </div>

                {/* Teclado numerico compacto touch-friendly */}
                <div className="grid grid-cols-3 gap-2">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handleDigitClick(digit)}
                      className="rounded-xl border border-slate-200 bg-slate-50 py-2.5 sm:py-3 text-lg font-bold text-slate-800 hover:bg-indigo-50 hover:border-indigo-200 active:scale-95 transition cursor-pointer"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => handlePinChange('')}
                    className="rounded-xl border border-slate-200 bg-slate-100 py-2.5 sm:py-3 text-xs font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
                  >
                    Limpar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDigitClick('0')}
                    className="rounded-xl border border-slate-200 bg-slate-50 py-2.5 sm:py-3 text-lg font-bold text-slate-800 hover:bg-indigo-50 hover:border-indigo-200 active:scale-95 transition cursor-pointer"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePinChange(pin.slice(0, -1))}
                    className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-slate-100 py-2.5 sm:py-3 text-slate-700 hover:bg-slate-200 cursor-pointer"
                  >
                    <Delete className="h-5 w-5" />
                  </button>
                </div>

                {activeError && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      {activeError instanceof ApiError
                        ? activeError.message
                        : (activeError as Error).message}
                    </span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={identifyMutation.isPending || pin.length !== 6}
                  className="w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 transition cursor-pointer"
                >
                  {identifyMutation.isPending ? 'Identificando...' : 'Continuar'}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>

      <p className="text-center text-[11px] text-slate-400 shrink-0">
        Terminal isolado (TOTEM) • Sem acesso administrativo
      </p>
    </div>
  );
}
