/**
 * LAW: Engine tournament admission batching (500 IDs) and exact opponent-memory
 * single-flight coalescing + write-invalidated 2,000 ms L1 cache.
 *
 * Forensic provenance (`PokerIQ-Production` `pg_stat_statements` Wave 3 CPU audit):
 * 1. `server/src/tournament/tournamentAdmission.ts` (introduced in `a41e126895a9`,
 *    PR #4808 alongside `20260917061000_mtt_dual_capacity_admission_preparation.sql`):
 *    - `public.fn_ca_tournament_admission_snapshot(p_tournament_ids uuid[])` accepts
 *      `BETWEEN 1 AND 500` unique tournament IDs per call, yet `projectTournamentAdmission`
 *      chunked by `100`, validated `format_contract` inside the per-chunk RPC loop
 *      instead of upfront, and lacked single-flight in-flight chunk coalescing
 *      (`496,346` PostgREST calls, `1,129.7s` DB time, `355.3M` buffer blocks).
 *    - Must chunk by `TOURNAMENT_ADMISSION_SNAPSHOT_BATCH_SIZE = 500`, pre-validate all
 *      parent `format_contract` rows before any RPC fires, coalesce identical concurrent
 *      in-flight chunks, and NEVER cache `admission_abi` across passes.
 *
 * 2. `server/src/services/HorseExactOpponentMemory.ts` (introduced in `f7c2804e81b8`,
 *    PR #9693; receipts `#9921`; bulkhead `#11003`; process-root detach `#11883`):
 *    - `readExactHorseOpponentProfiles` fired uncoalesced `fn_horse_exact_profiles_read`
 *      PostgREST RPCs (`496,444` calls, `842.9s` DB time, `42.0M` buffer blocks).
 *    - Must coalesce concurrent identical in-flight reads, cache validated non-empty
 *      profiles for `2,000 ms` with deep defensive cloning, isolate caller `AbortSignal`s
 *      so an aborted waiter never cancels a still-waiting peer, never cache failed or
 *      invalid responses, emit accurate `horse_exact_memory_read_*` telemetry receipts,
 *      and invalidate affected users on hand commits (`handHistory.ts` and `LightningHandHost.ts`).
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  abortSignal: vi.fn(),
}));

vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc: mocks.rpc,
  },
}));

import * as admissionModule from './tournamentAdmission.js';
import { projectTournamentAdmission } from './tournamentAdmission.js';
import * as exactMemoryModule from '../services/HorseExactOpponentMemory.js';
import { readExactHorseOpponentProfiles } from '../services/HorseExactOpponentMemory.js';
import { freshExploitCounters } from '../engine/HorseOpponentExploit.js';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';

const BASE_TIME_MS = Date.parse('2026-12-21T20:00:00.000Z');

const USER_A = '10000000-0000-4000-8000-000000000001';
const USER_B = '20000000-0000-4000-8000-000000000002';
const DOMAIN = { version: 1, speed: 'lightning', ante: 'big_blind' } as const;

function buildAdmissionResponse(
  ids: readonly string[],
  abi: 'legacy-capacity-v1' | 'unlimited-mtt-v2' = 'legacy-capacity-v1',
  format_contract = 'mtt-v1'
) {
  return {
    error: null,
    data: {
      ok: true,
      admission_abi: abi,
      entries: ids.map((id) => ({
        tournament_id: id,
        format_contract,
        effective_max_players: abi === 'unlimited-mtt-v2' ? null : 20,
      })),
    },
  };
}

function buildExactProfile(userId: string, observedHands = 5) {
  const counters = freshExploitCounters();
  counters.hands = observedHands;
  counters.vpip = 2;
  counters.pfr = 1;
  counters.fHands = Math.min(observedHands, 4);
  counters.fPfr = 1;
  return {
    user_id: userId,
    variant: 'plo4' as const,
    mode: 'cash' as const,
    size: 'short' as const,
    public_memory_domain: { ...DOMAIN },
    observed_hands: observedHands,
    initialized: true,
    last_accepted_hand_id: '77777777-7777-4777-8777-777777777777',
    counters,
    long_counters: { lHands: observedHands, lVpip: 2, lPfr: 1 },
    shown_river: {
      since: BASE_TIME_MS,
      buckets: {
        medium: { bets: 4, shown: 3, strong: 2 },
      },
    },
  };
}

function readTelemetryMap(): Map<string, number> {
  return new Map(drainFires().map((entry) => [entry.feature, entry.fires]));
}

describe('LAW: tournamentAdmission 500-batching and HorseExactOpponentMemory coalescing', () => {
  let clockMs = BASE_TIME_MS;

  beforeEach(() => {
    clockMs += 120_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clockMs);
    enableBrainTelemetry();
    drainFires();

    const invalidate = (
      exactMemoryModule as {
        invalidateExactHorseOpponentProfilesCache?: () => void;
      }
    ).invalidateExactHorseOpponentProfilesCache;
    invalidate?.();

    mocks.rpc.mockReset();
    mocks.abortSignal.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('1. batches fn_ca_tournament_admission_snapshot by 500 IDs and never caches admission_abi across passes', async () => {
    expect(
      (admissionModule as { TOURNAMENT_ADMISSION_SNAPSHOT_BATCH_SIZE?: number })
        .TOURNAMENT_ADMISSION_SNAPSHOT_BATCH_SIZE
    ).toBe(500);

    const rows = Array.from({ length: 501 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      format_contract: 'mtt-v1',
    }));

    mocks.rpc.mockImplementation(async (fn: string, args: { p_tournament_ids: string[] }) => {
      expect(fn).toBe('fn_ca_tournament_admission_snapshot');
      return buildAdmissionResponse(args.p_tournament_ids, 'legacy-capacity-v1');
    });

    const pass1 = await projectTournamentAdmission(rows);
    expect(pass1).toHaveLength(501);
    expect(mocks.rpc.mock.calls.map((call) => call[1].p_tournament_ids.length)).toEqual([500, 1]);
    expect(pass1[0]?.effective_max_players).toBe(20);
    expect(pass1[500]?.effective_max_players).toBe(20);

    // Next pass immediately observes ABI activation without cross-pass caching
    mocks.rpc.mockImplementation(async (_fn: string, args: { p_tournament_ids: string[] }) =>
      buildAdmissionResponse(args.p_tournament_ids, 'unlimited-mtt-v2')
    );
    const pass2 = await projectTournamentAdmission([rows[0]!]);
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(pass2[0]?.admission_abi).toBe('unlimited-mtt-v2');
    expect(pass2[0]?.effective_max_players).toBeNull();
  });

  it('2. pre-validates all parent format_contract rows upfront before firing any PostgREST RPC chunk', async () => {
    mocks.rpc.mockImplementation(async (_fn: string, args: { p_tournament_ids: string[] }) =>
      buildAdmissionResponse(args.p_tournament_ids, 'legacy-capacity-v1')
    );

    const rows = Array.from({ length: 510 }, (_, i) => ({
      id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      format_contract: i === 505 ? 'unproven-format' : 'mtt-v1',
    }));

    await expect(projectTournamentAdmission(rows)).rejects.toThrow();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('3. coalesces concurrent in-flight projectTournamentAdmission reads of the same chunk without cross-pass caching', async () => {
    const chunkRows = Array.from({ length: 3 }, (_, i) => ({
      id: `30000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      format_contract: 'mtt-v1',
    }));

    let resolveRpc!: (value: ReturnType<typeof buildAdmissionResponse>) => void;
    mocks.rpc.mockImplementationOnce(
      (_fn: string, args: { p_tournament_ids: string[] }) =>
        new Promise((resolve) => {
          resolveRpc = () =>
            resolve(buildAdmissionResponse(args.p_tournament_ids, 'legacy-capacity-v1'));
        })
    );

    const inflightA = projectTournamentAdmission(chunkRows);
    const inflightB = projectTournamentAdmission(chunkRows);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);

    resolveRpc(buildAdmissionResponse(chunkRows.map((r) => r.id)));
    const [resA, resB] = await Promise.all([inflightA, inflightB]);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(resA).toEqual(resB);
    expect(resA).not.toBe(resB);
    expect(resA[0]).not.toBe(resB[0]);

    // Immediately after settling, a fresh pass performs a fresh RPC
    mocks.rpc.mockImplementationOnce(async (_fn: string, args: { p_tournament_ids: string[] }) =>
      buildAdmissionResponse(args.p_tournament_ids, 'unlimited-mtt-v2')
    );
    const nextPass = await projectTournamentAdmission(chunkRows);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(nextPass[0]?.effective_max_players).toBeNull();
  });

  it('4. coalesces concurrent readExactHorseOpponentProfiles calls into 1 RPC with deep defensive cloning and receipts', async () => {
    let resolveRpc!: () => void;
    mocks.rpc.mockReturnValue({ abortSignal: mocks.abortSignal });
    mocks.abortSignal.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRpc = () =>
            resolve({
              data: [buildExactProfile(USER_A, 7), buildExactProfile(USER_B, 9)],
              error: null,
            });
        })
    );

    const call1 = readExactHorseOpponentProfiles([USER_B, USER_A], 'plo4', 'cash', 'short', DOMAIN);
    const call2 = readExactHorseOpponentProfiles(
      [USER_A, USER_B, USER_A],
      'plo4',
      'cash',
      'short',
      DOMAIN
    );
    const call3 = readExactHorseOpponentProfiles([USER_A, USER_B], 'plo4', 'cash', 'short', DOMAIN);

    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    resolveRpc();

    const [p1, p2, p3] = await Promise.all([call1, call2, call3]);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(p1).toHaveLength(2);
    expect(p1).toEqual(p2);
    expect(p2).toEqual(p3);

    // Mutate deep nested structures on caller 1's payload; peers & cached copy must remain intact
    p1[0]!.counters.pfr = 999;
    (p1[0]!.public_memory_domain as { speed: string }).speed = 'table';
    p1[0]!.shown_river!.buckets.medium!.shown = 777;
    p1.pop();

    expect(p2).toHaveLength(2);
    expect(p2[0]!.counters.pfr).toBe(1);
    expect(p2[0]!.public_memory_domain!.speed).toBe('lightning');
    expect(p2[0]!.shown_river!.buckets.medium!.shown).toBe(3);

    const fired = readTelemetryMap();
    expect(fired.get('horse_exact_memory_read_ok')).toBe(3);
    const latencyFires = [...fired.entries()]
      .filter(([key]) => key.startsWith('horse_exact_memory_read_ms_'))
      .reduce((sum, [, count]) => sum + count, 0);
    expect(latencyFires).toBe(3);
  });

  it('5. caches validated profiles for 2,000 ms, supports user-scoped invalidation, and refreshes past TTL', async () => {
    const ttl = (exactMemoryModule as { HORSE_EXACT_OPPONENT_PROFILES_CACHE_TTL_MS?: number })
      .HORSE_EXACT_OPPONENT_PROFILES_CACHE_TTL_MS;
    const invalidate = (
      exactMemoryModule as {
        invalidateExactHorseOpponentProfilesCache?: (userIds?: Iterable<string>) => void;
      }
    ).invalidateExactHorseOpponentProfilesCache;

    expect(ttl).toBe(2_000);
    expect(typeof invalidate).toBe('function');

    mocks.rpc.mockReturnValue({ abortSignal: mocks.abortSignal });
    mocks.abortSignal
      .mockResolvedValueOnce({ data: [buildExactProfile(USER_A, 5)], error: null })
      .mockResolvedValueOnce({ data: [buildExactProfile(USER_B, 10)], error: null })
      .mockResolvedValueOnce({ data: [buildExactProfile(USER_A, 6)], error: null })
      .mockResolvedValueOnce({ data: [buildExactProfile(USER_B, 11)], error: null });

    const a1 = await readExactHorseOpponentProfiles([USER_A], 'plo4', 'cash', 'short', DOMAIN);
    const b1 = await readExactHorseOpponentProfiles([USER_B], 'plo4', 'cash', 'short', DOMAIN);
    expect(a1[0]?.observed_hands).toBe(5);
    expect(b1[0]?.observed_hands).toBe(10);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);

    // Mutate returned copy and read again within 2,000 ms TTL
    a1[0]!.counters.hands = 9999;
    vi.setSystemTime(clockMs + 1_999);
    const aCached = await readExactHorseOpponentProfiles([USER_A], 'plo4', 'cash', 'short', DOMAIN);
    const bCached = await readExactHorseOpponentProfiles([USER_B], 'plo4', 'cash', 'short', DOMAIN);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(aCached[0]?.counters.hands).toBe(5);
    expect(bCached[0]?.observed_hands).toBe(10);

    // User-scoped invalidation evicts USER_A without evicting disjoint USER_B
    invalidate!([USER_A]);
    const aRefreshed = await readExactHorseOpponentProfiles(
      [USER_A],
      'plo4',
      'cash',
      'short',
      DOMAIN
    );
    const bStillCached = await readExactHorseOpponentProfiles(
      [USER_B],
      'plo4',
      'cash',
      'short',
      DOMAIN
    );
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(aRefreshed[0]?.observed_hands).toBe(6);
    expect(bStillCached[0]?.observed_hands).toBe(10);

    // Past USER_B's 2,000 ms TTL -> refreshes cleanly
    vi.setSystemTime(clockMs + 2_001);
    const bExpired = await readExactHorseOpponentProfiles(
      [USER_B],
      'plo4',
      'cash',
      'short',
      DOMAIN
    );
    expect(mocks.rpc).toHaveBeenCalledTimes(4);
    expect(bExpired[0]?.observed_hands).toBe(11);
  });

  it('6. isolates caller AbortSignals so an aborted waiter rejects immediately while a peer waiter completes', async () => {
    let capturedRpcSignal: AbortSignal | undefined;
    let resolveRpc!: () => void;

    mocks.rpc.mockReturnValue({ abortSignal: mocks.abortSignal });
    mocks.abortSignal.mockImplementationOnce((sig: AbortSignal) => {
      capturedRpcSignal = sig;
      return new Promise((resolve) => {
        resolveRpc = () => resolve({ data: [buildExactProfile(USER_A, 8)], error: null });
      });
    });

    const controllerA = new AbortController();
    const controllerB = new AbortController();

    const waiterA = readExactHorseOpponentProfiles(
      [USER_A],
      'plo4',
      'cash',
      'short',
      DOMAIN,
      controllerA.signal
    );
    const waiterB = readExactHorseOpponentProfiles(
      [USER_A],
      'plo4',
      'cash',
      'short',
      DOMAIN,
      controllerB.signal
    );

    expect(mocks.rpc).toHaveBeenCalledTimes(1);

    // Abort caller A while the shared RPC is still pending
    controllerA.abort(new DOMException('caller A timed out', 'AbortError'));
    await expect(waiterA).rejects.toThrow();
    expect(capturedRpcSignal?.aborted).toBe(false);

    // Underlying RPC finishes and resolves cleanly for caller B
    resolveRpc();
    const resultB = await waiterB;
    expect(resultB[0]?.observed_hands).toBe(8);

    const fired = readTelemetryMap();
    expect(fired.get('horse_exact_memory_read_timeout')).toBe(1);
    expect(fired.get('horse_exact_memory_read_ok')).toBe(1);
  });

  it('7. never caches failed or invalid responses and wires commit invalidation into handHistory and LightningHandHost', async () => {
    mocks.rpc.mockReturnValue({ abortSignal: mocks.abortSignal });

    // 1st call: transport error -> not cached
    mocks.abortSignal.mockResolvedValueOnce({
      data: null,
      error: { code: 'PGRST000', message: 'transient_down' },
    });
    await expect(
      readExactHorseOpponentProfiles([USER_A], 'plo4', 'cash', 'short', DOMAIN)
    ).rejects.toThrow('exact public memory unavailable');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);

    // Advance past 1.5s bulkhead cooldown (still inside 2.0s cache TTL!)
    vi.setSystemTime(clockMs + 1_600);

    // 2nd call: invalid payload -> not cached
    const corrupt = buildExactProfile(USER_A, 3) as Record<string, unknown>;
    delete corrupt.public_memory_domain;
    mocks.abortSignal.mockResolvedValueOnce({ data: [corrupt], error: null });
    await expect(
      readExactHorseOpponentProfiles([USER_A], 'plo4', 'cash', 'short', DOMAIN)
    ).rejects.toThrow('exact public memory unavailable');
    expect(mocks.rpc).toHaveBeenCalledTimes(2);

    // 3rd call (still within 400ms of call 2): valid payload -> succeeds and caches
    mocks.abortSignal.mockResolvedValueOnce({
      data: [buildExactProfile(USER_A, 12)],
      error: null,
    });
    const valid1 = await readExactHorseOpponentProfiles([USER_A], 'plo4', 'cash', 'short', DOMAIN);
    expect(valid1[0]?.observed_hands).toBe(12);
    expect(mocks.rpc).toHaveBeenCalledTimes(3);

    // 4th call within TTL -> served from cache without another RPC
    const valid2 = await readExactHorseOpponentProfiles([USER_A], 'plo4', 'cash', 'short', DOMAIN);
    expect(valid2[0]?.observed_hands).toBe(12);
    expect(mocks.rpc).toHaveBeenCalledTimes(3);

    // Verify commit-path invalidation wiring in handHistory.ts and LightningHandHost.ts
    const handHistorySrc = readFileSync(
      new URL('../services/supabase/handHistory.ts', import.meta.url),
      'utf8'
    );
    const lightningHostSrc = readFileSync(
      new URL('../lightning/LightningHandHost.ts', import.meta.url),
      'utf8'
    );
    expect(handHistorySrc).toContain('invalidateExactHorseOpponentProfilesCache');
    expect(lightningHostSrc).toContain('invalidateExactHorseOpponentProfilesCache');
  });
});
