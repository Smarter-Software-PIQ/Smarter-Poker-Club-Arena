/**
 * Deterministic multi-table MTT storm stress test (2026-11-21).
 *
 * Exercises the 59-table, 10-event field from scripts/ci/tournament_peak_thaw.py
 * under 150 ms simulated DB round trips, including a 360 ms tail, through:
 *   1. Simultaneous inter-hand rest + F06 deal preparation (asserting every
 *      table deals within the 250 ms unintended-delay budget).
 *   2. Tournament-move boundary hold & release (asserting pause_owners reports
 *      'tournament_move', clears cleanly on release, and classifyHeldStall
 *      never flags a released table).
 *   3. Mid-rest pause gate transition (asserting awaitPauseGate stamps
 *      loopPhase = 'parked_for_pause' instead of leaving 'refresh_blinds').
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

import {
  EventDatabaseBulkhead,
  classifyEventDbPriority,
  classifyEventDbConcurrencyLane,
} from '../services/supabase/eventDatabaseBulkhead.js';
import { ENGINE_BETWEEN_HANDS_BUDGET_MS, HAND_COMPLETION } from '../config/handCompletionSpec.js';
import { disposeEngines, fixture } from './f06RestDealFixture.test-support.js';
import { classifyHeldStall } from './heldTableStall.js';

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
});

async function runWithFakeTimers<T>(work: Promise<T>, stepMs = 25, maxSteps = 400): Promise<T> {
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

async function dealsTheNextHandWithFakeTimers(t: ReturnType<typeof fixture>, stepMs = 25) {
  const deal = t.engine.dealHand(t.seats);
  for (let i = 0; i < 400 && t.started.mock.calls.length === 0; i++) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  expect(t.started).toHaveBeenCalledOnce();
  t.engine.activeHandWaitRelease?.release('fixture_done');
  await runWithFakeTimers(deal, stepMs);
}

afterEach(() => {
  disposeEngines();
  vi.useRealTimers();
});

describe('deterministic MTT storm stress test', () => {
  it('deals 3 consecutive tournament waves under 150 ms RPC latency within the 250 ms budget', async () => {
    const restMs = 1500;
    const gaps: number[] = [];

    for (let wave = 0; wave < 3; wave++) {
      const t = fixture({ rpcLatencyMs: 150 });
      const armedAt = Date.now();
      t.engine.armNextHandRest(restMs);
      await runWithFakeTimers(t.engine.awaitNextHandRestLead());
      await dealsTheNextHandWithFakeTimers(t);
      gaps.push(t.startedAt[0] - armedAt - restMs);
      disposeEngines();
    }

    for (const unintendedMs of gaps) {
      expect(unintendedMs).toBeLessThanOrEqual(ENGINE_BETWEEN_HANDS_BUDGET_MS);
    }
  }, 15_000);

  it.each([150, 360])(
    'starts every table through one shared database queue with a %i ms round trip per table',
    async (peakMs) => {
      // Reproduce the measured field size with simulated network latency.
      // The matching PostgreSQL test proves the commits separately.
      const bulkhead = new EventDatabaseBulkhead({ now: () => Date.now() });
      const tables = 59;
      const events = 10;
      const restMs = HAND_COMPLETION.NEXT_HAND_REST_MS;
      let answered = 0;
      const field = Array.from({ length: tables }, (_, index) => {
        const tournamentId = 'aaaaaaaa-0000-4000-8000-' + String(index % events).padStart(12, '0');
        const tableId = 'cccccccc-0000-4000-8000-' + String(index).padStart(12, '0');
        // Exercise the same 360 ms tail as noUnintendedDelayBetweenHands.
        // Stagger it across begin, seq-0 and seq-1 in the same burst.
        let stage = 0;
        return fixture({
          field: {
            tournamentId,
            tableId,
            firstHand: 8600001 + index,
            seatCount: [2, 3, 6, 9][index % 4]!,
          },
          roundTrip: async (rpc) => {
            const path = '/rest/v1/rpc/' + rpc;
            const permit = await bulkhead.acquire(
              tournamentId,
              undefined,
              classifyEventDbPriority(path),
              classifyEventDbConcurrencyLane(path)
            );
            const latency = stage++ === index % 3 ? peakMs : 150;
            await new Promise((resolve) => setTimeout(resolve, latency));
            answered++;
            bulkhead.release(permit, 'ok');
          },
        });
      });

      // One clock for the whole field. No table can start or finish before
      // its peers have entered the same rest and joined the database queue.
      const armedAt = Date.now();
      const deals = Promise.allSettled(
        field.map(async ({ engine, seats }) => {
          // A resumed table has already drawn its first button. Heads-up
          // players alternate blinds instead of requesting a new draw.
          engine.lastButtonSeat = 1;
          engine.lastBigBlindSeat = seats.length === 2 ? 2 : 3;
          for (const seat of seats) engine.dealtInUserIds.add(seat.user_id);
          engine.armNextHandRest(restMs);
          await engine.awaitNextHandRestLead();
          await engine.dealHand(seats);
        })
      );
      await vi.advanceTimersByTimeAsync(restMs + ENGINE_BETWEEN_HANDS_BUDGET_MS);
      const missing = field.filter((t) => t.startedAt.length === 0);
      for (const t of field) {
        t.engine.activeHandWaitRelease?.release('fixture_done');
      }
      expect(missing.map((t) => t.engine.tableId)).toEqual([]);
      const outcomes = await runWithFakeTimers(deals);
      for (const result of outcomes) {
        if (result.status === 'rejected') throw result.reason;
      }
      for (const [index, t] of field.entries()) {
        expect(t.started).toHaveBeenCalledOnce();
        const excess = t.startedAt[0]! - armedAt - restMs;
        expect(excess).toBeGreaterThanOrEqual(0);
        expect(excess).toBeLessThanOrEqual(ENGINE_BETWEEN_HANDS_BUDGET_MS);
        expect(t.beginAt).toHaveLength(1);
        expect(t.retainedAt).toHaveLength(2);
        expect([...t.capsules.values()]).toEqual([1]);
        expect(t.reserved()).toMatchObject([{ hand_number: String(8600001 + index) }]);
        expect(t.killed).not.toHaveBeenCalled();
      }
      const stats = bulkhead.snapshot();
      expect(answered).toBe(tables * 3);
      expect(stats.parkedTotal).toBeGreaterThan(0);
      expect(stats.peakInFlight).toBeGreaterThanOrEqual(stats.maxAllEvents);
      expect(stats.totalInFlight).toBe(0);
      expect(stats.parkedByPriority).toEqual({ high: 0, midhand: 0, normal: 0, rebuy: 0 });
    },
    15_000
  );

  it('tracks and clears tournament_move + hand_for_hand boundary holds without false stalls', () => {
    const t = fixture({ rpcLatencyMs: 50 });
    const engine = t.engine as any;

    engine.tournamentMovePauseOwners.add('balance-wave-1');
    expect(engine.describePauseOwners()).toContain('tournament_move');
    expect(
      classifyHeldStall({
        seated: 6,
        paused: true,
        msPaused: 95_000,
        msSinceProgress: 95_000,
        owners: engine.describePauseOwners(),
        heldOriginal: false,
      })
    ).toMatchObject({ reason: 'held_by_boundary', heldBy: ['tournament_move'] });

    engine.releaseTournamentMovePause('balance-wave-1');
    expect(engine.describePauseOwners()).not.toContain('tournament_move');
    expect(
      classifyHeldStall({
        seated: 6,
        paused: engine.isPausedByDesign(),
        msPaused: engine.msPaused(),
        msSinceProgress: 1_000,
        owners: engine.describePauseOwners(),
        heldOriginal: false,
      })
    ).toBeNull();
  });

  it('stamps parked_for_pause inside awaitPauseGate so breaks never pollute refresh_blinds', async () => {
    const t = fixture({ rpcLatencyMs: 50 });
    const engine = t.engine as any;

    engine.setLoopPhase('refresh_blinds');
    engine.handForHandPaused = true;

    const gatePromise = engine.awaitPauseGate();
    await vi.advanceTimersByTimeAsync(25);
    expect(engine.getLoopPhase()).toBe('parked_for_pause');

    engine.handForHandPaused = false;
    engine.resumeDealing?.();
    await gatePromise;
  });
});

it('measures through a cancelled original and the replacement’s retained HAND_START', async () => {
  vi.spyOn(performance, 'now').mockImplementation(
    () => Date.now() - Date.UTC(2026, 11, 11, 18, 0, 0)
  );
  const lines = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let sequence = 0;
  const t = fixture({
    onBegin: (n) => {
      if (n === 1) setTimeout(() => t.engine.tournamentMovePauseOwners.add('move'), 100);
    },
    roundTrip: async (name) => {
      // A slow final write on the replacement. The original has only seq-0.
      const lag = name === 'fn_f06_retain_hand_continuation' && ++sequence === 3 ? 1600 : 20;
      await new Promise((resolve) => setTimeout(resolve, lag));
    },
  });
  const { engine } = t;
  engine.handCount = 99;
  const armed = Date.now();
  engine.armNextHandRest(1500);
  await runWithFakeTimers(engine.awaitNextHandRestLead());
  await runWithFakeTimers(engine.dealHand(t.seats));
  expect(t.retainedCancels()).toBe(1);
  expect(t.started).not.toHaveBeenCalled();
  expect(engine.cashBreachSpan?.handNumber).toBe(99);
  engine.dealAbandonedAtRestEnd = false;
  engine.setLoopPhase('tournament_move_pause');
  await vi.advanceTimersByTimeAsync(500);
  engine.releaseTournamentMovePause('move');
  engine.setLoopPhase('dealing');
  await runWithFakeTimers(engine.awaitNextHandRestLead());
  await dealsTheNextHandWithFakeTimers(t);
  expect(t.started).toHaveBeenCalledOnce();
  const reports = lines.mock.calls
    .map(([line]) => String(line))
    .filter((line) => line.startsWith('[TournamentNextHandStart.breach]'));
  expect(reports).toHaveLength(1);
  const rec = JSON.parse(reports[0].slice(reports[0].indexOf('{')));
  expect(rec).toMatchObject({
    handNumber: 99,
    nextHandNumber: 101,
    gapMs: t.startedAt[0] - armed,
    legitimatePause: true,
    excluded: 'balance_park',
    stages: { tournament_move_pause: 500, deal_retain_start: 1600 },
  });
  expect(engine.cashBreachSpan).toBeNull();
});
