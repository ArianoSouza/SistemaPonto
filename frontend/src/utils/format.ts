import type { LiveEmployeeStatus, PunchType } from '../api/types';

export function formatMinutes(totalMinutes: number, showSign = false): string {
  const sign = totalMinutes < 0 ? '-' : showSign && totalMinutes > 0 ? '+' : '';
  const abs = Math.abs(totalMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${String(h).padStart(2, '0')}h${String(m).padStart(2, '0')}`;
}

export function formatCurrencyBRL(value: string | number): string {
  const num = typeof value === 'string' ? Number(value) : value;
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number.isFinite(num) ? num : 0);
}

export function formatTimeShort(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  return dt.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  });
}

export function formatDateBR(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  if (!y || !m || !d) return dateStr;
  return `${d}/${m}/${y}`;
}

export const PUNCH_LABELS: Record<PunchType, string> = {
  ENTRADA: 'Entrada',
  SAIDA_INTERVALO: 'Saída Intervalo',
  RETORNO_INTERVALO: 'Retorno Intervalo',
  SAIDA: 'Saída',
};

export const STATUS_META: Record<
  LiveEmployeeStatus,
  { label: string; badgeClass: string; dotClass: string }
> = {
  EM_EXPEDIENTE: {
    label: 'Em expediente',
    badgeClass: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
    dotClass: 'bg-emerald-500',
  },
  EM_INTERVALO: {
    label: 'Em intervalo',
    badgeClass: 'bg-amber-50 text-amber-700 ring-amber-600/20',
    dotClass: 'bg-amber-500',
  },
  ENCERRADO: {
    label: 'Encerrado',
    badgeClass: 'bg-slate-100 text-slate-700 ring-slate-500/20',
    dotClass: 'bg-slate-500',
  },
  ATRASADO: {
    label: 'Atrasado',
    badgeClass: 'bg-rose-50 text-rose-700 ring-rose-600/20',
    dotClass: 'bg-rose-500',
  },
  AUSENTE: {
    label: 'Ausente',
    badgeClass: 'bg-red-50 text-red-700 ring-red-600/20',
    dotClass: 'bg-red-500',
  },
  FOLGA: {
    label: 'Folga',
    badgeClass: 'bg-sky-50 text-sky-700 ring-sky-600/20',
    dotClass: 'bg-sky-500',
  },
};
