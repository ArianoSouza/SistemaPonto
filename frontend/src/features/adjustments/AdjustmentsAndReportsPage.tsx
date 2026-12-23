import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarHeart,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  Lock,
  LockOpen,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import type { AbsenceType, AdjustmentAction, PunchType } from '../../api/types';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { TableSkeleton } from '../../components/ui/Skeleton';
import { toast } from '../../store/toastStore';
import { formatDateBR, formatTimeShort, PUNCH_LABELS } from '../../utils/format';

type TabKey = 'adjustments' | 'hr' | 'locks' | 'exports' | 'audit';

const ABSENCE_LABELS: Record<AbsenceType, string> = {
  ATESTADO: 'Atestado Médico',
  FERIAS: 'Férias',
  FOLGA_COMPENSATORIA: 'Folga Compensatória',
  LICENCA: 'Licença Remunerada',
  ABONO_GESTOR: 'Abono do Gestor',
};

type PendingConfirm =
  | null
  | { type: 'delete-holiday'; id: string; label: string }
  | { type: 'delete-absence'; id: string; label: string }
  | { type: 'lock-period'; year: number; month: number }
  | { type: 'unlock-period'; year: number; month: number };

export function AdjustmentsAndReportsPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<TabKey>('adjustments');
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null);

  const today = new Date().toISOString().slice(0, 10);
  const firstOfMonth = `${today.slice(0, 8)}01`;
  const currentYear = Number(today.slice(0, 4));
  const currentMonth = Number(today.slice(5, 7));

  // Form ajuste manual
  const [adjUserId, setAdjUserId] = useState(() => searchParams.get('user_id') || '');
  const [adjDate, setAdjDate] = useState(() => searchParams.get('date') || today);
  const [adjType, setAdjType] = useState<PunchType>('SAIDA');
  const [adjAction, setAdjAction] = useState<AdjustmentAction>('ADD_MISSING');
  const [adjOriginalId, setAdjOriginalId] = useState('');
  const [adjTimeLocal, setAdjTimeLocal] = useState('17:00');
  const [adjReason, setAdjReason] = useState('');

  // Form feriados
  const [holDate, setHolDate] = useState(today);
  const [holName, setHolName] = useState('');
  const [holRecurring, setHolRecurring] = useState(true);

  // Form abonos
  const [absUserId, setAbsUserId] = useState(() => searchParams.get('user_id') || '');
  const [absStart, setAbsStart] = useState(() => searchParams.get('date') || today);
  const [absEnd, setAbsEnd] = useState(() => searchParams.get('date') || today);
  const [absType, setAbsType] = useState<AbsenceType>('ATESTADO');
  const [absReason, setAbsReason] = useState('');

  // Form fechamento mensal
  const [lockYear, setLockYear] = useState(currentYear);
  const [lockMonth, setLockMonth] = useState(currentMonth);
  const [lockNotes, setLockNotes] = useState('');

  // Exportacao
  const [expStart, setExpStart] = useState(firstOfMonth);
  const [expEnd, setExpEnd] = useState(today);
  const [expUserId, setExpUserId] = useState('');
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);

  // Auditoria
  const [auditFilter, setAuditFilter] = useState('');

  useEffect(() => {
    const qpUser = searchParams.get('user_id');
    const qpDate = searchParams.get('date');
    if (qpUser) {
      setAdjUserId(qpUser);
      setAbsUserId(qpUser);
    }
    if (qpDate) {
      setAdjDate(qpDate);
      setAbsStart(qpDate);
      setAbsEnd(qpDate);
    }
  }, [searchParams]);

  const usersQuery = useQuery({ queryKey: ['org-users'], queryFn: () => api.listUsers() });
  const adjustmentsQuery = useQuery({
    queryKey: ['org-adjustments'],
    queryFn: () => api.listAdjustments(),
  });
  const dayPunchesQuery = useQuery({
    queryKey: ['day-punches', adjUserId, adjDate],
    queryFn: () =>
      api.listOrgPunches({ user_id: adjUserId, start_date: adjDate, end_date: adjDate }),
    enabled: !!adjUserId && !!adjDate && adjAction !== 'ADD_MISSING',
  });
  const holidaysQuery = useQuery({
    queryKey: ['hr-holidays'],
    queryFn: () => api.listHolidays(),
    enabled: tab === 'hr',
  });
  const absencesQuery = useQuery({
    queryKey: ['hr-absences'],
    queryFn: () => api.listAbsences(),
    enabled: tab === 'hr',
  });
  const locksQuery = useQuery({
    queryKey: ['hr-period-locks'],
    queryFn: api.listPeriodLocks,
    enabled: tab === 'locks',
  });
  const auditQuery = useQuery({
    queryKey: ['org-audit-logs', auditFilter],
    queryFn: () => api.listAuditLogs({ action: auditFilter || undefined, limit: 150 }),
    enabled: tab === 'audit',
  });

  const integrityMut = useMutation({
    mutationFn: api.checkChainIntegrity,
    onSuccess: (res) => {
      if (res.is_valid) {
        toast.success('Cadeia 100% íntegra', `${res.total_entries} registros verificados sem adulteração.`);
      } else {
        toast.error('Violação detectada!', res.details);
      }
    },
    onError: (e) =>
      toast.error('Erro na verificação', e instanceof ApiError ? e.message : 'Tente novamente.'),
  });

  const createAdjMut = useMutation({
    mutationFn: () =>
      api.createAdjustment({
        user_id: adjUserId,
        work_date: adjDate,
        entry_type: adjType,
        action: adjAction,
        original_entry_id: adjAction !== 'ADD_MISSING' ? adjOriginalId || undefined : undefined,
        adjusted_time_local: adjAction !== 'DISREGARD' ? `${adjTimeLocal}:00` : undefined,
        reason: adjReason,
      }),
    onSuccess: () => {
      setAdjReason('');
      setAdjOriginalId('');
      toast.success('Ajuste auditado aplicado', 'Resumo diário recalculado automaticamente.');
      queryClient.invalidateQueries({ queryKey: ['org-adjustments'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      queryClient.invalidateQueries({ queryKey: ['employee-month-detail'] });
      queryClient.invalidateQueries({ queryKey: ['org-audit-logs'] });
    },
    onError: (e) =>
      toast.error('Não foi possível salvar ajuste', e instanceof ApiError ? e.message : 'Verifique os dados.'),
  });

  const createHolidayMut = useMutation({
    mutationFn: () =>
      api.createHoliday({
        holiday_date: holDate,
        name: holName.trim(),
        is_recurring_yearly: holRecurring,
      }),
    onSuccess: () => {
      setHolName('');
      toast.success('Feriado cadastrado', 'Cálculos do dia atualizados automaticamente.');
      queryClient.invalidateQueries({ queryKey: ['hr-holidays'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (e) =>
      toast.error('Erro ao cadastrar feriado', e instanceof ApiError ? e.message : 'Tente novamente.'),
  });

  const seedBrazilMut = useMutation({
    mutationFn: () => api.seedBrazilHolidays(currentYear),
    onSuccess: (res) => {
      toast.success('Feriados nacionais importados', res.message);
      queryClient.invalidateQueries({ queryKey: ['hr-holidays'] });
    },
    onError: (e) =>
      toast.error('Erro ao importar feriados', e instanceof ApiError ? e.message : 'Tente novamente.'),
  });

  const deleteHolidayMut = useMutation({
    mutationFn: (id: string) => api.deleteHoliday(id),
    onSuccess: (res) => {
      setPendingConfirm(null);
      toast.success('Feriado removido', res.message);
      queryClient.invalidateQueries({ queryKey: ['hr-holidays'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (e) =>
      toast.error('Erro ao remover feriado', e instanceof ApiError ? e.message : 'Tente novamente.'),
  });

  const createAbsenceMut = useMutation({
    mutationFn: () =>
      api.createAbsence({
        user_id: absUserId,
        start_date: absStart,
        end_date: absEnd,
        absence_type: absType,
        reason: absReason.trim(),
      }),
    onSuccess: () => {
      setAbsReason('');
      toast.success('Abono registrado', 'Dias marcados como JUSTIFIED e recalculados.');
      queryClient.invalidateQueries({ queryKey: ['hr-absences'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      queryClient.invalidateQueries({ queryKey: ['employee-month-detail'] });
    },
    onError: (e) =>
      toast.error('Erro ao lançar abono', e instanceof ApiError ? e.message : 'Verifique os campos.'),
  });

  const deleteAbsenceMut = useMutation({
    mutationFn: (id: string) => api.deleteAbsence(id),
    onSuccess: (res) => {
      setPendingConfirm(null);
      toast.success('Abono removido', res.message);
      queryClient.invalidateQueries({ queryKey: ['hr-absences'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (e) =>
      toast.error('Erro ao remover abono', e instanceof ApiError ? e.message : 'Tente novamente.'),
  });

  const lockPeriodMut = useMutation({
    mutationFn: ({ year, month }: { year: number; month: number }) =>
      api.lockPayrollPeriod({
        year,
        month,
        notes: lockNotes.trim() || undefined,
      }),
    onSuccess: (res) => {
      setPendingConfirm(null);
      setLockNotes('');
      toast.success(
        `Competência ${String(res.month).padStart(2, '0')}/${res.year} fechada`,
        'Alterações retroativas bloqueadas para garantir consistência da folha.'
      );
      queryClient.invalidateQueries({ queryKey: ['hr-period-locks'] });
      queryClient.invalidateQueries({ queryKey: ['employee-month-detail'] });
    },
    onError: (e) =>
      toast.error('Erro ao fechar competência', e instanceof ApiError ? e.message : 'Tente novamente.'),
  });

  const unlockPeriodMut = useMutation({
    mutationFn: ({ year, month }: { year: number; month: number }) =>
      api.unlockPayrollPeriod(year, month),
    onSuccess: (res) => {
      setPendingConfirm(null);
      toast.success('Competência reaberta', res.message);
      queryClient.invalidateQueries({ queryKey: ['hr-period-locks'] });
      queryClient.invalidateQueries({ queryKey: ['employee-month-detail'] });
    },
    onError: (e) =>
      toast.error('Erro ao reabrir competência', e instanceof ApiError ? e.message : 'Tente novamente.'),
  });

  const handleCreateAdj = (e: FormEvent) => {
    e.preventDefault();
    createAdjMut.mutate();
  };

  const handleDownload = async (format: 'csv' | 'pdf') => {
    setExporting(format);
    try {
      await api.downloadTimesheet(format, {
        start_date: expStart,
        end_date: expEnd,
        user_id: expUserId || undefined,
      });
      toast.success(`Exportação ${format.toUpperCase()} concluída`, 'O arquivo foi baixado.');
    } catch (e) {
      toast.error('Erro ao exportar', e instanceof ApiError ? e.message : 'Tente novamente.');
    } finally {
      setExporting(null);
    }
  };

  const employeeOptions = (usersQuery.data ?? []).filter((u) => u.role !== 'TOTEM');

  const confirmBusy =
    deleteHolidayMut.isPending ||
    deleteAbsenceMut.isPending ||
    lockPeriodMut.isPending ||
    unlockPeriodMut.isPending;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-blue-600">
          Conformidade & Folha
        </p>
        <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-950">
          RH, Fechamento & Relatórios
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Ajustes auditados, feriados, abonos/atestados, trava de folha mensal, exportação CSV/PDF e cadeia SHA-256.
        </p>
      </div>

      {/* Segmented pill tabs */}
      <div className="inline-flex flex-wrap gap-1 rounded-2xl bg-slate-100/90 p-1.5 ring-1 ring-slate-200/70">
        {[
          { id: 'adjustments' as const, label: 'Ajustes Manuais', icon: Wrench },
          { id: 'hr' as const, label: 'Feriados & Abonos', icon: CalendarHeart },
          { id: 'locks' as const, label: 'Fechamento Mensal', icon: Lock },
          { id: 'exports' as const, label: 'Relatórios & SHA-256', icon: Download },
          { id: 'audit' as const, label: 'Auditoria', icon: History },
        ].map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition cursor-pointer ${
                active
                  ? 'bg-white text-slate-950 shadow-[0_1px_2px_rgba(15,23,42,0.08)] ring-1 ring-slate-200/80'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${active ? 'text-blue-600' : 'text-slate-400'}`} />
              {label}
            </button>
          );
        })}
      </div>

      {/* ABA 1: AJUSTES */}
      {tab === 'adjustments' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 animate-fade-in">
          <form
            onSubmit={handleCreateAdj}
            className="lg:col-span-5 surface-card rounded-2xl p-6 space-y-4 h-fit"
          >
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <ClipboardCheck className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Registrar Ajuste Auditado</h2>
                <p className="text-xs text-slate-500">Preserva a batida original imutável</p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Colaborador
              </label>
              <select
                required
                value={adjUserId}
                onChange={(e) => setAdjUserId(e.target.value)}
                className="input-clean"
              >
                <option value="">Selecione...</option>
                {employeeOptions.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} {u.employee_code ? `(${u.employee_code})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Data</label>
                <input
                  type="date"
                  required
                  value={adjDate}
                  onChange={(e) => setAdjDate(e.target.value)}
                  className="input-clean"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Ação</label>
                <select
                  value={adjAction}
                  onChange={(e) => setAdjAction(e.target.value as AdjustmentAction)}
                  className="input-clean"
                >
                  <option value="ADD_MISSING">Incluir esquecida</option>
                  <option value="OVERRIDE_TIME">Corrigir horário</option>
                  <option value="DISREGARD">Desconsiderar</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Marcação
                </label>
                <select
                  value={adjType}
                  onChange={(e) => setAdjType(e.target.value as PunchType)}
                  className="input-clean"
                >
                  {(Object.keys(PUNCH_LABELS) as PunchType[]).map((pt) => (
                    <option key={pt} value={pt}>
                      {PUNCH_LABELS[pt]}
                    </option>
                  ))}
                </select>
              </div>
              {adjAction !== 'DISREGARD' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Horário (Brasília)
                  </label>
                  <input
                    type="time"
                    required
                    value={adjTimeLocal}
                    onChange={(e) => setAdjTimeLocal(e.target.value)}
                    className="input-clean font-mono"
                  />
                </div>
              )}
            </div>

            {adjAction !== 'ADD_MISSING' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Batida original a referenciar
                </label>
                <select
                  required
                  value={adjOriginalId}
                  onChange={(e) => setAdjOriginalId(e.target.value)}
                  className="input-clean"
                >
                  <option value="">Selecione a batida original...</option>
                  {(dayPunchesQuery.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      NSR #{p.nsr} — {PUNCH_LABELS[p.entry_type]} (
                      {formatTimeShort(p.recorded_at_local)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Justificativa obrigatória
              </label>
              <textarea
                required
                minLength={5}
                rows={3}
                value={adjReason}
                onChange={(e) => setAdjReason(e.target.value)}
                placeholder="Descreva o motivo auditado do ajuste..."
                className="input-clean resize-none"
              />
            </div>

            <button
              type="submit"
              disabled={createAdjMut.isPending}
              className="w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
            >
              {createAdjMut.isPending ? 'Aplicando ajuste...' : 'Aplicar Ajuste e Recalcular'}
            </button>
          </form>

          <div className="lg:col-span-7 surface-card rounded-2xl overflow-hidden">
            <div className="border-b border-slate-100 px-5 py-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Histórico de Ajustes ({adjustmentsQuery.data?.length ?? 0})
              </h2>
            </div>
            {adjustmentsQuery.isLoading ? (
              <TableSkeleton rows={5} cols={3} />
            ) : (
              <div className="divide-y divide-slate-100 max-h-[560px] overflow-y-auto">
                {(adjustmentsQuery.data ?? []).map((a) => (
                  <div
                    key={a.id}
                    className="p-4 text-xs space-y-1.5 hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {a.user_name} • {formatDateBR(a.work_date)} ({PUNCH_LABELS[a.entry_type]})
                      </span>
                      <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-600/15">
                        {a.action}
                      </span>
                    </div>
                    {a.adjusted_time_local && (
                      <p className="font-mono text-slate-700">
                        Horário efetivo: <strong>{formatTimeShort(a.adjusted_time_local)}</strong>
                      </p>
                    )}
                    <p className="text-slate-600 leading-relaxed">{a.reason}</p>
                    <p className="text-[11px] text-slate-400">
                      Aprovado por {a.approved_by_name} em{' '}
                      {new Date(a.created_at).toLocaleString('pt-BR')}
                    </p>
                  </div>
                ))}
                {(adjustmentsQuery.data?.length ?? 0) === 0 && (
                  <div className="p-12 text-center text-xs text-slate-500">
                    Nenhum ajuste manual registrado até o momento.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ABA 2: FERIADOS & ABONOS */}
      {tab === 'hr' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 animate-fade-in">
          <div className="lg:col-span-5 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createHolidayMut.mutate();
              }}
              className="surface-card rounded-2xl p-5 space-y-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <CalendarHeart className="h-4 w-4 text-blue-600" />
                  Feriados (HE 100%)
                </h2>
                <button
                  type="button"
                  onClick={() => seedBrazilMut.mutate()}
                  disabled={seedBrazilMut.isPending}
                  className="inline-flex items-center gap-1 rounded-xl border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50 transition cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {seedBrazilMut.isPending ? 'Importando...' : `Feriados BR (${currentYear})`}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="date"
                  required
                  value={holDate}
                  onChange={(e) => setHolDate(e.target.value)}
                  className="input-clean"
                />
                <input
                  required
                  minLength={2}
                  value={holName}
                  onChange={(e) => setHolName(e.target.value)}
                  placeholder="Nome do feriado"
                  className="input-clean"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={holRecurring}
                  onChange={(e) => setHolRecurring(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                Feriado fixo anual (repete todo ano)
              </label>
              <button
                type="submit"
                disabled={createHolidayMut.isPending}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Cadastrar Feriado
              </button>
            </form>

            <div className="surface-card rounded-2xl overflow-hidden">
              <div className="border-b border-slate-100 px-5 py-3.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                Feriados Cadastrados ({holidaysQuery.data?.length ?? 0})
              </div>
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {(holidaysQuery.data ?? []).map((h) => (
                  <div
                    key={h.id}
                    className="flex items-center justify-between px-5 py-3 text-xs hover:bg-slate-50/70"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">
                        <span className="font-mono text-slate-600">{formatDateBR(h.holiday_date)}</span> —{' '}
                        {h.name}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {h.is_recurring_yearly ? 'Recorrente anual' : 'Data única'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingConfirm({
                          type: 'delete-holiday',
                          id: h.id,
                          label: `${h.name} (${formatDateBR(h.holiday_date)})`,
                        })
                      }
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {(holidaysQuery.data?.length ?? 0) === 0 && (
                  <p className="p-8 text-center text-xs text-slate-500">
                    Nenhum feriado cadastrado. Clique em <strong>Feriados BR</strong> acima para preencher automaticamente.
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createAbsenceMut.mutate();
              }}
              className="surface-card rounded-2xl p-5 space-y-3.5"
            >
              <h2 className="text-sm font-semibold text-slate-900">
                Lançar Abono, Atestado Médico ou Férias
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Colaborador
                  </label>
                  <select
                    required
                    value={absUserId}
                    onChange={(e) => setAbsUserId(e.target.value)}
                    className="input-clean"
                  >
                    <option value="">Selecione...</option>
                    {employeeOptions.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.full_name} {u.employee_code ? `(${u.employee_code})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Tipo</label>
                  <select
                    value={absType}
                    onChange={(e) => setAbsType(e.target.value as AbsenceType)}
                    className="input-clean"
                  >
                    {(Object.keys(ABSENCE_LABELS) as AbsenceType[]).map((k) => (
                      <option key={k} value={k}>
                        {ABSENCE_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Data Início
                  </label>
                  <input
                    type="date"
                    required
                    value={absStart}
                    onChange={(e) => setAbsStart(e.target.value)}
                    className="input-clean"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Data Fim
                  </label>
                  <input
                    type="date"
                    required
                    value={absEnd}
                    onChange={(e) => setAbsEnd(e.target.value)}
                    className="input-clean"
                  />
                </div>
              </div>
              <textarea
                required
                minLength={5}
                rows={2}
                value={absReason}
                onChange={(e) => setAbsReason(e.target.value)}
                placeholder="Justificativa (ex.: Atestado CRM/CID, férias programadas, folga compensatória)..."
                className="input-clean resize-none"
              />
              <button
                type="submit"
                disabled={createAbsenceMut.isPending}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {createAbsenceMut.isPending ? 'Registrando...' : 'Abonar Período e Recalcular'}
              </button>
            </form>

            <div className="surface-card rounded-2xl overflow-hidden">
              <div className="border-b border-slate-100 px-5 py-3.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                Abonos & Afastamentos ({absencesQuery.data?.length ?? 0})
              </div>
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {(absencesQuery.data ?? []).map((ab) => (
                  <div
                    key={ab.id}
                    className="flex items-start justify-between gap-2 px-5 py-3.5 text-xs hover:bg-slate-50/70"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">
                          {ab.user_name} • {formatDateBR(ab.start_date)} até{' '}
                          {formatDateBR(ab.end_date)}
                        </span>
                        <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700 ring-1 ring-blue-600/15">
                          {ABSENCE_LABELS[ab.absence_type] || ab.absence_type}
                        </span>
                      </div>
                      <p className="text-slate-600">{ab.reason}</p>
                      <p className="text-[11px] text-slate-400">
                        Aprovado por {ab.approved_by_name}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingConfirm({
                          type: 'delete-absence',
                          id: ab.id,
                          label: `${ab.user_name} (${formatDateBR(ab.start_date)}–${formatDateBR(ab.end_date)})`,
                        })
                      }
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {(absencesQuery.data?.length ?? 0) === 0 && (
                  <p className="p-8 text-center text-xs text-slate-500">
                    Nenhum abono, atestado ou férias registrado.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ABA 3: FECHAMENTO MENSAL */}
      {tab === 'locks' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 animate-fade-in">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPendingConfirm({ type: 'lock-period', year: lockYear, month: lockMonth });
            }}
            className="lg:col-span-5 surface-card rounded-2xl p-6 space-y-4 h-fit"
          >
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                <Lock className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Fechar Competência Mensal</h2>
                <p className="text-xs text-slate-500">Protege a folha enviada à contabilidade</p>
              </div>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              Ao fechar um mês, o sistema consolida os cálculos e bloqueia novos ajustes, abonos ou edições de feriados naquela competência.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Mês</label>
                <select
                  value={lockMonth}
                  onChange={(e) => setLockMonth(Number(e.target.value))}
                  className="input-clean"
                >
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                    <option key={m} value={m}>
                      {String(m).padStart(2, '0')}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Ano</label>
                <input
                  type="number"
                  min={2020}
                  max={2100}
                  value={lockYear}
                  onChange={(e) => setLockYear(Number(e.target.value))}
                  className="input-clean font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Observação (opcional)
              </label>
              <input
                value={lockNotes}
                onChange={(e) => setLockNotes(e.target.value)}
                placeholder="Ex.: Folha enviada à contabilidade"
                className="input-clean"
              />
            </div>
            <button
              type="submit"
              disabled={lockPeriodMut.isPending}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-600 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-amber-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
            >
              <Lock className="h-4 w-4" />
              Fechar e Travar Competência
            </button>
          </form>

          <div className="lg:col-span-7 surface-card rounded-2xl overflow-hidden">
            <div className="border-b border-slate-100 px-5 py-4 text-sm font-semibold text-slate-900">
              Competências Fechadas ({locksQuery.data?.length ?? 0})
            </div>
            <div className="divide-y divide-slate-100">
              {(locksQuery.data ?? []).map((lk) => (
                <div
                  key={lk.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-xs hover:bg-slate-50/70"
                >
                  <div className="space-y-0.5">
                    <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-amber-800 ring-1 ring-amber-400/30 font-mono">
                        <Lock className="h-3 w-3 text-amber-600" />
                        {String(lk.month).padStart(2, '0')}/{lk.year}
                      </span>
                    </p>
                    {lk.notes && <p className="text-slate-600">{lk.notes}</p>}
                    <p className="text-[11px] text-slate-400">
                      Fechada por {lk.locked_by_name} em{' '}
                      {new Date(lk.locked_at).toLocaleString('pt-BR')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingConfirm({ type: 'unlock-period', year: lk.year, month: lk.month })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition cursor-pointer"
                  >
                    <LockOpen className="h-3.5 w-3.5" />
                    Reabrir
                  </button>
                </div>
              ))}
              {(locksQuery.data?.length ?? 0) === 0 && (
                <p className="p-10 text-center text-xs text-slate-500">
                  Nenhuma competência fechada ainda. Todas as competências estão abertas para edição.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ABA 4: EXPORTACAO & INTEGRIDADE */}
      {tab === 'exports' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 animate-fade-in">
          <div className="lg:col-span-7 surface-card rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Exportar Relatório Completo
                </h2>
                <p className="text-xs text-slate-500">
                  Inclui batidas, adicional noturno, banco de horas, ajustes e valores.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setExpStart(firstOfMonth);
                    setExpEnd(today);
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Mês Atual
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const d = new Date();
                    d.setDate(d.getDate() - 29);
                    setExpStart(d.toISOString().slice(0, 10));
                    setExpEnd(today);
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Últimos 30 dias
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Início</label>
                <input
                  type="date"
                  value={expStart}
                  onChange={(e) => setExpStart(e.target.value)}
                  className="input-clean"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Fim</label>
                <input
                  type="date"
                  value={expEnd}
                  onChange={(e) => setExpEnd(e.target.value)}
                  className="input-clean"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Colaborador
                </label>
                <select
                  value={expUserId}
                  onChange={(e) => setExpUserId(e.target.value)}
                  className="input-clean"
                >
                  <option value="">Todos da organização</option>
                  {employeeOptions.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                disabled={exporting !== null}
                onClick={() => void handleDownload('csv')}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
              >
                <FileSpreadsheet className="h-4 w-4" />
                {exporting === 'csv' ? 'Gerando CSV...' : 'Baixar CSV (Excel)'}
              </button>
              <button
                type="button"
                disabled={exporting !== null}
                onClick={() => void handleDownload('pdf')}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
              >
                <FileText className="h-4 w-4" />
                {exporting === 'pdf' ? 'Gerando PDF...' : 'Baixar Espelho PDF'}
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 surface-card rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Auditoria Criptográfica (SHA-256)
                </h2>
                <p className="text-xs text-slate-500">Validação completa da cadeia NSR</p>
              </div>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Recalcula todos os hashes encadeados da tabela imutável{' '}
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">
                time_entries
              </code>{' '}
              para comprovar que nenhum registro foi adulterado.
            </p>
            <button
              type="button"
              onClick={() => integrityMut.mutate()}
              disabled={integrityMut.isPending}
              className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
            >
              {integrityMut.isPending ? 'Verificando cadeia...' : 'Verificar Integridade Agora'}
            </button>

            {integrityMut.data && (
              <div
                className={`rounded-xl border p-4 text-xs space-y-1 animate-fade-up ${
                  integrityMut.data.is_valid
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
                }`}
              >
                <div className="flex items-center gap-1.5 font-bold">
                  <CheckCircle2 className="h-4 w-4" />
                  {integrityMut.data.is_valid ? 'Cadeia 100% Íntegra' : 'Violação Detectada!'}
                </div>
                <p>Total verificado: {integrityMut.data.total_entries} registros</p>
                <p className="opacity-90">{integrityMut.data.details}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ABA 5: TRILHA DE AUDITORIA */}
      {tab === 'audit' && (
        <div className="surface-card rounded-2xl overflow-hidden animate-fade-in">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">
              Trilha de Auditoria ({auditQuery.data?.length ?? 0})
            </h2>
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                placeholder="Filtrar ação (ADJUSTED, PAYROLL, HOLIDAY)..."
                className="input-clean pl-8 py-1.5 text-xs"
              />
            </div>
          </div>
          {auditQuery.isLoading ? (
            <TableSkeleton rows={6} cols={5} />
          ) : (
            <div className="overflow-x-auto max-h-[560px]">
              <table className="min-w-full divide-y divide-slate-100 text-xs">
                <thead className="bg-slate-50/80 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Data/Hora</th>
                    <th className="px-4 py-3">Ação</th>
                    <th className="px-4 py-3">Entidade</th>
                    <th className="px-4 py-3">IP</th>
                    <th className="px-4 py-3">Detalhes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {(auditQuery.data ?? []).map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 whitespace-nowrap font-mono text-slate-600 tabular-nums">
                        {new Date(log.created_at).toLocaleString('pt-BR')}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{log.action}</td>
                      <td className="px-4 py-2.5 text-slate-600">{log.entity_type}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-500">
                        {log.ip_address || '—'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 max-w-md truncate">
                        {log.new_values ? JSON.stringify(log.new_values) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ConfirmDialog centralizado */}
      <ConfirmDialog
        open={Boolean(pendingConfirm)}
        title={
          pendingConfirm?.type === 'delete-holiday'
            ? 'Remover feriado?'
            : pendingConfirm?.type === 'delete-absence'
              ? 'Remover abono?'
              : pendingConfirm?.type === 'lock-period'
                ? `Fechar competência ${String(pendingConfirm.month).padStart(2, '0')}/${pendingConfirm.year}?`
                : pendingConfirm?.type === 'unlock-period'
                  ? `Reabrir competência ${String(pendingConfirm.month).padStart(2, '0')}/${pendingConfirm.year}?`
                  : ''
        }
        description={
          pendingConfirm?.type === 'delete-holiday'
            ? `O feriado "${pendingConfirm.label}" será excluído e os cálculos do dia serão recalculados.`
            : pendingConfirm?.type === 'delete-absence'
              ? `O abono de ${pendingConfirm.label} será removido e os dias voltarão ao cálculo normal.`
              : pendingConfirm?.type === 'lock-period'
                ? 'Todos os cálculos do mês serão consolidados e edições retroativas ficarão bloqueadas até reabertura.'
                : 'A competência voltará a aceitar ajustes manuais, abonos e edições de feriados.'
        }
        confirmLabel={
          pendingConfirm?.type === 'lock-period'
            ? 'Fechar Competência'
            : pendingConfirm?.type === 'unlock-period'
              ? 'Reabrir'
              : 'Remover'
        }
        tone={
          pendingConfirm?.type === 'lock-period' || pendingConfirm?.type === 'unlock-period'
            ? 'warning'
            : 'danger'
        }
        busy={confirmBusy}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          if (!pendingConfirm) return;
          if (pendingConfirm.type === 'delete-holiday') {
            deleteHolidayMut.mutate(pendingConfirm.id);
          } else if (pendingConfirm.type === 'delete-absence') {
            deleteAbsenceMut.mutate(pendingConfirm.id);
          } else if (pendingConfirm.type === 'lock-period') {
            lockPeriodMut.mutate({ year: pendingConfirm.year, month: pendingConfirm.month });
          } else if (pendingConfirm.type === 'unlock-period') {
            unlockPeriodMut.mutate({ year: pendingConfirm.year, month: pendingConfirm.month });
          }
        }}
      />
    </div>
  );
}
