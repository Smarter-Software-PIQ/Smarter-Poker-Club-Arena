/**
 * A LARGE EVENT'S FLOOR IS ITS SIZE (Nightly 35K, December 30 2026).
 *
 * Every tournament had the same floor of six, measured on events of 43 to 61
 * tables. The Nightly 35K had 83: at six it could not record its own
 * knockouts, while the count for every event together read 24 of 24. The
 * floor is now the square root of the event's live table count, and that same
 * number is what an event may still hold once the other events' calls have
 * reached the all-events bound. No ceiling moved, which the last test pins.
 */
import { describe, expect, it } from 'vitest';
import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  ALL_EVENTS_DB_MAX_ON_THE_WIRE,
  DB_POOL_SIZE,
  EVENT_DB_HELD_OVERFLOW,
  EVENT_DB_LARGE_EVENT_FLOOR_FRACTION,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_MIN_IN_FLIGHT,
  EVENT_DB_SLOW_CALL_MS,
  EventDatabaseBulkhead,
  type EventDbPermit,
} from './eventDatabaseBulkhead.js';

const NIGHTLY = 'nightly-35k';
const SMALL = ['small-a', 'small-b', 'small-c'];
const HELD_CEILING = Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_HELD_OVERFLOW);

function fleet() {
  let clock = 0;
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock,
    random: () => 0.5,
    log: () => {},
  });
  const limitOf = (key: string) => bulkhead.snapshot().events.find((e) => e.key === key)?.limit;
  /** Really slow answers until the bound stops falling. */
  const trouble = (key: string) => {
    for (let i = 0; i < 6; i++) {
      const permit = bulkhead.acquire(key) as EventDbPermit;
      clock += EVENT_DB_SLOW_CALL_MS;
      bulkhead.release(permit, 'slow');
    }
    return limitOf(key);
  };
  /** Sixty 100 ms answers: the transit floor is measured, as on a serving engine. */
  const warm = () => {
    for (let i = 0; i < 60; i++) {
      const permit = bulkhead.acquire('warm-up') as EventDbPermit;
      clock += 100;
      bulkhead.release(permit, 'ok');
    }
    expect(bulkhead.snapshot().transitFloorMs).toBeGreaterThan(50);
  };
  /** Take slots, each held by the database, until the event is refused one. */
  const fill = (key: string, most = 64): EventDbPermit[] => {
    const held: EventDbPermit[] = [];
    while (held.length < most) {
      const admitted = bulkhead.acquire(key, undefined, 'high');
      if (admitted instanceof Promise) {
        admitted.catch(() => {});
        break;
      }
      held.push(admitted);
      clock += 300; // past the transit floor: the database holds it
    }
    return held;
  };
  return { bulkhead, limitOf, trouble, warm, fill };
}

describe("a large event's floor is its size", () => {
  it.each([
    [1, 6],
    [36, 6],
    [37, 7],
    [49, 7],
    [61, 8],
    [83, 10],
    [100, 10],
    [122, 12],
    [400, 12],
  ])('a troubled event of %i tables settles at %i', (tables, floor) => {
    const { bulkhead, trouble } = fleet();
    bulkhead.setEventActiveTables(NIGHTLY, tables);
    expect(trouble(NIGHTLY)).toBe(floor);
    bulkhead.openForShutdown();
  });

  it('an event with no size on record keeps the old floor', () => {
    const { bulkhead, trouble } = fleet();
    expect(trouble(NIGHTLY)).toBe(EVENT_DB_MIN_IN_FLIGHT);
    bulkhead.openForShutdown();
  });

  it('the floor never reaches the full bound, so a troubled event is always throttled', () => {
    const { bulkhead, trouble } = fleet();
    bulkhead.setEventActiveTables(NIGHTLY, 100_000);
    const floor = trouble(NIGHTLY)!;
    expect(floor).toBe(Math.floor(EVENT_DB_MAX_IN_FLIGHT * EVENT_DB_LARGE_EVENT_FLOOR_FRACTION));
    expect(floor).toBeLessThan(EVENT_DB_MAX_IN_FLIGHT);
    bulkhead.openForShutdown();
  });

  it('an event that grows while throttled is lifted to its new floor', () => {
    const { bulkhead, trouble, limitOf } = fleet();
    bulkhead.setEventActiveTables(NIGHTLY, 20);
    const keep = bulkhead.acquire(NIGHTLY) as EventDbPermit;
    expect(trouble(NIGHTLY)).toBe(6);
    bulkhead.setEventActiveTables(NIGHTLY, 83);
    expect(limitOf(NIGHTLY)).toBe(10);
    bulkhead.release(keep, 'neutral');
    bulkhead.openForShutdown();
  });

  it('three small events holding the whole all-events bound do not starve the 83-table event: it still holds ten', () => {
    const { bulkhead, warm, fill } = fleet();
    warm();
    bulkhead.setEventActiveTables(NIGHTLY, 83);
    for (const key of SMALL) bulkhead.setEventActiveTables(key, 9);
    // Eight each: the all-events bound, all of it held by the database.
    const small = SMALL.map((key) => fill(key, ALL_EVENTS_DB_MAX_IN_FLIGHT / SMALL.length));
    expect(small.map((held) => held.length)).toEqual([8, 8, 8]);
    const nightly = fill(NIGHTLY);
    expect(nightly).toHaveLength(10);
    // A small event in the same place still gets six, as before.
    const snapshot = bulkhead.snapshot();
    expect(snapshot.totalInFlight).toBe(34);
    expect(snapshot.totalInFlight).toBeLessThanOrEqual(HELD_CEILING);
    bulkhead.openForShutdown();
  });

  it('the 83-table event holding its full bound does not starve the small ones: each still holds its six', () => {
    const { bulkhead, warm, fill } = fleet();
    warm();
    bulkhead.setEventActiveTables(NIGHTLY, 83);
    for (const key of SMALL) bulkhead.setEventActiveTables(key, 9);
    const nightly = fill(NIGHTLY);
    // Its full bound, and the two between-hands slots a large healthy event
    // borrows while the fleet has room (effectiveEventLimit, unchanged).
    expect(nightly.length).toBeGreaterThanOrEqual(EVENT_DB_MAX_IN_FLIGHT);
    const small = SMALL.map((key) => fill(key));
    for (const held of small) expect(held.length).toBeGreaterThanOrEqual(EVENT_DB_MIN_IN_FLIGHT);
    const total = nightly.length + small.reduce((sum, held) => sum + held.length, 0);
    expect(bulkhead.snapshot().totalInFlight).toBe(total);
    expect(total).toBeLessThanOrEqual(HELD_CEILING);
    expect(total).toBeLessThanOrEqual(DB_POOL_SIZE);
    bulkhead.openForShutdown();
  });

  it('two large events cannot take the overflow from a small one between them', () => {
    const { bulkhead, warm, fill } = fleet();
    warm();
    bulkhead.setEventActiveTables(NIGHTLY, 83);
    bulkhead.setEventActiveTables('second-large', 100);
    bulkhead.setEventActiveTables('small-a', 9);
    const first = fill(NIGHTLY);
    const second = fill('second-large');
    const small = fill('small-a');
    expect(first.length).toBeGreaterThanOrEqual(EVENT_DB_MAX_IN_FLIGHT);
    expect(second).toHaveLength(10);
    expect(small.length).toBeGreaterThanOrEqual(EVENT_DB_MIN_IN_FLIGHT);
    expect(bulkhead.snapshot().totalInFlight).toBeLessThanOrEqual(HELD_CEILING);
    bulkhead.openForShutdown();
  });

  it('no ceiling moved: the pool, the bounds and both ceilings on the wire are what they were', () => {
    expect(DB_POOL_SIZE).toBe(40);
    expect(EVENT_DB_MAX_IN_FLIGHT).toBe(16);
    expect(EVENT_DB_MIN_IN_FLIGHT).toBe(6);
    expect(ALL_EVENTS_DB_MAX_IN_FLIGHT).toBe(24);
    expect(ALL_EVENTS_DB_MAX_ON_THE_WIRE).toBe(72);
    expect(HELD_CEILING).toBe(36);
    const { bulkhead } = fleet();
    bulkhead.setEventActiveTables(NIGHTLY, 83);
    expect(bulkhead.snapshot()).toMatchObject({
      maxPerEvent: 16,
      maxAllEvents: 24,
      maxAllEventsOnTheWire: 72,
    });
    bulkhead.openForShutdown();
  });
});
