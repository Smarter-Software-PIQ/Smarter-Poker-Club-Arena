/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  CLUB MINIMUM CASHOUT SETTING (owner 2026-12-19)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The Midway Union standard minimum cashout is 50 chips (inherited by every
 * club inside the union unless the club sets its own amount). Clubs may set
 * any finite two-decimal minimum cashout (0 disables the minimum) or reset
 * back to the union/platform standard.
 *
 * The database enforces the live minimum atomically inside
 * fn_cashier_cashout_transition on new hold requests; this module only reads
 * the club setting for display and forwards staff updates to
 * fn_set_club_min_cashout.
 */
import { supabase } from './supabase';
import { isUUID, resolveClubUUID } from '../utils/clubIdResolver';
import { formatWalletChips } from '../utils/format';

export const DEFAULT_MIN_CASHOUT = 50;
export const MAX_MIN_CASHOUT = 1_000_000_000;

export type ClubMinCashoutSource = 'club' | 'union_default' | 'standard_default';

export interface ClubMinCashoutSetting {
  clubId: string;
  minCashout: number;
  clubMinCashout: number | null;
  defaultMinCashout: number;
  source: ClubMinCashoutSource;
  inUnion: boolean;
  canEdit: boolean;
}

function finiteNonNegative(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_MIN_CASHOUT) return null;
  const rounded = Math.round(n * 100) / 100;
  return Math.abs(n - rounded) < 1e-9 ? rounded : null;
}

/** Parse fn_club_min_cashout_setting's answer; null when refused or malformed. */
export function parseClubMinCashoutSetting(data: unknown): ClubMinCashoutSetting | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  const minCashout = finiteNonNegative(row.min_cashout);
  const defaultMinCashout = finiteNonNegative(row.default_min_cashout) ?? DEFAULT_MIN_CASHOUT;
  if (minCashout === null) return null;
  const clubMinCashout =
    row.club_min_cashout === null || row.club_min_cashout === undefined
      ? null
      : finiteNonNegative(row.club_min_cashout);
  if (
    row.club_min_cashout !== null &&
    row.club_min_cashout !== undefined &&
    clubMinCashout === null
  ) {
    return null;
  }
  const source: ClubMinCashoutSource =
    row.source === 'club' || row.source === 'union_default' || row.source === 'standard_default'
      ? row.source
      : clubMinCashout !== null
        ? 'club'
        : row.in_union === true
          ? 'union_default'
          : 'standard_default';
  return {
    clubId: typeof row.club_id === 'string' ? row.club_id : '',
    minCashout,
    clubMinCashout,
    defaultMinCashout,
    source,
    inUnion: row.in_union === true,
    canEdit: row.can_edit === true,
  };
}

/** Read the club's effective minimum cashout setting; null when unavailable. */
export async function readClubMinCashoutSetting(
  clubId: string,
  signal?: AbortSignal
): Promise<ClubMinCashoutSetting | null> {
  if (!clubId) return null;
  try {
    const resolved = isUUID(clubId) ? clubId : await resolveClubUUID(clubId);
    if (!isUUID(resolved)) return null;
    const request = supabase.rpc('fn_club_min_cashout_setting', { p_club_id: resolved });
    const { data, error } = await (signal ? request.abortSignal(signal) : request);
    if (error) return null;
    return parseClubMinCashoutSetting(data);
  } catch {
    return null;
  }
}

/** Validate a typed club minimum cashout input (0 means no minimum; up to 2 decimals). */
export function parseClubMinCashoutInput(
  raw: string
): { ok: true; amount: number } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim().replace(/,/g, '');
  if (!trimmed) {
    return { ok: false, error: 'Enter A Minimum Cash Out Amount (0 For No Minimum).' };
  }
  const decimal = /^(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))$/.exec(trimmed);
  if (!decimal) {
    return { ok: false, error: 'Enter Digits Only, With Up To Two Decimals.' };
  }
  const fraction = decimal[2] ?? decimal[3] ?? '';
  if (/[1-9]/.test(fraction.slice(2))) {
    return { ok: false, error: 'Enter An Amount In Whole Cents.' };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount < 0) {
    return { ok: false, error: 'Minimum Cash Out Cannot Be Negative.' };
  }
  if (amount > MAX_MIN_CASHOUT) {
    return { ok: false, error: 'Minimum Cash Out Exceeds The Allowed Limit.' };
  }
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents / 100 !== amount) {
    return { ok: false, error: 'Enter An Amount In Whole Cents.' };
  }
  return { ok: true, amount };
}

export function clubMinCashoutRefusalText(reason: string): string {
  switch (reason) {
    case 'not_a_club_admin':
      return 'Only A Club Owner, Co-Owner Or Admin Can Change This.';
    case 'not_signed_in':
      return 'You Are Signed Out. Sign In Again To Change This.';
    case 'club_not_found':
      return 'That Club No Longer Exists.';
    case 'invalid_amount':
      return 'Enter A Valid Minimum Cash Out Amount (0 Or Higher, Up To Two Decimals).';
    default:
      return 'The Minimum Cash Out Setting Could Not Be Saved. Nothing Changed.';
  }
}

export function formatBelowMinCashoutMessage(minAmount: number | null): string {
  if (minAmount !== null && Number.isFinite(minAmount) && minAmount > 0) {
    return `Minimum Cash Out Is ${formatWalletChips(minAmount)} Chips.`;
  }
  return 'Amount Is Below This Club Minimum Cash Out.';
}

/** Resolve effective minimum cashout from already-loaded clubs.settings / unions.settings rows. */
export function resolveMinCashoutFromSettings(
  clubSettings: unknown,
  unionSettings?: unknown
): number {
  if (clubSettings && typeof clubSettings === 'object' && !Array.isArray(clubSettings)) {
    const clubVal = finiteNonNegative((clubSettings as Record<string, unknown>).min_cashout);
    if (clubVal !== null) return clubVal;
  }
  if (unionSettings && typeof unionSettings === 'object' && !Array.isArray(unionSettings)) {
    const unionVal = finiteNonNegative((unionSettings as Record<string, unknown>).min_cashout);
    if (unionVal !== null) return unionVal;
  }
  return DEFAULT_MIN_CASHOUT;
}
