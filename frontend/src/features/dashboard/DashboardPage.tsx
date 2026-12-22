import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Coffee,
  DollarSign,
  ExternalLink,
  MapPin,
  Radio,
  RefreshCw,
  Search,
  TrendingDown,
  UserCheck,
  UserX,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { LiveEmployeeStatus } from '../../api/types';
import { useAuthStore } from '../../store/authStore';
import {
  formatCurrencyBRL,
  formatMinutes,
  formatTimeShort,
  PUNCH_LABELS,
  STATUS_META,
} from '../../utils/format';

export function DashboardPage() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const queryClient = useQueryClient();

  const [refDate, setRefDate] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [onlyInconsistencies, setOnlyInconsistencies] = useState(false);
  const [search, setSearch] = useState('');
  const [sseConnected, setSseConnected] = useState(false);
  const [liveToast, setLiveToast] = useState<string | null>(null);

  const queryKey = ['dashboard-summary', refDate, statusFilter, onlyInconsistencies, search];
  const { data, isLoading, error } = useQuery({
    queryKey,
    queryFn: () =>
      api.getDashboardSummary({
        ref_date: refDate || undefined,
        status: statusFilter || undefined,
        only_inconsistencies: onlyInconsistencies,
        search: search || undefined,
      }),
    refetchInterval: 30_000,
  });

  const recalcMutation = useMutation({
    mutationFn: () => {
      if (!data) throw new Error('Dados ainda nao carregados');
      return api.recalculatePeriod(data.month_start, data.month_end);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
  });

  // Assinatura SSE em tempo real por organizacao
  useEffect(() => {
    if (!accessToken) return;
    const url = `/api/v1/dashboard/stream?token=${encodeURIComponent(accessToken)}`;
    const es = new EventSource(url);

    es.addEventListener('connected', () => setSseConnected(true));
    es.addEventListener('punch_recorded', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data);
        const label =
          PUNCH_LABELS[payload.entry_type as keyof typeof PUNCH_LABELS] || payload.entry_type;
        setLiveToast(
          `${payload.user_name} registrou ${label} (${payload.auth_method}) às ${formatTimeShort(payload.recorded_at_local)}`
        );
        setTimeout(() => setLiveToast(null), 6000);
      } catch {
        // ignore
      }
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    });

    es.onerror = () => {
      setSseConnected(false);
    };

    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [accessToken, queryClient]);

  const kpis = data?.kpis;

  return (
    <div className="space-y-6">
      {/* Cabecalho */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Monitor de Jornadas em Tempo Real
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                sseConnected
                  ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20'
                  : 'bg-slate-100 text-slate-500'
              }`}
            >
              <Radio className={`h-3 w-3 ${sseConnected ? 'animate-pulse text-emerald-500' : ''}`} />
              {sseConnected ? 'Ao Vivo (SSE)' : 'Conectando...'}
            </span>
          </div>
          <p className="text-sm text-slate-500 mt-0.5">
            {data?.organization_name || 'Carregando organização...'} • Fuso {data?.timezone || 'America/Sao_Paulo'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={refDate || data?.reference_date || ''}
            onChange={(e) => setRefDate(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
          />
          <button
            onClick={() => recalcMutation.mutate()}
            disabled={!data || recalcMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${recalcMutation.isPending ? 'animate-spin' : ''}`} />
            Recalcular Mês
          </button>
        </div>
      </div>

      {/* Notificacao ao vivo */}
      {liveToast && (
        <div className="flex items-center gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-900 shadow-sm">
          <CheckCircle2 className="h-4 w-4 text-indigo-600 shrink-0" />
          <span>{liveToast}</span>
        </div>
      )}

      {/* Cards de KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiCard
          title="Em Expediente"
          value={String(kpis?.working_now ?? 0)}
          subtitle={`de ${kpis?.total_active_employees ?? 0} ativos`}
          icon={<UserCheck className="h-5 w-5 text-emerald-600" />}
          accent="border-l-emerald-500"
        />
        <KpiCard
          title="Em Intervalo"
          value={String(kpis?.on_break ?? 0)}
          subtitle="pausa ativa"
          icon={<Coffee className="h-5 w-5 text-amber-600" />}
          accent="border-l-amber-500"
        />
        <KpiCard
          title="Encerrados"
          value={String(kpis?.finished_today ?? 0)}
          subtitle="expediente concluído"
          icon={<Clock className="h-5 w-5 text-slate-600" />}
          accent="border-l-slate-400"
        />
        <KpiCard
          title="Atrasados / Ausentes"
          value={String(kpis?.late_or_absent ?? 0)}
          subtitle={`${kpis?.inconsistency_alerts ?? 0} alertas`}
          icon={<UserX className="h-5 w-5 text-rose-600" />}
          accent="border-l-rose-500"
        />
        <KpiCard
          title="Extras Previstas (Mês)"
          value={formatCurrencyBRL(kpis?.month_estimated_pay_amount ?? '0')}
          subtitle={formatMinutes(kpis?.month_overtime_minutes ?? 0)}
          icon={<DollarSign className="h-5 w-5 text-indigo-600" />}
          accent="border-l-indigo-500"
        />
        <KpiCard
          title="Descontos Previstos"
          value={formatCurrencyBRL(kpis?.month_estimated_deduction_amount ?? '0')}
          subtitle={formatMinutes(kpis?.month_late_minutes ?? 0)}
          icon={<TrendingDown className="h-5 w-5 text-red-600" />}
          accent="border-l-red-500"
        />
      </div>

      {/* Filtros */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar colaborador por nome, matrícula ou e-mail..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
          >
            <option value="">Todos os status</option>
            {(Object.keys(STATUS_META) as LiveEmployeeStatus[]).map((st) => (
              <option key={st} value={st}>
                {STATUS_META[st].label}
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyInconsistencies}
              onChange={(e) => setOnlyInconsistencies(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Somente alertas
          </label>
        </div>
      </div>

      {/* Tabela ao vivo */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        {isLoading ? (
          <div className="p-10 text-center text-sm text-slate-500">Carregando monitor...</div>
        ) : error ? (
          <div className="p-10 text-center text-sm text-rose-600">
            Erro ao carregar dashboard: {(error as Error).message}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Colaborador</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-3 py-3 text-center">Entrada</th>
                  <th className="px-3 py-3 text-center">Saída Int.</th>
                  <th className="px-3 py-3 text-center">Retorno</th>
                  <th className="px-3 py-3 text-center">Saída</th>
                  <th className="px-3 py-3">Método / GPS</th>
                  <th className="px-3 py-3 text-right">Banco (Mês)</th>
                  <th className="px-4 py-3 text-right">Previsão R$</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data?.employees.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                      Nenhum colaborador encontrado com os filtros aplicados.
                    </td>
                  </tr>
                ) : (
                  data?.employees.map((emp) => {
                    const st = STATUS_META[emp.live_status];
                    const mapUrl =
                      emp.last_latitude && emp.last_longitude
                        ? `https://www.google.com/maps?q=${emp.last_latitude},${emp.last_longitude}`
                        : null;
                    return (
                      <tr key={emp.user_id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <div>
                              <p className="font-semibold text-slate-900">{emp.full_name}</p>
                              <p className="text-xs text-slate-500">
                                {emp.employee_code ? `Mat. ${emp.employee_code} • ` : ''}
                                {emp.email}
                              </p>
                            </div>
                            {emp.has_inconsistency && (
                              <span title={emp.inconsistency_reason || 'Alerta'}>
                                <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${st.badgeClass}`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${st.dotClass}`} />
                            {st.label}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-center font-mono text-xs text-slate-700">
                          {formatTimeShort(emp.entrada_local)}
                        </td>
                        <td className="px-3 py-3 text-center font-mono text-xs text-slate-700">
                          {formatTimeShort(emp.saida_intervalo_local)}
                        </td>
                        <td className="px-3 py-3 text-center font-mono text-xs text-slate-700">
                          {formatTimeShort(emp.retorno_intervalo_local)}
                        </td>
                        <td className="px-3 py-3 text-center font-mono text-xs text-slate-700">
                          {formatTimeShort(emp.saida_local)}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {emp.last_auth_method ? (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                                {emp.last_auth_method}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                            {mapUrl && (
                              <a
                                href={mapUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="Abrir localização no mapa"
                                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                  emp.last_is_within_geofence === false
                                    ? 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                                    : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                }`}
                              >
                                <MapPin className="h-3 w-3" />
                                {emp.last_is_within_geofence === false ? 'Fora' : 'GPS'}
                                <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs font-semibold">
                          <span
                            className={
                              emp.month_time_bank_balance_minutes > 0
                                ? 'text-emerald-700'
                                : emp.month_time_bank_balance_minutes < 0
                                  ? 'text-rose-700'
                                  : 'text-slate-600'
                            }
                          >
                            {formatMinutes(emp.month_time_bank_balance_minutes, true)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs whitespace-nowrap">
                          <div className="text-emerald-700 font-semibold">
                            +{formatCurrencyBRL(emp.month_estimated_pay_amount)}
                          </div>
                          {Number(emp.month_estimated_deduction_amount) > 0 && (
                            <div className="text-rose-600">
                              -{formatCurrencyBRL(emp.month_estimated_deduction_amount)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function KpiCard({
  title,
  value,
  subtitle,
  icon,
  accent,
}: {
  title: string;
  value: string;
  subtitle: string;
  icon: React.ReactNode;
  accent: string;
}) {
  return (
    <div
      className={`rounded-xl border border-slate-200 border-l-4 ${accent} bg-white p-4 shadow-xs`}
    >
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-slate-500">{title}</p>
        {icon}
      </div>
      <p className="mt-2 text-xl font-bold tracking-tight text-slate-900 tabular-nums">{value}</p>
      <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>
    </div>
  );
}
