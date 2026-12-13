/**
 * Chat/conversation notifications belong in Messenger, never in the
 * Notifications inbox, dropdown, or bell unread count.
 *
 * `new_message` rows remain in `public.notifications` so Realtime live-message
 * alerts (`MessageAlertsHost`) and Web Push keep working, while every
 * Notifications list/badge surface excludes them.
 */
export const CHAT_MESSAGE_NOTIFICATION_TYPES = [
  'new_message',
  'message',
  'messenger_message',
  'direct_message',
] as const;

const CHAT_MESSAGE_NOTIFICATION_TYPE_SET: ReadonlySet<string> = new Set(
  CHAT_MESSAGE_NOTIFICATION_TYPES
);

export const CHAT_MESSAGE_TYPE_EXCLUSION_OR = `type.is.null,type.not.in.(${CHAT_MESSAGE_NOTIFICATION_TYPES.join(',')})`;

export function isChatMessageNotificationType(type: unknown): boolean {
  if (typeof type !== 'string') return false;
  return CHAT_MESSAGE_NOTIFICATION_TYPE_SET.has(type.trim().toLowerCase());
}

/**
 * TRANSFER RECORDED RECEIPTS ARE HISTORY ONLY (owner, 2026-12-03).
 *
 * Dan's rule: a "Transfer Recorded" receipt (for example a Rakeback Transfer
 * Recorded copy of a paid invoice) belongs in history, never in push or the
 * bell. The database writes those copies as `accounting_invoice_detail`, already
 * read, and row level security keeps them out of every list read. The bell's
 * live INSERT handler is the one path that saw a row before any list read did,
 * and it counted every row as unread, so it drops these too.
 */
export const HISTORY_ONLY_NOTIFICATION_TYPES = ['accounting_invoice_detail'] as const;

const HISTORY_ONLY_NOTIFICATION_TYPE_SET: ReadonlySet<string> = new Set(
  HISTORY_ONLY_NOTIFICATION_TYPES
);

export function isHistoryOnlyNotificationType(type: unknown): boolean {
  if (typeof type !== 'string') return false;
  return HISTORY_ONLY_NOTIFICATION_TYPE_SET.has(type.trim().toLowerCase());
}

/**
 * Push-only alerts (e.g. tournament_blinding_off) are delivered via push but
 * kept out of the bell/inbox badge, matching World Hub deliveryPolicy.mjs.
 */
export const PUSH_ONLY_NOTIFICATION_TYPES = ['tournament_blinding_off'] as const;

const PUSH_ONLY_NOTIFICATION_TYPE_SET: ReadonlySet<string> = new Set(PUSH_ONLY_NOTIFICATION_TYPES);

export function isPushOnlyNotificationType(type: unknown): boolean {
  if (typeof type !== 'string') return false;
  return PUSH_ONLY_NOTIFICATION_TYPE_SET.has(type.trim().toLowerCase());
}

export const BELL_HIDDEN_NON_CHAT_EXCLUSION_OR = `type.is.null,type.not.in.(${[
  ...HISTORY_ONLY_NOTIFICATION_TYPES,
  ...PUSH_ONLY_NOTIFICATION_TYPES,
].join(',')})`;

/**
 * True when a live notification row must not enter the bell: chat rows live
 * in Messenger, history-only receipts live in history, push-only alerts stay
 * out of the bell, and a row written already read (either read or is_read) is
 * never a new alert.
 */
export function isKeptOutOfTheBell(
  row: { type?: unknown; read?: unknown; is_read?: unknown } | null | undefined
): boolean {
  if (!row) return true;
  return (
    isChatMessageNotificationType(row.type) ||
    isHistoryOnlyNotificationType(row.type) ||
    isPushOnlyNotificationType(row.type) ||
    row.read === true ||
    row.is_read === true
  );
}
