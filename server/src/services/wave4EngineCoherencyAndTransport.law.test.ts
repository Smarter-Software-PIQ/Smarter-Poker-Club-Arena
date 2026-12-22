/**
 * LAW: Wave 4 Club Arena Engine Coherency & Transport Hardening
 *
 * Registry: docs/laws.d/server-src-services-wave4EngineCoherencyAndTransport.md
 *
 * Covers all 5 Wave 4 engine coherency, isolation, and CPU/heap hotspot classes:
 *   1. `handHistory.ts` lost-ACK idempotent replay (`stackResult.replay === true`)
 *      must still invalidate `HorseExactOpponentMemory` so `dispatchCompletedHandObservation`
 *      never reads stale pre-commit profiles.
 *   2. `tournamentAdmission.ts` single-flight `fn_ca_tournament_admission_snapshot`
 *      must execute at process root (`bindToProcessRoot`) with zero `TournamentManager`
 *      `AsyncLocalStorage` or `BackgroundDatabaseBulkhead` leakage, and
 *      `TournamentRecurringService.ensureSatelliteHeadsUps` must guard malformed
 *      `format_contract` rows per row instead of aborting all 200 targets.
 *   3. `ploLightningPostHumanDemandCache.ts` must execute `fetcher()` at process root
 *      and invalidate across ALL cash seat arrivals (including `2 <= committed.length <= 6`
 *      via `ServerTableEngine.noteSeatArrival`, `ServerTableEngineBase.adoptSeatRoster`,
 *      and `HorseFleetManager.lineOnSeatCommitted`) and SQL-internal departures
 *      (`closeHourlyCashTable` and `ClusterController` mutating ticks).
 *   4. `PlayerSessionAccess.ts` bounds `PLAYER_SESSION_VERDICT_CACHE_TTL_MS` to `2_500` ms,
 *      invalidates cached session verdicts when GoTrue rejects a known user's token in
 *      `http/auth.ts` or `EngineWebSocketServer.ts`, wires `onRecovered` in
 *      `subscribePlayerAccessRevocations` (`server/src/index.ts`), normalizes
 *      `leaseGeneration.toLowerCase()` across `HorseDecisionHandBinding.ts`, and notifies
 *      `ownPublicHistory` on zero-turn dealt Horses (walks / blind all-ins) and
 *      retained-hand recoveries while aligning `poolOwnPublicHistorySource.ts`
 *      `ownHandsSinceRead` + `ownPublicHistoryIsAsOfItsReadOn()` eviction with
 *      `HorseOwnPublicHistory.ts`.
 *   5. Sibling CPU/heap hotspots:
 *      - S1: `privateRecordTopicAllowed` executes a zero-client-allocation bounded
 *        PostgREST `fetch` using `SUPABASE_PUBLISHABLE_KEY` (never allocating
 *        per-call `SupabaseClient` instances or exposing service-role credentials).
 *      - S2: `TableViewerAccess` and `TournamentViewerAccess` share a `WeakMap`-keyed
 *        single-flight + `15,000 ms` defensive-cloned `fn_club_scope_ids` cache
 *        (`clubScopeIdsCache.ts`) while keeping `club_members`, `table_seats`, and
 *        `tournament_players` checks 100% live.
 *      - S3: `HorseFleetManager` and `HorseLightningPrimeRead` share one `WeakMap`-isolated
 *        single-flight coalesced `60,000 ms` reader for `fn_lightning_prime_time_targets`.
 */

import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sliceCall, sliceMethod } from '../testHelpers/sourceWindow.js';

import { supabase, privateRecordTopicAllowed } from './supabase/client.js';
import {
  currentTournamentIdOrNull,
  runWithTournamentDataAuthority,
  stampOwnedDataActorHeaders,
} from './supabase/dataActorContext.js';
import {
  isInBackgroundDbLane,
  runInBackgroundDbLane,
} from './supabase/backgroundDatabaseBulkhead.js';
import {
  invalidateExactHorseOpponentProfilesCache,
  readExactHorseOpponentProfiles,
} from './HorseExactOpponentMemory.js';
import { freshExploitCounters } from '../engine/HorseOpponentExploit.js';
import {
  flushPendingHandHistoryObservationsForTests,
  logHandHistory,
  resumeRetainedHandSubmission,
} from './supabase/handHistory.js';
import { projectTournamentAdmission } from '../tournament/tournamentAdmission.js';
import { TournamentRecurringService } from './TournamentRecurringService.js';
import {
  invalidatePloLightningPostHumanDemandCache,
  readPloLightningPostHumanDemandCoalesced,
} from './ploLightningPostHumanDemandCache.js';
import { HorseFleetManager } from './HorseFleetManager.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { ServerTableEngineBase } from '../engine/ServerTableEngineBase.js';
import { closeHourlyCashTable } from './supabase/cashHourlyTables.js';
import { ClusterController } from '../cluster/ClusterController.js';
import {
  PLAYER_SESSION_VERDICT_CACHE_TTL_MS,
  getPlayerSessionVerdictCacheStats,
  invalidatePlayerSessionVerdictCache,
  playerSessionVerdict,
  subscribePlayerAccessRevocations,
  subscribePlayerSessionRevocations,
} from './PlayerSessionAccess.js';
import { authenticateRequest } from '../http/auth.js';
import { EngineWebSocketServer } from '../transport/EngineWebSocketServer.js';
import {
  anchorHorseDecisionHand,
  bindHorseDecisionToCommittedHand,
  captureHorseHandJournalContext,
  horseCompletedHandKey,
} from '../engine/HorseDecisionHandBinding.js';
import { createPoolOwnPublicHistorySource } from '../engine/horseDecision/poolOwnPublicHistorySource.js';
import { setOwnPublicHistoryAsOfReadForTest } from '../engine/horseDecision/ownPublicHistoryAsOfReadSwitch.js';
import {
  HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
  getHorseOwnPublicHistoryReadCacheStats,
  readHorseOwnPublicHistory,
  resetHorseOwnPublicHistoryReadCache,
} from './HorseOwnPublicHistory.js';
import {
  LiveHorseDecisionWorkerPool,
  startLiveHorseDecisionWorker,
  stopLiveHorseDecisionWorker,
} from '../engine/horseDecision/lane.js';
import type { WorkerLike } from '../engine/horseDecision/client.js';
import {
  buildHorseDecisionKey,
  type CompletedHandObservation,
  type HorseDecisionWorkerRequest,
  type HorseDecisionWorkerResponse,
} from '../engine/horseDecision/protocol.js';
import { observeLightningHand } from '../lightning/LightningHorseObservation.js';
import { authorizeTableViewer } from './TableViewerAccess.js';
import { tournamentViewerVerdict } from './TournamentViewerAccess.js';
import { invalidateClubScopeIdsCache } from './clubScopeIdsCache.js';
import { lightningPrimeRuleRead } from './HorseLightningPrimeRead.js';
import { invalidateLightningPrimeTargetsCache } from './lightningPrimeTargetsCache.js';
import { captureAcceptedTerminal } from './horseDecisionJournal/acceptedTerminal.js';
import {
  heroId,
  opponentId,
  requestAt,
  tableId as fixtureTableId,
  workerHarness,
} from '../testing/horseRegression/plan/fixture.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const ACTOR_A = '11111111-1111-4111-8111-111111111111';
const ACTOR_B = '22222222-2222-4222-8222-222222222222';
const TABLE_1 = '33333333-3333-4333-8333-333333333333';
const TOURNAMENT_1 = '44444444-4444-4444-8444-444444444444';
const LEASE_1 = '55555555-5555-4555-8555-555555555555';
const HAND_1 = '66666666-6666-4666-8666-666666666666';
const CLUB_1 = '77777777-7777-4777-8777-777777777777';
const SESSION_1 = '88888888-8888-4888-8888-888888888888';
const DOMAIN_CASH = { version: 1 as const, speed: 'table' as const, ante: 'none' as const };

function buildExactProfile(userId: string, observedHands: number) {
  const counters = freshExploitCounters();
  counters.hands = observedHands;
  counters.vpip = 2;
  counters.pfr = 1;
  return {
    user_id: userId,
    variant: 'nlh' as const,
    mode: 'cash' as const,
    size: 'hu' as const,
    public_memory_domain: { ...DOMAIN_CASH },
    observed_hands: observedHands,
    initialized: true,
    last_accepted_hand_id: HAND_1,
    counters,
    long_counters: { lHands: observedHands, lVpip: 2, lPfr: 1 },
  };
}

class LocalDecisionWorker extends EventEmitter implements WorkerLike {
  readonly sent: HorseDecisionWorkerRequest[] = [];
  readonly h = workerHarness({}, (m: HorseDecisionWorkerResponse) =>
    queueMicrotask(() => this.emit('message', structuredClone(m)))
  );
  postMessage(m: HorseDecisionWorkerRequest) {
    this.sent.push(structuredClone(m));
    this.h.runtime.receive(structuredClone(m));
  }
  async terminate() {
    await this.h.close();
    return 0;
  }
}

describe('LAW: Wave 4 Club Arena Engine Coherency & Transport Hardening', () => {
  beforeEach(() => {
    invalidateExactHorseOpponentProfilesCache();
    invalidatePloLightningPostHumanDemandCache();
    invalidatePlayerSessionVerdictCache();
    invalidateClubScopeIdsCache();
    invalidateLightningPrimeTargetsCache();
    resetHorseOwnPublicHistoryReadCache();
    setOwnPublicHistoryAsOfReadForTest(false);
  });

  afterEach(async () => {
    setOwnPublicHistoryAsOfReadForTest(false);
    invalidateExactHorseOpponentProfilesCache();
    invalidatePloLightningPostHumanDemandCache();
    invalidatePlayerSessionVerdictCache();
    invalidateClubScopeIdsCache();
    invalidateLightningPrimeTargetsCache();
    resetHorseOwnPublicHistoryReadCache();
    await stopLiveHorseDecisionWorker().catch(() => undefined);
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. handHistory lost-ACK idempotent replay (stackResult.replay === true) invalidates HorseExactOpponentMemory so observation reads fresh profiles', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T02:00:00.000Z') });

    const localWorkers: LocalDecisionWorker[] = [];
    await startLiveHorseDecisionWorker({
      workers: 1,
      journalCapacity: { shards: 1 },
      styleSwitchRead: false,
      optionTrialRead: false,
      optionRegistryPublish: false,
      runtimeSettings: false,
      workerFactory: () => {
        const w = new LocalDecisionWorker();
        localWorkers.push(w);
        void w.h.runtime.start();
        return w;
      },
    });

    let exactReadCount = 0;
    let commitAttempt = 0;
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'is', 'in', 'limit']) {
        chain[m] = () => chain;
      }
      if (table === 'horse_exploit_profiles') {
        const p = Promise.resolve({ data: [], error: null });
        chain.abortSignal = () => p;
        return chain;
      }
      chain.maybeSingle = async () => ({ data: null, error: null });
      chain.abortSignal = () => Promise.resolve({ data: [], error: null });
      return chain;
    }) as unknown as typeof supabase.from);
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string) => {
      if (fn === 'fn_horse_exact_profiles_read') {
        exactReadCount += 1;
        const observedHands = exactReadCount === 1 ? 5 : 6;
        const p = Promise.resolve({
          data: [buildExactProfile(ACTOR_A, observedHands)],
          error: null,
        });
        return Object.assign(p, { abortSignal: () => p });
      }
      if (fn === 'fn_ca_commit_hand_settlement') {
        commitAttempt += 1;
        if (commitAttempt === 1) {
          return Promise.resolve({
            data: null,
            error: { message: 'fetch failed: socket hang up after DB commit' },
          });
        }
        return Promise.resolve({
          data: {
            success: true,
            atomic_hand_commit: true,
            history_id: HAND_1,
            replay: true,
          },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    }) as unknown as typeof supabase.rpc);

    // Prime L1 exact-memory cache with pre-commit observed_hands = 5
    const preCommit = await readExactHorseOpponentProfiles(
      [ACTOR_A],
      'nlh',
      'cash',
      'hu',
      DOMAIN_CASH
    );
    expect(preCommit[0]?.observed_hands).toBe(5);
    expect(exactReadCount).toBe(1);

    const pendingCommit = logHandHistory({
      tableId: TABLE_1,
      handId: HAND_1,
      handNumber: 101,
      gameVariant: 'nlh',
      smallBlind: 1,
      bigBlind: 2,
      potSize: 4,
      rakeAmount: 0,
      communityCards: [],
      publicMemoryDomain: DOMAIN_CASH,
      players: [
        { userId: ACTOR_A, username: 'PlayerA', seat: 1, stack: 100, cards: [] },
        { userId: ACTOR_B, username: 'HorseB', seat: 2, stack: 100, cards: [] },
      ],
      roster: [
        { userId: ACTOR_A, isHorse: false },
        { userId: ACTOR_B, isHorse: true },
      ],
      winners: [{ userId: ACTOR_B, amount: 4 }],
      actions: [{ seat: 1, userId: ACTOR_A, action: 'fold', amount: 0, stage: 'preflop' }],
      atomicCommit: {
        stacks: [
          { user_id: ACTOR_A, stack: 99, stack_before: 100 },
          { user_id: ACTOR_B, stack: 101, stack_before: 100 },
        ],
        rake: 0,
        bbj: 0,
        leaseInstanceId: 'engine-1',
        leaseGeneration: LEASE_1,
      },
    });

    await vi.advanceTimersByTimeAsync(500);
    const committed = await pendingCommit;
    expect(committed.settlementCommitted).toBe(true);
    expect(committed.stackResult?.replay).toBe(true);

    await flushPendingHandHistoryObservationsForTests();
    expect(rpcSpy).toHaveBeenCalled();

    const observedJob = localWorkers[0]!.sent.find((m) => m.type === 'OBSERVE_COMPLETED_HAND');
    expect(observedJob).toBeDefined();
    expect(observedJob?.durableOpponentProfiles?.[0]?.observed_hands).toBe(6);
  });

  it('2. tournamentAdmission isolates single-flight batch RPCs at process root and TournamentRecurringService guards malformed satellite target rows per row', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T02:00:00.000Z') });

    const capturedCalls: Array<{
      tournamentId: string | null;
      inBgLane: boolean;
      actorHeader: string | null;
      tournamentHeader: string | null;
    }> = [];

    vi.spyOn(supabase, 'rpc').mockImplementation((async (
      fn: string,
      args?: Record<string, unknown>
    ) => {
      if (fn === 'fn_ca_tournament_admission_snapshot') {
        const stamped = stampOwnedDataActorHeaders(new Headers());
        capturedCalls.push({
          tournamentId: currentTournamentIdOrNull(),
          inBgLane: isInBackgroundDbLane(),
          actorHeader: stamped.get('x-smarter-data-actor'),
          tournamentHeader: stamped.get('x-smarter-tournament-id'),
        });
        const ids = (args?.p_tournament_ids as string[]) ?? [];
        return {
          data: {
            ok: true,
            admission_abi: 'unlimited-mtt-v2',
            entries: ids.map((id) => ({
              tournament_id: id,
              format_contract: 'mtt-v1',
              effective_max_players: null,
            })),
          },
          error: null,
        };
      }
      return { data: null, error: null };
    }) as unknown as typeof supabase.rpc);

    const projected = await runWithTournamentDataAuthority(
      { tournamentId: TOURNAMENT_1, leaseGeneration: LEASE_1 },
      () =>
        runInBackgroundDbLane('admission_leak_probe', () =>
          projectTournamentAdmission([{ id: TOURNAMENT_1, format_contract: 'mtt-v1' }])
        )
    );
    expect(projected).toHaveLength(1);
    expect(capturedCalls).toEqual([
      {
        tournamentId: null,
        inBgLane: false,
        actorHeader: 'service',
        tournamentHeader: null,
      },
    ]);

    // 2B: Per-row format_contract guard in TournamentRecurringService.ensureSatelliteHeadsUps
    const startIso = new Date(Date.now() + 6 * 60 * 60_000).toISOString();
    const targetRows = [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
        format_contract: 'corrupt-unproven-format',
        club_id: CLUB_1,
        union_id: null,
        name: 'Corrupt Target',
        buy_in_amount: 500,
        buy_in_fee: 50,
        bounty_amount: 0,
        start_time: startIso,
        status: 'REGISTERING',
        variant: 'nlh',
        tournament_type: 'MTT',
        max_players: 100,
        current_players: 0,
        is_bounty: false,
        is_pko: false,
        is_mystery_bounty: false,
        is_premium_spin: false,
        is_satellite: false,
        is_multi_day: false,
        settings: {},
      },
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
        format_contract: 'mtt-v1',
        club_id: CLUB_1,
        union_id: null,
        name: 'Valid High-Value Target',
        buy_in_amount: 200,
        buy_in_fee: 20,
        bounty_amount: 0,
        start_time: startIso,
        status: 'REGISTERING',
        variant: 'nlh',
        tournament_type: 'MTT',
        max_players: 100,
        current_players: 0,
        is_bounty: false,
        is_pko: false,
        is_mystery_bounty: false,
        is_premium_spin: false,
        is_satellite: false,
        is_multi_day: false,
        settings: {},
      },
    ];

    vi.spyOn(supabase, 'from').mockImplementation((() => {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'is', 'gt', 'lt', 'gte', 'order', 'limit']) {
        chain[m] = () => chain;
      }
      chain.then = (onFulfilled: (v: unknown) => unknown) =>
        Promise.resolve({ data: targetRows, error: null }).then(onFulfilled);
      return chain;
    }) as unknown as typeof supabase.from);

    const createdFeeders: unknown[] = [];
    const recurring = Object.assign(Object.create(TournamentRecurringService.prototype), {
      stopOperation: null,
      diamondArenaHost: vi.fn(async () => false),
      createSatelliteHeadsUp: vi.fn(async (cfg: unknown) => {
        createdFeeders.push(cfg);
        return { created: true };
      }),
    });

    await recurring.ensureSatelliteHeadsUps({ clubId: CLUB_1, unionId: null, maxStake: 1_000 }, 5);
    expect(createdFeeders.length).toBeGreaterThanOrEqual(1);
  });

  it('3. ploLightningPostHumanDemandCache runs fetcher at process root and invalidates on all cash arrivals (2..6 seats) and SQL-internal departures', async () => {
    let rootCheck: { tournamentId: string | null; inBgLane: boolean } | null = null;
    let demandCalls = 0;

    const primeCache = async () => {
      await readPloLightningPostHumanDemandCoalesced(supabase, async () => {
        demandCalls += 1;
        rootCheck = {
          tournamentId: currentTournamentIdOrNull(),
          inBgLane: isInBackgroundDbLane(),
        };
        return {
          data: {
            game_id: TABLE_1,
            event_id: '00000000-0000-4000-8000-000000000099',
            continues: true,
            wind_down: false,
          },
          error: null,
        };
      });
    };

    await runWithTournamentDataAuthority(
      { tournamentId: TOURNAMENT_1, leaseGeneration: LEASE_1 },
      () => runInBackgroundDbLane('demand_probe', () => primeCache())
    );
    expect(rootCheck).toEqual({ tournamentId: null, inBgLane: false });
    expect(demandCalls).toBe(1);

    // Hit cached entry before invalidation
    await primeCache();
    expect(demandCalls).toBe(1);

    // 3a. HorseFleetManager.lineOnSeatCommitted invalidates immediately
    const fakeFleet = Object.assign(Object.create(HorseFleetManager.prototype), {
      isRunning: true,
      lineAsksInFlight: new Set([TABLE_1]),
      lifecycleGeneration: 1,
    });
    fakeFleet.lineOnSeatCommitted(TABLE_1);
    await primeCache();
    expect(demandCalls).toBe(2);

    // 3b. ServerTableEngine.noteSeatArrival when 2 horses already seated + 1 human arrives (3 of 6 seats)
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit']) {
        chain[m] = () => chain;
      }
      const rows =
        table === 'table_seats'
          ? [
              {
                id: 'o-1',
                user_id: 'h-1',
                seat_number: 1,
                stack: 100,
                profile: { id: 'h-1', username: 'H1' },
              },
              {
                id: 'o-2',
                user_id: 'h-2',
                seat_number: 2,
                stack: 100,
                profile: { id: 'h-2', username: 'H2' },
              },
              {
                id: 'o-3',
                user_id: ACTOR_A,
                seat_number: 3,
                stack: 100,
                profile: { id: ACTOR_A, username: 'Human' },
              },
            ]
          : [];
      chain.then = (onFulfilled: (v: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(onFulfilled);
      return chain;
    }) as unknown as typeof supabase.from);

    const fakeEngine = Object.assign(Object.create(ServerTableEngine.prototype), {
      tableId: TABLE_1,
      running: true,
      tournamentId: null,
      tableInfo: { id: TABLE_1, tournament_id: null, max_players: 6 },
      seatedPlayers: [
        { user_id: 'h-1', occupancy_id: 'o-1', seat_number: 1 },
        { user_id: 'h-2', occupancy_id: 'o-2', seat_number: 2 },
      ],
      seatArrivals: { confirm: vi.fn(), hold: vi.fn(), release: vi.fn() },
      publishSeatArrivals: vi.fn(),
      wakeWaitingForPlayers: vi.fn(),
      minPlayersToDeal: () => 2,
      isTournamentTable: () => false,
    });
    const arrivalVerdict = await fakeEngine.noteSeatArrival(ACTOR_A, { state: 'seated' });
    expect(arrivalVerdict).toEqual({ ok: true });
    await primeCache();
    expect(demandCalls).toBe(3);

    // 3c. ServerTableEngineBase.adoptSeatRoster when cash table grows from 2 -> 3 seats
    const fakeBase = Object.assign(Object.create(ServerTableEngineBase.prototype), {
      tableId: TABLE_1,
      tournamentId: null,
      tableInfo: { id: TABLE_1, tournament_id: null, max_players: 6, game_variant: 'plo4' },
      seatedPlayers: [
        { user_id: 'h-1', occupancy_id: 'o-1', seat_number: 1 },
        { user_id: 'h-2', occupancy_id: 'o-2', seat_number: 2 },
      ],
      seatedHorseIds: new Set<string>(),
      lifecycleCanMutate: () => true,
      reconcileUnconfirmedCashoutsWithLoadedSeats: vi.fn(),
      syncSeatAliases: vi.fn(),
      applyParkedTimeBanks: vi.fn(),
      seatArrivals: { adoptRoster: vi.fn() },
      disconnectEngine: { retainOnly: vi.fn(), markConnected: vi.fn() },
      seatStayStartedAt: new Map(),
      seatStayHands: new Map(),
      seatStayBuyIn: new Map(),
      committedSeatSitOut: new Set(),
      seatSitOutVersions: new WeakMap(),
      activeHandVariant: () => 'plo4',
      minPlayersToDeal: () => 2,
      isTournamentTable: () => false,
      noteRosterDeparture: vi.fn(),
    });
    (fakeBase as unknown as { adoptSeatRoster: (r: unknown[]) => void }).adoptSeatRoster([
      { user_id: 'h-1', occupancy_id: 'o-1', seat_number: 1, stack: 100 },
      { user_id: 'h-2', occupancy_id: 'o-2', seat_number: 2, stack: 100 },
      { user_id: ACTOR_A, occupancy_id: 'o-3', seat_number: 3, stack: 100 },
    ]);
    await primeCache();
    expect(demandCalls).toBe(4);

    // 3d. closeHourlyCashTable SQL-internal departure invalidates when departures.length > 0
    vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) => {
      if (fn.includes('hourly_close') || fn.includes('close')) {
        return {
          data: {
            closed: true,
            table_id: TABLE_1,
            operation_id: HAND_1,
            departures: [
              {
                ok: true,
                stack: 100,
                credited: true,
                table_id: TABLE_1,
                user_id: ACTOR_A,
                occupancy_id: 'o-3',
                seat_number: 3,
                idempotency_key: 'cashout:occupancy:o-3',
                tournament_table: false,
              },
            ],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    }) as unknown as typeof supabase.rpc);
    const closed = await closeHourlyCashTable(TABLE_1, HAND_1, 'engine-1', LEASE_1);
    expect(closed).toMatchObject({ closed: true });
    await primeCache();
    expect(demandCalls).toBe(5);

    // 3e. ClusterController fn_cash_clusters_tick_all_uncapped & fn_cash_cluster_tick_uncapped mutations
    let clusterRpcMode: 'pass' | 'wake' = 'pass';
    const cluster = new ClusterController({
      eligibleHorseCount: () => 0,
      eligibleCounts: () => new Map(),
      ensureEngine: async () => true,
      hasEngine: () => true,
      seatedCount: async () => 0,
      frozen: () => false,
      rpc: (async () => {
        if (clusterRpcMode === 'pass') {
          return {
            data: {
              ok: true,
              games: 1,
              ticked: 1,
              errors: 0,
              rested: 0,
              results: [
                {
                  game_id: CLUB_1,
                  main1_table_id: TABLE_1,
                  enabled: true,
                  result: { ok: true, actions: [{ closed: TABLE_1 }] },
                },
              ],
              rested_games: [],
            },
            error: null,
          };
        }
        return {
          data: { ok: true, actions: [{ moves_planned: 1 }] },
          error: null,
        };
      }) as unknown as typeof supabase.rpc,
    });
    await cluster.tick();
    await primeCache();
    expect(demandCalls).toBe(6);

    clusterRpcMode = 'wake';
    await (cluster as unknown as { running: boolean; tickGame: (id: string) => Promise<void> });
    (cluster as unknown as { running: boolean }).running = true;
    await (cluster as unknown as { tickGame: (id: string) => Promise<void> }).tickGame(CLUB_1);
    await primeCache();
    expect(demandCalls).toBe(7);
  });

  it('4A-C. PlayerSessionAccess bounds TTL to 2,500ms, evicts on GoTrue rejection in http/auth & EngineWS, wires index.ts access onRecovered, and normalizes HorseDecisionHandBinding leaseGeneration case', async () => {
    // 4A.1: 2,500 ms TTL bound
    expect(PLAYER_SESSION_VERDICT_CACHE_TTL_MS).toBe(2_500);

    let nowMs = Date.UTC(2026, 11, 22, 3, 0, 0);
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    let sessionStatusCb: ((status: string) => void) | null = null;
    let accessStatusCb: ((status: string) => void) | null = null;
    vi.spyOn(supabase, 'channel').mockImplementation(((name: string) => {
      const ch = {
        on: () => ch,
        subscribe: (cb: (status: string) => void) => {
          if (name === 'engine-player-session-revocations') sessionStatusCb = cb;
          if (name === 'engine-player-access-revocations') accessStatusCb = cb;
          return ch;
        },
      };
      return ch;
    }) as unknown as typeof supabase.channel);
    vi.spyOn(supabase, 'removeChannel').mockResolvedValue('ok' as never);

    const stopSessionSub = subscribePlayerSessionRevocations(vi.fn());
    sessionStatusCb!('SUBSCRIBED');
    expect(getPlayerSessionVerdictCacheStats().realtimeHealthy).toBe(true);

    const jwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(
      JSON.stringify({ sub: ACTOR_A, session_id: SESSION_1 })
    ).toString('base64url')}.signature123`;

    vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: true, error: null } as never);
    expect(await playerSessionVerdict(ACTOR_A, jwt)).toBe('alive');
    expect(getPlayerSessionVerdictCacheStats().entries).toBe(1);

    // 4A.2: http/auth.ts GoTrue rejection of a previously verified token evicts session verdict cache
    const getUserSpy = vi
      .spyOn(supabase.auth, 'getUser')
      .mockResolvedValueOnce({ data: { user: { id: ACTOR_A } }, error: null } as never)
      .mockResolvedValueOnce({
        data: { user: null },
        error: { status: 401, code: 'session_not_found', message: 'Session not found' },
      } as never);

    const fakeReq = {
      url: '/state',
      headers: { authorization: `Bearer ${jwt}` },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    expect(await authenticateRequest(fakeReq)).toEqual({ userId: ACTOR_A });
    expect(getPlayerSessionVerdictCacheStats().entries).toBe(1);

    // Advance past 60s HTTP auth cache TTL; re-populate session verdict cache and let GoTrue reject with 401
    nowMs += 61_000;
    expect(await playerSessionVerdict(ACTOR_A, jwt)).toBe('alive');
    expect(getPlayerSessionVerdictCacheStats().entries).toBe(1);
    expect(await authenticateRequest(fakeReq)).toBeNull();
    expect(getPlayerSessionVerdictCacheStats().entries).toBe(0);

    // 4A.3: EngineWebSocketServer GoTrue rejection of a known user evicts session verdict cache
    const jwtWs = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(
      JSON.stringify({ sub: ACTOR_B, session_id: SESSION_1 })
    ).toString('base64url')}.wssig456`;
    getUserSpy
      .mockResolvedValueOnce({ data: { user: { id: ACTOR_B } }, error: null } as never)
      .mockResolvedValueOnce({
        data: { user: null },
        error: { status: 403, code: 'session_not_found', message: 'Session revoked' },
      } as never);

    const ews = new EngineWebSocketServer({
      hub: { subscribe: vi.fn(), unsubscribe: vi.fn(), resync: vi.fn() } as never,
      tableExists: () => true,
    });
    const verifyWs = (ews as unknown as { verifyToken: (t: string) => Promise<unknown> })
      .verifyToken;
    expect(await verifyWs(jwtWs)).toEqual({ userId: ACTOR_B });
    expect(getPlayerSessionVerdictCacheStats().entries).toBe(1);

    // Advance past 30s WS tokenCache TTL, keep a fresh alive session verdict cached, then GoTrue rejects
    nowMs += 31_000;
    expect(await playerSessionVerdict(ACTOR_B, jwtWs)).toBe('alive');
    expect(getPlayerSessionVerdictCacheStats().entries).toBe(1);
    expect(await verifyWs(jwtWs)).toMatchObject({ denied: 'invalid' });
    expect(getPlayerSessionVerdictCacheStats().entries).toBe(0);
    stopSessionSub();

    // 4B: server/src/index.ts wires onRecovered on subscribePlayerAccessRevocations
    const indexSrc = readFileSync(resolve(REPO_ROOT, 'server/src/index.ts'), 'utf8');
    const accessBlock = sliceCall(indexSrc, 'subscribePlayerAccessRevocations({');
    expect(accessBlock).toContain('onRecovered');
    expect(accessBlock).toContain('engineWs.revalidatePlayerSessions');
    expect(accessBlock).toContain('channelWs.revalidatePlayerSessions');

    const onAccessRecovered = vi.fn();
    const stopAccessSub = subscribePlayerAccessRevocations({
      onClubAccessRevoked: vi.fn(),
      onRecovered: onAccessRecovered,
    });
    accessStatusCb!('SUBSCRIBED');
    expect(onAccessRecovered).toHaveBeenCalledTimes(1);
    const gen1Check = onAccessRecovered.mock.calls[0]![0] as () => boolean;
    expect(gen1Check()).toBe(true);
    accessStatusCb!('TIMED_OUT');
    expect(gen1Check()).toBe(false);
    accessStatusCb!('SUBSCRIBED');
    expect(onAccessRecovered).toHaveBeenCalledTimes(2);
    stopAccessSub();

    // 4C: HorseDecisionHandBinding normalizes mixed-case UUID leaseGeneration symmetrically
    const upperLease = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
    const lowerLease = upperLease.toLowerCase();
    const snap = requestAt(1, fixtureTableId, 42);
    snap.fence = `${fixtureTableId}:42:1:${upperLease}:${snap.generation}`;
    const priorActions = snap.gameState.actionHistory!;
    snap.handJournalContext = captureHorseHandJournalContext(priorActions);
    snap.decisionKey = buildHorseDecisionKey(snap);

    const anchor = anchorHorseDecisionHand(snap);
    expect(anchor.status).toBe('anchored');
    if (anchor.status === 'anchored') {
      expect(anchor.leaseGeneration).toBe(lowerLease);
    }

    const actedRecord = {
      seat: 1,
      userId: heroId,
      action: 'call' as const,
      amount: 2,
      stage: 'preflop' as const,
      timestamp: 1_700_000_000_999,
      origin: 'horse_policy' as const,
      observationIdentity: {
        status: 'bound' as const,
        version: 1 as const,
        handId: HAND_1,
        actionOrdinal: priorActions.length,
        observationId: `${HAND_1}:${priorActions.length}`,
        sessionKey: 'f'.repeat(64),
      },
      publicNode: {
        status: 'captured' as const,
        actorSeat: 1,
        street: 'preflop' as const,
      },
    };
    const completedUpper: CompletedHandObservation = {
      generation: 42,
      fence: `${fixtureTableId}:42:${upperLease}:observe`,
      handKey: `${fixtureTableId}:42`,
      committedHandId: HAND_1,
      bigBlind: 2,
      actions: [...priorActions, actedRecord as never],
      showdown: null,
      scope: 'holdem:hu',
    };
    const completedLower: CompletedHandObservation = {
      ...completedUpper,
      fence: `${fixtureTableId}:42:${lowerLease}:observe`,
    };
    expect(horseCompletedHandKey(completedUpper)).toBe(`${fixtureTableId}:42:${lowerLease}`);
    expect(horseCompletedHandKey(completedUpper)).toBe(horseCompletedHandKey(completedLower));

    const bound = bindHorseDecisionToCommittedHand(
      {
        handAnchor: anchor,
        executionStatus: 'intended',
        selected: { action: 'call', amount: 2 },
        executedAction: 'call',
        identity: { stage: 'preflop' },
        acceptedActions: [{ intended: true, record: actedRecord }],
      } as never,
      completedLower
    );
    expect(bound.status).toBe('bound');
  });

  it('4D. aligns poolOwnPublicHistorySource ownHandsSinceRead & ownPublicHistoryIsAsOfItsReadOn() with HorseOwnPublicHistory and notifies dealt zero-turn & retained-recovery Horses', async () => {
    let clockMs = Date.UTC(2026, 11, 22, 4, 0, 0);
    vi.spyOn(Date, 'now').mockImplementation(() => clockMs);

    const ctx = {
      version: 1 as const,
      observerId: ACTOR_B,
      variant: 'nlh' as const,
      format: 'cash' as const,
      dealtCount: 2,
    };

    let underlyingLoads = 0;
    const poolSource = createPoolOwnPublicHistorySource(
      async (c) => {
        underlyingLoads += 1;
        return {
          version: 1,
          source: 'original_dealt_public_v1',
          context: structuredClone(c),
          capped: false,
          hands: [],
        };
      },
      { now: () => clockMs, isLiveServiceReader: false }
    );

    // Default OFF: noteHandCommitted increments ownHandsSinceRead without evicting
    setOwnPublicHistoryAsOfReadForTest(false);
    let servedInfo: unknown = null;
    await poolSource.load(ctx, undefined, (s) => {
      servedInfo = s;
    });
    expect(underlyingLoads).toBe(1);
    expect(servedInfo).toEqual({ source: 'fresh', readAtMs: clockMs, ownHandsSinceRead: 0 });

    poolSource.noteHandCommitted(ctx);
    clockMs += 1_000;
    await poolSource.load(ctx, undefined, (s) => {
      servedInfo = s;
    });
    expect(underlyingLoads).toBe(1);
    expect(servedInfo).toEqual({
      source: 'shared_cache',
      readAtMs: clockMs - 1_000,
      ownHandsSinceRead: 1,
    });

    // Switch ON: cached window with ownHandsSinceRead > 0 is evicted and reloads fresh
    setOwnPublicHistoryAsOfReadForTest(true);
    clockMs += 1_000;
    await poolSource.load(ctx, undefined, (s) => {
      servedInfo = s;
    });
    expect(underlyingLoads).toBe(2);
    expect(servedInfo).toEqual({ source: 'fresh', readAtMs: clockMs, ownHandsSinceRead: 0 });

    // Switch ON: noteHandCommitted immediately evicts
    poolSource.noteHandCommitted(ctx);
    clockMs += 1_000;
    await poolSource.load(ctx, undefined, (s) => {
      servedInfo = s;
    });
    expect(underlyingLoads).toBe(3);
    poolSource.dispose();

    // Dealt Horse with ZERO decideFast turns (walk / blind all-in) in physical & Lightning hands + retained recovery
    setOwnPublicHistoryAsOfReadForTest(true);
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string) => {
      if (fn === 'fn_horse_own_public_history_read_v3') {
        const p = Promise.resolve({
          data: {
            definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
            window: {
              version: 1,
              source: 'original_dealt_public_v1',
              context: ctx,
              capped: false,
              hands: [],
            },
          },
          error: null,
        });
        return Object.assign(p, { abortSignal: () => p });
      }
      if (fn === 'fn_ca_commit_hand_settlement') {
        return Promise.resolve({
          data: {
            success: true,
            atomic_hand_commit: true,
            history_id: HAND_1,
          },
          error: null,
        });
      }
      if (fn === 'fn_horse_opponent_memory_schema') {
        const p = Promise.resolve({ data: { installed: false }, error: null });
        return Object.assign(p, { abortSignal: () => p });
      }
      return Promise.resolve({ data: null, error: null });
    }) as unknown as typeof supabase.rpc);

    const workers: LocalDecisionWorker[] = [];
    const lane = await startLiveHorseDecisionWorker({
      workers: 1,
      journalCapacity: { shards: 1 },
      styleSwitchRead: false,
      optionTrialRead: false,
      optionRegistryPublish: false,
      runtimeSettings: false,
      ownPublicHistory: readHorseOwnPublicHistory,
      workerFactory: () => {
        const w = new LocalDecisionWorker();
        workers.push(w);
        void w.h.runtime.start();
        return w;
      },
    });

    // 1) Physical walk: ACTOR_B (Horse in BB) never calls decideFast; ACTOR_A folds SB
    await readHorseOwnPublicHistory(ctx);
    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(1);

    await logHandHistory({
      tableId: TABLE_1,
      handId: HAND_1,
      handNumber: 202,
      gameVariant: 'nlh',
      smallBlind: 1,
      bigBlind: 2,
      potSize: 3,
      rakeAmount: 0,
      communityCards: [],
      publicMemoryDomain: DOMAIN_CASH,
      players: [
        { userId: ACTOR_A, username: 'HumanSB', seat: 1, stack: 99, cards: [] },
        { userId: ACTOR_B, username: 'HorseBB', seat: 2, stack: 102, cards: [] },
      ],
      roster: [
        { userId: ACTOR_A, isHorse: false },
        { userId: ACTOR_B, isHorse: true },
      ],
      winners: [{ userId: ACTOR_B, amount: 3 }],
      actions: [{ seat: 1, userId: ACTOR_A, action: 'fold', amount: 0, stage: 'preflop' }],
      atomicCommit: {
        stacks: [
          { user_id: ACTOR_A, stack: 99, stack_before: 100 },
          { user_id: ACTOR_B, stack: 101, stack_before: 100 },
        ],
        rake: 0,
        bbj: 0,
        leaseInstanceId: 'engine-1',
        leaseGeneration: LEASE_1,
      },
    });
    await flushPendingHandHistoryObservationsForTests();
    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(0);

    // 2) Lightning walk: ACTOR_B dealt in BB with zero decideFast turns
    clockMs += 1_000;
    await readHorseOwnPublicHistory(ctx);
    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(1);

    await observeLightningHand(
      {
        hostTableId: TABLE_1,
        handNumber: 203,
        leaseGeneration: LEASE_1,
        handHistoryId: HAND_1,
        publicMemoryDomain: { version: 1, speed: 'lightning', ante: 'none' },
        variant: 'nlh',
        bigBlind: 2,
        dealtCount: 2,
        dealtHorseIds: [ACTOR_B],
        actions: [{ seat: 1, userId: ACTOR_A, action: 'fold', amount: 0, stage: 'preflop' }],
        showdown: [],
      } as never,
      {
        lane: () => lane,
        schema: async () => 'unavailable',
        readProfiles: async () => [],
        report: () => {},
      }
    );
    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(0);

    // 3) Retained-hand recovery (`terminalOnlySourceRelease` + `acceptedActorRoster`)
    clockMs += 1_000;
    await readHorseOwnPublicHistory(ctx);
    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(1);

    const releaseSha = 'a'.repeat(40);
    vi.stubEnv('GIT_COMMIT_SHA', releaseSha);
    const terminalPacket = captureAcceptedTerminal(releaseSha, LEASE_1, {
      generation: 204,
      fence: `${TABLE_1}:204:${LEASE_1}:observe`,
      handKey: `${TABLE_1}:204`,
      committedHandId: HAND_1,
      actions: [{ seat: 1, userId: ACTOR_A, action: 'fold', amount: 0, stage: 'preflop' }],
      bigBlind: 2,
      showdown: null,
      scope: 'holdem:hu',
    })!;
    await lane.observeCompletedHand({
      ...terminalPacket.observation,
      terminalOnlySourceRelease: releaseSha,
      acceptedActorRoster: {
        version: 1,
        payloadDigest: 'c'.repeat(64),
        rosterDigest: 'd'.repeat(64),
        roster: {
          version: 1,
          basis: 'profiles_read_in_acceptance_transaction',
          tableId: TABLE_1,
          handId: HAND_1,
          handNumber: 204,
          capturedAt: '2026-12-22T04:00:00.000Z',
          actors: [
            {
              userId: ACTOR_A,
              seat: 1,
              seatId: '99999999-9999-4999-8999-000000000001',
              seatJoinedAt: '2026-12-22T03:50:00.000Z',
              classification: 'human',
              status: 'canonical_boolean',
            },
            {
              userId: ACTOR_B,
              seat: 2,
              seatId: '99999999-9999-4999-8999-000000000002',
              seatJoinedAt: '2026-12-22T03:50:00.000Z',
              classification: 'horse',
              status: 'canonical_boolean',
            },
          ],
        },
      },
    });
    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(0);
    expect(rpcSpy).toHaveBeenCalled();
    expect(typeof resumeRetainedHandSubmission).toBe('function');

    // Verify no main-thread-only dealtHorseIds field leaked into worker IPC payloads
    for (const msg of workers[0]!.sent) {
      expect(Object.hasOwn(msg, 'dealtHorseIds')).toBe(false);
    }
    void LiveHorseDecisionWorkerPool;
  });

  it('5. S1/S2/S3: privateRecordTopicAllowed uses zero-client publishable-key PostgREST fetch, viewer gates coalesce fn_club_scope_ids for 15s, and fleet/rotator share fn_lightning_prime_time_targets', async () => {
    // S1: Zero-client-allocation direct PostgREST fetch with SUPABASE_PUBLISHABLE_KEY & 503 PGRST002 retry
    const clientSrc = readFileSync(
      resolve(REPO_ROOT, 'server/src/services/supabase/client.ts'),
      'utf8'
    );
    const fnBody = sliceMethod(clientSrc, 'export async function privateRecordTopicAllowed(');
    expect(fnBody).not.toContain('createBoundedServiceClient(');

    let fetchCalls = 0;
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        return new Response(JSON.stringify({ code: 'PGRST002', message: 'schema cache' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('true', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const allowed = await runWithTournamentDataAuthority(
      { tournamentId: TOURNAMENT_1, leaseGeneration: LEASE_1 },
      () => privateRecordTopicAllowed('viewer-jwt-token', `member-record:${CLUB_1}:${ACTOR_A}`)
    );
    expect(allowed).toBe(true);
    expect(fetchCalls).toBe(2);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toContain('/rest/v1/rpc/ca_member_record_can_subscribe');
    const hdrs = new Headers(calledInit.headers);
    expect(hdrs.get('Authorization')).toBe('Bearer viewer-jwt-token');
    expect(hdrs.get('apikey')).toMatch(/^sb_publishable_/);
    expect(hdrs.has('x-smarter-data-actor')).toBe(false);
    expect(hdrs.has('x-smarter-tournament-id')).toBe(false);

    // S2: TableViewerAccess & TournamentViewerAccess share WeakMap-keyed 15s fn_club_scope_ids cache while keeping membership/seat checks live
    let scopeRpcCalls = 0;
    let clubMembersQueries = 0;
    let activeMemberIds: string[] = [CLUB_1];

    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'is', 'in', 'limit']) {
        chain[m] = () => chain;
      }
      if (table === 'club_members') {
        clubMembersQueries += 1;
        const rows = activeMemberIds.map((id) => ({ club_id: id, status: 'active' }));
        chain.then = (onFulfilled: (v: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(onFulfilled);
        return chain;
      }
      chain.maybeSingle = async () => {
        if (table === 'tables') {
          return {
            data: {
              club_id: CLUB_1,
              union_id: null,
              restrict_observers: false,
              arena: { id: CLUB_1, asset: 'chips', is_platform: false, union_id: null },
            },
            error: null,
          };
        }
        if (table === 'table_seats' || table === 'tournament_players') {
          return { data: null, error: null };
        }
        if (table === 'tournaments') {
          return {
            data: { club_id: CLUB_1, union_id: null, is_private: false },
            error: null,
          };
        }
        if (table === 'clubs') {
          return {
            data: {
              asset: 'chips',
              is_platform: false,
              union_id: null,
              lifecycle_status: 'active',
              owner_id: 'owner-1',
            },
            error: null,
          };
        }
        return { data: null, error: null };
      };
      return chain;
    }) as unknown as typeof supabase.from);

    let primeTargetsRpcCalls = 0;
    vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) => {
      if (fn === 'fn_agent_can_watch_table' || fn === 'fn_union_oversees_club') {
        return { data: false, error: null };
      }
      if (fn === 'fn_club_scope_ids') {
        scopeRpcCalls += 1;
        for (let hop = 0; hop < 8; hop += 1) {
          await Promise.resolve();
        }
        return { data: [CLUB_1], error: null };
      }
      if (fn === 'fn_lightning_prime_time_targets') {
        primeTargetsRpcCalls += 1;
        for (let hop = 0; hop < 8; hop += 1) {
          await Promise.resolve();
        }
        return {
          data: [{ game_id: CLUB_1, target_players: 18, min_players: 15 }],
          error: null,
        };
      }
      return { data: null, error: null };
    }) as unknown as typeof supabase.rpc);

    const [tv1, mv1] = await Promise.all([
      authorizeTableViewer(TABLE_1, ACTOR_A),
      tournamentViewerVerdict(TOURNAMENT_1, ACTOR_A),
    ]);
    expect(tv1).toMatchObject({ allowed: true, reason: 'club_member' });
    expect(mv1).toBe('allowed');
    // Coalesced across BOTH TableViewerAccess and TournamentViewerAccess into 1 RPC!
    expect(scopeRpcCalls).toBe(1);
    expect(clubMembersQueries).toBe(2);

    // Kick user from club_members immediately (< 15s): membership check stays 100% live while scope hits cache!
    activeMemberIds = [];
    const [tvAfterKick, mvAfterKick] = await Promise.all([
      authorizeTableViewer(TABLE_1, ACTOR_A),
      tournamentViewerVerdict(TOURNAMENT_1, ACTOR_A),
    ]);
    expect(tvAfterKick).toMatchObject({ allowed: false, reason: 'membership_required' });
    expect(mvAfterKick).toBe('refused');
    expect(scopeRpcCalls).toBe(1);
    expect(clubMembersQueries).toBe(4);

    // S3: HorseFleetManager.lightningPrimeTargets() and lightningPrimeRuleRead.read() coalesce into 1 RPC
    const fleetForPrime = Object.assign(Object.create(HorseFleetManager.prototype), {
      lightningPrimeRead: { at: 0, okAt: 0, targets: new Map() },
    });
    const [fleetTargets, rotatorRules] = await Promise.all([
      (
        fleetForPrime as unknown as { lightningPrimeTargets: () => Promise<Map<string, number>> }
      ).lightningPrimeTargets(),
      lightningPrimeRuleRead.read(),
    ]);
    expect(fleetTargets.get(CLUB_1)).toBe(18);
    expect(rotatorRules.get(CLUB_1)).toEqual({ target: 18, floor: 15 });
    expect(primeTargetsRpcCalls).toBe(1);
  });
});
