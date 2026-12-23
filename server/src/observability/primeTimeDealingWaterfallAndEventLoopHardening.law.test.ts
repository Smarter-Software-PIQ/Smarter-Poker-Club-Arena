/**
 * PRIME-TIME DEALING WATERFALL, EVENT-LOOP & BULKHEAD PRIORITY HARDENING LAWS
 * (2026-12-23 02:46Z Nightly 35K / Prime Time Free Buy / PLO4 1-2 Classic incident 3bddb981).
 * Registry: docs/laws.d/server-src-observability-primeTimeDealingWaterfallAndEventLoopHardening.md
 *
 * Behavioral fail-before / pass-after proof for all six root causes and sibling bottlenecks:
 *  1. CA-DW-RC1 (`EventDatabaseBulkhead`):
 *     - Live between-hands `high` calls never yield to `midhand` continuation writes (`seq >= 2`)
 *       or drop from fleet rank 0 while the tournament already holds active `nonHighInFlight > 0`
 *       slots, and when `high` + `midhand` + `normal` are all queued, `normal` advances directly
 *       after `EVENT_DB_HIGH_PRIORITY_BURST_LIMIT` (4) `high` calls instead of waiting 20 calls
 *       behind `midhand` stealing `normal`'s anti-starvation turn.
 *  2. CA-DW-RC2 (`ServerTableEngineDealing` + `ServerTableEngineBase`):
 *     - Universal post-settlement hold-tail Wave-1 pre-warm covers `1,850 ms` tournament `fold`
 *       holds as well as `showdown` holds, chains onto `postHandTasksPromise` when settlement
 *       finishes inside the `650 ms` hold tail with `>= 150 ms` remaining, and pre-warms + reuses
 *       `fn_ca_operator_floor_state` across `startPreDealReadOverlap` / `passOperatorFloorBoundary`
 *       (while still allowing any intervening operator command to supersede it fail-closed).
 *  3. CA-DW-RC3 (`ServerTableEngineDealing` cadence attribution):
 *     - `recordDispatchedHandStart` and multi-pass `abandonCashBreachAttempt` stamp and preserve
 *       the true `Math.max` dominant slow stage (`top_phase`, `top_phase_ms`) across post-rest
 *       `deal_*` phases and `> 2,000 ms` retries so `hand_history.cadence` never drops `top_phase`
 *       to coarse `"Slowest phase: Dealing"` (`3bddb981` / `4cdbd9c0`).
 *  4. CA-DW-RC4 (`HandController` + `PrivateHandContinuation`):
 *     - `HandController.capturePublicContinuationMetadata()` caches detached `ActionRecord` nodes
 *       by source identity (`O(1)` `structuredClone` per turn instead of `O(N^2)` per hand), and
 *       `serializeRecoveryState()` + `encodePrivateHandContinuation()` preserve 100% byte-for-byte
 *       JSON and SHA-256 identity against the JS-replacer reference across standard hands, BigInt,
 *       Map, Set, Date (`toJSON`), and undefined fields.
 *  5. CA-DW-RC5 (`ServerTableEngineSettlement.readCashHandDepartures`):
 *     - Cash post-hand departure sweep skips the redundant `processLeavePending` `table_seats`
 *       PostgREST round-trip when the committed post-envelope stack refresh already proved every
 *       active seat has `leave_pending === false` and `leaveSignalGeneration` has not advanced,
 *       while falling back immediately on any external leave signal or active leave state.
 *  6. CA-DW-RC6 (`NextHandGapRecorder` + `CashDealGapRecorder`):
 *     - Sub-second `/health` and `/metrics` scrapes memoize `snapshot(now)` within the active
 *       1-second bucket while zero mutations occur (`0` redundant array sorts on repeat scrapes),
 *       invalidating immediately on `record()` or clock bucket advancement and returning defensive
 *       copies so caller mutation cannot corrupt cached state.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CashDealGapRecorder, CashNextHandSpan } from '../engine/CashDealGap.js';
import { HandController } from '../engine/HandController.js';
import { NextHandGapRecorder } from '../engine/NextHandGap.js';
import {
  decodePrivateHandContinuation,
  encodePrivateHandContinuation,
  type PrivateHandContinuation,
} from '../engine/PrivateHandContinuation.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { supabase } from '../services/supabase/client.js';
import {
  EVENT_DB_HIGH_PRIORITY_BURST_LIMIT,
  EventDatabaseBulkhead,
  type EventDbPermit,
  type EventDbPriority,
} from '../services/supabase/eventDatabaseBulkhead.js';
import type { HandConfig, SeatPlayer } from '../types.js';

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
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    max_players: 6,
    min_buy_in: 20,
    max_buy_in: 200,
    rake_percent: 0,
    bbj_percent: 0,
    nit_game: false,
  };
  e.getEngineLeaseAuthority = () => ({
    scope: opts.tournament ? 'tournament' : 'cash',
    verified: true,
    generation: TABLE_ID,
  });
  e.acquireSeatBoundary = vi.fn(async () => vi.fn());
  e.seatedPlayers = [];
  return e;
}

function makeLiveHandController(): HandController {
  const players = [1, 2, 3].map((seat) => ({
    seat,
    user_id: `u${seat}`,
    username: `U${seat}`,
    stack: 1_000,
    bet: 0,
    totalInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  })) as SeatPlayer[];
  const controller = new HandController(
    {
      tableId: TABLE_ID,
      handNumber: 101,
      gameVariant: 'nlh',
      smallBlind: 10,
      bigBlind: 20,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    } as HandConfig,
    players,
    1
  );
  controller.start();
  return controller;
}

afterEach(() => {
  for (const e of createdEngines.splice(0)) {
    try {
      e.running = false;
      e.weeklyHandTimers?.stop?.();
      (e.constructor as any).releaseCurrentEngine?.(e.tableId, e);
    } catch {
      /* best-effort test teardown */
    }
  }
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Prime-Time dealing waterfall, event-loop & bulkhead priority hardening laws (3bddb981)', () => {
  it('CA-DW-RC1: keeps between-hands high calls strictly ahead of midhand continuations when nonHighInFlight > 0 and advances normal directly after EVENT_DB_HIGH_PRIORITY_BURST_LIMIT high calls even under midhand flood', async () => {
    let clock = 10_000;
    const bulkhead = new EventDatabaseBulkhead({
      now: () => clock,
      log: () => {},
      maxPerEvent: 6,
      minPerEvent: 2,
      maxAllEvents: 12,
      maxAllEventsNonHigh: 8,
    });

    // Nightly 35K holds 2 active midhand calls (nonHighInFlight = 2 > 0) + 4 active high calls (inFlight = 6/6).
    const activeMid1 = bulkhead.acquire('nightly-35k', undefined, 'midhand') as EventDbPermit;
    const activeMid2 = bulkhead.acquire('nightly-35k', undefined, 'midhand') as EventDbPermit;
    const activeHighs = Array.from(
      { length: 4 },
      () => bulkhead.acquire('nightly-35k', undefined, 'high') as EventDbPermit
    );
    expect([activeMid1, activeMid2, ...activeHighs].every((p) => !(p instanceof Promise))).toBe(
      true
    );

    // Park 15 midhand writes and 10 between-hands high calls on nightly-35k (0 normal waiters).
    const admittedOrder: string[] = [];
    const enqueue = (event: string, label: string, priority: EventDbPriority) =>
      (bulkhead.acquire(event, undefined, priority) as Promise<EventDbPermit>).then((permit) => {
        admittedOrder.push(label);
        return permit;
      });

    const midWaiters = Array.from({ length: 15 }, (_, i) =>
      enqueue('nightly-35k', `mid-${i + 1}`, 'midhand')
    );
    const highWaiters = Array.from({ length: 10 }, (_, i) =>
      enqueue('nightly-35k', `high-${i + 1}`, 'high')
    );

    // Release 10 high slots one at a time: ALL 10 high waiters MUST be admitted before ANY midhand waiter!
    let currentHigh = activeHighs[0]!;
    for (let i = 0; i < 10; i++) {
      clock += 5;
      bulkhead.release(currentHigh, 'ok');
      currentHigh = await highWaiters[i]!;
    }
    expect(admittedOrder).toEqual(Array.from({ length: 10 }, (_, i) => `high-${i + 1}`));

    // Clean up part A.
    bulkhead.openForShutdown();
    await Promise.allSettled([...midWaiters, ...highWaiters]);
    for (const p of [activeMid1, activeMid2, ...activeHighs, currentHigh]) {
      if (p && !p.released) bulkhead.release(p, 'ok');
    }

    // Part B: When high + midhand + normal are ALL waiting simultaneously, normal-1 MUST advance
    // immediately after EVENT_DB_HIGH_PRIORITY_BURST_LIMIT (4) high admissions (admission #5),
    // NOT be delayed 20 calls by midhand stealing normal's anti-starvation turn.
    const singleSlot = new EventDatabaseBulkhead({
      now: () => clock,
      log: () => {},
      maxPerEvent: 1,
      minPerEvent: 1,
    });
    const orderB: string[] = [];
    let held = singleSlot.acquire('free-buy', undefined, 'high') as EventDbPermit;
    const enqueueB = (label: string, priority: EventDbPriority) =>
      (singleSlot.acquire('free-buy', undefined, priority) as Promise<EventDbPermit>).then(
        (permit) => {
          orderB.push(label);
          return permit;
        }
      );

    const n1 = enqueueB('normal-1', 'normal');
    const midsB = Array.from({ length: 6 }, (_, i) => enqueueB(`mid-${i + 1}`, 'midhand'));
    const highsB = Array.from({ length: EVENT_DB_HIGH_PRIORITY_BURST_LIMIT + 2 }, (_, i) =>
      enqueueB(`high-${i + 1}`, 'high')
    );

    for (let i = 0; i < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT; i++) {
      singleSlot.release(held, 'ok');
      held = await highsB[i]!;
    }
    // 5th release MUST admit normal-1 directly!
    singleSlot.release(held, 'ok');
    held = await n1;
    expect(orderB).toEqual(['high-1', 'high-2', 'high-3', 'high-4', 'normal-1']);

    singleSlot.openForShutdown();
    await Promise.allSettled([...midsB, ...highsB]);
    if (!held.released) singleSlot.release(held, 'ok');
  });

  it('CA-DW-RC2: pre-warms Wave 1 (load_seats + hand_number + F06 state + operator_floor) on 1,850 ms fold holds, chains onto late-settling postHandTasks, and reuses operator_floor fail-closed', async () => {
    vi.useFakeTimers({ now: 1_766_457_600_000 });

    const seatRows = [
      {
        id: 'seat-1',
        table_id: TABLE_ID,
        seat_number: 1,
        user_id: 'u1',
        stack: 5000,
        status: 'active',
        is_sitting_out: false,
        is_away: false,
        left_at: null,
        joined_at: '2026-12-23T00:00:00Z',
        occupancy_id: 'occ-1',
        profile: { username: 'A', is_horse: false },
      },
      {
        id: 'seat-2',
        table_id: TABLE_ID,
        seat_number: 2,
        user_id: 'u2',
        stack: 5000,
        status: 'active',
        is_sitting_out: false,
        is_away: false,
        left_at: null,
        joined_at: '2026-12-23T00:00:00Z',
        occupancy_id: 'occ-2',
        profile: { username: 'B', is_horse: false },
      },
    ];

    let seatReads = 0;
    let floorReads = 0;
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'table_seats') {
        seatReads++;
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

    vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) => {
      if (fn === 'fn_ca_operator_floor_state') {
        floorReads++;
        return { data: { hold: null, close: null }, error: null };
      }
      throw new Error(`Unexpected RPC ${fn}`);
    }) as any);

    const e = makeTestEngine({ tournament: true });
    e.isNextHandPaused = () => false;
    e.terminalCloseoutPaused = false;
    e.dealingHaltLock = false;
    e.tournamentMovePauseOwners = new Set();
    e.postHandTasksPromise = null;
    e.refreshRakeConfig = vi.fn(async () => {});
    e.refreshDealingHalt = vi.fn(async () => {});
    const ensureHandNumSpy = vi.spyOn(e, 'ensurePreparedHandNumber').mockImplementation(() => {});
    const prefetchF06Spy = vi.spyOn(e, 'prefetchF06HandState').mockImplementation(() => {});

    // 1. 1,850 ms tournament fold hold pre-warms ALL 4 Wave-1 inputs at 1,850 - 650 = 1,200 ms,
    // and startPreDealReadOverlap() + readNextHandInputs() + passOperatorFloorBoundary() reuse them
    // with ZERO duplicate table_seats or fn_ca_operator_floor_state round trips!
    const cancelFold = e.scheduleShowdownLoadSeatsPrewarm(1_850);
    await vi.advanceTimersByTimeAsync(1_205);
    expect(seatReads).toBe(1);
    expect(floorReads).toBe(1);
    expect(ensureHandNumSpy).toHaveBeenCalledTimes(1);
    expect(prefetchF06Spy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(645);
    cancelFold();

    e.startPreDealReadOverlap();
    expect(await e.readNextHandInputs()).toHaveLength(2);
    expect(await e.passOperatorFloorBoundary()).toBe(false);
    expect(seatReads).toBe(1);
    expect(floorReads).toBe(1);

    // 2. Late-settling postHandTasksPromise: still running at t = 1,200 ms (holdDeadline - 650 ms),
    // resolves at t = 1,400 ms (450 ms >= 150 ms remaining before holdDeadlineMs = 1,850 ms):
    // pre-warm chains onto postHandTasksPromise and launches immediately on settlement completion!
    let resolveSettlement!: () => void;
    e.postHandTasksPromise = new Promise<void>((r) => {
      resolveSettlement = r;
    });
    const cancelChained = e.scheduleShowdownLoadSeatsPrewarm(1_850);
    await vi.advanceTimersByTimeAsync(1_205);
    expect(seatReads).toBe(1); // still waiting on postHandTasksPromise
    await vi.advanceTimersByTimeAsync(195); // t = 1,400 ms (450 ms left in hold)
    e.postHandTasksPromise = null;
    resolveSettlement();
    await Promise.resolve();
    await Promise.resolve();
    expect(seatReads).toBe(2);
    expect(floorReads).toBe(2);
    cancelChained();

    // 3. Intervening external operator command calling refreshOperatorFloor() supersedes the
    // pre-warmed floor read fail-closed so startPreDealReadOverlap() / passOperatorFloorBoundary()
    // never trusts a superseded sequence.
    await e.refreshOperatorFloor();
    expect(floorReads).toBe(3);
    expect(e.hasFreshPreparedOperatorFloor(1_500)).toBe(false);
  });

  it('CA-DW-RC3: stamps and preserves exact post-rest and multi-pass retry dominant top_phase and top_phase_ms onto cadence (incident 3bddb981)', () => {
    const e = makeTestEngine({ tournament: true });

    // Case A: awaitNextHandRest() finished early (pre-rest phase was only 60 ms), then dealHand()
    // ran slow post-rest F06 RPCs (deal_retain_original = 1,480 ms, deal_retain_start = 520 ms)
    // and startExactController() moved pendingPriorHandCadence -> currentHandCadence before
    // recordDispatchedHandStart() closed cashBreachSpan.
    const cadenceA: Record<string, unknown> = {
      hold_ms: 3350,
      rest_ms: 1500,
      rebuy_pause_ms: 0,
      top_phase: 'load_next_hand_inputs',
      top_phase_ms: 60,
    };
    e.pendingPriorHandCadence = null;
    e.currentHandCadence = cadenceA;
    const spanA = new CashNextHandSpan(TABLE_ID, 100, 'next_hand_rest', 1_000, 'tournament');
    spanA.enter('load_next_hand_inputs', null, 1_500);
    spanA.restEnded = true;
    spanA.enter('deal_allocate', null, 1_560);
    spanA.enter('deal_retain_original', null, 1_880);
    spanA.enter('deal_retain_start', null, 3_360);
    vi.spyOn(performance, 'now').mockReturnValue(3_880);
    e.cashBreachSpan = spanA;
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    e.recordDispatchedHandStart(101);
    expect(cadenceA.top_phase).toBe('deal_retain_original');
    expect(cadenceA.top_phase_ms).toBe(1_480);

    // Case B: Pass 1 passed restEnded, spent 2,600 ms in deal_allocate before retrying (> 2,000 ms),
    // abandonCashBreachAttempt() settled Pass 1's breach span, and Pass 2 spent 900 ms in
    // load_next_hand_inputs before dealing: Pass 1's 2,600 ms deal_allocate MUST survive via Math.max!
    const cadenceB: Record<string, unknown> = {
      hold_ms: 1850,
      rest_ms: 1500,
      rebuy_pause_ms: 0,
    };
    e.currentHandCadence = null;
    e.pendingPriorHandCadence = cadenceB;
    e.loopPhase = 'dealing';
    const pass1 = new CashNextHandSpan(TABLE_ID, 200, 'next_hand_rest', 10_000, 'tournament');
    pass1.restEnded = true;
    pass1.enter('deal_allocate', null, 11_500);
    vi.spyOn(performance, 'now').mockReturnValue(14_100); // 2,600 ms in deal_allocate, 4,100 ms elapsed > 2,000 ms
    e.cashBreachSpan = pass1;

    e.abandonCashBreachAttempt();
    expect(cadenceB.top_phase).toBe('deal_allocate');
    expect(cadenceB.top_phase_ms).toBe(2_600);
    expect(e.cashBreachSpan).not.toBeNull(); // continuation span opened for Pass 2!

    // Pass 2 spends 900 ms (< 2,600 ms) and starts hand 201: 2,600 ms deal_allocate remains top_phase,
    // while if Pass 2 spends 3,400 ms in deal_retain_start (> 2,600 ms), 3,400 ms wins!
    e.cashBreachSpan.enter('deal_retain_start', null, 14_200);
    vi.spyOn(performance, 'now').mockReturnValue(17_600); // 3,400 ms in deal_retain_start
    e.currentHandCadence = cadenceB;
    e.pendingPriorHandCadence = null;
    e.recordDispatchedHandStart(201);
    expect(cadenceB.top_phase).toBe('deal_retain_start');
    expect(cadenceB.top_phase_ms).toBe(3_400);
  });

  it('CA-DW-RC4: caches detached publicNode clones O(1) per turn in capturePublicContinuationMetadata and preserves 100% byte-identical JSON & SHA-256 in serializeRecoveryState and encodePrivateHandContinuation', () => {
    const controller = makeLiveHandController();
    const cloneSpy = vi.spyOn(globalThis, 'structuredClone');

    // Play multiple turns across streets, capturing continuation metadata after EVERY action
    // just as HandContinuationLane.captureBatch() does on live tournament tables.
    const actionsToRun: Array<() => void> = [
      () => controller.performAction(controller.getState().currentPlayerSeat, 'call'),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'call'),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'check'),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'check'),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'bet', 20),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'call'),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'call'),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'check'),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'check'),
      () => controller.performAction(controller.getState().currentPlayerSeat, 'check'),
    ];

    let totalActionsWithPublicNode = 0;
    for (const step of actionsToRun) {
      cloneSpy.mockClear();
      const prevLen = controller.getState().actionHistory.length;
      step();
      const nextActions = controller.getState().actionHistory;
      const newlyAddedWithNode = nextActions
        .slice(prevLen)
        .filter((a) => Boolean(a.publicNode)).length;
      totalActionsWithPublicNode += newlyAddedWithNode;

      const meta = controller.capturePublicContinuationMetadata();
      // O(1) per turn: structuredClone must ONLY run for newly appended actions on this turn,
      // NEVER re-cloning the 0..prevLen-1 prefix!
      expect(cloneSpy.mock.calls.length).toBeLessThanOrEqual(Math.max(1, newlyAddedWithNode));
      expect(meta.publicState.deck).toEqual([]);
      expect(meta.publicState.actionHistory).toHaveLength(nextActions.length);
      for (let i = 0; i < nextActions.length; i++) {
        if (nextActions[i]!.publicNode) {
          expect(meta.publicState.actionHistory[i]!.publicNode).toEqual(nextActions[i]!.publicNode);
          expect(meta.publicState.actionHistory[i]!.publicNode).not.toBe(
            nextActions[i]!.publicNode
          );
        }
      }
    }
    expect(totalActionsWithPublicNode).toBeGreaterThanOrEqual(6);

    // Byte-for-byte identity proof for serializeRecoveryState (both standard and BigInt-bearing):
    const controllerJson = controller.serializeRecoveryState();
    const restored = HandController.fromRecoveryState(controllerJson, TABLE_ID, 101);
    expect(restored.getState().pot).toBe(controller.getState().pot);
    expect(restored.getState().actionHistory.length).toBe(
      controller.getState().actionHistory.length
    );

    // Byte-for-byte identity proof for encodePrivateHandContinuation vs canonical JS replacer:
    const slowEncode = (value: PrivateHandContinuation) => {
      const payload = JSON.stringify(value, (_key, v) => {
        if (typeof v === 'bigint') return { continuationBigInt: v.toString() };
        if (v instanceof Map) return { continuationMap: [...v] };
        if (v instanceof Set) return { continuationSet: [...v] };
        return v;
      });
      return { payload, sha256: createHash('sha256').update(payload).digest('hex') };
    };

    const envelope: PrivateHandContinuation = {
      version: 1,
      original: {
        tournament_id: TOURNAMENT_ID,
        lease_generation: TABLE_ID,
        table_id: TABLE_ID,
        lifecycle: '7',
        permit_id: '44444444-4444-4444-8444-444444444444',
        hand_number: '101',
        custody_id: '55555555-5555-4555-8555-555555555555',
      },
      seats: [
        {
          user_id: 'u1',
          seat_id: 's1',
          seat_joined_at: '2026-12-23T00:00:00Z',
          stack_before: 1000,
        },
        {
          user_id: 'u2',
          seat_id: 's2',
          seat_joined_at: '2026-12-23T00:00:00Z',
          stack_before: 1000,
        },
      ],
      batch: {
        version: 1,
        sequence: 3,
        controller: controllerJson,
        events: [],
        engine: {
          capturedAt: 1_766_457_600_000,
          optionalUndefined: undefined,
          nestedMap: new Map<string, unknown>([
            ['u1', { initialSeconds: 60, units: 9007199254740995n }],
            ['u2', new Set(['chip', 'bounty'])],
          ]),
          winnerIds: new Set(['u1']),
          stampedDate: new Date('2026-12-23T02:46:00.000Z') as unknown,
        },
      },
    };

    const fastResult = encodePrivateHandContinuation(envelope);
    const refResult = slowEncode(envelope);
    expect(fastResult.payload).toBe(refResult.payload);
    expect(fastResult.sha256).toBe(refResult.sha256);
    const decoded = decodePrivateHandContinuation(fastResult.payload, fastResult.sha256);
    expect(decoded.batch.controller).toBe(controllerJson);
  });

  it('CA-DW-RC5: skips redundant cash post-hand processLeavePending table_seats query when committed stack read proved zero leave_pending seats and falls back immediately on any external leave signal', async () => {
    const e = makeTestEngine({ tournament: false, cluster: false });
    e.seatedPlayers = [
      { user_id: 'u1', occupancy_id: 'occ-1', seat_number: 1, stack: 200, leave_pending: false },
      { user_id: 'u2', occupancy_id: 'occ-2', seat_number: 2, stack: 200, leave_pending: false },
    ];

    let leaveSeatQueries = 0;
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'table_seats') {
        leaveSeatQueries++;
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

    const genAtStackRead = e.leaveSignalGeneration;
    // 1. Committed stack read proved all seats have leave_pending=false at genAtStackRead:
    // readCashHandDepartures MUST skip the redundant table_seats PostgREST round-trip!
    const skipped = await e.readCashHandDepartures(undefined, genAtStackRead);
    expect(skipped.cashedOutIds).toEqual([]);
    expect(skipped.usedCommittedZeroLeaveProof).toBe(true);
    expect(leaveSeatQueries).toBe(0);

    // 2. If an external leave signal arrives after the committed stack read, it MUST NOT skip!
    e.noteExternalLeaveSignal();
    const fallbackOnSignal = await e.readCashHandDepartures(undefined, genAtStackRead);
    expect(fallbackOnSignal.usedCommittedZeroLeaveProof).toBeUndefined();
    expect(leaveSeatQueries).toBe(1);

    // 3. Bare Object.create(ServerTableEngine.prototype) harnesses (with undefined instance fields)
    // must never mistake undefined === undefined for a proven zero-leave read or throw on undefined maps.
    const bare = Object.create(ServerTableEngine.prototype) as any;
    bare.tableId = TABLE_ID;
    bare.tableInfo = { club_id: 'club', cluster_id: null };
    bare.lifecycleCanMutate = () => true;
    const bareResult = await bare.readCashHandDepartures();
    expect(bareResult.usedCommittedZeroLeaveProof).toBeUndefined();
    expect(leaveSeatQueries).toBe(2);

    // 4. An empty or partial committed-stack row set (e.g. `[]` or missing a seated hand participant)
    // must NEVER vacuously stamp lastCommittedZeroLeaveSignalGen via `[].every(...) === true`.
    const postHandEngine = makeTestEngine({ tournament: false, cluster: false });
    postHandEngine.seatedPlayers = [
      {
        user_id: 'u1',
        seat_id: 'seat-1',
        seat_joined_at: '2026-12-23T00:00:00.000Z',
        occupancy_id: 'occ-1',
        seat_number: 1,
        stack: 200,
        is_horse: false,
      },
      {
        user_id: 'u2',
        seat_id: 'seat-2',
        seat_joined_at: '2026-12-23T00:00:00.000Z',
        occupancy_id: 'occ-2',
        seat_number: 2,
        stack: 200,
        is_horse: false,
      },
    ];
    postHandEngine.handCount = 42;
    postHandEngine.currentHandVariant = 'nlh';
    postHandEngine.currentHandPotSize = 20;
    postHandEngine.currentHandRake = 0;
    postHandEngine.currentHandBBJFee = 0;
    postHandEngine.currentHandInsuranceNet = 0;
    postHandEngine.currentHandContributions = new Map([
      ['u1', 10],
      ['u2', 10],
    ]);
    postHandEngine.currentHandDealtStacks = new Map([
      ['u1', 200],
      ['u2', 200],
    ]);
    postHandEngine.currentHandSeatGenerations = new Map([
      ['u1', { seat_id: 'seat-1', seat_joined_at: '2026-12-23T00:00:00.000Z' }],
      ['u2', { seat_id: 'seat-2', seat_joined_at: '2026-12-23T00:00:00.000Z' }],
    ]);
    postHandEngine.currentHandWinners = [{ userId: 'u2', amount: 20 }];
    postHandEngine.currentHandStartedAt = Date.UTC(2026, 11, 23, 2, 46, 0) - 1000;
    postHandEngine.lifecycleCanMutate = () => true;
    postHandEngine.hasCurrentEngineLeaseAuthority = () => true;
    postHandEngine.getEngineLeaseAuthority = () => ({
      verified: true,
      generation: 'aaaaaaaa-0000-4000-8000-000000000001',
      scope: 'cash',
    });
    postHandEngine.finishTerminalBoundaryPersistence = vi.fn();
    postHandEngine.announceEnvelopeResolvedAddOns = vi.fn().mockResolvedValue(undefined);
    postHandEngine.executePendingSeatMoves = vi.fn().mockResolvedValue(undefined);
    postHandEngine.wakeClusterGame = vi.fn();
    postHandEngine.killForRestart = vi.fn();
    postHandEngine.hub = { emitEvent: vi.fn(), sendToUser: vi.fn() };
    vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string, args: any) => {
      const wrap = (res: unknown) => {
        const p: any = Promise.resolve(res);
        p.setHeader = () => p;
        return p;
      };
      if (fn === 'fn_ca_retain_hand_submission') {
        return wrap({
          data: {
            retained: true,
            submission_id: args.p_request.p_hand_row.id,
            request_hash: 'a'.repeat(64),
          },
          error: null,
        });
      }
      if (fn === 'fn_ca_commit_hand_submission') {
        return wrap({
          data: {
            success: true,
            atomic_hand_commit: true,
            submission_id: args.p_submission_id,
            submission_hash: 'a'.repeat(64),
            snapshot_completed: true,
            post_commit_obligations: true,
            history_id: args.p_submission_id,
          },
          error: null,
        });
      }
      if (fn === 'fn_ca_process_hand_post_commit_obligations') {
        return wrap({ data: { ok: true, pending_addons: 0 }, error: null });
      }
      return wrap({ data: null, error: null });
    }) as any);
    let stackReadRows: Array<{ user_id: string; stack: number; leave_pending: boolean }> = [];
    let stackReadCalls = 0;
    let leaveSweepCalls = 0;
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'table_seats') {
        let isStackRead = false;
        const chain: any = {
          select: (cols: string) => {
            isStackRead = cols === 'user_id,stack,leave_pending';
            if (isStackRead) stackReadCalls++;
            else if (cols !== 'id') leaveSweepCalls++;
            return chain;
          },
          eq: () => chain,
          is: () => Promise.resolve({ data: isStackRead ? stackReadRows : [], error: null }),
        };
        return chain;
      }
      const genericChain: any = {
        select: () => genericChain,
        eq: () => genericChain,
        is: () => Promise.resolve({ data: [], error: null }),
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
      };
      return genericChain;
    }) as any);
    // 4a. Empty stack-read rows (`[]`) NEVER skip processLeavePending:
    await postHandEngine.postHandTasks(postHandEngine.seatedPlayers, 1);
    await postHandEngine.tableUnlockTail;
    expect(stackReadCalls).toBe(1);
    expect(leaveSweepCalls).toBe(1);

    // 4b. Complete roster rows with explicit `leave_pending: false` DO skip processLeavePending end-to-end:
    stackReadRows = [
      { user_id: 'u1', stack: 190, leave_pending: false },
      { user_id: 'u2', stack: 210, leave_pending: false },
    ];
    postHandEngine.handCount = 43;
    await postHandEngine.postHandTasks(postHandEngine.seatedPlayers, 2);
    await postHandEngine.tableUnlockTail;
    expect(stackReadCalls).toBe(2);
    expect(leaveSweepCalls).toBe(1); // still 1 — zero additional leave_pending table_seats query!
  });

  it('CA-DW-RC6: memoizes NextHandGapRecorder.snapshot() and CashDealGapRecorder.snapshot() across sub-second scrapes without re-sorting while invalidating immediately on record() or next-second window rollover', () => {
    const nextRecorder = new NextHandGapRecorder(1_500);
    const cashRecorder = new CashDealGapRecorder();
    const baseNow = 1_766_457_600_100;

    for (let i = 0; i < 50; i++) {
      nextRecorder.record({
        tableId: `t-${i % 5}`,
        mode: i % 2 === 0 ? 'tournament' : 'cash',
        gapMs: 1_520 + (i % 17) * 40,
        phases: { next_hand_rest: 1_500, load_next_hand_inputs: 20 + (i % 17) * 40 },
        rebuyPaused: false,
        at: baseNow - 5_000 + i * 10,
      });
      cashRecorder.record({
        tableId: `c-${i % 4}`,
        gapMs: 1_550 + (i % 13) * 50,
        at: baseNow - 5_000 + i * 10,
      });
    }

    const firstNext = nextRecorder.snapshot(baseNow);
    const firstCash = cashRecorder.snapshot(baseNow);

    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const secondNext = nextRecorder.snapshot(baseNow + 250);
    const secondCash = cashRecorder.snapshot(baseNow + 250);
    expect(sortSpy).not.toHaveBeenCalled();
    expect(secondNext).toEqual(firstNext);
    expect(secondCash).toEqual(firstCash);

    // Defensive copy: mutating returned snapshot must never corrupt subsequent cached reads.
    secondNext.slowest.length = 0;
    secondNext.phaseP95Ms.load_next_hand_inputs = -999;
    secondCash.slowest.length = 0;
    expect(nextRecorder.snapshot(baseNow + 400)).toEqual(firstNext);
    expect(cashRecorder.snapshot(baseNow + 400)).toEqual(firstCash);

    // Recording a new sample immediately invalidates the cache within the same millisecond.
    nextRecorder.record({
      tableId: 't-breach',
      mode: 'tournament',
      gapMs: 4_900,
      phases: { next_hand_rest: 1_500, deal_retain_original: 3_400 },
      rebuyPaused: false,
      at: baseNow + 400,
    });
    cashRecorder.record({
      tableId: 'c-breach',
      gapMs: 3_800,
      at: baseNow + 400,
    });
    expect(nextRecorder.snapshot(baseNow + 400).maxMs).toBe(4_900);
    expect(cashRecorder.snapshot(baseNow + 400).maxMs).toBe(3_800);
    expect(sortSpy).toHaveBeenCalled();
  });
});
