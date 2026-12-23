import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  Copy,
  FileSpreadsheet,
  FileText,
  KeyRound,
  LocateFixed,
  MapPin,
  Pencil,
  Plus,
  Save,
  ScanFace,
  Search,
  Settings,
  Shield,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../api/client';
import type { SalaryType, UserItem, WorkSchedule, WorkScheduleDay } from '../../api/types';
import { FaceCameraLiveness } from '../../components/FaceCameraLiveness';
import { Avatar } from '../../components/ui/Avatar';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { TableSkeleton } from '../../components/ui/Skeleton';
import { toast } from '../../store/toastStore';

const DAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

interface EditableDay {
  day_of_week: number;
  is_workday: boolean;
  expected_entry: string;
  expected_break_start: string;
  expected_break_end: string;
  expected_break_minutes: string;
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
          expected_break_minutes: '',
          expected_exit: '',
        }
      : {
          day_of_week: dow,
          is_workday: true,
          expected_entry: '08:00',
          expected_break_start: '12:00',
          expected_break_end: '13:00',
          expected_break_minutes: '',
          expected_exit: '17:00',
        }
  );
}

function internWeekDays(): EditableDay[] {
  return Array.from({ length: 7 }, (_, dow) =>
    dow === 0 || dow === 6
      ? {
          day_of_week: dow,
          is_workday: false,
          expected_entry: '',
          expected_break_start: '',
          expected_break_end: '',
          expected_break_minutes: '',
          expected_exit: '',
        }
      : {
          day_of_week: dow,
          is_workday: true,
          expected_entry: '08:00',
          expected_break_start: '',
          expected_break_end: '',
          expected_break_minutes: '15',
          expected_exit: '14:00',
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
  } else if (day.expected_break_minutes.trim()) {
    const flexMin = Number(day.expected_break_minutes);
    if (Number.isFinite(flexMin) && flexMin > 0) {
      breakDur = flexMin;
    }
  }
  const net = exit - entry - breakDur;
  if (net <= 0) return 'Inválido';
  const h = Math.floor(net / 60);
  const m = net % 60;
  return `${String(h).padStart(2, '0')}h${String(m).padStart(2, '0')}`;
}

type ActivePanel =
  | null
  | { type: 'create' }
  | { type: 'geo' }
  | { type: 'edit'; user: UserItem }
  | { type: 'bio'; user: UserItem }
  | { type: 'schedule'; user: UserItem };

export function EmployeesPage() {
  const queryClient = useQueryClient();

  const [panel, setPanel] = useState<ActivePanel>(null);
  const [search, setSearch] = useState('');
  const [statusTab, setStatusTab] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [confirmToggleUser, setConfirmToggleUser] = useState<UserItem | null>(null);
  const [confirmRevokeBio, setConfirmRevokeBio] = useState(false);

  // Novo colaborador
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [empCode, setEmpCode] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<'FUNCIONARIO' | 'ADM' | 'TOTEM'>('FUNCIONARIO');

  // Edicao de colaborador
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editCode, setEditCode] = useState('');
  const [editRole, setEditRole] = useState<'FUNCIONARIO' | 'ADM' | 'TOTEM'>('FUNCIONARIO');
  const [editPassword, setEditPassword] = useState('');
  const [editPin, setEditPin] = useState('');

  // Biometria
  const [lgpdAccepted, setLgpdAccepted] = useState(false);
  const [capturedAngles, setCapturedAngles] = useState<string[] | null>(null);

  // Geofence
  const [geoLat, setGeoLat] = useState('');
  const [geoLng, setGeoLng] = useState('');
  const [geoRadius, setGeoRadius] = useState('150');
  const [geoEnforce, setGeoEnforce] = useState(false);
  const [allowPin, setAllowPin] = useState(true);

  // Editor completo de jornada
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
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

  const scheduleUser = panel?.type === 'schedule' ? panel.user : null;
  const bioUser = panel?.type === 'bio' ? panel.user : null;
  const editingUser = panel?.type === 'edit' ? panel.user : null;

  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPanel(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel]);

  const usersQuery = useQuery({ queryKey: ['org-users'], queryFn: () => api.listUsers() });
  const orgQuery = useQuery({ queryKey: ['current-org'], queryFn: api.getCurrentOrganization });
  const schedulesQuery = useQuery({
    queryKey: ['user-schedules', scheduleUser?.id],
    queryFn: () => api.listUserSchedules(scheduleUser!.id),
    enabled: !!scheduleUser,
  });
  const bioStatusQuery = useQuery({
    queryKey: ['user-biometrics', bioUser?.id],
    queryFn: () => api.getUserBiometrics(bioUser!.id),
    enabled: !!bioUser,
  });

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (usersQuery.data ?? []).filter((u) => {
      if (statusTab === 'ACTIVE' && !u.is_active) return false;
      if (statusTab === 'INACTIVE' && u.is_active) return false;
      if (!q) return true;
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.employee_code || '').toLowerCase().includes(q)
      );
    });
  }, [usersQuery.data, search, statusTab]);

  const counts = useMemo(() => {
    const all = usersQuery.data ?? [];
    const active = all.filter((u) => u.is_active).length;
    const withFace = all.filter((u) => u.has_biometrics).length;
    return { total: all.length, active, inactive: all.length - active, withFace };
  }, [usersQuery.data]);

  const handleExportUser = async (format: 'csv' | 'pdf', userId?: string, labelName?: string) => {
    const key = `${format}-${userId || 'all'}`;
    setExportingKey(key);
    try {
      await api.downloadTimesheet(format, { user_id: userId });
      toast.success(
        `Relatório ${format.toUpperCase()} baixado`,
        labelName ? `Espelho de ${labelName}.` : 'Relatório geral da organização.'
      );
    } catch (err) {
      toast.error(
        'Erro ao exportar relatório',
        err instanceof ApiError ? err.message : 'Tente novamente.'
      );
    } finally {
      setExportingKey(null);
    }
  };

  const openEditUserPanel = (u: UserItem) => {
    setEditName(u.full_name);
    setEditEmail(u.email);
    setEditCode(u.employee_code ?? '');
    setEditRole(u.role === 'ADM_MASTER' ? 'ADM' : u.role);
    setEditPassword('');
    setEditPin('');
    setPanel({ type: 'edit', user: u });
  };

  const openBioPanel = (u: UserItem) => {
    setLgpdAccepted(Boolean(u.biometric_consent_at));
    setCapturedAngles(null);
    setPanel({ type: 'bio', user: u });
  };

  const openSchedulePanel = (u: UserItem) => {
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
    setPanel({ type: 'schedule', user: u });
  };

  const openGeoConfig = () => {
    if (orgQuery.data) {
      setGeoLat(orgQuery.data.geofence_lat ?? '');
      setGeoLng(orgQuery.data.geofence_lng ?? '');
      setGeoRadius(String(orgQuery.data.geofence_radius_meters ?? 150));
      setGeoEnforce(orgQuery.data.geofence_enforce);
      setAllowPin(orgQuery.data.allow_pin_fallback);
    }
    setPanel({ type: 'geo' });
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
            expected_break_minutes: '',
            expected_exit: '',
          };
        }
        return {
          day_of_week: dow,
          is_workday: true,
          expected_entry: toHHMM(existing.expected_entry),
          expected_break_start: toHHMM(existing.expected_break_start),
          expected_break_end: toHHMM(existing.expected_break_end),
          expected_break_minutes:
            existing.expected_break_minutes != null ? String(existing.expected_break_minutes) : '',
          expected_exit: toHHMM(existing.expected_exit),
        };
      })
    );
    toast.info('Vigência carregada', `Editando jornada iniciada em ${sched.effective_from}.`);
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
          next.expected_break_minutes = '';
          next.expected_exit = '17:00';
        }
        if (patch.expected_break_minutes !== undefined && patch.expected_break_minutes.trim() !== '') {
          next.expected_break_start = '';
          next.expected_break_end = '';
        } else if (
          (patch.expected_break_start !== undefined && patch.expected_break_start.trim() !== '') ||
          (patch.expected_break_end !== undefined && patch.expected_break_end.trim() !== '')
        ) {
          next.expected_break_minutes = '';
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
              expected_break_minutes: mon.expected_break_minutes,
              expected_exit: mon.expected_exit,
            }
          : d
      )
    );
    toast.info('Horário replicado', 'Segunda-feira copiada para Segunda a Sexta.');
  };

  const buildDaysPayload = (): WorkScheduleDay[] =>
    weekDays.map((d) => {
      const hasFixedBreak = Boolean(d.expected_break_start.trim() && d.expected_break_end.trim());
      const flexParsed = Number(d.expected_break_minutes.trim());
      const flexMinutes =
        d.is_workday &&
        !hasFixedBreak &&
        d.expected_break_minutes.trim() !== '' &&
        Number.isFinite(flexParsed) &&
        flexParsed > 0
          ? Math.round(flexParsed)
          : null;
      return {
        day_of_week: d.day_of_week,
        is_workday: d.is_workday,
        expected_entry: d.is_workday ? toTimePayload(d.expected_entry) : null,
        expected_break_start: d.is_workday ? toTimePayload(d.expected_break_start) : null,
        expected_break_end: d.is_workday ? toTimePayload(d.expected_break_end) : null,
        expected_break_minutes: flexMinutes,
        expected_exit: d.is_workday ? toTimePayload(d.expected_exit) : null,
      };
    });

  const createUserMut = useMutation({
    mutationFn: () =>
      api.createUser({
        full_name: fullName.trim(),
        email: email.trim(),
        employee_code: empCode.trim() || undefined,
        password,
        pin: pin || undefined,
        role,
      }),
    onSuccess: (created) => {
      setFullName('');
      setEmail('');
      setEmpCode('');
      setPassword('');
      setPin('');
      setPanel(null);
      toast.success('Colaborador cadastrado', `${created.full_name} já pode acessar o sistema.`);
      queryClient.invalidateQueries({ queryKey: ['org-users'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (err) =>
      toast.error('Erro ao cadastrar', err instanceof ApiError ? err.message : 'Verifique os dados.'),
  });

  const updateUserMut = useMutation({
    mutationFn: () => {
      if (!editingUser) throw new Error('Nenhum usuário selecionado');
      return api.updateUser(editingUser.id, {
        full_name: editName.trim(),
        email: editEmail.trim(),
        employee_code: editCode.trim() ? editCode.trim() : null,
        role: editRole,
        password: editPassword.trim() ? editPassword : undefined,
        pin: editPin.trim() ? editPin.trim() : undefined,
      });
    },
    onSuccess: (updated) => {
      setPanel(null);
      setEditPassword('');
      setEditPin('');
      toast.success('Cadastro atualizado', `${updated.full_name} salvo com sucesso.`);
      queryClient.invalidateQueries({ queryKey: ['org-users'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (err) =>
      toast.error('Erro ao atualizar', err instanceof ApiError ? err.message : 'Tente novamente.'),
  });

  const toggleActiveMut = useMutation({
    mutationFn: (u: UserItem) => api.updateUser(u.id, { is_active: !u.is_active }),
    onSuccess: (updated) => {
      setConfirmToggleUser(null);
      toast.success(
        updated.is_active ? 'Colaborador ativado' : 'Colaborador desativado',
        updated.full_name
      );
      queryClient.invalidateQueries({ queryKey: ['org-users'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (err) =>
      toast.error('Erro ao alterar status', err instanceof ApiError ? err.message : 'Tente novamente.'),
  });

  const enrollBioMut = useMutation({
    mutationFn: (images: string[]) => {
      if (!bioUser) throw new Error('Selecione um colaborador');
      return api.enrollUserBiometrics(bioUser.id, {
        images_base64: images,
        record_consent: true,
      });
    },
    onSuccess: (res) => {
      setCapturedAngles(null);
      toast.success(
        'Biometria facial cadastrada',
        `${res.enrolled_count} vetores salvos (${res.model_version}).`
      );
      queryClient.invalidateQueries({ queryKey: ['org-users'] });
      queryClient.invalidateQueries({ queryKey: ['user-biometrics', bioUser?.id] });
    },
    onError: (err) => {
      setCapturedAngles(null);
      toast.error(
        'Erro ao cadastrar biometria',
        err instanceof ApiError ? err.message : 'Tente capturar novamente com boa iluminação.'
      );
    },
  });

  const revokeBioMut = useMutation({
    mutationFn: () => {
      if (!bioUser) throw new Error('Selecione um colaborador');
      return api.revokeUserBiometrics(bioUser.id);
    },
    onSuccess: (res) => {
      setConfirmRevokeBio(false);
      setCapturedAngles(null);
      toast.success('Biometria revogada', res.message);
      queryClient.invalidateQueries({ queryKey: ['org-users'] });
      queryClient.invalidateQueries({ queryKey: ['user-biometrics', bioUser?.id] });
    },
    onError: (err) =>
      toast.error('Erro ao revogar biometria', err instanceof ApiError ? err.message : 'Falha.'),
  });

  const saveScheduleMut = useMutation({
    mutationFn: (mode: 'create' | 'update') => {
      if (!scheduleUser) throw new Error('Selecione um colaborador');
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
      return api.createUserSchedule(scheduleUser.id, {
        effective_from: effectiveFrom,
        ...common,
      });
    },
    onSuccess: (_, mode) => {
      toast.success(
        mode === 'update' ? 'Jornada atualizada' : 'Nova vigência salva',
        `Escala de ${scheduleUser?.full_name} aplicada com sucesso.`
      );
      queryClient.invalidateQueries({ queryKey: ['user-schedules', scheduleUser?.id] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (err) =>
      toast.error('Erro ao salvar jornada', err instanceof ApiError ? err.message : 'Verifique os horários.'),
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
      setPanel(null);
      toast.success('Políticas atualizadas', 'Geofence e regras de PIN salvas com sucesso.');
      queryClient.invalidateQueries({ queryKey: ['current-org'] });
    },
    onError: (err) =>
      toast.error('Erro ao salvar geofence', err instanceof ApiError ? err.message : 'Verifique as coordenadas.'),
  });

  const fillCurrentGps = () => {
    if (!navigator.geolocation) {
      toast.warning('GPS indisponível', 'Seu navegador não suporta geolocalização.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoLat(pos.coords.latitude.toFixed(7));
        setGeoLng(pos.coords.longitude.toFixed(7));
        toast.success('Coordenadas capturadas', 'Latitude e longitude preenchidas.');
      },
      (err) => {
        toast.error('Não foi possível obter o GPS', err.message);
      }
    );
  };

  const handleCreateUser = (e: FormEvent) => {
    e.preventDefault();
    createUserMut.mutate();
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-blue-600">
            Gestão de Pessoas & Escalas
          </p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-950">
            Colaboradores & Jornadas
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>{orgQuery.data?.name || 'Organização'}</span>
            <span>•</span>
            <span className="inline-flex items-center gap-1">
              <MapPin className="h-3.5 w-3.5 text-blue-600" />
              Geofence:{' '}
              {orgQuery.data?.geofence_radius_meters
                ? `${orgQuery.data.geofence_radius_meters}m (${orgQuery.data.geofence_enforce ? 'Bloqueio' : 'Alerta'})`
                : 'Não configurado'}
            </span>
            <span>•</span>
            <span>PIN Fallback: {orgQuery.data?.allow_pin_fallback ? 'Ativo' : 'Desativado'}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openGeoConfig}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 hover:border-slate-300 transition cursor-pointer"
          >
            <Settings className="h-3.5 w-3.5 text-slate-500" />
            Geofence & PIN
          </button>

          <div className="inline-flex rounded-xl shadow-2xs overflow-hidden border border-slate-200/90 bg-white">
            <button
              type="button"
              disabled={exportingKey !== null}
              onClick={() => void handleExportUser('csv')}
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 border-r border-slate-200/80 disabled:opacity-50 transition cursor-pointer"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              CSV
            </button>
            <button
              type="button"
              disabled={exportingKey !== null}
              onClick={() => void handleExportUser('pdf')}
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50 transition cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" />
              PDF
            </button>
          </div>

          <button
            type="button"
            onClick={() => setPanel({ type: 'create' })}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_2px_8px_rgba(37,99,235,0.28)] hover:bg-blue-700 active:scale-[0.98] transition cursor-pointer"
          >
            <UserPlus className="h-3.5 w-3.5" />
            Novo Colaborador
          </button>
        </div>
      </div>

      {/* Filter & Search bar */}
      <div className="surface-card rounded-2xl p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar por nome, matrícula ou e-mail..."
            className="input-clean pl-10 pr-9"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-slate-100/80 p-1 ring-1 ring-slate-200/60 text-xs">
            {(
              [
                { id: 'ACTIVE', label: `Ativos (${counts.active})` },
                { id: 'INACTIVE', label: `Inativos (${counts.inactive})` },
                { id: 'ALL', label: `Todos (${counts.total})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusTab(opt.id)}
                className={`rounded-lg px-3 py-1 font-medium transition cursor-pointer ${
                  statusTab === opt.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <span className="hidden md:inline-flex items-center gap-1.5 rounded-xl bg-emerald-50/80 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-600/15">
            <ScanFace className="h-3.5 w-3.5" />
            {counts.withFace} com facial
          </span>
        </div>
      </div>

      {/* Directory Table */}
      <div className="surface-card rounded-2xl overflow-hidden">
        {usersQuery.isLoading ? (
          <TableSkeleton rows={7} cols={5} />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead className="bg-slate-50/70 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Colaborador</th>
                  <th className="px-3 py-3.5">Perfil</th>
                  <th className="px-3 py-3.5">Credenciais</th>
                  <th className="px-3 py-3.5">Status</th>
                  <th className="px-5 py-3.5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-12 text-center">
                      <p className="text-sm font-semibold text-slate-700">
                        Nenhum usuário encontrado
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Ajuste o filtro ou cadastre um novo colaborador acima.
                      </p>
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <Avatar name={u.full_name} size="md" />
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 truncate">{u.full_name}</p>
                            <p className="text-xs text-slate-500 truncate">
                              {u.employee_code ? (
                                <span className="font-mono text-slate-600">{u.employee_code}</span>
                              ) : null}
                              {u.employee_code ? ' • ' : ''}
                              {u.email}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-xs whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700">
                          <Shield className="h-3 w-3 text-slate-400" />
                          {u.role}
                        </span>
                      </td>
                      <td className="px-3 py-3.5 text-xs whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                              u.has_pin
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-slate-100 text-slate-400'
                            }`}
                          >
                            <KeyRound className="h-3 w-3" />
                            {u.has_pin ? 'PIN' : 'Sem PIN'}
                          </span>
                          {u.role !== 'TOTEM' && (
                            <span
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                                u.has_biometrics
                                  ? 'bg-blue-50 text-blue-700'
                                  : 'bg-slate-100 text-slate-400'
                              }`}
                            >
                              <ScanFace className="h-3 w-3" />
                              {u.has_biometrics ? 'Facial OK' : 'Sem facial'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-xs whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold ring-1 ${
                            u.is_active
                              ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
                              : 'bg-slate-100 text-slate-500 ring-slate-400/20'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              u.is_active ? 'bg-emerald-500' : 'bg-slate-400'
                            }`}
                          />
                          {u.is_active ? 'Ativo' : 'Inativo'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {u.role !== 'TOTEM' && (
                            <>
                              <button
                                type="button"
                                onClick={() => openBioPanel(u)}
                                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 transition cursor-pointer"
                              >
                                <ScanFace className="h-3.5 w-3.5" />
                                Biometria
                              </button>
                              <button
                                type="button"
                                onClick={() => openSchedulePanel(u)}
                                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 transition cursor-pointer"
                              >
                                <CalendarClock className="h-3.5 w-3.5" />
                                Jornada
                              </button>
                              <button
                                type="button"
                                title={`Exportar CSV de ${u.full_name}`}
                                disabled={exportingKey !== null}
                                onClick={() => void handleExportUser('csv', u.id, u.full_name)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 transition cursor-pointer"
                              >
                                <FileSpreadsheet className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                title={`Exportar PDF de ${u.full_name}`}
                                disabled={exportingKey !== null}
                                onClick={() => void handleExportUser('pdf', u.id, u.full_name)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50 transition cursor-pointer"
                              >
                                <FileText className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditUserPanel(u)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                            Editar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmToggleUser(u)}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                          >
                            {u.is_active ? 'Desativar' : 'Ativar'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Slide-Over Drawer for Create / Edit / Geo / Bio / Schedule */}
      {panel && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/35 backdrop-blur-[2px] animate-fade-in"
          onClick={() => setPanel(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className={`h-full w-full bg-white shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden animate-slide-in-right ${
              panel.type === 'schedule' ? 'max-w-4xl' : 'max-w-lg'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* CREATE USER */}
            {panel.type === 'create' && (
              <>
                <DrawerHeader
                  title="Novo Colaborador / Totem"
                  subtitle="Cadastre um colaborador, administrador ou conta isolada de Totem."
                  onClose={() => setPanel(null)}
                />
                <form
                  onSubmit={handleCreateUser}
                  className="flex-1 overflow-y-auto p-6 space-y-4"
                >
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Nome completo (ou nome do Totem)
                    </label>
                    <input
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Ex.: Mariana Oliveira"
                      className="input-clean"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      E-mail corporativo
                    </label>
                    <input
                      required
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="mariana@empresa.com.br"
                      className="input-clean"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Matrícula
                      </label>
                      <input
                        value={empCode}
                        onChange={(e) => setEmpCode(e.target.value)}
                        placeholder="Ex.: F001"
                        className="input-clean font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        PIN (6 dígitos)
                      </label>
                      <input
                        value={pin}
                        maxLength={6}
                        onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="123456"
                        className="input-clean font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Senha inicial (mín. 8 caracteres)
                    </label>
                    <input
                      required
                      type="password"
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="input-clean"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Perfil de acesso
                    </label>
                    <select
                      value={role}
                      onChange={(e) => setRole(e.target.value as 'FUNCIONARIO' | 'ADM' | 'TOTEM')}
                      className="input-clean"
                    >
                      <option value="FUNCIONARIO">Colaborador (FUNCIONARIO)</option>
                      <option value="ADM">Administrador (ADM)</option>
                      <option value="TOTEM">Dispositivo Totem / Quiosque (TOTEM)</option>
                    </select>
                  </div>
                  <div className="pt-2 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPanel(null)}
                      className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={createUserMut.isPending}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                    >
                      <Plus className="h-4 w-4" />
                      {createUserMut.isPending ? 'Cadastrando...' : 'Cadastrar'}
                    </button>
                  </div>
                </form>
              </>
            )}

            {/* GEOFENCE CONFIG */}
            {panel.type === 'geo' && (
              <>
                <DrawerHeader
                  title="Geofence & Políticas da Organização"
                  subtitle="Defina a cerca virtual de GPS e a política de fallback por PIN."
                  onClose={() => setPanel(null)}
                />
                <div className="flex-1 overflow-y-auto p-6 space-y-5">
                  <div className="flex items-center justify-between rounded-xl border border-blue-100 bg-blue-50/60 p-3.5">
                    <div className="text-xs text-blue-900">
                      <p className="font-semibold">Usar localização atual</p>
                      <p className="text-blue-700/80">
                        Preenche automaticamente a latitude e longitude deste dispositivo.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={fillCurrentGps}
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
                    >
                      <LocateFixed className="h-3.5 w-3.5" />
                      Capturar GPS
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Latitude
                      </label>
                      <input
                        value={geoLat}
                        onChange={(e) => setGeoLat(e.target.value)}
                        placeholder="-23.5505200"
                        className="input-clean font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Longitude
                      </label>
                      <input
                        value={geoLng}
                        onChange={(e) => setGeoLng(e.target.value)}
                        placeholder="-46.6333080"
                        className="input-clean font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Raio permitido (metros)
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={50000}
                      value={geoRadius}
                      onChange={(e) => setGeoRadius(e.target.value)}
                      placeholder="150"
                      className="input-clean font-mono"
                    />
                  </div>

                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-700">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={geoEnforce}
                        onChange={(e) => setGeoEnforce(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>
                        <strong className="text-slate-900">Bloquear batida fora do raio</strong>
                        <span className="block text-slate-500">
                          Desmarcado: registra o ponto normalmente e exibe alerta no Dashboard.
                        </span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowPin}
                        onChange={(e) => setAllowPin(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-blue-600"
                      />
                      <span>
                        <strong className="text-slate-900">Permitir batida por PIN individual</strong>
                        <span className="block text-slate-500">
                          Mantém o fallback por PIN de 6 dígitos no Totem e na tela Bater Ponto.
                        </span>
                      </span>
                    </label>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setPanel(null)}
                      className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => saveGeoMut.mutate()}
                      disabled={saveGeoMut.isPending}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {saveGeoMut.isPending ? 'Salvando...' : 'Salvar Configurações'}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* EDIT USER */}
            {panel.type === 'edit' && editingUser && (
              <>
                <DrawerHeader
                  title={`Editar — ${editingUser.full_name}`}
                  subtitle="Deixe Senha ou PIN em branco para manter os valores atuais."
                  onClose={() => setPanel(null)}
                />
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    updateUserMut.mutate();
                  }}
                  className="flex-1 overflow-y-auto p-6 space-y-4"
                >
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Nome completo
                    </label>
                    <input
                      required
                      minLength={2}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="input-clean"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      E-mail
                    </label>
                    <input
                      required
                      type="email"
                      value={editEmail}
                      onChange={(e) => setEditEmail(e.target.value)}
                      className="input-clean"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Matrícula
                      </label>
                      <input
                        value={editCode}
                        onChange={(e) => setEditCode(e.target.value)}
                        placeholder="Ex.: F001"
                        className="input-clean font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Perfil
                      </label>
                      <select
                        value={editRole}
                        onChange={(e) =>
                          setEditRole(e.target.value as 'FUNCIONARIO' | 'ADM' | 'TOTEM')
                        }
                        className="input-clean"
                      >
                        <option value="FUNCIONARIO">Colaborador</option>
                        <option value="ADM">Administrador</option>
                        <option value="TOTEM">Dispositivo Totem</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Nova Senha (opcional)
                      </label>
                      <input
                        type="password"
                        minLength={8}
                        value={editPassword}
                        onChange={(e) => setEditPassword(e.target.value)}
                        placeholder="Manter atual"
                        className="input-clean"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Novo PIN (6 dígitos)
                      </label>
                      <input
                        maxLength={6}
                        pattern="(\d{6})?"
                        value={editPin}
                        onChange={(e) =>
                          setEditPin(e.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        placeholder="Manter atual"
                        className="input-clean font-mono"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-3">
                    <button
                      type="button"
                      onClick={() => setPanel(null)}
                      className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={updateUserMut.isPending}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {updateUserMut.isPending ? 'Salvando...' : 'Salvar Alterações'}
                    </button>
                  </div>
                </form>
              </>
            )}

            {/* BIOMETRICS */}
            {panel.type === 'bio' && bioUser && (
              <>
                <DrawerHeader
                  title={`Biometria Facial — ${bioUser.full_name}`}
                  subtitle="Apenas vetores matemáticos (512D) são armazenados. Nenhuma foto crua é salva (LGPD)."
                  onClose={() => setPanel(null)}
                />
                <div className="flex-1 overflow-y-auto p-6 space-y-4">
                  {bioStatusQuery.data && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                      <div className="space-y-0.5">
                        <p className="font-semibold text-slate-900">
                          {bioStatusQuery.data.is_enrolled
                            ? `Ativa (${bioStatusQuery.data.enrolled_embeddings_count} vetores • ${bioStatusQuery.data.active_model_version})`
                            : bioStatusQuery.data.needs_reenrollment
                              ? `Recadastro necessário (${bioStatusQuery.data.current_model_version})`
                              : 'Biometria ainda não cadastrada'}
                        </p>
                        <p className="text-slate-500">
                          Consentimento LGPD:{' '}
                          {bioStatusQuery.data.biometric_consent_at
                            ? new Date(bioStatusQuery.data.biometric_consent_at).toLocaleString(
                                'pt-BR'
                              )
                            : 'Pendente'}
                        </p>
                      </div>
                      {bioStatusQuery.data.enrolled_embeddings_count > 0 && (
                        <button
                          type="button"
                          onClick={() => setConfirmRevokeBio(true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Revogar
                        </button>
                      )}
                    </div>
                  )}

                  <label className="flex items-start gap-2.5 rounded-xl border border-blue-200/80 bg-blue-50/50 p-3.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lgpdAccepted}
                      onChange={(e) => setLgpdAccepted(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-blue-600"
                    />
                    <span>
                      <strong className="text-slate-900">Termo LGPD (Dado Biométrico):</strong>{' '}
                      Confirmo que <strong>{bioUser.full_name}</strong> autorizou a coleta dos
                      vetores faciais exclusivamente para registro de ponto eletrônico.
                    </span>
                  </label>

                  {lgpdAccepted ? (
                    <div className="space-y-3">
                      <FaceCameraLiveness
                        mode="enroll"
                        busy={enrollBioMut.isPending}
                        onCaptureEnroll={(imgs) => setCapturedAngles(imgs)}
                      />
                      {capturedAngles && (
                        <button
                          type="button"
                          disabled={enrollBioMut.isPending}
                          onClick={() => enrollBioMut.mutate(capturedAngles)}
                          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
                        >
                          <Save className="h-4 w-4" />
                          {enrollBioMut.isPending
                            ? 'Extraindo vetores no servidor...'
                            : 'Confirmar e Salvar Biometria Facial'}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 py-10 px-6 text-center text-xs text-slate-500">
                      Marque o consentimento LGPD acima para ativar a câmera de cadastro 3 ângulos.
                    </div>
                  )}
                </div>
              </>
            )}

            {/* SCHEDULE EDITOR */}
            {panel.type === 'schedule' && scheduleUser && (
              <>
                <DrawerHeader
                  title={`Jornada Individual — ${scheduleUser.full_name}`}
                  subtitle={
                    editingScheduleId
                      ? 'Editando vigência existente (ou crie uma nova vigência).'
                      : 'Configure horários, intervalo fixo ou flexível, tolerância CLT e remuneração.'
                  }
                  onClose={() => setPanel(null)}
                />
                <div className="flex-1 overflow-y-auto p-6 space-y-5 bg-[#F7F8FA]">
                  {/* Parametros */}
                  <div className="surface-card rounded-2xl p-5 space-y-4">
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
                          className="input-clean text-xs py-1.5"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Regime
                        </label>
                        <select
                          value={salaryType}
                          onChange={(e) => setSalaryType(e.target.value as SalaryType)}
                          className="input-clean text-xs py-1.5"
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
                          className="input-clean text-xs py-1.5 font-mono"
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
                          className="input-clean text-xs py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Toler. Batida (min)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={60}
                          value={tolPunch}
                          onChange={(e) => setTolPunch(e.target.value)}
                          className="input-clean text-xs py-1.5 font-mono"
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
                          className="input-clean text-xs py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Mult. Extra Útil
                        </label>
                        <input
                          value={otWeekday}
                          onChange={(e) => setOtWeekday(e.target.value)}
                          className="input-clean text-xs py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Mult. Dom/Feriado
                        </label>
                        <input
                          value={otHoliday}
                          onChange={(e) => setOtHoliday(e.target.value)}
                          className="input-clean text-xs py-1.5 font-mono"
                        />
                      </div>
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={timeBank}
                        onChange={(e) => setTimeBank(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600"
                      />
                      Habilitar Banco de Horas (excedente acumula em saldo; adicional noturno continua sendo pago)
                    </label>
                  </div>

                  {/* Grade Semanal */}
                  <div className="surface-card rounded-2xl p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
                        Grade Semanal
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setWeekDays(defaultWeekDays());
                            setDivisor('220');
                            toast.info('Preset aplicado', 'Comercial padrão (08h–17h, 1h intervalo).');
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          Comercial (8h)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setWeekDays(internWeekDays());
                            setDivisor('150');
                            toast.info('Preset aplicado', 'Estagiário 6h com 15 min flexíveis.');
                          }}
                          className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 cursor-pointer"
                        >
                          Estagiário (6h c/ 15m flex.)
                        </button>
                        <button
                          type="button"
                          onClick={copyMondayToWeekdays}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200 cursor-pointer"
                        >
                          <Copy className="h-3 w-3" />
                          Copiar Seg → Sex
                        </button>
                      </div>
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="min-w-full divide-y divide-slate-100 text-xs">
                        <thead className="bg-slate-50 text-left font-semibold text-slate-500">
                          <tr>
                            <th className="px-3 py-2">Dia</th>
                            <th className="px-2 py-2 text-center">Ativo</th>
                            <th className="px-2 py-2">Entrada</th>
                            <th className="px-2 py-2">Saída Int.</th>
                            <th className="px-2 py-2">Retorno Int.</th>
                            <th className="px-2 py-2">Int. Flex (min)</th>
                            <th className="px-2 py-2">Saída</th>
                            <th className="px-3 py-2 text-right">Carga</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {weekDays.map((day) => (
                            <tr
                              key={day.day_of_week}
                              className={day.is_workday ? '' : 'bg-slate-50/70'}
                            >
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
                                  className="rounded border-slate-300 text-blue-600"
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
                                  className="rounded-lg border border-slate-200 px-1.5 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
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
                                  className="rounded-lg border border-slate-200 px-1.5 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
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
                                  className="rounded-lg border border-slate-200 px-1.5 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
                                />
                              </td>
                              <td className="px-2 py-1.5">
                                <input
                                  type="number"
                                  min={0}
                                  max={480}
                                  placeholder="15"
                                  disabled={!day.is_workday}
                                  value={day.expected_break_minutes}
                                  onChange={(e) =>
                                    updateDay(day.day_of_week, {
                                      expected_break_minutes: e.target.value,
                                    })
                                  }
                                  className="w-16 rounded-lg border border-slate-200 px-2 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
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
                                  className="rounded-lg border border-slate-200 px-1.5 py-1 font-mono disabled:bg-slate-100 disabled:text-slate-400"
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

                    <p className="text-[11px] text-slate-500">
                      Para intervalos sem horário fixo (ex.: estagiários 15 min), deixe Saída/Retorno Int. em branco e preencha <strong>Int. Flex (min)</strong>.
                    </p>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {editingScheduleId ? (
                        <>
                          <button
                            type="button"
                            onClick={() => saveScheduleMut.mutate('update')}
                            disabled={saveScheduleMut.isPending}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                          >
                            <Save className="h-3.5 w-3.5" />
                            {saveScheduleMut.isPending ? 'Salvando...' : 'Atualizar Esta Versão'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingScheduleId(null)}
                            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Criar Nova Vigência
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => saveScheduleMut.mutate('create')}
                          disabled={saveScheduleMut.isPending}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {saveScheduleMut.isPending ? 'Salvando...' : 'Salvar Nova Vigência'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Historico */}
                  {(schedulesQuery.data?.length ?? 0) > 0 && (
                    <div className="surface-card rounded-2xl p-5 space-y-2.5">
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Histórico de Vigências
                      </p>
                      <div className="space-y-2">
                        {schedulesQuery.data!.map((s) => (
                          <div
                            key={s.id}
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-xs ${
                              editingScheduleId === s.id
                                ? 'bg-blue-50 ring-1 ring-blue-300'
                                : 'bg-slate-50 border border-slate-100'
                            }`}
                          >
                            <div>
                              <span className="font-mono font-semibold text-slate-800">
                                {s.effective_from} → {s.effective_to || 'Vigente'}
                              </span>
                              <span className="ml-2 text-slate-500">
                                {s.salary_type} R$ {s.base_salary_or_rate} •{' '}
                                {s.time_bank_enabled ? 'Banco de Horas' : 'Hora Extra Direta'}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => loadScheduleIntoEditor(s)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 cursor-pointer"
                            >
                              <Pencil className="h-3 w-3" />
                              Editar
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Confirmation Modals */}
      <ConfirmDialog
        open={Boolean(confirmToggleUser)}
        title={confirmToggleUser?.is_active ? 'Desativar colaborador?' : 'Reativar colaborador?'}
        description={
          confirmToggleUser?.is_active
            ? `${confirmToggleUser.full_name} não poderá mais registrar ponto nem acessar o sistema. Todo o histórico permanece preservado.`
            : `${confirmToggleUser?.full_name} voltará a ter acesso ao sistema e ao registro de ponto.`
        }
        confirmLabel={confirmToggleUser?.is_active ? 'Desativar' : 'Ativar'}
        tone={confirmToggleUser?.is_active ? 'warning' : 'primary'}
        busy={toggleActiveMut.isPending}
        onCancel={() => setConfirmToggleUser(null)}
        onConfirm={() => confirmToggleUser && toggleActiveMut.mutate(confirmToggleUser)}
      />

      <ConfirmDialog
        open={confirmRevokeBio}
        title="Revogar biometria facial?"
        description={`Todos os vetores faciais de ${bioUser?.full_name} serão removidos permanentemente (LGPD). Será necessário recadastrar para usar o reconhecimento facial.`}
        confirmLabel="Revogar Biometria"
        tone="danger"
        busy={revokeBioMut.isPending}
        onCancel={() => setConfirmRevokeBio(false)}
        onConfirm={() => revokeBioMut.mutate()}
      />
    </div>
  );
}

function DrawerHeader({
  title,
  subtitle,
  onClose,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
}) {
  return (
    <div className="border-b border-slate-200/80 bg-white px-6 py-4 flex items-start justify-between gap-3">
      <div>
        <h2 className="text-base font-bold text-slate-950">{title}</h2>
        <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Fechar"
        className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
      >
        <X className="h-5 w-5" />
      </button>
    </div>
  );
}
