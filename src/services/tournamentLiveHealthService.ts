/**
 * The owner's live tournament health read (owner order, 2026-12-30).
 *
 * One database call, fn_ca_tournament_live_health, returns every RUNNING
 * tournament the caller runs with its verdict. The database decides who may
 * see a row and what is frozen; this only reads the answer into one shape and
 * says how to print a time. Nothing here writes.
 */
import { supabase } from '../lib/supabase';

/** One read per refresh, and no faster than this. */
export const HEALTH_REFRESH_MS = 15_000;
export const HEALTH_FUNCTION = 'fn_ca_tournament_live_health';

export type TournamentHealthVerdict = 'frozen' | 'slow' | 'break' | 'starting' | 'healthy';

export interface TournamentHealth {
  tournamentId: string;
  name: string;
  clubName: string;
  tablesTotal: number;
  tablesDealing: number;
  lastHandAt: string | null;
  playersLeft: number;
  /** The level as players read it: the stored level counts from zero. */
  level: number;
  levelStartedAt: string | null;
  lastKnockoutAt: string | null;
  unrankedBusted: number;
  oldestUnrankedMinutes: number | null;
  health: TournamentHealthVerdict;
  reason: string;
  windowSeconds: number;
}

export type HealthAnswer =
  | { ok: true; events: TournamentHealth[]; readAt: string }
  | { ok: false; message: string };

const VERDICTS: readonly TournamentHealthVerdict[] = [
  'frozen',
  'slow',
  'break',
  'starting',
  'healthy',
];
const num = (value: unknown, fallback = 0): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

export function readTournamentHealth(row: Record<string, unknown>): TournamentHealth {
  const verdict = String(row.health ?? '') as TournamentHealthVerdict;
  return {
    tournamentId: String(row.tournament_id ?? ''),
    name: text(row.tournament_name) ?? 'Tournament',
    clubName: text(row.club_name) ?? '',
    tablesTotal: num(row.tables_total),
    tablesDealing: num(row.tables_dealing),
    lastHandAt: text(row.last_hand_at),
    playersLeft: num(row.players_left),
    level: num(row.current_level) + 1,
    levelStartedAt: text(row.level_started_at),
    lastKnockoutAt: text(row.last_knockout_at),
    unrankedBusted: num(row.unranked_busted),
    oldestUnrankedMinutes:
      row.oldest_unranked_minutes == null ? null : num(row.oldest_unranked_minutes),
    // An answer this page cannot read is never shown as healthy.
    health: VERDICTS.includes(verdict) ? verdict : 'frozen',
    reason: text(row.health_reason) ?? 'The Health Read Returned No Verdict',
    windowSeconds: num(row.window_seconds, 90),
  };
}

export async function fetchTournamentHealth(): Promise<HealthAnswer> {
  try {
    const { data, error } = await supabase.rpc(HEALTH_FUNCTION);
    if (error) return { ok: false, message: 'The Health Read Did Not Answer. Trying Again.' };
    const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
    return {
      ok: true,
      events: rows.map(readTournamentHealth),
      readAt: text(rows[0]?.read_at) ?? new Date().toISOString(),
    };
  } catch {
    return { ok: false, message: 'The Health Read Did Not Answer. Trying Again.' };
  }
}

/** Every time on this page is the owner's clock: America/Chicago. */
export function chicagoTime(iso: string | null): string {
  const at = new Date(iso ?? '');
  if (Number.isNaN(at.getTime())) return 'Not Yet';
  return at.toLocaleTimeString('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** Whole minutes from a recorded time to the read, never negative. */
export function minutesSince(iso: string | null, readAt: string): number | null {
  const from = Date.parse(iso ?? '');
  const to = Date.parse(readAt);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.max(0, Math.floor((to - from) / 60_000));
}
