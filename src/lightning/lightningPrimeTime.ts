/**
 * LIGHTNING PRIME TIME, AS THE LOBBY READS IT (2026-12-18).
 *
 * Dan 2026-12-17: Lightning Hold'em and PLO run with 15+ players from 5 PM to
 * 11 PM Chicago every day. The floor held on 2026-12-18 and the lobby said
 * nothing about it, so nobody came. The banner is driven by the server:
 * fn_lightning_prime_time_lobby (20261219003307) decides whether the window is
 * open, which games are actually running and how many are playing. The client
 * clock only hides the banner at the instant the server already named
 * (ends_at, read with serverNow()), and decides when to ask again.
 */
import { supabase } from '../lib/supabase';
import * as clubIdResolverModule from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';

const isUUID = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export interface PrimeTimeGame {
  gameId: string;
  label: string;
  players: number;
  liveTables: number;
}

export interface PrimeTimeState {
  inWindow: boolean;
  games: PrimeTimeGame[];
  endsAtMs: number | null;
  nextStartsAtMs: number | null;
  alerts: boolean;
}

export const PRIME_TIME_CLOSED: PrimeTimeState = {
  inWindow: false,
  games: [],
  endsAtMs: null,
  nextStartsAtMs: null,
  alerts: false,
};

/** While the window is open the counts are re-read every minute. */
export const PRIME_TIME_OPEN_POLL_MS = 60_000;
/** A closed lobby asks again at the next start, never sooner than this ... */
export const PRIME_TIME_MIN_POLL_MS = 30_000;
/** ... and never later than this, so a rule switched on mid-day is seen. */
export const PRIME_TIME_MAX_POLL_MS = 10 * 60_000;

function toMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw === '') return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function toCount(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** The RPC's answer, or CLOSED for anything that is not one. Never throws. */
export function parsePrimeTimeState(raw: unknown): PrimeTimeState {
  if (!raw || typeof raw !== 'object') return PRIME_TIME_CLOSED;
  const r = raw as Record<string, unknown>;
  const games: PrimeTimeGame[] = [];
  if (Array.isArray(r.games)) {
    for (const g of r.games) {
      if (!g || typeof g !== 'object') continue;
      const row = g as Record<string, unknown>;
      const players = toCount(row.players);
      const liveTables = toCount(row.live_tables);
      if (typeof row.game_id !== 'string' || row.game_id === '') continue;
      if (typeof row.label !== 'string' || row.label.trim() === '') continue;
      if (players === null || liveTables === null) continue;
      games.push({ gameId: row.game_id, label: row.label.trim(), players, liveTables });
    }
  }
  return {
    inWindow: r.in_window === true,
    games,
    endsAtMs: toMs(r.ends_at),
    nextStartsAtMs: toMs(r.next_starts_at),
    alerts: r.alerts === true,
  };
}

/**
 * The games the banner shows at `nowMs` (server time). Empty, and the banner
 * hidden, when the server says the window is closed, when it named no running
 * game, when its end is unknown, or once the end it named has passed.
 */
export function primeTimeBannerGames(state: PrimeTimeState, nowMs: number): PrimeTimeGame[] {
  if (!state.inWindow || state.games.length === 0) return [];
  if (state.endsAtMs === null || !(nowMs < state.endsAtMs)) return [];
  return state.games.filter((g) => g.liveTables > 0);
}

/** When to ask the server again. */
export function nextPrimeTimePollMs(state: PrimeTimeState, nowMs: number): number {
  if (primeTimeBannerGames(state, nowMs).length > 0) {
    const toEnd = (state.endsAtMs as number) - nowMs;
    return Math.max(1_000, Math.min(PRIME_TIME_OPEN_POLL_MS, toEnd));
  }
  if (state.nextStartsAtMs === null) return PRIME_TIME_MAX_POLL_MS;
  return Math.min(
    PRIME_TIME_MAX_POLL_MS,
    Math.max(PRIME_TIME_MIN_POLL_MS, state.nextStartsAtMs - nowMs)
  );
}

/** "17 Playing On 3 Tables" */
export function primeTimeCountLine(game: PrimeTimeGame): string {
  return `${game.players} Playing On ${game.liveTables} ${game.liveTables === 1 ? 'Table' : 'Tables'}`;
}

export async function fetchLightningPrimeTime(clubId: string): Promise<PrimeTimeState> {
  const trimmed = typeof clubId === 'string' ? clubId.trim() : '';
  if (!trimmed) return PRIME_TIME_CLOSED;
  const knownSync =
    'resolveKnownClubUUIDSync' in clubIdResolverModule &&
    typeof clubIdResolverModule.resolveKnownClubUUIDSync === 'function'
      ? clubIdResolverModule.resolveKnownClubUUIDSync(trimmed)
      : null;
  let resolvedClubId: string = knownSync ?? trimmed;
  if (!isUUID(resolvedClubId)) {
    if (
      'resolveClubUUID' in clubIdResolverModule &&
      typeof clubIdResolverModule.resolveClubUUID === 'function'
    ) {
      try {
        resolvedClubId = await clubIdResolverModule.resolveClubUUID(trimmed);
      } catch {
        return PRIME_TIME_CLOSED;
      }
    }
  }
  if (!isUUID(resolvedClubId)) return PRIME_TIME_CLOSED;
  const { data, error } = await supabase.rpc('fn_lightning_prime_time_lobby', {
    p_club_id: resolvedClubId,
  });
  if (error) {
    reportError(error, 'lightningPrimeTime.fetch');
    return PRIME_TIME_CLOSED;
  }
  return parsePrimeTimeState(data);
}

export async function setLightningPrimeTimeAlerts(enabled: boolean): Promise<boolean | null> {
  const { data, error } = await supabase.rpc('fn_set_lightning_prime_time_alerts', {
    p_enabled: enabled,
  });
  if (error) {
    reportError(error, 'lightningPrimeTime.setAlerts');
    return null;
  }
  const alerts = (data as { alerts?: unknown } | null)?.alerts;
  return typeof alerts === 'boolean' ? alerts : null;
}
