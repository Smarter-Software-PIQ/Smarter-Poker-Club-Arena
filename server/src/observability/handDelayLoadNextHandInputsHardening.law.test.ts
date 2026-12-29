/**
 * ROOT-CAUSE & CLASS HARDENING LAW:
 * UNINTENDED DELAY BETWEEN HANDS — LOAD NEXT HAND INPUTS & PRIME-TIME POOL CONTENTION (2026-12-29)
 *
 * Incident: `hand-gap-load-next-hand-inputs-20261229`
 *   - Alert `c91b09e0` (`PLO5 0.10/0.25 Classic`, `b1be3603`): Cash Fold p95 +566 ms (`Load Next Hand Inputs: 1037 ms`)
 *   - Sibling Alert `079f1563` (`Nightly 35K (NLH)`): Tournament Fold p95 +412 ms (`Tournament Move Pause: 3391 ms`)
 *   - Sibling Alert `ec37eef7` (`NLH 0.10/0.25 Classic`, `f0cd741e`): Cash Showdown Checked River (`Load Next Hand Inputs: 2227 ms`)
 *
 * Guards all six root-cause & sibling classes permanently:
 *   1. Authority-bound method wrapper tagging (`hasTestMethodOverride`): ZERO `hasOwnProperty(this, ...)` /
 *      `Object.hasOwn(this, ...)` calls across `server/src/engine` and `server/src/tournament`, restoring
 *      `scheduleShowdownLoadSeatsPrewarm` operator-floor + rake + nit pre-warms, `'control'` split continuation
 *      capture, `canSkipDepartureDbRead`, and `TournamentManager.canUseBatchSeatMoveAtBoundary` (`fn_move_tournament_players_batch`)
 *      on bound production instances.
 *   2. `canSkipCachedHorseTopUpBatch` cap-exhaustion memoization (`wallets.ts`): caches per-seat `{ wallet, invested }`
 *      within the 60s plan TTL so capped-at-zero PLO5 / 1-2 Auto-Top-Up Horses skip 2-RTT `readHorseTopUpBatch` DB reads
 *      while still recording `topup_refused` and immediately re-querying if stack rises into fundable range.
 *   3. Single-use `postHandEmptySeatMovesProof` deduplication of back-to-back `fn_cash_seat_moves_pending` across
 *      `postHandTasks` -> `startPreDealReadOverlap`, invalidating immediately on `noteMovesPlanned`.
 *   4. `warmTournamentTimeBankEntrants` half-life blind-level refresh + start-burst in-flight coalescing so
 *      multi-hour tournaments never suffer 10-minute TTL expiry storms on `deal_time_bank_reads`.
 *   5. Direct-Postgres `F06Lane` (12 sockets, 36 waiters, 120 ms) & `MoneyLane` (6 sockets, 24 waiters, 120 ms)
 *      waiter queueing within `engine_lightning_lane` `rolconnlimit = 24`, direct-lane bypass of PostgREST
 *      `EventDatabaseBulkhead` / `ServiceReadBulkhead` permits, and congestion-aware `askAgainWhenTheReplyIsLate`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { noteMovesPlanned } from '../cluster/seatBoundarySignals.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { hourlyCashCloseRpcName } from '../services/CashHourlyPolicy.js';
import { bankrollPolicyFor } from '../services/HorseBankroll.js';
import * as laneMod from '../services/lightningLaneSession.js';
import {
  F06_LANE_ACQUIRE_MS,
  F06_LANE_POOL_MAX,
  F06_LANE_WAITERS_MAX,
  LIGHTNING_LANE_POOL_MAX,
  MONEY_LANE_ACQUIRE_MS,
  MONEY_LANE_POOL_MAX,
  MONEY_LANE_SQL,
  createMoneyLaneSession,
  type LightningLaneClient,
  type LightningLanePool,
} from '../services/lightningLaneSession.js';
import { supabase } from '../services/supabase/client.js';
import * as dataActorMod from '../services/supabase/dataActorContext.js';
import {
  bindCashCriticalDbScopeMethods,
  bindTournamentDataAuthorityMethods,
  runWithTournamentDataAuthority,
} from '../services/supabase/dataActorContext.js';
import { eventDatabaseBulkhead } from '../services/supabase/eventDatabaseBulkhead.js';
import {
  askAgainWhenTheReplyIsLate,
  lateReplyTotals,
  resetLateReplyTotalsForTests,
} from '../services/supabase/lateReplyAskAgain.js';
import { registerMoneyLane } from '../services/supabase/moneyLane.js';
import * as walletsMod from '../services/supabase/wallets.js';
import {
  canSkipCachedHorseTopUpBatch,
  invalidateHorseTopUpClusterCache,
  readHorseTopUpBatch,
} from '../services/supabase/wallets.js';
import { TournamentManager } from '../tournament/TournamentManager.js';
import {
  TOURNAMENT_TIME_BANK_CACHE_TTL_MS,
  clearAllTournamentTimeBankCachesForTest,
  lookupCachedTournamentAutoTimeBankPreferences,
  lookupCachedTournamentTimeBankExtras,
  seedTournamentTimeBankCache,
  warmTournamentTimeBankEntrants,
} from '../tournament/tournamentLevelRegistry.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..', '..', '..');

const CASH_TABLE_ID = 'b1be3603-f95d-49c8-a9ce-5c19ce0d1331';
const TOURN_TABLE_ID = '22222222-2222-4222-8222-222222222201';
const TOURNAMENT_ID = '8c87cc86-82be-4146-9bb7-a29f2d896815';
const CLUSTER_ID = '67e5ad65-fe26-4b32-8f9e-86ff4f226aa4';
const CLUB_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeBoundCashEngine(overrides: Record<string, unknown> = {}): any {
  const e = new ServerTableEngine(CASH_TABLE_ID, {
    scope: 'cash',
    verified: true,
    generation: '99999999-9999-4999-8999-999999999901',
    proofDeadlineMonotonicMs: performance.now() + 60_000,
  }) as any;
  e.running = true;
  e.lifecycleCanMutate = () => true;
  e.isCurrentEngine = () => true;
  e.isNextHandPaused = () => false;
  e.dealingHaltLock = false;
  e.operatorFloorPaused = false;
  e.clusterLightningEnabled = false;
  e.postHandTasksPromise = null;
  e.tableInfo = {
    id: CASH_TABLE_ID,
    club_id: CLUB_ID,
    cluster_id: CLUSTER_ID,
    game_type: 'cash',
    game_variant: 'plo5',
    small_blind: 0.1,
    big_blind: 0.25,
    min_buy_in: 10,
    max_buy_in: 25,
    nit_game: true,
    maintain_percent_min: 25,
    maintain_hands: 10,
    ...overrides,
  };
  e.seatedPlayers = [
    {
      id: 'seat-1',
      table_id: CASH_TABLE_ID,
      user_id: '11111111-1111-4111-8111-111111111111',
      username: 'Horse1',
      seat_number: 1,
      stack: 25,
      status: 'active',
      is_sitting_out: false,
      is_away: false,
      left_at: null,
      joined_at: '2026-12-29T00:00:00Z',
      leave_pending: false,
      is_horse: false,
      occupancy_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      profile: { username: 'Human1', is_horse: false },
    },
    {
      id: 'seat-2',
      table_id: CASH_TABLE_ID,
      user_id: '11111111-1111-4111-8111-111111111112',
      username: 'Horse2',
      seat_number: 2,
      stack: 25,
      status: 'active',
      is_sitting_out: false,
      is_away: false,
      left_at: null,
      joined_at: '2026-12-29T00:00:00Z',
      leave_pending: false,
      is_horse: true,
      occupancy_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      profile: { username: 'Horse2', is_horse: true },
    },
  ];
  bindCashCriticalDbScopeMethods(e);
  return e;
}

describe('LAW: hand-delay Load Next Hand Inputs & Prime-Time pool contention root-cause hardening (2026-12-29)', () => {
  const enginesToDispose: Array<{ preciseTimer?: { dispose?: () => void } }> = [];

  beforeEach(() => {
    invalidateHorseTopUpClusterCache();
    clearAllTournamentTimeBankCachesForTest();
    resetLateReplyTotalsForTests();
  });

  afterEach(() => {
    registerMoneyLane(null);
    for (const e of enginesToDispose.splice(0)) {
      e.preciseTimer?.dispose?.();
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. Authority-bound wrappers never false-positive as test overrides, restoring pre-warms, splitCapture, and batch tournament seat moves in production', async () => {
    vi.useFakeTimers({ now: 1_767_000_000_000 });

    // Static class-wide guard: ZERO hasOwnProperty(this, ...) or Object.hasOwn(this, ...) in engine/tournament production code.
    const ownPropertyChecks: string[] = [];
    for (const dir of ['server/src/engine', 'server/src/tournament']) {
      for (const name of readdirSync(join(REPO_ROOT, dir))) {
        if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
        const src = readFileSync(join(REPO_ROOT, dir, name), 'utf8');
        for (const m of src.matchAll(/(?:hasOwnProperty\.call|hasOwn)\(\s*this,\s*'(\w+)'/g)) {
          ownPropertyChecks.push(`${dir}/${name}:${m[1]}`);
        }
      }
    }
    expect(ownPropertyChecks).toEqual([]);

    // Bound cash dealer: Object.hasOwn is true for wrapped methods, while hasTestMethodOverride is false until stubbed.
    const cashEngine = makeBoundCashEngine();
    enginesToDispose.push(cashEngine);
    const checkOverride = (dataActorMod as Record<string, any>).hasTestMethodOverride as
      | ((target: object, key: PropertyKey) => boolean)
      | undefined;
    expect(typeof checkOverride).toBe('function');
    expect(Object.prototype.hasOwnProperty.call(cashEngine, 'startPreDealReadOverlap')).toBe(true);
    expect(checkOverride!(cashEngine, 'startPreDealReadOverlap')).toBe(false);
    expect(checkOverride!(cashEngine, 'passOperatorFloorBoundary')).toBe(false);
    expect(checkOverride!(cashEngine, 'captureContinuationEngine')).toBe(false);

    let seatReads = 0;
    let rakeTableReads = 0;
    let floorReads = 0;
    let nitReads = 0;

    // Expire rake config TTL after initial load so hold-tail pre-warm fires refreshRakeConfig 400 ms early.
    cashEngine.lastRakeRefreshAtMs = Date.now() - 65_000;
    cashEngine.lastDealingHaltPollAtMs = Date.now();
    cashEngine.lastDealingHaltReadAtMs = Date.now();

    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'table_seats') {
        seatReads++;
        return {
          select: () => ({
            eq: () => ({
              is: () => ({
                order: () => Promise.resolve({ data: cashEngine.seatedPlayers, error: null }),
              }),
            }),
          }),
        } as any;
      }
      if (table === 'tables') {
        return {
          select: (cols: string) => ({
            eq: () => ({
              maybeSingle: () => {
                if (cols !== 'kill_mode, kill_threshold_bb') rakeTableReads++;
                return Promise.resolve({
                  data: {
                    ...cashEngine.tableInfo,
                    dealing_halted_at: null,
                    dealing_halted_reason: null,
                    club: {
                      default_rake_percent: 5,
                      rake_cap: 3,
                      union_id: null,
                      bbj_rake_enabled: false,
                    },
                  },
                  error: null,
                });
              },
            }),
          }),
        } as any;
      }
      throw new Error(`Unexpected table ${table}`);
    }) as any);

    vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) => {
      if (fn === 'fn_ca_operator_floor_state') {
        floorReads++;
        return { data: { hold: null, close: null }, error: null };
      }
      if (fn === 'fn_nit_status') {
        nitReads++;
        return {
          data: cashEngine.seatedPlayers.map((p: any) => ({
            user_id: p.user_id,
            hands: 20,
            vpip: 35,
            required: 25,
            window_hands: 10,
            evict: false,
            rolling: true,
            warned: false,
            grace_hands: 3,
            grace_remaining: null,
          })),
          error: null,
        };
      }
      if (fn === 'fn_cash_seat_moves_pending') {
        return { data: [], error: null };
      }
      if (fn === 'fn_ca_hourly_cash_drain_candidate') {
        return { data: null, error: null };
      }
      if (
        fn === hourlyCashCloseRpcName ||
        fn === 'fn_ca_close_hourly_cash_table' ||
        fn === 'fn_close_hourly_cash_table'
      ) {
        return { data: { closed: false, reason: 'within_cap_or_human' }, error: null };
      }
      if (fn === 'fn_get_vip_entitlement_status') {
        const p = Promise.resolve({ data: null, error: null });
        return Object.assign(p, { abortSignal: () => p });
      }
      throw new Error(`Unexpected RPC ${fn}`);
    }) as any);

    // At 1,850 - 400 = 1,450 ms into the cash fold hold, ALL 4 reads (seats, operator floor, expired rake, nit_status) pre-warm!
    const cancelPrewarm = cashEngine.scheduleShowdownLoadSeatsPrewarm(1_850);
    await vi.advanceTimersByTimeAsync(1_455);
    expect(seatReads).toBe(1);
    expect(floorReads).toBe(1);
    expect(rakeTableReads).toBe(1);
    expect(nitReads).toBe(1);
    await vi.advanceTimersByTimeAsync(395);
    cancelPrewarm();

    // Subsequent startPreDealReadOverlap + readNextHandInputs + passOperatorFloorBoundary + consumePreparedNitStatus
    // reuse ALL 4 pre-warmed results with ZERO duplicate PostgREST calls!
    cashEngine.nextHandNotBeforeMs = Date.now() + 1_500;
    cashEngine.startPreDealReadOverlap();
    const loadedSeats = await cashEngine.readNextHandInputs();
    expect(loadedSeats).toHaveLength(2);
    expect(await cashEngine.passOperatorFloorBoundary()).toBe(false);
    const preparedNit = cashEngine.consumePreparedNitStatus();
    expect(preparedNit).not.toBeNull();
    expect((await preparedNit!).size).toBe(2);
    expect(seatReads).toBe(1);
    expect(floorReads).toBe(1);
    expect(rakeTableReads).toBe(1);
    expect(nitReads).toBe(1);

    // Late-settling postHandTasksPromise finishing with 60 ms left (< 150 ms old floor, >= 25 ms new floor) still launches pre-warm!
    let resolveLateSettlement!: () => void;
    cashEngine.postHandTasksPromise = new Promise<void>((r) => {
      resolveLateSettlement = r;
    });
    const cancelLate = cashEngine.scheduleShowdownLoadSeatsPrewarm(1_850);
    await vi.advanceTimersByTimeAsync(1_455);
    expect(seatReads).toBe(1);
    await vi.advanceTimersByTimeAsync(335); // t = 1,790 ms (60 ms remaining in hold)
    cashEngine.postHandTasksPromise = null;
    resolveLateSettlement();
    await Promise.resolve();
    await Promise.resolve();
    expect(seatReads).toBe(2);
    cancelLate();

    // Bound production TournamentManager enables batch seat moves (fn_move_tournament_players_batch),
    // and disables it cleanly when a test overrides sendTournamentSeatMoveAtBoundary.
    const authority = {
      tournamentId: TOURNAMENT_ID,
      leaseGeneration: '88888888-8888-4888-8888-888888888899',
    };
    const tm = new TournamentManager(TOURNAMENT_ID, {} as any) as any;
    tm.canUseBatchTournamentRpcs = () => true;
    bindTournamentDataAuthorityMethods(authority, tm);
    expect(Object.prototype.hasOwnProperty.call(tm, 'requestTournamentSeatMoveAtBoundary')).toBe(
      true
    );
    expect(tm.canUseBatchSeatMoveAtBoundary()).toBe(true);
    const moveSpy = vi
      .spyOn(tm, 'sendTournamentSeatMoveAtBoundary')
      .mockImplementation(async () => ({}) as any);
    expect(checkOverride!(tm, 'sendTournamentSeatMoveAtBoundary')).toBe(true);
    expect(tm.canUseBatchSeatMoveAtBoundary()).toBe(false);
    moveSpy.mockRestore();
  });

  it('2. Memoizes capped-at-zero PLO5 Horse top-up financials within 60s plan TTL without losing topup_refused telemetry or pot-win eligibility', async () => {
    const fixedNow = 1_767_000_100_000;
    vi.useFakeTimers({ now: fixedNow });

    // Choose a deterministic userId whose hash or single-chosen 1/2 maximumCash cohort is selected for Auto Top Up.
    const horseA = '33333333-3333-4333-8333-333333333301';
    const horseB = '33333333-3333-4333-8333-333333333302';
    const horseC = '33333333-3333-4333-8333-333333333303';

    let dbQueries = 0;
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      dbQueries++;
      if (table === 'table_seats') {
        return {
          select: () => ({
            is: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () =>
                      Promise.resolve({
                        data: [
                          {
                            id: 's1',
                            table_id: CASH_TABLE_ID,
                            user_id: horseA,
                            club_id: CLUB_ID,
                            stack: 18,
                            auto_rebuy: true,
                            is_sitting_out: false,
                            leave_pending: false,
                          },
                          {
                            id: 's2',
                            table_id: CASH_TABLE_ID,
                            user_id: horseB,
                            club_id: CLUB_ID,
                            stack: 25,
                            auto_rebuy: false,
                            is_sitting_out: false,
                            leave_pending: false,
                          },
                          {
                            id: 's3',
                            table_id: CASH_TABLE_ID,
                            user_id: horseC,
                            club_id: CLUB_ID,
                            stack: 25,
                            auto_rebuy: false,
                            is_sitting_out: false,
                            leave_pending: false,
                          },
                        ],
                        error: null,
                      }),
                  }),
                }),
              }),
            }),
          }),
        } as any;
      }
      if (table === 'cash_player_session') {
        return {
          select: () => ({
            eq: () => ({
              in: () => ({
                is: () => ({
                  order: () =>
                    Promise.resolve({
                      data: [{ player_id: horseA, baseline: 25 }],
                      error: null,
                    }),
                }),
              }),
            }),
          }),
        } as any;
      }
      if (table === 'club_members') {
        return {
          select: () => ({
            in: () => ({
              in: () =>
                Promise.resolve({
                  // Exact sit-bar + 3.00 cushion for horseA's temperament:
                  // refuses wanted = 7.00 (stack = 18), allows wanted = 2.00 (stack = 23 >= 1.00 floor)!
                  data: [
                    {
                      user_id: horseA,
                      club_id: CLUB_ID,
                      chip_balance: bankrollPolicyFor(horseA).buyInsToSit * 25 + 3.0,
                    },
                  ],
                  error: null,
                }),
            }),
          }),
        } as any;
      }
      throw new Error(`Unexpected table ${table}`);
    }) as any);

    const batch = await readHorseTopUpBatch(CASH_TABLE_ID, () => true, 25, null, false);
    expect(batch?.get(horseA)?.autoTopUp).toBe(true);
    expect(dbQueries).toBe(3);

    // Next hand: Horse A still has stack = 18 (wanted = 7.00 > wallet 2.00 -> cappedAutoTopUp === 0).
    // Must skip DB completely (0 queries) while invoking onCappedRefusal once!
    let refusals = 0;
    const skippedWhenCapped = canSkipCachedHorseTopUpBatch({
      tableId: CASH_TABLE_ID,
      clusterId: null,
      maximumCash: false,
      variant: 'plo5',
      minBuyIn: 10,
      maxBuyIn: 25,
      smallBlind: 0.1,
      bigBlind: 0.25,
      horsePlayers: [
        { user_id: horseA, stack: 18, auto_rebuy: true },
        { user_id: horseB, stack: 25, auto_rebuy: false },
        { user_id: horseC, stack: 25, auto_rebuy: false },
      ],
      onCappedRefusal: () => {
        refusals++;
      },
    });
    expect(skippedWhenCapped).toBe(true);
    expect(refusals).toBe(1);

    // Horse A wins a pot -> stack = 23.00 (wanted = 2.00 <= 3.00 cushion & >= 1.00 floor -> cappedAutoTopUp === 2.00 > 0).
    // Must NOT skip so topUpPlo5Horses executes the reload!
    const skippedAfterPotWin = canSkipCachedHorseTopUpBatch({
      tableId: CASH_TABLE_ID,
      clusterId: null,
      maximumCash: false,
      variant: 'plo5',
      minBuyIn: 10,
      maxBuyIn: 25,
      smallBlind: 0.1,
      bigBlind: 0.25,
      horsePlayers: [
        { user_id: horseA, stack: 23.0, auto_rebuy: true },
        { user_id: horseB, stack: 25, auto_rebuy: false },
        { user_id: horseC, stack: 25, auto_rebuy: false },
      ],
    });
    expect(skippedAfterPotWin).toBe(false);

    // Explicit financial invalidation forces a fresh DB read at stack = 18, while a single 0.25 BB fold
    // (stack = 24.75, wanted = 0.25 < 1.00 topUpAllowance floor) skips even WITHOUT cached financials!
    (walletsMod as Record<string, any>).invalidateCachedHorseTopUpFinancials?.(
      CASH_TABLE_ID,
      horseA
    );
    let bbFoldRefusals = 0;
    expect(
      canSkipCachedHorseTopUpBatch({
        tableId: CASH_TABLE_ID,
        clusterId: null,
        maximumCash: false,
        variant: 'plo5',
        minBuyIn: 10,
        maxBuyIn: 25,
        smallBlind: 0.1,
        bigBlind: 0.25,
        horsePlayers: [
          { user_id: horseA, stack: 24.75, auto_rebuy: true },
          { user_id: horseB, stack: 25, auto_rebuy: false },
          { user_id: horseC, stack: 25, auto_rebuy: false },
        ],
        onCappedRefusal: () => {
          bbFoldRefusals++;
        },
      })
    ).toBe(true);
    expect(bbFoldRefusals).toBe(1);

    // Explicit financial invalidation forces a fresh DB read even at stack = 18.
    (walletsMod as Record<string, any>).invalidateCachedHorseTopUpFinancials?.(
      CASH_TABLE_ID,
      horseA
    );
    expect(
      canSkipCachedHorseTopUpBatch({
        tableId: CASH_TABLE_ID,
        clusterId: null,
        maximumCash: false,
        variant: 'plo5',
        minBuyIn: 10,
        maxBuyIn: 25,
        smallBlind: 0.1,
        bigBlind: 0.25,
        horsePlayers: [
          { user_id: horseA, stack: 18, auto_rebuy: true },
          { user_id: horseB, stack: 25, auto_rebuy: false },
          { user_id: horseC, stack: 25, auto_rebuy: false },
        ],
      })
    ).toBe(false);
  });

  it('3. Deduplicates back-to-back fn_cash_seat_moves_pending across postHandTasks -> startPreDealReadOverlap and invalidates on noteMovesPlanned', async () => {
    const cashEngine = makeBoundCashEngine({ nit_game: false });
    enginesToDispose.push(cashEngine);

    let pendingMovesRpcs = 0;
    vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) => {
      if (fn === 'fn_cash_seat_moves_pending') {
        pendingMovesRpcs++;
        return { data: [], error: null };
      }
      if (fn === 'fn_ca_operator_floor_state') {
        return { data: { hold: null, close: null }, error: null };
      }
      throw new Error(`Unexpected RPC ${fn}`);
    }) as any);

    // Simulate postHandTasks step 6 (readCashHandDepartures with zero-leave proof + empty pending seat moves).
    cashEngine.lastCommittedZeroLeaveSignalGen = cashEngine.leaveSignalGeneration;
    const dep = await cashEngine.readCashHandDepartures();
    expect(dep).toEqual({
      cashedOutIds: [],
      pendingMoves: [],
      usedCommittedZeroLeaveProof: true,
      usedCommittedZeroLeaveSignalGen: cashEngine.leaveSignalGeneration,
    });
    const proof1 = cashEngine.lastReadCashHandEmptySeatMovesProof;
    expect(proof1).toBeTruthy();
    expect(pendingMovesRpcs).toBe(1);

    cashEngine.notePostHandEmptySeatMovesProof(
      proof1.clusterId,
      proof1.tableGen,
      proof1.gameGen,
      proof1.planGen
    );

    // Immediate pre-deal overlap reuses the single-use empty proof (0 additional RPCs).
    cashEngine.startPreDealReadOverlap();
    expect(await cashEngine.announcePendingSeatMoves()).toBe(true);
    expect(pendingMovesRpcs).toBe(1);

    // Single-use proof was consumed: next startPreDealReadOverlap without a fresh post-hand proof queries DB.
    cashEngine.startPreDealReadOverlap();
    expect(await cashEngine.announcePendingSeatMoves()).toBe(true);
    expect(pendingMovesRpcs).toBe(2);

    // If noteMovesPlanned fires after postHandTasks proof, startPreDealReadOverlap discards the stale proof and queries DB!
    cashEngine.lastCommittedZeroLeaveSignalGen = cashEngine.leaveSignalGeneration;
    await cashEngine.readCashHandDepartures();
    expect(pendingMovesRpcs).toBe(3);
    const proof2 = cashEngine.lastReadCashHandEmptySeatMovesProof;
    cashEngine.notePostHandEmptySeatMovesProof(
      proof2.clusterId,
      proof2.tableGen,
      proof2.gameGen,
      proof2.planGen
    );
    noteMovesPlanned(CLUSTER_ID, [CASH_TABLE_ID]);
    cashEngine.startPreDealReadOverlap();
    expect(await cashEngine.announcePendingSeatMoves()).toBe(true);
    expect(pendingMovesRpcs).toBe(4);
  });

  it('4. Coalesces concurrent tournament time-bank warmers, joins in-flight warmers from table dealHand, and refreshes past half-life on blind-level commits', async () => {
    vi.useFakeTimers({ now: 1_767_000_200_000 });

    let entrantSelects = 0;
    let allowanceRpcs = 0;
    let prefSelects = 0;
    let releaseAllowances!: () => void;
    const gate = new Promise<void>((r) => {
      releaseAllowances = r;
    });

    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'tournament_players') {
        entrantSelects++;
        return {
          select: () => ({
            eq: () => ({
              in: () => ({
                limit: () => ({
                  abortSignal: () =>
                    Promise.resolve({
                      data: [{ user_id: 'u-1' }, { user_id: 'u-2' }],
                      error: null,
                    }),
                }),
              }),
            }),
          }),
        } as any;
      }
      if (table === 'user_table_settings') {
        prefSelects++;
        return {
          select: () => ({
            in: () => ({
              abortSignal: () =>
                Promise.resolve({
                  data: [{ user_id: 'u-1', auto_time_bank: false }],
                  error: null,
                }),
            }),
          }),
        } as any;
      }
      throw new Error(`Unexpected table ${table}`);
    }) as any);

    vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string) => {
      if (fn === 'fn_time_bank_allowance_v2') {
        allowanceRpcs++;
        const p = gate.then(() => ({
          data: [
            { user_id: 'u-1', extra_seconds: 60, is_lifetime: false, unlimited_activations: false },
            { user_id: 'u-2', extra_seconds: 30, is_lifetime: false, unlimited_activations: false },
          ],
          error: null,
        }));
        return Object.assign(p, { abortSignal: () => p });
      }
      throw new Error(`Unexpected RPC ${fn}`);
    }) as any);

    // Two concurrent full sweeps + a starting bound tournament table all coalesce onto ONE warm batch!
    const warm1 = warmTournamentTimeBankEntrants(TOURNAMENT_ID);
    const warm2 = warmTournamentTimeBankEntrants(TOURNAMENT_ID);

    const authority = {
      tournamentId: TOURNAMENT_ID,
      leaseGeneration: '88888888-8888-4888-8888-888888888877',
    };
    const tEngine = new ServerTableEngine(TOURN_TABLE_ID, {
      scope: 'tournament',
      verified: true,
      generation: authority.leaseGeneration,
      tournamentId: TOURNAMENT_ID,
      proofDeadlineMonotonicMs: performance.now() + 60_000,
    }) as any;
    enginesToDispose.push(tEngine);
    tEngine.tableInfo = { tournament_id: TOURNAMENT_ID, table_type: 'tournament' };
    tEngine.isTournamentTable = () => true;
    bindTournamentDataAuthorityMethods(authority, tEngine);

    const tableExtrasPromise = tEngine.takePreparedTimeBankExtras(['u-1', 'u-2']);
    const tablePrefsPromise = tEngine.takePreparedAutoTimeBankPreferences(['u-1', 'u-2']);

    for (let i = 0; i < 4; i++) await Promise.resolve();
    releaseAllowances();

    expect(await warm1).toBe(2);
    expect(await warm2).toBe(2);
    const extras = await tableExtrasPromise;
    const prefs = await tablePrefsPromise;
    expect(extras.get('u-1')?.extraSeconds).toBe(60);
    expect(prefs.get('u-1')).toBe(false);
    expect(prefs.get('u-2')).toBe(true);
    expect(entrantSelects).toBe(1);
    expect(allowanceRpcs).toBe(1);
    expect(prefSelects).toBe(1);

    // Advance 6 minutes (> 5 min half-life, < 10 min full TTL): blind-level refresh re-warms before expiry!
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(lookupCachedTournamentTimeBankExtras(TOURNAMENT_ID, ['u-1']).missingUserIds).toEqual([]);
    const refreshed = await warmTournamentTimeBankEntrants(
      TOURNAMENT_ID,
      ['u-1', 'u-2'],
      () => true,
      { refreshWithinMs: Math.floor(TOURNAMENT_TIME_BANK_CACHE_TTL_MS / 2) }
    );
    expect(refreshed).toBe(2);
    expect(allowanceRpcs).toBe(2);

    // Advance another 6 minutes (12 minutes after tournament start!): entries are STILL fresh!
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(
      lookupCachedTournamentTimeBankExtras(TOURNAMENT_ID, ['u-1', 'u-2']).missingUserIds
    ).toEqual([]);
    expect(
      lookupCachedTournamentAutoTimeBankPreferences(TOURNAMENT_ID, ['u-1', 'u-2']).missingUserIds
    ).toEqual([]);

    seedTournamentTimeBankCache(TOURNAMENT_ID, [{ userId: 'u-3', extraSeconds: 15 }]);
    expect(lookupCachedTournamentTimeBankExtras(TOURNAMENT_ID, ['u-3']).missingUserIds).toEqual([]);
  });

  it('5. Queues burst waiters on MoneyLane & F06Lane within rolconnlimit=24, bypasses PostgREST bulkheads on direct MoneyLane answers, and caps early late-reply copies under congestion', async () => {
    vi.useFakeTimers({ now: 1_767_000_300_000 });

    // 6 Lightning + 10 F06 + 6 Money === 22 (<= 22 Postgres memory budget, leaving 2 spare rolconnlimit=24 turnover slots).
    const moneyWaitersMax = (laneMod as Record<string, any>).MONEY_LANE_WAITERS_MAX as
      | number
      | undefined;
    expect(LIGHTNING_LANE_POOL_MAX + F06_LANE_POOL_MAX + MONEY_LANE_POOL_MAX).toBe(22);
    expect(F06_LANE_WAITERS_MAX).toBeGreaterThanOrEqual(32);
    expect(F06_LANE_ACQUIRE_MS).toBeGreaterThanOrEqual(100);
    expect(moneyWaitersMax).toBeGreaterThanOrEqual(24);
    expect(MONEY_LANE_ACQUIRE_MS).toBeGreaterThanOrEqual(100);

    // MoneyLaneSession queues a 7th concurrent caller behind 6 busy sockets instead of immediately refusing!
    const holds: Array<() => void> = [];
    const free: LightningLaneClient[] = [];
    const queue: Array<(c: LightningLaneClient) => void> = [];
    let created = 0;
    const handBack = (c: LightningLaneClient) => {
      const next = queue.shift();
      if (next) next(c);
      else free.push(c);
    };
    const makeClient = (): LightningLaneClient => {
      const c: LightningLaneClient = {
        release: () => handBack(c),
        query: async (sql) => {
          if (sql.includes('to_regprocedure')) return { rows: [{ ok: true }] };
          if (sql === MONEY_LANE_SQL) {
            await new Promise<void>((done) => holds.push(done));
            return { rows: [{ result: { success: true } }] };
          }
          return { rows: [], command: sql === 'COMMIT' ? 'COMMIT' : 'SET' };
        },
      };
      return c;
    };
    const pool: LightningLanePool = {
      on: () => pool,
      end: async () => undefined,
      connect: async () => {
        const idle = free.pop();
        if (idle) return idle;
        if (created < MONEY_LANE_POOL_MAX) {
          created++;
          return makeClient();
        }
        return new Promise<LightningLaneClient>((r) => queue.push(r));
      },
    };
    const moneySession = createMoneyLaneSession({
      readUrl: async () =>
        'postgresql://engine_lightning_lane.project:secret@db.example.internal:5432/postgres',
      openPool: () => pool,
      actorHeaders: () => ({ 'x-smarter-data-actor': 'service', 'x-smarter-data-protocol': '1' }),
      probeRetryMs: 0,
      log: () => undefined,
    });
    expect(await moneySession.start()).toBe(true);
    const activeWave = Array.from({ length: MONEY_LANE_POOL_MAX }, (_, i) =>
      moneySession.ask('atomic_table_buyin', { p_idempotency_key: `k-${i}` })
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(holds).toHaveLength(MONEY_LANE_POOL_MAX);

    const seventh = moneySession.ask('atomic_table_buyin', { p_idempotency_key: 'k-7' });
    await vi.advanceTimersByTimeAsync(25);
    holds[0]!();
    await vi.advanceTimersByTimeAsync(1);
    for (const h of holds.slice(1)) h();
    await vi.advanceTimersByTimeAsync(1);
    expect(await seventh).toEqual({
      sent: true,
      known: true,
      data: { success: true },
      refusal: null,
    });
    await Promise.all(activeWave);
    expect(moneySession.snapshot()).toMatchObject({ waited: 1, admissionRefused: 0, active: 0 });
    await moneySession.stop();

    // Direct MoneyLane answer never acquires an EventDatabaseBulkhead PostgREST permit.
    const acquireSpy = vi.spyOn(eventDatabaseBulkhead, 'acquire');
    registerMoneyLane(async () => ({
      sent: true,
      known: true,
      data: { ok: true, results: [] },
      refusal: null,
    }));
    const authority = {
      tournamentId: TOURNAMENT_ID,
      leaseGeneration: '88888888-8888-4888-8888-888888888855',
    };
    const batchRes = await runWithTournamentDataAuthority(authority, () =>
      supabase.rpc('fn_move_tournament_players_batch', {
        p_tournament_id: TOURNAMENT_ID,
        p_moves: [{ request_id: 'req-1' }],
      })
    );
    expect(batchRes.error).toBeNull();
    expect(acquireSpy).not.toHaveBeenCalled();

    // Congestion-aware lateReplyAskAgain: suppresses copyIndex === 0 (1,000 ms) when PostgREST pool is congested,
    // while preserving copyIndex === 1 (2,500 ms) rescue copy.
    resetLateReplyTotalsForTests();
    const sentSignals: AbortSignal[] = [];
    const resolvers: Array<(res: Response) => void> = [];
    const ctl = new AbortController();
    const latePromise = (askAgainWhenTheReplyIsLate as any)(
      (sig: AbortSignal) =>
        new Promise<Response>((resolve, reject) => {
          sentSignals.push(sig);
          sig.addEventListener('abort', () => reject(sig.reason), { once: true });
          resolvers.push(resolve);
        }),
      ctl.signal,
      undefined,
      [1_000, 2_500],
      (copyIndex: number) => copyIndex === 0
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sentSignals).toHaveLength(1);
    expect(lateReplyTotals()).toMatchObject({ asked: 0, capped: 1 });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(sentSignals).toHaveLength(2);
    expect(lateReplyTotals()).toMatchObject({ asked: 1, capped: 1 });
    resolvers[1]!(new Response('{"ok":true}', { status: 200 }));
    const won = await latePromise;
    expect(won.response.status).toBe(200);
    expect(lateReplyTotals()).toMatchObject({ asked: 1, copy_won: 1, capped: 1 });
  });
});
