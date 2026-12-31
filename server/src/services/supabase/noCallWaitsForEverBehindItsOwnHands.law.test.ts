/**
 * NO CALL OF AN EVENT WAITS FOR EVER BEHIND ITS OWN HANDS (Nightly 35K,
 * December 30 2026).
 *
 * While the Nightly 35K (83 tables) was being restarted in a loop, the event's
 * database lane showed `nonHigh=0/16` with over 200 calls parked: every slot
 * was held by a between-hands call, each freed slot went to the next one, and
 * the calls that record a bust, load a table for resume or publish the blind
 * level left the queue only at their 15 s deadline. `high` calls may run past
 * the event's bound (the reserved slots above a throttled bound, the
 * large-field borrow); every other call is admitted only below it. The turn
 * counters that promise a non-high call one admission in five counted only
 * while such a call was admissible, and under a steady hand stream none was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EVENT_DB_HIGH_PRIORITY_BURST_LIMIT,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_MIN_IN_FLIGHT,
  EventDatabaseBulkhead,
  type EventDbConcurrencyLane,
  type EventDbPermit,
  type EventDbPriority,
} from './eventDatabaseBulkhead.js';

const EVENT = '8dc7e413-0000-4000-8000-000000000001';

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 31, 2, 45, 0) });
});
afterEach(() => {
  vi.useRealTimers();
});

type Call = { permit: EventDbPermit | null; label: string };

function harness(bulkhead: EventDatabaseBulkhead) {
  const admitted: string[] = [];
  const ask = (
    label: string,
    priority: EventDbPriority,
    lane: EventDbConcurrencyLane = 'general'
  ): Call => {
    const call: Call = { permit: null, label };
    const got = bulkhead.acquire(EVENT, undefined, priority, lane);
    const take = (permit: EventDbPermit) => {
      call.permit = permit;
      admitted.push(label);
    };
    if (got instanceof Promise) void got.then(take);
    else take(got);
    return call;
  };
  return { admitted, ask };
}

/**
 * A field whose tables always have another between-hands call ready: every
 * answered `high` call is followed at once by a new one, `rounds` times.
 * Returns how many `high` calls were admitted before `label` was.
 */
async function handStreamUntil(
  bulkhead: EventDatabaseBulkhead,
  h: ReturnType<typeof harness>,
  highs: Call[],
  label: string,
  rounds: number
): Promise<number> {
  let n = highs.length;
  for (let i = 0; i < rounds && !h.admitted.includes(label); i++) {
    const at = highs.findIndex((call) => call.permit !== null);
    expect(at).toBeGreaterThanOrEqual(0);
    const [done] = highs.splice(at, 1);
    bulkhead.release(done.permit!, 'ok');
    highs.push(h.ask(`high-${n++}`, 'high'));
    await vi.advanceTimersByTimeAsync(5);
  }
  const before = h.admitted.indexOf(label);
  return before < 0 ? -1 : h.admitted.slice(0, before).filter((l) => l.startsWith('high-')).length;
}

describe('no call of an event waits for ever behind its own hands', () => {
  it('serves a parked sweep read of an 83 table event whose hands hold more than its bound', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      random: () => 1,
      now: () => Date.now(),
    });
    bulkhead.setEventActiveTables(EVENT, 83);
    const h = harness(bulkhead);
    // The field's between-hands calls: more than the bound are always waiting.
    const highs = Array.from({ length: EVENT_DB_MAX_IN_FLIGHT + 12 }, (_, i) =>
      h.ask(`high-${i}`, 'high')
    );
    const inFlightAtStart = highs.filter((call) => call.permit !== null).length;
    // The borrow let the hands past the event's own bound.
    expect(inFlightAtStart).toBeGreaterThan(EVENT_DB_MAX_IN_FLIGHT);
    h.ask('bust-roster-read', 'normal');
    expect(h.admitted).not.toContain('bust-roster-read');

    const highsFirst = await handStreamUntil(bulkhead, h, highs, 'bust-roster-read', 400);
    expect(h.admitted).toContain('bust-roster-read');
    // The whole stream before it: what was in flight, then at most one burst
    // per slot that had to empty to bring the event back under its bound.
    expect(highsFirst - highs.length).toBeLessThanOrEqual(
      inFlightAtStart + EVENT_DB_HIGH_PRIORITY_BURST_LIMIT + 12
    );
  });

  it('serves a parked bust in the change lane and a table load of an event throttled to its floor', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      random: () => 1,
      now: () => Date.now(),
    });
    const h = harness(bulkhead);
    // Congested answers a second apart settle the bound at its floor; the
    // pauses they earned run out before the hands arrive.
    const sweeps = Array.from({ length: 3 }, (_, i) => h.ask(`congested-${i}`, 'normal'));
    bulkhead.release(sweeps[0].permit!, 'congested');
    bulkhead.release(sweeps[1].permit!, 'congested');
    await vi.advanceTimersByTimeAsync(1_000);
    bulkhead.release(sweeps[2].permit!, 'congested');
    await vi.advanceTimersByTimeAsync(2_100);
    expect(bulkhead.snapshot().events.find((e) => e.key === EVENT)?.limit).toBe(
      EVENT_DB_MIN_IN_FLIGHT
    );
    // Hands refill the floor and its reserved slots.
    const highs = Array.from({ length: EVENT_DB_MIN_IN_FLIGHT + 10 }, (_, i) =>
      h.ask(`high-${i}`, 'high')
    );
    const inFlightAtStart = highs.filter((call) => call.permit !== null).length;
    expect(inFlightAtStart).toBeGreaterThan(EVENT_DB_MIN_IN_FLIGHT);
    h.ask('record-bust', 'normal', 'serialized_rebuy');
    h.ask('load-table', 'normal');
    expect(h.admitted).not.toContain('record-bust');
    expect(h.admitted).not.toContain('load-table');

    const beforeBust = await handStreamUntil(bulkhead, h, highs, 'record-bust', 12);
    expect(beforeBust).toBeGreaterThanOrEqual(0);
    const beforeLoad = await handStreamUntil(bulkhead, h, highs, 'load-table', 12);
    expect(beforeLoad).toBeGreaterThanOrEqual(0);
  });

  it('never holds a hand call back for a call its own share already keeps out', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      random: () => 1,
      now: () => Date.now(),
    });
    bulkhead.setEventActiveTables(EVENT, 83);
    const h = harness(bulkhead);
    // The event's non-high share is in use: twelve sweeps in flight, one parked.
    const sweeps = Array.from({ length: 13 }, (_, i) => h.ask(`sweep-${i}`, 'normal'));
    expect(sweeps.filter((call) => call.permit !== null)).toHaveLength(12);
    const highs = Array.from({ length: 12 }, (_, i) => h.ask(`high-${i}`, 'high'));
    const inFlight = () => highs.filter((call) => call.permit !== null).length;
    const before = inFlight();
    // Hands keep being admitted as fast as they are answered: no slot is left empty.
    for (let i = 0; i < 40; i++) {
      const at = highs.findIndex((call) => call.permit !== null);
      const [done] = highs.splice(at, 1);
      bulkhead.release(done.permit!, 'ok');
      highs.push(h.ask(`high-more-${i}`, 'high'));
      await vi.advanceTimersByTimeAsync(5);
      expect(inFlight()).toBe(before);
    }
    expect(h.admitted).not.toContain('sweep-12');
  });
});

describe('the hold for a parked call ends with that call', () => {
  it('lets the held hand calls through as soon as the call they were held for gives up', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      random: () => 1,
      now: () => Date.now(),
    });
    bulkhead.setEventActiveTables(EVENT, 83);
    const h = harness(bulkhead);
    const highs = Array.from({ length: EVENT_DB_MAX_IN_FLIGHT + 12 }, (_, i) =>
      h.ask(`high-${i}`, 'high')
    );
    const inFlight = () => highs.filter((call) => call.permit !== null).length;
    const full = inFlight();
    const gaveUp = new AbortController();
    const read = bulkhead.acquire(EVENT, gaveUp.signal, 'normal') as Promise<EventDbPermit>;
    read.catch(() => {});
    // Answer hands until the event stops admitting more of them for the read.
    for (let i = 0; i < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT + 2; i++) {
      const at = highs.findIndex((call) => call.permit !== null);
      const [done] = highs.splice(at, 1);
      bulkhead.release(done.permit!, 'ok');
      await vi.advanceTimersByTimeAsync(5);
    }
    expect(inFlight()).toBeLessThan(full);
    gaveUp.abort(new Error('supabase_timeout'));
    await vi.advanceTimersByTimeAsync(5);
    expect(inFlight()).toBe(full);
  });
});
