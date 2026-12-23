import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Calendar,
  ChevronRight,
  Clock,
  Coffee,
  DollarSign,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Lock,
  MapPin,
  Moon,
  RefreshCw,
  Search,
  TrendingDown,
  UserCheck,
  UserX,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, refreshAccessToken } from '../../api/client';
import type { LiveEmployeeStatus } from '../../api/types';
import { Avatar } from '../../components/ui/Avatar';
import { Skeleton, TableSkeleton } from '../../components/ui/Skeleton';
import { useAuthStore } from '../../store/authStore';
import { toast } from '../../store/toastStore';
import {
  formatCurrencyBRL,
  formatDateBR,
  formatMinutes,
  formatTimeShort,
  PUNCH_LABELS,
  STATUS_META,
} from '../../utils/format';

const STATUS_FILTER_OPTIONS: Array<{ value: '' | LiveEmployeeStatus; label: string }> = [
  { value: '', label: 'Todos' },
  { value: 'EM_EXPEDIENTE', label: 'Em expediente' },
  { value: 'EM_INTERVALO', label: 'Intervalo' },
  { value: 'ENCERRADO', label: 'Encerrado' },
  { value: 'ATRASADO', label: 'Atrasado' },
  { value: 'AUSENTE', label: 'Ausente' },
  { value: 'FOLGA', label: 'Folga' },
];

export function DashboardPage() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [refDate, setRefDate] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'' | LiveEmployeeStatus>('');
  const [onlyInconsistencies, setOnlyInconsistencies] = useState(false);
  const [search, setSearch] = useState('');
  const [sseConnected, setSseConnected] = useState(false);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [drawerUserId, setDrawerUserId] = useState<string | null>(null);

  const handleExport = async (format: 'csv' | 'pdf', userId?: string, labelName?: string) => {
    const key = `${format}-${userId || 'all'}`;
    setExportingKey(key);
    try {
      await api.downloadTimesheet(format, {
        start_date: data?.month_start,
        end_date: data?.month_end,
        user_id: userId,
      });
      toast.success(
        `Relatório ${format.toUpperCase()} gerado`,
        labelName ? `Espelho de ${labelName} baixado.` : 'Relatório geral do período baixado.'
      );
    } catch (err) {
      toast.error('Erro ao exportar relatório', (err as Error).message);
    } finally {
      setExportingKey(null);
    }
  };

  const queryKey = ['dashboard-summary', refDate, statusFilter, onlyInconsistencies, search];
  const { data, isLoading, isFetching, error } = useQuery({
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
      if (!data) throw new Error('Dados ainda não carregados');
      return api.recalculatePeriod(data.month_start, data.month_end);
    },
    onSuccess: (res) => {
      toast.success(
        'Cálculos do mês atualizados',
        `${res.recalculated_count} resumos diários recalculados.`
      );
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      queryClient.invalidateQueries({ queryKey: ['employee-month-detail'] });
    },
    onError: (err) => {
      toast.error('Falha ao recalcular', (err as Error).message);
    },
  });

  const activeRefDateStr = refDate || data?.reference_date || '';
  const drawerYear = activeRefDateStr ? Number(activeRefDateStr.slice(0, 4)) : undefined;
  const drawerMonth = activeRefDateStr ? Number(activeRefDateStr.slice(5, 7)) : undefined;

  const drawerQuery = useQuery({
    queryKey: ['employee-month-detail', drawerUserId, drawerYear, drawerMonth],
    queryFn: () => api.getEmployeeMonthDetail(drawerUserId!, drawerYear, drawerMonth),
    enabled: Boolean(drawerUserId),
  });

  // Fechar drawer com ESC
  useEffect(() => {
    if (!drawerUserId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerUserId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerUserId]);

  // Renovacao preventiva do JWT a cada 12 min para manter o stream SSE ativo o dia inteiro
  useEffect(() => {
    if (!accessToken) return;
    const id = window.setInterval(() => {
      void refreshAccessToken();
    }, 12 * 60_000);
    return () => window.clearInterval(id);
  }, [accessToken]);

  // Assinatura SSE em tempo real isolada por organizacao
  useEffect(() => {
    if (!accessToken) return;
    const url = `/api/v1/dashboard/stream?token=${encodeURIComponent(accessToken)}`;
    const es = new EventSource(url);
    let reconnectRefreshTriggered = false;

    es.addEventListener('connected', () => {
      reconnectRefreshTriggered = false;
      setSseConnected(true);
    });
    es.addEventListener('punch_recorded', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data);
        const label =
          PUNCH_LABELS[payload.entry_type as keyof typeof PUNCH_LABELS] || payload.entry_type;
        toast.info(
          `${payload.user_name} — ${label}`,
          `Registrado às ${formatTimeShort(payload.recorded_at_local)} via ${payload.auth_method}.`,
          6000
        );
      } catch {
        // ignora payload malformado
      }
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      queryClient.invalidateQueries({ queryKey: ['employee-month-detail'] });
    });

    es.addEventListener('adjustment_recorded', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data);
        toast.info(
          'Ajuste de ponto aplicado',
          `${payload.user_name} (${payload.action}) atualizado em tempo real.`,
          5500
        );
      } catch {
        // ignora payload malformado
      }
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      queryClient.invalidateQueries({ queryKey: ['employee-month-detail'] });
    });

    es.onerror = () => {
      setSseConnected(false);
      if (!reconnectRefreshTriggered) {
        reconnectRefreshTriggered = true;
        void refreshAccessToken();
      }
    };

    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [accessToken, queryClient]);

  const kpis = data?.kpis;
  const hasFilters = Boolean(search || statusFilter || onlyInconsistencies);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-blue-600">
              Monitor Operacional
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ${
                sseConnected
                  ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
                  : 'bg-amber-50 text-amber-700 ring-amber-600/20'
              }`}
            >
              <span className="relative flex h-2 w-2">
                {sseConnected && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    sseConnected ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
              </span>
              {sseConnected ? 'Ao Vivo' : 'Reconectando'}
            </span>
            {isFetching && !isLoading && (
              <span className="text-[11px] text-slate-400">Sincronizando...</span>
            )}
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
            Jornadas em Tempo Real
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            {data?.organization_name || 'Carregando organização...'} • Fuso{' '}
            {data?.timezone || 'America/Sao_Paulo'}
          </p>
        </div>

        {/* Action bar */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative inline-flex items-center">
            <Calendar className="pointer-events-none absolute left-3 h-4 w-4 text-slate-400" />
            <input
              type="date"
              value={refDate || data?.reference_date || ''}
              onChange={(e) => setRefDate(e.target.value)}
              className="rounded-xl border border-slate-200/90 bg-white pl-9 pr-3 py-2 text-xs font-medium text-slate-700 shadow-2xs hover:border-slate-300 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          {refDate && (
            <button
              type="button"
              onClick={() => setRefDate('')}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Hoje
            </button>
          )}
          <button
            type="button"
            onClick={() => recalcMutation.mutate()}
            disabled={!data || recalcMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 hover:border-slate-300 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${recalcMutation.isPending ? 'animate-spin text-blue-600' : 'text-slate-500'}`} />
            {recalcMutation.isPending ? 'Recalculando...' : 'Recalcular Mês'}
          </button>

          <div className="inline-flex rounded-xl shadow-2xs overflow-hidden border border-slate-200/90 bg-white">
            <button
              type="button"
              onClick={() => void handleExport('csv')}
              disabled={!data || exportingKey !== null}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 transition cursor-pointer border-r border-slate-200/80"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {exportingKey === 'csv-all' ? 'Gerando...' : 'CSV Geral'}
            </button>
            <button
              type="button"
              onClick={() => void handleExport('pdf')}
              disabled={!data || exportingKey !== null}
              className="inline-flex items-center gap-1.5 bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" />
              {exportingKey === 'pdf-all' ? 'Gerando...' : 'PDF Geral'}
            </button>
          </div>
        </div>
      </div>

      {/* KPI Grid */}
      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="surface-card rounded-2xl p-4 space-y-2.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-7 w-16" />
              <Skeleton className="h-3 w-20" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <KpiCard
            title="Em Expediente"
            value={String(kpis?.working_now ?? 0)}
            subtitle={`de ${kpis?.total_active_employees ?? 0} ativos`}
            icon={<UserCheck className="h-4 w-4 text-emerald-600" />}
            iconBg="bg-emerald-50"
          />
          <KpiCard
            title="Em Intervalo"
            value={String(kpis?.on_break ?? 0)}
            subtitle="pausa em andamento"
            icon={<Coffee className="h-4 w-4 text-amber-600" />}
            iconBg="bg-amber-50"
          />
          <KpiCard
            title="Encerrados"
            value={String(kpis?.finished_today ?? 0)}
            subtitle="jornada finalizada"
            icon={<Clock className="h-4 w-4 text-slate-600" />}
            iconBg="bg-slate-100"
          />
          <KpiCard
            title="Atrasos / Ausências"
            value={String(kpis?.late_or_absent ?? 0)}
            subtitle={`${kpis?.inconsistency_alerts ?? 0} alertas`}
            icon={<UserX className="h-4 w-4 text-rose-600" />}
            iconBg="bg-rose-50"
            valueClass={(kpis?.late_or_absent ?? 0) > 0 ? 'text-rose-700' : 'text-slate-950'}
          />
          <KpiCard
            title="Extras + Noturno"
            value={formatCurrencyBRL(kpis?.month_estimated_pay_amount ?? '0')}
            subtitle={formatMinutes(kpis?.month_overtime_minutes ?? 0)}
            icon={<DollarSign className="h-4 w-4 text-blue-600" />}
            iconBg="bg-blue-50"
            valueClass="text-emerald-700"
          />
          <KpiCard
            title="Descontos (Mês)"
            value={formatCurrencyBRL(kpis?.month_estimated_deduction_amount ?? '0')}
            subtitle={formatMinutes(kpis?.month_late_minutes ?? 0)}
            icon={<TrendingDown className="h-4 w-4 text-rose-600" />}
            iconBg="bg-rose-50"
          />
        </div>
      )}

      {/* Search + Pill Filters Toolbar */}
      <div className="surface-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nome, matrícula ou e-mail..."
              className="input-clean pl-10 pr-9"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Limpar busca"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOnlyInconsistencies((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                onlyInconsistencies
                  ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-400/50'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <AlertTriangle
                className={`h-3.5 w-3.5 ${onlyInconsistencies ? 'text-amber-600' : 'text-slate-400'}`}
              />
              Somente alertas
            </button>

            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('');
                  setOnlyInconsistencies(false);
                }}
                className="rounded-xl px-2.5 py-2 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
              >
                Limpar filtros
              </button>
            )}
          </div>
        </div>

        {/* Status quick pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {STATUS_FILTER_OPTIONS.map((opt) => {
            const active = statusFilter === opt.value;
            return (
              <button
                key={opt.value || 'ALL'}
                type="button"
                onClick={() => setStatusFilter(opt.value)}
                className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'bg-slate-100/80 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Employees Table */}
      <div className="surface-card rounded-2xl overflow-hidden">
        {isLoading ? (
          <TableSkeleton rows={7} cols={8} />
        ) : error ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-semibold text-rose-700">Não foi possível carregar o monitor</p>
            <p className="text-xs text-slate-500">{(error as Error).message}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead className="bg-slate-50/70 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Colaborador</th>
                  <th className="px-4 py-3.5">Status</th>
                  <th className="px-3 py-3.5 text-center">Entrada</th>
                  <th className="px-3 py-3.5 text-center">Saída Int.</th>
                  <th className="px-3 py-3.5 text-center">Retorno</th>
                  <th className="px-3 py-3.5 text-center">Saída</th>
                  <th className="px-3 py-3.5">Origem / GPS</th>
                  <th className="px-3 py-3.5 text-right">Banco (Mês)</th>
                  <th className="px-4 py-3.5 text-right">Previsão R$</th>
                  <th className="px-4 py-3.5 text-right">Espelho</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data?.employees.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-5 py-14 text-center">
                      <p className="text-sm font-semibold text-slate-700">
                        Nenhum colaborador encontrado
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Tente ajustar a busca ou limpar os filtros selecionados.
                      </p>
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
                      <tr
                        key={emp.user_id}
                        className="group hover:bg-blue-50/30 transition-colors"
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-3">
                            <Avatar name={emp.full_name} size="md" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setDrawerUserId(emp.user_id)}
                                  className="inline-flex items-center gap-1 text-left font-semibold text-slate-900 hover:text-blue-600 transition cursor-pointer"
                                  title="Abrir espelho mensal detalhado"
                                >
                                  <span className="truncate">{emp.full_name}</span>
                                  <ChevronRight className="h-3.5 w-3.5 text-slate-300 group-hover:text-blue-500 group-hover:translate-x-0.5 transition-all shrink-0" />
                                </button>
                                {emp.has_inconsistency && (
                                  <span
                                    title={emp.inconsistency_reason || 'Alerta de ponto'}
                                    className="inline-flex items-center rounded-md bg-amber-50 p-1 text-amber-600 ring-1 ring-amber-400/30"
                                  >
                                    <AlertTriangle className="h-3 w-3" />
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 truncate">
                                {emp.employee_code ? (
                                  <span className="font-mono text-slate-600">{emp.employee_code}</span>
                                ) : null}
                                {emp.employee_code ? ' • ' : ''}
                                {emp.email}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${st.badgeClass}`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${st.dotClass}`} />
                            {st.label}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 text-center font-mono text-xs text-slate-700 tabular-nums">
                          {formatTimeShort(emp.entrada_local)}
                        </td>
                        <td className="px-3 py-3.5 text-center font-mono text-xs text-slate-600 tabular-nums">
                          {formatTimeShort(emp.saida_intervalo_local)}
                        </td>
                        <td className="px-3 py-3.5 text-center font-mono text-xs text-slate-600 tabular-nums">
                          {formatTimeShort(emp.retorno_intervalo_local)}
                        </td>
                        <td className="px-3 py-3.5 text-center font-mono text-xs text-slate-700 tabular-nums">
                          {formatTimeShort(emp.saida_local)}
                        </td>
                        <td className="px-3 py-3.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {emp.last_auth_method ? (
                              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                                {emp.last_auth_method}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-300">—</span>
                            )}
                            {mapUrl && (
                              <a
                                href={mapUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="Abrir localização no mapa"
                                className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-semibold transition ${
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
                        <td className="px-3 py-3.5 text-right font-mono text-xs font-semibold tabular-nums">
                          <span
                            className={
                              emp.month_time_bank_balance_minutes > 0
                                ? 'text-emerald-700'
                                : emp.month_time_bank_balance_minutes < 0
                                  ? 'text-rose-700'
                                  : 'text-slate-500'
                            }
                          >
                            {formatMinutes(emp.month_time_bank_balance_minutes, true)}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-xs whitespace-nowrap tabular-nums">
                          <div className="text-emerald-700 font-semibold">
                            +{formatCurrencyBRL(emp.month_estimated_pay_amount)}
                          </div>
                          {Number(emp.month_estimated_deduction_amount) > 0 && (
                            <div className="text-rose-600 text-[11px]">
                              -{formatCurrencyBRL(emp.month_estimated_deduction_amount)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title={`Exportar CSV de ${emp.full_name}`}
                              disabled={exportingKey !== null}
                              onClick={() => void handleExport('csv', emp.user_id, emp.full_name)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50 hover:border-emerald-200 disabled:opacity-50 transition cursor-pointer"
                            >
                              <FileSpreadsheet className="h-3 w-3" />
                              CSV
                            </button>
                            <button
                              type="button"
                              title={`Exportar PDF de ${emp.full_name}`}
                              disabled={exportingKey !== null}
                              onClick={() => void handleExport('pdf', emp.user_id, emp.full_name)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 hover:border-blue-200 disabled:opacity-50 transition cursor-pointer"
                            >
                              <FileText className="h-3 w-3" />
                              PDF
                            </button>
                          </div>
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

      {/* Slide-Over Drawer: Detalhamento Mensal */}
      {drawerUserId && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/35 backdrop-blur-[2px] animate-fade-in"
          onClick={() => setDrawerUserId(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="h-full w-full max-w-3xl bg-white shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden animate-slide-in-right"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="border-b border-slate-200/80 bg-white px-6 py-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Avatar name={drawerQuery.data?.full_name || 'PS'} size="lg" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-bold text-slate-950 truncate">
                      {drawerQuery.data?.full_name || 'Carregando...'}
                    </h2>
                    {drawerQuery.data?.is_period_locked && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-400/40">
                        <Lock className="h-3 w-3" />
                        Competência Fechada
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">
                    {drawerQuery.data?.employee_code
                      ? `Mat. ${drawerQuery.data.employee_code} • `
                      : ''}
                    Espelho mensal {String(drawerMonth ?? '').padStart(2, '0')}/{drawerYear}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={exportingKey !== null}
                  onClick={() =>
                    void handleExport('csv', drawerUserId, drawerQuery.data?.full_name)
                  }
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 hover:border-emerald-200 transition cursor-pointer"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  CSV
                </button>
                <button
                  type="button"
                  disabled={exportingKey !== null}
                  onClick={() =>
                    void handleExport('pdf', drawerUserId, drawerQuery.data?.full_name)
                  }
                  className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition cursor-pointer"
                >
                  <FileText className="h-3.5 w-3.5" />
                  PDF
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerUserId(null)}
                  aria-label="Fechar painel"
                  className="ml-1 rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto bg-[#F7F8FA] p-6 space-y-5">
              {drawerQuery.isLoading ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div key={i} className="surface-card rounded-2xl p-3.5 space-y-2">
                        <Skeleton className="h-3 w-20" />
                        <Skeleton className="h-6 w-24" />
                      </div>
                    ))}
                  </div>
                  <div className="surface-card rounded-2xl">
                    <TableSkeleton rows={8} cols={5} />
                  </div>
                </div>
              ) : drawerQuery.data ? (
                <>
                  {drawerQuery.data.is_period_locked && (
                    <div className="flex items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-900">
                      <Lock className="h-4 w-4 text-amber-600 shrink-0" />
                      <span>
                        Esta competência foi fechada para folha. Reabra o período em{' '}
                        <strong>RH & Relatórios → Fechamento Mensal</strong> caso precise lançar ajustes.
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="surface-card rounded-2xl p-3.5">
                      <p className="text-[11px] font-medium text-slate-500">Trabalhado / Previsto</p>
                      <p className="mt-1.5 font-mono text-sm font-bold text-slate-900 tabular-nums">
                        {formatMinutes(drawerQuery.data.total_worked_minutes)}
                        <span className="font-normal text-slate-400">
                          {' '}
                          / {formatMinutes(drawerQuery.data.total_expected_minutes)}
                        </span>
                      </p>
                    </div>
                    <div className="surface-card rounded-2xl p-3.5">
                      <p className="text-[11px] font-medium text-slate-500">Saldo Banco</p>
                      <p
                        className={`mt-1.5 font-mono text-sm font-bold tabular-nums ${
                          drawerQuery.data.accumulated_balance_minutes >= 0
                            ? 'text-emerald-700'
                            : 'text-rose-700'
                        }`}
                      >
                        {formatMinutes(drawerQuery.data.accumulated_balance_minutes, true)}
                      </p>
                    </div>
                    <div className="surface-card rounded-2xl p-3.5">
                      <p className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                        <Moon className="h-3 w-3 text-blue-600" />
                        Noturno (22h–05h)
                      </p>
                      <p className="mt-1.5 font-mono text-sm font-bold text-blue-700 tabular-nums">
                        {formatMinutes(drawerQuery.data.total_night_minutes)}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 tabular-nums">
                        Adic. {formatCurrencyBRL(drawerQuery.data.total_estimated_night_premium_amount)}
                      </p>
                    </div>
                    <div className="surface-card rounded-2xl p-3.5">
                      <p className="text-[11px] font-medium text-slate-500">Pagar / Descontar</p>
                      <p className="mt-1.5 font-mono text-sm font-bold text-emerald-700 tabular-nums">
                        +{formatCurrencyBRL(drawerQuery.data.total_estimated_pay_amount)}
                      </p>
                      <p className="font-mono text-[11px] text-rose-600 tabular-nums">
                        -{formatCurrencyBRL(drawerQuery.data.total_estimated_deduction_amount)}
                      </p>
                    </div>
                  </div>

                  <div className="surface-card rounded-2xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-slate-100 text-xs">
                        <thead className="bg-slate-50/80 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          <tr>
                            <th className="px-4 py-2.5">Data</th>
                            <th className="px-2 py-2.5 text-center">Horários</th>
                            <th className="px-2 py-2.5 text-right">Trab.</th>
                            <th className="px-2 py-2.5 text-right">Saldo</th>
                            <th className="px-2 py-2.5">Status</th>
                            <th className="px-4 py-2.5 text-right">Ação</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {drawerQuery.data.days.map((d) => (
                            <tr
                              key={d.work_date}
                              className={
                                d.status === 'INCOMPLETE' || d.status === 'ABSENT'
                                  ? 'bg-rose-50/40'
                                  : 'hover:bg-slate-50/60'
                              }
                            >
                              <td className="px-4 py-2.5 whitespace-nowrap">
                                <div className="font-semibold text-slate-800 font-mono">
                                  {formatDateBR(d.work_date)}
                                </div>
                                {d.is_holiday && (
                                  <span className="inline-block mt-0.5 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                                    Feriado: {d.holiday_name}
                                  </span>
                                )}
                                {d.absence_type && (
                                  <span className="inline-block mt-0.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                                    {d.absence_type}
                                  </span>
                                )}
                              </td>
                              <td className="px-2 py-2.5 text-center font-mono text-[11px] text-slate-600 whitespace-nowrap tabular-nums">
                                {formatTimeShort(d.entrada_local)} ·{' '}
                                {formatTimeShort(d.saida_intervalo_local)} ·{' '}
                                {formatTimeShort(d.retorno_intervalo_local)} ·{' '}
                                {formatTimeShort(d.saida_local)}
                              </td>
                              <td className="px-2 py-2.5 text-right font-mono text-slate-700 tabular-nums">
                                {formatMinutes(d.worked_minutes)}
                              </td>
                              <td
                                className={`px-2 py-2.5 text-right font-mono font-semibold tabular-nums ${
                                  d.balance_minutes > 0
                                    ? 'text-emerald-700'
                                    : d.balance_minutes < 0
                                      ? 'text-rose-700'
                                      : 'text-slate-400'
                                }`}
                              >
                                {formatMinutes(d.balance_minutes, true)}
                              </td>
                              <td className="px-2 py-2.5">
                                <span
                                  className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${
                                    d.status === 'COMPLETE'
                                      ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
                                      : d.status === 'JUSTIFIED'
                                        ? 'bg-blue-50 text-blue-700 ring-blue-600/20'
                                        : d.status === 'DAY_OFF'
                                          ? 'bg-sky-50 text-sky-700 ring-sky-600/20'
                                          : 'bg-rose-50 text-rose-700 ring-rose-600/20'
                                  }`}
                                >
                                  {d.status}
                                </span>
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <button
                                  type="button"
                                  disabled={drawerQuery.data?.is_period_locked}
                                  onClick={() =>
                                    navigate(`/ajustes?user_id=${drawerUserId}&date=${d.work_date}`)
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 hover:border-blue-200 disabled:opacity-40 transition cursor-pointer"
                                >
                                  <Wrench className="h-3 w-3" />
                                  Ajustar
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function KpiCard({
  title,
  value,
  subtitle,
  icon,
  iconBg,
  valueClass = 'text-slate-950',
}: {
  title: string;
  value: string;
  subtitle: string;
  icon: React.ReactNode;
  iconBg: string;
  valueClass?: string;
}) {
  return (
    <div className="surface-card rounded-2xl p-4 transition-all hover:border-slate-300/90 hover:shadow-[0_4px_12px_rgba(15,23,42,0.05)]">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-slate-500 truncate">{title}</p>
        <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${iconBg}`}>
          {icon}
        </div>
      </div>
      <p className={`mt-2.5 text-xl font-bold tracking-tight tabular-nums ${valueClass}`}>
        {value}
      </p>
      <p className="mt-0.5 text-xs text-slate-500 truncate">{subtitle}</p>
    </div>
  );
}
