/**
 * A CALL IN TRANSIT HOLDS NO POOL CONNECTION
 * (incident "Unintended Delay Between Hands", tournament all_in_showdown, 2026-12-16).
 *
 * 20:35-20:55 Chicago on serving d2f09a6f, six tournaments running: tournament all-in hands waited
 * p95 +870 to +932 ms over the 250 ms budget, 70% after a bust, with no database trouble (no cron
 * timeout, edge 5xx 0 to 11 per 2 minutes, PostgREST service time p50 8 to 17 ms).
 *
 * Read from the engine's own /metrics and the edge logs, not guessed. The event bulkhead's limits are
 * fractions of the PostgREST pool (24 of 40 for every event together) but were compared with the
 * engine's in-flight count, and a call is in flight for its whole round trip to the database's region:
 * 0% of 1,036,000 attempts answered in under 50 ms, mean 150 to 210 ms. At 140 requests a second that
 * is 21 in flight by arithmetic, against a bound of 24, while the edge saw 4 to 8 connections held.
 * The bulkhead parked 146,841 calls in four hours, 81,456 of them `high` between-hands calls (4,451
 * for over 250 ms). The index build of 13:18 Chicago that day made the first episode worse; the
 * evening one needed nothing but an ordinary busy night.
 *
 * So a call still inside the measured transit floor is not counted against a pool fraction, and this
 * law holds four things: a healthy busy field is never parked; a stalled database closes the bounds
 * within one transit time and the wire never carries more than the hard ceiling; with no measurement
 * the bounds are the plain in-flight numbers; and an engine next to its database gets the plain
 * numbers back without anybody changing a constant.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BACKGROUND_DB_MAX_IN_FLIGHT,
  BackgroundDatabaseBulkhead,
  type BackgroundDbPermit,
} from './backgroundDatabaseBulkhead.js';
import { SUPABASE_MAX_CONNECTIONS } from './client.js';
import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  DB_POOL_SIZE,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_TRANSIT_FLOOR_MAX_MS,
  EVENT_DB_TRANSIT_HEADROOM,
  EVENT_DB_TRANSIT_MIN_MULTIPLE,
  EVENT_DB_TRANSIT_MIN_SAMPLES,
  EVENT_DB_TRANSIT_SAFETY,
  EventDatabaseBulkhead,
  TransitFloorEstimator,
  type EventDbPermit,
  type EventDbPriority,
} from './eventDatabaseBulkhead.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

interface Shape {
  /** Requests a second across every event. */
  rps: number;
  /** Requests arrive this many at a time: hand boundaries send their calls together. */
  burst: number;
  events: number;
  /** Round trip with no database work, ms. */
  transitMs: number;
  /** Time a call holds a connection, ms; called per request. */
  serviceMs: (seq: number, at: number) => number;
  seconds: number;
  transitHeadroom?: number;
}

interface Run {
  parkedAfterWarmUp: number;
  parkedHighAfterWarmUp: number;
  longestHighWaitMs: number;
  peakOnTheWire: number;
  /** Peak of calls truly at the database: past the outbound half of the trip, not yet answered. */
  peakHeld: number;
  peakHeldAfter: (ms: number) => number;
  bulkhead: EventDatabaseBulkhead;
  floorAtEnd: number | null;
}

const PRIORITIES: EventDbPriority[] = ['high', 'midhand', 'normal', 'high'];
const WARM_UP_MS = 3_000;

/** A deterministic millisecond-step replay of the fetch wrapper's use of the bulkhead. */
async function replay(shape: Shape): Promise<Run> {
  let clock = 0;
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock,
    random: () => 0.5,
    log: () => {},
    ...(shape.transitHeadroom === undefined ? {} : { transitHeadroom: shape.transitHeadroom }),
  });
  type Out = { permit: EventDbPermit; heldFrom: number; answeredAt: number };
  const out = new Set<Out>();
  let parkedAfterWarmUp = 0;
  let parkedHighAfterWarmUp = 0;
  let longestHighWaitMs = 0;
  let peakOnTheWire = 0;
  let peakHeld = 0;
  const heldPeaks: Array<{ at: number; held: number }> = [];
  let seq = 0;
  let owed = 0;
  const send = (permit: EventDbPermit, n: number) => {
    const service = shape.serviceMs(n, clock);
    out.add({
      permit,
      heldFrom: clock + shape.transitMs / 2,
      answeredAt: clock + shape.transitMs + service,
    });
  };
  const flush = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  const endMs = shape.seconds * 1_000;
  for (clock = 0; clock <= endMs; clock++) {
    for (const call of [...out]) {
      if (call.answeredAt <= clock) {
        out.delete(call);
        bulkhead.release(call.permit, 'ok');
      }
    }
    await flush();
    owed += shape.rps / 1_000;
    for (let left = owed >= shape.burst ? shape.burst : 0; left > 0; left--) {
      owed -= 1;
      const n = seq++;
      const key = `event-${n % shape.events}`;
      const priority = PRIORITIES[n % PRIORITIES.length]!;
      const askedAt = clock;
      const admitted = bulkhead.acquire(key, undefined, priority);
      if (admitted instanceof Promise) {
        if (askedAt >= WARM_UP_MS) {
          parkedAfterWarmUp++;
          if (priority === 'high') parkedHighAfterWarmUp++;
        }
        void admitted.then((permit) => {
          if (priority === 'high' && askedAt >= WARM_UP_MS) {
            longestHighWaitMs = Math.max(longestHighWaitMs, clock - askedAt);
          }
          send(permit, n);
        });
      } else {
        send(admitted, n);
      }
    }
    await flush();
    let held = 0;
    for (const call of out) if (call.heldFrom <= clock) held++;
    peakOnTheWire = Math.max(peakOnTheWire, out.size);
    peakHeld = Math.max(peakHeld, held);
    heldPeaks.push({ at: clock, held });
  }
  return {
    parkedAfterWarmUp,
    parkedHighAfterWarmUp,
    longestHighWaitMs,
    peakOnTheWire,
    peakHeld,
    peakHeldAfter: (ms) =>
      heldPeaks.filter((p) => p.at >= ms).reduce((most, p) => Math.max(most, p.held), 0),
    bulkhead,
    floorAtEnd: bulkhead.snapshot().transitFloorMs,
  };
}

/** Connection-held times of the measured shape: a median near 10 ms with a tail. */
const MEASURED_SERVICE_MS = [2, 4, 6, 8, 9, 10, 11, 12, 14, 17, 25, 40, 9, 8, 150, 10];
const measuredService = (seq: number) => MEASURED_SERVICE_MS[seq % MEASURED_SERVICE_MS.length]!;

describe('a call in transit holds no pool connection', () => {
  it('the measured busy night (six events, 140 requests a second in bursts, a 130 ms round trip) parks nothing', async () => {
    const run = await replay({
      rps: 140,
      burst: 14,
      events: 6,
      transitMs: 130,
      serviceMs: measuredService,
      seconds: 30,
    });
    expect(run.parkedAfterWarmUp, 'a healthy field was parked').toBe(0);
    // What the fractions exist to bound, the connections actually held, stays inside 60% of the pool.
    expect(run.peakHeldAfter(WARM_UP_MS)).toBeLessThanOrEqual(ALL_EVENTS_DB_MAX_IN_FLIGHT);
    expect(run.floorAtEnd).not.toBeNull();
    expect(run.floorAtEnd!).toBeGreaterThan(65);
    expect(run.floorAtEnd!).toBeLessThanOrEqual(130 + 10);
  });

  it('twice that night still parks no between-hands call', async () => {
    const run = await replay({
      rps: 280,
      burst: 28,
      events: 6,
      transitMs: 130,
      serviceMs: measuredService,
      seconds: 30,
    });
    expect(run.parkedHighAfterWarmUp, 'a between-hands call was parked').toBe(0);
    // 28 calls sent in the same millisecond are 28 connections for the few milliseconds the
    // database works on them, however they are counted; with the tail of the bursts before it
    // that still fits the pool. Parking them engine-side would not remove that instant, it
    // would only add a round trip to each.
    expect(run.peakHeldAfter(WARM_UP_MS)).toBeLessThanOrEqual(DB_POOL_SIZE);
    expect(run.peakOnTheWire).toBeLessThanOrEqual(
      ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM
    );
  });

  it('the same night under the plain in-flight count is the incident: thousands parked', async () => {
    // The control. Without it the two laws above could pass on a replay that cannot park at all.
    const run = await replay({
      rps: 140,
      burst: 14,
      events: 6,
      transitMs: 130,
      serviceMs: measuredService,
      seconds: 30,
      transitHeadroom: 1,
    });
    expect(run.parkedAfterWarmUp).toBeGreaterThan(1_000);
    expect(run.parkedHighAfterWarmUp).toBeGreaterThan(100);
  });

  it('a database that stops answering closes the bounds within a transit time; the wire never passes the hard ceiling', async () => {
    const STALL_AT = 10_000;
    const run = await replay({
      rps: 280,
      burst: 28,
      events: 6,
      transitMs: 130,
      // Healthy for ten seconds, then nothing answers for the rest of the run.
      serviceMs: (seq, at) => (at >= STALL_AT ? 600_000 : measuredService(seq)),
      seconds: 20,
    });
    const snap = run.bulkhead.snapshot();
    expect(snap.maxAllEventsOnTheWire).toBe(
      ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM
    );
    expect(run.peakOnTheWire).toBeLessThanOrEqual(snap.maxAllEventsOnTheWire);
    // Ten seconds into the stall nothing is in transit: every call on the wire is counted,
    // and the count is the pool fraction plus at most what was sent inside one transit floor.
    expect(snap.inTransit).toBe(0);
    const sentInsideOneFloor = Math.ceil((280 * EVENT_DB_TRANSIT_FLOOR_MAX_MS) / 1_000);
    expect(snap.totalInFlight).toBeLessThanOrEqual(
      ALL_EVENTS_DB_MAX_IN_FLIGHT + sentInsideOneFloor
    );
    expect(snap.totalInFlight).toBeGreaterThanOrEqual(ALL_EVENTS_DB_MAX_IN_FLIGHT);
    // And the bound is shut: every later call was parked.
    expect(run.parkedAfterWarmUp).toBeGreaterThan(1_000);
  });

  it('with no measurement the bounds are the plain in-flight numbers', () => {
    const bulkhead = new EventDatabaseBulkhead({ now: () => 0, log: () => {} });
    expect(bulkhead.snapshot().transitFloorMs).toBeNull();
    for (let i = 0; i < EVENT_DB_MAX_IN_FLIGHT; i++) {
      expect(bulkhead.acquire('one-event', undefined, 'high')).not.toBeInstanceOf(Promise);
    }
    const seventeenth = bulkhead.acquire('one-event', undefined, 'high');
    expect(seventeenth).toBeInstanceOf(Promise);
    (seventeenth as Promise<unknown>).catch(() => undefined);
    for (let i = EVENT_DB_MAX_IN_FLIGHT; i < ALL_EVENTS_DB_MAX_IN_FLIGHT; i++) {
      expect(bulkhead.acquire(`other-${i}`, undefined, 'high')).not.toBeInstanceOf(Promise);
    }
    const twentyFifth = bulkhead.acquire('last-event', undefined, 'high');
    expect(twentyFifth).toBeInstanceOf(Promise);
    (twentyFifth as Promise<unknown>).catch(() => undefined);
    bulkhead.openForShutdown();
  });

  it('an engine next to its database gets the plain numbers back by measurement alone', async () => {
    const run = await replay({
      rps: 140,
      burst: 14,
      events: 6,
      transitMs: 1,
      serviceMs: measuredService,
      seconds: 10,
    });
    // The fastest answer is 3 ms (1 ms of trip, 2 ms of work), so the floor cannot pass
    // 3 * EVENT_DB_TRANSIT_MIN_MULTIPLE * EVENT_DB_TRANSIT_SAFETY: a call counts almost at once.
    expect(run.floorAtEnd).not.toBeNull();
    expect(run.floorAtEnd!).toBeLessThanOrEqual(
      3 * EVENT_DB_TRANSIT_MIN_MULTIPLE * EVENT_DB_TRANSIT_SAFETY + 0.05
    );
  });

  it('slow answers cannot pass their slowness off as distance', () => {
    const estimator = new TransitFloorEstimator();
    let at = 0;
    // A healthy minute: a 100 ms trip and 2 to 40 ms of work.
    for (let i = 0; i < 400; i++) estimator.record(100 + measuredService(i), (at += 10));
    const healthy = estimator.floorMs(at)!;
    expect(healthy).toBeGreaterThan(80);
    expect(healthy).toBeLessThanOrEqual(110);
    // Then every call takes 800 ms (the 2026-11-18 lane): the decile is 800, the floor is not.
    for (let i = 0; i < 400; i++) estimator.record(800, (at += 10));
    const congested = estimator.floorMs((at += 2_000))!;
    expect(congested).toBeLessThanOrEqual(
      (100 + 2) * EVENT_DB_TRANSIT_MIN_MULTIPLE * EVENT_DB_TRANSIT_SAFETY + 0.05
    );
    expect(congested).toBeLessThanOrEqual(EVENT_DB_TRANSIT_FLOOR_MAX_MS);
  });

  it('too few answers, or none for a long time, is no measurement', () => {
    const estimator = new TransitFloorEstimator();
    for (let i = 0; i < EVENT_DB_TRANSIT_MIN_SAMPLES - 1; i++) estimator.record(120, i);
    expect(estimator.floorMs(100)).toBeNull();
    estimator.record(120, 100);
    expect(estimator.floorMs(101)).not.toBeNull();
    expect(estimator.floorMs(101 + 3_600_000)).toBeNull();
  });

  it('the hard ceiling fits the pool arithmetic and the keep-alive pool', () => {
    expect(EVENT_DB_TRANSIT_HEADROOM).toBe(3);
    expect(DB_POOL_SIZE).toBe(40);
    // Every tournament call the ceiling allows, plus as many again for cash and service work,
    // still fits the engine's HTTP connection pool: the ceiling can never queue calls in undici.
    expect(ALL_EVENTS_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM).toBeLessThanOrEqual(
      Math.floor(SUPABASE_MAX_CONNECTIONS * 0.6)
    );
    expect(EVENT_DB_TRANSIT_FLOOR_MAX_MS).toBeLessThanOrEqual(250);
  });

  it('no admission compares the raw in-flight count with a pool fraction', () => {
    const src = readFileSync(
      join(REPO, 'server/src/services/supabase/eventDatabaseBulkhead.ts'),
      'utf8'
    );
    // The two comparisons the incident lived in. Each may only exist with its in-transit term.
    expect(src).not.toMatch(/this\.totalInFlight < this\.maxAllEvents\b(?! \*)/);
    expect(src).not.toMatch(/state\.inFlight \+ state\.cooling (<|>=) state\.limit\b/);
    expect(src).toContain('this.totalInFlight - this.totalInTransit < this.maxAllEvents');
    expect(src).toContain('state.inFlight - state.inTransit + state.cooling < state.limit');
  });
});

/**
 * The background sweep bulkhead (Wave 5B, four slots) made the same comparison. On d2f09a6f it parked
 * 13,065 of 82,413 sweep calls in four hours and 88 ran out their deadline parked (cluster controller
 * passes, horse table buy-ins, the tournament brain context), with the pool nearly idle.
 */
async function replaySweeps(shape: {
  rps: number;
  burst: number;
  transitMs: number;
  serviceMs: (seq: number, at: number) => number;
  seconds: number;
  transitHeadroom?: number;
}) {
  let clock = 0;
  const bulkhead = new BackgroundDatabaseBulkhead({
    now: () => clock,
    ...(shape.transitHeadroom === undefined ? {} : { transitHeadroom: shape.transitHeadroom }),
  });
  type Out = { permit: BackgroundDbPermit; heldFrom: number; answeredAt: number };
  const out = new Set<Out>();
  let parkedAfterWarmUp = 0;
  let peakOnTheWire = 0;
  let peakHeldAfterWarmUp = 0;
  let seq = 0;
  let owed = 0;
  const send = (permit: BackgroundDbPermit, n: number) =>
    out.add({
      permit,
      heldFrom: clock + shape.transitMs / 2,
      answeredAt: clock + shape.transitMs + shape.serviceMs(n, clock),
    });
  const flush = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  for (clock = 0; clock <= shape.seconds * 1_000; clock++) {
    for (const call of [...out]) {
      if (call.answeredAt <= clock) {
        out.delete(call);
        bulkhead.release(call.permit, true);
      }
    }
    await flush();
    owed += shape.rps / 1_000;
    for (let left = owed >= shape.burst ? shape.burst : 0; left > 0; left--) {
      owed -= 1;
      const n = seq++;
      const askedAt = clock;
      let admitted: BackgroundDbPermit | Promise<BackgroundDbPermit>;
      try {
        admitted = bulkhead.acquire(`sweep-${n % 5}`);
      } catch {
        // The park queue is full: refused at once, as every caller already handles.
        if (askedAt >= WARM_UP_MS) parkedAfterWarmUp++;
        continue;
      }
      if (admitted instanceof Promise) {
        if (askedAt >= WARM_UP_MS) parkedAfterWarmUp++;
        void admitted.then((permit) => send(permit, n));
      } else {
        send(admitted, n);
      }
    }
    await flush();
    let held = 0;
    for (const call of out) if (call.heldFrom <= clock) held++;
    peakOnTheWire = Math.max(peakOnTheWire, out.size);
    if (clock >= WARM_UP_MS) peakHeldAfterWarmUp = Math.max(peakHeldAfterWarmUp, held);
  }
  return { parkedAfterWarmUp, peakOnTheWire, peakHeldAfterWarmUp, bulkhead };
}

describe('a background sweep call in transit holds no pool connection either', () => {
  const sweeps = { rps: 30, burst: 3, transitMs: 130, serviceMs: measuredService, seconds: 20 };

  it('overlapping sweeps on a 130 ms round trip are not parked, and never hold more than the four', async () => {
    const run = await replaySweeps(sweeps);
    expect(run.parkedAfterWarmUp, 'a healthy sweep was parked').toBe(0);
    expect(run.peakHeldAfterWarmUp).toBeLessThanOrEqual(BACKGROUND_DB_MAX_IN_FLIGHT);
    expect(run.bulkhead.snapshot().transitFloorMs).not.toBeNull();
  });

  it('the same sweeps under the plain in-flight count are parked (the control)', async () => {
    const run = await replaySweeps({ ...sweeps, transitHeadroom: 1 });
    expect(run.parkedAfterWarmUp).toBeGreaterThan(100);
  });

  it('a database that stops answering closes the four; the wire never passes the hard ceiling', async () => {
    const run = await replaySweeps({
      ...sweeps,
      serviceMs: (seq, at) => (at >= 8_000 ? 600_000 : measuredService(seq)),
    });
    const snap = run.bulkhead.snapshot();
    expect(snap.maxOnTheWire).toBe(BACKGROUND_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM);
    expect(run.peakOnTheWire).toBeLessThanOrEqual(snap.maxOnTheWire);
    expect(snap.inTransit).toBe(0);
    expect(snap.inFlight).toBeGreaterThanOrEqual(BACKGROUND_DB_MAX_IN_FLIGHT);
    expect(run.parkedAfterWarmUp).toBeGreaterThan(100);
  });

  it('with no measurement the fifth call parks, as before', () => {
    const bulkhead = new BackgroundDatabaseBulkhead({ now: () => 0 });
    for (let i = 0; i < BACKGROUND_DB_MAX_IN_FLIGHT; i++) {
      expect(bulkhead.acquire('sweep')).not.toBeInstanceOf(Promise);
    }
    const fifth = bulkhead.acquire('sweep');
    expect(fifth).toBeInstanceOf(Promise);
    (fifth as Promise<unknown>).catch(() => undefined);
    expect(bulkhead.snapshot()).toMatchObject({ inFlight: 4, parked: 1, transitFloorMs: null });
    bulkhead.openForShutdown();
  });

  it('only an answered call measures the round trip, and no admission compares raw in-flight with the four', () => {
    const src = readFileSync(
      join(REPO, 'server/src/services/supabase/backgroundDatabaseBulkhead.ts'),
      'utf8'
    );
    expect(src).not.toMatch(/queue\.length === 0 && this\.inFlight < this\.maxInFlight/);
    expect(src).not.toMatch(/!this\.open && this\.inFlight < this\.maxInFlight && this\.queue/);
    expect(src).toContain('this.inFlight - this.inTransit(this.now()) < this.maxInFlight');
    const client = readFileSync(join(REPO, 'server/src/services/supabase/client.ts'), 'utf8');
    expect(client).toContain('backgroundAnswered = answered.status < 500;');
    expect(client).toContain(
      'backgroundDatabaseBulkhead.release(backgroundPermit, backgroundAnswered)'
    );
  });
});
