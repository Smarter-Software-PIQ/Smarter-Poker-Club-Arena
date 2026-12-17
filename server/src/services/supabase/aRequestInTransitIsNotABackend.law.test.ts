/**
 * A REQUEST IN TRANSIT IS NOT A BACKEND (incident "Unintended Delay Between Hands", 2026-12-16 20:40-20:55 Chicago).
 *
 * Owner page: tournament all-in showdown hands delayed 15 minutes, p95 +932 ms over the 250 ms budget, 83 hands;
 * fold hands the same minutes, +887 ms, on hands after neither a bust nor a seat move. Read from production:
 *
 * - The engine logged 3,300 `[EventDbBulkhead] ... is parking calls` lines between 02:24 and 02:55 UTC,
 *   `allEvents=24/24` in 85% of them, and small events parked with `inFlight=0`.
 * - The database was not slow in those minutes. Edge origin time per call was the same as at 20:10
 *   (`fn_f06_retain_hand_continuation` 133 ms against 128 ms), and Postgres ran the dominant calls in 2 to 15 ms.
 *   The engine's 24 open tournament requests held about 5 of the pool's 40 backends: the rest of each
 *   request's life is the Ashburn to Oregon round trip.
 * - The limits (16 an event, 24 for all, sized on 2026-12-13 as fractions of db_pool = 40) were compared with
 *   OPEN REQUESTS. Healthy Prime Time traffic alone (about 125 requests a second at about 0.12 s) reaches them.
 *   Before 2026-12-13 the same code ran 24 an event and 60 for all, and tournament hands over budget were about
 *   300 a day; 676 on 12-13, 4,079 on 12-14, 1,611 on 12-15, 1,083 on 12-16.
 *
 * The law: a healthy burst larger than the pool fractions is admitted without parking once the round trip has
 * been measured; requests the database holds still close an event at its fraction and all events at theirs;
 * no credit raises the open ceilings; an unmeasured process counts every request; and one event's held
 * requests never close an event the database is not holding.
 */
import { describe, expect, it } from 'vitest';

import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  ALL_EVENTS_DB_MAX_OPEN,
  DB_POOL_SIZE,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_MIN_IN_FLIGHT,
  EVENT_DB_OPEN_PER_BOUND,
  EVENT_DB_TRANSIT_CREDIT_MAX_MS,
  EVENT_DB_TRANSIT_CREDIT_MIN_MS,
  EventDatabaseBulkhead,
  type EventDbPermit,
  type EventDbPriority,
} from './eventDatabaseBulkhead.js';

const ROUND_TRIP_MS = 100;

function harness() {
  let clock = 1_000_000;
  const lines: string[] = [];
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock,
    random: () => 0.5,
    log: (line) => lines.push(line),
  });
  const open = (key: string, priority: EventDbPriority = 'high') => {
    const got = bulkhead.acquire(key, undefined, priority);
    if (got instanceof Promise) {
      got.catch(() => undefined);
      return null;
    }
    return got;
  };
  return {
    bulkhead,
    lines,
    advance: (ms: number) => {
      clock += ms;
    },
    open,
    /** One answered request: teaches the bulkhead the round trip. */
    measureRoundTrip: (ms = ROUND_TRIP_MS) => {
      const permit = open('warm-up') as EventDbPermit;
      clock += ms;
      bulkhead.release(permit, 'ok');
    },
  };
}

describe('a request in transit is not a backend', () => {
  it('admits the healthy Prime Time burst that the pool fractions alone would park', () => {
    const h = harness();
    h.measureRoundTrip();
    const parkedBefore = h.bulkhead.snapshot().parkedTotal;
    for (let wave = 0; wave < 25; wave++) {
      const permits: EventDbPermit[] = [];
      // One large event (20 open) and five small ones (2 each): 30 open requests, all of them on the wire.
      for (let i = 0; i < 20; i++) {
        const permit = h.open('prime-time', i % 2 === 0 ? 'high' : 'midhand');
        expect(permit, `prime-time request ${i} of wave ${wave} parked`).not.toBeNull();
        permits.push(permit!);
      }
      for (let event = 0; event < 5; event++) {
        for (const priority of ['high', 'normal'] as const) {
          const permit = h.open(`small-${event}`, priority);
          expect(permit, `small-${event} ${priority} of wave ${wave} parked`).not.toBeNull();
          permits.push(permit!);
        }
      }
      expect(permits.length).toBeGreaterThan(ALL_EVENTS_DB_MAX_IN_FLIGHT);
      expect(h.bulkhead.snapshot().countedInFlight).toBe(0);
      h.advance(ROUND_TRIP_MS + 15);
      for (const permit of permits) h.bulkhead.release(permit, 'ok');
      h.advance(80);
    }
    expect(h.bulkhead.snapshot().parkedTotal).toBe(parkedBefore);
    expect(h.lines.filter((line) => line.includes('is parking calls'))).toEqual([]);
  });

  it('counts every request from the moment it opens until a round trip has been measured', () => {
    const h = harness();
    expect(h.bulkhead.snapshot().transitCreditMs).toBe(0);
    for (let i = 0; i < EVENT_DB_MAX_IN_FLIGHT; i++) expect(h.open('event')).not.toBeNull();
    expect(h.open('event')).toBeNull();
  });

  it('gives no credit when the database is next door: an open request is then in the database', () => {
    const h = harness();
    h.measureRoundTrip(EVENT_DB_TRANSIT_CREDIT_MIN_MS - 1);
    expect(h.bulkhead.snapshot().transitCreditMs).toBe(0);
    for (let i = 0; i < EVENT_DB_MAX_IN_FLIGHT; i++) expect(h.open('event')).not.toBeNull();
    expect(h.open('event')).toBeNull();
  });

  it('closes an event at its pool fraction once the database is holding that many of its requests', () => {
    const h = harness();
    h.measureRoundTrip();
    // The lane blocks: nothing this event sends is answered.
    for (let i = 0; i < EVENT_DB_MAX_IN_FLIGHT; i++) expect(h.open('blocked')).not.toBeNull();
    h.advance(ROUND_TRIP_MS + 1);
    expect(h.bulkhead.snapshot().countedInFlight).toBe(EVENT_DB_MAX_IN_FLIGHT);
    expect(h.open('blocked')).toBeNull();
    h.advance(60_000);
    expect(h.open('blocked')).toBeNull();
  });

  it('never opens more than the open ceilings, whatever the credit', () => {
    const h = harness();
    h.measureRoundTrip();
    const perEventCeiling = Math.floor(EVENT_DB_MAX_IN_FLIGHT * EVENT_DB_OPEN_PER_BOUND);
    let opened = 0;
    for (let i = 0; i < 200; i++) if (h.open('burst')) opened++;
    expect(opened).toBe(perEventCeiling);
    let all = opened;
    for (let event = 0; event < 20; event++) {
      for (let i = 0; i < 10; i++) if (h.open(`other-${event}`)) all++;
    }
    expect(all).toBe(ALL_EVENTS_DB_MAX_OPEN);
    expect(ALL_EVENTS_DB_MAX_OPEN).toBeLessThanOrEqual(Math.floor(DB_POOL_SIZE * 0.9));
    expect(perEventCeiling).toBeLessThanOrEqual(ALL_EVENTS_DB_MAX_IN_FLIGHT);
  });

  it("does not let one event's held requests close an event the database is not holding", () => {
    const h = harness();
    h.measureRoundTrip();
    // A whole lane blocks at once: every request already on the wire ends up held.
    const ceiling = Math.floor(EVENT_DB_MAX_IN_FLIGHT * EVENT_DB_OPEN_PER_BOUND);
    for (let i = 0; i < ceiling; i++) expect(h.open('blocked')).not.toBeNull();
    h.advance(ROUND_TRIP_MS + 1);
    expect(h.bulkhead.snapshot().countedInFlight).toBeGreaterThanOrEqual(
      ALL_EVENTS_DB_MAX_IN_FLIGHT
    );
    expect(h.open('blocked')).toBeNull();
    // Another event's between-hands and mid-hand calls still go straight through.
    const healthy: EventDbPermit[] = [];
    for (const priority of ['high', 'midhand', 'high', 'midhand'] as const) {
      const permit = h.open('healthy', priority);
      expect(permit, `healthy ${priority} call parked behind another event`).not.toBeNull();
      healthy.push(permit!);
    }
    // Held requests of its own close it like any other event.
    h.advance(ROUND_TRIP_MS + 1);
    for (let i = 0; i < EVENT_DB_MIN_IN_FLIGHT; i++) h.open('healthy');
    h.advance(ROUND_TRIP_MS + 1);
    expect(h.open('healthy')).toBeNull();
    expect(h.bulkhead.snapshot().totalInFlight).toBeLessThanOrEqual(ALL_EVENTS_DB_MAX_OPEN);
  });

  it('gives no more credit than the cap to a database whose fastest answer is slow', () => {
    const h = harness();
    h.measureRoundTrip(5_000);
    expect(h.bulkhead.snapshot().transitCreditMs).toBe(EVENT_DB_TRANSIT_CREDIT_MAX_MS);
    for (let i = 0; i < EVENT_DB_MAX_IN_FLIGHT; i++) expect(h.open('slow')).not.toBeNull();
    h.advance(EVENT_DB_TRANSIT_CREDIT_MAX_MS);
    expect(h.open('slow')).toBeNull();
  });
});
