import { create } from 'zustand';

export type ToastVariant = 'success' | 'error' | 'info' | 'warning';

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
  durationMs: number;
}

interface ToastState {
  toasts: ToastItem[];
  push: (toast: Omit<ToastItem, 'id' | 'durationMs'> & { durationMs?: number }) => string;
  dismiss: (id: string) => void;
  clear: () => void;
}

let seq = 0;
const timers = new Map<string, number>();

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: ({ title, description, variant, durationMs = 4500 }) => {
    const id = `toast-${Date.now()}-${++seq}`;
    const item: ToastItem = { id, title, description, variant, durationMs };
    set((state) => ({
      toasts: [...state.toasts.slice(-3), item],
    }));

    const timerId = window.setTimeout(() => {
      timers.delete(id);
      set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
    }, durationMs);
    timers.set(id, timerId);

    return id;
  },
  dismiss: (id) => {
    const timer = timers.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.delete(id);
    }
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
  },
  clear: () => {
    timers.forEach((timer) => window.clearTimeout(timer));
    timers.clear();
    set({ toasts: [] });
  },
}));

export const toast = {
  success: (title: string, description?: string, durationMs?: number) =>
    useToastStore.getState().push({ title, description, variant: 'success', durationMs }),
  error: (title: string, description?: string, durationMs = 6000) =>
    useToastStore.getState().push({ title, description, variant: 'error', durationMs }),
  info: (title: string, description?: string, durationMs?: number) =>
    useToastStore.getState().push({ title, description, variant: 'info', durationMs }),
  warning: (title: string, description?: string, durationMs = 5500) =>
    useToastStore.getState().push({ title, description, variant: 'warning', durationMs }),
};
