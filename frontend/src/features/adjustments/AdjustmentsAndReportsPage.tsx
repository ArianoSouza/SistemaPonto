import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { AdjustmentAction, PunchType } from '../../api/types';
import { formatDateBR, formatTimeShort, PUNCH_LABELS } from '../../utils/format';

type TabKey = 'adjustments' | 'exports' | 'audit';

export function AdjustmentsAndReportsPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<TabKey>('adjustments');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Form ajuste
  const today = new Date().toISOString().slice(0, 10);
  const firstOfMonth = `${today.slice(0, 8)}01`;

  const [adjUserId, setAdjUserId] = useState('');
  const [adjDate, setAdjDate] = useState(today);
  const [adjType, setAdjType] = useState<PunchType>('SAIDA');
  const [adjAction, setAdjAction] = useState<AdjustmentAction>('ADD_MISSING');
  const [adjOriginalId, setAdjOriginalId] = useState('');
  const [adjTimeLocal, setAdjTimeLocal] = useState('17:00');
  const [adjReason, setAdjReason] = useState('');

  // Exportacao
  const [expStart, setExpStart] = useState(firstOfMonth);
  const [expEnd, setExpEnd] = useState(today);
  const [expUserId, setExpUserId] = useState('');
  const [exporting, setExporting] = useState(false);

  // Auditoria
  const [auditFilter, setAuditFilter] = useState('');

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
  const auditQuery = useQuery({
    queryKey: ['org-audit-logs', auditFilter],
    queryFn: () => api.listAuditLogs({ action: auditFilter || undefined, limit: 150 }),
    enabled: tab === 'audit',
  });

  const integrityMut = useMutation({
    mutationFn: api.checkChainIntegrity,
  });

  const createAdjMut = useMutation({
    mutationFn: () =>
      api.createAdjustment({
        user_id: adjUserId,
        work_date: adjDate,
        entry_type: adjType,
        action: adjAction,
        original_entry_id: adjAction !== 'ADD_MISSING' ? adjOriginalId || undefined : undefined,
        adjusted_time_local:
          adjAction !== 'DISREGARD' ? `${adjTimeLocal}:00` : undefined,
        reason: adjReason,
      }),
    onSuccess: () => {
      setErr(null);
      setMsg('Ajuste auditado salvo e resumo diário recalculado automaticamente!');
      setAdjReason('');
      setAdjOriginalId('');
      queryClient.invalidateQueries({ queryKey: ['org-adjustments'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      queryClient.invalidateQueries({ queryKey: ['org-audit-logs'] });
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Erro ao salvar ajuste.'),
  });

  const handleCreateAdj = (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErr(null);
    createAdjMut.mutate();
  };

  const handleDownload = async (format: 'csv' | 'pdf') => {
    setErr(null);
    setExporting(true);
    try {
      await api.downloadTimesheet(format, {
        start_date: expStart,
        end_date: expEnd,
        user_id: expUserId || undefined,
      });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Erro ao exportar relatório.');
    } finally {
      setExporting(false);
    }
  };

  const employeeOptions = (usersQuery.data ?? []).filter((u) => u.role !== 'TOTEM');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Ajustes Auditados, Relatórios & Auditoria
        </h1>
        <p className="text-sm text-slate-500">
          Correções sem sobrescrever batidas originais, exportação oficial CSV/PDF e verificação SHA-256.
        </p>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { id: 'adjustments' as const, label: 'Ajustes Manuais', icon: Wrench },
          { id: 'exports' as const, label: 'Exportar CSV / PDF & Integridade', icon: Download },
          { id: 'audit' as const, label: 'Trilha de Auditoria', icon: History },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition cursor-pointer ${
              tab === id
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      {msg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {err}
        </div>
      )}

      {/* ABA 1: AJUSTES AUDITADOS */}
      {tab === 'adjustments' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form
            onSubmit={handleCreateAdj}
            className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3.5 h-fit"
          >
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <ClipboardCheck className="h-4 w-4 text-indigo-600" />
              Registrar Ajuste Auditado
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Colaborador</label>
              <select
                required
                value={adjUserId}
                onChange={(e) => setAdjUserId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Selecione...</option>
                {employeeOptions.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} {u.employee_code ? `(${u.employee_code})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Data</label>
                <input
                  type="date"
                  required
                  value={adjDate}
                  onChange={(e) => setAdjDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Ação</label>
                <select
                  value={adjAction}
                  onChange={(e) => setAdjAction(e.target.value as AdjustmentAction)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="ADD_MISSING">Incluir batida esquecida</option>
                  <option value="OVERRIDE_TIME">Corrigir horário</option>
                  <option value="DISREGARD">Desconsiderar batida</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Marcação</label>
                <select
                  value={adjType}
                  onChange={(e) => setAdjType(e.target.value as PunchType)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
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
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Horário (Brasília)
                  </label>
                  <input
                    type="time"
                    required
                    value={adjTimeLocal}
                    onChange={(e) => setAdjTimeLocal(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
              )}
            </div>

            {adjAction !== 'ADD_MISSING' && (
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Batida original a referenciar
                </label>
                <select
                  required
                  value={adjOriginalId}
                  onChange={(e) => setAdjOriginalId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Selecione a batida original...</option>
                  {(dayPunchesQuery.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      NSR #{p.nsr} — {PUNCH_LABELS[p.entry_type]} ({formatTimeShort(p.recorded_at_local)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Justificativa obrigatória (auditada)
              </label>
              <textarea
                required
                minLength={5}
                rows={3}
                value={adjReason}
                onChange={(e) => setAdjReason(e.target.value)}
                placeholder="Descreva o motivo do ajuste ou abono..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={createAdjMut.isPending}
              className="w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {createAdjMut.isPending ? 'Aplicando...' : 'Aplicar Ajuste e Recalcular'}
            </button>
          </form>

          <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
            <div className="border-b border-slate-100 px-5 py-3.5 text-sm font-bold text-slate-900">
              Histórico de Ajustes ({adjustmentsQuery.data?.length ?? 0})
            </div>
            <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
              {(adjustmentsQuery.data ?? []).map((a) => (
                <div key={a.id} className="p-4 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">
                      {a.user_name} • {formatDateBR(a.work_date)} ({PUNCH_LABELS[a.entry_type]})
                    </span>
                    <span className="rounded bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700">
                      {a.action}
                    </span>
                  </div>
                  {a.adjusted_time_local && (
                    <p className="font-mono text-slate-700">
                      Horário efetivo: {formatTimeShort(a.adjusted_time_local)}
                    </p>
                  )}
                  <p className="text-slate-600">Motivo: {a.reason}</p>
                  <p className="text-[11px] text-slate-400">
                    Aprovado por {a.approved_by_name} em {new Date(a.created_at).toLocaleString('pt-BR')}
                  </p>
                </div>
              ))}
              {adjustmentsQuery.data?.length === 0 && (
                <div className="p-8 text-center text-xs text-slate-500">
                  Nenhum ajuste manual registrado até o momento.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ABA 2: EXPORTACAO CSV / PDF & INTEGRIDADE */}
      {tab === 'exports' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-900">
              Exportar Espelho de Ponto, Banco de Horas e Previsão Financeira
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Início</label>
                <input
                  type="date"
                  value={expStart}
                  onChange={(e) => setExpStart(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Fim</label>
                <input
                  type="date"
                  value={expEnd}
                  onChange={(e) => setExpEnd(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Colaborador
                </label>
                <select
                  value={expUserId}
                  onChange={(e) => setExpUserId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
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

            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                disabled={exporting}
                onClick={() => handleDownload('csv')}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                <FileSpreadsheet className="h-4 w-4" />
                Baixar CSV (Excel)
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => handleDownload('pdf')}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                <FileText className="h-4 w-4" />
                Baixar Espelho PDF
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <ShieldCheck className="h-5 w-5 text-indigo-600" />
              Auditoria Criptográfica (SHA-256 + NSR)
            </div>
            <p className="text-xs text-slate-600">
              Recalcula todos os hashes encadeados da tabela imutável <code>time_entries</code> para
              comprovar que nenhum registro foi adulterado diretamente no banco de dados.
            </p>
            <button
              type="button"
              onClick={() => integrityMut.mutate()}
              disabled={integrityMut.isPending}
              className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
            >
              {integrityMut.isPending ? 'Verificando cadeia...' : 'Verificar Integridade Agora'}
            </button>

            {integrityMut.data && (
              <div
                className={`rounded-xl border p-3.5 text-xs space-y-1 ${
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
                <p>{integrityMut.data.details}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ABA 3: TRILHA DE AUDITORIA */}
      {tab === 'audit' && (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
            <span className="text-sm font-bold text-slate-900">
              Logs de Auditoria ({auditQuery.data?.length ?? 0})
            </span>
            <input
              value={auditFilter}
              onChange={(e) => setAuditFilter(e.target.value)}
              placeholder="Filtrar ação (ex.: ADJUSTED, PIN, LOGIN)..."
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs w-64"
            />
          </div>
          <div className="overflow-x-auto max-h-[540px]">
            <table className="min-w-full divide-y divide-slate-100 text-xs">
              <thead className="bg-slate-50 text-left font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Data/Hora</th>
                  <th className="px-4 py-2.5">Ação</th>
                  <th className="px-4 py-2.5">Entidade</th>
                  <th className="px-4 py-2.5">IP</th>
                  <th className="px-4 py-2.5">Detalhes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(auditQuery.data ?? []).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2 whitespace-nowrap font-mono text-slate-600">
                      {new Date(log.created_at).toLocaleString('pt-BR')}
                    </td>
                    <td className="px-4 py-2 font-semibold text-slate-900">{log.action}</td>
                    <td className="px-4 py-2 text-slate-600">{log.entity_type}</td>
                    <td className="px-4 py-2 font-mono text-slate-500">{log.ip_address || '—'}</td>
                    <td className="px-4 py-2 font-mono text-[11px] text-slate-600 max-w-md truncate">
                      {log.new_values ? JSON.stringify(log.new_values) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
