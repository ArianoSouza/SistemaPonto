import {
  clearStoredSession,
  getSavedRefreshToken,
  getSavedServerUrl,
  normalizeServerUrl,
  saveRefreshToken,
  saveUser,
} from './storage';
import type {
  AuthUser,
  HealthResponse,
  PunchType,
  TimeEntry,
  TokenResponse,
  TotemFacialIdentifyInfo,
  TotemIdentifyInfo,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let inMemoryAccessToken: string | null = null;
let refreshInFlight: Promise<TokenResponse | null> | null = null;

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

function buildUrl(path: string, customBase?: string): string {
  const base = normalizeServerUrl(customBase || getSavedServerUrl());
  return `${base}/api/v1${path}`;
}

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === 'string') return data.detail;
    if (Array.isArray(data?.detail)) {
      return data.detail.map((d: { msg?: string }) => d.msg || '').filter(Boolean).join('; ');
    }
  } catch {
    // ignore
  }
  return `Erro HTTP ${res.status}`;
}

export async function testServerConnection(serverUrl: string): Promise<HealthResponse> {
  const url = buildUrl('/health', serverUrl);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw new ApiError(
      0,
      'Não foi possível conectar ao servidor. Verifique o IP, a porta (ex.: :3000) e o Wi-Fi.'
    );
  }
  if (!res.ok) {
    throw new ApiError(res.status, await parseErrorMessage(res));
  }
  return (await res.json()) as HealthResponse;
}

export async function getServerHealth(): Promise<HealthResponse> {
  return testServerConnection(getSavedServerUrl());
}

export async function refreshSession(): Promise<TokenResponse | null> {
  const storedRefresh = getSavedRefreshToken();
  if (!storedRefresh) {
    inMemoryAccessToken = null;
    clearStoredSession();
    return null;
  }

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await fetch(buildUrl('/auth/refresh'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Client-Type': 'mobile-totem',
          },
          body: JSON.stringify({ refresh_token: storedRefresh }),
        });
        if (!res.ok) {
          inMemoryAccessToken = null;
          clearStoredSession();
          return null;
        }
        const data = (await res.json()) as TokenResponse;
        if (data.user.role !== 'TOTEM') {
          inMemoryAccessToken = null;
          clearStoredSession();
          return null;
        }
        inMemoryAccessToken = data.access_token;
        if (data.refresh_token) {
          saveRefreshToken(data.refresh_token);
        }
        saveUser(data.user);
        return data;
      } catch {
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

async function apiFetch<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const headers: Record<string, string> = {
    'X-Client-Type': 'mobile-totem',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (inMemoryAccessToken) {
    headers.Authorization = `Bearer ${inMemoryAccessToken}`;
  }

  let res: Response;
  try {
    res = await fetch(buildUrl(path), { ...init, headers });
  } catch {
    throw new ApiError(
      0,
      'Falha de conexão com o servidor. Confira se o Wi-Fi e o PC servidor estão ativos.'
    );
  }

  if (res.status === 401 && retry) {
    const refreshed = await refreshSession();
    if (refreshed?.access_token) {
      return apiFetch<T>(path, init, false);
    }
  }

  if (!res.ok) {
    throw new ApiError(res.status, await parseErrorMessage(res));
  }

  return (await res.json()) as T;
}

export async function loginTotem(email: string, password: string): Promise<AuthUser> {
  const res = await fetch(buildUrl('/auth/login'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Client-Type': 'mobile-totem',
    },
    body: JSON.stringify({ email, password }),
  }).catch(() => {
    throw new ApiError(
      0,
      'Não foi possível conectar ao servidor. Verifique o endereço configurado e o Wi-Fi.'
    );
  });

  if (!res.ok) {
    throw new ApiError(res.status, await parseErrorMessage(res));
  }

  const data = (await res.json()) as TokenResponse;
  if (data.user.role !== 'TOTEM') {
    if (data.refresh_token) {
      await fetch(buildUrl('/auth/logout'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: data.refresh_token }),
      }).catch(() => {});
    }
    throw new ApiError(
      403,
      `Este aplicativo é exclusivo para contas com perfil TOTEM (sua conta tem perfil ${data.user.role}).`
    );
  }

  inMemoryAccessToken = data.access_token;
  saveRefreshToken(data.refresh_token ?? null);
  saveUser(data.user);
  return data.user;
}

export async function logoutTotem(): Promise<void> {
  const storedRefresh = getSavedRefreshToken();
  try {
    await fetch(buildUrl('/auth/logout'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Type': 'mobile-totem',
      },
      body: JSON.stringify({ refresh_token: storedRefresh }),
    });
  } catch {
    // ignore network error on logout
  } finally {
    inMemoryAccessToken = null;
    clearStoredSession();
  }
}

export function identifyByPin(pin: string): Promise<TotemIdentifyInfo> {
  return apiFetch<TotemIdentifyInfo>('/punches/totem/identify', {
    method: 'POST',
    body: JSON.stringify({ pin }),
  });
}

export function identifyByFace(image_base64: string): Promise<TotemFacialIdentifyInfo> {
  return apiFetch<TotemFacialIdentifyInfo>('/punches/totem/identify-facial', {
    method: 'POST',
    body: JSON.stringify({ image_base64 }),
  });
}

export function punchWithPin(payload: {
  pin: string;
  expected_user_id: string;
  latitude: string;
  longitude: string;
  geo_accuracy_meters?: string;
  entry_type?: PunchType;
  client_reported_at?: string;
}): Promise<TimeEntry> {
  return apiFetch<TimeEntry>('/punches/pin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function punchWithFace(payload: {
  facial_confirmation_token: string;
  expected_user_id: string;
  latitude: string;
  longitude: string;
  geo_accuracy_meters?: string;
  entry_type?: PunchType;
  client_reported_at?: string;
}): Promise<TimeEntry> {
  return apiFetch<TimeEntry>('/punches/facial', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
