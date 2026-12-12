/**
 * The "Protect Your Club" prompt's rules (2026-12-11, updated 2026-12-12):
 * which paths are staff areas, the once-per-Chicago-day cap, and the permanent
 * opt-out recorded when the user clicks "No". No React here, so the prompt
 * component file exports only components and the gate stays tiny.
 */
/** The staff areas, by path (the same list StaffTwoFactorPromptGate.tsx lazy-loads this file for). */
export const STAFF_AREA =
  /^\/(?:clubs\/[^/]+\/(?:operations|finance|control|members|settings|cashier|data|applicants|agents|table-management|change-history|roster-export|settlement|agent-dashboard)|cashier|admin|agent-management)(?:\/|$)/;

export function isStaffArea(pathname: string): boolean {
  return STAFF_AREA.test(String(pathname || ''));
}

/** The calendar day in Chicago, YYYY-MM-DD: the prompt shows at most once per day. */
export function promptDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export const PROMPT_KEY_PREFIX = 'ca.staffTwoFactorPrompt.';
export const PROMPT_DECLINED_VALUE = 'declined';

export type KeyStore = Pick<Storage, 'getItem' | 'setItem'>;

/** Per-store in-memory fallback when setItem throws (e.g. strict private mode / full quota). */
const fallbackDeclinedByStore = new WeakMap<KeyStore, Set<string>>();

function rememberFallbackDecline(store: KeyStore, userId: string): void {
  let set = fallbackDeclinedByStore.get(store);
  if (!set) {
    set = new Set<string>();
    fallbackDeclinedByStore.set(store, set);
  }
  set.add(userId);
}

export function promptDeclined(store: KeyStore | null, userId: string): boolean {
  if (!userId) return false;
  if (store && fallbackDeclinedByStore.get(store)?.has(userId)) return true;
  try {
    return store?.getItem(PROMPT_KEY_PREFIX + userId) === PROMPT_DECLINED_VALUE;
  } catch {
    return false;
  }
}

export function markPromptDeclined(store: KeyStore | null, userId: string): void {
  if (!userId) return;
  try {
    store?.setItem(PROMPT_KEY_PREFIX + userId, PROMPT_DECLINED_VALUE);
  } catch {
    if (store) rememberFallbackDecline(store, userId);
  }
}

export function promptedToday(store: KeyStore | null, userId: string, day: string): boolean {
  if (!userId) return false;
  try {
    return store?.getItem(PROMPT_KEY_PREFIX + userId) === day;
  } catch {
    return false;
  }
}

export function shouldSkipPrompt(store: KeyStore | null, userId: string, day: string): boolean {
  if (!userId) return false;
  if (store && fallbackDeclinedByStore.get(store)?.has(userId)) return true;
  try {
    const stored = store?.getItem(PROMPT_KEY_PREFIX + userId);
    return stored === PROMPT_DECLINED_VALUE || stored === day;
  } catch {
    return false;
  }
}

export function safeLocalStore(): KeyStore | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function hasOpenModalDialog(): boolean {
  try {
    return (
      typeof document !== 'undefined' && Boolean(document.querySelector('[aria-modal="true"]'))
    );
  } catch {
    return false;
  }
}

export function markPrompted(store: KeyStore | null, userId: string, day: string): void {
  if (!userId) return;
  try {
    if (store?.getItem(PROMPT_KEY_PREFIX + userId) === PROMPT_DECLINED_VALUE) return;
    store?.setItem(PROMPT_KEY_PREFIX + userId, day);
  } catch {
    /* private mode: it may show again, which is harmless */
  }
}
