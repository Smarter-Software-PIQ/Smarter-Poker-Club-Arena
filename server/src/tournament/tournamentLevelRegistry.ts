/* Shared in-process tournament blind level, stakes, and entrant time-bank registry. */
import { supabase } from '../services/supabase/client.js';
import { runWithEventDbPriority } from '../services/supabase/eventDatabaseBulkhead.js';
import { readAutoTimeBankPreferences } from '../services/supabase/timeBankPreferences.js';
import { forgetTournamentHudSnapshot } from './tournamentHudRegistry.js';

export interface PublishedTournamentBlinds {
  small_blind: number;
  big_blind: number;
  ante: number;
}

export interface TournamentTimeBankCacheEntry {
  extraSeconds: number;
  unlimitedActivations: boolean;
  autoActivate: boolean;
  updatedAtMs: number;
}

export interface TournamentTimeBankAllowanceValue {
  extraSeconds: number;
  unlimitedActivations?: boolean;
}

/**
 * How long a cached allowance or auto-activate choice may answer for the database. It covers the
 * start of an event and the table moves after it. A purchase or a use at another table reaches the
 * next table this player sits at within this time.
 */
export const TOURNAMENT_TIME_BANK_CACHE_TTL_MS = 10 * 60_000;

/** When each half was read from the database; null: never. */
type TbSlot = TournamentTimeBankCacheEntry & {
  allowanceReadAtMs: number | null;
  autoActivateReadAtMs: number | null;
};

const freshRead = (readAtMs: number | null | undefined, nowMs: number): boolean =>
  typeof readAtMs === 'number' && nowMs - readAtMs < TOURNAMENT_TIME_BANK_CACHE_TTL_MS;

const levels = new Map<string, number>();
const blindsByTournament = new Map<string, PublishedTournamentBlinds>();
const tbByEvent = new Map<string, Map<string, TbSlot>>();
const inFlightWarmByEvent = new Map<string, Promise<number>>();

function validBlinds(b?: PublishedTournamentBlinds | null): b is PublishedTournamentBlinds {
  return Boolean(
    b &&
    Number.isFinite(b.small_blind) &&
    b.small_blind > 0 &&
    Number.isFinite(b.big_blind) &&
    b.big_blind > 0 &&
    Number.isFinite(b.ante) &&
    b.ante >= 0
  );
}

export function publishTournamentLevel(
  tournamentId: string,
  level: unknown,
  blinds?: PublishedTournamentBlinds | null
): void {
  if (!tournamentId) return;
  const n = Number(level);
  if (Number.isSafeInteger(n) && n >= 0) levels.set(tournamentId, n);
  if (validBlinds(blinds)) {
    blindsByTournament.set(tournamentId, {
      small_blind: blinds.small_blind,
      big_blind: blinds.big_blind,
      ante: blinds.ante,
    });
  } else {
    blindsByTournament.delete(tournamentId);
  }
}

export function publishTournamentBlinds(
  tournamentId: string,
  blinds: PublishedTournamentBlinds | null | undefined
): void {
  if (!tournamentId) return;
  if (validBlinds(blinds)) {
    blindsByTournament.set(tournamentId, {
      small_blind: blinds.small_blind,
      big_blind: blinds.big_blind,
      ante: blinds.ante,
    });
  } else {
    blindsByTournament.delete(tournamentId);
  }
}

export function tournamentLevelFor(tournamentId: string | null | undefined): number | null {
  return tournamentId ? (levels.get(tournamentId) ?? null) : null;
}

export function tournamentBlindsFor(
  tournamentId: string | null | undefined
): PublishedTournamentBlinds | null {
  const cached = tournamentId ? blindsByTournament.get(tournamentId) : undefined;
  return cached ? { ...cached } : null;
}

export function forgetTournamentLevel(tournamentId: string): void {
  levels.delete(tournamentId);
  blindsByTournament.delete(tournamentId);
  forgetTournamentHudSnapshot(tournamentId);
  clearTournamentTimeBankCache(tournamentId);
}

function eventTbMap(tid: string): Map<string, TbSlot> {
  let m = tbByEvent.get(tid);
  if (!m) tbByEvent.set(tid, (m = new Map()));
  return m;
}

export function hasTournamentTimeBankCache(tid: string | null | undefined): boolean {
  return Boolean(tid && (tbByEvent.get(tid)?.size ?? 0) > 0);
}

export function getTournamentTimeBankCacheSnapshot(
  tid: string | null | undefined,
  uid: string
): TournamentTimeBankCacheEntry | null {
  const e = tid && uid ? tbByEvent.get(tid)?.get(uid) : undefined;
  return e
    ? {
        extraSeconds: e.extraSeconds,
        unlimitedActivations: e.unlimitedActivations,
        autoActivate: e.autoActivate,
        updatedAtMs: e.updatedAtMs,
      }
    : null;
}

export function seedTournamentTimeBankCache(
  tid: string,
  entries: Iterable<{
    userId: string;
    extraSeconds: number;
    unlimitedActivations?: boolean;
    autoActivate?: boolean;
  }>,
  nowMs = Date.now()
): void {
  if (!tid) return;
  const m = eventTbMap(tid);
  for (const x of entries) {
    if (x.userId)
      m.set(x.userId, {
        extraSeconds: Math.max(0, Number(x.extraSeconds) || 0),
        unlimitedActivations: x.unlimitedActivations === true,
        autoActivate: x.autoActivate !== false,
        allowanceReadAtMs: nowMs,
        autoActivateReadAtMs: nowMs,
        updatedAtMs: nowMs,
      });
  }
}

export function setCachedTournamentTimeBankExtras(
  tid: string | null | undefined,
  uids: readonly string[],
  allowances: ReadonlyMap<string, TournamentTimeBankAllowanceValue>,
  nowMs = Date.now()
): void {
  if (!tid || uids.length === 0) return;
  const m = eventTbMap(tid);
  for (const uid of uids) {
    if (!uid) continue;
    const a = allowances.get(uid);
    const cur = m.get(uid);
    m.set(uid, {
      extraSeconds: Math.max(0, Number(a?.extraSeconds) || 0),
      unlimitedActivations: a?.unlimitedActivations === true,
      autoActivate: cur?.autoActivate ?? true,
      allowanceReadAtMs: nowMs,
      autoActivateReadAtMs: cur?.autoActivateReadAtMs ?? null,
      updatedAtMs: nowMs,
    });
  }
}

export function setCachedTournamentAutoTimeBankPreferences(
  tid: string | null | undefined,
  prefs: ReadonlyMap<string, boolean>,
  nowMs = Date.now()
): void {
  if (!tid || prefs.size === 0) return;
  const m = eventTbMap(tid);
  for (const [uid, on] of prefs) {
    if (!uid) continue;
    const cur = m.get(uid);
    m.set(uid, {
      extraSeconds: cur?.extraSeconds ?? 0,
      unlimitedActivations: cur?.unlimitedActivations ?? false,
      autoActivate: on !== false,
      allowanceReadAtMs: cur?.allowanceReadAtMs ?? null,
      autoActivateReadAtMs: nowMs,
      updatedAtMs: nowMs,
    });
  }
}

function lookupTb<T>(
  tid: string | null | undefined,
  uids: readonly string[],
  has: (e: TbSlot) => boolean,
  pick: (e: TbSlot) => T
): { cached: Map<string, T>; missingUserIds: string[] } {
  const cached = new Map<string, T>();
  const missingUserIds: string[] = [];
  const m = tid ? tbByEvent.get(tid) : undefined;
  if (!m || !uids.length) return { cached, missingUserIds: [...uids] };
  for (const uid of uids) {
    if (!uid) continue;
    const e = m.get(uid);
    if (e && has(e)) cached.set(uid, pick(e));
    else missingUserIds.push(uid);
  }
  return { cached, missingUserIds };
}

export function lookupCachedTournamentTimeBankExtras(
  tid: string | null | undefined,
  uids: readonly string[],
  nowMs = Date.now()
): { cached: Map<string, TournamentTimeBankAllowanceValue>; missingUserIds: string[] } {
  return lookupTb(
    tid,
    uids,
    (e) => freshRead(e.allowanceReadAtMs, nowMs),
    (e) => ({ extraSeconds: e.extraSeconds, unlimitedActivations: e.unlimitedActivations })
  );
}

export function lookupCachedTournamentAutoTimeBankPreferences(
  tid: string | null | undefined,
  uids: readonly string[],
  nowMs = Date.now()
): { cached: Map<string, boolean>; missingUserIds: string[] } {
  return lookupTb(
    tid,
    uids,
    (e) => freshRead(e.autoActivateReadAtMs, nowMs),
    (e) => e.autoActivate
  );
}

export function decrementCachedTournamentTimeBankExtras(
  tid: string | null | undefined,
  uid: string,
  owed: number,
  nowMs = Date.now()
): void {
  const e = tid && uid && owed > 0 ? tbByEvent.get(tid)?.get(uid) : undefined;
  if (e && e.allowanceReadAtMs !== null) {
    e.extraSeconds = Math.max(0, e.extraSeconds - owed);
    e.updatedAtMs = nowMs;
  }
}

export function updateCachedTournamentTimeBankAutoActivate(
  tid: string | null | undefined,
  uid: string,
  autoActivate: boolean,
  nowMs = Date.now()
): void {
  if (tid && uid)
    setCachedTournamentAutoTimeBankPreferences(tid, new Map([[uid, autoActivate]]), nowMs);
}

export function invalidateTournamentTimeBankUser(
  tid: string | null | undefined,
  uid: string
): void {
  if (tid && uid) tbByEvent.get(tid)?.delete(uid);
}

export function clearTournamentTimeBankCache(tid: string | null | undefined): void {
  if (tid) {
    tbByEvent.delete(tid);
    inFlightWarmByEvent.delete(tid);
  }
}

export function clearAllTournamentTimeBankCachesForTest(): void {
  tbByEvent.clear();
  inFlightWarmByEvent.clear();
}

export function getInFlightTournamentTimeBankWarm(
  tid: string | null | undefined
): Promise<number> | null {
  return tid ? (inFlightWarmByEvent.get(tid) ?? null) : null;
}

async function fetchBatchAllowances(
  uids: string[]
): Promise<Map<string, TournamentTimeBankAllowanceValue>> {
  const out = new Map<string, TournamentTimeBankAllowanceValue>();
  if (!uids.length) return out;
  const v2 = await runWithEventDbPriority('normal', () =>
    supabase
      .rpc('fn_time_bank_allowance_v2', { p_user_ids: uids })
      .abortSignal(AbortSignal.timeout(4_000))
  );
  if (!v2.error) {
    for (const r of (v2.data as any[]) ?? [])
      out.set(r.user_id, {
        extraSeconds: Math.max(0, Number(r.extra_seconds) || 0),
        unlimitedActivations: r.is_lifetime === true && r.unlimited_activations === true,
      });
    return out;
  }
  const code = String((v2.error as any).code ?? '');
  const msg = String(v2.error.message ?? '');
  if (
    code !== 'PGRST202' &&
    code !== '42883' &&
    !/not found|does not exist|schema cache/i.test(msg)
  )
    throw new Error(msg || 'Time Bank Allowance V2 Batch Warm Failed');
  const v1 = await runWithEventDbPriority('normal', () =>
    supabase
      .rpc('fn_time_bank_allowance', { p_user_ids: uids })
      .abortSignal(AbortSignal.timeout(4_000))
  );
  if (v1.error) throw new Error(v1.error.message);
  for (const r of (v1.data as any[]) ?? [])
    out.set(r.user_id, {
      extraSeconds: Math.max(0, Number(r.extra_seconds) || 0),
      unlimitedActivations: false,
    });
  return out;
}

export async function warmTournamentTimeBankEntrants(
  tid: string,
  explicitUids?: readonly string[],
  isActive: () => boolean = () => true,
  options?: { refreshWithinMs?: number }
): Promise<number> {
  if (!tid || !isActive()) return 0;
  const ttlMs = Math.max(
    1_000,
    Math.min(
      TOURNAMENT_TIME_BANK_CACHE_TTL_MS,
      options?.refreshWithinMs ?? TOURNAMENT_TIME_BANK_CACHE_TTL_MS
    )
  );
  const freshWithinWindow = (readAtMs: number | null | undefined, nowMs: number): boolean =>
    typeof readAtMs === 'number' && nowMs - readAtMs < ttlMs;
  const isFullSweep = !explicitUids || explicitUids.length === 0;
  if (isFullSweep) {
    const existing = inFlightWarmByEvent.get(tid);
    if (existing) return existing;
  }
  const runWarm = async (): Promise<number> => {
    let ids: string[];
    if (explicitUids?.length) {
      ids = [...new Set(explicitUids.filter(Boolean))];
    } else {
      const { data, error } = await runWithEventDbPriority('normal', () =>
        supabase
          .from('tournament_players')
          .select('user_id')
          .eq('tournament_id', tid)
          .in('status', ['registered', 'playing'])
          .limit(2_500)
          .abortSignal(AbortSignal.timeout(5_000))
      );
      if (error || !Array.isArray(data) || !isActive()) return 0;
      ids = [...new Set(data.map((r: any) => String(r.user_id ?? '')).filter(Boolean))];
    }
    let warmed = 0;
    for (let i = 0; i < ids.length && isActive(); i += 200) {
      const askedAtMs = Date.now();
      const missing = ids.slice(i, i + 200).filter((u) => {
        const e = tbByEvent.get(tid)?.get(u);
        return !(
          freshWithinWindow(e?.allowanceReadAtMs, askedAtMs) &&
          freshWithinWindow(e?.autoActivateReadAtMs, askedAtMs)
        );
      });
      if (!missing.length) continue;
      const [aRes, pRes] = await Promise.allSettled([
        fetchBatchAllowances(missing),
        readAutoTimeBankPreferences(missing),
      ]);
      if (!isActive()) break;
      const now = Date.now();
      if (aRes.status === 'fulfilled')
        setCachedTournamentTimeBankExtras(tid, missing, aRes.value, now);
      if (pRes.status === 'fulfilled')
        setCachedTournamentAutoTimeBankPreferences(tid, pRes.value, now);
      if (aRes.status === 'fulfilled' || pRes.status === 'fulfilled') warmed += missing.length;
    }
    return warmed;
  };
  const promise = runWarm();
  const trackInFlight = isFullSweep || !inFlightWarmByEvent.has(tid);
  if (trackInFlight) {
    inFlightWarmByEvent.set(tid, promise);
  }
  try {
    return await promise;
  } finally {
    if (trackInFlight && inFlightWarmByEvent.get(tid) === promise) {
      inFlightWarmByEvent.delete(tid);
    }
  }
}
