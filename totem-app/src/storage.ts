import type { AuthUser } from './types';

const SERVER_URL_KEY = 'pontosync_totem_server_url';
const REFRESH_TOKEN_KEY = 'pontosync_totem_refresh_token';
const USER_KEY = 'pontosync_totem_user';

export const DEFAULT_SERVER_URL = 'http://192.168.1.24:3000';

export function normalizeServerUrl(raw: string): string {
  let clean = raw.trim().replace(/\/+$/, '');
  if (!clean) return DEFAULT_SERVER_URL;
  if (!/^https?:\/\//i.test(clean)) {
    clean = `http://${clean}`;
  }
  return clean;
}

export function getSavedServerUrl(): string {
  return localStorage.getItem(SERVER_URL_KEY) || DEFAULT_SERVER_URL;
}

export function saveServerUrl(url: string): string {
  const normalized = normalizeServerUrl(url);
  localStorage.setItem(SERVER_URL_KEY, normalized);
  return normalized;
}

export function getSavedRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function saveRefreshToken(token: string | null): void {
  if (token) {
    localStorage.setItem(REFRESH_TOKEN_KEY, token);
  } else {
    localStorage.removeItem(REFRESH_TOKEN_KEY);
  }
}

export function getSavedUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export function saveUser(user: AuthUser | null): void {
  if (user) {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(USER_KEY);
  }
}

export function clearStoredSession(): void {
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}
