/**
 * QUEUE WAIT IS NOT DATABASE SLOWNESS (Nightly 35K, December 30 2026).
 *
 * From 20:45 to past 21:15 Chicago the Nightly 35K (83 tables, 669 players)
 * was restarted by its own watchdog seven times. The database answered in
 * about 100 ms the whole time. A call that waited in the event's own queue
 * and was then answered promptly was reported to the bulkhead as a slow
 * database answer, so the bulkhead halved the event's bound (16 down to 6),
 * which parked more calls (over 200), which were reported slow in turn. Busts
 * then waited past two minutes, the watchdog handed the event to a successor,
 * and the successor's reload of 83 tables refilled the same queue.
 */
import { describe, expect, it } from 'vitest';
import { askAgainWhenTheReplyIsLate } from './lateReplyAskAgain.js';
import {
  EVENT_DB_SLOW_CALL_MS,
  EventDatabaseBulkhead,
  classifyEventDbFailure,
} from './eventDatabaseBulkhead.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('queue wait is not database slowness', () => {
  it('times an answered call from the moment it left for the gateway, not from when it was queued', async () => {
    const parkedMs = 120;
    const answered = await askAgainWhenTheReplyIsLate(
      async (_signal, onDispatched) => {
        await sleep(parkedMs); // waiting for a bulkhead slot
        onDispatched();
        await sleep(5); // the database's own answer
        return new Response('[]', { status: 200 });
      },
      new AbortController().signal,
      undefined,
      []
    );
    expect(answered.response.status).toBe(200);
    expect(answered.elapsedMs).toBeLessThan(parkedMs - 20);
  });

  it('still times a call that is never queued from its start', async () => {
    const answered = await askAgainWhenTheReplyIsLate(
      async (_signal, onDispatched) => {
        onDispatched();
        await sleep(60);
        return new Response('[]', { status: 200 });
      },
      new AbortController().signal,
      undefined,
      []
    );
    expect(answered.elapsedMs).toBeGreaterThanOrEqual(50);
  });

  it('does not call our own deadline congestion when the database held the call under the slow mark', () => {
    // 14 s parked, 1 s on the wire, then the 15 s deadline: the database was
    // never shown to be slow.
    expect(classifyEventDbFailure(new Error('supabase_timeout'), 1_000)).toBe('neutral');
    // A call the database really held is still congestion.
    expect(classifyEventDbFailure(new Error('supabase_timeout'), EVENT_DB_SLOW_CALL_MS)).toBe(
      'congested'
    );
    expect(classifyEventDbFailure(new Error('supabase_timeout'), 15_000)).toBe('congested');
  });

  it('says how many calls of one event are parked', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      maxPerEvent: 1,
      minPerEvent: 1,
      maxAllEvents: 4,
    });
    expect(bulkhead.parkedFor('event')).toBe(0);
    const first = await bulkhead.acquire('event');
    const second = bulkhead.acquire('event');
    expect(second).toBeInstanceOf(Promise);
    expect(bulkhead.parkedFor('event')).toBe(1);
    expect(bulkhead.parkedFor('another-event')).toBe(0);
    bulkhead.release(first, 'ok');
    bulkhead.release(await second, 'ok');
    expect(bulkhead.parkedFor('event')).toBe(0);
  });
});
