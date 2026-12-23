export type UserRole = 'ADM_MASTER' | 'ADM' | 'FUNCIONARIO' | 'TOTEM';

export type PunchType =
  | 'ENTRADA'
  | 'SAIDA_INTERVALO'
  | 'RETORNO_INTERVALO'
  | 'SAIDA';

export interface AuthUser {
  id: string;
  organization_id: string | null;
  full_name: string;
  email: string;
  employee_code: string | null;
  role: UserRole;
  is_active: boolean;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: AuthUser;
  refresh_token?: string | null;
}

export interface TotemIdentifyInfo {
  user_id: string;
  full_name: string;
  employee_code: string | null;
  work_date: string;
  next_expected_entry: PunchType | null;
  completed_entries?: PunchType[];
  recorded_today?: PunchType[];
}

export interface TotemFacialIdentifyInfo extends TotemIdentifyInfo {
  facial_confidence: string;
  facial_confirmation_token: string;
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
  auth_method: 'FACIAL' | 'PIN';
  latitude: string;
  longitude: string;
  geo_accuracy_meters: string | null;
  is_within_geofence: boolean | null;
  distance_meters: string | null;
  record_hash: string;
  previous_hash: string;
}

export interface HealthResponse {
  status: string;
  database: string;
  server_time_utc: string;
  server_time_local: string;
  timezone: string;
}

export interface GeoCoords {
  latitude: string;
  longitude: string;
  accuracy: string;
}

export const PUNCH_LABELS: Record<PunchType, string> = {
  ENTRADA: 'Entrada',
  SAIDA_INTERVALO: 'Saída Intervalo',
  RETORNO_INTERVALO: 'Retorno Intervalo',
  SAIDA: 'Saída',
};

export function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  });
}
