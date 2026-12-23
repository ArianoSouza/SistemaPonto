import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileSpreadsheet,
  FileText,
  KeyRound,
  LocateFixed,
  MapPin,
  ScanFace,
  ShieldAlert,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { PunchType, TimeEntry } from '../../api/types';
import { FaceCameraLiveness } from '../../components/FaceCameraLiveness';
import { TableSkeleton } from '../../components/ui/Skeleton';
import { toast } from '../../store/toastStore';
import {
  formatCurrencyBRL,
  formatDateBR,
  formatMinutes,
  formatTimeShort,
  PUNCH_LABELS,
} from '../../utils/format';
import { playSuccessChime } from '../../utils/sound';

interface GeoCoords {
  latitude: string;
  longitude: string;
  accuracy: string;
}

const FULL_STEPS: PunchType[] = ['ENTRADA', 'SAIDA_INTERVALO', 'RETORNO_INTERVALO', 'SAIDA'];

export function PunchPage() {
  const queryClient = useQueryClient();

  const [authTab, setAuthTab] = useState<'FACIAL' | 'PIN'>('FACIAL');
  const [facialFailures, setFacialFailures] = useState(0);
  const [pin, setPin] = useState('');
  const [coords, setCoords] = useState<GeoCoords | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);
  const [receipt, setReceipt] = useState<TimeEntry | null>(null);
  const [nowDisplay, setNowDisplay] = useState<Date>(new Date());
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);

  const nextQuery = useQuery({
    queryKey: ['next-punch', 'self'],
    queryFn: () => api.getNextPunch(),
  });

  const myPunchesQuery = useQuery({
    queryKey: ['my-punches'],
    queryFn: api.listMyPunches,
  });

  const mySummaryQuery = useQuery({
    queryKey: ['my-period-summary'],
    queryFn: api.getMyPeriodSummary,
  });

  const myAdjustmentsQuery = useQuery({
    queryKey: ['my-adjustments'],
    queryFn: api.listMyAdjustments,
  });

  useEffect(() => {
    if (nextQuery.data?.server_time_utc) {
      const serverMs = new Date(nextQuery.data.server_time_utc).getTime();
      setClockOffsetMs(serverMs - Date.now());
    }
  }, [nextQuery.data?.server_time_utc]);

  useEffect(() => {
    const id = setInterval(() => setNowDisplay(new Date(Date.now() + clockOffsetMs)), 1000);
    return () => clearInterval(id);
  }, [clockOffsetMs]);

  const captureGps = () => {
    setGeoError(null);
    if (!navigator.geolocation) {
      setGeoError('Geolocalização não suportada neste navegador.');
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
        setGeoError(`GPS indisponível (${err.message}). Permita acesso à localização.`);
        setGeoLoading(false);
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 15_000 }
    );
  };

  useEffect(() => {
    captureGps();
  }, []);

  const onPunchSuccess = (entry: TimeEntry) => {
    setReceipt(entry);
    setPin('');
    setFacialFailures(0);
    playSuccessChime();
    toast.success(
      `${PUNCH_LABELS[entry.entry_type]} registrada!`,
      `Horário oficial ${formatTimeShort(entry.recorded_at_local)} • NSR #${entry.nsr}`
    );
    queryClient.invalidateQueries({ queryKey: ['next-punch'] });
    queryClient.invalidateQueries({ queryKey: ['my-punches'] });
    queryClient.invalidateQueries({ queryKey: ['my-period-summary'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
  };

  const pinPunchMutation = useMutation({
    mutationFn: () => {
      if (!coords) throw new Error('Capture sua localização GPS antes de bater o ponto.');
      return api.punchWithPin({
        pin,
        latitude: coords.latitude,
        longitude: coords.longitude,
        geo_accuracy_meters: coords.accuracy,
        client_reported_at: new Date().toISOString(),
      });
    },
    onSuccess: onPunchSuccess,
    onError: (err) => {
      toast.error('Falha ao registrar ponto', err instanceof ApiError ? err.message : (err as Error).message);
    },
  });

  const facialPunchMutation = useMutation({
    mutationFn: (imageBase64: string) => {
      if (!coords) throw new Error('Capture sua localização GPS antes de bater o ponto.');
      return api.punchWithFace({
        image_base64: imageBase64,
        latitude: coords.latitude,
        longitude: coords.longitude,
        geo_accuracy_meters: coords.accuracy,
        client_reported_at: new Date().toISOString(),
      });
    },
    onSuccess: onPunchSuccess,
    onError: (err) => {
      setFacialFailures((n) => n + 1);
      toast.error('Reconhecimento facial falhou', err instanceof ApiError ? err.message : (err as Error).message);
    },
  });

  const handlePinSubmit = (e: FormEvent) => {
    e.preventDefault();
    setReceipt(null);
    pinPunchMutation.mutate();
  };

  const handleDownloadMine = async (format: 'csv' | 'pdf') => {
    try {
      await api.downloadTimesheet(format);
      toast.success(`Espelho ${format.toUpperCase()} baixado`, 'Seus registros do período foram exportados.');
    } catch (err) {
      toast.error('Erro ao baixar espelho', (err as Error).message);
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

  const activeError = authTab === 'FACIAL' ? facialPunchMutation.error : pinPunchMutation.error;
  const recordedToday = nextQuery.data?.completed_entries ?? [];
  const nextExpected = nextQuery.data?.next_expected_entry ?? null;
  // Adapta o stepper para dias sem intervalo (2 batidas) vs padrao (4 batidas)
  const visibleSteps: PunchType[] =
    recordedToday.includes('ENTRADA') &&
    !recordedToday.includes('SAIDA_INTERVALO') &&
    (nextExpected === 'SAIDA' || recordedToday.includes('SAIDA'))
      ? ['ENTRADA', 'SAIDA']
      : FULL_STEPS;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-blue-600">
          Registro Eletrônico Individual
        </p>
        <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-950">Bater Ponto</h1>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Cartao Principal de Batida */}
        <div className="lg:col-span-5 space-y-4">
          <div className="surface-card rounded-2xl p-6 space-y-5">
            {/* Hero Clock */}
            <div className="text-center pb-5 border-b border-slate-100">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[11px] font-semibold text-blue-700">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Horário Oficial • Brasília
              </div>
              <p className="mt-3 text-5xl font-bold tracking-tight text-slate-950 font-mono tabular-nums">
                {spClock}
              </p>
              <p className="mt-1 text-xs capitalize text-slate-500">{spDate}</p>
            </div>

            {/* Stepper do Dia */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-500">Progresso de hoje</span>
                <span className="font-semibold text-blue-700">
                  {nextExpected
                    ? `Próxima: ${PUNCH_LABELS[nextExpected]}`
                    : nextQuery.isFetching
                      ? 'Consultando...'
                      : 'Jornada concluída'}
                </span>
              </div>
              <div
                className="grid gap-1.5"
                style={{ gridTemplateColumns: `repeat(${visibleSteps.length}, minmax(0, 1fr))` }}
              >
                {visibleSteps.map((step) => {
                  const done = recordedToday.includes(step);
                  const current = nextExpected === step;
                  return (
                    <div
                      key={step}
                      className={`rounded-xl border px-2 py-2 text-center transition ${
                        done
                          ? 'border-emerald-200 bg-emerald-50/80 text-emerald-800'
                          : current
                            ? 'border-blue-300 bg-blue-50 text-blue-800 ring-2 ring-blue-500/15'
                            : 'border-slate-200/70 bg-slate-50 text-slate-400'
                      }`}
                    >
                      <div className="flex items-center justify-center gap-1 text-[10px] font-bold">
                        {done ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Clock className="h-3 w-3 opacity-70" />
                        )}
                        <span className="truncate">
                          {step === 'ENTRADA'
                            ? 'Entrada'
                            : step === 'SAIDA_INTERVALO'
                              ? 'Saída Int.'
                              : step === 'RETORNO_INTERVALO'
                                ? 'Retorno'
                                : 'Saída'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* GPS Status Pill */}
            <div className="rounded-xl border border-slate-200/90 bg-slate-50/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 text-xs">
                <MapPin
                  className={`h-4 w-4 shrink-0 ${
                    coords ? 'text-emerald-600' : geoError ? 'text-rose-500' : 'text-amber-500'
                  }`}
                />
                {coords ? (
                  <span className="font-mono text-emerald-700 truncate">
                    GPS OK (±{coords.accuracy}m)
                  </span>
                ) : geoError ? (
                  <span className="text-rose-600 truncate">{geoError}</span>
                ) : (
                  <span className="text-slate-500">Obtendo localização...</span>
                )}
              </div>
              <button
                type="button"
                onClick={captureGps}
                disabled={geoLoading}
                className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-white border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 transition cursor-pointer"
              >
                <LocateFixed className={`h-3 w-3 ${geoLoading ? 'animate-spin' : ''}`} />
                {geoLoading ? 'GPS...' : 'Atualizar'}
              </button>
            </div>

            {/* Seletor Facial vs PIN */}
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100/90 p-1 ring-1 ring-slate-200/60">
              <button
                type="button"
                onClick={() => {
                  setAuthTab('FACIAL');
                  pinPunchMutation.reset();
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition cursor-pointer ${
                  authTab === 'FACIAL'
                    ? 'bg-white text-slate-950 shadow-2xs ring-1 ring-slate-200/70'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ScanFace className={`h-4 w-4 ${authTab === 'FACIAL' ? 'text-blue-600' : ''}`} />
                Facial (Principal)
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthTab('PIN');
                  facialPunchMutation.reset();
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition cursor-pointer ${
                  authTab === 'PIN'
                    ? 'bg-white text-slate-950 shadow-2xs ring-1 ring-slate-200/70'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <KeyRound className={`h-4 w-4 ${authTab === 'PIN' ? 'text-blue-600' : ''}`} />
                PIN Individual
              </button>
            </div>

            {/* Area de Autenticacao */}
            <div className="space-y-3">
              {authTab === 'FACIAL' ? (
                <>
                  <FaceCameraLiveness
                    mode="liveness"
                    disabled={!coords || !nextExpected}
                    busy={facialPunchMutation.isPending}
                    onCaptureSingle={(img) => {
                      setReceipt(null);
                      facialPunchMutation.mutate(img);
                    }}
                  />
                  {facialFailures >= 3 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-center justify-between gap-2">
                      <span>Dificuldade no reconhecimento facial após 3 tentativas?</span>
                      <button
                        type="button"
                        onClick={() => setAuthTab('PIN')}
                        className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 cursor-pointer"
                      >
                        Usar PIN
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <form onSubmit={handlePinSubmit} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      PIN Individual (6 dígitos)
                    </label>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        type="password"
                        inputMode="numeric"
                        pattern="\d{6}"
                        maxLength={6}
                        required
                        value={pin}
                        onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="••••••"
                        className="input-clean pl-10 pr-4 py-3 text-center text-xl tracking-[0.45em] font-mono"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={pinPunchMutation.isPending || !coords || pin.length !== 6 || !nextExpected}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 py-3 text-sm font-semibold text-white shadow-[0_2px_8px_rgba(37,99,235,0.28)] hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
                  >
                    <CheckCircle2 className="h-5 w-5" />
                    {pinPunchMutation.isPending ? 'Registrando...' : 'Registrar Ponto com PIN'}
                  </button>
                </form>
              )}

              {activeError && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 animate-fade-in">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>
                    {activeError instanceof ApiError
                      ? activeError.message
                      : (activeError as Error).message}
                  </span>
                </div>
              )}
            </div>

            {/* Comprovante */}
            {receipt && (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/90 p-4 text-xs text-emerald-900 space-y-1 animate-scale-pop">
                <div className="flex items-center gap-1.5 font-bold text-emerald-800 text-sm">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  Comprovante de Registro
                </div>
                <p>
                  <strong>{PUNCH_LABELS[receipt.entry_type]}</strong> às{' '}
                  <strong className="font-mono">{formatTimeShort(receipt.recorded_at_local)}</strong> •{' '}
                  {receipt.auth_method}
                  {receipt.facial_confidence
                    ? ` (${(Number(receipt.facial_confidence) * 100).toFixed(1)}%)`
                    : ''}{' '}
                  • NSR #{receipt.nsr}
                </p>
                <p>
                  <strong>Geofence:</strong>{' '}
                  {receipt.is_within_geofence === null
                    ? 'Não configurado'
                    : receipt.is_within_geofence
                      ? 'Dentro do raio'
                      : `Fora do raio (${receipt.distance_meters}m)`}
                </p>
                <p className="font-mono text-[10px] text-emerald-700/80 truncate">
                  SHA-256: {receipt.record_hash}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Resumo Pessoal & Espelho */}
        <div className="lg:col-span-7 space-y-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="surface-card rounded-2xl p-4">
              <p className="text-xs font-medium text-slate-500">Saldo Banco (Mês)</p>
              <p
                className={`mt-2 text-2xl font-bold font-mono tabular-nums ${
                  (mySummaryQuery.data?.accumulated_balance_minutes ?? 0) >= 0
                    ? 'text-emerald-700'
                    : 'text-rose-700'
                }`}
              >
                {formatMinutes(mySummaryQuery.data?.accumulated_balance_minutes ?? 0, true)}
              </p>
            </div>
            <div className="surface-card rounded-2xl p-4">
              <p className="text-xs font-medium text-slate-500">Trabalhado no Mês</p>
              <p className="mt-2 text-2xl font-bold font-mono text-slate-950 tabular-nums">
                {formatMinutes(mySummaryQuery.data?.total_worked_minutes ?? 0)}
              </p>
            </div>
            <div className="surface-card rounded-2xl p-4">
              <p className="text-xs font-medium text-slate-500">Previsão Extras / Desc.</p>
              <p className="mt-2 text-sm font-bold font-mono text-emerald-700 tabular-nums">
                +{formatCurrencyBRL(mySummaryQuery.data?.total_estimated_pay_amount ?? '0')}
              </p>
              <p className="text-xs font-mono text-rose-600 tabular-nums">
                -{formatCurrencyBRL(mySummaryQuery.data?.total_estimated_deduction_amount ?? '0')}
              </p>
            </div>
          </div>

          <div className="surface-card rounded-2xl overflow-hidden">
            <div className="border-b border-slate-100 px-5 py-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                Meus Registros Recentes (Imutáveis)
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleDownloadMine('csv')}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 transition cursor-pointer"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Meu CSV
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadMine('pdf')}
                  className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition cursor-pointer"
                >
                  <FileText className="h-3.5 w-3.5" />
                  Meu PDF
                </button>
              </div>
            </div>

            {myPunchesQuery.isLoading ? (
              <TableSkeleton rows={5} cols={6} />
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-sm">
                  <thead className="bg-slate-50/80 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">NSR</th>
                      <th className="px-4 py-3">Data</th>
                      <th className="px-4 py-3">Marcação</th>
                      <th className="px-4 py-3">Hora Brasília</th>
                      <th className="px-4 py-3">Método</th>
                      <th className="px-4 py-3">GPS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {(myPunchesQuery.data ?? []).slice(0, 20).map((entry) => (
                      <tr key={entry.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-400">
                          #{entry.nsr}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-700">
                          {formatDateBR(entry.work_date)}
                        </td>
                        <td className="px-4 py-2.5 text-xs font-semibold text-slate-900">
                          {PUNCH_LABELS[entry.entry_type]}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs font-semibold text-blue-700 tabular-nums">
                          {formatTimeShort(entry.recorded_at_local)}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                            {entry.auth_method}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-xs">
                          {entry.is_within_geofence === false ? (
                            <span className="text-rose-600 font-semibold">Fora do raio</span>
                          ) : (
                            <span className="text-emerald-700 font-medium">OK</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {(myPunchesQuery.data?.length ?? 0) === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-xs text-slate-500">
                          Nenhuma batida registrada ainda.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Ajustes aprovados */}
          <div className="surface-card rounded-2xl overflow-hidden">
            <div className="border-b border-slate-100 px-5 py-4 flex items-center gap-2">
              <ClipboardCheck className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-semibold text-slate-900">
                Meus Ajustes & Abonos Aprovados ({myAdjustmentsQuery.data?.length ?? 0})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {(myAdjustmentsQuery.data ?? []).slice(0, 10).map((adj) => (
                <div key={adj.id} className="px-5 py-3.5 text-xs space-y-1 hover:bg-slate-50/70">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {formatDateBR(adj.work_date)} • {PUNCH_LABELS[adj.entry_type]}
                      {adj.adjusted_time_local
                        ? ` → ${formatTimeShort(adj.adjusted_time_local)}`
                        : ''}
                    </span>
                    <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-600/15">
                      {adj.action === 'ADD_MISSING'
                        ? 'Inclusão'
                        : adj.action === 'OVERRIDE_TIME'
                          ? 'Correção'
                          : 'Desconsiderado'}
                    </span>
                  </div>
                  <p className="text-slate-600">{adj.reason}</p>
                  <p className="text-[11px] text-slate-400">
                    Aprovado por {adj.approved_by_name || 'Administrador'} em{' '}
                    {new Date(adj.created_at).toLocaleString('pt-BR')}
                  </p>
                </div>
              ))}
              {(myAdjustmentsQuery.data?.length ?? 0) === 0 && (
                <p className="px-5 py-8 text-center text-xs text-slate-500">
                  Nenhum ajuste manual registrado no seu histórico.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
