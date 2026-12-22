import { create } from 'zustand';
import type { AuthUser } from '../api/types';

interface AuthState {
  accessToken: string | null;
  user: AuthUser | null;
  isHydrated: boolean;
  setSession: (accessToken: string, user: AuthUser) => void;
  clearSession: () => void;
  markHydrated: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  user: null,
  isHydrated: false,
  setSession: (accessToken, user) => set({ accessToken, user, isHydrated: true }),
  clearSession: () => set({ accessToken: null, user: null, isHydrated: true }),
  markHydrated: () => set({ isHydrated: true }),
}));
