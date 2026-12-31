/**
 * ONE ROSTER ROW, AND NOTHING ELSE.
 *
 * The roster cache is read by the stale-cache reaper, which runs before the
 * first paint. It needs one function: turn a stored row into a RosterMember. It
 * used to import that from ClubRosterService, so every player downloaded the
 * whole roster service before the first screen (5kB gzipped of an initial load
 * that had reached its 320kB limit on 2026-12-30). The conversion lives here;
 * the service that reads the database stays with the screens that use it.
 *
 * Keep this file free of `supabase` and of any service import that is not
 * `import type`.
 */
import { normaliseRole } from '../types/clubRoles';
import type { RosterMember } from '../services/ClubRosterService';

/** PostgREST hands back `numeric` as a string. Make it a number, exactly once. */
export function num(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function nullableNum(value: unknown): number | null {
  return value === null || value === undefined ? null : num(value);
}

/** An unreadable metric must never be rendered as a verified zero. */
export function isMetric(value: unknown): boolean {
  return (
    (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
    Number.isFinite(Number(value))
  );
}

/** Exact decimal text from a `::text` column, or undefined when absent or malformed. */
export function decimalText(value: unknown): string | undefined {
  return typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())
    ? value.trim()
    : undefined;
}

/** The `<key>_text` twins a figure may carry: exact decimal text for display. */
export type ExactTwins<K extends string> = Partial<Record<`${K}_text`, string>>;

export const ROSTER_MONEY_KEYS = [
  'chip_balance',
  'player_wallet',
  'agent_wallet',
  'promo_wallet',
  'total_fees',
  'downline_fees',
] as const;

/**
 * Copy each well-formed `<key>_text` twin the server sent (Dan 2026-11-13: real
 * figures print whole). A twin only travels with a present number of the same
 * value, so a missing, malformed or redacted twin is simply left out and the
 * display falls back to the number.
 */
export function exactTwins<K extends string>(source: unknown, keys: readonly K[]): ExactTwins<K> {
  const row = (source && typeof source === 'object' ? source : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of keys) {
    if (typeof row[key] !== 'number') continue;
    const text = decimalText(row[`${key}_text`]);
    if (text !== undefined) out[`${key}_text`] = text;
  }
  return out as ExactTwins<K>;
}

/**
 * Exported so the page's sessionStorage cache can be run through the SAME
 * defaulting the network path gets. A blob written by an earlier build (before
 * a field existed) used to be cast straight to RosterMember and rendered, and
 * the first `.toLocaleString()` on the missing field white-screened the tab on
 * every load until the user closed it.
 */
export function mapRosterRow(row: Record<string, unknown>): RosterMember {
  return {
    user_id: String(row.user_id ?? ''),
    management_club_id: (row.management_club_id as string) ?? (row.home_club_id as string) ?? null,
    home_club_id: (row.home_club_id as string) ?? null,
    home_club_name: (row.home_club_name as string) ?? null,
    player_number: (row.player_number as string) ?? null,
    alias: (row.alias as string) || 'Unknown',
    username: (row.username as string) || '',
    display_name: (row.display_name as string) || '',
    avatar_url: (row.avatar_url as string) || null,
    role: normaliseRole(row.role),
    role_rank: num(row.role_rank),
    is_online: row.is_online === true,
    is_seated: row.is_seated === true,
    chip_balance: nullableNum(row.chip_balance),
    player_wallet: nullableNum(row.player_wallet),
    agent_wallet: nullableNum(row.agent_wallet),
    promo_wallet: nullableNum(row.promo_wallet),
    total_fees: nullableNum(row.total_fees),
    downline_fees: nullableNum(row.downline_fees),
    ...exactTwins(row, ROSTER_MONEY_KEYS),
    total_hands: nullableNum(row.total_hands),
    downline_direct: nullableNum(row.downline_direct),
    downline_total: nullableNum(row.downline_total),
    upline_user_id: (row.upline_user_id as string) ?? null,
    upline_name: (row.upline_name as string) ?? null,
    joined_at: (row.joined_at as string) ?? null,
    last_login: (row.last_login as string) ?? null,
    nickname: (row.nickname as string) ?? null,
    remark: (row.remark as string) ?? null,
    effective_rakeback_rate:
      row.can_view_financials === true &&
      isMetric(row.effective_rakeback_rate) &&
      Number(row.effective_rakeback_rate) >= 0 &&
      Number(row.effective_rakeback_rate) <= 1
        ? Number(row.effective_rakeback_rate)
        : null,
    can_view_financials: row.can_view_financials === true,
    can_view_notes: row.can_view_notes === true,
    in_viewer_downline: row.in_viewer_downline === true,
  };
}
