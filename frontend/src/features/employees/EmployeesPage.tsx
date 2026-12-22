import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Copy, LocateFixed, MapPin, Pencil, Plus, Save, Settings, Shield, UserPlus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { SalaryType, UserItem, WorkSchedule, WorkScheduleDay } from '../../api/types';

const DAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

interface EditableDay {
  day_of_week: number;
  is_workday: boolean;
  expected_entry: string;
  expected_break_start: string;
  expected_break_end: string;
  expected_exit: string;
}

function defaultWeekDays(): EditableDay[] {
  return Array.from({ length: 7 }, (_, dow) =>
    dow === 0 || dow === 6
      ? {
          day_of_week: dow,
          is_workday: false,
          expected_entry: '',
          expected_break_start: '',
          expected_break_end: '',
          expected_exit: '',
        }
      : {
          day_of_week: dow,
          is_workday: true,
          expected_entry: '08:00',
          expected_break_start: '12:00',
          expected_break_end: '13:00',
          expected_exit: '17:00',
        }
  );
}

function toHHMM(value: string | null | undefined): string {
  if (!value) return '';
  return value.slice(0, 5);
}

function toTimePayload(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length === 5 ? `${trimmed}:00` : trimmed;
}

function calcDayMinutesLabel(day: EditableDay): string {
  if (!day.is_workday || !day.expected_entry || !day.expected_exit) return 'Folga';
  const parse = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  const entry = parse(day.expected_entry);
  let exit = parse(day.expected_exit);
  if (exit <= entry) exit += 24 * 60;
  let breakDur = 0;
  if (day.expected_break_start && day.expected_break_end) {
    let bs = parse(day.expected_break_start);
    let be = parse(day.expected_break_end);
    if (bs < entry) bs += 24 * 60;
    if (be <= bs) be += 24 * 60;
    breakDur = be - bs;
  }
  const net = exit - entry - breakDur;
  if (net <= 0) return 'Inválido';
  const h = Math.floor(net / 60);
  const m = net % 60;
  return `${String(h).padStart(2, '0')}h${String(m).padStart(2, '0')}`;
}

export function EmployeesPage() {
  const queryClient = useQueryClient();
  const [selectedUser, setSelectedUser] = useState<UserItem | null>(null);
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [showGeoConfig, setShowGeoConfig] = useState(false);
  const [geoLat, setGeoLat] = useState('');
  const [geoLng, setGeoLng] = useState('');
  const [geoRadius, setGeoRadius] = useState('150');
  const [geoEnforce, setGeoEnforce] = useState(false);
  const [allowPin, setAllowPin] = useState(true);
  const [formMsg, setFormMsg] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);

  // Novo colaborador
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [empCode, setEmpCode] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<'FUNCIONARIO' | 'ADM' | 'TOTEM'>('FUNCIONARIO');

  // Editor completo de jornada
  const [effectiveFrom, setEffectiveFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [salaryType, setSalaryType] = useState<SalaryType>('MONTHLY');
  const [baseSalary, setBaseSalary] = useState('2200.00');
  const [divisor, setDivisor] = useState('220');
  const [tolPunch, setTolPunch] = useState('5');
  const [tolDaily, setTolDaily] = useState('10');
  const [otWeekday, setOtWeekday] = useState('1.50');
  const [otHoliday, setOtHoliday] = useState('2.00');
  const [timeBank, setTimeBank] = useState(false);
  const [weekDays, setWeekDays] = useState<EditableDay[]>(defaultWeekDays);

  const usersQuery = useQuery({ queryKey: ['org-users'], queryFn: () => api.listUsers() });
  const orgQuery = useQuery({ queryKey: ['current-org'], queryFn: api.getCurrentOrganization });
  const schedulesQuery = useQuery({
    queryKey: ['user-schedules', selectedUser?.id],
    queryFn: () => api.listUserSchedules(selectedUser!.id),
    enabled: !!selectedUser,
  });

  const openSchedulePanel = (u: UserItem) => {
    setSelectedUser(u);
    setEditingScheduleId(null);
    setEffectiveFrom(new Date().toISOString().slice(0, 10));
    setSalaryType('MONTHLY');
    setBaseSalary('2200.00');
    setDivisor('220');
    setTolPunch('5');
    setTolDaily('10');
    setOtWeekday('1.50');
    setOtHoliday('2.00');
    setTimeBank(false);
    setWeekDays(defaultWeekDays());
    setFormErr(null);
    setFormMsg(null);
  };

  const loadScheduleIntoEditor = (sched: WorkSchedule) => {
    setEditingScheduleId(sched.id);
    setEffectiveFrom(sched.effective_from);
    setSalaryType(sched.salary_type);
    setBaseSalary(sched.base_salary_or_rate);
    setDivisor(String(sched.monthly_hours_divisor));
    setTolPunch(String(sched.tolerance_minutes_per_punch));
    setTolDaily(String(sched.tolerance_minutes_daily));
    setOtWeekday(sched.overtime_multiplier_weekday);
    setOtHoliday(sched.overtime_multiplier_holiday);
    setTimeBank(sched.time_bank_enabled);

    const byDow = new Map(sched.days.map((d) => [d.day_of_week, d]));
    setWeekDays(
      Array.from({ length: 7 }, (_, dow) => {
        const existing = byDow.get(dow);
        if (!existing || !existing.is_workday) {
          return {
            day_of_week: dow,
            is_workday: false,
            expected_entry: '',
            expected_break_start: '',
            expected_break_end: '',
            expected_exit: '',
          };
        }
        return {
          day_of_week: dow,
          is_workday: true,
          expected_entry: toHHMM(existing.expected_entry),
          expected_break_start: toHHMM(existing.expected_break_start),
          expected_break_end: toHHMM(existing.expected_break_end),
          expected_exit: toHHMM(existing.expected_exit),
        };
      })
    );
  };

  const updateDay = (dow: number, patch: Partial<EditableDay>) => {
    setWeekDays((prev) =>
      prev.map((d) => {
        if (d.day_of_week !== dow) return d;
        const next = { ...d, ...patch };
        if (patch.is_workday === true && !next.expected_entry) {
          next.expected_entry = '08:00';
          next.expected_break_start = '12:00';
          next.expected_break_end = '13:00';
          next.expected_exit = '17:00';
        }
        return next;
      })
    );
  };

  const copyMondayToWeekdays = () => {
    const mon = weekDays.find((d) => d.day_of_week === 1);
    if (!mon) return;
    setWeekDays((prev) =>
      prev.map((d) =>
        d.day_of_week >= 1 && d.day_of_week <= 5
          ? {
              ...d,
              is_workday: mon.is_workday,
              expected_entry: mon.expected_entry,
              expected_break_start: mon.expected_break_start,
              expected_break_end: mon.expected_break_end,
              expected_exit: mon.expected_exit,
            }
          : d
      )
    );
  };

  const buildDaysPayload = (): WorkScheduleDay[] =>
    weekDays.map((d) => ({
      day_of_week: d.day_of_week,
      is_workday: d.is_workday,
      expected_entry: d.is_workday ? toTimePayload(d.expected_entry) : null,
      expected_break_start: d.is_workday ? toTimePayload(d.expected_break_start) : null,
      expected_break_end: d.is_workday ? toTimePayload(d.expected_break_end) : null,
      expected_exit: d.is_workday ? toTimePayload(d.expected_exit) : null,
    }));

  const createUserMut = useMutation({
    mutationFn: () =>
      api.createUser({
        full_name: fullName,
        email,
        employee_code: empCode || undefined,
        password,
        pin: pin || undefined,
        role,
      }),
    onSuccess: () => {
      setFullName('');
      setEmail('');
      setEmpCode('');
      setPassword('');
      setPin('');
      setFormErr(null);
      setFormMsg('Colaborador cadastrado com sucesso!');
      queryClient.invalidateQueries({ queryKey: ['org-users'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (err) => setFormErr(err instanceof ApiError ? err.message : 'Erro ao criar usuário.'),
  });

  const toggleActiveMut = useMutation({
    mutationFn: (u: UserItem) => api.updateUser(u.id, { is_active: !u.is_active }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['org-users'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
  });

  const saveScheduleMut = useMutation({
    mutationFn: (mode: 'create' | 'update') => {
      if (!selectedUser) throw new Error('Selecione um colaborador');
      const common = {
        tolerance_minutes_per_punch: Number(tolPunch) || 5,
        tolerance_minutes_daily: Number(tolDaily) || 10,
        salary_type: salaryType,
        base_salary_or_rate: baseSalary,
        monthly_hours_divisor: Number(divisor) || 220,
        overtime_multiplier_weekday: otWeekday,
        overtime_multiplier_holiday: otHoliday,
        time_bank_enabled: timeBank,
        days: buildDaysPayload(),
      };
      if (mode === 'update' && editingScheduleId) {
        return api.updateSchedule(editingScheduleId, common);
      }
      return api.createUserSchedule(selectedUser.id, {
        effective_from: effectiveFrom,
        ...common,
      });
    },
    onSuccess: (_, mode) => {
      setFormErr(null);
      setFormMsg(
        mode === 'update'
          ? 'Jornada atualizada com sucesso!'
          : 'Nova versão da jornada salva com sucesso!'
      );
      queryClient.invalidateQueries({ queryKey: ['user-schedules', selectedUser?.id] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (err) => setFormErr(err instanceof ApiError ? err.message : 'Erro ao salvar jornada.'),
  });

  const saveGeoMut = useMutation({
    mutationFn: () =>
      api.updateCurrentOrganization({
        geofence_lat: geoLat.trim() ? geoLat.trim() : null,
        geofence_lng: geoLng.trim() ? geoLng.trim() : null,
        geofence_radius_meters: geoLat.trim() && geoLng.trim() ? Number(geoRadius) || 150 : null,
        geofence_enforce: geoEnforce,
        allow_pin_fallback: allowPin,
      }),
    onSuccess: () => {
      setFormErr(null);
      setFormMsg('Configurações de Geofence e PIN da organização atualizadas!');
      setShowGeoConfig(false);
      queryClient.invalidateQueries({ queryKey: ['current-org'] });
    },
    onError: (err) => setFormErr(err instanceof ApiError ? err.message : 'Erro ao salvar geofence.'),
  });

  const openGeoConfig = () => {
    if (orgQuery.data) {
      setGeoLat(orgQuery.data.geofence_lat ?? '');
      setGeoLng(orgQuery.data.geofence_lng ?? '');
      setGeoRadius(String(orgQuery.data.geofence_radius_meters ?? 150));
      setGeoEnforce(orgQuery.data.geofence_enforce);
      setAllowPin(orgQuery.data.allow_pin_fallback);
    }
    setShowGeoConfig((v) => !v);
  };

  const fillCurrentGps = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition((pos) => {
      setGeoLat(pos.coords.latitude.toFixed(7));
      setGeoLng(pos.coords.longitude.toFixed(7));
    });
  };

  const handleCreateUser = (e: FormEvent) => {
    e.preventDefault();
    setFormMsg(null);
    setFormErr(null);
    createUserMut.mutate();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Colaboradores & Jornadas
          </h1>
          <p className="text-sm text-slate-500">
            {orgQuery.data?.name} • Geofence:{' '}
            {orgQuery.data?.geofence_radius_meters
              ? `${orgQuery.data.geofence_radius_meters}m (${orgQuery.data.geofence_enforce ? 'Bloqueio' : 'Alerta'})`
              : 'Não configurado'}
          </p>
        </div>
        {orgQuery.data && (
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700">
              <MapPin className="h-3.5 w-3.5 text-indigo-600" />
              PIN Fallback: {orgQuery.data.allow_pin_fallback ? 'Ativo' : 'Desativado'}
            </span>
            <button
              type="button"
              onClick={openGeoConfig}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <Settings className="h-3.5 w-3.5" />
              Configurar Geofence
            </button>
          </div>
        )}
      </div>

      {showGeoConfig && (
        <div className="rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">
              Geofence (Cerca Virtual) & Políticas da Organização
            </h2>
            <button
              type="button"
              onClick={fillCurrentGps}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
            >
              <LocateFixed className="h-3.5 w-3.5" />
              Usar GPS daqui
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              value={geoLat}
              onChange={(e) => setGeoLat(e.target.value)}
              placeholder="Latitude (ex: -23.5505200)"
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
            />
            <input
              value={geoLng}
              onChange={(e) => setGeoLng(e.target.value)}
              placeholder="Longitude (ex: -46.6333080)"
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
            />
            <input
              type="number"
              min={10}
              max={50000}
              value={geoRadius}
              onChange={(e) => setGeoRadius(e.target.value)}
              placeholder="Raio em metros (ex: 150)"
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
            />
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={geoEnforce}
                onChange={(e) => setGeoEnforce(e.target.checked)}
              />
              Bloquear batida fora do raio (desmarcado = apenas alerta no dashboard)
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={allowPin}
                onChange={(e) => setAllowPin(e.target.checked)}
              />
              Permitir batida por PIN
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => saveGeoMut.mutate()}
              disabled={saveGeoMut.isPending}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
            >
              Salvar Configurações
            </button>
            <button
              type="button"
              onClick={() => setShowGeoConfig(false)}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-600 cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {formMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {formMsg}
        </div>
      )}
      {formErr && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {formErr}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Formulario novo colaborador */}
        <form
          onSubmit={handleCreateUser}
          className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3.5 h-fit"
        >
          <div className="flex items-center gap-2 font-bold text-slate-900">
            <UserPlus className="h-4 w-4 text-indigo-600" />
            Novo Colaborador / Totem
          </div>
          <input
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Nome completo (ou nome do Totem)"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            required
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="E-mail corporativo"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              value={empCode}
              onChange={(e) => setEmpCode(e.target.value)}
              placeholder="Matrícula (ex: F001)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              value={pin}
              maxLength={6}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="PIN (6 dígitos)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </div>
          <input
            required
            type="password"
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Senha inicial (mín. 8 caracteres)"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as 'FUNCIONARIO' | 'ADM' | 'TOTEM')}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="FUNCIONARIO">Colaborador (FUNCIONARIO)</option>
            <option value="ADM">Administrador (ADM)</option>
            <option value="TOTEM">Dispositivo Totem / Quiosque (TOTEM)</option>
          </select>
          <button
            type="submit"
            disabled={createUserMut.isPending}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Cadastrar
          </button>
        </form>

        {/* Lista de colaboradores + editor completo de jornada */}
        <div className="lg:col-span-8 space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
            <div className="border-b border-slate-100 px-5 py-3.5 font-bold text-sm text-slate-900">
              Equipe da Organização ({usersQuery.data?.length ?? 0})
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Nome / Matrícula</th>
                    <th className="px-3 py-2.5">Perfil</th>
                    <th className="px-3 py-2.5">PIN</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(usersQuery.data ?? []).map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <p className="font-semibold text-slate-900">{u.full_name}</p>
                        <p className="text-xs text-slate-500">
                          {u.employee_code ? `${u.employee_code} • ` : ''}
                          {u.email}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                          <Shield className="h-3 w-3" />
                          {u.role}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        {u.has_pin ? (
                          <span className="text-emerald-700 font-semibold">Configurado</span>
                        ) : (
                          <span className="text-slate-400">Sem PIN</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <span
                          className={`rounded-full px-2 py-0.5 font-semibold ${
                            u.is_active
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {u.is_active ? 'Ativo' : 'Inativo'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                        {u.role !== 'TOTEM' && (
                          <button
                            onClick={() => openSchedulePanel(u)}
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                          >
                            <CalendarClock className="h-3.5 w-3.5" />
                            Jornada
                          </button>
                        )}
                        <button
                          onClick={() => toggleActiveMut.mutate(u)}
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                        >
                          {u.is_active ? 'Desativar' : 'Ativar'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {selectedUser && (
            <div className="rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-bold text-slate-900">
                    Jornada Individual — {selectedUser.full_name}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {editingScheduleId
                      ? 'Editando versão existente (ou salve como nova vigência abaixo)'
                      : 'Configure os horários por dia da semana, tolerância CLT e valores financeiros.'}
                  </p>
                </div>
                <button
                  onClick={() => setSelectedUser(null)}
                  className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Fechar
                </button>
              </div>

              {/* Parametros financeiros & tolerancias */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Vigência início
                  </label>
                  <input
                    type="date"
                    value={effectiveFrom}
                    onChange={(e) => setEffectiveFrom(e.target.value)}
                    disabled={!!editingScheduleId}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Regime</label>
                  <select
                    value={salaryType}
                    onChange={(e) => setSalaryType(e.target.value as SalaryType)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  >
                    <option value="MONTHLY">Mensal</option>
                    <option value="HOURLY">Por Hora</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Valor Base (R$)
                  </label>
                  <input
                    value={baseSalary}
                    onChange={(e) => setBaseSalary(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Divisor (h/mês)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={744}
                    value={divisor}
                    onChange={(e) => setDivisor(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Toler. p/ Batida (min)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={tolPunch}
                    onChange={(e) => setTolPunch(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Toler. Diária (min)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={tolDaily}
                    onChange={(e) => setTolDaily(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Mult. Extra Útil
                  </label>
                  <input
                    value={otWeekday}
                    onChange={(e) => setOtWeekday(e.target.value)}
                    placeholder="1.50"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Mult. Dom/Feriado
                  </label>
                  <input
                    value={otHoliday}
                    onChange={(e) => setOtHoliday(e.target.value)}
                    placeholder="2.00"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={timeBank}
                  onChange={(e) => setTimeBank(e.target.checked)}
                />
                Habilitar Banco de Horas (excedente vai para saldo de horas em vez de pagamento direto)
              </label>

              {/* Grade semanal editavel */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    Grade Semanal (Horários por Dia)
                  </p>
                  <button
                    type="button"
                    onClick={copyMondayToWeekdays}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200 cursor-pointer"
                  >
                    <Copy className="h-3 w-3" />
                    Copiar Segunda para Seg–Sex
                  </button>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="min-w-full divide-y divide-slate-100 text-xs">
                    <thead className="bg-slate-50 text-left font-semibold text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Dia</th>
                        <th className="px-2 py-2 text-center">Trabalha?</th>
                        <th className="px-2 py-2">Entrada</th>
                        <th className="px-2 py-2">Saída Int.</th>
                        <th className="px-2 py-2">Retorno Int.</th>
                        <th className="px-2 py-2">Saída</th>
                        <th className="px-3 py-2 text-right">Carga</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {weekDays.map((day) => (
                        <tr key={day.day_of_week} className={day.is_workday ? '' : 'bg-slate-50/70'}>
                          <td className="px-3 py-2 font-semibold text-slate-800">
                            {DAY_NAMES[day.day_of_week]}
                          </td>
                          <td className="px-2 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={day.is_workday}
                              onChange={(e) =>
                                updateDay(day.day_of_week, { is_workday: e.target.checked })
                              }
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="time"
                              disabled={!day.is_workday}
                              value={day.expected_entry}
                              onChange={(e) =>
                                updateDay(day.day_of_week, { expected_entry: e.target.value })
                              }
                              className="rounded border border-slate-300 px-1.5 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="time"
                              disabled={!day.is_workday}
                              value={day.expected_break_start}
                              onChange={(e) =>
                                updateDay(day.day_of_week, {
                                  expected_break_start: e.target.value,
                                })
                              }
                              className="rounded border border-slate-300 px-1.5 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="time"
                              disabled={!day.is_workday}
                              value={day.expected_break_end}
                              onChange={(e) =>
                                updateDay(day.day_of_week, {
                                  expected_break_end: e.target.value,
                                })
                              }
                              className="rounded border border-slate-300 px-1.5 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="time"
                              disabled={!day.is_workday}
                              value={day.expected_exit}
                              onChange={(e) =>
                                updateDay(day.day_of_week, { expected_exit: e.target.value })
                              }
                              className="rounded border border-slate-300 px-1.5 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
                            />
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold text-slate-700">
                            {calcDayMinutesLabel(day)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-[11px] text-slate-400">
                  Dica: deixe Saída/Retorno de intervalo em branco para jornadas corridas sem intervalo; turnos noturnos (ex.: 22:00 às 06:00) são calculados automaticamente.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {editingScheduleId ? (
                  <>
                    <button
                      type="button"
                      onClick={() => saveScheduleMut.mutate('update')}
                      disabled={saveScheduleMut.isPending}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Atualizar Esta Versão
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingScheduleId(null)}
                      className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      Criar Nova Vigência em vez de Editar
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => saveScheduleMut.mutate('create')}
                    disabled={saveScheduleMut.isPending}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Salvar Nova Versão da Jornada
                  </button>
                )}
              </div>

              {(schedulesQuery.data?.length ?? 0) > 0 && (
                <div className="border-t border-slate-100 pt-3 space-y-2">
                  <p className="text-xs font-semibold text-slate-500 uppercase">
                    Histórico de Vigências (clique em Editar para carregar na grade)
                  </p>
                  {schedulesQuery.data!.map((s) => (
                    <div
                      key={s.id}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs ${
                        editingScheduleId === s.id
                          ? 'bg-indigo-50 ring-1 ring-indigo-300'
                          : 'bg-slate-50'
                      }`}
                    >
                      <div>
                        <span className="font-mono font-semibold text-slate-800">
                          {s.effective_from} → {s.effective_to || 'Vigente'}
                        </span>
                        <span className="ml-2 text-slate-600">
                          {s.salary_type} R$ {s.base_salary_or_rate} •{' '}
                          {s.time_bank_enabled ? 'Banco de Horas' : 'Hora Extra Direta'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => loadScheduleIntoEditor(s)}
                        className="inline-flex items-center gap-1 rounded-md bg-white border border-slate-200 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" />
                        Carregar / Editar
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
