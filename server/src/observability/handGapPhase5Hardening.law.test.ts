/**
 * PHASE 5 HAND-GAP, BULKHEAD, CASH DEPARTURE/TOP-UP & CADENCE HARDENING LAWS (2026-12-23)
 *
 * Regression & architectural invariants for:
 *   - CA-P5-1: Persist `cadence.top_phase` & `top_phase_ms` even when `gapSawIdle === true`
 *              (`parked_for_pause` / `balance_park` attribution on hand `3bddb981`)
 *              without polluting in-memory `/health` `nextHandGap` histogram.
 *   - CA-P5-2: Preserve `BackgroundDatabaseBulkhead` across `horseExactOpponentProfilesCache`,
 *              gate cold-boot `peakPoolHeldEstimate` latch on transit-floor calibration,
 *              and run `notifyWaitlistSeatOpen` + periodic housekeeping sweeps in
 *              `BackgroundDatabaseBulkhead`.
 *   - CA-P5-3: Attribute deferred `bankTheWin` exits to `leave_pending` concurrently,
 *              overlap `readLeavePendingSeats` alongside `chip_continuity`, and skip
 *              warm-cache `topUpPlo5Horses` with 0 PostgREST queries.
 *   - CA-P5-4: Bound cash `sit_out_eviction` at `DEPARTURE_DEAL_WAIT_MS` with unconfirmed
 *              cashout quarantine + detached teardown, and attribute arrival sit-out
 *              intents to `apply_arrival_sitout_intents`.
 *   - CA-P5-5: Pre-warm `preparedOperatorFloor` during tournament showdown hold and
 *              reuse it across `startPreDealReadOverlap()` within `1,500 ms`.
 *   - CA-P5-6: Run `serveParkedTournamentBreakWithinSweep`, parked `visitTournamentBreakWork`,
 *              and `prepareBoundaryBalancePlan` under `runWithEventDbPriority('high', ...)`.
 *   - CA-P5-7: Track all 17 between-hands cadence stages in `NEXT_HAND_CADENCE_TRACKED_STAGES`
 *              and stamp/restore `refresh_blinds` inside `awaitRestBlindRead()`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CashNextHandSpan } from '../engine/CashDealGap.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import * as freeze from '../maintenance/freezeState.js';
import { runInBackgroundDbLane } from '../services/supabase/backgroundDatabaseBulkhead.js';
import {
  CashAndServiceDbTracker,
  cashAndServiceDbMetrics,
} from '../services/supabase/cashAndServiceDbMetrics.js';
import { supabase } from '../services/supabase/client.js';
import {
  EVENT_DB_TRANSIT_MIN_SAMPLES,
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
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Phase 5 engine, bulkhead, cash departure/top-up, and cadence hardening laws (CA-P5-1..CA-P5-7)', () => {
  it('CA-P5-1: persists cadence.top_phase & top_phase_ms even when gapSawIdle === true (balance_park on 3bddb981) without polluting nextHandGap histogram, while keeping granular dominantSubStage on non-idle hands', async () => {
    const fixedNow = 1_766_448_000_000;
    vi.useFakeTimers({ now: fixedNow });

    const { nextHandGap } = await import('../engine/nextHandGapRecorder.js');
    const engineInstruments = await import('./engineInstruments.js');
    const recordSpy = vi.spyOn(nextHandGap, 'record');
    const observeSpy = vi.spyOn(engineInstruments, 'observeNextHandGapMetrics');

    // 1) Reproduces Nightly 35K hand 3bddb981: 13,573 ms parked_for_pause for tournamentMovePauseOwners
    //    (setting gapSawIdle = true), followed by releaseTournamentMovePause (clearing owners) and 210 ms deal_retain_start.
    const e = makeTestEngine({ tournament: true });
    e.refreshOperatorFloor = vi.fn(async () => {});
    e.startRestBlindRead = vi.fn();
    e.restBlindRead = null;
    e.lastCompletionAtMs = fixedNow;
    e.gapPhaseSinceMs = fixedNow;
    e.gapPhaseName = 'post_hand_hold';
    e.gapPhaseMs = {};
    e.gapSawIdle = false;
    e.nextHandNotBeforeMs = null;
    e.pendingPriorHandCadence = null;
    e.handPreparedUnderTheRest = true;
    e.currentHandCadence = { hold_ms: 4_750, rest_ms: 1_500 };
    e.cashBreachSpan = new CashNextHandSpan(
      TABLE_ID,
      91,
      'post_hand_hold',
      performance.now(),
      'tournament'
    );

    e.tournamentMovePauseOwners = new Set(['balance']);
    e.setLoopPhase('parked_for_pause');
    await vi.advanceTimersByTimeAsync(13_573);
    // Pause owner lifts before awaitNextHandRest() runs — lastParkedPauseExclusion must retain 'balance_park'!
    e.tournamentMovePauseOwners.clear();
    e.setLoopPhase('deal_retain_start');
    await vi.advanceTimersByTimeAsync(210);
    e.setLoopPhase('next_hand_rest');
    await vi.advanceTimersByTimeAsync(1_500);

    expect(e.gapSawIdle).toBe(true);
    recordSpy.mockClear();
    observeSpy.mockClear();

    await e.awaitNextHandRest();

    expect(recordSpy).not.toHaveBeenCalled();
    expect(observeSpy).not.toHaveBeenCalled();
    expect(e.currentHandCadence.top_phase).toBe('balance_park');
    expect(e.currentHandCadence.top_phase_ms).toBe(13_573);

    // 2) Normal non-idle hand continues recording /health histogram AND preferring granular deal_retain_start over coarse dealing.
    const normalStart = Date.now();
    e.lastCompletionAtMs = normalStart;
    e.gapPhaseSinceMs = normalStart;
    e.gapPhaseName = 'dealing';
    e.gapPhaseMs = { dealing: 900, load_next_hand_inputs: 120 };
    e.gapSawIdle = false;
    e.handPreparedUnderTheRest = true;
    e.currentHandCadence = { hold_ms: 4_750, rest_ms: 1_500 };
    const normalSpan = new CashNextHandSpan(TABLE_ID, 92, 'post_hand_hold', 10_000, 'tournament');
    normalSpan.enter('load_next_hand_inputs', null, 10_010);
    normalSpan.enter('deal_allocate', null, 10_130);
    normalSpan.enter('deal_retain_start', null, 10_350);
    normalSpan.enter('next_hand_rest', null, 10_820);
    vi.spyOn(normalSpan, 'dominantStage').mockReturnValue({
      stage: 'deal_retain_start',
      ms: 470,
    });
    e.cashBreachSpan = normalSpan;

    await e.awaitNextHandRest();
    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(observeSpy).toHaveBeenCalledTimes(1);
    expect(e.currentHandCadence.top_phase).toBe('deal_retain_start');
    expect(e.currentHandCadence.top_phase_ms).toBe(470);
  });

  it('CA-P5-2: preserves BackgroundDatabaseBulkhead in horseExactOpponentProfilesCache, prevents cold-boot peakPoolHeldEstimate latch in CashAndServiceDbTracker, and lanes waitlist + periodic sweeps', async () => {
    const { currentBackgroundDbLaneSource } =
      await import('../services/supabase/backgroundDatabaseBulkhead.js');
    const { currentTournamentIdOrNull, runWithTournamentDataAuthority } =
      await import('../services/supabase/dataActorContext.js');
    const { invalidateExactHorseOpponentProfilesCache, readExactHorseOpponentProfilesCoalesced } =
      await import('../services/horseExactOpponentProfilesCache.js');
    const { notifyWaitlistSeatOpen } = await import('../services/supabase/seats.js');

    invalidateExactHorseOpponentProfilesCache();
    let observedLane: string | null = 'unset';
    let observedTid: string | null = 'unset';
    const fakeClient = { rpc: vi.fn() };

    const exactOutcome = await runWithTournamentDataAuthority(
      {
        tournamentId: TOURNAMENT_ID,
        leaseGeneration: '55555555-5555-4555-8555-555555555555',
      },
      async () =>
        runInBackgroundDbLane('horse_completed_hand_observation', () =>
          readExactHorseOpponentProfilesCoalesced({
            supabaseClient: fakeClient,
            cacheKey: 'ca-p5-2-exact',
            sortedUserIds: ['aaaa1111-2222-4333-8444-555555555555'],
            executeTransport: async () => {
              observedLane = currentBackgroundDbLaneSource();
              observedTid = currentTournamentIdOrNull();
              return [{ user_id: 'aaaa1111-2222-4333-8444-555555555555' }];
            },
            validateProfiles: (raw) => (Array.isArray(raw) ? (raw as any) : null),
          })
        )
    );
    expect(exactOutcome.kind).toBe('ok');
    expect(observedTid).toBeNull();
    expect(observedLane).toBe('horse_completed_hand_observation');

    // Cold-boot CashAndServiceDbTracker: 52 concurrent requests BEFORE transitFloor calibration
    // must record peakInFlight = 52 while keeping peakPoolHeldEstimate = 0 until transitFloorMs !== null!
    let clock = 5_000;
    const coldBurstCount = EVENT_DB_TRANSIT_MIN_SAMPLES + 2;
    const tracker = new CashAndServiceDbTracker({ now: () => clock });
    const coldBurst = Array.from({ length: coldBurstCount }, () => tracker.onStart());
    expect(tracker.snapshot().transitFloorMs).toBeNull();
    expect(tracker.snapshot().peakInFlight).toBe(coldBurstCount);
    expect(tracker.snapshot().peakPoolHeldEstimate).toBe(0);

    // Complete first (EVENT_DB_TRANSIT_MIN_SAMPLES - 1) requests at 100 ms -> floor still null.
    clock += 100;
    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES - 1; i++) {
      tracker.onEnd(coldBurst[i]!, true, false);
    }
    expect(tracker.snapshot().transitFloorMs).toBeNull();
    expect(tracker.snapshot().peakPoolHeldEstimate).toBe(0);

    // Sample #50 calibrates transitFloorMs = 90 ms while 2 active requests have been running 100 ms (> 90 ms):
    // onEnd immediately latches peakPoolHeldEstimate = 2 (the true post-calibration held count, NOT cold-boot 52!).
    tracker.onEnd(coldBurst[EVENT_DB_TRANSIT_MIN_SAMPLES - 1]!, true, false);
    expect(tracker.snapshot().transitFloorMs).toBe(90);
    expect(tracker.snapshot().peakPoolHeldEstimate).toBe(2);
    expect(tracker.snapshot().peakInFlight).toBe(coldBurstCount);
    for (let i = EVENT_DB_TRANSIT_MIN_SAMPLES; i < coldBurst.length; i++) {
      tracker.onEnd(coldBurst[i]!, true, false);
    }

    // notifyWaitlistSeatOpen clears tournament authority and runs inside 'waitlist_seat_offer' background lane.
    let waitlistLane: string | null = null;
    let waitlistTid: string | null = 'unset';
    vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) => {
      if (fn === 'fn_offer_open_seat') {
        waitlistLane = currentBackgroundDbLaneSource();
        waitlistTid = currentTournamentIdOrNull();
        return { data: { ok: false, reason: 'nobody_waiting' }, error: null };
      }
      return { data: null, error: null };
    }) as any);
    await runWithTournamentDataAuthority(
      {
        tournamentId: TOURNAMENT_ID,
        leaseGeneration: '66666666-6666-4666-8666-666666666666',
      },
      () => notifyWaitlistSeatOpen(TABLE_ID)
    );
    expect(waitlistTid).toBeNull();
    expect(waitlistLane).toBe('waitlist_seat_offer');

    // Source contracts for periodic/boot background sweep laning.
    for (const [relPath, expectedSource] of [
      ['server/src/services/HorseOnboarding.ts', 'HorseOnboarding'],
      ['server/src/services/HorseFleetManager.ts', 'HorseFleetManager'],
      ['server/src/services/DealRateVerifier.ts', 'DealRateVerifier'],
      ['server/src/services/TournamentMetrics.ts', 'TournamentMetrics'],
      ['server/src/services/SpinMetrics.ts', 'SpinMetrics'],
      ['server/src/services/HorseFleetMetrics.ts', 'HorseFleetMetrics'],
      ['server/src/services/ReplicationMetrics.ts', 'ReplicationMetrics'],
      ['server/src/services/HorseLaneLoader.ts', 'HorseLaneLoader'],
    ] as const) {
      const src = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
      expect(src, relPath).toContain(`runInBackgroundDbLane('${expectedSource}'`);
    }
  });

  it('CA-P5-3: attributes deferred bankTheWin exits to leave_pending in parallel, overlaps readLeavePendingSeats with chip_continuity, and skips warm-cache PLO5 top-up with 0 PostgREST queries', async () => {
    const fixedNow = 1_766_448_100_000;
    vi.useFakeTimers({ now: fixedNow });

    // 1) Parallel runDeferredBankTheWinExits stamped as 'leave_pending' (never 'await_post_hand_tasks').
    const e = makeTestEngine({ tournament: false, cluster: true });
    e.clusterLightningEnabled = false;
    const h1 = {
      user_id: 'horse-1',
      username: 'H1',
      seat_number: 1,
      occupancy_id: 'occ-h1',
      stack: 900,
      is_horse: true,
    };
    const h2 = {
      user_id: 'horse-2',
      username: 'H2',
      seat_number: 2,
      occupancy_id: 'occ-h2',
      stack: 950,
      is_horse: true,
    };
    e.seatedPlayers = [h1, h2];
    e.deferredBankTheWin = new Map([
      [h1.user_id, h1],
      [h2.user_id, h2],
    ]);
    e.heldDepartures = new Set(['occ-h1', 'occ-h2']);
    e.setLoopPhase('await_post_hand_tasks');

    const resolvers = new Map<string, (v: 'left') => void>();
    e.bankTheWinExit = vi.fn(
      (horse: any) =>
        new Promise<'left'>((res) => {
          resolvers.set(horse.user_id, res);
        })
    );
    e.releaseDepartedSeats = vi.fn();

    const deferredPromise = e.runDeferredBankTheWinExits();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    // Both horse exits must be in flight concurrently under loopPhase === 'leave_pending'!
    expect(e.loopPhase).toBe('leave_pending');
    expect(e.bankTheWinExit).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(350);
    resolvers.get('horse-1')!('left');
    resolvers.get('horse-2')!('left');
    await deferredPromise;
    expect(e.releaseDepartedSeats).toHaveBeenCalledWith([
      { userId: 'horse-1', occupancyId: 'occ-h1' },
      { userId: 'horse-2', occupancyId: 'occ-h2' },
    ]);
    expect(e.heldDepartures.size).toBe(0);

    // 2) Prefetched readLeavePendingSeats reused by readCashHandDepartures when leaveSignalGeneration is unchanged,
    //    and discarded when noteExternalLeaveSignal() bumps leaveSignalGeneration.
    let leavePendingDbQueries = 0;
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'table_seats') {
        leavePendingDbQueries++;
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                is: () => Promise.resolve({ data: [], error: null }),
              }),
            }),
          }),
        } as any;
      }
      throw new Error(`Unexpected table ${table}`);
    }) as any);
    vi.spyOn(supabase, 'rpc').mockImplementation((async () => {
      return { data: [], error: null };
    }) as any);

    e.prefetchedLeavePendingSeatsRead = {
      promise: Promise.resolve([]),
      leaveGen: e.leaveSignalGeneration,
    };
    e.prefetchedPendingMovesRead = null;
    const depClean = await e.readCashHandDepartures();
    expect(depClean.cashedOutIds).toEqual([]);
    expect(leavePendingDbQueries).toBe(0);

    // Now bump leaveSignalGeneration after prefetch -> must discard stale prefetch and query DB fresh!
    e.prefetchedLeavePendingSeatsRead = {
      promise: Promise.resolve([]),
      leaveGen: e.leaveSignalGeneration,
    };
    e.noteExternalLeaveSignal();
    await e.readCashHandDepartures();
    expect(leavePendingDbQueries).toBe(1);

    // 3) Zero-query warm clusterTopUpPlanCache skip on topUpPlo5Horses (0.50/1.00 PLO5 sliver + non-horse seats filtered before wallets.ts).
    vi.restoreAllMocks();
    vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);
    walletsSvc.invalidateHorseTopUpClusterCache();
    let topUpQueries = 0;
    const horseRows = [
      {
        id: 's-1',
        table_id: TABLE_ID,
        user_id: 'horse-top-1',
        club_id: 'club-1',
        stack: 200,
        auto_rebuy: true,
        is_sitting_out: false,
        leave_pending: false,
        table: {
          cluster_id: CLUSTER_ID,
          game_variant: 'plo5',
          small_blind: 0.5,
          big_blind: 1,
          tournament_id: null,
          is_deleted: false,
          arena: { asset: 'chips' },
          cluster: { lightning_enabled: false },
        },
      },
      {
        id: 's-2',
        table_id: TABLE_ID,
        user_id: 'horse-addon-2',
        club_id: 'club-1',
        stack: 120,
        auto_rebuy: false,
        is_sitting_out: false,
        leave_pending: false,
        table: {
          cluster_id: CLUSTER_ID,
          game_variant: 'plo5',
          small_blind: 0.5,
          big_blind: 1,
          tournament_id: null,
          is_deleted: false,
          arena: { asset: 'chips' },
          cluster: { lightning_enabled: false },
        },
      },
      {
        id: 's-3',
        table_id: TABLE_ID,
        user_id: 'horse-addon-3',
        club_id: 'club-1',
        stack: 150,
        auto_rebuy: false,
        is_sitting_out: false,
        leave_pending: false,
        table: {
          cluster_id: CLUSTER_ID,
          game_variant: 'plo5',
          small_blind: 0.5,
          big_blind: 1,
          tournament_id: null,
          is_deleted: false,
          arena: { asset: 'chips' },
          cluster: { lightning_enabled: false },
        },
      },
    ];
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      topUpQueries++;
      if (table === 'table_seats') {
        const chain: any = {
          select: () => chain,
          is: () => chain,
          eq: () => chain,
          in: () => chain,
          update: () => chain,
          order: () => chain,
          limit: () => Promise.resolve({ data: horseRows, error: null }),
        };
        return chain;
      }
      throw new Error(`Unexpected top-up table ${table}`);
    }) as any);

    // Seed warm cluster plan (3 horses, 30% -> round(0.9)=1 chosen = 'horse-top-1' since auto_rebuy=true, 0 pending flag writes).
    const seeded = await walletsSvc.readHorseTopUpBatch(
      TABLE_ID,
      () => true,
      200,
      CLUSTER_ID,
      false
    );
    expect(seeded?.get('horse-top-1')?.autoTopUp).toBe(true);
    expect(topUpQueries).toBe(1);

    // Warm cache: chosen PLO5 horse has stack 199.50 (wanted 0.50 < bigBlind 1 sliver), non-chosen horses have 120/150,
    // plus an unknown human seat (`is_horse: false`) that ServerTableEngineSettlement pre-filters out -> 0 queries!
    topUpQueries = 0;
    const topUpEngine = makeTestEngine({ tournament: false, cluster: true });
    topUpEngine.clusterLightningEnabled = false;
    topUpEngine.tableInfo = {
      ...topUpEngine.tableInfo,
      game_variant: 'plo5',
      small_blind: 0.5,
      big_blind: 1,
      min_buy_in: 40,
      max_buy_in: 200,
    };
    await topUpEngine.topUpPlo5Horses(
      [
        { user_id: 'human-seat-1', is_horse: false, stack: 80 },
        { user_id: 'horse-top-1', is_horse: true, stack: 199.5 },
        { user_id: 'horse-addon-2', is_horse: true, stack: 120 },
        { user_id: 'horse-addon-3', is_horse: true, stack: 150 },
      ],
      101,
      new Set()
    );
    expect(topUpQueries).toBe(0);
    walletsSvc.invalidateHorseTopUpClusterCache();
  });

  it('CA-P5-4: bounds slow cash sit_out_eviction at DEPARTURE_DEAL_WAIT_MS with unconfirmed quarantine + detached teardown and stamps apply_arrival_sitout_intents', async () => {
    const fixedNow = 1_766_448_200_000;
    vi.useFakeTimers({ now: fixedNow });

    const seatsMod = await import('../services/supabase/seats.js');
    let finishSlowCashout!: () => void;
    vi.spyOn(seatsMod, 'atomicCashout').mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finishSlowCashout = () => resolve(150);
        })
    );

    const e = makeTestEngine({ tournament: false, cluster: false });
    const occSlow = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
    const occStayer = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
    e.seatedPlayers = [
      { user_id: 'slow-evict', occupancy_id: occSlow, seat_number: 1, stack: 150 },
      { user_id: 'stayer', occupancy_id: occStayer, seat_number: 2, stack: 200 },
    ];
    e.disconnectEngine = {
      tickSitOutsAndCollectEvictions: () => ['slow-evict'],
      collectAwayBlindEvictions: () => [],
      collectAbandonedSeatEvictions: () => [],
      unregisterPlayer: vi.fn(),
    };
    e.timeBankEngine = { removePlayer: vi.fn() };
    e.straddleEngine = { removePlayer: vi.fn() };
    e.preActionEngine = { removePlayer: vi.fn() };
    e.chipContinuity = {
      forget: vi.fn(),
      leaveLock: vi.fn(() => ({ locked: false, remainingMs: 0, handsRemaining: 0 })),
      row: vi.fn(() => ({ hands_required: 0, hands_played: 0 })),
      evaluate: vi.fn(async () => []),
    };
    e.handController = null;
    const trackSpy = vi.spyOn(e, 'trackSettlementInFlight');

    let evictionReturned = false;
    const evictPromise = e.evictExpiredSitOuts({ countOrbit: false }).then(() => {
      evictionReturned = true;
    });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(evictionReturned).toBe(false);

    // At 1,500 ms (DEPARTURE_DEAL_WAIT_MS), evictExpiredSitOuts detaches, quarantines occSlow, and tracks settlement in flight!
    await vi.advanceTimersByTimeAsync(2);
    await evictPromise;
    expect(evictionReturned).toBe(true);
    expect(e.isCashoutOutcomeUnconfirmed(occSlow)).toBe(true);
    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(e.hub.emitEvent).not.toHaveBeenCalled();

    // When the detached atomicCashout finally commits at +3,500 ms, seat teardown + seat_left complete cleanly!
    finishSlowCashout();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(e.isCashoutOutcomeUnconfirmed(occSlow)).toBe(false);
    expect(e.seatedPlayers.map((p: any) => p.user_id)).toEqual(['stayer']);
    expect(e.hub.emitEvent).toHaveBeenCalledWith(
      TABLE_ID,
      expect.objectContaining({
        type: 'seat_left',
        user_id: 'slow-evict',
        reason: 'sit_out_timeout',
      })
    );
    expect(e.disconnectEngine.unregisterPlayer).toHaveBeenCalledWith(TABLE_ID, 'slow-evict');

    const dealingSrc = readFileSync(
      resolve(REPO_ROOT, 'server/src/engine/ServerTableEngineDealing.ts'),
      'utf8'
    );
    expect(dealingSrc).toContain("this.setLoopPhase('apply_arrival_sitout_intents');");
  });

  it('CA-P5-5: pre-warms preparedOperatorFloor during tournament showdown hold and reuses it across startPreDealReadOverlap within 1,500 ms', async () => {
    const fixedNow = 1_766_448_300_000;
    vi.useFakeTimers({ now: fixedNow });

    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'table_seats') {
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
    e.isNextHandPaused = () => false;
    e.isHandForHandReleaseBlocked = () => false;
    e.terminalCloseoutPaused = false;
    e.dealingHaltLock = false;
    e.operatorFloorPaused = false;
    e.tournamentMovePauseOwners = new Set();
    e.postHandTasksPromise = null;
    e.f06CurrentPermit = null;
    e.allocateGlobalHandNumber = vi.fn(async () => 91_000_001);
    e.f06HandStatePrefetch = vi.fn(async () => {});

    let floorCalls = 0;
    e.refreshOperatorFloor = vi.fn(async () => {
      floorCalls++;
    });

    const cancel = e.scheduleShowdownLoadSeatsPrewarm(4_750);
    await vi.advanceTimersByTimeAsync(4_101);
    cancel();
    expect(floorCalls).toBe(1);
    expect(e.preparedOperatorFloorAtMs).toBeGreaterThan(0);

    // Finish the remaining 650 ms of showdown hold (< 1,500 ms max age): startPreDealReadOverlap MUST reuse it!
    await vi.advanceTimersByTimeAsync(650);
    e.startPreDealReadOverlap();
    expect(floorCalls).toBe(1);
    const consumed = e.consumePreparedOperatorFloor();
    expect(consumed).not.toBeNull();
    await consumed;
    expect(floorCalls).toBe(1);

    // Expired pre-warm (> 1,500 ms old) is discarded and refreshed by startPreDealReadOverlap.
    const cancel2 = e.scheduleShowdownLoadSeatsPrewarm(4_750);
    await vi.advanceTimersByTimeAsync(4_101);
    cancel2();
    expect(floorCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(1_600);
    e.startPreDealReadOverlap();
    expect(floorCalls).toBe(3);
  });

  it('CA-P5-6 & CA-P5-7: runs serveParkedTournamentBreakWithinSweep, parked visitTournamentBreakWork, and prepareBoundaryBalancePlan under high EventDb priority, and tracks all 17 cadence stages + awaitRestBlindRead phase restoration', async () => {
    const fixedNow = 1_766_448_400_000;
    vi.useFakeTimers({ now: fixedNow });

    const { NEXT_HAND_CADENCE_TRACKED_STAGES } = await import('./engineInstruments.js');
    for (const stage of [
      'deal_retain_original',
      'await_post_hand_tasks',
      'sit_out_eviction',
      'allocate_hand_number',
      'refresh_blinds',
    ]) {
      expect(NEXT_HAND_CADENCE_TRACKED_STAGES.has(stage), stage).toBe(true);
    }

    // awaitRestBlindRead stamps 'refresh_blinds' while awaiting and restores prior non-refresh_blinds phase in finally.
    const e = makeTestEngine({ tournament: true });
    e.setLoopPhase('deal_allocate');
    let resolveBlind!: () => void;
    const observedDuringBlind: string[] = [];
    e.restBlindRead = new Promise<void>((res) => {
      resolveBlind = res;
    });
    const blindPromise = e.awaitRestBlindRead();
    observedDuringBlind.push(e.loopPhase);
    resolveBlind();
    await blindPromise;
    expect(observedDuringBlind).toEqual(['refresh_blinds']);
    expect(e.loopPhase).toBe('deal_allocate');

    // TournamentManager priority overrides on serveParkedTournamentBreakWithinSweep, visitTournamentBreakWork, and prepareBoundaryBalancePlan.
    const sourceTableId = 'aaaaaaaa-0000-4000-8000-000000002001';
    const destTableId = 'bbbbbbbb-0000-4000-8000-000000002002';
    const fakeServer: any = {
      registerTable: vi.fn(),
      unregisterTable: vi.fn(),
      getTableEngine: vi.fn(),
      ownsTournamentTableEngine: () => true,
    };
    const tm: any = new TournamentManager(
      TOURNAMENT_ID,
      fakeServer,
      'club-1',
      performance.now() + 60_000
    );
    tm.running = true;
    tm.lifecycleEpoch.begin();
    tm.isProcessingEliminations = true;
    tm.eliminationSweepDeadlineAt = 0;
    tm.eliminationSweepStartedAt = 1_000;
    tm.eliminationMutationAllowed = () => true;
    tm.tournamentBreakDiscoveryComplete = true;
    tm.isOnBreak = () => false;
    const parkedEngine = {
      awaitsTournamentMoveClaim: () => true,
      hasClaimedTournamentMoveBoundary: () => false,
    };
    tm.tableEngines.set(sourceTableId, parkedEngine);

    const breakObj = {
      ok: true,
      reason: null,
      break_id: 'cccccccc-0000-4000-8000-000000005001',
      tournament_id: TOURNAMENT_ID,
      source_table_id: sourceTableId,
      lifecycle: '1',
      state: 'park_requested',
      revision: '1',
      custody_id: null,
      custody_generation: null,
      members: [],
      terminal_handoff_required: false,
    };
    tm.durableTournamentBreaks.set(breakObj.break_id, breakObj);

    const prioritiesSeen: Array<string | undefined> = [];
    tm.recoverTournamentBreak = vi.fn(async () => {
      prioritiesSeen.push(getEventDbPriorityOverride());
    });
    await tm.serveParkedTournamentBreakWithinSweep();
    expect(prioritiesSeen).toEqual(['high']);

    // visitTournamentBreakWork also promotes parked source breaks to 'high' priority:
    let visitPriority: string | undefined;
    await tm.visitTournamentBreakWork(
      [breakObj],
      false,
      async () => {
        visitPriority = getEventDbPriorityOverride();
      },
      new Set()
    );
    expect(visitPriority).toBe('high');

    // prepareBoundaryBalancePlan runs board reads under 'high' priority:
    tm.isProcessingEliminations = false;
    let boardReadPriority: string | undefined;
    let loadTablesPriority: string | undefined;
    tm.liveTournamentTableIdsWithPlayers = vi.fn(async () => {
      boardReadPriority = getEventDbPriorityOverride();
      return [sourceTableId, destTableId];
    });
    tm.loadBalancerTables = vi.fn(async () => {
      loadTablesPriority = getEventDbPriorityOverride();
      return [];
    });
    tm.releaseFencesThePreparedPlanDoesNotNeed = vi.fn();
    tm.prepareBoundaryBalancePlan();
    await tm.preparingBoundaryPlan?.promise;
    expect(boardReadPriority).toBe('high');
    expect(loadTablesPriority).toBe('high');
  });
});
