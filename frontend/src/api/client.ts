import { useAuthStore } from '../store/authStore';
import type {
  AbsenceType,
  AdjustmentAction,
  AuditLogItem,
  ChainIntegrity,
  DashboardSummary,
  EmployeeMonthDetail,
  FaceEnrollResponse,
  HolidayItem,
  JustifiedAbsenceItem,
  MasterMetrics,
  MyPeriodSummary,
  NextPunchInfo,
  Organization,
  PayrollPeriodLockItem,
  PunchType,
  SalaryType,
  TimeEntry,
  TimeEntryAdjustment,
  TokenResponse,
  TotemFacialIdentifyInfo,
  TotemIdentifyInfo,
  UserBiometricStatus,
  UserItem,
  WorkSchedule,
  WorkScheduleDay,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let refreshPromise: Promise<string | null> | null = null;

export async function refreshAccessToken(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          credentials: 'include',
        });
        if (!res.ok) {
          useAuthStore.getState().clearSession();
          return null;
        }
        const data: TokenResponse = await res.json();
        useAuthStore.getState().setSession(data.access_token, data.user);
        return data.access_token;
      } catch {
        useAuthStore.getState().clearSession();
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

export async function hydrateSession(): Promise<void> {
  const token = await refreshAccessToken();
  if (!token) {
    useAuthStore.getState().markHydrated();
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  retryOn401 = true
): Promise<T> {
  const token = useAuthStore.getState().accessToken;
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(`/api/v1${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && retryOn401 && !path.startsWith('/auth/')) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      return apiFetch<T>(path, options, false);
    }
  }

  if (!res.ok) {
    let msg = `Erro HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (typeof body.detail === 'string') {
        msg = body.detail;
      } else if (Array.isArray(body.detail) && body.detail[0]?.msg) {
        msg = body.detail[0].msg;
      }
    } catch {
      // ignore json parse error
    }
    throw new ApiError(res.status, msg);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return res.json();
}

export const api = {
  // Health / Server Clock
  getHealth: () =>
    apiFetch<{
      status: string;
      database: string;
      server_time_utc: string;
      server_time_local: string;
      timezone: string;
    }>('/health', {}, false),

  // Auth
  login: (email: string, password: string) =>
    apiFetch<TokenResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }, false),

  logout: () =>
    apiFetch<{ message: string }>('/auth/logout', { method: 'POST' }, false),

  // Master Organizations
  listOrganizations: () => apiFetch<Organization[]>('/admin/organizations'),

  createOrganization: (payload: {
    name: string;
    cnpj_or_doc: string;
    timezone?: string;
    allow_pin_fallback?: boolean;
  }) =>
    apiFetch<Organization>('/admin/organizations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateOrganizationMaster: (orgId: string, payload: Partial<Organization>) =>
    apiFetch<Organization>(`/admin/organizations/${orgId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  createOrgAdmin: (
    orgId: string,
    payload: {
      full_name: string;
      email: string;
      password: string;
      employee_code?: string;
      pin?: string;
    }
  ) =>
    apiFetch<UserItem>(`/admin/organizations/${orgId}/admins`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Current Organization
  getCurrentOrganization: () => apiFetch<Organization>('/organizations/current'),

  updateCurrentOrganization: (payload: {
    name?: string;
    geofence_lat?: string | null;
    geofence_lng?: string | null;
    geofence_radius_meters?: number | null;
    geofence_enforce?: boolean;
    allow_pin_fallback?: boolean;
  }) =>
    apiFetch<Organization>('/organizations/current', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Users
  listUsers: (search?: string) =>
    apiFetch<UserItem[]>(`/users${search ? `?search=${encodeURIComponent(search)}` : ''}`),

  createUser: (payload: {
    full_name: string;
    email: string;
    employee_code?: string;
    password: string;
    pin?: string;
    role: 'ADM' | 'FUNCIONARIO' | 'TOTEM';
  }) =>
    apiFetch<UserItem>('/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateUser: (
    userId: string,
    payload: {
      full_name?: string;
      email?: string;
      employee_code?: string | null;
      password?: string;
      is_active?: boolean;
      pin?: string;
      role?: 'ADM' | 'FUNCIONARIO' | 'TOTEM';
    }
  ) =>
    apiFetch<UserItem>(`/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Schedules
  listUserSchedules: (userId: string) =>
    apiFetch<WorkSchedule[]>(`/users/${userId}/schedules`),

  createUserSchedule: (
    userId: string,
    payload: {
      effective_from: string;
      tolerance_minutes_per_punch?: number;
      tolerance_minutes_daily?: number;
      salary_type: SalaryType;
      base_salary_or_rate: string;
      monthly_hours_divisor: number;
      overtime_multiplier_weekday: string;
      overtime_multiplier_holiday: string;
      time_bank_enabled: boolean;
      days: WorkScheduleDay[];
    }
  ) =>
    apiFetch<WorkSchedule>(`/users/${userId}/schedules`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSchedule: (
    scheduleId: string,
    payload: {
      tolerance_minutes_per_punch?: number;
      tolerance_minutes_daily?: number;
      salary_type?: SalaryType;
      base_salary_or_rate?: string;
      monthly_hours_divisor?: number;
      overtime_multiplier_weekday?: string;
      overtime_multiplier_holiday?: string;
      time_bank_enabled?: boolean;
      days?: WorkScheduleDay[];
    }
  ) =>
    apiFetch<WorkSchedule>(`/schedules/${scheduleId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Punches
  getNextPunch: (employeeCode?: string) =>
    apiFetch<NextPunchInfo>(
      `/punches/today/next${employeeCode ? `?employee_code=${encodeURIComponent(employeeCode)}` : ''}`
    ),

  totemIdentifyByPin: (pin: string) =>
    apiFetch<TotemIdentifyInfo>('/punches/totem/identify', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    }),

  totemIdentifyByFace: (image_base64: string) =>
    apiFetch<TotemFacialIdentifyInfo>('/punches/totem/identify-facial', {
      method: 'POST',
      body: JSON.stringify({ image_base64 }),
    }),

  punchWithPin: (payload: {
    pin: string;
    latitude: string;
    longitude: string;
    geo_accuracy_meters?: string;
    entry_type?: PunchType;
    client_reported_at?: string;
    employee_code?: string;
    expected_user_id?: string;
  }) =>
    apiFetch<TimeEntry>('/punches/pin', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  punchWithFace: (payload: {
    image_base64?: string;
    facial_confirmation_token?: string;
    expected_user_id?: string;
    latitude: string;
    longitude: string;
    geo_accuracy_meters?: string;
    entry_type?: PunchType;
    client_reported_at?: string;
  }) =>
    apiFetch<TimeEntry>('/punches/facial', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Biometrics
  getUserBiometrics: (userId: string) =>
    apiFetch<UserBiometricStatus>(`/users/${userId}/biometrics`),

  enrollUserBiometrics: (
    userId: string,
    payload: { images_base64: string[]; record_consent: boolean }
  ) =>
    apiFetch<FaceEnrollResponse>(`/users/${userId}/biometrics/enroll`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revokeUserBiometrics: (userId: string) =>
    apiFetch<{ message: string }>(`/users/${userId}/biometrics`, {
      method: 'DELETE',
    }),

  listMyPunches: () => apiFetch<TimeEntry[]>('/punches/me'),

  // Dashboard & Reports
  getDashboardSummary: (params: {
    ref_date?: string;
    status?: string;
    only_inconsistencies?: boolean;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params.ref_date) qs.set('ref_date', params.ref_date);
    if (params.status) qs.set('status', params.status);
    if (params.only_inconsistencies) qs.set('only_inconsistencies', 'true');
    if (params.search) qs.set('search', params.search);
    const query = qs.toString();
    return apiFetch<DashboardSummary>(`/dashboard/summary${query ? `?${query}` : ''}`);
  },

  recalculatePeriod: (start_date: string, end_date: string) =>
    apiFetch<{ recalculated_count: number }>('/dashboard/recalculate', {
      method: 'POST',
      body: JSON.stringify({ start_date, end_date }),
    }),

  getMyPeriodSummary: () => apiFetch<MyPeriodSummary>('/reports/my-summary'),

  getEmployeeMonthDetail: (userId: string, year?: number, month?: number) => {
    const qs = new URLSearchParams();
    if (year) qs.set('year', String(year));
    if (month) qs.set('month', String(month));
    const q = qs.toString();
    return apiFetch<EmployeeMonthDetail>(
      `/dashboard/employees/${userId}/month${q ? `?${q}` : ''}`
    );
  },

  // HR: Holidays, Justified Absences & Payroll Period Locks
  listHolidays: (year?: number) =>
    apiFetch<HolidayItem[]>(`/hr/holidays${year ? `?year=${year}` : ''}`),

  createHoliday: (payload: {
    holiday_date: string;
    name: string;
    is_recurring_yearly: boolean;
  }) =>
    apiFetch<HolidayItem>('/hr/holidays', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  seedBrazilHolidays: (year?: number) =>
    apiFetch<{ message: string }>(`/hr/holidays/seed-brazil${year ? `?year=${year}` : ''}`, {
      method: 'POST',
    }),

  deleteHoliday: (holidayId: string) =>
    apiFetch<{ message: string }>(`/hr/holidays/${holidayId}`, { method: 'DELETE' }),

  listAbsences: (params?: { user_id?: string; start_date?: string; end_date?: string }) => {
    const qs = new URLSearchParams();
    if (params?.user_id) qs.set('user_id', params.user_id);
    if (params?.start_date) qs.set('start_date', params.start_date);
    if (params?.end_date) qs.set('end_date', params.end_date);
    const q = qs.toString();
    return apiFetch<JustifiedAbsenceItem[]>(`/hr/absences${q ? `?${q}` : ''}`);
  },

  createAbsence: (payload: {
    user_id: string;
    start_date: string;
    end_date: string;
    absence_type: AbsenceType;
    reason: string;
  }) =>
    apiFetch<JustifiedAbsenceItem>('/hr/absences', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteAbsence: (absenceId: string) =>
    apiFetch<{ message: string }>(`/hr/absences/${absenceId}`, { method: 'DELETE' }),

  listPeriodLocks: () => apiFetch<PayrollPeriodLockItem[]>('/hr/period-locks'),

  lockPayrollPeriod: (payload: { year: number; month: number; notes?: string }) =>
    apiFetch<PayrollPeriodLockItem>('/hr/period-locks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  unlockPayrollPeriod: (year: number, month: number) =>
    apiFetch<{ message: string }>(`/hr/period-locks/${year}/${month}`, { method: 'DELETE' }),

  // Org Punches & Chain Integrity
  listOrgPunches: (params: { user_id?: string; start_date?: string; end_date?: string }) => {
    const qs = new URLSearchParams();
    if (params.user_id) qs.set('user_id', params.user_id);
    if (params.start_date) qs.set('start_date', params.start_date);
    if (params.end_date) qs.set('end_date', params.end_date);
    const q = qs.toString();
    return apiFetch<TimeEntry[]>(`/punches${q ? `?${q}` : ''}`);
  },

  checkChainIntegrity: () => apiFetch<ChainIntegrity>('/punches/integrity'),

  // Adjustments
  listMyAdjustments: () => apiFetch<TimeEntryAdjustment[]>('/adjustments/me'),

  listAdjustments: (params?: { user_id?: string; start_date?: string; end_date?: string }) => {
    const qs = new URLSearchParams();
    if (params?.user_id) qs.set('user_id', params.user_id);
    if (params?.start_date) qs.set('start_date', params.start_date);
    if (params?.end_date) qs.set('end_date', params.end_date);
    const q = qs.toString();
    return apiFetch<TimeEntryAdjustment[]>(`/adjustments${q ? `?${q}` : ''}`);
  },

  createAdjustment: (payload: {
    user_id: string;
    work_date: string;
    entry_type: PunchType;
    action: AdjustmentAction;
    original_entry_id?: string;
    adjusted_time_local?: string;
    is_next_day_local?: boolean;
    reason: string;
  }) =>
    apiFetch<TimeEntryAdjustment>('/adjustments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Audit Logs & Master Metrics
  listAuditLogs: (params?: { action?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.action) qs.set('action', params.action);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return apiFetch<AuditLogItem[]>(`/audit-logs${q ? `?${q}` : ''}`);
  },

  getMasterMetrics: () => apiFetch<MasterMetrics>('/admin/metrics'),

  // Authenticated Blob downloads (CSV / PDF)
  downloadTimesheet: async (
    format: 'csv' | 'pdf',
    params?: { start_date?: string; end_date?: string; user_id?: string }
  ): Promise<void> => {
    const qs = new URLSearchParams();
    if (params?.start_date) qs.set('start_date', params.start_date);
    if (params?.end_date) qs.set('end_date', params.end_date);
    if (params?.user_id) qs.set('user_id', params.user_id);
    const q = qs.toString();

    const doRequest = async (token: string | null) =>
      fetch(`/api/v1/exports/timesheet.${format}${q ? `?${q}` : ''}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });

    let res = await doRequest(useAuthStore.getState().accessToken);
    if (res.status === 401) {
      const refreshed = await refreshAccessToken();
      if (refreshed) {
        res = await doRequest(refreshed);
      }
    }
    if (!res.ok) {
      throw new ApiError(res.status, 'Falha ao gerar arquivo para exportação.');
    }

    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="?([^"]+)"?/i);
    const filename =
      match?.[1] ||
      `relatorio-ponto-${params?.user_id ? 'colaborador' : 'geral'}-${params?.start_date || 'atual'}.${format}`;

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
