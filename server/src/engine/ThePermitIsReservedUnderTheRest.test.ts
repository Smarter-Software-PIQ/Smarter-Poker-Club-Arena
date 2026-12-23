/**
 * THE F06 PERMIT IS RESERVED UNDER THE REST (hand delay, 2026-11-18).
 *
 * Dan 2026-11-17: finish a hand, move the button and start the next in under
 * a second, two at most; 2026-11-18: "i just don't want any 'un intended
 * delays'". A tournament table spent about 0.54 s after the 1.5 s rest on the
 * F06 state read and fn_f06_begin_hand. It now reserves inside the last
 * F06_RESERVE_LEAD_MS of the rest, then finishes the rest, re-applies the last
 * look and only then builds, retains and starts the hand.
 *
 * 2026-11-19: the seq-0 save of the prepared original moved under the rest
 * too; the rest ends after the save (runOriginalController).
 *
 * Pinned here, on the real dealHand, the real F06HandPermit and an RPC fake
 * that keeps SQL's one-reserved-permit-per-table rule:
 *   - the reservation and the save happen before the rest ends, the hand
 *     never before it;
 *   - every hold (maintenance, hand-for-hand, balancing move, final-table
 *     deal, terminal close-out, weekly payout, admin, Cluster halt, a stop)
 *     that stands before the build releases the permit exactly once through
 *     fn_f06_cancel_prepared_hand, and one that arrives after the save
 *     releases the saved original exactly once through
 *     fn_f06_cancel_retained_prepared_hand - never an engine fence;
 *   - a lost retained release is replayed with the same identity; one that
 *     cannot be proved keeps the old custody (fence while running, capsule
 *     left for the successor on a stop);
 *   - a lost release is finished by the next attempt, never a second permit;
 *   - a begin refused for a named reason (source_excluded) frees the slot,
 *     and the next attempt begins fresh instead of replaying the refusal;
 *   - a table without F06 admission (cash) is untouched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: () => {
      throw new Error('Unexpected database write');
    },
    rpc: () => {
      throw new Error('Unexpected database RPC');
    },
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../services/engineAlerts.js', () => ({
  raiseEngineAlert: vi.fn(async () => true),
  resolveEngineAlert: vi.fn(async () => true),
  firingFingerprints: vi.fn(() => []),
}));
import { retainHandContinuation } from '../services/supabase/handContinuation.js';
import { disposeEngines, fixture } from './f06RestDealFixture.test-support.js';

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
});

async function runWithFakeTimers<T>(work: Promise<T>, stepMs = 10, maxSteps = 600): Promise<T> {
  let settled = false;
  let value!: T;
  let error: unknown;
  let rejected = false;
  work.then(
    (v) => {
      settled = true;
      value = v;
    },
    (e) => {
      settled = true;
      rejected = true;
      error = e;
    }
  );
  for (let i = 0; i < maxSteps && !settled; i++) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  if (!settled) throw new Error('fake-timer work did not settle');
  if (rejected) throw error;
  return value;
}

async function dealsTheNextHandWithFakeTimers(f: ReturnType<typeof fixture>, stepMs = 10) {
  const deal = f.engine.dealHand(f.seats);
  for (let i = 0; i < 600 && f.started.mock.calls.length === 0; i++) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  expect(f.started).toHaveBeenCalledOnce();
  f.engine.activeHandWaitRelease?.release('fixture_done');
  await runWithFakeTimers(deal, stepMs);
}

afterEach(() => {
  disposeEngines();
  vi.useRealTimers();
});

const HOLDS: Array<[string, (engine: any) => void]> = [
  ['the maintenance break', (e) => e.pauseForMaintenance(300_000)],
  [
    'a hand-for-hand round',
    (e) => {
      e.handForHandPaused = true;
      e.holdBeforeNextHand = true;
    },
  ],
  ['a balancing move', (e) => e.tournamentMovePauseOwners.add('move-1')],
  ['a final-table deal', (e) => (e.finalTableDealPaused = true)],
  ['a terminal close-out', (e) => (e.terminalCloseoutPaused = true)],
  ['a weekly payout', (e) => e.weeklyPayoutPauseOwners.add('weekly-1')],
  ['an admin pause', (e) => (e.adminPauseLock = true)],
  ['a Cluster dealing halt', (e) => (e.dealingHaltLock = true)],
  ['an engine stop', (e) => (e.running = false)],
];

describe('the F06 permit is reserved under the rest', () => {
  it('only a tournament table with F06 admission reserves under the rest', () => {
    const f = fixture();
    expect(f.engine.reservesPermitUnderTheRest()).toBe(true);
    f.engine.tableInfo = { ...f.engine.tableInfo, game_type: 'cash', tournament_id: null };
    expect(f.engine.reservesPermitUnderTheRest()).toBe(false);
  });

  it('reserves before the rest ends and starts the hand only after it', async () => {
    const f = fixture();
    const restEndsAt = await runWithFakeTimers(f.armRestAndLead(1300));
    // The lead stopped about F06_RESERVE_LEAD_MS short of the rest.
    expect(restEndsAt - Date.now()).toBeGreaterThan(800);
    await dealsTheNextHandWithFakeTimers(f);
    expect(f.beginAt).toHaveLength(1);
    expect(f.beginAt[0]).toBeLessThan(restEndsAt - 500);
    expect(f.startedAt[0]).toBeGreaterThanOrEqual(restEndsAt);
    // The blind read rode the lead and was awaited before the controller.
    expect(f.engine.refreshBlinds).toHaveBeenCalledOnce();
    expect(f.engine.restBlindRead).toBeNull();
    expect(f.cancels()).toBe(0);
    expect(f.engine.dealAbandonedAtRestEnd).toBe(false);
  });

  it('copies accounting once per retained batch and still stores complete recovery data', async () => {
    const f = fixture();
    const captures = vi.spyOn(f.engine, 'captureContinuationAccounting');
    await runWithFakeTimers(f.armRestAndLead(1100));
    await dealsTheNextHandWithFakeTimers(f);
    const writes = f.engine.retainOriginalBatch.mock.calls.map((args: any[]) => args[2]);
    expect(writes.map((b: any) => b.sequence)).toEqual([0, 1]);
    for (const batch of writes) {
      expect(batch.engine.fields.currentHandPotSize).toBe(0);
      expect(batch.engine.timeBankMeta).toBeInstanceOf(Map);
      expect(batch.engine.timeBanks.map((bank: any) => bank.userId)).toEqual(
        f.seats.map((seat) => seat.user_id)
      );
      expect(batch.engine.disconnectStates).toBeDefined();
      expect(batch.engine.timeBankDebits).toBeDefined();
      expect(batch.engine.fields.currentHandWinnerIds).not.toBe(f.engine.currentHandWinnerIds);
    }
    expect(captures).toHaveBeenCalledTimes(writes.length);
  });

  // A stop during fn_f06_begin_hand is the reservation's own fence
  // (f06_dealer_fenced, stop custody); every other owner is read here.
  it.each([false, true])(
    'parks during reservation without replaying a showdown or sleeping on a break (excluded=%s)',
    async (excluded) => {
      const f = fixture({
        onBegin: () => f.engine.tournamentMovePauseOwners.add('move'),
        refuseBegin: excluded ? { 1: 'source_excluded' } : {},
      });
      const e = f.engine;
      const cadence = { hold_ms: 4750, rest_ms: 1500, rebuy_pause_ms: 0, bets_sweep_owed: true };
      e.pendingPriorHandCadence = cadence;
      e.currentHandShowdownResults = [{}, {}];
      e.knownPlayerIds = new Set(f.seats.map((p) => p.user_id));
      e.dealingLoopFirstIteration = false;
      e.prepareNextHand = async () => f.seats;
      e.startPreDealReadOverlap = () => {};
      e.passOperatorFloorBoundary = async () => false;
      e.adoptMovedPresence = async () => true;
      e.restoreSitOutsFromSeats = () => {};
      e.evictExpiredSitOuts = async () => {};
      e.announcePendingSeatMoves = async () => true;
      e.hasOpenBountyReveal = () => false;
      e.awaitHandCompletionDisplay = vi.fn(async () => {});
      e.broadcastCurrentState = vi.fn();
      e.onPauseReady(() => {
        e.running = false;
        e.handForHandResolve?.();
      });
      e.armNextHandRest(1500);
      const deadline = e.nextHandNotBeforeMs;
      await runWithFakeTimers(e.dealingLoop());
      expect(Date.now()).toBeLessThan(deadline);
      expect(e.consecutiveErrors).toBe(0);
      expect(f.cancels()).toBe(excluded ? 0 : 1);
      expect(f.started).not.toHaveBeenCalled();
      expect(e.awaitHandCompletionDisplay).not.toHaveBeenCalled();
      expect(e.nextHandNotBeforeMs).toBe(deadline);
      expect(e.pendingPriorHandCadence).toBe(cadence);
    }
  );

  it('an unpriced Diamond deal yields after unlocking and never claims a hand', async () => {
    const f = fixture();
    const e = f.engine;
    e.tableInfo = {
      ...e.tableInfo,
      game_type: 'cash',
      tournament_id: null,
      arena: { asset: 'diamonds' },
    };
    const unlock = vi.fn();
    e.acquireSeatBoundary = async () => unlock;
    e.sleep = vi.fn(async () => {
      expect(unlock).toHaveBeenCalledOnce();
      expect(e.f06HandPreparation).toBeNull();
    });
    await e.dealHand(f.seats);
    expect(e.dealAbandonedAtRestEnd).toBe(true);
    expect(e.sleep).toHaveBeenCalledOnce();
    expect(e.sleep.mock.calls[0][0]).toBeGreaterThan(0);
    expect(f.beginAt).toEqual([]);
    expect(f.started).not.toHaveBeenCalled();
  });

  it.each(['cash', 'tournament'])(
    'a stale %s roster never earns a completion hold',
    async (mode) => {
      const f = fixture();
      if (mode === 'cash')
        f.engine.tableInfo = { ...f.engine.tableInfo, game_type: 'cash', tournament_id: null };
      f.engine.seatedPlayers = [];
      await runWithFakeTimers(f.engine.dealHand(f.seats));
      expect(f.engine.dealAbandonedAtRestEnd).toBe(true);
      expect(f.beginAt).toHaveLength(0);
      expect(f.started).not.toHaveBeenCalled();
    }
  );

  it.each(HOLDS.filter(([name]) => name !== 'an engine stop'))(
    '%s standing at the reservation deals nothing, saves nothing and releases the permit exactly once',
    async (_name, hold) => {
      // Applied while fn_f06_begin_hand is in flight: no build, no save.
      const f = fixture({ onBegin: () => hold(f.engine) });
      await runWithFakeTimers(f.armRestAndLead(1100));
      await runWithFakeTimers(f.engine.dealHand(f.seats));
      expect(f.started).not.toHaveBeenCalled();
      expect(f.retainedAt).toEqual([]);
      expect(f.engine.dealAbandonedAtRestEnd).toBe(true);
      expect(f.cancels()).toBe(1);
      expect(f.retainedCancels()).toBe(0);
      expect([...f.db.values()].map((row) => row.state)).toEqual(['never_started']);
      expect(f.reserved()).toEqual([]);
      expect(f.engine.f06PermitPhase()).toBe('none');
      expect(f.killed).not.toHaveBeenCalled();
      expect(f.engine.handCount).toBe(0);
    }
  );

  it.each(HOLDS)(
    '%s arriving after the save, inside the remaining rest, releases the saved original exactly once',
    async (_name, hold) => {
      // Applied after the reservation and the seq-0 save, while the rest runs.
      const f = fixture({ onBegin: () => void setTimeout(() => hold(f.engine), 100) });
      await runWithFakeTimers(f.armRestAndLead(1100));
      await runWithFakeTimers(f.engine.dealHand(f.seats));
      expect(f.started).not.toHaveBeenCalled();
      expect(f.retainedAt).toHaveLength(1);
      expect(f.engine.dealAbandonedAtRestEnd).toBe(true);
      expect(f.retainedCancels()).toBe(1);
      expect(f.cancels()).toBe(0);
      // No strand: the capsule is gone and nothing holds the table.
      expect([...f.capsules.keys()]).toEqual([]);
      expect(f.engine.retainedPreparedOriginalController).toBeNull();
      expect(f.engine.handController).toBeNull();
      expect(f.killed).not.toHaveBeenCalled();
      expect([...f.db.values()].map((row) => row.state)).toEqual(['never_started']);
      expect(f.reserved()).toEqual([]);
      expect(f.engine.f06PermitPhase()).toBe('none');
      // A planned stop, not a recovery event.
      expect(f.recorded).not.toHaveBeenCalledWith(
        'unstarted_hand_permit_released',
        expect.anything()
      );
      // The hand number rewinds to the last completed hand.
      expect(f.engine.handCount).toBe(0);
    }
  );

  it('a saved original whose release reply is lost is released by the exact replay', async () => {
    const f = fixture({
      loseRetainedCancelReply: 1,
      onBegin: (n) => {
        if (n === 1) setTimeout(() => (f.engine.adminPauseLock = true), 100);
      },
    });
    const cadence = { hold_ms: 4750, rest_ms: 1500, rebuy_pause_ms: 0, bets_sweep_owed: true };
    f.engine.pendingPriorHandCadence = cadence;
    await runWithFakeTimers(f.armRestAndLead(1100));
    await runWithFakeTimers(f.engine.dealHand(f.seats));
    expect(f.started).not.toHaveBeenCalled();
    expect(f.engine.pendingPriorHandCadence).toBe(cadence);
    expect(f.engine.handsDealtThisSession).toBe(0);
    const calls = f.rpc.mock.calls.filter(([n]) => n === 'fn_f06_cancel_retained_prepared_hand');
    expect(calls).toHaveLength(2);
    expect(calls[1][1]).toEqual(calls[0][1]);
    expect([...f.db.values()].map((row) => row.state)).toEqual(['never_started']);
    expect(f.engine.f06PermitPhase()).toBe('none');
    expect(f.killed).not.toHaveBeenCalled();
    f.engine.adminPauseLock = false;
    await dealsTheNextHandWithFakeTimers(f);
    expect(f.engine.currentHandCadence).toBe(cadence);
    expect(f.engine.pendingPriorHandCadence).toBeNull();
    expect(f.engine.handsDealtThisSession).toBe(1);
    expect([...f.db.values()].map((row) => row.state)).toEqual(['never_started', 'reserved']);
  });

  /*
   * ONE REFUSED HAND NEVER STOPS A TOURNAMENT (2026-12-22). The database
   * refuses the first save when a dealt player has been moved. That refusal
   * used to fence the table and hand the whole event to a successor; thirteen
   * of them stopped entire Free Buy fields for up to three minutes each.
   */
  function refuseFirstSaves(f: ReturnType<typeof fixture>, times: number, code = '55000') {
    const save = f.engine.retainOriginalBatch;
    let refused = 0;
    f.engine.retainOriginalBatch = async (original: any, seats: any, batch: any, meta: any) => {
      if (batch.sequence !== 0 || refused >= times) return save(original, seats, batch, meta);
      refused++;
      await retainHandContinuation(
        original,
        original.lease_generation,
        seats,
        batch,
        () => true,
        async () => ({ data: null, error: { code, message: 'HAND_CONTINUATION_ROSTER_CHANGED' } }),
        async () => {}
      );
    };
  }

  it('a hand the database refuses to save is released, and the table deals the next one', async () => {
    const f = fixture();
    refuseFirstSaves(f, 1);
    await runWithFakeTimers(f.armRestAndLead(1100));
    await runWithFakeTimers(f.engine.dealHand(f.seats));
    expect(f.started).not.toHaveBeenCalled();
    expect(f.killed).not.toHaveBeenCalled();
    // The loop's signal to go round: read the seats again and deal.
    expect(f.engine.dealAbandonedAtRestEnd).toBe(true);
    expect(f.retainedCancels()).toBe(1);
    expect(f.engine.f06PermitPhase()).toBe('none');
    expect(f.engine.handCount).toBe(0);
    await dealsTheNextHandWithFakeTimers(f);
    expect(f.killed).not.toHaveBeenCalled();
    expect([...f.db.values()].map((row) => row.state)).toEqual(['never_started', 'reserved']);
    // A saved hand clears the count, so refusals hours apart never add up.
    expect(f.engine.refusedOriginalsInARow).toBe(0);
  });

  it('a table refused three times running keeps the fence', async () => {
    const f = fixture();
    refuseFirstSaves(f, 9);
    for (let deal = 1; deal <= 3; deal++) {
      expect(f.killed).not.toHaveBeenCalled();
      await runWithFakeTimers(f.engine.dealHand(f.seats));
    }
    expect(f.started).not.toHaveBeenCalled();
    expect(f.killed).toHaveBeenCalledTimes(1);
    expect(f.killed.mock.calls[0][0]).toBe('hand_continuation_unproven');
  });

  it('a refusal about who may write, not what was dealt, keeps the fence', async () => {
    const f = fixture();
    refuseFirstSaves(f, 1, '42501');
    await runWithFakeTimers(f.engine.dealHand(f.seats));
    expect(f.killed.mock.calls[0][0]).toBe('hand_continuation_unproven');
    expect(f.retainedCancels()).toBe(0);
  });

  it('a refused hand whose release SQL also refuses keeps the fence', async () => {
    const f = fixture({ refuseRetainedCancel: true });
    refuseFirstSaves(f, 1);
    await runWithFakeTimers(f.engine.dealHand(f.seats));
    expect(f.killed).toHaveBeenCalledWith('retained_original_start_unproven');
    expect(f.started).not.toHaveBeenCalled();
  });

  it('a saved original whose release SQL refuses keeps the old custody: fenced while running', async () => {
    const f = fixture({
      refuseRetainedCancel: true,
      onBegin: () => void setTimeout(() => (f.engine.adminPauseLock = true), 100),
    });
    await runWithFakeTimers(f.armRestAndLead(1100));
    await runWithFakeTimers(f.engine.dealHand(f.seats));
    expect(f.started).not.toHaveBeenCalled();
    expect(f.killed).toHaveBeenCalledWith('retained_original_start_unproven');
    expect([...f.capsules.keys()]).toHaveLength(1);
    expect(f.reserved()).toHaveLength(1);
  });

  it('a stop whose release SQL refuses leaves the capsule for the successor, unfenced', async () => {
    const f = fixture({
      refuseRetainedCancel: true,
      onBegin: () => void setTimeout(() => (f.engine.running = false), 100),
    });
    await runWithFakeTimers(f.armRestAndLead(1100));
    await runWithFakeTimers(f.engine.dealHand(f.seats));
    expect(f.started).not.toHaveBeenCalled();
    expect(f.killed).not.toHaveBeenCalled();
    expect([...f.capsules.keys()]).toHaveLength(1);
    expect(f.engine.f06PermitPhase()).toBe('attempted');
  });

  it('a hold that meets a saved original past the last look is released, not fenced', async () => {
    const f = fixture();
    await runWithFakeTimers(f.armRestAndLead(400));
    // A financial start boundary held past the rest: the hold lands after
    // the last look and before the start, the old fence site.
    let releaseStart: () => void = () => {};
    const gate = new Promise<void>((r) => (releaseStart = r));
    const original = f.engine.acquireFinancialControllerStart.bind(f.engine);
    let reached = false;
    f.engine.acquireFinancialControllerStart = async () => {
      reached = true;
      await gate;
      return original();
    };
    const deal = f.engine.dealHand(f.seats);
    for (let i = 0; i < 200 && !reached; i++) {
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(reached).toBe(true);
    f.engine.dealingHaltLock = true;
    releaseStart();
    await runWithFakeTimers(deal);
    expect(f.started).not.toHaveBeenCalled();
    expect(f.retainedCancels()).toBe(1);
    expect(f.killed).not.toHaveBeenCalled();
    expect([...f.db.values()].map((row) => row.state)).toEqual(['never_started']);
  });

  it('a release whose reply is lost is finished by the next attempt before any new permit', async () => {
    const f = fixture({
      loseCancelReply: 1,
      onBegin: (n) => {
        if (n === 1) f.engine.adminPauseLock = true;
      },
    });
    await runWithFakeTimers(f.armRestAndLead(1100));
    // The same pause path as a hold that arrives after the reservation always
    // had: the lost receipt surfaces to the loop's error handling, and the
    // permit stays held as a positive cancellation intent - never re-begun.
    await expect(runWithFakeTimers(f.engine.dealHand(f.seats))).rejects.toThrow(
      'f06_prepared_cancellation_unknown'
    );
    expect(f.started).not.toHaveBeenCalled();
    expect(f.engine.f06PermitPhase()).toBe('terminated');
    expect(f.engine.hasUnresolvedF06Preparation()).toBe(true);
    f.engine.adminPauseLock = false;
    await dealsTheNextHandWithFakeTimers(f);
    const names = f.rpc.mock.calls.map(([name]) => name);
    expect(names).toEqual([
      'fn_f06_begin_hand',
      'fn_f06_cancel_prepared_hand', // committed, reply lost
      'fn_f06_cancel_prepared_hand', // the exact replay, at the top of the next attempt
      'fn_f06_begin_hand',
    ]);
    const [first, replay] = f.rpc.mock.calls.filter(([n]) => n === 'fn_f06_cancel_prepared_hand');
    expect(replay[1]).toEqual(first[1]);
    expect([...f.db.values()].map((row) => row.state)).toEqual(['never_started', 'reserved']);
  });

  it('a begin refused for a named reason frees the slot and the next attempt begins fresh', async () => {
    const f = fixture({ refuseBegin: { 1: 'source_excluded' } });
    await runWithFakeTimers(f.armRestAndLead(1100));
    await expect(runWithFakeTimers(f.engine.dealHand(f.seats))).rejects.toThrow(
      'f06_begin_refused:source_excluded'
    );
    expect(f.engine.f06PermitPhase()).toBe('none');
    expect(f.cancels()).toBe(0); // Nothing was reserved; nothing to release.
    // The armed rest the attempt never finished stays for the loop; its blind
    // read is dropped so the next rest reads the level fresh.
    expect(f.engine.restFinishesInsideDeal).toBe(false);
    expect(f.engine.restBlindRead).toBeNull();
    await dealsTheNextHandWithFakeTimers(f);
    expect(f.rpc.mock.calls.map(([name]) => name)).toEqual([
      'fn_f06_begin_hand', // refused: source_excluded, no row
      'fn_f06_begin_hand', // a fresh permit, not a replay of the refused one
    ]);
    const [a, b] = f.rpc.mock.calls.map(([, input]) => input.p_permit_id);
    expect(a).not.toBe(b);
  });

  it('a table that does not reserve under the rest is dealt exactly as before', async () => {
    const f = fixture();
    f.engine.nextHandNotBeforeMs = Date.now() + 400;
    await runWithFakeTimers(f.engine.awaitNextHandRest());
    const restWaitedTo = Date.now();
    await dealsTheNextHandWithFakeTimers(f);
    expect(f.beginAt[0]).toBeGreaterThanOrEqual(restWaitedTo);
    expect(f.engine.dealAbandonedAtRestEnd).toBe(false);
  });
});

describe('a cancelled preparation never advances positions', () => {
  function pausedOnFirstSave() {
    const f = fixture({
      onBegin: (n) => {
        if (n === 1)
          setTimeout(() => {
            f.engine.adminPauseLock = true;
          }, 100);
      },
    });
    return f;
  }

  it('keeps the drawn Spin button and the original roster until the first real hand', async () => {
    const f = pausedOnFirstSave();
    const e = f.engine;
    e.setFirstButtonSeat(2);
    e.mustPostBB.add('u3');
    await runWithFakeTimers(f.armRestAndLead(1100));
    await runWithFakeTimers(e.dealHand(f.seats));
    expect(f.retainedCancels()).toBe(1);
    expect(e.forcedFirstButtonSeat).toBe(2);
    expect(e.lastButtonSeat).toBe(0);
    expect(e.previousHandOccupants.size).toBe(0);
    expect(e.dealtInUserIds.size).toBe(0);
    expect(e.mustPostBB.has('u3')).toBe(true);
    e.adminPauseLock = false;
    await dealsTheNextHandWithFakeTimers(f);
    expect(e.lastButtonSeat).toBe(2);
    expect(e.forcedFirstButtonSeat).toBeNull();
    expect(e.previousHandOccupants.get(2)).toBe('u2');
    expect(e.dealtInUserIds.size).toBe(3);
    expect(e.mustPostBB.has('u3')).toBe(false);
  });

  it('advances heads-up blinds and awards one orbit only on the actual deal', async () => {
    const f = pausedOnFirstSave();
    const e = f.engine;
    f.seats.pop();
    e.lastButtonSeat = 2;
    e.lastBigBlindSeat = 1;
    e.lastSmallBlindSeat = 2;
    e.dealerSeatIndex = 2;
    const orbit = vi.spyOn(e.timeBankEngine, 'onOrbitComplete');
    await runWithFakeTimers(f.armRestAndLead(1100));
    await runWithFakeTimers(e.dealHand(f.seats));
    expect(f.retainedCancels()).toBe(1);
    expect([e.lastButtonSeat, e.lastBigBlindSeat, e.lastSmallBlindSeat, e.dealerSeatIndex]).toEqual(
      [2, 1, 2, 2]
    );
    expect(orbit).not.toHaveBeenCalled();
    e.adminPauseLock = false;
    await dealsTheNextHandWithFakeTimers(f);
    expect([e.lastButtonSeat, e.lastBigBlindSeat, e.lastSmallBlindSeat, e.dealerSeatIndex]).toEqual(
      [1, 2, 1, 1]
    );
    expect(orbit).toHaveBeenCalledTimes(1);
  });
});
