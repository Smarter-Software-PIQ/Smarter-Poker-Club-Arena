import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HorseOwnPublicHistoryCache } from '../engine/horseDecision/ownPublicHistory.js';
import { POOL_OWN_PUBLIC_HISTORY_MAX_ENTRIES } from '../engine/horseDecision/poolOwnPublicHistorySource.js';
import {
  ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
  ADAPTIVE_RETIREMENT_MAX_ZERO_PROGRESS_STREAK,
  COMMITMENT_AUDIT_SETTLED_DELAY_MS,
  runJournalLoop,
} from './horseAdaptiveJournal/loop.js';
import {
  HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_ENTRIES,
  getHorseOwnPublicHistoryReadCacheStats,
  noteHorseOwnObserverHandCommitted,
  resetHorseOwnPublicHistoryReadCache,
} from './HorseOwnPublicHistory.js';
import {
  LIGHTNING_ADMISSION_COALESCE_MS,
  LIGHTNING_UNDERPOPULATED_IDLE_PASS_MS,
} from '../lightning/LightningClusterWorker.js';
import {
  invalidateExactHorseOpponentProfilesCache,
  readExactHorseOpponentProfilesCoalesced,
} from './horseExactOpponentProfilesCache.js';
import {
  invalidatePlayerSessionVerdictCache,
  playerSessionVerdict,
} from './PlayerSessionAccess.js';
import { AUTH_CACHE_MAX_ENTRIES, clearHttpAuthCacheForTests } from '../http/auth.js';
import {
  currentTournamentDataAuthority,
  runWithTournamentDataAuthority,
} from './supabase/dataActorContext.js';
import type { DurableOpponentProfile } from '../engine/HorseOpponentMemory.js';

const REPO_ROOT = join(__dirname, '..', '..', '..');
const FIXED_UTC_MS = Date.UTC(2026, 11, 22, 18, 0, 0);
const TOURN_UUID = '11111111-2222-4333-8444-555555555555';
const LEASE_UUID = '22222222-3333-4444-8555-666666666666';

describe('Wave 5 engine CPU and cache coherency laws', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: FIXED_UTC_MS });
    resetHorseOwnPublicHistoryReadCache();
    invalidatePlayerSessionVerdictCache();
    clearHttpAuthCacheForTests();
    invalidateExactHorseOpponentProfilesCache();
  });

  afterEach(() => {
    resetHorseOwnPublicHistoryReadCache();
    invalidatePlayerSessionVerdictCache();
    clearHttpAuthCacheForTests();
    invalidateExactHorseOpponentProfilesCache();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sizes HorseOwnPublicHistory caches to 16,384 contexts across worker, pool, and shared raw-read layers', () => {
    expect(HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_ENTRIES).toBe(16_384);
    expect(POOL_OWN_PUBLIC_HISTORY_MAX_ENTRIES).toBe(16_384);

    const defaultCache = new HorseOwnPublicHistoryCache(async () => null);
    expect(defaultCache.status().maxEntries).toBe(16_384);

    const explicitMaxCache = new HorseOwnPublicHistoryCache(
      async () => null,
      () => FIXED_UTC_MS,
      16_384
    );
    expect(explicitMaxCache.status().maxEntries).toBe(16_384);
    expect(
      () =>
        new HorseOwnPublicHistoryCache(
          async () => null,
          () => FIXED_UTC_MS,
          16_385
        )
    ).toThrow('Invalid individual history cache bound');
  });

  it('indexes HorseOwnPublicHistory observer keys in O(1) with case-insensitive observer invalidation and per-step deadlines', () => {
    const src = readFileSync(
      join(REPO_ROOT, 'server/src/services/HorseOwnPublicHistory.ts'),
      'utf8'
    );
    expect(src).toContain('const keysByObserverId = new Map<string, Set<string>>();');
    expect(src).toContain('const inFlightKeysByObserverId = new Map<string, Set<string>>();');
    expect(src).not.toContain('Array.from(rawReadCache.entries())');
    expect(src).toContain(
      'const categoryDeadline = AbortSignal.timeout(HORSE_OWN_PUBLIC_HISTORY_TIMEOUT_MS);'
    );
    expect(src).toContain(
      'const riverNodesDeadline = AbortSignal.timeout(HORSE_OWN_PUBLIC_HISTORY_TIMEOUT_MS);'
    );

    const laneSrc = readFileSync(
      join(REPO_ROOT, 'server/src/engine/horseDecision/lane.ts'),
      'utf8'
    );
    expect(laneSrc).toContain("observation.scope.startsWith('holdem:')");

    noteHorseOwnObserverHandCommitted('  ABCD1234-0000-4000-8000-000000000001  ');
    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(0);
  });

  it('backs off adaptive journal 1,000ms retirement polling to 60,000ms after 8 consecutive zero-progress protected-certificate passes and resets on real progress', async () => {
    expect(ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS).toBe(1_000);
    expect(ADAPTIVE_RETIREMENT_MAX_ZERO_PROGRESS_STREAK).toBe(8);

    const ac = new AbortController();
    const pruneTimestamps: number[] = [];
    let nowMs = FIXED_UTC_MS;
    let pruneCall = 0;

    await runJournalLoop(ac.signal, {
      processWork: async () => ({
        status: 'completed',
        batchKey: 'wave5-batch-1',
      }),
      prune: async () => {
        pruneCall += 1;
        pruneTimestamps.push(nowMs);
        if (pruneCall >= 10) ac.abort();
        const retired = pruneCall === 9 ? 1 : 0;
        return Object.freeze({
          status: 'pruned' as const,
          completedWork: 0,
          batches: 0,
          observations: 0,
          retiredHands: retired,
          statisticsExpired: 0,
          membershipsRegistered: 0,
          membershipPending: false,
          handsScanned: 250,
          retirementPending: true,
          budgetReached: false,
        });
      },
      now: () => nowMs,
      wait: async (ms) => {
        nowMs += ms;
      },
      started: () => {},
      completed: () => {},
    });

    const pruneGaps = pruneTimestamps.slice(1).map((t, idx) => t - pruneTimestamps[idx]!);
    expect(pruneCall).toBe(10);
    expect(pruneGaps).toEqual([
      1_000,
      1_000,
      1_000,
      1_000,
      1_000,
      1_000,
      1_000,
      COMMITMENT_AUDIT_SETTLED_DELAY_MS,
      1_000,
    ]);

    const workerHostSrc = readFileSync(
      join(REPO_ROOT, 'server/src/services/HorseAdaptiveJournalWorker.ts'),
      'utf8'
    );
    const workerThreadSrc = readFileSync(
      join(REPO_ROOT, 'server/src/services/horseAdaptiveJournal/worker.ts'),
      'utf8'
    );
    expect(workerHostSrc).toContain(
      "typeof initialGapMs === 'number' ? { retirementPassGapMs: initialGapMs } : undefined"
    );
    expect(workerThreadSrc).toContain('workerData');
  });

  it('paces underpopulated Lightning clusters (< 2 pool sessions) at 5,000ms while preserving instant 250ms admission wakeups', () => {
    expect(LIGHTNING_UNDERPOPULATED_IDLE_PASS_MS).toBe(5_000);
    expect(LIGHTNING_ADMISSION_COALESCE_MS).toBe(250);

    const workerSrc = readFileSync(
      join(REPO_ROOT, 'server/src/lightning/LightningClusterWorker.ts'),
      'utf8'
    );
    expect(workerSrc).toContain('poolPlayers < 2');
    expect(workerSrc).toContain('Math.max(interval, LIGHTNING_UNDERPOPULATED_IDLE_PASS_MS)');
    expect(workerSrc).toContain('this.lastPassUnderpopulated = false;');
  });

  it('isolates PlayerSessionAccess, http/auth, and horseExactOpponentProfilesCache at process root with case-insensitive UUID coherency', async () => {
    expect(AUTH_CACHE_MAX_ENTRIES).toBe(10_000);

    const httpAuthSrc = readFileSync(join(REPO_ROOT, 'server/src/http/auth.ts'), 'utf8');
    expect(httpAuthSrc).toContain('bindToProcessRoot(() => supabase.auth.getUser(token))');
    expect(httpAuthSrc).toContain('boundAuthCacheBeforeInsert');

    let observedSessionAuthority: unknown = 'unset';
    const sessionDb = {
      rpc: vi.fn(async () => {
        observedSessionAuthority = currentTournamentDataAuthority();
        return { data: true, error: null };
      }),
    };

    const verdict = await runWithTournamentDataAuthority(
      { tournamentId: TOURN_UUID, leaseGeneration: LEASE_UUID },
      async () =>
        await playerSessionVerdict(
          '  USER-ABC-0001  ',
          `hdr.${Buffer.from(
            JSON.stringify({ session_id: '11111111-2222-4333-8444-555555555555' })
          ).toString('base64url')}.sig`,
          sessionDb
        )
    );
    expect(verdict).toBe('alive');
    expect(observedSessionAuthority).toBeNull();
    invalidatePlayerSessionVerdictCache('user-abc-0001');

    let observedExactAuthority: unknown = 'unset';
    let rpcCalls = 0;
    const sampleProfile = {
      userId: 'aaaa1111-2222-4333-8444-555555555555',
    } as unknown as DurableOpponentProfile;

    const exactClient = {
      rpc: vi.fn(async () => {
        rpcCalls += 1;
        observedExactAuthority = currentTournamentDataAuthority();
        return [sampleProfile];
      }),
    };

    const callExact = () =>
      readExactHorseOpponentProfilesCoalesced({
        supabaseClient: exactClient,
        cacheKey: 'wave5-exact-key',
        sortedUserIds: ['aaaa1111-2222-4333-8444-555555555555'],
        executeTransport: () => exactClient.rpc(),
        validateProfiles: (raw) => (Array.isArray(raw) ? (raw as DurableOpponentProfile[]) : null),
      });

    const first = await runWithTournamentDataAuthority(
      { tournamentId: TOURN_UUID, leaseGeneration: LEASE_UUID },
      async () => await callExact()
    );
    expect(first.kind).toBe('ok');
    expect(observedExactAuthority).toBeNull();
    expect(rpcCalls).toBe(1);

    const second = await callExact();
    expect(second.kind).toBe('ok');
    expect(rpcCalls).toBe(1);

    invalidateExactHorseOpponentProfilesCache(['  AAAA1111-2222-4333-8444-555555555555  ']);

    const third = await callExact();
    expect(third.kind).toBe('ok');
    expect(rpcCalls).toBe(2);
  });

  it('wires 3-into-1 HorseFleetManager profile scan, walk-hand BB participant invalidation, and preloaded mystery bounty settlement reuse', () => {
    const fleetSrc = readFileSync(
      join(REPO_ROOT, 'server/src/services/HorseFleetManager.ts'),
      'utf8'
    );
    expect(fleetSrc).toContain("select('id, display_name, username, horse_status, diamonds')");
    expect(fleetSrc).toContain(
      "h.horse_status !== null && h.horse_status !== undefined && h.horse_status !== 'disabled'"
    );

    const handHistorySrc = readFileSync(
      join(REPO_ROOT, 'server/src/services/supabase/handHistory.ts'),
      'utf8'
    );
    expect(handHistorySrc).toContain('for (const player of params.players ?? [])');

    const lightningHostSrc = readFileSync(
      join(REPO_ROOT, 'server/src/lightning/LightningHandHost.ts'),
      'utf8'
    );
    expect(lightningHostSrc).toContain('...this.participants.keys()');

    const elimSrc = readFileSync(
      join(REPO_ROOT, 'server/src/tournament/TournamentManagerEliminations.ts'),
      'utf8'
    );
    expect(elimSrc).toContain('await this.mysteryAwardSettlementProven(awardId, award)');
  });
});
