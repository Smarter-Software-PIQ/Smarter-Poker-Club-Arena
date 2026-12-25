/**
 * A TABLE HELD FOR ITS LAUNCH DOES NOT PREPARE A HAND EVERY SECOND
 * (production 2026-12-25).
 *
 * The 52 tables of the 02:30 UTC Free Buy were seated and held from 02:25. Each
 * ran the whole next-hand preparation once a second: 13,207 operator floor
 * reads in five minutes against 1,298 in the five before, and the same at five
 * other large starts that day. EventDbBetweenHandsCallsWaiting fired: hands at
 * tables that were playing waited behind them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteSeatArrival } from '../cluster/seatBoundarySignals.js';
import { ServerTableEngine } from './ServerTableEngine.js';

const TABLE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const START = Date.parse('2026-12-25T02:30:00Z');

function heldTable(over: Record<string, unknown> = {}): any {
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = { id: TABLE, tournament_id: 'event', game_type: 'tournament' };
  e.isTournamentTable = () => true;
  e.running = true;
  e.lifecycleCanMutate = () => e.running;
  e.captureSeatArrivalGeneration();
  Object.assign(e, over);
  e.holdDealingUntil(START);
  return e;
}

/** The loop's hold branch, counting the preparations between waits. */
async function waitOutHold(e: any, onSecond: (ms: number) => void = () => {}) {
  const passes: number[] = [];
  let ended = false;
  const loop = (async () => {
    while (e.running && e.dealHoldUntilMs > Date.now()) {
      passes.push(Date.now());
      e.captureSeatArrivalGeneration();
      await e.waitOneDealHoldSlice();
      await e.restUnderLaunchHold();
    }
    ended = true;
  })();
  while (!ended) {
    onSecond(START - Date.now());
    await vi.advanceTimersByTimeAsync(1_000);
  }
  await loop;
  return passes;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START - 5 * 60_000);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a tournament table held for its start', () => {
  it('prepares about every six seconds, not every second, and never goes quiet', async () => {
    const e = heldTable();
    const passes = await waitOutHold(e, () =>
      expect(e.msSinceProgress()).toBeLessThanOrEqual(2_000)
    );
    expect(passes.length).toBeLessThanOrEqual(60);
    expect(passes.length).toBeGreaterThanOrEqual(40);
    expect(e.msSinceProgress()).toBeLessThanOrEqual(1_000);
  });

  it('prepares once a second in the last three seconds and leaves at the start instant', async () => {
    const e = heldTable();
    const passes = await waitOutHold(e);
    expect(START - passes[passes.length - 1]!).toBeLessThanOrEqual(1_000);
    expect(passes.filter((at) => START - at <= 3_000).length).toBeGreaterThanOrEqual(3);
    expect(Date.now()).toBe(START);
  });

  it('prepares at once when a seat arrives', async () => {
    const e = heldTable();
    let arrivedAt = 0;
    const passes = await waitOutHold(e, (left) => {
      if (left === 200_000) {
        arrivedAt = Date.now();
        noteSeatArrival(TABLE);
      }
    });
    expect(passes.some((at) => at >= arrivedAt && at - arrivedAt <= 1_000)).toBe(true);
  });

  it.each([
    ['the maintenance break', { maintenancePaused: true }],
    ['a hand already dealt here', { handCount: 7 }],
    ['a cash table', { isTournamentTable: () => false }],
  ])('does not rest for %s', async (_what, over) => {
    const e = heldTable(over);
    e.waitOneDealHoldSlice = vi.fn();
    await e.restUnderLaunchHold();
    expect(e.waitOneDealHoldSlice).not.toHaveBeenCalled();
  });

  it('stops resting when the engine stops or the hold is withdrawn', async () => {
    for (const end of [(e: any) => (e.running = false), (e: any) => e.releaseDealingHold(START)]) {
      const e = heldTable();
      const rest = e.restUnderLaunchHold();
      await vi.advanceTimersByTimeAsync(500);
      end(e);
      let done = false;
      void rest.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(done).toBe(true);
    }
  });
});
