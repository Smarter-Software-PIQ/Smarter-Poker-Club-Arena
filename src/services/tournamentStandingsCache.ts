/**
 * Shared short-TTL standings cache and break-entry jitter helpers.
 *
 * Kept in a dedicated leaf module so components can check cache warmth,
 * apply break-entry jitter, and invalidate cached entries without breaking
 * existing unit tests that partially mock `readTournamentStandings`.
 */
export interface CachedStandingsEntry {
  tournamentId: string;
  activeOnly: boolean;
  includeExactCount: boolean;
  exactCountKnown: boolean;
  truncated: boolean;
  columns: ReadonlySet<string>;
  rows: Record<string, unknown>[];
  count: number | null;
  storedAt: number;
}

export interface StandingsReadResultLike {
  data: Record<string, unknown>[] | null;
  error: unknown;
  count: number | null;
  truncated?: boolean;
}

/** Shared TTL window for passive callers sharing a single tournament standings read. */
export const STANDINGS_TTL_CACHE_MS = 2_500;
const MAX_CACHED_STANDINGS_ENTRIES = 32;
const MAX_TRACKED_TOURNAMENT_GENERATIONS = 256;

export interface StandingsGenerationSnapshot {
  globalGen: number;
  tournamentGen: number;
}

const standingsTtlCache = new Map<string, CachedStandingsEntry>();
let globalStandingsGen = 0;
const perTournamentStandingsGen = new Map<string, number>();
const inFlightStandingsInvalidators = new Set<(tournamentId?: string) => void>();
let breakEntryJitterOverrideMs: number | null = null;

export function getStandingsCacheGeneration(tournamentId?: string): StandingsGenerationSnapshot {
  return {
    globalGen: globalStandingsGen,
    tournamentGen: tournamentId ? (perTournamentStandingsGen.get(tournamentId) ?? 0) : 0,
  };
}

export function isStandingsCacheGenerationCurrent(
  tournamentId: string,
  snapshot: StandingsGenerationSnapshot
): boolean {
  return (
    globalStandingsGen === snapshot.globalGen &&
    (perTournamentStandingsGen.get(tournamentId) ?? 0) === snapshot.tournamentGen
  );
}

export function registerStandingsInFlightInvalidator(fn: (tournamentId?: string) => void): void {
  inFlightStandingsInvalidators.add(fn);
}

export function parseStandingsProjectionColumns(projection: string): ReadonlySet<string> {
  const cols = new Set<string>();
  let parenDepth = 0;
  let tokenStart = 0;
  for (let i = 0; i < projection.length; i += 1) {
    const ch = projection[i];
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      if (parenDepth > 0) parenDepth -= 1;
    } else if (ch === ',' && parenDepth === 0) {
      const trimmed = projection.slice(tokenStart, i).trim();
      if (trimmed) cols.add(trimmed);
      tokenStart = i + 1;
    }
  }
  const tail = projection.slice(tokenStart).trim();
  if (tail) cols.add(tail);
  return cols;
}

export function standingsColumnsSatisfy(
  available: ReadonlySet<string>,
  requested: ReadonlySet<string>
): boolean {
  // A count or rank over the whole field cannot reuse a listing-only read,
  // and a result list must never reuse an unrestricted HUD snapshot.
  const listed = 'listed:ca_listed_profiles!user_id!inner()';
  if (available.has(listed) !== requested.has(listed)) return false;
  if (available.has('*')) return true;
  if (requested.has('*')) return false;
  for (const col of requested) {
    if (!available.has(col)) return false;
  }
  return true;
}

export function projectStandingsRowsForCaller(
  rows: Record<string, unknown>[],
  sourceActiveOnly: boolean,
  callerActiveOnly: boolean
): Record<string, unknown>[] {
  if (!callerActiveOnly || sourceActiveOnly) {
    return rows.map((row) => ({ ...row }));
  }
  const filtered: Record<string, unknown>[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const status = row?.status;
    if (status === 'playing' || status === 'registered') {
      filtered.push({ ...row });
    }
  }
  return filtered;
}

export function readReusableStandingsTtlCache(
  tournamentId: string,
  requestedCols: ReadonlySet<string>,
  activeOnly: boolean,
  includeExactCount: boolean,
  maxAgeMs: number,
  now: number
): StandingsReadResultLike | null {
  if (maxAgeMs <= 0) return null;
  for (const [key, entry] of standingsTtlCache.entries()) {
    if (now - entry.storedAt > STANDINGS_TTL_CACHE_MS) {
      standingsTtlCache.delete(key);
      continue;
    }
    if (entry.tournamentId !== tournamentId) continue;
    if (now - entry.storedAt > maxAgeMs) continue;
    if (entry.truncated) continue;
    if (includeExactCount && !entry.exactCountKnown) continue;
    if (entry.activeOnly !== activeOnly) {
      if (!(activeOnly && !entry.activeOnly && entry.columns.has('status'))) continue;
    }
    if (!standingsColumnsSatisfy(entry.columns, requestedCols)) continue;
    const projected = projectStandingsRowsForCaller(entry.rows, entry.activeOnly, activeOnly);
    return {
      data: projected,
      error: null,
      count: entry.activeOnly === activeOnly ? entry.count : projected.length,
      truncated: false,
    };
  }
  return null;
}

export function writeStandingsTtlCacheEntry(
  key: string,
  tournamentId: string,
  activeOnly: boolean,
  includeExactCount: boolean,
  columns: ReadonlySet<string>,
  result: StandingsReadResultLike,
  exactCountKnown = includeExactCount
): void {
  if (result.error || !Array.isArray(result.data) || result.truncated) return;
  if (standingsTtlCache.size >= MAX_CACHED_STANDINGS_ENTRIES && !standingsTtlCache.has(key)) {
    const oldestKey = standingsTtlCache.keys().next().value;
    if (oldestKey !== undefined) standingsTtlCache.delete(oldestKey);
  }
  standingsTtlCache.set(key, {
    tournamentId,
    activeOnly,
    includeExactCount,
    exactCountKnown,
    truncated: false,
    columns,
    rows: result.data.map((row) => ({ ...row })),
    count: result.count,
    storedAt: Date.now(),
  });
}

/** Drop cached standings rows and unlink pre-mutation in-flight reads for one tournament (or all when omitted). */
export function invalidateTournamentStandingsCache(tournamentId?: string): void {
  if (!tournamentId) {
    globalStandingsGen += 1;
    perTournamentStandingsGen.clear();
    standingsTtlCache.clear();
    for (const invalidator of inFlightStandingsInvalidators) invalidator(undefined);
    return;
  }
  if (
    perTournamentStandingsGen.size >= MAX_TRACKED_TOURNAMENT_GENERATIONS &&
    !perTournamentStandingsGen.has(tournamentId)
  ) {
    const oldestKey = perTournamentStandingsGen.keys().next().value;
    if (oldestKey !== undefined) perTournamentStandingsGen.delete(oldestKey);
  }
  perTournamentStandingsGen.set(
    tournamentId,
    (perTournamentStandingsGen.get(tournamentId) ?? 0) + 1
  );
  for (const [key, entry] of standingsTtlCache.entries()) {
    if (entry.tournamentId === tournamentId) standingsTtlCache.delete(key);
  }
  for (const invalidator of inFlightStandingsInvalidators) invalidator(tournamentId);
}

/**
 * Check whether a fresh cached standings entry already satisfies a caller, so
 * synchronized break entry can skip jitter when data is already warm.
 */
export function hasWarmTournamentStandingsCache(
  tournamentId: string,
  projection: string,
  activeOnly = false,
  maxAgeMs = STANDINGS_TTL_CACHE_MS
): boolean {
  const cols = parseStandingsProjectionColumns(projection);
  return (
    readReusableStandingsTtlCache(tournamentId, cols, activeOnly, false, maxAgeMs, Date.now()) !==
    null
  );
}

/** Randomized 0-1,500ms jitter spreading synchronized break-start standings reads. */
export function pickBreakEntryStandingsJitterMs(): number {
  if (breakEntryJitterOverrideMs !== null) {
    return Math.max(0, Math.min(1_500, Math.round(breakEntryJitterOverrideMs)));
  }
  const vitestEnv = (globalThis as { process?: { env?: { VITEST?: string } } }).process?.env
    ?.VITEST;
  if (vitestEnv) {
    return 0;
  }
  return Math.floor(Math.random() * 1_501);
}

/** Test seam: pin deterministic break-entry standings jitter (`null` restores random). */
export function __setBreakEntryJitterForTests(ms: number | null): void {
  breakEntryJitterOverrideMs = ms;
}

/** Test seam: clear all TTL cache, in-flight maps, and jitter overrides. */
export function __resetTournamentStandingsCacheForTests(): void {
  globalStandingsGen += 1;
  perTournamentStandingsGen.clear();
  standingsTtlCache.clear();
  breakEntryJitterOverrideMs = null;
  for (const invalidator of inFlightStandingsInvalidators) invalidator(undefined);
}
