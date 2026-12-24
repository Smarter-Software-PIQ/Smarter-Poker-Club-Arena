/**
 * Tournament-scoped entrant Time-Bank allowance and auto-activate preference cache
 * (Prime-Time Phase 7, Item #5a).
 *
 * Across a 200-table tournament surge, seat moves and table breaks move players
 * across tables repeatedly; without a tournament-level cache, every destination
 * table fires per-table `fn_time_bank_allowance_v2` and `user_table_settings`
 * round-trips on `dealHand`. This cache warms and serves all entrants uniformly
 * (zero role branching) in 0 DB RTTs, updates `extraSeconds` deterministically
 * on `onTimeBankAccounting` (`owed > 0`), updates `autoActivate` on `setAutoActivate`,
 * invalidates on `refreshTimeBankFromDb`, `revalidateUnlimitedTimeBank`, reconnect,
 * or rebuy, and clears completely on tournament teardown.
 */
import { supabase } from '../services/supabase/client.js';
import { runWithEventDbPriority } from '../services/supabase/eventDatabaseBulkhead.js';
import { readAutoTimeBankPreferences } from '../services/supabase/timeBankPreferences.js';

export interface TournamentTimeBankCacheEntry {
  extraSeconds: number;
  unlimitedActivations: boolean;
  autoActivate: boolean;
  updatedAtMs: number;
}

interface InternalTournamentTimeBankEntry extends TournamentTimeBankCacheEntry {
  hasAllowance: boolean;
  hasAutoActivate: boolean;
}

export interface TournamentTimeBankAllowanceValue {
  extraSeconds: number;
  unlimitedActivations?: boolean;
}

const WARM_BATCH_CHUNK_SIZE = 200;

const tournamentTimeBankByEvent = new Map<string, Map<string, InternalTournamentTimeBankEntry>>();

function ensureEventMap(tournamentId: string): Map<string, InternalTournamentTimeBankEntry> {
  let map = tournamentTimeBankByEvent.get(tournamentId);
  if (!map) {
    map = new Map<string, InternalTournamentTimeBankEntry>();
    tournamentTimeBankByEvent.set(tournamentId, map);
  }
  return map;
}

export function hasTournamentTimeBankCache(tournamentId: string | null | undefined): boolean {
  if (!tournamentId) return false;
  const map = tournamentTimeBankByEvent.get(tournamentId);
  return Boolean(map && map.size > 0);
}

export function getTournamentTimeBankCacheSnapshot(
  tournamentId: string | null | undefined,
  userId: string
): TournamentTimeBankCacheEntry | null {
  if (!tournamentId || !userId) return null;
  const entry = tournamentTimeBankByEvent.get(tournamentId)?.get(userId);
  if (!entry) return null;
  return {
    extraSeconds: entry.extraSeconds,
    unlimitedActivations: entry.unlimitedActivations,
    autoActivate: entry.autoActivate,
    updatedAtMs: entry.updatedAtMs,
  };
}

export function seedTournamentTimeBankCache(
  tournamentId: string,
  entries: Iterable<{
    userId: string;
    extraSeconds: number;
    unlimitedActivations?: boolean;
    autoActivate?: boolean;
  }>,
  nowMs = Date.now()
): void {
  if (!tournamentId) return;
  const map = ensureEventMap(tournamentId);
  for (const item of entries) {
    if (!item.userId) continue;
    map.set(item.userId, {
      extraSeconds: Math.max(0, Number(item.extraSeconds) || 0),
      unlimitedActivations: item.unlimitedActivations === true,
      autoActivate: item.autoActivate !== false,
      hasAllowance: true,
      hasAutoActivate: true,
      updatedAtMs: nowMs,
    });
  }
}

export function setCachedTournamentTimeBankExtras(
  tournamentId: string | null | undefined,
  requestedUserIds: readonly string[],
  allowances: ReadonlyMap<string, TournamentTimeBankAllowanceValue>,
  nowMs = Date.now()
): void {
  if (!tournamentId || requestedUserIds.length === 0) return;
  const map = ensureEventMap(tournamentId);
  for (const userId of requestedUserIds) {
    if (!userId) continue;
    const allowance = allowances.get(userId);
    const existing = map.get(userId);
    map.set(userId, {
      extraSeconds: Math.max(0, Number(allowance?.extraSeconds) || 0),
      unlimitedActivations: allowance?.unlimitedActivations === true,
      autoActivate: existing?.autoActivate ?? true,
      hasAllowance: true,
      hasAutoActivate: existing?.hasAutoActivate ?? false,
      updatedAtMs: nowMs,
    });
  }
}

export function setCachedTournamentAutoTimeBankPreferences(
  tournamentId: string | null | undefined,
  preferences: ReadonlyMap<string, boolean>,
  nowMs = Date.now()
): void {
  if (!tournamentId || preferences.size === 0) return;
  const map = ensureEventMap(tournamentId);
  for (const [userId, enabled] of preferences) {
    if (!userId) continue;
    const existing = map.get(userId);
    map.set(userId, {
      extraSeconds: existing?.extraSeconds ?? 0,
      unlimitedActivations: existing?.unlimitedActivations ?? false,
      autoActivate: enabled !== false,
      hasAllowance: existing?.hasAllowance ?? false,
      hasAutoActivate: true,
      updatedAtMs: nowMs,
    });
  }
}

export function lookupCachedTournamentTimeBankExtras(
  tournamentId: string | null | undefined,
  userIds: readonly string[]
): {
  cached: Map<string, TournamentTimeBankAllowanceValue>;
  missingUserIds: string[];
} {
  const cached = new Map<string, TournamentTimeBankAllowanceValue>();
  const missingUserIds: string[] = [];
  if (!tournamentId || userIds.length === 0) {
    return { cached, missingUserIds: [...userIds] };
  }
  const map = tournamentTimeBankByEvent.get(tournamentId);
  if (!map) {
    return { cached, missingUserIds: [...userIds] };
  }
  for (const userId of userIds) {
    if (!userId) continue;
    const entry = map.get(userId);
    if (entry?.hasAllowance) {
      cached.set(userId, {
        extraSeconds: entry.extraSeconds,
        unlimitedActivations: entry.unlimitedActivations,
      });
    } else {
      missingUserIds.push(userId);
    }
  }
  return { cached, missingUserIds };
}

export function lookupCachedTournamentAutoTimeBankPreferences(
  tournamentId: string | null | undefined,
  userIds: readonly string[]
): {
  cached: Map<string, boolean>;
  missingUserIds: string[];
} {
  const cached = new Map<string, boolean>();
  const missingUserIds: string[] = [];
  if (!tournamentId || userIds.length === 0) {
    return { cached, missingUserIds: [...userIds] };
  }
  const map = tournamentTimeBankByEvent.get(tournamentId);
  if (!map) {
    return { cached, missingUserIds: [...userIds] };
  }
  for (const userId of userIds) {
    if (!userId) continue;
    const entry = map.get(userId);
    if (entry?.hasAutoActivate) {
      cached.set(userId, entry.autoActivate);
    } else {
      missingUserIds.push(userId);
    }
  }
  return { cached, missingUserIds };
}

export function decrementCachedTournamentTimeBankExtras(
  tournamentId: string | null | undefined,
  userId: string,
  owedSeconds: number,
  nowMs = Date.now()
): void {
  if (!tournamentId || !userId || !(owedSeconds > 0)) return;
  const entry = tournamentTimeBankByEvent.get(tournamentId)?.get(userId);
  if (!entry || !entry.hasAllowance) return;
  entry.extraSeconds = Math.max(0, entry.extraSeconds - owedSeconds);
  entry.updatedAtMs = nowMs;
}

export function updateCachedTournamentTimeBankAutoActivate(
  tournamentId: string | null | undefined,
  userId: string,
  autoActivate: boolean,
  nowMs = Date.now()
): void {
  if (!tournamentId || !userId) return;
  const map = ensureEventMap(tournamentId);
  const existing = map.get(userId);
  if (existing) {
    existing.autoActivate = autoActivate;
    existing.hasAutoActivate = true;
    existing.updatedAtMs = nowMs;
  } else {
    map.set(userId, {
      extraSeconds: 0,
      unlimitedActivations: false,
      autoActivate,
      hasAllowance: false,
      hasAutoActivate: true,
      updatedAtMs: nowMs,
    });
  }
}

export function invalidateTournamentTimeBankUser(
  tournamentId: string | null | undefined,
  userId: string
): void {
  if (!tournamentId || !userId) return;
  tournamentTimeBankByEvent.get(tournamentId)?.delete(userId);
}

export function clearTournamentTimeBankCache(tournamentId: string | null | undefined): void {
  if (!tournamentId) return;
  tournamentTimeBankByEvent.delete(tournamentId);
}

export function clearAllTournamentTimeBankCachesForTest(): void {
  tournamentTimeBankByEvent.clear();
}

async function fetchBatchAllowanceChunk(
  userIds: string[]
): Promise<Map<string, TournamentTimeBankAllowanceValue>> {
  const allowances = new Map<string, TournamentTimeBankAllowanceValue>();
  if (userIds.length === 0) return allowances;
  const { data, error } = await runWithEventDbPriority('normal', () =>
    supabase
      .rpc('fn_time_bank_allowance_v2', { p_user_ids: userIds })
      .abortSignal(AbortSignal.timeout(4_000))
  );
  if (!error) {
    for (const row of (data as Array<{
      user_id: string;
      is_lifetime?: boolean;
      unlimited_activations?: boolean;
      extra_seconds: number;
    }>) ?? []) {
      allowances.set(row.user_id, {
        extraSeconds: Math.max(0, Number(row.extra_seconds) || 0),
        unlimitedActivations: row.is_lifetime === true && row.unlimited_activations === true,
      });
    }
    return allowances;
  }
  const code = String((error as { code?: string }).code ?? '');
  const message = String(error.message ?? '');
  const v2Unavailable =
    code === 'PGRST202' ||
    code === '42883' ||
    /fn_time_bank_allowance_v2[\s\S]*(not found|does not exist|schema cache)/i.test(message) ||
    /(not found|does not exist|schema cache)[\s\S]*fn_time_bank_allowance_v2/i.test(message);
  if (!v2Unavailable) {
    throw new Error(message || 'Time Bank Allowance V2 Batch Warm Failed');
  }
  const legacy = await runWithEventDbPriority('normal', () =>
    supabase
      .rpc('fn_time_bank_allowance', { p_user_ids: userIds })
      .abortSignal(AbortSignal.timeout(4_000))
  );
  if (legacy.error) throw new Error(legacy.error.message);
  for (const row of (legacy.data as Array<{
    user_id: string;
    extra_seconds: number;
  }>) ?? []) {
    allowances.set(row.user_id, {
      extraSeconds: Math.max(0, Number(row.extra_seconds) || 0),
      unlimitedActivations: false,
    });
  }
  return allowances;
}

/**
 * Batch-warms time-bank allowances and auto-activate preferences uniformly for
 * the tournament's entrants (either an explicit list of user IDs or all active
 * `tournament_players` rows for `tournamentId`). Best-effort: never blocks a
 * deal if a warm query times out.
 */
export async function warmTournamentTimeBankEntrants(
  tournamentId: string,
  explicitUserIds?: readonly string[],
  isStillActive: () => boolean = () => true
): Promise<number> {
  if (!tournamentId || !isStillActive()) return 0;
  let targetIds: string[];
  if (explicitUserIds && explicitUserIds.length > 0) {
    targetIds = [...new Set(explicitUserIds.filter((id) => Boolean(id)))];
  } else {
    const { data, error } = await runWithEventDbPriority('normal', () =>
      supabase
        .from('tournament_players')
        .select('user_id')
        .eq('tournament_id', tournamentId)
        .in('status', ['registered', 'playing'])
        .limit(2_500)
        .abortSignal(AbortSignal.timeout(5_000))
    );
    if (error || !Array.isArray(data) || !isStillActive()) return 0;
    targetIds = [
      ...new Set(
        data
          .map((row: { user_id?: string | null }) => String(row.user_id ?? ''))
          .filter((id) => id.length > 0)
      ),
    ];
  }
  if (targetIds.length === 0 || !isStillActive()) return 0;

  let warmed = 0;
  for (let offset = 0; offset < targetIds.length; offset += WARM_BATCH_CHUNK_SIZE) {
    if (!isStillActive()) break;
    const chunk = targetIds.slice(offset, offset + WARM_BATCH_CHUNK_SIZE);
    const missing = chunk.filter((userId) => {
      const existing = tournamentTimeBankByEvent.get(tournamentId)?.get(userId);
      return !(existing?.hasAllowance && existing?.hasAutoActivate);
    });
    if (missing.length === 0) continue;
    const [allowancesResult, preferencesResult] = await Promise.allSettled([
      fetchBatchAllowanceChunk(missing),
      readAutoTimeBankPreferences(missing),
    ]);
    if (!isStillActive()) break;
    const nowMs = Date.now();
    if (allowancesResult.status === 'fulfilled') {
      setCachedTournamentTimeBankExtras(tournamentId, missing, allowancesResult.value, nowMs);
    }
    if (preferencesResult.status === 'fulfilled') {
      setCachedTournamentAutoTimeBankPreferences(tournamentId, preferencesResult.value, nowMs);
    }
    if (allowancesResult.status === 'fulfilled' || preferencesResult.status === 'fulfilled') {
      warmed += missing.length;
    }
  }
  return warmed;
}
