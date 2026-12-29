import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from 'lucide-react';
import type {
  NotificationItem,
  NotificationVariant,
} from '../lib/notifications';

interface NotificationViewportProps {
  notifications: NotificationItem[];
  onDismiss: (id: string) => void;
  onPauseTimer: (id: string) => void;
  onResumeTimer: (id: string) => void;
}

const VARIANT_STYLES: Record<
  NotificationVariant,
  {
    icon: typeof CheckCircle2;
    container: string;
    accentBar: string;
    iconWrap: string;
    title: string;
    message: string;
    closeBtn: string;
  }
> = {
  success: {
    icon: CheckCircle2,
    container:
      'border-emerald-200/90 bg-white/95 shadow-emerald-950/10 dark:border-emerald-800/80 dark:bg-slate-900/95 dark:shadow-black/50',
    accentBar: 'bg-emerald-500 dark:bg-emerald-400',
    iconWrap:
      'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/90 dark:text-emerald-300',
    title: 'text-slate-900 dark:text-slate-100',
    message: 'text-slate-600 dark:text-slate-300',
    closeBtn:
      'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100',
  },
  error: {
    icon: AlertCircle,
    container:
      'border-red-200/90 bg-white/95 shadow-red-950/10 dark:border-red-800/80 dark:bg-slate-900/95 dark:shadow-black/50',
    accentBar: 'bg-red-600 dark:bg-red-500',
    iconWrap: 'bg-red-100 text-red-700 dark:bg-red-950/90 dark:text-red-300',
    title: 'text-slate-900 dark:text-slate-100',
    message: 'text-slate-600 dark:text-slate-300',
    closeBtn:
      'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100',
  },
  warning: {
    icon: AlertTriangle,
    container:
      'border-amber-200/90 bg-white/95 shadow-amber-950/10 dark:border-amber-700/80 dark:bg-slate-900/95 dark:shadow-black/50',
    accentBar: 'bg-amber-500 dark:bg-amber-400',
    iconWrap:
      'bg-amber-100 text-amber-800 dark:bg-amber-950/90 dark:text-amber-300',
    title: 'text-slate-900 dark:text-slate-100',
    message: 'text-slate-600 dark:text-slate-300',
    closeBtn:
      'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100',
  },
  info: {
    icon: Info,
    container:
      'border-teal-200/90 bg-white/95 shadow-teal-950/10 dark:border-teal-800/80 dark:bg-slate-900/95 dark:shadow-black/50',
    accentBar: 'bg-teal-600 dark:bg-teal-400',
    iconWrap:
      'bg-teal-100 text-teal-700 dark:bg-teal-950/90 dark:text-teal-300',
    title: 'text-slate-900 dark:text-slate-100',
    message: 'text-slate-600 dark:text-slate-300',
    closeBtn:
      'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100',
  },
};

export function NotificationViewport({
  notifications,
  onDismiss,
  onPauseTimer,
  onResumeTimer,
}: NotificationViewportProps) {
  if (notifications.length === 0) return null;

  return (
    <div
      aria-label="Notifications"
      className="pointer-events-none fixed inset-x-3 top-4 z-[100] flex flex-col gap-2.5 print:hidden sm:inset-x-auto sm:right-5 sm:top-5 sm:w-[400px]"
    >
      {notifications.map((item) => {
        const style = VARIANT_STYLES[item.variant];
        const Icon = style.icon;
        const isUrgent = item.variant === 'error' || item.variant === 'warning';

        return (
          <div
            key={item.id}
            role={isUrgent ? 'alert' : 'status'}
            aria-live={isUrgent ? 'assertive' : 'polite'}
            aria-atomic="true"
            onMouseEnter={() => onPauseTimer(item.id)}
            onMouseLeave={() => onResumeTimer(item.id)}
            onFocus={() => onPauseTimer(item.id)}
            onBlur={() => onResumeTimer(item.id)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                onDismiss(item.id);
              }
            }}
            className={`toast-enter pointer-events-auto relative flex items-start gap-3 overflow-hidden rounded-2xl border p-3.5 pl-4 shadow-xl backdrop-blur-md transition ${style.container}`}
          >
            <span
              aria-hidden="true"
              className={`absolute inset-y-0 left-0 w-1.5 ${style.accentBar}`}
            />

            <div
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${style.iconWrap}`}
            >
              <Icon className="h-4.5 w-4.5" aria-hidden="true" />
            </div>

            <div className="min-w-0 flex-1 pt-0.5">
              <p className={`text-sm font-extrabold leading-snug ${style.title}`}>
                {item.title}
              </p>
              {item.message && (
                <p
                  className={`mt-0.5 text-xs font-medium leading-relaxed ${style.message}`}
                >
                  {item.message}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => onDismiss(item.id)}
              aria-label={`Dismiss notification: ${item.title}`}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg outline-none transition focus-visible:ring-2 focus-visible:ring-teal-500 ${style.closeBtn}`}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
