/**
 * The "Protect Your Club" prompt's rules (2026-12-11): which paths are staff
 * areas, and the once-per-Chicago-day marker. No React here, so the prompt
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

export type KeyStore = Pick<Storage, 'getItem' | 'setItem'>;

export function promptedToday(store: KeyStore | null, userId: string, day: string): boolean {
  try {
    return store?.getItem(PROMPT_KEY_PREFIX + userId) === day;
  } catch {
    return false;
  }
}

export function markPrompted(store: KeyStore | null, userId: string, day: string): void {
  try {
    store?.setItem(PROMPT_KEY_PREFIX + userId, day);
  } catch {
    /* private mode: it may show again, which is harmless */
  }
}
