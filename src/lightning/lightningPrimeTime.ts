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
import { resolveKnownClubUUIDSync } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';

export interface PrimeTimeGame {
  gameId: string;
  label: string;
  players: number;
  liveTables: number;
  handsToday?: number;
  handsPerHour?: number;
  medianWaitMs?: number | null;
}

export interface PrimeTimeState {
  inWindow: boolean;
  games: PrimeTimeGame[];
  totalHandsToday: number;
  endsAtMs: number | null;
  nextStartsAtMs: number | null;
  alerts: boolean;
  eveningAlerts: boolean;
  /** True only when parsed from an actual RPC response (false for fallback/error PRIME_TIME_CLOSED). */
  loaded?: boolean;
}

export const PRIME_TIME_CLOSED: PrimeTimeState = {
  inWindow: false,
  games: [],
  totalHandsToday: 0,
  endsAtMs: null,
  nextStartsAtMs: null,
  alerts: false,
  eveningAlerts: false,
  loaded: false,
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
      const handsToday = toCount(row.hands_today);
      const handsPerHour = toCount(row.hands_per_hour);
      const medianWaitMs = toCount(row.median_wait_ms);
      games.push({
        gameId: row.game_id,
        label: row.label.trim(),
        players,
        liveTables,
        ...(handsToday !== null ? { handsToday } : {}),
        ...(handsPerHour !== null ? { handsPerHour } : {}),
        ...(medianWaitMs !== null ? { medianWaitMs } : {}),
      });
    }
  }
  const totalHandsToday =
    toCount(r.total_hands_today) ?? games.reduce((sum, g) => sum + (g.handsToday ?? 0), 0);
  return {
    inWindow: r.in_window === true,
    games,
    totalHandsToday,
    endsAtMs: toMs(r.ends_at),
    nextStartsAtMs: toMs(r.next_starts_at),
    alerts: r.alerts === true,
    eveningAlerts: r.evening_alerts === true,
    loaded: true,
  };
}

/**
 * The games the banner shows at `nowMs` (server time). Empty, and the live
 * banner hidden, when the server says the window is closed, when it named no
 * running game, when its end is unknown, or once the end it named has passed.
 */
export function primeTimeBannerGames(state: PrimeTimeState, nowMs: number): PrimeTimeGame[] {
  if (!state.inWindow || state.games.length === 0) return [];
  if (state.endsAtMs === null || !(nowMs < state.endsAtMs)) return [];
  return state.games.filter((g) => g.liveTables > 0);
}

/**
 * Off-hours preview start instant (ms) when no live Lightning Prime Time game
 * is currently shown AND the member's union has a scheduled next start in the
 * future. Returns null for non-member unions or closed/unscheduled responses.
 */
export function primeTimeOffHoursNextStart(state: PrimeTimeState, nowMs: number): number | null {
  if (primeTimeBannerGames(state, nowMs).length > 0) return null;
  if (state.nextStartsAtMs === null || !(state.nextStartsAtMs > nowMs)) return null;
  return state.nextStartsAtMs;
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

/** Optional live speed badge: "600 Hands/Hr · 1s Wait" (honest: empty when unmeasured). */
export function primeTimeSpeedLine(game: PrimeTimeGame): string | null {
  const parts: string[] = [];
  if (typeof game.handsPerHour === 'number' && game.handsPerHour >= 60) {
    parts.push(`${game.handsPerHour.toLocaleString('en-US')} Hands/Hr`);
  }
  if (typeof game.medianWaitMs === 'number' && game.medianWaitMs > 0) {
    const secs = Math.max(1, Math.round(game.medianWaitMs / 1000));
    parts.push(`${secs}s Wait`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

const CLUB_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** fn_lightning_prime_time_lobby takes p_club_id uuid; raw slugs always 22P02. */
export function isLightningClubUuid(value: unknown): value is string {
  return typeof value === 'string' && CLUB_UUID_RE.test(value.trim());
}

/** Resolve known slugs (e.g. "kings-club") to UUID, rejecting any remaining non-UUID slug. */
export function resolveLightningClubUuid(clubId: unknown): string | null {
  if (typeof clubId !== 'string') return null;
  const trimmed = clubId.trim();
  if (!trimmed) return null;
  const resolved = resolveKnownClubUUIDSync(trimmed) ?? trimmed;
  return isLightningClubUuid(resolved) ? resolved.trim() : null;
}

export async function fetchLightningPrimeTime(clubId: string): Promise<PrimeTimeState> {
  const resolvedClubId = resolveLightningClubUuid(clubId);
  if (!resolvedClubId) return PRIME_TIME_CLOSED;
  const { data, error } = await supabase.rpc('fn_lightning_prime_time_lobby', {
    p_club_id: resolvedClubId,
  });
  if (error) {
    reportError(error, 'lightningPrimeTime.fetch');
    return PRIME_TIME_CLOSED;
  }
  return parsePrimeTimeState(data);
}

/**
 * Probe all valid club UUIDs in order until one belongs to a union with live
 * or scheduled Lightning Prime Time (fixes HomePage missing Midway Union when
 * a non-Lightning club sorts first).
 */
export async function fetchLightningPrimeTimeForClubs(
  clubIds: readonly (string | null | undefined)[]
): Promise<PrimeTimeState> {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const raw of clubIds) {
    const resolved = resolveLightningClubUuid(raw);
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      uniqueIds.push(resolved);
    }
  }
  if (uniqueIds.length === 0) return PRIME_TIME_CLOSED;
  let fallback: PrimeTimeState = PRIME_TIME_CLOSED;
  for (const id of uniqueIds) {
    const state = await fetchLightningPrimeTime(id);
    if (state.inWindow && state.games.length > 0) return state;
    if (state.nextStartsAtMs !== null && fallback.nextStartsAtMs === null) {
      fallback = state;
    } else if (state.loaded && !fallback.loaded) {
      fallback = state;
    }
  }
  return fallback;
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

export async function setLightningPrimeTimeEveningAlerts(
  enabled: boolean
): Promise<boolean | null> {
  const { data, error } = await supabase.rpc('fn_set_lightning_prime_time_evening_alerts', {
    p_enabled: enabled,
  });
  if (error) {
    reportError(error, 'lightningPrimeTime.setEveningAlerts');
    return null;
  }
  const eveningAlerts = (data as { evening_alerts?: unknown } | null)?.evening_alerts;
  return typeof eveningAlerts === 'boolean' ? eveningAlerts : null;
}
