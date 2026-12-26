/**
 * Leaf client service for `public.fn_tournament_hud_summary(uuid, integer)` (#13b).
 *
 * Replaces O(N) full-roster client scans on `tournament_players_public` for
 * TournamentHUD (`topN: 0`) and TournamentBreakScreen (`topN: 5`) with a single
 * O(1)-payload aggregate JSONB RPC call while preserving:
 * - Zero breakage in unit tests whose partial `supabase` mocks omit `.rpc` or
 *   partially mock `readTournamentStandings` (separate leaf module by design).
 * - Bounded 5-minute global circuit breaker when the RPC is not yet installed
 *   (`PGRST202` / `42883`), preventing 404 spam during staggered deploys.
 * - Short per-tournament cooldown on transient errors (timeouts/network) so
 *   healthy recoveries resume automatically without tripping the global breaker.
 * - In-flight superset coalescing (`existingTopN >= requestedTopN`) and bounded
 *   2.5s TTL caching cleared on `AUTH_STATE_CHANGED`.
 */
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { STANDINGS_TTL_CACHE_MS } from './tournamentStandingsCache';

export interface TournamentHudSummaryHero {
  user_id: string;
  username: string | null;
  chips: number;
  rank: number;
  rebuys: number | null;
  current_bounty: number | null;
  bounties_collected: number | null;
  bounty_winnings: number | null;
}

export interface TournamentHudSummaryTopPlayer {
  user_id: string;
  username: string | null;
  chips: number;
  rank: number;
}

export interface TournamentHudSummary {
  active_count: number;
  total_count: number;
  avg_stack: number;
  largest_stack: number;
  smallest_stack: number;
  add_ons_taken: number;
  hero_is_entrant: boolean;
  hero_added_on: boolean;
  hero: TournamentHudSummaryHero | null;
  top_players: TournamentHudSummaryTopPlayer[];
  /** Optional server-computed top-10% stack cutoff (exact even above 500 active players). */
  top_10_pct_cutoff?: number | null;
}

export interface ReadTournamentHudSummaryOptions {
  /** Number of top active leaders to return (0 for TournamentHUD, 5 for BreakScreen). */
  topN?: number;
  signal?: AbortSignal;
  /** Optional TTL cache reuse window in ms (defaults to 0 = fresh read). */
  maxAgeMs?: number;
}

export interface ReadTournamentHudSummaryResult {
  data: TournamentHudSummary | null;
  /** True when callers should fall back to `readTournamentStandings`. */
  fallback: boolean;
  /** True when the caller's signal aborted; callers must NOT fall back. */
  aborted: boolean;
}

const MISSING_RPC_BREAKER_MS = 5 * 60_000;
const TRANSIENT_COOLDOWN_MS = 15_000;
const IN_FLIGHT_MAX_AGE_MS = 10_000;
const MAX_CACHE_ENTRIES = 32;

interface CachedSummaryEntry {
  tournamentId: string;
  topN: number;
  summary: TournamentHudSummary;
  storedAt: number;
}

interface InFlightSummaryEntry {
  tournamentId: string;
  topN: number;
  promise: Promise<ReadTournamentHudSummaryResult>;
  controller: AbortController;
  refCount: number;
  createdAt: number;
}

let rpcUnavailableUntilMs = 0;
let summaryGlobalGen = 0;
const perTournamentSummaryGen = new Map<string, number>();
const MAX_TRACKED_SUMMARY_GENERATIONS = 256;
const transientCooldownUntil = new Map<string, number>();
const summaryCache = new Map<string, CachedSummaryEntry>();
const inFlightSummaries = new Map<string, InFlightSummaryEntry>();

interface SummaryGenerationSnapshot {
  globalGen: number;
  tournamentGen: number;
}

function captureSummaryGeneration(tournamentId: string): SummaryGenerationSnapshot {
  return {
    globalGen: summaryGlobalGen,
    tournamentGen: perTournamentSummaryGen.get(tournamentId) ?? 0,
  };
}

function isSummaryGenerationCurrent(
  tournamentId: string,
  snapshot: SummaryGenerationSnapshot
): boolean {
  return (
    summaryGlobalGen === snapshot.globalGen &&
    (perTournamentSummaryGen.get(tournamentId) ?? 0) === snapshot.tournamentGen
  );
}

let busWired = false;
function hasActiveHudBusListeners(eventName: string): boolean {
  const busAny = masterBus as unknown as {
    subscribers?: Map<string, Set<unknown>>;
    listeners?: Map<string, Set<unknown>>;
  };
  const internal = busAny?.subscribers ?? busAny?.listeners;
  if (!(internal instanceof Map)) return busWired;
  return (internal.get(eventName)?.size ?? 0) > 0;
}

function ensureHudSummaryBusInvalidators(): void {
  if (
    busWired &&
    hasActiveHudBusListeners('AUTH_STATE_CHANGED') &&
    hasActiveHudBusListeners('TOURNAMENT_REGISTERED')
  ) {
    return;
  }
  if (typeof masterBus?.subscribe !== 'function') return;
  busWired = true;
  masterBus.subscribe('AUTH_STATE_CHANGED', () => {
    for (const entry of inFlightSummaries.values()) {
      entry.controller.abort();
    }
    invalidateTournamentHudSummaryCache();
    transientCooldownUntil.clear();
  });
  const onTournamentMutation = (event: { payload?: { tournamentId?: unknown } }) => {
    const tid =
      typeof event?.payload?.tournamentId === 'string' && event.payload.tournamentId.length > 0
        ? event.payload.tournamentId
        : undefined;
    invalidateTournamentHudSummaryCache(tid);
  };
  masterBus.subscribe('TOURNAMENT_REGISTERED', onTournamentMutation);
  masterBus.subscribe('TOURNAMENT_UNREGISTERED', onTournamentMutation);
  masterBus.subscribe('TOURNAMENT_UPDATED', onTournamentMutation);
  masterBus.subscribe('PLAYER_ELIMINATED', onTournamentMutation);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toNullableFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return toFiniteNumber(value);
}

function parseSummaryPayload(raw: unknown): TournamentHudSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const activeCount = toFiniteNumber(r.active_count);
  const totalCount = toFiniteNumber(r.total_count);
  const avgStack = toFiniteNumber(r.avg_stack);
  const largestStack = toFiniteNumber(r.largest_stack);
  const smallestStack = toFiniteNumber(r.smallest_stack);
  const addOnsTaken = toFiniteNumber(r.add_ons_taken);
  if (
    activeCount === null ||
    totalCount === null ||
    avgStack === null ||
    !Array.isArray(r.top_players)
  ) {
    return null;
  }

  let hero: TournamentHudSummaryHero | null = null;
  if (r.hero !== null && r.hero !== undefined) {
    if (typeof r.hero !== 'object' || Array.isArray(r.hero)) return null;
    const h = r.hero as Record<string, unknown>;
    const heroUserId = typeof h.user_id === 'string' && h.user_id ? h.user_id : null;
    const heroChips = toFiniteNumber(h.chips);
    const heroRank = toFiniteNumber(h.rank);
    if (!heroUserId || heroChips === null || heroRank === null) return null;
    hero = {
      user_id: heroUserId,
      username: typeof h.username === 'string' ? h.username : null,
      chips: Math.max(0, Math.trunc(heroChips)),
      rank: Math.max(1, Math.trunc(heroRank)),
      rebuys: toNullableFiniteNumber(h.rebuys),
      current_bounty: toNullableFiniteNumber(h.current_bounty),
      bounties_collected: toNullableFiniteNumber(h.bounties_collected),
      bounty_winnings: toNullableFiniteNumber(h.bounty_winnings),
    };
  }

  const topPlayers: TournamentHudSummaryTopPlayer[] = [];
  for (let i = 0; i < r.top_players.length; i += 1) {
    const item = r.top_players[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const p = item as Record<string, unknown>;
    const userId = typeof p.user_id === 'string' && p.user_id ? p.user_id : null;
    const chips = toFiniteNumber(p.chips);
    const rank = toFiniteNumber(p.rank);
    if (!userId || chips === null || rank === null) return null;
    topPlayers.push({
      user_id: userId,
      username: typeof p.username === 'string' ? p.username : null,
      chips: Math.max(0, Math.trunc(chips)),
      rank: Math.max(1, Math.trunc(rank)),
    });
  }

  const top10Cutoff = toNullableFiniteNumber(r.top_10_pct_cutoff);
  return {
    active_count: Math.max(0, Math.trunc(activeCount)),
    total_count: Math.max(0, Math.trunc(totalCount)),
    avg_stack: Math.max(0, Math.trunc(avgStack)),
    largest_stack: Math.max(0, Math.trunc(largestStack ?? 0)),
    smallest_stack: Math.max(0, Math.trunc(smallestStack ?? 0)),
    add_ons_taken: Math.max(0, Math.trunc(addOnsTaken ?? 0)),
    hero_is_entrant: r.hero_is_entrant === true,
    hero_added_on: r.hero_added_on === true,
    hero,
    top_players: topPlayers,
    ...(top10Cutoff !== null && top10Cutoff > 0
      ? { top_10_pct_cutoff: Math.trunc(top10Cutoff) }
      : {}),
  };
}

function isMissingRpcError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown; details?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  if (code === 'PGRST202' || code === '42883') return true;
  const message = `${typeof e.message === 'string' ? e.message : ''} ${typeof e.details === 'string' ? e.details : ''}`;
  return /could not find the function|fn_tournament_hud_summary/i.test(message);
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; message?: unknown };
  return (
    e.name === 'AbortError' || (typeof e.message === 'string' && /aborted|abort/i.test(e.message))
  );
}

function projectSummaryForTopN(summary: TournamentHudSummary, topN: number): TournamentHudSummary {
  return {
    ...summary,
    hero: summary.hero ? { ...summary.hero } : null,
    top_players:
      topN <= 0 ? [] : summary.top_players.slice(0, topN).map((player) => ({ ...player })),
  };
}

function readReusableSummaryCache(
  tournamentId: string,
  topN: number,
  maxAgeMs: number,
  now: number
): TournamentHudSummary | null {
  if (maxAgeMs <= 0) return null;
  for (const [key, entry] of summaryCache.entries()) {
    if (now - entry.storedAt > STANDINGS_TTL_CACHE_MS) {
      summaryCache.delete(key);
      continue;
    }
    if (entry.tournamentId !== tournamentId) continue;
    if (entry.topN < topN) continue;
    if (now - entry.storedAt > maxAgeMs) continue;
    return projectSummaryForTopN(entry.summary, topN);
  }
  return null;
}

function writeSummaryCache(
  tournamentId: string,
  topN: number,
  summary: TournamentHudSummary,
  now: number
): void {
  const key = `${tournamentId}:${topN}`;
  if (summaryCache.size >= MAX_CACHE_ENTRIES && !summaryCache.has(key)) {
    const oldestKey = summaryCache.keys().next().value;
    if (oldestKey !== undefined) summaryCache.delete(oldestKey);
  }
  summaryCache.set(key, {
    tournamentId,
    topN,
    summary: projectSummaryForTopN(summary, topN),
    storedAt: now,
  });
}

function findReusableInFlight(
  tournamentId: string,
  topN: number,
  now: number
): InFlightSummaryEntry | null {
  for (const entry of inFlightSummaries.values()) {
    if (entry.tournamentId !== tournamentId) continue;
    if (entry.topN < topN) continue;
    if (entry.controller.signal.aborted) continue;
    if (now - entry.createdAt >= IN_FLIGHT_MAX_AGE_MS) continue;
    return entry;
  }
  return null;
}

function awaitWithCallerAbort(
  entry: InFlightSummaryEntry,
  requestedTopN: number,
  signal?: AbortSignal
): Promise<ReadTournamentHudSummaryResult> {
  if (signal?.aborted) {
    return Promise.resolve({ data: null, fallback: false, aborted: true });
  }
  entry.refCount += 1;
  return new Promise<ReadTournamentHudSummaryResult>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      entry.refCount = Math.max(0, entry.refCount - 1);
      if (entry.refCount === 0) {
        entry.controller.abort();
      }
      resolve({ data: null, fallback: false, aborted: true });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    void entry.promise.then((res) => {
      signal?.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      entry.refCount = Math.max(0, entry.refCount - 1);
      if (signal?.aborted || res.aborted) {
        resolve({ data: null, fallback: false, aborted: true });
        return;
      }
      resolve(
        res.data
          ? {
              data: projectSummaryForTopN(res.data, requestedTopN),
              fallback: false,
              aborted: false,
            }
          : res
      );
    });
  });
}

export async function readTournamentHudSummary(
  tournamentId: string,
  options: ReadTournamentHudSummaryOptions = {}
): Promise<ReadTournamentHudSummaryResult> {
  ensureHudSummaryBusInvalidators();
  const { signal } = options;
  const topN = Math.max(0, Math.min(50, Math.trunc(options.topN ?? 0)));
  const maxAgeMs = Math.max(0, options.maxAgeMs ?? 0);

  if (signal?.aborted) {
    return { data: null, fallback: false, aborted: true };
  }

  // Silent fallback when test fixtures mock `supabase` without `.rpc`.
  const rpcFn = (supabase as unknown as { rpc?: unknown })?.rpc;
  if (typeof rpcFn !== 'function' || !tournamentId) {
    return { data: null, fallback: true, aborted: false };
  }

  const now = Date.now();
  if (now < rpcUnavailableUntilMs) {
    return { data: null, fallback: true, aborted: false };
  }
  const cooldownUntil = transientCooldownUntil.get(tournamentId) ?? 0;
  if (now < cooldownUntil) {
    return { data: null, fallback: true, aborted: false };
  }

  const cached = readReusableSummaryCache(tournamentId, topN, maxAgeMs, now);
  if (cached) {
    return { data: cached, fallback: false, aborted: false };
  }

  const existing = findReusableInFlight(tournamentId, topN, now);
  if (existing) {
    return awaitWithCallerAbort(existing, topN, signal);
  }

  const controller = new AbortController();
  const key = `${tournamentId}:${topN}`;
  const generationAtStart = captureSummaryGeneration(tournamentId);
  const promise: Promise<ReadTournamentHudSummaryResult> = (async () => {
    try {
      const req = (
        supabase as unknown as {
          rpc: (
            fn: string,
            args: Record<string, unknown>
          ) => Promise<{ data: unknown; error: unknown }> & {
            abortSignal?: (sig: AbortSignal) => Promise<{ data: unknown; error: unknown }>;
          };
        }
      ).rpc('fn_tournament_hud_summary', {
        p_tournament_id: tournamentId,
        p_top_n: topN,
      });

      const response =
        req && typeof req.abortSignal === 'function'
          ? await req.abortSignal(controller.signal)
          : await req;

      if (controller.signal.aborted) {
        return { data: null, fallback: false, aborted: true };
      }

      if (response?.error) {
        if (isAbortLikeError(response.error)) {
          return { data: null, fallback: false, aborted: true };
        }
        if (isMissingRpcError(response.error)) {
          rpcUnavailableUntilMs = Date.now() + MISSING_RPC_BREAKER_MS;
        } else {
          transientCooldownUntil.set(tournamentId, Date.now() + TRANSIENT_COOLDOWN_MS);
        }
        return { data: null, fallback: true, aborted: false };
      }

      const parsed = parseSummaryPayload(response?.data);
      if (!parsed) {
        transientCooldownUntil.set(tournamentId, Date.now() + TRANSIENT_COOLDOWN_MS);
        return { data: null, fallback: true, aborted: false };
      }

      transientCooldownUntil.delete(tournamentId);
      if (isSummaryGenerationCurrent(tournamentId, generationAtStart)) {
        writeSummaryCache(tournamentId, topN, parsed, Date.now());
      }
      return { data: parsed, fallback: false, aborted: false };
    } catch (err) {
      if (controller.signal.aborted || isAbortLikeError(err)) {
        return { data: null, fallback: false, aborted: true };
      }
      if (isMissingRpcError(err)) {
        rpcUnavailableUntilMs = Date.now() + MISSING_RPC_BREAKER_MS;
      } else {
        transientCooldownUntil.set(tournamentId, Date.now() + TRANSIENT_COOLDOWN_MS);
      }
      return { data: null, fallback: true, aborted: false };
    } finally {
      if (inFlightSummaries.get(key)?.controller === controller) {
        inFlightSummaries.delete(key);
      }
    }
  })();

  const entry: InFlightSummaryEntry = {
    tournamentId,
    topN,
    promise,
    controller,
    refCount: 0,
    createdAt: now,
  };
  inFlightSummaries.set(key, entry);
  return awaitWithCallerAbort(entry, topN, signal);
}

/** Check whether a fresh cached RPC summary already satisfies the caller. */
export function hasWarmTournamentHudSummaryCache(
  tournamentId: string,
  minTopN = 0,
  maxAgeMs = STANDINGS_TTL_CACHE_MS
): boolean {
  return readReusableSummaryCache(tournamentId, minTopN, maxAgeMs, Date.now()) !== null;
}

/** Drop cached summary entries and unlink pre-mutation in-flight reads for one tournament (or all when omitted). */
export function invalidateTournamentHudSummaryCache(tournamentId?: string): void {
  if (!tournamentId) {
    summaryGlobalGen += 1;
    perTournamentSummaryGen.clear();
    summaryCache.clear();
    inFlightSummaries.clear();
    return;
  }
  if (
    perTournamentSummaryGen.size >= MAX_TRACKED_SUMMARY_GENERATIONS &&
    !perTournamentSummaryGen.has(tournamentId)
  ) {
    const oldestKey = perTournamentSummaryGen.keys().next().value;
    if (oldestKey !== undefined) perTournamentSummaryGen.delete(oldestKey);
  }
  perTournamentSummaryGen.set(tournamentId, (perTournamentSummaryGen.get(tournamentId) ?? 0) + 1);
  for (const [key, entry] of summaryCache.entries()) {
    if (entry.tournamentId === tournamentId) summaryCache.delete(key);
  }
  for (const [key, entry] of inFlightSummaries.entries()) {
    if (entry.tournamentId === tournamentId) inFlightSummaries.delete(key);
  }
}

/** Test seam: clear circuit breaker, cooldowns, cache, and in-flight coalescing. */
export function __resetTournamentHudSummaryForTests(): void {
  rpcUnavailableUntilMs = 0;
  summaryGlobalGen += 1;
  perTournamentSummaryGen.clear();
  busWired = false;
  transientCooldownUntil.clear();
  summaryCache.clear();
  for (const entry of inFlightSummaries.values()) {
    entry.controller.abort();
  }
  inFlightSummaries.clear();
}
