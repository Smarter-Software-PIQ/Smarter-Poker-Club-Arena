/**
 * THE ALL-EVENTS CEILING ON THE WIRE IS THE MEASURED PEAK, NOT THE POOL (2026-12-17).
 *
 * #13500 stopped counting a call in transit against a pool fraction and put a hard ceiling of three
 * times each bound behind it. #13508 capped one event's ceiling (30) and left the all-events one open:
 * 72 calls on the wire against a pool of 40, so a database that stalls all at once can be sent more
 * tournament calls than it has connections.
 *
 * Measured before it was moved (edge logs, the engine's address, 02:24-02:52 UTC 2026-12-17, 139
 * requests a second, a healthy database): on the wire a median of 23 to 28, a 99th percentile of 38
 * to 42 and a peak of 47 to 54; connections held a median of 4 to 6. A ceiling at the pool is passed by
 * about one request in a hundred on a healthy night, and a call already sent cannot be called back, so
 * no ceiling keeps a stall under the pool without parking the healthy night. The ceiling stays at 72,
 * four thirds of the measured peak, and this law holds what follows from that: the measured peak is
 * admitted whole, a ceiling at the pool would park it (the control), a stall adds nothing to what was
 * already sent, the engine's HTTP pool still has a database pool's worth left, and the peak the
 * number was read from is on /metrics so the next reading does not need the edge logs.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BACKGROUND_DB_MAX_IN_FLIGHT,
  BackgroundDatabaseBulkhead,
} from './backgroundDatabaseBulkhead.js';
import { SUPABASE_MAX_CONNECTIONS } from './client.js';
import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  ALL_EVENTS_DB_MAX_ON_THE_WIRE,
  DB_POOL_SIZE,
  EVENT_DB_HELD_OVERFLOW,
  EVENT_DB_TRANSIT_HEADROOM,
  EVENT_DB_TRANSIT_MIN_SAMPLES,
  EventDatabaseBulkhead,
  type EventDbPermit,
  type EventDbPriority,
} from './eventDatabaseBulkhead.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

/** Most engine requests on the wire at one moment, 02:24-02:52 UTC 2026-12-17 (edge logs). */
const MEASURED_PEAK_ON_THE_WIRE = 54;
/** Tournaments running that night. */
const EVENTS = 6;
/** The measured round trip with no database work, ms. */
const ROUND_TRIP_MS = 95;
const PRIORITIES: EventDbPriority[] = ['high', 'midhand', 'normal', 'high'];

/** A bulkhead that has measured its transit floor from answered calls, with nothing in flight. */
function measured(transitHeadroom?: number) {
  const clock = { at: 0 };
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock.at,
    random: () => 0.5,
    log: () => {},
    ...(transitHeadroom === undefined ? {} : { transitHeadroom }),
  });
  for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES * 2; i++) {
    const permit = bulkhead.acquire(`event-${i % EVENTS}`, undefined, 'high') as EventDbPermit;
    clock.at += ROUND_TRIP_MS;
    bulkhead.release(permit, 'ok');
    clock.at += 5;
  }
  expect(bulkhead.snapshot().transitFloorMs).not.toBeNull();
  expect(bulkhead.snapshot().totalInFlight).toBe(0);
  return { bulkhead, clock };
}

/** Send `count` calls in one instant, spread over the events. Returns how many were parked. */
function sendTogether(bulkhead: EventDatabaseBulkhead, count: number, from = 0): number {
  let parked = 0;
  for (let n = from; n < from + count; n++) {
    const admitted = bulkhead.acquire(
      `event-${n % EVENTS}`,
      undefined,
      PRIORITIES[n % PRIORITIES.length]!
    );
    if (admitted instanceof Promise) {
      parked++;
      admitted.catch(() => undefined);
    }
  }
  return parked;
}

describe('the all-events ceiling on the wire is the measured peak, not the pool', () => {
  it('is 72: above the pool on purpose, and four thirds of the measured peak', () => {
    expect(DB_POOL_SIZE).toBe(40);
    expect(ALL_EVENTS_DB_MAX_ON_THE_WIRE).toBe(72);
    expect(ALL_EVENTS_DB_MAX_ON_THE_WIRE).toBe(
      ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM
    );
    // Moving it either way needs a new measurement: below this it parks a healthy night, and
    // nothing measured asks for more.
    expect(ALL_EVENTS_DB_MAX_ON_THE_WIRE).toBe(Math.ceil((MEASURED_PEAK_ON_THE_WIRE * 4) / 3));
    expect(MEASURED_PEAK_ON_THE_WIRE).toBeGreaterThan(DB_POOL_SIZE);
    expect(new EventDatabaseBulkhead({ log: () => {} }).snapshot().maxAllEventsOnTheWire).toBe(
      ALL_EVENTS_DB_MAX_ON_THE_WIRE
    );
  });

  it('the measured peak of the busy night is admitted whole, and the ceiling is where it says', () => {
    const { bulkhead } = measured();
    expect(sendTogether(bulkhead, MEASURED_PEAK_ON_THE_WIRE), 'a healthy peak was parked').toBe(0);
    expect(bulkhead.snapshot().peakInFlight).toBe(MEASURED_PEAK_ON_THE_WIRE);
    const room = ALL_EVENTS_DB_MAX_ON_THE_WIRE - MEASURED_PEAK_ON_THE_WIRE;
    expect(sendTogether(bulkhead, room, MEASURED_PEAK_ON_THE_WIRE)).toBe(0);
    expect(bulkhead.snapshot().totalInFlight).toBe(ALL_EVENTS_DB_MAX_ON_THE_WIRE);
    // The next call is refused the wire whatever its priority and whichever event sends it.
    expect(sendTogether(bulkhead, EVENTS * PRIORITIES.length, ALL_EVENTS_DB_MAX_ON_THE_WIRE)).toBe(
      EVENTS * PRIORITIES.length
    );
    expect(bulkhead.snapshot().totalInFlight).toBe(ALL_EVENTS_DB_MAX_ON_THE_WIRE);
    expect(bulkhead.snapshot().peakInFlight).toBe(ALL_EVENTS_DB_MAX_ON_THE_WIRE);
    bulkhead.openForShutdown();
  });

  it('a ceiling at the pool would have parked that same healthy peak (the control)', () => {
    const { bulkhead } = measured(DB_POOL_SIZE / ALL_EVENTS_DB_MAX_IN_FLIGHT);
    expect(bulkhead.snapshot().maxAllEventsOnTheWire).toBe(DB_POOL_SIZE);
    expect(sendTogether(bulkhead, MEASURED_PEAK_ON_THE_WIRE)).toBe(
      MEASURED_PEAK_ON_THE_WIRE - DB_POOL_SIZE
    );
    bulkhead.openForShutdown();
  });

  it('a database that stalls under the peak is sent nothing more once the stall is seen', () => {
    const { bulkhead, clock } = measured();
    expect(sendTogether(bulkhead, MEASURED_PEAK_ON_THE_WIRE)).toBe(0);
    // Nothing answers. One transit floor later every call on the wire counts as held.
    clock.at += ROUND_TRIP_MS;
    const seen = bulkhead.snapshot();
    expect(seen.inTransit).toBe(0);
    expect(seen.totalInFlight).toBe(MEASURED_PEAK_ON_THE_WIRE);
    // The calls held are past the all-events bound and past the held overflow, so an event that is
    // held, and one that holds nothing at all, are both refused: the stall keeps what was already
    // in transit when it began and not one call more.
    expect(seen.totalInFlight).toBeGreaterThanOrEqual(
      Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_HELD_OVERFLOW)
    );
    expect(sendTogether(bulkhead, EVENTS * PRIORITIES.length)).toBe(EVENTS * PRIORITIES.length);
    const fresh = bulkhead.acquire('an-event-holding-nothing', undefined, 'high');
    expect(fresh).toBeInstanceOf(Promise);
    (fresh as Promise<unknown>).catch(() => undefined);
    clock.at += 10_000;
    expect(bulkhead.snapshot().totalInFlight).toBe(MEASURED_PEAK_ON_THE_WIRE);
    bulkhead.openForShutdown();
  });

  it("both ceilings together leave the engine's HTTP pool a database pool's worth for cash and service work", () => {
    const background = new BackgroundDatabaseBulkhead({ now: () => 0 });
    const sweepsOnTheWire = background.snapshot().maxOnTheWire;
    expect(sweepsOnTheWire).toBe(BACKGROUND_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM);
    expect(
      SUPABASE_MAX_CONNECTIONS - ALL_EVENTS_DB_MAX_ON_THE_WIRE - sweepsOnTheWire
    ).toBeGreaterThanOrEqual(DB_POOL_SIZE);
    background.openForShutdown();
  });

  it('the peak the ceiling was read from, and the ceiling, are on /metrics', () => {
    const { bulkhead } = measured();
    const cold = bulkhead.toPrometheusLines().join('\n');
    expect(cold).toContain('poker_event_db_bulkhead_in_flight_peak 1\n');
    expect(cold).toContain(
      `poker_event_db_bulkhead_on_the_wire_ceiling ${ALL_EVENTS_DB_MAX_ON_THE_WIRE}\n`
    );
    sendTogether(bulkhead, MEASURED_PEAK_ON_THE_WIRE);
    expect(bulkhead.toPrometheusLines().join('\n')).toContain(
      `poker_event_db_bulkhead_in_flight_peak ${MEASURED_PEAK_ON_THE_WIRE}\n`
    );
    bulkhead.openForShutdown();
  });

  it('every admission still stops at the one ceiling, and the peak is counted where a call is let through', () => {
    const src = readFileSync(
      join(REPO, 'server/src/services/supabase/eventDatabaseBulkhead.ts'),
      'utf8'
    );
    expect(
      src.split('if (this.totalInFlight >= this.onTheWireCeiling(this.maxAllEvents)) return false;')
        .length - 1
    ).toBe(2);
    expect(src.split('this.stampAdmission(').length - 1).toBe(2);
    expect(src).toContain(
      'if (this.totalInFlight + 1 > this.peakInFlight) this.peakInFlight = this.totalInFlight + 1;'
    );
  });
});
