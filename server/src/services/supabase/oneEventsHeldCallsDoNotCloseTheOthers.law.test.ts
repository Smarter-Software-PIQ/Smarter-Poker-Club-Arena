/**
 * ONE EVENT'S HELD CALLS DO NOT CLOSE THE OTHERS (2026-12-17, follow-up to the transit rule of #13500).
 *
 * The transit rule stopped the engine parking healthy calls (incident "Unintended Delay Between Hands",
 * tournament all-in showdown, 2026-12-16). It also changed what a blocked lane can do. A blocked event's
 * calls already on the wire arrive at the database after its bound has closed behind them, so it holds
 * more than its bound: measured on the merged rule with a 90 ms floor, a lane that blocks at once held 48
 * (more than the pool's 40), and at Prime Time's rate about 24. Both reach the all-events bound of 24, and
 * every other tournament was then refused every call, between hands and mid-hand, for as long as the lane
 * stayed blocked (6 to 15 s on 2026-12-13). Before the transit rule the blocked event stopped at 16 and the
 * others kept 8. This law pins that an event the database is not holding keeps being served.
 */
import { describe, expect, it } from 'vitest';

import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  DB_POOL_SIZE,
  EVENT_DB_HELD_OVERFLOW,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_MIN_IN_FLIGHT,
  EVENT_DB_TRANSIT_MIN_SAMPLES,
  EventDatabaseBulkhead,
  type EventDbPermit,
  type EventDbPriority,
} from './eventDatabaseBulkhead.js';

const ROUND_TRIP_MS = 100;
const HELD_CEILING = Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_HELD_OVERFLOW);

function harness(options: { measured: boolean }) {
  let clock = 1_000_000;
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock,
    random: () => 0.5,
    log: () => undefined,
  });
  const open = (key: string, priority: EventDbPriority = 'high'): EventDbPermit | null => {
    const got = bulkhead.acquire(key, undefined, priority);
    if (got instanceof Promise) {
      got.catch(() => undefined);
      return null;
    }
    return got;
  };
  if (options.measured) {
    // Enough answered calls, over long enough, for the round trip to count as measured.
    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 8; i++) {
      const permit = open('warm-up')!;
      clock += ROUND_TRIP_MS;
      bulkhead.release(permit, 'ok');
      clock += 900;
    }
  }
  const held = () => {
    const snap = bulkhead.snapshot();
    return snap.totalInFlight - snap.inTransit;
  };
  return {
    bulkhead,
    open,
    held,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("one event's held calls do not close the others", () => {
  it('a lane that blocks at once leaves another event its between-hands and mid-hand calls', () => {
    const h = harness({ measured: true });
    expect(h.bulkhead.snapshot().transitFloorMs).toBeGreaterThan(0);
    let blocked = 0;
    for (let i = 0; i < 500; i++)
      if (h.open('blocked', i % 2 === 0 ? 'high' : 'midhand')) blocked++;
    h.advance(ROUND_TRIP_MS * 4);
    // Everything it had on the wire is now held, and it is closed.
    expect(h.held()).toBe(blocked);
    expect(blocked).toBeGreaterThanOrEqual(ALL_EVENTS_DB_MAX_IN_FLIGHT);
    expect(h.open('blocked')).toBeNull();
    // The worst one event can hold still leaves another event its floor under the ceiling.
    expect(blocked).toBeLessThanOrEqual(HELD_CEILING - EVENT_DB_MIN_IN_FLIGHT);
    for (const priority of ['high', 'midhand', 'high', 'midhand'] as const) {
      expect(h.open('healthy', priority), `healthy ${priority} call was refused`).not.toBeNull();
    }
  });

  it("a lane that blocks at Prime Time's rate does the same, and the blocked event stays closed", () => {
    const h = harness({ measured: true });
    // One call every 12 ms (about 83 a second), none answered.
    for (let i = 0; i < 100; i++) {
      h.open('blocked', i % 2 === 0 ? 'high' : 'midhand');
      h.advance(12);
    }
    h.advance(ROUND_TRIP_MS * 4);
    expect(h.held()).toBeGreaterThanOrEqual(EVENT_DB_MAX_IN_FLIGHT);
    expect(h.open('blocked')).toBeNull();
    const answered: EventDbPermit[] = [];
    for (let hand = 0; hand < 50; hand++) {
      const high = h.open('healthy', 'high');
      const mid = h.open('healthy', 'midhand');
      expect(high, `hand ${hand}: between-hands call refused`).not.toBeNull();
      expect(mid, `hand ${hand}: mid-hand call refused`).not.toBeNull();
      answered.push(high!, mid!);
      h.advance(ROUND_TRIP_MS + 10);
      for (const permit of answered.splice(0)) h.bulkhead.release(permit, 'ok');
    }
    expect(h.open('blocked')).toBeNull();
  });

  it('an event that is held itself is closed like the first, and the calls held stay inside the pool', () => {
    const h = harness({ measured: true });
    for (let i = 0; i < 500; i++) h.open('blocked-a');
    h.advance(ROUND_TRIP_MS * 4);
    for (let round = 0; round < 20; round++) {
      for (let event = 0; event < 8; event++) h.open(`blocked-${event}`);
      h.advance(ROUND_TRIP_MS * 4);
    }
    expect(h.held()).toBeLessThanOrEqual(HELD_CEILING);
    expect(HELD_CEILING).toBeLessThanOrEqual(Math.floor(DB_POOL_SIZE * 0.9));
    expect(h.open('blocked-0')).toBeNull();
  });

  it('without a measured round trip nothing is admitted past the all-events bound', () => {
    const h = harness({ measured: false });
    let opened = 0;
    for (let event = 0; event < 10; event++) {
      for (let i = 0; i < EVENT_DB_MIN_IN_FLIGHT; i++) if (h.open(`event-${event}`)) opened++;
    }
    expect(opened).toBe(ALL_EVENTS_DB_MAX_IN_FLIGHT);
  });
});
