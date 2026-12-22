import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  FileText,
  Fingerprint,
  KeyRound,
  LocateFixed,
  MapPin,
  ShieldAlert,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { TimeEntry } from '../../api/types';
import {
  formatCurrencyBRL,
  formatDateBR,
  formatMinutes,
  formatTimeShort,
  PUNCH_LABELS,
} from '../../utils/format';

interface GeoCoords {
  latitude: string;
  longitude: string;
  accuracy: string;
}

export function PunchPage() {
  const queryClient = useQueryClient();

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

  // Sincroniza relogio visual com o horario oficial do servidor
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
        setGeoError(`Não foi possível obter o GPS (${err.message}). Permita acesso à localização.`);
        setGeoLoading(false);
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 15_000 }
    );
  };

  useEffect(() => {
    captureGps();
  }, []);

  const punchMutation = useMutation({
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
    onSuccess: (entry) => {
      setReceipt(entry);
      setPin('');
      queryClient.invalidateQueries({ queryKey: ['next-punch'] });
      queryClient.invalidateQueries({ queryKey: ['my-punches'] });
      queryClient.invalidateQueries({ queryKey: ['my-period-summary'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setReceipt(null);
    punchMutation.mutate();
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
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Cartao Principal de Batida */}
      <div className="lg:col-span-5 space-y-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="text-center pb-5 border-b border-slate-100">
            <p className="text-xs font-semibold uppercase tracking-widest text-indigo-600">
              Horário Oficial • Brasília
            </p>
            <p className="mt-2 text-4xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
              {spClock}
            </p>
            <p className="mt-1 text-xs capitalize text-slate-500">{spDate}</p>
          </div>

          {/* Status da Proxima Marcacao */}
          <div className="mt-4 rounded-xl bg-indigo-50/70 border border-indigo-100 p-3.5 flex items-center justify-between">
            <div>
              <p className="text-xs text-indigo-700 font-medium">Próxima marcação esperada</p>
              <p className="text-base font-bold text-indigo-950">
                {nextQuery.data?.next_expected_entry
                  ? PUNCH_LABELS[nextQuery.data.next_expected_entry]
                  : nextQuery.isFetching
                    ? 'Consultando...'
                    : 'Jornada do dia concluída'}
              </p>
            </div>
            <Clock className="h-6 w-6 text-indigo-500" />
          </div>

          {/* Status GPS */}
          <div className="mt-4 rounded-xl border border-slate-200 p-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                <MapPin className="h-4 w-4 text-indigo-600" />
                Geolocalização Obrigatória
              </div>
              <button
                type="button"
                onClick={captureGps}
                disabled={geoLoading}
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer"
              >
                <LocateFixed className="h-3.5 w-3.5" />
                {geoLoading ? 'Capturando...' : 'Atualizar GPS'}
              </button>
            </div>
            {coords ? (
              <p className="mt-1.5 text-xs text-emerald-700 font-mono">
                ✓ {coords.latitude}, {coords.longitude} (±{coords.accuracy}m)
              </p>
            ) : geoError ? (
              <p className="mt-1.5 text-xs text-rose-600">{geoError}</p>
            ) : (
              <p className="mt-1.5 text-xs text-slate-500">Obtendo coordenadas...</p>
            )}
          </div>

          {/* Formulario PIN */}
          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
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
                  className="w-full rounded-xl border border-slate-300 pl-10 pr-4 py-2.5 text-center text-lg tracking-[0.4em] font-mono focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>

            {punchMutation.error && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  {punchMutation.error instanceof ApiError
                    ? punchMutation.error.message
                    : (punchMutation.error as Error).message}
                </span>
              </div>
            )}

            <button
              type="submit"
              disabled={punchMutation.isPending || !coords || pin.length !== 6}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 transition cursor-pointer"
            >
              <Fingerprint className="h-5 w-5" />
              {punchMutation.isPending ? 'Registrando...' : 'Registrar Ponto Agora'}
            </button>
          </form>

          {/* Comprovante */}
          {receipt && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900 space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-emerald-800">
                <CheckCircle2 className="h-4 w-4" />
                Ponto registrado com sucesso!
              </div>
              <p>
                <strong>Tipo:</strong> {PUNCH_LABELS[receipt.entry_type]} •{' '}
                <strong>Hora Oficial:</strong> {formatTimeShort(receipt.recorded_at_local)}
              </p>
              <p>
                <strong>NSR:</strong> #{receipt.nsr} •{' '}
                <strong>Geofence:</strong>{' '}
                {receipt.is_within_geofence === null
                  ? 'Não configurado'
                  : receipt.is_within_geofence
                    ? 'Dentro do raio'
                    : `Fora do raio (${receipt.distance_meters}m)`}
              </p>
              <p className="font-mono text-[10px] text-emerald-700 truncate">
                SHA-256: {receipt.record_hash}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Resumo Pessoal & Espelho de Ponto */}
      <div className="lg:col-span-7 space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Saldo Banco de Horas (Mês)</p>
            <p
              className={`mt-1.5 text-xl font-bold font-mono ${
                (mySummaryQuery.data?.accumulated_balance_minutes ?? 0) >= 0
                  ? 'text-emerald-700'
                  : 'text-rose-700'
              }`}
            >
              {formatMinutes(mySummaryQuery.data?.accumulated_balance_minutes ?? 0, true)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Trabalhado no Mês</p>
            <p className="mt-1.5 text-xl font-bold font-mono text-slate-900">
              {formatMinutes(mySummaryQuery.data?.total_worked_minutes ?? 0)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500">Previsão Extras / Desc.</p>
            <p className="mt-1.5 text-sm font-bold font-mono text-emerald-700">
              +{formatCurrencyBRL(mySummaryQuery.data?.total_estimated_pay_amount ?? '0')}
            </p>
            <p className="text-xs font-mono text-rose-600">
              -{formatCurrencyBRL(mySummaryQuery.data?.total_estimated_deduction_amount ?? '0')}
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
          <div className="border-b border-slate-100 px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900">Meus Registros Recentes (Imutáveis)</h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => api.downloadTimesheet('csv')}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                Meu CSV
              </button>
              <button
                type="button"
                onClick={() => api.downloadTimesheet('pdf')}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <FileText className="h-3.5 w-3.5 text-indigo-600" />
                Meu PDF
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">NSR</th>
                  <th className="px-4 py-2.5">Data</th>
                  <th className="px-4 py-2.5">Marcação</th>
                  <th className="px-4 py-2.5">Hora Brasília</th>
                  <th className="px-4 py-2.5">Método</th>
                  <th className="px-4 py-2.5">GPS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(myPunchesQuery.data ?? []).slice(0, 20).map((entry) => (
                  <tr key={entry.id}>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-500">#{entry.nsr}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">
                      {formatDateBR(entry.work_date)}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900">
                      {PUNCH_LABELS[entry.entry_type]}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-indigo-700">
                      {formatTimeShort(entry.recorded_at_local)}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {entry.auth_method}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      {entry.is_within_geofence === false ? (
                        <span className="text-rose-600 font-medium">Fora do raio</span>
                      ) : (
                        <span className="text-emerald-700">Registrado</span>
                      )}
                    </td>
                  </tr>
                ))}
                {myPunchesQuery.data?.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                      Nenhuma batida registrada ainda.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
