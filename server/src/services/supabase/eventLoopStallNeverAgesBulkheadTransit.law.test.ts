/**
 * EVENT-LOOP STALLS NEVER FALSELY AGE BULKHEAD IN-TRANSIT CALLS INTO HELD (2027-01-01).
 *
 * When the engine's own event loop pauses (V8 GC or a synchronous CPU spike),
 * healthy in-flight database calls cannot have their replies read until the
 * loop resumes. Without stall isolation, `refreshTransit()` saw wall-clock
 * elapsed time exceed `transitFloorNow`, aged every in-transit permit into
 * "held" at once, and closed the fleet bulkhead even for `inFlight=0` sibling
 * tournaments.
 *
 * This law holds:
 *   (a) a 1,200 ms local event-loop stall credited via `recordEventLoopStall`
 *       does not age healthy in-transit calls into held, does not park an
 *       `inFlight=0` sibling tournament, and does not poison
 *       `TransitFloorEstimator` when those calls release;
 *   (b) a real database stall (no event-loop stall recorded) still ages
 *       in-transit calls past `transitFloorMs` and closes the bulkhead
 *       identically, already-held calls stay held across a stall, and stall
 *       credit is strictly bounded;
 *   (c) the process event-loop stall monitor (`eventLoopStallClock`) is wired
 *       to `eventDatabaseBulkhead.recordEventLoopStall(...)`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  EVENT_DB_HELD_OVERFLOW,
  EVENT_DB_MAX_STALL_CREDIT_PER_PAUSE_MS,
  EVENT_DB_MAX_STALL_CREDIT_PER_PERMIT_MS,
  EVENT_DB_TRANSIT_MIN_SAMPLES,
  EventDatabaseBulkhead,
  type EventDbPermit,
  type EventDbPriority,
} from './eventDatabaseBulkhead.js';
import { EVENT_LOOP_STALL_SAMPLE_MS, EventLoopStallClock } from './eventLoopStall.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const EVENTS = 6;
const ROUND_TRIP_MS = 95;
const PEAK_IN_FLIGHT = 54;
const PRIORITIES: EventDbPriority[] = ['high', 'midhand', 'normal', 'high'];

function measuredBulkhead() {
  const clock = { at: 1_000 };
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock.at,
    random: () => 0.5,
    log: () => {},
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

function sendTogether(bulkhead: EventDatabaseBulkhead, count: number): EventDbPermit[] {
  const permits: EventDbPermit[] = [];
  for (let n = 0; n < count; n++) {
    const admitted = bulkhead.acquire(
      `event-${n % EVENTS}`,
      undefined,
      PRIORITIES[n % PRIORITIES.length]!
    );
    expect(admitted).not.toBeInstanceOf(Promise);
    permits.push(admitted as EventDbPermit);
  }
  return permits;
}

describe('event-loop stalls never falsely age bulkhead transit permits into held', () => {
  it('a 1,200 ms local event-loop stall does not age in-transit calls into held or park an inFlight=0 sibling tournament', () => {
    const { bulkhead, clock } = measuredBulkhead();
    const floorBefore = bulkhead.snapshot().transitFloorMs!;
    const permits = sendTogether(bulkhead, PEAK_IN_FLIGHT);
    expect(bulkhead.snapshot().inTransit).toBe(PEAK_IN_FLIGHT);

    // 20 ms after sending, a 1,200 ms local GC/CPU pause freezes the event loop.
    clock.at += 20;
    clock.at += 1_200;
    bulkhead.recordEventLoopStall(1_200);

    const afterStall = bulkhead.snapshot();
    expect(afterStall.inTransit).toBe(PEAK_IN_FLIGHT);
    expect(afterStall.totalInFlight - afterStall.inTransit).toBe(0);

    // An inFlight=0 sibling tournament is admitted synchronously, not parked.
    const sibling = bulkhead.acquire('sibling-event-zero-in-flight', undefined, 'high');
    expect(sibling).not.toBeInstanceOf(Promise);

    // Releasing the stalled-across calls does not poison TransitFloorEstimator to 0 ms.
    for (const permit of permits) {
      bulkhead.release(permit, 'ok');
    }
    clock.at += ROUND_TRIP_MS;
    bulkhead.release(sibling as EventDbPermit, 'ok');
    expect(bulkhead.snapshot().transitFloorMs).toBeGreaterThanOrEqual(floorBefore * 0.9);
    bulkhead.openForShutdown();
  });

  it('recovers and unparks calls if snapshot/acquire observed the jump right before recordEventLoopStall ran', async () => {
    const { bulkhead, clock } = measuredBulkhead();
    sendTogether(bulkhead, PEAK_IN_FLIGHT);

    // Loop wakes after 1,200 ms stall and an acquire arrives before the stall timer callback runs.
    clock.at += 1_200;
    const siblingPromise = bulkhead.acquire('sibling-before-stall-cb', undefined, 'high');
    expect(siblingPromise).toBeInstanceOf(Promise);

    // Stall callback runs immediately after: credits transit and pumps the parked sibling.
    bulkhead.recordEventLoopStall(1_200);
    const siblingPermit = await siblingPromise;
    expect(siblingPermit.key).toBe('sibling-before-stall-cb');
    expect(bulkhead.snapshot().inTransit).toBe(PEAK_IN_FLIGHT + 1);
    bulkhead.openForShutdown();
  });

  it('a real DB stall with no event-loop stall still ages calls past transitFloorMs and closes the bulkhead', () => {
    const { bulkhead, clock } = measuredBulkhead();
    sendTogether(bulkhead, PEAK_IN_FLIGHT);

    // Healthy event loop (recordEventLoopStall is NOT called); DB does not answer past floor.
    clock.at += ROUND_TRIP_MS;
    const seen = bulkhead.snapshot();
    expect(seen.inTransit).toBe(0);
    expect(seen.totalInFlight).toBe(PEAK_IN_FLIGHT);
    expect(seen.totalInFlight).toBeGreaterThanOrEqual(
      Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_HELD_OVERFLOW)
    );

    const sibling = bulkhead.acquire('sibling-during-real-db-stall', undefined, 'high');
    expect(sibling).toBeInstanceOf(Promise);
    (sibling as Promise<unknown>).catch(() => undefined);
    bulkhead.openForShutdown();
  });

  it('does not turn an already-held DB call back into in-transit and bounds stall credit', () => {
    const { bulkhead, clock } = measuredBulkhead();
    const heldPermit = bulkhead.acquire('slow-event', undefined, 'high') as EventDbPermit;

    // 400 ms of real DB wait -> already held well past transitFloorMs.
    clock.at += 400;
    expect(bulkhead.snapshot().inTransit).toBe(0);

    // A subsequent 1,200 ms local event-loop stall must leave it held (400 ms >= floor).
    clock.at += 1_200;
    bulkhead.recordEventLoopStall(1_200);
    expect(bulkhead.snapshot().inTransit).toBe(0);
    bulkhead.release(heldPermit, 'neutral');

    // Bounded per-stall and per-permit credit: an absurd 60 s stall is capped at 5 s per pause
    // and 10 s total per permit.
    const fresh = bulkhead.acquire('bounded-event', undefined, 'high') as EventDbPermit;
    clock.at += EVENT_DB_MAX_STALL_CREDIT_PER_PAUSE_MS + 1_000;
    bulkhead.recordEventLoopStall(60_000);
    expect(fresh.transitStallCreditMs).toBe(EVENT_DB_MAX_STALL_CREDIT_PER_PAUSE_MS);
    expect(bulkhead.snapshot().inTransit).toBe(0);

    bulkhead.recordEventLoopStall(60_000);
    bulkhead.recordEventLoopStall(60_000);
    expect(fresh.transitStallCreditMs).toBe(EVENT_DB_MAX_STALL_CREDIT_PER_PERMIT_MS);
    bulkhead.openForShutdown();
  });

  it('wires the event-loop stall monitor to eventDatabaseBulkhead.recordEventLoopStall', () => {
    const src = readFileSync(join(REPO, 'server/src/services/supabase/eventLoopStall.ts'), 'utf8');
    expect(src).toContain('eventDatabaseBulkhead.recordEventLoopStall(');

    // Behavioral proof: EventLoopStallClock invokes onStall -> bulkhead.recordEventLoopStall.
    const { bulkhead, clock } = measuredBulkhead();
    const stallClock = new EventLoopStallClock({
      now: () => clock.at,
      timer: false,
      onStall: (ms) => bulkhead.recordEventLoopStall(ms),
    });
    sendTogether(bulkhead, PEAK_IN_FLIGHT);

    // Simulate a 1,200 ms overdue sampler tick.
    clock.at += EVENT_LOOP_STALL_SAMPLE_MS + 1_200;
    stallClock.tick();

    expect(bulkhead.snapshot().inTransit).toBe(PEAK_IN_FLIGHT);
    const sibling = bulkhead.acquire('sibling-via-stall-clock', undefined, 'high');
    expect(sibling).not.toBeInstanceOf(Promise);
    bulkhead.openForShutdown();
  });
});
