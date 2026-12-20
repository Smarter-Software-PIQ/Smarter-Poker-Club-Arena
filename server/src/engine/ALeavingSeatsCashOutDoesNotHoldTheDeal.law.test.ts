/**
 * LAW: A LEAVING SEAT'S CASH-OUT DOES NOT HOLD THE NEXT DEAL, AND MOVES THE
 * SAME MONEY IT ALWAYS DID (2026-12-17, lane cash-leave).
 *
 * Before: a cash table's next deal awaited every leaving seat's cash-out
 * (fn_cashout_seat_occupancy). Production Dec 16: 307 calls, 18 ended at the
 * 10 s statement_timeout, the successes ran p95 5.6 s and p99 8.5 s, and a
 * timed-out one held the table 10 s and then again on the retry (~15 s).
 * Dec 17 after the disk restore: p50 193 ms, but 3 of 22 still 5.2-5.8 s.
 *
 * After: the deal waits at most DEPARTURE_DEAL_WAIT_MS (1.5 s). A cash-out
 * still running then keeps running, untouched, and its chair stays out of
 * every deal until its outcome lands.
 *
 * Each scenario drives the real engine door (readCashHandDepartures, the
 * settlement leave step, and takePreparedLeavePending, the dealing loop's)
 * through the real processLeavePending and atomicCashout down to the RPC, once
 * with today's ordering (the deal waits for every cash-out) and once with the
 * bounded wait, and asserts the money side is identical: the same requests
 * with the same arguments, the same number of them, the same receipts and the
 * same final departures/refusals/quarantines. Only WHEN the deal is released
 * differs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));
vi.mock('../services/waitlistSeatPush.js', () => ({ pushWaitlistSeatOpen: vi.fn() }));

import { supabase } from '../services/supabase/client.js';
import { pushFinancialUpdate } from '../services/financialPush.js';
import * as moves from '../services/supabase/seatMoves.js';
import {
  processLeavePending,
  isDepartureCashoutInFlight,
  __departureCashoutsInFlightForTest,
  type PendingLeaveSeat,
} from '../services/supabase/seats.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { ServerTableEngineBase } from './ServerTableEngineBase.js';

const TABLE = 'eeeeeeee-1111-4111-8111-111111111111';
const LEAVER: PendingLeaveSeat = {
  user_id: 'u-leaver',
  seat_number: 3,
  occupancy_id: 'ffffffff-2222-4222-8222-222222222222',
};
const STAYER = {
  user_id: 'u-stayer',
  seat_number: 5,
  occupancy_id: 'abababab-3333-4333-8333-333333333333',
};
const WAIT_MS = 1_500;

function receipt(seat: PendingLeaveSeat, stack = 412.35) {
  return {
    ok: true,
    stack,
    credited: true,
    seat_number: seat.seat_number,
    occupancy_id: seat.occupancy_id,
    user_id: seat.user_id,
    table_id: TABLE,
    idempotency_key: `cashout:occupancy:${seat.occupancy_id}`,
    tournament_table: false,
  };
}

type Answer = { data: unknown; error: unknown };
type Scenario = {
  name: string;
  /** How long the database takes to answer the cash-out, and what it says. */
  latencyMs: number;
  answer: () => Answer;
};

const SCENARIOS: Scenario[] = [
  {
    name: 'a fast cash-out',
    latencyMs: 200,
    answer: () => ({ data: receipt(LEAVER), error: null }),
  },
  {
    name: 'a slow cash-out (row-lock wait)',
    latencyMs: 5_800,
    answer: () => ({ data: receipt(LEAVER), error: null }),
  },
  {
    name: 'a timed-out cash-out (10 s statement_timeout)',
    latencyMs: 10_000,
    answer: () => ({
      data: null,
      error: { message: 'canceling statement due to statement timeout', code: '57014' },
    }),
  },
  {
    name: 'a cash-out that fails',
    latencyMs: 2_400,
    answer: () => ({ data: null, error: { message: 'could not serialize access', code: '40001' } }),
  },
  {
    name: 'a player who is held back by the stay clock (returns to play)',
    latencyMs: 3_000,
    answer: () => ({ data: null, error: { message: 'LEAVE_LOCKED:9000' } }),
  },
];

type MoneyLog = Array<{ fn: string; args: unknown }>;

function mockDatabase(scenario: Scenario, pending: PendingLeaveSeat[] = [LEAVER]): MoneyLog {
  const money: MoneyLog = [];
  vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string, args: unknown) => {
    if (fn === 'fn_offer_open_seat')
      return Promise.resolve({ data: { ok: false, reason: 'nobody_waiting' }, error: null }) as any;
    if (fn === 'fn_cashout_seat_occupancy') {
      money.push({ fn, args });
      return new Promise((done) => setTimeout(() => done(scenario.answer()), scenario.latencyMs));
    }
    throw new Error(`unexpected rpc ${fn}`);
  }) as any);
  vi.spyOn(supabase, 'from').mockReturnValue({
    select: () => ({
      eq: () => ({ eq: () => ({ is: async () => ({ data: pending, error: null }) }) }),
    }),
  } as unknown as ReturnType<typeof supabase.from>);
  vi.spyOn(moves, 'pendingSeatMoves').mockResolvedValue([]);
  return money;
}

function cashTable(ordering: 'today' | 'bounded') {
  const engine = Object.create(ServerTableEngine.prototype) as any;
  engine.tableId = TABLE;
  engine.tableInfo = { club_id: 'club', cluster_id: 'game' };
  engine.clusterLightningEnabled = false;
  engine.dealingHaltLock = false;
  engine.running = true;
  engine.lifecycleCanMutate = vi.fn(() => true);
  engine.isTournamentTable = vi.fn(() => false);
  engine.seatedPlayers = [
    { ...LEAVER, stack: 412.35, leave_pending: true },
    { ...STAYER, stack: 300, leave_pending: false },
  ];
  engine.heldDepartures = new Map();
  engine.confirmedHeldLeavePending = new Set();
  engine.heldDepartureCashouts = new Map();
  engine.unconfirmedCashoutOccupancies = new Map();
  engine.settlementInFlight = new Set();
  engine.lightningDeferredLeaves = new Map();
  engine.leaveHeldByClock = new Map();
  engine.departedSeatsAwaitingTeardown = [];
  engine.hub = { emitEvent: vi.fn() };
  engine.tableTimeout = vi.fn(() => ({ unref() {} }));
  engine.wakeClusterGame = vi.fn();
  engine.holdsSeatForPresentation = vi.fn(() => false);
  engine.onLeaveRefusedAtSettlement = vi.fn();
  engine.notifyParkedPauseReadyIfDrained = vi.fn();
  engine.disconnectEngine = { unregisterPlayer: vi.fn() };
  engine.forgetTimeBank = vi.fn();
  engine.straddleEngine = { removePlayer: vi.fn() };
  engine.preActionEngine = { removePlayer: vi.fn() };
  engine.chipContinuity = { forget: vi.fn() };
  if (ordering === 'today') engine.departureDealWait = () => undefined;
  return engine;
}

/** What the money and the chair end up as, once everything has landed. */
function finalOutcome(engine: any, money: MoneyLog, departed: unknown[]) {
  return {
    requests: money,
    departed,
    refusals: engine.onLeaveRefusedAtSettlement.mock.calls,
    quarantined: engine.isCashoutOutcomeUnconfirmed(LEAVER.occupancy_id),
    stillSeated: engine.seatedPlayers.map((p: any) => p.occupancy_id),
    inFlight: __departureCashoutsInFlightForTest(),
    // The verified receipt's credit, as the wallet push carries it.
    receipts: vi.mocked(pushFinancialUpdate).mock.calls.map((c) => JSON.stringify(c)),
  };
}

/** The deal's own candidate rule for the leaving chair (ServerTableEngineDealing). */
function dealable(engine: any, seat: { occupancy_id: string; leave_pending?: boolean }) {
  return seat.leave_pending !== true && !engine.isCashoutOutcomeUnconfirmed(seat.occupancy_id);
}

async function runSettlementBoundary(
  ordering: 'today' | 'bounded',
  scenario: Scenario,
  // The pinned fake clock, read inside the describe block where beforeEach fixes it.
  clock: () => number
) {
  const money = mockDatabase(scenario);
  vi.mocked(pushFinancialUpdate).mockClear();
  const engine = cashTable(ordering);
  // Every committed departure is reported once through onDeparted, in either order.
  const reported: string[] = [];
  const remember = engine.rememberDepartedSeat.bind(engine);
  engine.rememberDepartedSeat = (userId: string, occupancyId: string) => {
    reported.push(occupancyId);
    remember(userId, occupancyId);
  };
  const started = clock();
  let releasedAt: number | null = null;
  const boundary = engine.readCashHandDepartures().then((r: any) => {
    releasedAt = clock() - started;
    return r;
  });
  await vi.advanceTimersByTimeAsync(20_000);
  const result = await boundary;
  // Everything has landed (the slowest answer is 10 s): settle late callbacks.
  await vi.advanceTimersByTimeAsync(0);
  // Read at the same moment after the boundary in either run (the quarantine is a clock).
  const outcome = finalOutcome(engine, money, reported);
  return { engine, money, result, releasedAt: releasedAt as unknown as number, outcome };
}

describe("a leaving seat's cash-out does not hold the next deal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T18:13:00Z'));
    vi.restoreAllMocks();
  });
  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(11000);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(SCENARIOS)(
    '$name: identical requests, receipts and final outcome to today; the deal is released by 1.5 s',
    async (scenario) => {
      const today = await runSettlementBoundary('today', scenario, () => Date.now());
      const bounded = await runSettlementBoundary('bounded', scenario, () => Date.now());

      // MONEY: exactly one request, byte-identical arguments, either ordering.
      expect(today.money).toHaveLength(1);
      expect(bounded.money).toEqual(today.money);
      expect(bounded.money[0].args).toEqual({
        p_user_id: LEAVER.user_id,
        p_table_id: TABLE,
        p_seat_number: LEAVER.seat_number,
        p_occupancy_id: LEAVER.occupancy_id,
        p_leave_mode: 'voluntary',
      });
      // Same departures, same refusals, same quarantine, nothing left in flight.
      expect(bounded.outcome).toEqual(today.outcome);
      expect(today.outcome.receipts).toHaveLength(scenario.answer().error ? 0 : 1);

      // TIME: today the table waits for the database; bounded, never past 1.5 s.
      expect(today.releasedAt).toBeGreaterThanOrEqual(scenario.latencyMs);
      expect(bounded.releasedAt).toBeLessThanOrEqual(Math.min(scenario.latencyMs, WAIT_MS));
      expect(Boolean(bounded.result.departuresStillSettling)).toBe(scenario.latencyMs > WAIT_MS);
    }
  );

  it('the chair is never dealable while its cash-out is unanswered, and the money is joined on stop', async () => {
    const money = mockDatabase(SCENARIOS[1]);
    const engine = cashTable('bounded');
    const boundary = engine.readCashHandDepartures();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    const result = await boundary;
    expect(result.cashedOutIds).toEqual([]);
    expect(result.departuresStillSettling).toBe(true);
    // The deal goes ahead: the stayer is dealable, the leaver is not, by the
    // durable flag AND by the quarantine (even with the flag ignored).
    expect(dealable(engine, engine.seatedPlayers[1])).toBe(true);
    expect(dealable(engine, engine.seatedPlayers[0])).toBe(false);
    expect(dealable(engine, { occupancy_id: LEAVER.occupancy_id })).toBe(false);
    expect(isDepartureCashoutInFlight(LEAVER.occupancy_id)).toBe(true);
    // Past the 35 s quarantine clock it is still held while the request runs.
    expect(engine.isCashoutOutcomeUnconfirmed(LEAVER.occupancy_id, Date.now() + 60_000)).toBe(true);
    // Stop and drain see money still moving.
    expect(engine.hasSettlementInFlight()).toBe(true);

    await vi.advanceTimersByTimeAsync(SCENARIOS[1].latencyMs);
    expect(money).toHaveLength(1);
    expect(engine.hasSettlementInFlight()).toBe(false);
    expect(isDepartureCashoutInFlight(LEAVER.occupancy_id)).toBe(false);
    expect(engine.isCashoutOutcomeUnconfirmed(LEAVER.occupancy_id)).toBe(false);
    // Torn down the way step 6 tears down a departure it was handed.
    expect(engine.disconnectEngine.unregisterPlayer).toHaveBeenCalledWith(TABLE, LEAVER.user_id);
    expect(engine.forgetTimeBank).toHaveBeenCalledWith(LEAVER.user_id);
    expect(engine.wakeClusterGame).toHaveBeenCalledWith('seat_left');
  });

  it('no double cash-out: the next boundary does not send a second request while the first runs', async () => {
    const money = mockDatabase(SCENARIOS[2]); // 10 s timeout
    const engine = cashTable('bounded');
    const first = engine.readCashHandDepartures();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await first;
    // The next hand ends 4 s later; the seat still reads leave_pending.
    await vi.advanceTimersByTimeAsync(4_000);
    const second = engine.readCashHandDepartures();
    await vi.advanceTimersByTimeAsync(0);
    const out = await second;
    expect(out.cashedOutIds).toEqual([]);
    expect(money).toHaveLength(1);
    // The first answer lands (timeout): the chair stays quarantined, and the
    // boundary after that retries exactly once, as today's retry does.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(engine.isCashoutOutcomeUnconfirmed(LEAVER.occupancy_id)).toBe(true);
    const retry = engine.readCashHandDepartures();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await retry;
    expect(money).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
  });

  it('a late answer after the table closed moves no extra money and touches no retired state', async () => {
    const money = mockDatabase(SCENARIOS[1]);
    const engine = cashTable('bounded');
    const boundary = engine.readCashHandDepartures();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await boundary;
    engine.lifecycleCanMutate.mockReturnValue(false); // table closed / engine retired
    const seatedBefore = engine.seatedPlayers;
    await vi.advanceTimersByTimeAsync(SCENARIOS[1].latencyMs);
    expect(money).toHaveLength(1);
    expect(engine.seatedPlayers).toBe(seatedBefore);
    expect(engine.hub.emitEvent).not.toHaveBeenCalled();
    expect(engine.hasSettlementInFlight()).toBe(false);
  });

  function continuingTable(lightning: boolean) {
    const engine = cashTable('bounded');
    engine.clusterLightningEnabled = lightning;
    // Use the real table fault boundary for the rest deadline.
    delete engine.tableTimeout;
    engine.seatedPlayers.push({
      ...STAYER,
      user_id: 'third',
      occupancy_id: 'third-chair',
      stack: 300,
      seat_number: 4,
    });
    engine.heldDepartures.set(LEAVER.occupancy_id, {
      userId: LEAVER.user_id,
      seatNumber: LEAVER.seat_number,
    });
    engine.confirmedHeldLeavePending.add(LEAVER.occupancy_id);
    engine.nextHandNotBeforeMs = Date.now() + 1500;
    engine.preparedLeavePending = null;
    engine.canSkipRedundantPreDealLeaveSweep = () => false;
    engine.acquireSeatBoundary = async () => () => {};
    engine.runDeferredBankTheWinExits = async () => {};
    engine.pendingAddOns = new Map();
    engine.pendingAddOnSweepNeeded = false;
    engine.ensurePreparedHandNumber = () => {};
    engine.prefetchF06HandState = () => {};
    engine.readNextHandInputs = async () => engine.seatedPlayers;
    engine.isInCompletionPresentationHold = () => false;
    engine.withStepBudget = (_name: string, _ms: number, task: Promise<unknown>) => task;
    engine.isNextHandPaused = () => false;
    return engine;
  }

  it.each([false, true])(
    'gives the manifest the table lock first even with a slow exit (Lightning enabled %s)',
    async (lightning) => {
      const money = mockDatabase(SCENARIOS[1]);
      const engine = continuingTable(lightning);
      engine.startHeldDepartureCashout(LEAVER.user_id, LEAVER.occupancy_id);
      let ready = false;
      const prep = engine.prepareNextHand().then(() => {
        ready = true;
      });
      await vi.advanceTimersByTimeAsync(120);
      expect(money).toHaveLength(0);
      expect(ready).toBe(true);
      await prep;
      expect(await engine.takePreparedLeavePending()).toEqual([]);
      expect(engine.hasSettlementInFlight()).toBe(true);
      expect(isDepartureCashoutInFlight(LEAVER.occupancy_id)).toBe(true);
      await processLeavePending(TABLE, 'club');
      expect(money).toHaveLength(0);
      const players = engine.seatedPlayers.slice(1).map((p: PendingLeaveSeat) => ({
        ...p,
        seat_id: p.occupancy_id,
        seat_joined_at: '2026-12-20T10:00:00Z',
      }));
      engine.preparedHandNumberValue = { n: 62952640 };
      engine.getEngineLeaseAuthority = () => ({
        verified: true,
        generation: '70000000-0000-4000-8000-000000000009',
      });
      let answer!: (value: unknown) => void;
      vi.mocked(supabase.rpc).mockImplementationOnce(
        (() =>
          new Promise((resolve) => {
            answer = resolve;
          })) as any
      );
      engine.prepareCashHandManifest(players);
      await vi.advanceTimersByTimeAsync(110);
      expect(money).toHaveLength(0);
      answer({
        data: { version: 1, manifest_id: '60000000-0000-4000-8000-000000000009' },
        error: null,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(money).toHaveLength(1);
      expect(engine.isCashoutOutcomeUnconfirmed(LEAVER.occupancy_id)).toBe(true);
      await vi.advanceTimersByTimeAsync(5800);
      expect(money).toHaveLength(1);
      expect(engine.hasSettlementInFlight()).toBe(false);
      expect(engine.seatedPlayers).toHaveLength(2);
      expect(engine.hub.emitEvent).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    [false, false, 313],
    [false, true, 1490],
    [true, true, 5001],
    [true, false, 5001],
  ] as const)(
    'preserves one exit after settlement outlives the push (Lightning %s, held %s, elapsed %d)',
    async (lightning, held, elapsed) => {
      const money = mockDatabase({ ...SCENARIOS[0], latencyMs: 3986 });
      const engine = continuingTable(lightning);
      if (!held) {
        engine.heldDepartures.clear();
        engine.confirmedHeldLeavePending.clear();
      }
      // #62990841: the 5,563 ms rebuy outlasted the 5,250 ms push.
      // A longer decision can use the entire rest before preparation starts.
      await vi.advanceTimersByTimeAsync(elapsed);
      const settlement = engine.readCashHandDepartures();
      await vi.advanceTimersByTimeAsync(0);
      expect(money).toHaveLength(0);
      expect((await settlement).departuresStillSettling).toBe(true);
      expect(engine.canSkipRedundantPreDealLeaveSweep()).toBe(false);
      await vi.advanceTimersByTimeAsync(Math.max(0, 1100 - elapsed));
      await engine.prepareNextHand();
      expect(await engine.takePreparedLeavePending()).toEqual([]);
      expect(isDepartureCashoutInFlight(LEAVER.occupancy_id)).toBe(true);
      await vi.advanceTimersByTimeAsync(220);
      expect(money).toHaveLength(0);
      engine.releaseManifestExits();
      await vi.advanceTimersByTimeAsync(0);
      expect(money).toHaveLength(1);
      await processLeavePending(TABLE, 'club');
      await vi.advanceTimersByTimeAsync(3986);
      expect(money).toHaveLength(1);
      expect(engine.hasSettlementInFlight()).toBe(false);
      expect(engine.seatedPlayers).toHaveLength(2);
      expect(engine.hub.emitEvent).toHaveBeenCalledTimes(held ? 1 : 0);
      expect(engine.heldDepartures.size).toBe(0);
    }
  );

  it.each(['paused', 'idle', 'replaced', 'presettled', 'unknown mode'] as const)(
    'keeps the ordinary settlement path when the next deal cannot own this exit (%s)',
    async (reason) => {
      const engine = continuingTable(false);
      engine.heldDepartures.clear();
      engine.confirmedHeldLeavePending.clear();
      if (reason === 'paused') engine.isNextHandPaused = () => true;
      if (reason === 'idle') engine.nextHandNotBeforeMs = null;
      if (reason === 'replaced') engine.seatedPlayers[0].occupancy_id = 'replacement';
      if (reason === 'presettled')
        engine.heldDepartureCashouts.set(LEAVER.occupancy_id, Promise.resolve(true));
      if (reason === 'unknown mode') engine.clusterLightningEnabled = null;
      expect(engine.deferSettlementExitForDeal(LEAVER.user_id, LEAVER.occupancy_id)).toBe(false);
      expect(engine.heldDepartures.size).toBe(0);
      expect(engine.confirmedHeldLeavePending.size).toBe(0);
    }
  );

  it('does not strand a late exit when the roster never reaches a manifest', async () => {
    const money = mockDatabase(SCENARIOS[0]);
    const engine = continuingTable(false);
    await vi.advanceTimersByTimeAsync(5001);
    const sweep = engine.takePreparedLeavePending();
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    expect(money).toHaveLength(0);
    expect(await sweep).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(money).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(engine.hasSettlementInFlight()).toBe(false);
  });

  it.each(['retired', 'replaced', 'withdrawn', 'clock'] as const)(
    'does not send a queued departure after its authority changes (%s)',
    async (reason) => {
      const money = mockDatabase(SCENARIOS[0]);
      const engine = continuingTable(false);
      await engine.prepareNextHand();
      if (reason === 'retired') engine.lifecycleCanMutate.mockReturnValue(false);
      if (reason === 'replaced') engine.seatedPlayers[0].occupancy_id = 'new-chair';
      if (reason === 'withdrawn') engine.seatedPlayers[0].leave_pending = false;
      if (reason === 'clock') engine.leaveHeldByClock.set(LEAVER.user_id, LEAVER.occupancy_id);
      await vi.advanceTimersByTimeAsync(1800);
      expect(money).toHaveLength(0);
      expect(engine.hasSettlementInFlight()).toBe(false);
      expect(engine.hub.emitEvent).not.toHaveBeenCalled();
    }
  );

  it.each(['clock', 'lightning', 'failure'] as const)(
    'the post-add-on sweep preserves a late %s outcome even without a manifest',
    async (kind) => {
      const scenario =
        kind === 'clock'
          ? SCENARIOS[4]
          : kind === 'failure'
            ? SCENARIOS[3]
            : {
                name: kind,
                latencyMs: 450,
                answer: () => ({ data: null, error: { message: 'LIGHTNING_HAND_IN_PROGRESS' } }),
              };
      const money = mockDatabase(scenario);
      const engine = continuingTable(true);
      expect(await engine.takePreparedLeavePending()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1499);
      expect(money).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(money).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(scenario.latencyMs);
      expect(engine.hasSettlementInFlight()).toBe(false);
      expect(engine.hub.emitEvent).not.toHaveBeenCalled();
      expect(engine.seatedPlayers).toHaveLength(3);
      expect(engine.isCashoutOutcomeUnconfirmed(LEAVER.occupancy_id)).toBe(kind === 'failure');
      expect(engine.lightningDeferredLeaves.has(LEAVER.user_id)).toBe(kind === 'lightning');
      expect(engine.onLeaveRefusedAtSettlement).toHaveBeenCalledTimes(kind === 'clock' ? 1 : 0);
    }
  );

  it('does not queue an anchor, an unknown cluster, a held leave, or the last opponent', () => {
    const engine = continuingTable(true);
    expect(engine.canPrioritizeCashManifest(LEAVER.user_id)).toBe(true);
    engine.dealingHaltLock = true;
    expect(engine.canPrioritizeCashManifest(LEAVER.user_id)).toBe(false);
    engine.dealingHaltLock = false;
    engine.clusterLightningEnabled = null;
    expect(engine.canPrioritizeCashManifest(LEAVER.user_id)).toBe(false);
    engine.clusterLightningEnabled = false;
    engine.leaveHeldByClock.set(LEAVER.user_id, LEAVER.occupancy_id);
    expect(engine.canPrioritizeCashManifest(LEAVER.user_id)).toBe(false);
    engine.leaveHeldByClock.clear();
    engine.seatedPlayers.pop();
    expect(engine.canPrioritizeCashManifest(LEAVER.user_id)).toBe(false);
  });

  it('charges enumeration to the same wait when the known exit already started', async () => {
    const money = mockDatabase(SCENARIOS[1]);
    vi.mocked(supabase.from).mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          eq: () => ({
            is: () =>
              new Promise((resolve) =>
                setTimeout(() => resolve({ data: [LEAVER], error: null }), 450)
              ),
          }),
        }),
      }),
    } as any);
    const engine = cashTable('bounded');
    let released = false;
    const sweep = processLeavePending(
      TABLE,
      'club',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [LEAVER],
      engine.departureDealWait()
    ).then(() => {
      released = true;
    });
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    expect(released).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const byDeadline = released;
    await vi.advanceTimersByTimeAsync(5800);
    await sweep;
    expect(money).toHaveLength(1);
    expect(byDeadline).toBe(true);
  });

  it("the dealing loop's own sweep is bounded the same way", async () => {
    const money = mockDatabase(SCENARIOS[1]);
    const engine = cashTable('bounded');
    engine.preparedLeavePending = null;
    engine.canSkipRedundantPreDealLeaveSweep = () => false;
    const prepared = engine.takePreparedLeavePending();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(await prepared).toEqual([]);
    expect(engine.isCashoutOutcomeUnconfirmed(LEAVER.occupancy_id)).toBe(true);
    await vi.advanceTimersByTimeAsync(SCENARIOS[1].latencyMs);
    expect(money).toHaveLength(1);
    expect(engine.seatedPlayers.map((p: any) => p.user_id)).toEqual([STAYER.user_id]);
  });

  it('a fast cash-out keeps the order exactly as today: reported in the returned list', async () => {
    mockDatabase(SCENARIOS[0]);
    const departed: string[] = [];
    const late = vi.fn();
    const out = processLeavePending(
      TABLE,
      'club',
      undefined,
      (uid) => departed.push(uid),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { dealWaitMs: WAIT_MS, onDetached: late, onDetachedWork: late, onLateDeparted: late }
    );
    await vi.advanceTimersByTimeAsync(SCENARIOS[0].latencyMs);
    expect(await out).toEqual([{ userId: LEAVER.user_id, occupancyId: LEAVER.occupancy_id }]);
    expect(departed).toEqual([LEAVER.user_id]);
    expect(late).not.toHaveBeenCalled();
  });

  it.each([
    ['a tournament table', { isTournamentTable: () => true }],
    ['a halted table', { dealingHaltLock: true }],
    ['a Lightning game', { clusterLightningEnabled: true }],
    ['a game whose Lightning switch is unread', { clusterLightningEnabled: null }],
  ])('%s keeps waiting for every cash-out', (_name, overrides) => {
    const engine = cashTable('bounded');
    Object.assign(engine, overrides);
    expect(engine.departureDealWait()).toBeUndefined();
  });

  it('the bound is 1.5 s and every deal-path sweep passes it (static pin)', () => {
    expect((ServerTableEngineBase as any).DEPARTURE_DEAL_WAIT_MS).toBe(WAIT_MS);
    const dealing = readFileSync(resolve(__dirname, 'ServerTableEngineDealing.ts'), 'utf8');
    const settlement = readFileSync(resolve(__dirname, 'ServerTableEngineSettlement.ts'), 'utf8');
    const prepare = dealing.slice(
      dealing.indexOf('protected async prepareNextHand()'),
      dealing.indexOf('protected ensurePreparedHandNumber()')
    );
    expect(prepare).toContain('haltedSweep ? undefined : this.departureDealWait()');
    expect(prepare).toMatch(/\[knownLeaving\.length > 0 \? knownLeaving : undefined, dealWait\]/);
    const take = dealing.slice(dealing.indexOf('protected async takePreparedLeavePending()'));
    expect(take.slice(0, take.indexOf('\n  }\n'))).toContain(
      'const dealWait = this.departureDealWait();'
    );
    const read = settlement.slice(settlement.indexOf('protected async readCashHandDepartures('));
    expect(read).toContain('const dealWait = this.departureDealWait(');
    expect(read).toContain(
      '...((dealWait ? [undefined, dealWait] : []) as LeavePendingTrailingArgs)'
    );
    // Moves land after the leavers: never while one is still settling.
    const step = settlement.slice(
      settlement.indexOf("await runStep('leave_pending', true"),
      settlement.indexOf('this.markPostHandLeaveSweepClean(leaveSignalGenAtSweepStart);')
    );
    expect(step.indexOf('if (departuresStillSettling) return;')).toBeGreaterThan(-1);
    expect(step.indexOf('if (departuresStillSettling) return;')).toBeLessThan(
      step.indexOf('await this.executePendingSeatMoves(')
    );
  });
});
