/**
 * A REAL EVENING REPLAYS THROUGH THE BULKHEAD (2026-12-17).
 *
 * The other bulkhead laws replay a model of traffic. This one replays real traffic: the engine's
 * requests to PostgREST as the edge logged them in 10 ms buckets during the evening the hand-gap
 * alert fired (20:44, 20:46 and 20:50 Chicago on 2026-12-16, about 16 to 18 seconds of each, with
 * each bucket's mean PostgREST service time). It replays every request through the real
 * EventDatabaseBulkhead with the measured 100 ms round trip and holds what the evening needs: no
 * between-hands call waits past the hand budget, while the plain in-flight count the bulkhead used
 * until #13500 parks hundreds of them on the same traffic. Every engine request is treated as
 * tournament traffic (cash and service calls included), so this is heavier than the real
 * tournament share. A change to the bulkhead that would have parked last night's hands fails here
 * before it merges.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ENGINE_BETWEEN_HANDS_BUDGET_MS } from '../../config/handCompletionSpec.js';
import {
  EventDatabaseBulkhead,
  classifyEventDbOutcome,
  type EventDbOutcome,
  type EventDbPermit,
  type EventDbPriority,
} from './eventDatabaseBulkhead.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const trace = JSON.parse(readFileSync(join(HERE, 'eventDbTrace20261216.fixture.json'), 'utf8')) as {
  source: string;
  minutes: Array<Array<[number, number, number]>>;
};

/** The round trip measured on serving builds on 2026-12-17 (transit floor 91 to 105 ms). */
const TRANSIT_MS = 100;
const EVENTS = 6;
const PRIORITIES: EventDbPriority[] = ['high', 'midhand', 'high', 'normal', 'high', 'midhand'];
const WARM_UP_MS = 3_000;

async function replay(
  minute: Array<[number, number, number]>,
  { transitHeadroom, mixTiers = false }: { transitHeadroom?: number; mixTiers?: boolean } = {}
) {
  let clock = 0;
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock,
    random: () => 0.5,
    log: () => {},
    ...(transitHeadroom === undefined ? {} : { transitHeadroom }),
  });
  const out = new Set<{ permit: EventDbPermit; answeredAt: number; outcome: EventDbOutcome }>();
  const highWaits: number[] = [];
  const served = Array.from({ length: EVENTS }, () => new Set<EventDbPriority>());
  let completed = 0;
  let slowReplies = 0;
  let seq = 0;
  const flush = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  const buckets = new Map(minute.map(([at, n, svc]) => [at, { n, svc }]));
  // Count every reply before shutdown can bypass a blocked queue. The last
  // bucket can itself have a service time above one second.
  const expected = minute.reduce((sum, [, n]) => sum + n, 0);
  const end = minute[minute.length - 1]![0] + 10_000;
  for (clock = 0; clock <= end && completed < expected; clock++) {
    for (const call of [...out]) {
      if (call.answeredAt <= clock) {
        out.delete(call);
        completed++;
        if (call.outcome === 'slow') slowReplies++;
        bulkhead.release(call.permit, call.outcome);
      }
    }
    await flush();
    const bucket = clock % 10 === 0 ? buckets.get(clock) : undefined;
    for (let i = 0; bucket && i < bucket.n; i++) {
      const n = seq++;
      const priority = PRIORITIES[n % PRIORITIES.length]!;
      // Keep the original replay as a control. Rotating the starting event
      // each cycle lets all three tiers contend within each tournament.
      const event = (n + (mixTiers ? Math.floor(n / PRIORITIES.length) : 0)) % EVENTS;
      const askedAt = clock;
      const service = Math.max(1, bucket.svc);
      const send = (permit: EventDbPermit) => {
        served[event]!.add(priority);
        const elapsedMs = TRANSIT_MS + service;
        // The trace has timings but no status codes. A successful reply
        // still carries slow-call feedback when the round trip exceeds 2s.
        out.add({
          permit,
          answeredAt: clock + elapsedMs,
          outcome: classifyEventDbOutcome(200, undefined, elapsedMs),
        });
      };
      const admitted = bulkhead.acquire(`event-${event}`, undefined, priority);
      if (admitted instanceof Promise) {
        void admitted.then((permit) => {
          if (priority === 'high' && askedAt >= WARM_UP_MS) highWaits.push(clock - askedAt);
          send(permit);
        });
      } else {
        if (priority === 'high' && askedAt >= WARM_UP_MS) highWaits.push(0);
        send(admitted);
      }
    }
    await flush();
  }
  expect(seq).toBe(expected);
  expect(completed).toBe(expected);
  expect(out.size).toBe(0);
  expect(bulkhead.snapshot()).toMatchObject({
    totalInFlight: 0,
    parkedByPriority: { high: 0, midhand: 0, normal: 0, rebuy: 0 },
  });
  bulkhead.openForShutdown();
  return {
    served,
    slowReplies,
    highCalls: highWaits.length,
    highParked: highWaits.filter((w) => w > 0).length,
    highOverBudget: highWaits.filter((w) => w > ENGINE_BETWEEN_HANDS_BUDGET_MS).length,
  };
}

describe('a real evening replays through the bulkhead', () => {
  it('the fixture is the recorded evening, not a model', () => {
    expect(trace.source).toContain('2026-12-16');
    expect(trace.minutes).toHaveLength(3);
    const requests = trace.minutes.flat().reduce((sum, [, n]) => sum + n, 0);
    expect(requests).toBeGreaterThan(6_000);
  });

  for (const [index, label] of ['20:44', '20:46', '20:50'].entries()) {
    it(`${label} Chicago: no between-hands call waits past the hand budget`, async () => {
      const run = await replay(trace.minutes[index]!);
      expect(run.highCalls).toBeGreaterThan(500);
      expect(run.highOverBudget, 'a between-hands call waited past the budget').toBe(0);
    });
  }

  it('drains the slowest recorded service time even in the final bucket', async () => {
    const slowest = Math.max(...trace.minutes.flat().map(([, , service]) => service));
    const run = await replay([[0, EVENTS, slowest]]);
    expect(run.slowReplies).toBe(EVENTS);
  });

  it('admits all three priority tiers within each event on the same evening', async () => {
    for (const minute of trace.minutes) {
      const run = await replay(minute, { mixTiers: true });
      for (const tiers of run.served) expect(tiers).toEqual(new Set(PRIORITIES));
      expect(run.highCalls).toBeGreaterThan(500);
      expect(run.highOverBudget).toBe(0);
    }
  });

  it('the same evening under the plain in-flight count parks between-hands calls (the control)', async () => {
    let parked = 0;
    for (const minute of trace.minutes)
      parked += (await replay(minute, { transitHeadroom: 1 })).highParked;
    expect(parked).toBeGreaterThan(100);
  });
});
