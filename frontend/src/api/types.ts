export type UserRole = 'ADM_MASTER' | 'ADM' | 'FUNCIONARIO' | 'TOTEM';
export type PunchType = 'ENTRADA' | 'SAIDA_INTERVALO' | 'RETORNO_INTERVALO' | 'SAIDA';
export type AuthMethod = 'FACIAL' | 'PIN';
export type SalaryType = 'MONTHLY' | 'HOURLY';
export type LiveEmployeeStatus =
  | 'EM_EXPEDIENTE'
  | 'EM_INTERVALO'
  | 'ENCERRADO'
  | 'ATRASADO'
  | 'AUSENTE'
  | 'FOLGA';

export interface AuthUser {
  id: string;
  organization_id: string | null;
  full_name: string;
  email: string;
  employee_code: string | null;
  role: UserRole;
  is_active: boolean;
  biometric_consent_at: string | null;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: AuthUser;
}

export interface Organization {
  id: string;
  name: string;
  cnpj_or_doc: string;
  timezone: string;
  geofence_lat: string | null;
  geofence_lng: string | null;
  geofence_radius_meters: number | null;
  geofence_enforce: boolean;
  allow_pin_fallback: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserItem {
  id: string;
  organization_id: string | null;
  full_name: string;
  email: string;
  employee_code: string | null;
  role: UserRole;
  is_active: boolean;
  has_pin: boolean;
  has_biometrics: boolean;
  biometric_consent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserBiometricStatus {
  user_id: string;
  has_consent: boolean;
  biometric_consent_at: string | null;
  enrolled_embeddings_count: number;
  active_model_version: string | null;
  current_model_version: string;
  is_enrolled: boolean;
  needs_reenrollment: boolean;
}

export interface FaceEnrollResponse {
  user_id: string;
  enrolled_count: number;
  model_version: string;
  min_consistency_score: string;
  biometric_consent_at: string;
}

export interface TotemFacialIdentifyInfo extends TotemIdentifyInfo {
  facial_confidence: string;
  facial_confirmation_token: string;
}

export interface WorkScheduleDay {
  id?: string;
  day_of_week: number;
  is_workday: boolean;
  expected_entry: string | null;
  expected_break_start: string | null;
  expected_break_end: string | null;
  expected_break_minutes?: number | null;
  expected_exit: string | null;
  expected_work_minutes?: number;
}

export interface WorkSchedule {
  id: string;
  organization_id: string;
  user_id: string;
  effective_from: string;
  effective_to: string | null;
  tolerance_minutes_per_punch: number;
  tolerance_minutes_daily: number;
  salary_type: SalaryType;
  base_salary_or_rate: string;
  monthly_hours_divisor: number;
  overtime_multiplier_weekday: string;
  overtime_multiplier_holiday: string;
  time_bank_enabled: boolean;
  days: WorkScheduleDay[];
}

export interface TimeEntry {
  id: string;
  nsr: number;
  organization_id: string;
  user_id: string;
  work_date: string;
  entry_type: PunchType;
  recorded_at_utc: string;
  recorded_at_local: string;
  client_reported_at: string | null;
  auth_method: AuthMethod;
  facial_confidence: string | null;
  latitude: string;
  longitude: string;
  geo_accuracy_meters: string | null;
  is_within_geofence: boolean | null;
  distance_meters: string | null;
  record_hash: string;
  previous_hash: string;
}

export interface NextPunchInfo {
  user_id: string;
  work_date: string;
  completed_entries: PunchType[];
  next_expected_entry: PunchType | null;
  server_time_utc: string;
  server_time_local: string;
  timezone: string;
}

export interface TotemIdentifyInfo extends NextPunchInfo {
  full_name: string;
  employee_code: string | null;
}

export interface LiveEmployeeRow {
  user_id: string;
  full_name: string;
  email: string;
  employee_code: string | null;
  live_status: LiveEmployeeStatus;
  entrada_local: string | null;
  saida_intervalo_local: string | null;
  retorno_intervalo_local: string | null;
  saida_local: string | null;
  last_auth_method: AuthMethod | null;
  last_is_within_geofence: boolean | null;
  last_latitude: string | null;
  last_longitude: string | null;
  today_worked_minutes: number;
  today_expected_minutes: number;
  today_balance_minutes: number;
  month_time_bank_balance_minutes: number;
  month_overtime_minutes: number;
  month_late_minutes: number;
  month_night_minutes?: number;
  month_estimated_pay_amount: string;
  month_estimated_deduction_amount: string;
  has_inconsistency: boolean;
  inconsistency_reason: string | null;
}

export interface DashboardSummary {
  organization_id: string;
  organization_name: string;
  reference_date: string;
  month_start: string;
  month_end: string;
  server_time_utc: string;
  server_time_local: string;
  timezone: string;
  kpis: {
    total_active_employees: number;
    working_now: number;
    on_break: number;
    finished_today: number;
    late_or_absent: number;
    day_off: number;
    geofence_alerts_today: number;
    inconsistency_alerts: number;
    month_overtime_minutes: number;
    month_estimated_pay_amount: string;
    month_late_minutes: number;
    month_estimated_deduction_amount: string;
  };
  employees: LiveEmployeeRow[];
}

export interface MyPeriodSummary {
  user_id: string;
  full_name: string;
  employee_code: string | null;
  start_date: string;
  end_date: string;
  total_worked_minutes: number;
  total_expected_minutes: number;
  accumulated_balance_minutes: number;
  total_overtime_50_minutes: number;
  total_overtime_100_minutes: number;
  total_late_minutes: number;
  total_estimated_pay_amount: string;
  total_estimated_deduction_amount: string;
  days: Array<{
    id: string;
    work_date: string;
    worked_minutes: number;
    expected_minutes: number;
    balance_minutes: number;
    overtime_50_minutes: number;
    overtime_100_minutes: number;
    late_minutes: number;
    estimated_pay_amount: string;
    estimated_deduction_amount: string;
    status: string;
  }>;
}

export type AdjustmentAction = 'ADD_MISSING' | 'OVERRIDE_TIME' | 'DISREGARD';

export interface TimeEntryAdjustment {
  id: string;
  organization_id: string;
  original_entry_id: string | null;
  user_id: string;
  user_name: string | null;
  work_date: string;
  entry_type: PunchType;
  adjusted_timestamp_utc: string | null;
  adjusted_time_local: string | null;
  action: AdjustmentAction;
  reason: string;
  approved_by_user_id: string;
  approved_by_name: string | null;
  created_at: string;
}

export interface AuditLogItem {
  id: string;
  organization_id: string | null;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  ip_address: string | null;
  created_at: string;
}

export interface ChainIntegrity {
  organization_id: string;
  total_entries: number;
  is_valid: boolean;
  broken_at_nsr: number | null;
  details: string;
}

export interface MasterMetrics {
  database_status: string;
  total_organizations: number;
  active_organizations: number;
  total_users: number;
  total_time_entries: number;
  total_adjustments: number;
  recent_security_alerts: number;
  server_time_utc: string;
  server_time_local: string;
}

export type AbsenceType =
  | 'ATESTADO'
  | 'FERIAS'
  | 'FOLGA_COMPENSATORIA'
  | 'LICENCA'
  | 'ABONO_GESTOR';

export interface HolidayItem {
  id: string;
  organization_id: string;
  holiday_date: string;
  name: string;
  is_recurring_yearly: boolean;
  created_at: string;
}

export interface JustifiedAbsenceItem {
  id: string;
  organization_id: string;
  user_id: string;
  user_name: string | null;
  start_date: string;
  end_date: string;
  absence_type: AbsenceType;
  reason: string;
  approved_by_user_id: string;
  approved_by_name: string | null;
  created_at: string;
}

export interface PayrollPeriodLockItem {
  id: string;
  organization_id: string;
  year: number;
  month: number;
  locked_by_user_id: string;
  locked_by_name: string | null;
  notes: string | null;
  locked_at: string;
}

export interface EmployeeMonthDayItem {
  work_date: string;
  entrada_local: string | null;
  saida_intervalo_local: string | null;
  retorno_intervalo_local: string | null;
  saida_local: string | null;
  worked_minutes: number;
  expected_minutes: number;
  balance_minutes: number;
  overtime_50_minutes: number;
  overtime_100_minutes: number;
  late_minutes: number;
  night_minutes: number;
  estimated_night_premium_amount: string;
  estimated_pay_amount: string;
  estimated_deduction_amount: string;
  status: 'COMPLETE' | 'INCOMPLETE' | 'ABSENT' | 'DAY_OFF' | 'JUSTIFIED';
  is_holiday: boolean;
  holiday_name: string | null;
  absence_type: string | null;
  absence_reason: string | null;
  has_adjustments: boolean;
  has_geofence_alert: boolean;
}

export interface EmployeeMonthDetail {
  user_id: string;
  full_name: string;
  email: string;
  employee_code: string | null;
  year: number;
  month: number;
  is_period_locked: boolean;
  total_worked_minutes: number;
  total_expected_minutes: number;
  accumulated_balance_minutes: number;
  total_overtime_50_minutes: number;
  total_overtime_100_minutes: number;
  total_late_minutes: number;
  total_night_minutes: number;
  total_estimated_night_premium_amount: string;
  total_estimated_pay_amount: string;
  total_estimated_deduction_amount: string;
  days: EmployeeMonthDayItem[];
}
