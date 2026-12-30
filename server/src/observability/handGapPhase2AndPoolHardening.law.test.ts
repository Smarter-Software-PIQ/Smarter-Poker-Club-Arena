/**
 * PHASE 2 HAND-GAP & 40/40 DB-POOL HARDENING LAWS (2026-12-21)
 *
 * Regression & architectural invariants for:
 *   - Item 1: Single-RTT `fn_ca_read_tournament_balancer_board` consumption in
 *             `TournamentManagerBase.liveTournamentTableIdsWithPlayers` with
 *             seamless `PGRST202` / partial fallback to 3-way `fetchAllRows`.
 *   - Item 2: `Promise.race([first, second])` overlap hedging on `pendingSeatMoves`
 *             (`fetchPendingSeatMovesWithHedge`) during `next_hand_rest`.
 *   - Item 3: Pre-warmed & in-flight coalesced `refreshRakeConfig()` inside
 *             `startPreDealReadOverlap()` on active cash-table rests.
 *   - Item 4: Concurrent `Promise.all` execution of `readSeatWalletBalances` and
 *             `resumeBustWindowsFromRecord` inside `standUpBustedCashPlayers()`.
 *   - Item 5: Transit-aware overlap hedge delay (`computePreDealHedgeDelayMs`:
 *             `clamp(round(transitFloorMs * 3.5), 300, halfRest)`, defaulting
 *             to `halfRest` when unmeasured).
 *   - Item 7: Top-of-boundary `'high'`-priority hand-number pre-allocation in
 *             `prepareNextHand()` overlapping `runDeferredBankTheWinExits()`.
 *   - Item 9: Dominant between-hands slow-phase (`top_phase`, `top_phase_ms`)
 *             stamped onto `pendingPriorHandCadence` for `fn_ca_hand_gap_watch`.
 *   - Item 11: Non-bulkhead `CashAndServiceDbTracker` (`cashAndServiceDb` on
 *              `/health` and `poker_cash_service_db_*` on `/metrics`) closing
 *              `40/40` PostgREST `db_pool` observability.
 *   - Item 12: Deterministic 60-table (45 MTT + 15 cash) + 12-worker background
 *              history-miss multi-lane stress replay law.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CashNextHandSpan } from '../engine/CashDealGap.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import * as freeze from '../maintenance/freezeState.js';
import {
  BackgroundDatabaseBulkhead,
  isBackgroundDbContinuation,
  runInBackgroundDbLane,
  runWithBackgroundDbContinuation,
} from '../services/supabase/backgroundDatabaseBulkhead.js';
import {
  CASH_AND_SERVICE_RESERVED_POOL_SHARE,
  CASH_AND_SERVICE_UNALLOCATED_HEADROOM,
  CashAndServiceDbTracker,
  cashAndServiceDbMetrics,
  POSTGREST_DB_POOL_SIZE,
} from '../services/supabase/cashAndServiceDbMetrics.js';
import { supabase } from '../services/supabase/client.js';
import {
  EVENT_DB_HELD_OVERFLOW,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_NON_HIGH_FRACTION,
  EVENT_DB_TRANSIT_MIN_SAMPLES,
  EventDatabaseBulkhead,
  type EventDbPermit,
  getEventDbPriorityOverride,
} from '../services/supabase/eventDatabaseBulkhead.js';
import * as walletsSvc from '../services/supabase/wallets.js';
import { TournamentManager } from '../tournament/TournamentManager.js';
import { TournamentManagerBase } from '../tournament/TournamentManagerBase.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const TABLE_ID = '11111111-1111-4111-8111-111111111111';
const CLUSTER_ID = '22222222-2222-4222-8222-222222222222';
const TOURNAMENT_ID = '33333333-3333-4333-8333-333333333333';

const createdEngines: any[] = [];

function makeTestEngine(opts: { tournament?: boolean; cluster?: boolean } = {}) {
  const e = new ServerTableEngine(TABLE_ID) as any;
  createdEngines.push(e);
  e.running = true;
  e.lifecycleCanMutate = () => true;
  e.isCurrentEngine = () => true;
  e.isBetweenHands = () => true;
  e.isTournamentTable = () => Boolean(opts.tournament);
  e.tableInfo = {
    id: TABLE_ID,
    club_id: '44444444-4444-4444-8444-444444444444',
    cluster_id: opts.tournament || opts.cluster === false ? null : CLUSTER_ID,
    tournament_id: opts.tournament ? TOURNAMENT_ID : null,
    nit_game: false,
  };
  e.getEngineLeaseAuthority = () => ({ scope: 'cash', verified: true, generation: TABLE_ID });
  e.acquireSeatBoundary = vi.fn(async () => vi.fn());
  e.seatedPlayers = [];
  e.announcedSeatMoves = new Set();
  e.heldForSwap = new Set();
  e.leaveHeldByClock = new Map();
  e.hub = { emitEvent: vi.fn() };
  e.broadcastCurrentState = vi.fn();
  e.stop = vi.fn(() => new Promise(() => {}));
  vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);
  return e;
}

afterEach(() => {
  for (const e of createdEngines.splice(0)) {
    e.preciseTimer?.dispose?.();
  }
  cashAndServiceDbMetrics.resetForTest();
  (ServerTableEngine as any).pendingSeatMovesReadOverlap = false;
  (ServerTableEngine as any).floorReadOverlap = false;
  (TournamentManagerBase as any).balancerBoardRpcUnavailableUntilMs = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Item 1: Single-RTT fn_ca_read_tournament_balancer_board consumption & transparent fallback', () => {
  it('loads multi-table balancer board in 1 RPC round-trip with 0 PostgREST table scans and populates reserved roster chairs', async () => {
    const fakeServer: any = {
      registerTable: vi.fn(),
      unregisterTable: vi.fn(),
      getTableEngine: vi.fn(),
      ownsTournamentTableEngine: () => true,
    };
    const m = new TournamentManager(
      TOURNAMENT_ID,
      fakeServer,
      'club-1',
      performance.now() + 60_000
    ) as any;
    m.running = true;
    m.lifecycleEpoch.begin();
    m.useBalancerBoardRpc = true;
    m.eliminationMutationAllowed = () => true;
    const tA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const tB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
    m.tableEngines.set(tA, { getCurrentButtonSeat: () => 2 });
    m.tableEngines.set(tB, { getCurrentButtonSeat: () => 5 });

    const fromSpy = vi.spyOn(supabase, 'from');
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({
      data: {
        ok: true,
        truncated: false,
        tables: [
          { id: tA, max_players: 9 },
          { id: tB, max_players: 9 },
        ],
        seats: [
          { table_id: tA, user_id: 'u-1', stack: 5000, seat_number: 1 },
          { table_id: tA, user_id: 'u-2', stack: 4800, seat_number: 2 },
          { table_id: tB, user_id: 'u-3', stack: 6200, seat_number: 4 },
        ],
        roster: [
          { table_id: tA, seat_number: 1 },
          { table_id: tA, seat_number: 2 },
          { table_id: tB, seat_number: 4 },
          { table_id: tB, seat_number: 7 }, // unrecorded bust still holding chair 7
        ],
      },
      error: null,
    } as any);

    const liveIds = await m.liveTournamentTableIdsWithPlayers(true);
    expect(liveIds).toEqual([tA, tB]);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy).toHaveBeenCalledWith('fn_ca_read_tournament_balancer_board', {
      p_tournament_id: TOURNAMENT_ID,
    });
    expect(fromSpy).not.toHaveBeenCalled();

    const board = await m.loadBalancerTables(liveIds, 'balanceAtBoundary');
    expect(fromSpy).not.toHaveBeenCalled();
    expect(board).toHaveLength(2);
    expect(board[0]).toMatchObject({
      tableId: tA,
      playerCount: 2,
      maxSeats: 9,
      buttonSeat: 2,
      reservedSeats: [],
    });
    expect(board[1]).toMatchObject({
      tableId: tB,
      playerCount: 1,
      maxSeats: 9,
      buttonSeat: 5,
      reservedSeats: [7],
    });
  });

  it('falls back seamlessly in the same call when fn_ca_read_tournament_balancer_board answers PGRST202', async () => {
    const fakeServer: any = {
      registerTable: vi.fn(),
      unregisterTable: vi.fn(),
      getTableEngine: vi.fn(),
      ownsTournamentTableEngine: () => true,
    };
    const m = new TournamentManager(
      TOURNAMENT_ID,
      fakeServer,
      'club-1',
      performance.now() + 60_000
    ) as any;
    m.running = true;
    m.lifecycleEpoch.begin();
    m.useBalancerBoardRpc = true;
    const tA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find function' },
    } as any);

    const queriedRelations: string[] = [];
    vi.spyOn(supabase, 'from').mockImplementation(((relation: string) => {
      queriedRelations.push(relation);
      const rows =
        relation === 'tables'
          ? [{ id: tA, max_players: 9 }]
          : relation === 'table_seats'
            ? [{ id: 's-1', table_id: tA, user_id: 'u-1', stack: 5000, seat_number: 1 }]
            : [{ id: 'r-1', table_id: tA, seat_number: 1 }];
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        is: () => builder,
        order: () => builder,
        gt: () => builder,
        limit: () => Promise.resolve({ data: rows, error: null }),
      };
      return builder;
    }) as any);

    const liveIds = await m.liveTournamentTableIdsWithPlayers(true);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(liveIds).toEqual([tA]);
    expect(queriedRelations.sort()).toEqual(['table_seats', 'tables', 'tournament_players']);
  });
});

describe('Items 2 & 5: Transit-aware Promise.race overlap hedging on operator_floor and pending_seat_moves', () => {
  it('tightens pre-deal hedge delay from 750 ms to clamp(transitFloor * 3.5, 300, 750) and races [first, second] on pendingSeatMoves', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));

    const e = makeTestEngine({ tournament: false, cluster: true });
    // Cold start (no transit floor yet): defaults to 750 ms.
    expect(e.computePreDealHedgeDelayMs()).toBe(750);

    // Feed 8 answered 100 ms cash PostgREST samples -> transitFloorMs = floor(100 * 0.9) = 90 ms -> hedgeDelay = round(90 * 3.5) = 315 ms.
    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 2; i++) {
      const att = cashAndServiceDbMetrics.onStart();
      cashAndServiceDbMetrics.onEnd(att, true, false, 100);
    }
    expect(cashAndServiceDbMetrics.snapshot().transitFloorMs).toBe(90);
    expect(e.computePreDealHedgeDelayMs()).toBe(315);

    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { hold: null, close: null },
      error: null,
    } as any);

    // Case 1: first pendingSeatMoves stalls 1,100 ms; second launches at 315 ms and answers in 80 ms (t = 395 ms).
    let calls = 0;
    e.fetchPendingSeatMoves = vi.fn(() => {
      calls++;
      const delay = calls === 1 ? 1100 : 80;
      return new Promise((r) => setTimeout(() => r([]), delay));
    });

    e.nextHandNotBeforeMs = Date.now() + 1500;
    const t0 = Date.now();
    e.startPreDealReadOverlap();
    expect(calls).toBe(1);

    let settledAtOffset = -1;
    const announceDone = e.announcePendingSeatMoves().then((ok: boolean) => {
      expect(ok).toBe(true);
      settledAtOffset = Date.now() - t0;
    });

    await vi.advanceTimersByTimeAsync(314);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(2); // t = 316 ms -> hedge launches second at t = 315 ms
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(85); // t = 401 ms -> second resolves at t = 395 ms
    await announceDone;
    expect(settledAtOffset).toBe(395);
    await vi.advanceTimersByTimeAsync(1000);
  });

  it('keeps first pendingSeatMoves reply when first finishes shortly after hedge fires while second stalls', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:05:00Z'));

    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 2; i++) {
      const att = cashAndServiceDbMetrics.onStart();
      cashAndServiceDbMetrics.onEnd(att, true, false, 100);
    }

    const e = makeTestEngine({ tournament: false, cluster: true });
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { hold: null, close: null },
      error: null,
    } as any);

    let calls = 0;
    e.fetchPendingSeatMoves = vi.fn(() => {
      calls++;
      const delay = calls === 1 ? 390 : 950;
      return new Promise((r) => setTimeout(() => r([]), delay));
    });

    e.nextHandNotBeforeMs = Date.now() + 1500;
    const t0 = Date.now();
    e.startPreDealReadOverlap();

    let settledAtOffset = -1;
    const announceDone = e.announcePendingSeatMoves().then(() => {
      settledAtOffset = Date.now() - t0;
    });

    await vi.advanceTimersByTimeAsync(400);
    await announceDone;
    expect(calls).toBe(2);
    expect(settledAtOffset).toBe(390);
    await vi.advanceTimersByTimeAsync(1000);
  });
});

describe('Items 3, 4, 7, & 9: Coalesced pre-deal rake warm-up, parallel cash-bust poll, high-priority allocation, and top_phase cadence', () => {
  it('Item 3: pre-warms expired cash refreshRakeConfig in startPreDealReadOverlap and coalesces concurrent readNextHandInputs call', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:10:00Z'));
    const e = makeTestEngine({ tournament: false, cluster: false });
    e.nextHandNotBeforeMs = Date.now() + 1500;
    e.lastRakeRefreshAtMs = 1; // expired past 60s TTL after initial boot load
    e.readKillSettingsForRefresh = vi.fn(async () => null);
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: { hold: null, close: null },
      error: null,
    } as any);

    let resolveRule!: (v: any) => void;
    let tableQueries = 0;
    vi.spyOn(supabase, 'from').mockImplementation(((relation: string) => {
      if (relation === 'tables') tableQueries++;
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              new Promise((r) => {
                resolveRule = r;
              }),
          }),
        }),
      } as any;
    }) as any);

    e.startPreDealReadOverlap();
    expect(tableQueries).toBe(1);

    // Concurrent refreshRakeConfig() inside readNextHandInputs() joins the in-flight promise.
    const joined = e.refreshRakeConfig(false);
    expect(tableQueries).toBe(1);

    resolveRule({
      data: {
        rake_percent: 5,
        rake_cap_bb: 3,
        union_id: null,
        club: { default_rake_percent: 5, rake_cap: 3, union_id: null },
      },
      error: null,
    });
    await joined;
    expect(tableQueries).toBe(1);
  });

  it('Item 4: standUpBustedCashPlayers dispatches readSeatWalletBalances and resumeBustWindowsFromRecord concurrently before usersWithPendingLedgerChips', async () => {
    const e = makeTestEngine({ tournament: false, cluster: false });
    e.bustRebuyWindowApplies = () => true;
    e.seatedPlayers = [
      {
        user_id: 'user-busted-1',
        username: 'Hero1',
        seat_number: 1,
        occupancy_id: 'occ-1',
        stack: 0,
        is_horse: false,
      },
    ];
    const started: string[] = [];
    let releaseWallets!: (v: Map<string, number>) => void;
    let releaseResume!: () => void;

    vi.spyOn(walletsSvc, 'readSeatWalletBalances').mockImplementation(() => {
      started.push('readSeatWalletBalances');
      return new Promise<Map<string, number>>((r) => {
        releaseWallets = r;
      });
    });
    e.resumeBustWindowsFromRecord = vi.fn(() => {
      started.push('resumeBustWindowsFromRecord');
      return new Promise<void>((r) => {
        releaseResume = r;
      });
    });
    e.usersWithPendingLedgerChips = vi.fn(async () => {
      started.push('usersWithPendingLedgerChips');
      return new Set(['user-busted-1']);
    });

    const standUpPromise = e.standUpBustedCashPlayers();
    await Promise.resolve();
    // Wallet read and accepted-hand resume read MUST be in flight together before ledger read starts!
    expect(started).toEqual(['readSeatWalletBalances', 'resumeBustWindowsFromRecord']);

    releaseWallets(new Map([['user-busted-1', 1000]]));
    releaseResume();
    await standUpPromise;
    expect(started).toEqual([
      'readSeatWalletBalances',
      'resumeBustWindowsFromRecord',
      'usersWithPendingLedgerChips',
    ]);
  });

  it('Item 4b: standUpBustedCashPlayers releases multiple due busted seats concurrently instead of serially', async () => {
    const e = makeTestEngine({ tournament: false, cluster: false });
    e.bustRebuyWindowApplies = () => true;
    e.seatedPlayers = [
      {
        user_id: 'user-busted-a',
        username: 'PlayerA',
        seat_number: 1,
        occupancy_id: 'occ-a',
        stack: 0,
        is_horse: false,
      },
      {
        user_id: 'user-busted-b',
        username: 'PlayerB',
        seat_number: 2,
        occupancy_id: 'occ-b',
        stack: 0,
        is_horse: false,
      },
      {
        user_id: 'user-alive-c',
        username: 'PlayerC',
        seat_number: 3,
        occupancy_id: 'occ-c',
        stack: 1200,
        is_horse: false,
      },
    ];
    e.witnessedCashBusts.add('user-busted-a');
    e.witnessedCashBusts.add('user-busted-b');
    e.bustRebuyVerdicts.set('user-busted-a', 'cannot_rebuy');
    e.bustRebuyVerdicts.set('user-busted-b', 'cannot_rebuy');
    e.usersWithPendingLedgerChips = vi.fn(async () => new Set<string>());

    const inFlight: string[] = [];
    const resolvers = new Map<string, (v: boolean) => void>();
    e.releaseFixedWindowSeat = vi.fn((player: { user_id: string }) => {
      inFlight.push(player.user_id);
      return new Promise<boolean>((resolve) => {
        resolvers.set(player.user_id, resolve);
      });
    });

    const standUpPromise = e.standUpBustedCashPlayers();
    await Promise.resolve();
    await Promise.resolve();
    // Both busted seats must be releasing concurrently before either cashout settles.
    expect(inFlight).toEqual(['user-busted-a', 'user-busted-b']);

    resolvers.get('user-busted-a')!(true);
    resolvers.get('user-busted-b')!(true);
    await standUpPromise;
    expect(e.seatedPlayers.map((p: { user_id: string }) => p.user_id)).toEqual(['user-alive-c']);
  });

  it('Items 7 & 9: prepareNextHand starts high-priority allocation before deferred bank-the-win exits and awaitNextHandRest stamps top_phase onto cadence', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:15:00Z'));
    const e = makeTestEngine({ tournament: false, cluster: false });
    const events: string[] = [];
    let seenPriority: string | undefined;

    e.allocateGlobalHandNumber = vi.fn(async () => {
      seenPriority = getEventDbPriorityOverride();
      events.push('allocate:start');
      return 1_000_123;
    });
    e.runDeferredBankTheWinExits = vi.fn(async () => {
      events.push('bank_the_win:run');
    });
    e.canSkipRedundantPreDealLeaveSweep = () => true;
    e.readNextHandInputs = vi.fn(async () => {
      events.push('roster:read');
      return [];
    });

    await e.prepareNextHand();
    expect(events).toEqual(['allocate:start', 'bank_the_win:run', 'roster:read']);
    expect(seenPriority).toBe('high');

    // Stamp dominant non-rest slow phase onto pendingPriorHandCadence at rest completion.
    const now = Date.now();
    e.lastCompletionAtMs = now - 1920;
    e.gapSawIdle = false;
    e.gapHadRebuyPause = false;
    e.loopPhase = 'next_hand_rest';
    e.gapPhaseName = 'next_hand_rest';
    e.gapPhaseSinceMs = now;
    e.gapPhaseMs = {
      next_hand_rest: 1500,
      load_next_hand_inputs: 95,
      operator_floor_boundary: 325,
    };
    e.pendingPriorHandCadence = {
      hold_ms: 1850,
      rest_ms: 1500,
      rebuy_pause_ms: 0,
      all_in_showdown: true,
      bets_sweep_owed: false,
    };
    e.nextHandNotBeforeMs = null;

    await e.awaitNextHandRest();
    expect(e.pendingPriorHandCadence.top_phase).toBe('operator_floor_boundary');
    expect(e.pendingPriorHandCadence.top_phase_ms).toBe(325);
  });
});

describe('Items 11 & 12: 40/40 PostgREST pool observability & 60-table multi-lane contention replay law', () => {
  it('Item 11: CashAndServiceDbTracker accounts for the 40/40 db_pool split and emits Prometheus gauges without parking', () => {
    let clock = 1000;
    const tracker = new CashAndServiceDbTracker({ now: () => clock });
    expect(POSTGREST_DB_POOL_SIZE).toBe(40);
    expect(CASH_AND_SERVICE_RESERVED_POOL_SHARE).toBe(12);
    expect(CASH_AND_SERVICE_UNALLOCATED_HEADROOM).toBe(16);

    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 2; i++) {
      const warm = tracker.onStart();
      clock += 90;
      tracker.onEnd(warm, true, false);
    }

    const a1 = tracker.onStart();
    clock += 20;
    const a2 = tracker.onStart();
    const snapMid = tracker.snapshot();
    expect(snapMid.inFlight).toBe(2);
    expect(snapMid.inTransit).toBe(2);
    expect(snapMid.poolHeldEstimate).toBe(0);
    expect(snapMid.transitFloorMs).toBe(81);

    clock += 110; // a1 and a2 now exceed the 81 ms transit floor -> holding 2 pool connections
    const snapHeld = tracker.snapshot();
    expect(snapHeld.inTransit).toBe(0);
    expect(snapHeld.poolHeldEstimate).toBe(2);
    expect(snapHeld.peakInFlight).toBe(2);

    tracker.onEnd(a1, true, false);
    tracker.onEnd(a2, false, true);
    const snapDone = tracker.snapshot();
    const expectedAdmitted = EVENT_DB_TRANSIT_MIN_SAMPLES * 2 + 2;
    expect(snapDone.inFlight).toBe(0);
    expect(snapDone.admittedTotal).toBe(expectedAdmitted);
    expect(snapDone.failuresTotal).toBe(1);

    const prom = tracker.toPrometheusLines().join('\n');
    expect(prom).toContain('poker_cash_service_db_in_flight 0');
    expect(prom).toContain('poker_cash_service_db_in_flight_peak 2');
    expect(prom).toContain('poker_cash_service_db_pool_held_estimate_peak 2');
    expect(prom).toContain(`poker_cash_service_db_admitted_total ${expectedAdmitted}`);
    expect(prom).toContain('poker_cash_service_db_failures_total 1');

    const gsSrc = readFileSync(resolve(REPO_ROOT, 'server/src/GameServer.ts'), 'utf8');
    expect(gsSrc).toContain('cashAndServiceDb: cashAndServiceDbMetrics.snapshot(),');
    expect(gsSrc).toContain('...cashAndServiceDbPrometheusLines(),');
  });

  it('Item 12: 60-table (45 MTT + 15 cash) + 12-worker history-miss contention replay keeps high-priority wait at 0 ms and total wire pressure bounded', async () => {
    let clock = 10_000;
    const eventBh = new EventDatabaseBulkhead({ now: () => clock });
    const bgBh = new BackgroundDatabaseBulkhead({ now: () => clock, log: () => {} });
    const cashTracker = new CashAndServiceDbTracker({ now: () => clock });

    // Seed 90 ms transit floor on all 3 planes (>= EVENT_DB_TRANSIT_MIN_SAMPLES).
    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 2; i++) {
      const p = eventBh.acquire('tourn-1', undefined, 'normal');
      const permit = p instanceof Promise ? await p : p;
      clock += 90;
      eventBh.release(permit, 'ok');

      const bp = bgBh.acquire('warmup', undefined);
      const bPermit = bp instanceof Promise ? await bp : bp;
      clock += 90;
      bgBh.release(bPermit, true);

      const cp = cashTracker.onStart();
      clock += 90;
      cashTracker.onEnd(cp, true, false);
    }

    // 1) 45 MTT tables across 3 tournaments burst 45 midhand/normal requests (15 per event).
    const activeNonHigh: any[] = [];
    const pendingNonHigh: Array<Promise<any>> = [];
    for (let t = 0; t < 45; t++) {
      const eventKey = `tourn-${(t % 3) + 1}`;
      const res = eventBh.acquire(eventKey, undefined, t % 2 === 0 ? 'midhand' : 'normal');
      if (res instanceof Promise) {
        pendingNonHigh.push(res.then((permit) => activeNonHigh.push(permit)));
      } else {
        activeNonHigh.push(res);
      }
    }
    // Total nonHigh admitted onto the wire MUST remain strictly below PostgREST's 40-connection pool!
    expect(activeNonHigh.length).toBeLessThan(POSTGREST_DB_POOL_SIZE);
    expect(activeNonHigh.length).toBeLessThanOrEqual(36);

    // Advance clock past transit floor so nonHigh calls actively hold pool connections,
    // then 8 fast midhand calls finish so totalHeld = 28 (> maxAllEvents = 24, < heldOverflowCeiling = 36)
    // while 9 nonHigh waiters remain parked behind maxAllEventsNonHigh = 16.
    clock += 130;
    for (let i = 0; i < 8; i++) {
      eventBh.release(activeNonHigh.pop(), 'ok');
    }

    // 2) Simultaneously, 15 cash tables execute unparked between-hands & settlement queries,
    //    AND 12 background workers suffer HorseOwnPublicHistory cache misses (4 active + 8 parked).
    const activeCash = Array.from({ length: 15 }, () => cashTracker.onStart());
    expect(cashTracker.snapshot().inFlight).toBe(15);

    const bgPrimaryActive: any[] = [];
    const bgPrimaryQueued: Array<Promise<any>> = [];
    for (let w = 0; w < 12; w++) {
      const res = runInBackgroundDbLane('horse_own_public_history', () =>
        bgBh.acquire('horse_own_public_history', undefined)
      );
      if (res instanceof Promise) bgPrimaryQueued.push(res);
      else bgPrimaryActive.push(res);
    }
    expect(bgPrimaryActive.length).toBe(10); // Wire ceiling reserves 2 of 12 wire slots for other sources!
    expect(bgPrimaryQueued.length).toBe(2);

    // Another background source (TournamentBrainContext) is admitted immediately without waiting!
    const brainRes = runInBackgroundDbLane('tournament_brain_context', () =>
      bgBh.acquire('tournament_brain_context', undefined)
    );
    expect(brainRes instanceof Promise).toBe(false);
    bgBh.release(brainRes as any, true);

    // 3) All 3 tournaments + a 4th tournament fire `high`-priority between-hands calls
    //    (`operator_floor`, `load_seats`, `allocate_hand_number`): EVERY call admits synchronously (0 ms wait)!
    for (const eventKey of ['tourn-1', 'tourn-2', 'tourn-3', 'tourn-4']) {
      const highRes = eventBh.acquire(eventKey, undefined, 'high');
      expect(highRes instanceof Promise).toBe(false);
      eventBh.release(highRes as any, 'ok');
    }
    expect(eventBh.snapshot().parkTimeoutsTotal).toBe(0);

    // 4) Background primary Worker 0 finishes Call 1 and fires its continuation Call 2 (`hand_history`),
    //    jumping ahead of the 2 unstarted primary waiters!
    clock += 120; // active background calls cross transit floor
    let continuationResolvedFirst = false;
    let primaryWaiterResolved = false;
    void bgPrimaryQueued[0].then((p) => {
      primaryWaiterResolved = true;
      bgBh.release(p, true);
    });

    // Release 7 of the 10 active background calls so inFlight drops from 10 -> 3 (< 4 maxInFlight) on next release.
    for (let i = 0; i < 6; i++) {
      bgBh.release(bgPrimaryActive.pop(), true);
    }
    // At inFlight = 4 (all past transit floor), queue a continuation waiter behind the 2 primary waiters:
    const contPromise = runInBackgroundDbLane('horse_own_public_history', () =>
      runWithBackgroundDbContinuation(() => {
        expect(isBackgroundDbContinuation()).toBe(true);
        return bgBh.acquire('horse_own_public_history', undefined);
      })
    );
    expect(contPromise instanceof Promise).toBe(true);
    const contDone = (contPromise as Promise<any>).then((cp) => {
      continuationResolvedFirst = !primaryWaiterResolved;
      bgBh.release(cp, true);
    });

    // Releasing 1 slot wakes the continuation waiter BEFORE the queued primary waiter!
    bgBh.release(bgPrimaryActive.pop(), true);
    await contDone;
    expect(continuationResolvedFirst).toBe(true);

    // Drain remaining active handles cleanly.
    while (bgPrimaryActive.length > 0) bgBh.release(bgPrimaryActive.pop(), true);
    for (const qp of bgPrimaryQueued.slice(1)) bgBh.release(await qp, true);
    for (const cp of activeCash) cashTracker.onEnd(cp, true, false);
    while (activeNonHigh.length > 0) {
      eventBh.release(activeNonHigh.pop(), 'ok');
    }
    await Promise.all(pendingNonHigh);
    while (activeNonHigh.length > 0) {
      eventBh.release(activeNonHigh.pop(), 'ok');
    }

    expect(bgBh.snapshot().parkTimeoutsTotal).toBe(0);
    expect(cashTracker.snapshot().inFlight).toBe(0);
    expect(cashTracker.snapshot().admittedTotal).toBe(EVENT_DB_TRANSIT_MIN_SAMPLES * 2 + 15);
  });
});

describe('Phase 3 Deep-Wiring Root-Cause Fixes & Permanent Regression Laws', () => {
  it('CA-P3-1: F06 tournament hands stamp top_phase & top_phase_ms onto currentHandCadence after startExactController clears pendingPriorHandCadence', async () => {
    vi.useFakeTimers();
    const now = 1_797_830_000_000;
    vi.setSystemTime(now);

    const e = makeTestEngine({ tournament: true });
    e.startRestBlindRead = vi.fn();
    e.lastCompletionAtMs = now - 2_100;
    e.gapSawIdle = false;
    e.gapHadRebuyPause = false;
    e.loopPhase = 'next_hand_rest';
    e.gapPhaseName = 'next_hand_rest';
    e.gapPhaseSinceMs = now;
    e.gapPhaseMs = {
      next_hand_rest: 600,
      load_next_hand_inputs: 88,
      tournament_move_pause: 540,
    };
    const cadenceRecord: Record<string, unknown> = {
      hold_ms: 2150,
      rest_ms: 1500,
      rebuy_pause_ms: 0,
      all_in_showdown: true,
      bets_sweep_owed: false,
    };
    // Simulate F06 dealHand() sequence:
    // 1) line 4081 aliases currentHandCadence = pendingPriorHandCadence
    e.pendingPriorHandCadence = cadenceRecord;
    e.currentHandCadence = e.pendingPriorHandCadence;
    e.handPreparedUnderTheRest = true;
    // 2) line 5987 first awaitNextHandRest() stops short with seq1RestStopShortMs = 900
    e.nextHandNotBeforeMs = now + 900;
    e.seq1RestStopShortMs = 900;
    await e.awaitNextHandRest();
    expect(cadenceRecord.top_phase).toBeUndefined();

    // 3) line 6429 startExactController() clears pendingPriorHandCadence while seq-1 persists (~120 ms),
    //    then line 6512 beforeFirstDispatch awaits the remaining rest while handPreparedUnderTheRest === true.
    e.setLoopPhase('deal_retain_start');
    vi.setSystemTime(now + 120);
    e.setLoopPhase('dealing');
    e.pendingPriorHandCadence = null;
    e.seq1RestStopShortMs = 0;

    // 4) beforeFirstDispatch enters the final awaitNextHandRest() leg and sleeps the remaining 780 ms in next_hand_rest
    const finalRestLeg = e.awaitNextHandRest();
    await vi.advanceTimersByTimeAsync(785);
    await finalRestLeg;

    expect(cadenceRecord.top_phase).toBe('tournament_move_pause');
    expect(cadenceRecord.top_phase_ms).toBe(540);
  });

  it('CA-P3-2: idle clustered cash tables reuse preparedPendingSeatMoves inside executePendingSeatMoves instead of firing 2x duplicate queries', async () => {
    vi.useFakeTimers();
    const now = 1_797_830_010_000;
    vi.setSystemTime(now);

    const e = makeTestEngine({ tournament: false, cluster: true });
    (ServerTableEngine as any).pendingSeatMovesReadOverlap = true;
    // Brand-new idle extra/feeder table: seatMoveGamePlanGenerationAtRead starts `undefined`.
    expect(e.seatMoveGamePlanGenerationAtRead).toBeUndefined();
    let fetchCount = 0;
    e.fetchPendingSeatMoves = vi.fn(async () => {
      fetchCount++;
      return [];
    });

    e.startPreparedPendingSeatMoves(undefined, null);
    expect(fetchCount).toBe(1);
    expect(e.preparedPendingSeatMoves).not.toBeNull();

    // Idle loop path skips announcePendingSeatMoves() and runs executePendingSeatMoves(opts, undefined):
    await e.executePendingSeatMoves({}, undefined);
    expect(fetchCount).toBe(1);
  });

  it('CA-P3-3 & CA-P3-4: post-hand Horse observation/reviews route through BackgroundDatabaseBulkhead, <2-engine tournament board reads use 1-RTT RPC, and balanceFresh passes includeRoster=true', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_797_830_020_000);

    const hhSrc = readFileSync(
      resolve(REPO_ROOT, 'server/src/services/supabase/handHistory.ts'),
      'utf8'
    );
    const hhrSrc = readFileSync(
      resolve(REPO_ROOT, 'server/src/services/HorseHandReview.ts'),
      'utf8'
    );
    const tmSrc = readFileSync(
      resolve(REPO_ROOT, 'server/src/tournament/TournamentManager.ts'),
      'utf8'
    );

    expect(hhSrc).toMatch(/runInBackgroundDbLane\(\s*'horse_completed_hand_observation'/);
    expect(hhrSrc).toMatch(/runInBackgroundDbLane\(\s*'horse_hand_review'/);
    expect(tmSrc).toMatch(
      /freshBoardReadAtMs = Date\.now\(\);\s*this\.prefetchRosterOnNextBoardRead = true;\s*const freshTableIds = await this\.liveTournamentTableIdsWithPlayers\(\);/
    );

    // Tournament with only 1 dealing engine + 1 single-player waiting table (`tableEngines.size === 1 < 2`)
    // MUST still use the 1-RTT `fn_ca_read_tournament_balancer_board` RPC when `prefetchRosterOnNextBoardRead` is armed!
    const tm: any = Object.create(TournamentManager.prototype);
    tm.tournamentId = TOURNAMENT_ID;
    tm.useBalancerBoardRpc = true;
    tm.prefetchRosterOnNextBoardRead = true;
    tm.tableEngines = new Map([['t1', {}]]);
    tm.balanceBoardEpoch = 11;
    tm.lastLiveBoardPrefetch = null;
    tm.captureLifecycleToken = () => 1;
    tm.lifecycleIsCurrent = () => true;
    (TournamentManagerBase as any).balancerBoardRpcUnavailableUntilMs = 0;

    const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({
      data: {
        ok: true,
        truncated: false,
        tables: [
          { id: 't1', max_players: 9 },
          { id: 't2', max_players: 9 },
        ],
        seats: [
          { table_id: 't1', user_id: 'u1', stack: 5000, seat_number: 1 },
          { table_id: 't1', user_id: 'u2', stack: 5000, seat_number: 2 },
          { table_id: 't2', user_id: 'u3', stack: 5000, seat_number: 1 },
        ],
        roster: [
          { table_id: 't1', seat_number: 1 },
          { table_id: 't1', seat_number: 2 },
          { table_id: 't2', seat_number: 1 },
        ],
      },
      error: null,
    } as any);

    const ids = await tm.liveTournamentTableIdsWithPlayers(false);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(ids).toEqual(['t1', 't2']);
    expect(tm.lastLiveBoardPrefetch?.roster?.length).toBe(3);
  });

  it('CA-P3-5: refreshRakeConfig prevents stale out-of-order force overwrites, rolls back lastRakeRefreshAtMs on transient DB errors, and avoids double-counting refresh_rake subSpan', async () => {
    vi.useFakeTimers();
    const now = 1_797_830_030_000;
    vi.setSystemTime(now);

    const dealingSrc = readFileSync(
      resolve(REPO_ROOT, 'server/src/engine/ServerTableEngineDealing.ts'),
      'utf8'
    );
    expect(dealingSrc).toContain(
      'this.startPreparedRakeConfig(undefined, this.nextHandNotBeforeMs);'
    );

    const e = makeTestEngine({ tournament: false, cluster: true });
    e.lastRakeRefreshAtMs = 1_000;
    e.readKillSettingsForRefresh = vi.fn(async () => null);
    e.applyDealingHaltFromRow = vi.fn();
    e.applyRunItTwiceConfig = vi.fn();

    let resolveStale!: (v: any) => void;
    let resolveFresh!: (v: any) => void;
    let callIdx = 0;
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table !== 'tables') throw new Error(`Unexpected table ${table}`);
      const idx = ++callIdx;
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              new Promise((res) => {
                if (idx === 1) resolveStale = res;
                else if (idx === 2) resolveFresh = res;
                else res({ data: null, error: { code: '503', message: 'Service Unavailable' } });
              }),
          }),
        }),
      } as any;
    }) as any);

    // 1) Launch non-forced refresh (seq 1), then concurrent forced refresh (seq 2).
    const pStale = e.refreshRakeConfig(false);
    vi.setSystemTime(now + 50);
    const pFresh = e.refreshRakeConfig(true);

    // Seq 2 (`force = true`, rake_percent = 5) resolves FIRST:
    resolveFresh({
      data: {
        cluster_id: CLUSTER_ID,
        rake_percent: 5,
        rake_cap_bb: 3,
        club: { default_rake_percent: 5, rake_cap: 3, union_id: null },
      },
      error: null,
    });
    await pFresh;
    expect(e.tableInfo.rake_percent).toBe(5);

    // Seq 1 (`force = false`, stale rake_percent = 2) resolves SECOND and MUST NOT clobber seq 2!
    resolveStale({
      data: {
        cluster_id: CLUSTER_ID,
        rake_percent: 2,
        rake_cap_bb: 1,
        club: { default_rake_percent: 2, rake_cap: 1, union_id: null },
      },
      error: null,
    });
    await pStale;
    expect(e.tableInfo.rake_percent).toBe(5);

    // 2) Transient DB error rolls back lastRakeRefreshAtMs instead of negative-caching for 60s:
    const lastGoodStamp = e.lastRakeRefreshAtMs;
    vi.setSystemTime(now + 120_000);
    await e.refreshRakeConfig(false);
    expect(e.lastRakeRefreshAtMs).toBe(lastGoodStamp);
  });

  it('CA-P4-1: caps single-event wire & nonHigh bursts to heldOverflowCeiling(limit/perEvent) so one busy MTT cannot land >24 held calls or >18 nonHigh calls (2026-12-22 02:42Z Nightly 35K)', () => {
    let clock = 1_000_000;
    const bulkhead = new EventDatabaseBulkhead({
      now: () => clock,
      random: () => 0.5,
      log: () => {},
    });
    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 2; i++) {
      const p = bulkhead.acquire(`warm-${i % 4}`, undefined, 'high') as EventDbPermit;
      clock += 119;
      bulkhead.release(p, 'ok');
      clock += 10;
    }
    expect(bulkhead.snapshot().transitFloorMs).toBeGreaterThan(0);

    const perEventNonHigh = Math.floor(EVENT_DB_MAX_IN_FLIGHT * EVENT_DB_NON_HIGH_FRACTION);
    const maxSingleEventNonHighOnWire = Math.floor(perEventNonHigh * EVENT_DB_HELD_OVERFLOW); // 18
    const maxSingleEventOnWire = Math.floor(EVENT_DB_MAX_IN_FLIGHT * EVENT_DB_HELD_OVERFLOW); // 24

    // 1) Reproduces Nightly 35K (`18f7c294`) nonHigh storm: previously admitted 26 nonHigh calls on wire.
    const ctl = new AbortController();
    const nonHighAdmitted: EventDbPermit[] = [];
    for (let i = 0; i < 40; i++) {
      const got = bulkhead.acquire('nightly-35k', ctl.signal, i % 2 === 0 ? 'midhand' : 'normal');
      if (got instanceof Promise) got.catch(() => undefined);
      else nonHighAdmitted.push(got);
    }
    expect(nonHighAdmitted.length).toBeLessThanOrEqual(maxSingleEventNonHighOnWire);
    expect(nonHighAdmitted.length).toBe(18);

    // 2) High-priority between-hands calls on that SAME event still get all 6 remaining wire slots up to 24.
    const highAdmitted: EventDbPermit[] = [];
    for (let i = 0; i < 12; i++) {
      const got = bulkhead.acquire('nightly-35k', ctl.signal, 'high');
      if (got instanceof Promise) got.catch(() => undefined);
      else highAdmitted.push(got);
    }
    expect(highAdmitted.length).toBe(maxSingleEventOnWire - maxSingleEventNonHighOnWire);
    expect(nonHighAdmitted.length + highAdmitted.length).toBe(maxSingleEventOnWire);

    // 3) Transit collapses (`inTransit = 0`): Nightly 35K holds 24 (never 25-30), and another MTT's
    // high between-hands calls are still admitted synchronously (not locked out).
    ctl.abort(new Error('clear_parked'));
    clock += 200;
    expect(bulkhead.snapshot().inTransit).toBe(0);
    expect(bulkhead.snapshot().totalInFlight).toBe(24);
    const otherEventHigh = bulkhead.acquire('prime-time-free-buy', undefined, 'high');
    expect(otherEventHigh).not.toBeInstanceOf(Promise);
    bulkhead.release(otherEventHigh as EventDbPermit, 'ok');
    for (const p of [...nonHighAdmitted, ...highAdmitted]) bulkhead.release(p, 'ok');
    bulkhead.openForShutdown();
  });

  it('CA-P4-2: executePlayerMoves batch-prefetches distinct destination door chairs across multi-source rebalances in one high-priority read while keeping same-destination repeats fresh', async () => {
    vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);
    const tm = Object.create(TournamentManager.prototype) as any;
    tm.tournamentId = TOURNAMENT_ID;
    tm.running = true;
    tm.tournamentFinished = false;
    tm.eliminationMutationAllowed = () => true;
    tm.pendingTournamentSeatMoveOutcomes = new Map();
    tm.seatLandedAt = new Map();
    tm.tableEngines = new Map();
    Object.defineProperty(tm, 'committedSeatShow', {
      value: { moved: vi.fn() },
      configurable: true,
    });
    tm.finishGapBalancePark = vi.fn();
    tm.retainsTournamentBreakSource = () => false;
    tm.requestUrgentEliminationSweepAfter = vi.fn();
    tm.emitTournamentSeatMovedEvent = vi.fn();
    tm.balanceBoardEpoch = 1;
    tm.moveBatchSerial = 0;
    tm.seatMoveBatchesInFlight = 0;
    tm.boundaryPlanAwaitingPark = new Set();
    tm.tournamentSeatMoveSerialTail = Promise.resolve();
    tm.tournamentSeatMoveAuthorityRevision = 0;
    tm.tournamentMoveBoundaryOwner = 'move-owner';
    tm.claimTournamentMoveBoundary = vi.fn(async (move: any) => ({
      sourceMode: 'live_source',
      engine: {
        releaseTournamentMovePause: vi.fn(),
        executeTournamentMoveAtBoundary: async (_owner: string, fn: () => Promise<void>) => fn(),
      },
      tableId: move.fromTableId,
    }));
    tm.requestTournamentSeatMoveAtBoundary = vi.fn(async (input: any) => ({
      requestId: input.requestId,
      sourceSeatNumber: 1,
      destinationSeatNumber: input.destinationSeatNumber,
    }));

    const loadCalls: Array<{ ids: string[]; label: string; priority: string | undefined }> = [];
    tm.loadBalancerTables = vi.fn(async (ids: string[], label: string) => {
      loadCalls.push({ ids: [...ids], label, priority: getEventDbPriorityOverride() });
      return ids.map((tableId) => ({
        tableId,
        maxSeats: 9,
        playerCount: 6,
        players: [
          { userId: `${tableId}-p1`, seat: 1, stack: 1000 },
          { userId: `${tableId}-p2`, seat: 2, stack: 1000 },
        ],
      }));
    });

    // 4 moves across 4 distinct parked source tables: s1->d1, s2->d2, s3->d3, s4->d1 (repeat dest d1)
    const moves = [
      { playerId: 'u1', fromTableId: 's1', toTableId: 'd1', toSeat: 3, reason: 'balance' },
      { playerId: 'u2', fromTableId: 's2', toTableId: 'd2', toSeat: 4, reason: 'balance' },
      { playerId: 'u3', fromTableId: 's3', toTableId: 'd3', toSeat: 5, reason: 'balance' },
      { playerId: 'u4', fromTableId: 's4', toTableId: 'd1', toSeat: 6, reason: 'balance' },
    ];

    const movedCount = await tm.executePlayerMoves(moves);
    expect(movedCount).toBe(4);

    // 1 batch prefetch for [d1, d2, d3] + 1 fresh read for repeated destination d1 = 2 reads total
    // (previously 4 serial per-source reads while parked sources waited in tournament_move_pause).
    expect(loadCalls.length).toBe(2);
    expect(loadCalls[0]).toEqual({
      ids: ['d1', 'd2', 'd3'],
      label: 'moveChairAtTheDoor',
      priority: 'high',
    });
    expect(loadCalls[1]).toEqual({
      ids: ['d1'],
      label: 'moveChairAtTheDoor',
      priority: 'high',
    });
  });

  it('CA-P5-1: CashNextHandSpan.dominantStage and awaitNextHandRest stamp exact granular sub-stage onto currentHandCadence.top_phase instead of coarse dealing', async () => {
    vi.useFakeTimers();
    const t0 = 1_797_910_000_000;
    vi.setSystemTime(t0);
    try {
      const span = new CashNextHandSpan(TABLE_ID, 42, 'post_hand_hold', 1_000, 'tournament');
      span.enter('load_next_hand_inputs', null, 1_005);
      span.enter('deal_allocate', null, 1_310);
      span.enter('deal_retain_original', null, 1_620);
      span.enter('deal_retain_start', null, 1_900);
      span.enter('next_hand_rest', null, 2_640);

      const dominant = span.dominantStage(undefined, 3_100);
      expect(dominant).toEqual({ stage: 'deal_retain_start', ms: 740 });

      const e = makeTestEngine({ tournament: true });
      e.lastCompletionAtMs = t0 - 2_100;
      e.gapSawIdle = false;
      e.gapPhaseMs = { dealing: 1_640, load_next_hand_inputs: 305 };
      e.gapPhaseName = 'next_hand_rest';
      e.gapPhaseSinceMs = t0;
      e.nextHandNotBeforeMs = null;
      e.pendingPriorHandCadence = null;
      e.handPreparedUnderTheRest = true;
      e.currentHandCadence = { hold_ms: 4750, rest_ms: 1500 };
      e.cashBreachSpan = span;
      e.startRestBlindRead = vi.fn();
      e.restBlindRead = null;

      await e.awaitNextHandRest();
      expect(e.currentHandCadence.top_phase).toBe('deal_retain_start');
      expect(e.currentHandCadence.top_phase_ms).toBe(740);
    } finally {
      vi.useRealTimers();
    }
  });

  it('CA-P5-2: tournament fold & showdown holds (>=900ms) pre-warm load_seats at hold tail once settlement completes, invalidate on pause/stale, and skip pre-warm on clipped (<900ms) holds or still-running settlement', async () => {
    vi.useFakeTimers();
    const t0 = 1_797_910_000_000;
    vi.setSystemTime(t0);

    const seatRows = [
      {
        id: 'seat-1',
        table_id: TABLE_ID,
        seat_number: 1,
        user_id: 'u1',
        stack: 10000,
        status: 'active',
        is_sitting_out: false,
        is_away: false,
        left_at: null,
        joined_at: '2026-12-22T00:00:00Z',
        occupancy_id: 'occ-1',
        profile: { username: 'A', is_horse: false },
      },
      {
        id: 'seat-2',
        table_id: TABLE_ID,
        seat_number: 2,
        user_id: 'u2',
        stack: 10000,
        status: 'active',
        is_sitting_out: false,
        is_away: false,
        left_at: null,
        joined_at: '2026-12-22T00:00:00Z',
        occupancy_id: 'occ-2',
        profile: { username: 'B', is_horse: false },
      },
    ];
    let seatQueryCount = 0;
    const fromSpy = vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'table_seats') {
        seatQueryCount++;
        return {
          select: () => ({
            eq: () => ({
              is: () => ({
                order: () => Promise.resolve({ data: seatRows, error: null }),
              }),
            }),
          }),
        } as any;
      }
      throw new Error(`Unexpected table ${table}`);
    }) as any);

    const e = makeTestEngine({ tournament: true });
    e.running = true;
    e.lifecycleCanMutate = () => true;
    e.isNextHandPaused = () => false;
    e.terminalCloseoutPaused = false;
    e.dealingHaltLock = false;
    e.tournamentMovePauseOwners = new Set();
    e.postHandTasksPromise = null;
    e.refreshOperatorFloor = vi.fn(async () => {});
    e.refreshRakeConfig = vi.fn(async () => {});
    e.refreshDealingHalt = vi.fn(async () => {});

    // 1a) Clipped short hold (500 ms < 900 ms): must NOT pre-warm.
    const cancelShort = e.scheduleShowdownLoadSeatsPrewarm(500);
    await vi.advanceTimersByTimeAsync(600);
    cancelShort();
    expect(seatQueryCount).toBe(0);

    // 1b) Fold hold (1850 ms >= 900 ms) with settlement complete: pre-warms at 1850 - 650 = 1200 ms,
    // and readNextHandInputs() consumes it with zero extra table_seats round trip (2026-12-23 02:46Z fix).
    const cancelFold = e.scheduleShowdownLoadSeatsPrewarm(1850);
    await vi.advanceTimersByTimeAsync(1199);
    expect(seatQueryCount).toBe(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(seatQueryCount).toBe(1);
    cancelFold();
    expect(await e.readNextHandInputs()).toHaveLength(2);
    expect(seatQueryCount).toBe(1);

    // 2) Showdown hold (4750 ms) with settlement STILL in flight: must NOT pre-warm prematurely.
    e.postHandTasksPromise = new Promise(() => {});
    const cancelBusy = e.scheduleShowdownLoadSeatsPrewarm(4750);
    await vi.advanceTimersByTimeAsync(4750);
    cancelBusy();
    expect(seatQueryCount).toBe(1);

    // 3) Showdown hold (4750 ms) with settlement complete: pre-warms at 4750 - 650 = 4100 ms,
    // and readNextHandInputs() reuses that single call without firing a second table_seats read.
    e.postHandTasksPromise = null;
    const cancelShowdown = e.scheduleShowdownLoadSeatsPrewarm(4750);
    await vi.advanceTimersByTimeAsync(4099);
    expect(seatQueryCount).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(seatQueryCount).toBe(2);
    cancelShowdown();

    const loaded = await e.readNextHandInputs();
    expect(loaded).toHaveLength(2);
    expect(seatQueryCount).toBe(2);

    // 4) Stale pre-warm (> 1500 ms old) is discarded and readNextHandInputs() fetches fresh.
    const cancelStale = e.scheduleShowdownLoadSeatsPrewarm(4750);
    await vi.advanceTimersByTimeAsync(4150);
    cancelStale();
    expect(seatQueryCount).toBe(3);
    vi.setSystemTime(Date.now() + 2000);
    await e.readNextHandInputs();
    expect(seatQueryCount).toBe(4);
    expect(fromSpy).toHaveBeenCalled();
  });

  describe('Phase 4 hand-gap & background bulkhead hardening laws (CA-P4-1..CA-P4-5)', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('CA-P4-1: restores loopPhase="dealing" on seq1RestStopShortMs early exit and after beforeFirstDispatch awaitNextHandRest, and tracks granular deal_* phases', async () => {
      const fixedNow = 1_766_361_600_000;
      vi.useFakeTimers({ now: fixedNow });

      const e = makeTestEngine({ tournament: true });
      e.running = true;
      e.lastCompletionAtMs = fixedNow - 200;
      e.gapPhaseSinceMs = fixedNow - 200;
      e.gapPhaseName = 'dealing';
      e.gapPhaseMs = {};
      e.nextHandNotBeforeMs = fixedNow + 1_200;
      e.seq1RestStopShortMs = 450;

      // Early exit stops 450 ms short of nextHandNotBeforeMs (sleeps 750 ms) and MUST restore loopPhase = 'dealing'
      // so subsequent checkpoint/controller-start/seq-1 retention steps do not accrue into 'next_hand_rest'.
      const restPromise = e.awaitNextHandRest();
      await vi.advanceTimersByTimeAsync(750);
      await restPromise;

      expect(e.loopPhase).toBe('dealing');
      expect(e.gapPhaseName).toBe('dealing');
      expect(e.gapPhaseMs.next_hand_rest).toBe(750);

      // Simulate 300 ms spent in deal_retain_start during the remaining lead window: must accrue to deal_retain_start, NOT next_hand_rest.
      e.setLoopPhase('deal_retain_start');
      await vi.advanceTimersByTimeAsync(300);
      e.setLoopPhase('dealing');
      expect(e.gapPhaseMs.next_hand_rest).toBe(750);
      expect(e.gapPhaseMs.deal_retain_start).toBe(300);

      // Verify source contracts for granular deal_* loop phases and beforeFirstDispatch loopPhase restoration.
      const dealingSrc = readFileSync(
        resolve(REPO_ROOT, 'server/src/engine/ServerTableEngineDealing.ts'),
        'utf8'
      );
      for (const stage of [
        'deal_allocate',
        'deal_manifest',
        'deal_time_bank_reads',
        'deal_retain_original',
        'deal_retain_start',
      ]) {
        expect(dealingSrc).toMatch(new RegExp(`this\\.setLoopPhase(?:\\?\\.)?\\('${stage}'\\);`));
      }
      expect(dealingSrc).toMatch(
        /finishRestBeforeFirstDispatch\s*\?\s*async\s*\(\)\s*=>\s*\{\s*await this\.awaitNextHandRest\(\);\s*this\.setLoopPhase(?:\?\.)?\('dealing'\);/
      );
    });

    it('CA-P4-2: wraps Hand-for-Hand awaitPauseGate in runOriginalController with setLoopPhase("parked_for_pause") and excludes hand_for_hand from breach spans', async () => {
      const fixedNow = 1_766_361_600_000;
      vi.useFakeTimers({ now: fixedNow });

      const e = makeTestEngine({ tournament: true });
      e.running = true;
      e.handForHandPaused = true;
      e.pauseRequiresExplicitResume = false;
      e.holdBeforeNextHand = false;
      e.lastCompletionAtMs = fixedNow;
      e.gapPhaseSinceMs = fixedNow;
      e.gapPhaseName = 'dealing';
      e.gapSawIdle = false;
      e.cashBreachSpan = new CashNextHandSpan(TABLE_ID, 41, 'dealing', fixedNow, 'tournament');

      // Entering 'parked_for_pause' during Hand-for-Hand sets gapSawIdle = true and excludes 'hand_for_hand'
      // (even when restEnded was already stamped before runOriginalController's pause gate).
      e.setLoopPhase('parked_for_pause');
      await vi.advanceTimersByTimeAsync(4_500);
      e.handForHandPaused = false;
      e.setLoopPhase('dealing');

      expect(e.gapSawIdle).toBe(true);
      expect(e.loopPhase).toBe('dealing');
      expect(e.cashBreachSpan.excluded).toBe('hand_for_hand');

      const postRestSpan = new CashNextHandSpan(TABLE_ID, 42, 'deal', fixedNow, 'tournament');
      postRestSpan.restEnded = true;
      postRestSpan.exclude('hand_for_hand');
      expect(postRestSpan.excluded).toBe('hand_for_hand');

      const dealingSrc = readFileSync(
        resolve(REPO_ROOT, 'server/src/engine/ServerTableEngineDealing.ts'),
        'utf8'
      );
      expect(dealingSrc).toContain('this.cashBreachSpan.exclude(exclusion);');
      expect(dealingSrc).toMatch(
        /this\.setLoopPhase(?:\?\.)?\('parked_for_pause'\);\s*try\s*\{\s*await this\.awaitPauseGate\(\);\s*\}\s*finally\s*\{\s*this\.setLoopPhase(?:\?\.)?\('dealing'\);\s*\}/
      );
    });

    it('CA-P4-3: preserves BackgroundDatabaseBulkhead across inner root-bound opponent-memory/cache readers so dispatchCompletedHandObservation acquires real background permits', async () => {
      const fixedNow = 1_766_361_600_000;
      vi.useFakeTimers({ now: fixedNow });

      const { backgroundDatabaseBulkhead } =
        await import('../services/supabase/backgroundDatabaseBulkhead.js');
      const {
        bindToProcessRoot,
        bindToProcessRootPreservingBackgroundLane,
        currentTournamentIdOrNull,
        runWithTournamentDataAuthority,
      } = await import('../services/supabase/dataActorContext.js');
      const { flushPendingHandHistoryObservationsForTests, logHandHistory } =
        await import('../services/supabase/handHistory.js');
      const horseDecision = await import('../engine/horseDecision/index.js');
      const handProjection = await import('../services/supabase/handProjection.js');

      // 1) bindToProcessRoot still strips inherited background lanes, while bindToProcessRootPreservingBackgroundLane
      //    clears tournament authority AND keeps an explicit active background lane (and leaves decision-path callers outside).
      await runWithTournamentDataAuthority(
        {
          tournamentId: TOURNAMENT_ID,
          leaseGeneration: '44444444-4444-4444-8444-444444444444',
        },
        async () => {
          const outsideLaneProbe = bindToProcessRootPreservingBackgroundLane(() => ({
            tid: currentTournamentIdOrNull(),
          }));
          expect(outsideLaneProbe().tid).toBeNull();

          const strippedByPlainRoot = await runInBackgroundDbLane('test_bg_strip', async () =>
            bindToProcessRoot(async () => {
              const { currentBackgroundDbLaneSource } =
                await import('../services/supabase/backgroundDatabaseBulkhead.js');
              return currentBackgroundDbLaneSource();
            })()
          );
          expect(strippedByPlainRoot).toBeNull();

          const preservedByHelper = await runInBackgroundDbLane('test_bg_keep', async () =>
            bindToProcessRootPreservingBackgroundLane(async () => {
              const { currentBackgroundDbLaneSource } =
                await import('../services/supabase/backgroundDatabaseBulkhead.js');
              return {
                tid: currentTournamentIdOrNull(),
                source: currentBackgroundDbLaneSource(),
              };
            })()
          );
          expect(preservedByHelper).toEqual({ tid: null, source: 'test_bg_keep' });
        }
      );

      // 2) End-to-end proof on logHandHistory -> dispatchCompletedHandObservation:
      //    Spy on backgroundDatabaseBulkhead.acquire (calling through to the real bulkhead!) while routing
      //    the real bounded Supabase client over a stubbed global fetch.
      const beforeSnap = backgroundDatabaseBulkhead.snapshot();
      let peakBgInFlightDuringObservation = 0;
      let peakBgInFlightDuringExactRead = 0;
      let exactProfilesReadCalls = 0;
      const acquireSources: string[] = [];
      const originalAcquire = backgroundDatabaseBulkhead.acquire.bind(backgroundDatabaseBulkhead);
      const acquireSpy = vi
        .spyOn(backgroundDatabaseBulkhead, 'acquire')
        .mockImplementation((source, signal) => {
          acquireSources.push(source);
          return originalAcquire(source, signal);
        });

      const observedObservationHeaders: Array<{ actor: string | null; tid: string | null }> = [];
      const uniqueActorId = '99999999-8888-4777-8666-555555555544';
      const handUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee44';

      vi.spyOn(horseDecision, 'getLiveHorseDecisionWorker').mockReturnValue({
        observeCompletedHand: vi.fn().mockResolvedValue(undefined),
      } as any);
      vi.spyOn(handProjection, 'wakeHandProjection').mockResolvedValue({
        projected: 0,
        alreadyCompleted: 0,
        deferred: 0,
        failed: 0,
      });

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const headers = new Headers(
            init?.headers ?? (input instanceof Request ? input.headers : undefined)
          );
          if (
            url.includes('/rest/v1/horse_exploit_profiles') ||
            url.includes('/rest/v1/rpc/fn_horse_exact_profiles_read')
          ) {
            const currentBgInFlight = backgroundDatabaseBulkhead.snapshot().inFlight;
            peakBgInFlightDuringObservation = Math.max(
              peakBgInFlightDuringObservation,
              currentBgInFlight
            );
            if (url.includes('/rest/v1/rpc/fn_horse_exact_profiles_read')) {
              exactProfilesReadCalls += 1;
              peakBgInFlightDuringExactRead = Math.max(
                peakBgInFlightDuringExactRead,
                currentBgInFlight
              );
            }
            observedObservationHeaders.push({
              actor: headers.get('x-smarter-data-actor'),
              tid: headers.get('x-smarter-tournament-id'),
            });
            return new Response(JSON.stringify([]), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url.includes('/rest/v1/rpc/fn_ca_commit_hand_settlement')) {
            return new Response(
              JSON.stringify({
                success: true,
                atomic_hand_commit: true,
                history_id: handUuid,
              }),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }
            );
          }
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        })
      );

      await runWithTournamentDataAuthority(
        {
          tournamentId: TOURNAMENT_ID,
          leaseGeneration: '44444444-4444-4444-8444-444444444444',
        },
        async () => {
          await logHandHistory({
            handId: handUuid,
            tableId: TABLE_ID,
            handNumber: 77_000_044,
            gameVariant: 'nlh',
            smallBlind: 50,
            bigBlind: 100,
            potSize: 200,
            rakeAmount: 0,
            communityCards: [],
            publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
            players: [
              { userId: uniqueActorId, username: 'Hero', seat: 1, stack: 5000, cards: [] },
              {
                userId: '12121212-3434-4567-8901-234567890123',
                username: 'Villain',
                seat: 2,
                stack: 5000,
                cards: [],
              },
            ],
            roster: [
              { userId: uniqueActorId, isHorse: false },
              { userId: '12121212-3434-4567-8901-234567890123', isHorse: true },
            ],
            actions: [{ seat: 1, userId: uniqueActorId, action: 'fold', stage: 'preflop' }],
            winners: [{ userId: '12121212-3434-4567-8901-234567890123', amount: 200 }],
            atomicCommit: {
              stacks: [],
            } as any,
          });
        }
      );

      await flushPendingHandHistoryObservationsForTests();

      const afterSnap = backgroundDatabaseBulkhead.snapshot();
      expect(acquireSpy).toHaveBeenCalled();
      expect(acquireSources).toContain('horse_completed_hand_observation');
      expect(peakBgInFlightDuringObservation).toBeGreaterThan(0);
      expect(exactProfilesReadCalls).toBeGreaterThan(0);
      expect(peakBgInFlightDuringExactRead).toBeGreaterThan(0);
      expect(afterSnap.admittedTotal).toBeGreaterThan(beforeSnap.admittedTotal);
      expect(observedObservationHeaders.length).toBeGreaterThan(0);
      for (const h of observedObservationHeaders) {
        expect(h.actor).toBe('service');
        expect(h.tid).toBeNull();
      }
    });

    it('CA-P4-4: anchors awaitHandCompletionDisplay pre-warm to remainingHoldMs, guards fresh preparedHandNumberValue against duplicate allocation, and pre-warms hand number + F06 state', async () => {
      const fixedNow = 1_766_361_600_000;
      vi.useFakeTimers({ now: fixedNow });

      let seatLoads = 0;
      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        if (table === 'table_seats') {
          seatLoads++;
          return {
            select: () => ({
              eq: () => ({
                is: () => ({
                  order: () => Promise.resolve({ data: [], error: null }),
                }),
              }),
            }),
          } as any;
        }
        throw new Error(`Unexpected table ${table}`);
      }) as any);

      const e = makeTestEngine({ tournament: true });
      e.running = true;
      e.lifecycleCanMutate = () => true;
      e.isNextHandPaused = () => false;
      e.isHandForHandReleaseBlocked = () => false;
      e.terminalCloseoutPaused = false;
      e.dealingHaltLock = false;
      e.tournamentMovePauseOwners = new Set();
      e.postHandTasksPromise = null;
      e.f06CurrentPermit = null;
      e.refreshOperatorFloor = vi.fn(async () => {});

      let allocCalls = 0;
      e.allocateGlobalHandNumber = vi.fn(async () => {
        allocCalls++;
        return 88_000_000 + allocCalls;
      });
      let f06StatePrefetches = 0;
      e.f06HandStatePrefetch = vi.fn(async () => {
        f06StatePrefetches++;
      });

      // Hand ended 1,500 ms before entering awaitHandCompletionDisplay(4,000):
      // remainingHoldMs = 2,500 ms (>= 2,000 ms), so pre-warm MUST fire at 2,500 - 650 = 1,850 ms
      // BEFORE sleepUntil(holdDeadlineMs) cancels it at 2,500 ms! (With the old targetHoldMs=4,000 bug,
      // pre-warm scheduled for 3,350 ms and was cancelled at 2,500 ms with 0 pre-warms!)
      e.lastAcceptedHandEndedAtMs = fixedNow - 1_500;
      const displayPromise = e.awaitHandCompletionDisplay(4_000);
      await vi.advanceTimersByTimeAsync(1_851);
      expect(seatLoads).toBe(1);
      expect(allocCalls).toBe(1);
      expect(f06StatePrefetches).toBe(1);

      await vi.advanceTimersByTimeAsync(700);
      await displayPromise;

      // Settle the prepared hand number into preparedHandNumberValue, then verify ensurePreparedHandNumber()
      // does NOT overwrite a fresh current preparedHandNumberValue with a duplicate allocation RPC.
      await e.settlePreparedHandNumber();
      expect(e.preparedHandNumberValue?.n).toBe(88_000_001);
      e.ensurePreparedHandNumber();
      expect(allocCalls).toBe(1);
      expect(e.preparedHandNumber).toBeNull();
      expect(e.takePreparedHandNumber()).toBe(88_000_001);
    });

    it('CA-P4-5: clears lastLiveBoardPrefetch on <=1-table/abort branches, marks postExpansion as a door read, prefetches fallback roster on <2-engine tournaments, and exposes effective bulkhead wire ceilings', async () => {
      const fixedNow = 1_766_361_600_000;
      vi.useFakeTimers({ now: fixedNow });

      // 1) DOOR_READ_LABELS includes postExpansion on both TournamentManagerBase and TournamentManager.
      expect((TournamentManagerBase as any).DOOR_READ_LABELS.has('postExpansion')).toBe(true);
      expect((TournamentManager as any).DOOR_READ_LABELS.has('postExpansion')).toBe(true);

      // 2) <2-engine tournament fallback in liveTournamentTableIdsWithPlayers still prefetches tournament_players roster
      //    when prefetchRosterOnNextBoardRead = true, and <=1-table branches clear lastLiveBoardPrefetch.
      const tm = Object.create(TournamentManager.prototype) as any;
      tm.tournamentId = TOURNAMENT_ID;
      tm.tableEngines = new Map(); // 0 local engines (e.g. two 1-player tables awaiting consolidation)
      tm.useBalancerBoardRpc = false;
      tm.prefetchRosterOnNextBoardRead = true;
      tm.balanceBoardEpoch = 7;
      tm.captureLifecycleToken = () => 'tok-1';
      tm.lifecycleIsCurrent = () => true;
      tm.eliminationMutationAllowed = () => true;
      tm.releaseGapFencesNotIn = vi.fn();
      tm.isFinalTable = false;
      tm.durableTournamentBreaks = new Map();
      tm.pendingFinalTableAnnouncement = null;
      tm.continueFinalTableAnnouncement = vi.fn(async () => {});

      const queriedTables: string[] = [];
      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        queriedTables.push(table);
        const rows =
          table === 'tables'
            ? [{ id: TABLE_ID, max_players: 9 }]
            : table === 'table_seats'
              ? [{ id: 's1', table_id: TABLE_ID, user_id: 'u1', stack: 5000, seat_number: 1 }]
              : [{ id: 'tp1', table_id: TABLE_ID, seat_number: 1 }];
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          is: () => chain,
          gt: () => chain,
          order: () => chain,
          limit: () => Promise.resolve({ data: rows, error: null }),
        };
        return chain;
      }) as any);

      const ids = await tm.liveTournamentTableIdsWithPlayers(false);
      expect(ids).toEqual([TABLE_ID]);
      expect(queriedTables).toContain('tournament_players');
      expect(tm.lastLiveBoardPrefetch?.roster).toBeDefined();

      // Now run prepareFreshTableBalance() when only 1 live table remains: must clear lastLiveBoardPrefetch!
      tm.isFinalTable = true;
      tm.prefetchRosterOnNextBoardRead = true;
      await tm.prepareFreshTableBalance();
      expect(tm.lastLiveBoardPrefetch).toBeNull();

      // 3) EventDatabaseBulkhead.snapshot() exposes maxAllEventsNonHighOnTheWire, effectiveAllEventsOnTheWireCeiling,
      //    and effectivePerEventOnTheWireCeiling while keeping maxAllEventsOnTheWire backward-compatible.
      let nowMs = 1_000;
      const bulkhead = new EventDatabaseBulkhead({
        maxPerEvent: 16,
        minPerEvent: 6,
        maxAllEvents: 24,
        maxAllEventsNonHigh: 16,
        transitHeadroom: 3,
        now: () => nowMs,
      });

      const coldSnap = bulkhead.snapshot();
      expect(coldSnap.transitFloorMs).toBeNull();
      expect(coldSnap.maxAllEventsOnTheWire).toBe(72);
      expect(coldSnap.maxAllEventsNonHighOnTheWire).toBe(48);
      expect(coldSnap.effectiveAllEventsOnTheWireCeiling).toBe(24);
      expect(coldSnap.effectivePerEventOnTheWireCeiling).toBe(16);

      for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES; i++) {
        const p = bulkhead.acquire(TOURNAMENT_ID, undefined, 'high') as EventDbPermit;
        nowMs += 90;
        bulkhead.release(p, 'ok');
      }

      const warmSnap = bulkhead.snapshot();
      expect(warmSnap.transitFloorMs).toBe(81);
      expect(warmSnap.maxAllEventsOnTheWire).toBe(72);
      expect(warmSnap.maxAllEventsNonHighOnTheWire).toBe(36);
      expect(warmSnap.effectiveAllEventsOnTheWireCeiling).toBe(72);
      expect(warmSnap.effectivePerEventOnTheWireCeiling).toBe(24);
    });
  });
});
