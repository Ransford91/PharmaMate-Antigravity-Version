export type NotificationVariant = 'success' | 'error' | 'warning' | 'info';

export interface NotificationInput {
  variant: NotificationVariant;
  title: string;
  message?: string;
  /** Override auto-dismiss duration in milliseconds. Set 0 for manual dismiss only. */
  durationMs?: number;
}

export interface NotificationItem {
  id: string;
  variant: NotificationVariant;
  title: string;
  message?: string;
  durationMs: number;
  createdAt: number;
}

export const DEFAULT_NOTIFICATION_DURATIONS: Record<NotificationVariant, number> = {
  success: 4000,
  info: 4000,
  warning: 6500,
  error: 6500,
};

export const MAX_VISIBLE_NOTIFICATIONS = 4;

export interface ClassifiedOperationError {
  variant: 'error' | 'warning';
  title: string;
  message: string;
  rawMessage: string;
  isUncertainTimeout: boolean;
  isNetworkError: boolean;
}

const TIMEOUT_PATTERN =
  /\b(timeout|timed\s*out|deadline\s*exceeded|statement\s*timeout|gateway\s*timeout|504|524|aborted|took\s*too\s*long)\b/i;

const NETWORK_PATTERN =
  /\b(failed\s*to\s*fetch|networkerror|network\s*request\s*failed|load\s*failed|err_internet_disconnected|err_network|fetch\s*failed|econnrefused|enotfound|offline|connection\s*lost)\b/i;

export function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message.trim();
  }
  if (typeof err === 'string') {
    return err.trim();
  }
  if (err && typeof err === 'object') {
    const record = err as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
    }
    if (typeof record.error_description === 'string' && record.error_description.trim()) {
      return record.error_description.trim();
    }
  }
  return '';
}

export function isUncertainTimeoutError(err: unknown): boolean {
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return true;
  }
  const msg = extractErrorMessage(err);
  return msg.length > 0 && TIMEOUT_PATTERN.test(msg);
}

export function isNetworkConnectionError(err: unknown): boolean {
  const msg = extractErrorMessage(err);
  return msg.length > 0 && NETWORK_PATTERN.test(msg);
}

/**
 * Classifies an operation error into an actionable notification payload.
 * Never masks database/validation causes behind generic success text,
 * and never claims success when a request times out with an uncertain outcome.
 */
export function classifyOperationError(
  err: unknown,
  actionLabel: string
): ClassifiedOperationError {
  const cleanAction = actionLabel.trim() || 'Operation';
  const rawMessage = extractErrorMessage(err);

  if (isUncertainTimeoutError(err)) {
    return {
      variant: 'warning',
      title: `${cleanAction} timed out — verify before retrying`,
      message:
        'The request timed out before confirmation was received. Refresh and verify whether the change was saved before retrying.',
      rawMessage,
      isUncertainTimeout: true,
      isNetworkError: false,
    };
  }

  if (isNetworkConnectionError(err)) {
    return {
      variant: 'error',
      title: `${cleanAction} failed`,
      message:
        'Network connection failed before the server confirmed the change. Check your internet connection and verify before retrying.',
      rawMessage,
      isUncertainTimeout: false,
      isNetworkError: true,
    };
  }

  return {
    variant: 'error',
    title: `${cleanAction} failed`,
    message: rawMessage || `Unable to complete ${cleanAction.toLowerCase()}. Please try again.`,
    rawMessage,
    isUncertainTimeout: false,
    isNetworkError: false,
  };
}

let notificationSequence = 0;

export function createNotificationItem(
  input: NotificationInput,
  now = Date.now()
): NotificationItem {
  notificationSequence += 1;
  const durationMs =
    typeof input.durationMs === 'number' && input.durationMs >= 0
      ? input.durationMs
      : DEFAULT_NOTIFICATION_DURATIONS[input.variant];

  return {
    id: `ntf_${now}_${notificationSequence}`,
    variant: input.variant,
    title: input.title.trim(),
    message: input.message?.trim() || undefined,
    durationMs,
    createdAt: now,
  };
}

export type NotificationAction =
  | { type: 'ADD'; item: NotificationItem }
  | { type: 'DISMISS'; id: string }
  | { type: 'CLEAR' };

export function notificationsReducer(
  state: NotificationItem[],
  action: NotificationAction
): NotificationItem[] {
  switch (action.type) {
    case 'ADD': {
      // Avoid stacking exact duplicate active notifications back-to-back
      const withoutExactDup = state.filter(
        (existing) =>
          !(
            existing.variant === action.item.variant &&
            existing.title === action.item.title &&
            existing.message === action.item.message
          )
      );
      const next = [...withoutExactDup, action.item];
      if (next.length > MAX_VISIBLE_NOTIFICATIONS) {
        return next.slice(next.length - MAX_VISIBLE_NOTIFICATIONS);
      }
      return next;
    }
    case 'DISMISS':
      return state.filter((item) => item.id !== action.id);
    case 'CLEAR':
      return [];
    default:
      return state;
  }
}
