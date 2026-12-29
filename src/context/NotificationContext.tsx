import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { NotificationViewport } from '../components/NotificationViewport';
import {
  classifyOperationError,
  createNotificationItem,
  notificationsReducer,
  type ClassifiedOperationError,
  type NotificationInput,
  type NotificationItem,
} from '../lib/notifications';

interface NotificationOptions {
  durationMs?: number;
}

export interface NotificationContextValue {
  notifications: NotificationItem[];
  notify: (input: NotificationInput) => string;
  success: (title: string, message?: string, options?: NotificationOptions) => string;
  error: (title: string, message?: string, options?: NotificationOptions) => string;
  warning: (title: string, message?: string, options?: NotificationOptions) => string;
  info: (title: string, message?: string, options?: NotificationOptions) => string;
  notifyError: (actionLabel: string, err: unknown) => ClassifiedOperationError;
  dismiss: (id: string) => void;
  clearAll: () => void;
}

interface TimerMeta {
  timerId: ReturnType<typeof setTimeout> | null;
  remainingMs: number;
  startedAt: number;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [notifications, dispatch] = useReducer(notificationsReducer, []);
  const timersRef = useRef<Map<string, TimerMeta>>(new Map());

  const clearTimer = useCallback((id: string) => {
    const meta = timersRef.current.get(id);
    if (meta?.timerId) {
      clearTimeout(meta.timerId);
    }
    timersRef.current.delete(id);
  }, []);

  const dismiss = useCallback(
    (id: string) => {
      clearTimer(id);
      dispatch({ type: 'DISMISS', id });
    },
    [clearTimer]
  );

  const startTimer = useCallback(
    (id: string, durationMs: number) => {
      if (durationMs <= 0) return;
      const existing = timersRef.current.get(id);
      if (existing?.timerId) {
        clearTimeout(existing.timerId);
      }
      const timerId = setTimeout(() => {
        timersRef.current.delete(id);
        dispatch({ type: 'DISMISS', id });
      }, durationMs);

      timersRef.current.set(id, {
        timerId,
        remainingMs: durationMs,
        startedAt: Date.now(),
      });
    },
    []
  );

  const pauseTimer = useCallback((id: string) => {
    const meta = timersRef.current.get(id);
    if (!meta || !meta.timerId) return;
    clearTimeout(meta.timerId);
    const elapsed = Date.now() - meta.startedAt;
    timersRef.current.set(id, {
      timerId: null,
      remainingMs: Math.max(800, meta.remainingMs - elapsed),
      startedAt: Date.now(),
    });
  }, []);

  const resumeTimer = useCallback(
    (id: string) => {
      const meta = timersRef.current.get(id);
      if (!meta || meta.timerId) return;
      startTimer(id, meta.remainingMs);
    },
    [startTimer]
  );

  const clearAll = useCallback(() => {
    for (const meta of timersRef.current.values()) {
      if (meta.timerId) clearTimeout(meta.timerId);
    }
    timersRef.current.clear();
    dispatch({ type: 'CLEAR' });
  }, []);

  // Clean up orphaned timers when older notifications are evicted from queue
  useEffect(() => {
    const activeIds = new Set(notifications.map((n) => n.id));
    for (const id of timersRef.current.keys()) {
      if (!activeIds.has(id)) {
        clearTimer(id);
      }
    }
  }, [notifications, clearTimer]);

  useEffect(() => {
    const map = timersRef.current;
    return () => {
      for (const meta of map.values()) {
        if (meta.timerId) clearTimeout(meta.timerId);
      }
      map.clear();
    };
  }, []);

  const notify = useCallback(
    (input: NotificationInput): string => {
      const item = createNotificationItem(input);
      dispatch({ type: 'ADD', item });
      startTimer(item.id, item.durationMs);
      return item.id;
    },
    [startTimer]
  );

  const success = useCallback(
    (title: string, message?: string, options?: NotificationOptions) =>
      notify({ variant: 'success', title, message, durationMs: options?.durationMs }),
    [notify]
  );

  const error = useCallback(
    (title: string, message?: string, options?: NotificationOptions) =>
      notify({ variant: 'error', title, message, durationMs: options?.durationMs }),
    [notify]
  );

  const warning = useCallback(
    (title: string, message?: string, options?: NotificationOptions) =>
      notify({ variant: 'warning', title, message, durationMs: options?.durationMs }),
    [notify]
  );

  const info = useCallback(
    (title: string, message?: string, options?: NotificationOptions) =>
      notify({ variant: 'info', title, message, durationMs: options?.durationMs }),
    [notify]
  );

  const notifyError = useCallback(
    (actionLabel: string, err: unknown): ClassifiedOperationError => {
      const classified = classifyOperationError(err, actionLabel);
      notify({
        variant: classified.variant,
        title: classified.title,
        message: classified.message,
      });
      return classified;
    },
    [notify]
  );

  const value = useMemo<NotificationContextValue>(
    () => ({
      notifications,
      notify,
      success,
      error,
      warning,
      info,
      notifyError,
      dismiss,
      clearAll,
    }),
    [notifications, notify, success, error, warning, info, notifyError, dismiss, clearAll]
  );

  return (
    <NotificationContext.Provider value={value}>
      {children}
      <NotificationViewport
        notifications={notifications}
        onDismiss={dismiss}
        onPauseTimer={pauseTimer}
        onResumeTimer={resumeTimer}
      />
    </NotificationContext.Provider>
  );
}

export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error('useNotifications must be used inside a NotificationProvider.');
  }
  return ctx;
}
