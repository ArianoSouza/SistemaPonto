import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { type ToastVariant, useToastStore } from '../../store/toastStore';

const VARIANT_STYLES: Record<
  ToastVariant,
  {
    icon: typeof CheckCircle2;
    iconClass: string;
    ringClass: string;
    barClass: string;
  }
> = {
  success: {
    icon: CheckCircle2,
    iconClass: 'text-emerald-600 bg-emerald-50',
    ringClass: 'border-emerald-200/80',
    barClass: 'bg-emerald-500',
  },
  error: {
    icon: XCircle,
    iconClass: 'text-rose-600 bg-rose-50',
    ringClass: 'border-rose-200/80',
    barClass: 'bg-rose-500',
  },
  warning: {
    icon: AlertTriangle,
    iconClass: 'text-amber-600 bg-amber-50',
    ringClass: 'border-amber-200/80',
    barClass: 'bg-amber-500',
  },
  info: {
    icon: Info,
    iconClass: 'text-blue-600 bg-blue-50',
    ringClass: 'border-blue-200/80',
    barClass: 'bg-blue-500',
  },
};

export function ToastViewport() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-full max-w-sm flex-col gap-2.5 px-4 sm:px-0"
    >
      {toasts.map((item) => {
        const meta = VARIANT_STYLES[item.variant];
        const Icon = meta.icon;
        return (
          <div
            key={item.id}
            role="status"
            className={`pointer-events-auto relative overflow-hidden rounded-2xl border bg-white/95 backdrop-blur-md p-3.5 shadow-[0_12px_32px_rgba(15,23,42,0.12)] animate-fade-up ${meta.ringClass}`}
          >
            <div className="flex items-start gap-3">
              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${meta.iconClass}`}>
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1 pt-0.5">
                <p className="text-sm font-semibold text-slate-900 leading-snug">{item.title}</p>
                {item.description && (
                  <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                    {item.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label="Fechar notificação"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="absolute inset-x-0 bottom-0 h-[2.5px] bg-slate-100">
              <div
                className={`h-full origin-left ${meta.barClass}`}
                style={{
                  animation: `toastProgress ${item.durationMs}ms linear forwards`,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
