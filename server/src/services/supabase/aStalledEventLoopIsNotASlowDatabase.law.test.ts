/**
 * A STALLED EVENT LOOP IS NOT A SLOW DATABASE (Nightly 35K, December 30 2026).
 *
 * A call is timed from the moment it leaves for the gateway to the moment the
 * engine reads the reply. The engine reads nothing while its event loop is
 * busy, so a 100 ms answer read two seconds late was labelled a slow
 * database, by every call open at that moment. That is the false evidence
 * that held the Nightly 35K's lane at 6 of 16 for forty minutes.
 *
 * The last two tests run the engine's real bounded fetch (client.ts) with a
 * really stalled loop, so they fail on the code before this file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({ fetches: [] as Array<typeof fetch> }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options: { global: { fetch: typeof fetch } }) => {
    captured.fetches.push(options.global.fetch);
    return {};
  },
}));
vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));

import {
  EVENT_DB_SLOW_CALL_MS,
  classifyEventDbFailure,
  classifyEventDbOutcome,
} from './eventDatabaseBulkhead.js';
import {
  EVENT_LOOP_STALL_IGNORE_MS,
  EVENT_LOOP_STALL_SAMPLE_MS,
  EVENT_LOOP_STALL_UNKNOWN_AFTER_MS,
  EventLoopStallClock,
} from './eventLoopStall.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Hold the event loop: nothing else in this process runs until it returns. */
const stallTheLoop = (ms: number): void => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    /* a long synchronous turn */
  }
};

describe('the stall clock', () => {
  const clock = () => {
    let at = 1_000;
    const stall = new EventLoopStallClock({ now: () => at, timer: false });
    return {
      stall,
      /** The sampler's timer runs `lateMs` after it was due. */
      tickLate: (lateMs: number) => {
        at += EVENT_LOOP_STALL_SAMPLE_MS + lateMs;
        stall.tick();
      },
      pass: (ms: number) => {
        at += ms;
      },
    };
  };

  it('counts nothing while the timer runs on time', () => {
    const { stall, tickLate } = clock();
    const before = stall.stalledMs();
    for (let i = 0; i < 200; i++) tickLate(i % 3);
    expect(stall.stalledSince(before)).toBe(0);
  });

  it('does not count timer jitter', () => {
    const { stall, tickLate } = clock();
    for (let i = 0; i < 100; i++) tickLate(EVENT_LOOP_STALL_IGNORE_MS - 1);
    expect(stall.stalledMs()).toBe(0);
  });

  it('counts how late the timer ran', () => {
    const { stall, tickLate } = clock();
    const before = stall.stalledMs();
    tickLate(0);
    tickLate(1_900);
    tickLate(0);
    tickLate(300);
    expect(stall.stalledSince(before)).toBe(2_200);
  });

  it('a reading sees a stall whose overdue tick has not run yet, and does not count it twice', () => {
    const { stall, pass, tickLate } = clock();
    const before = stall.stalledMs();
    pass(EVENT_LOOP_STALL_SAMPLE_MS + 1_900); // the tick is 1,900 ms overdue
    expect(stall.stalledSince(before)).toBe(1_900);
    tickLate(-EVENT_LOOP_STALL_SAMPLE_MS); // it runs now
    expect(stall.stalledSince(before)).toBe(1_900);
    tickLate(0);
    expect(stall.stalledSince(before)).toBe(1_900);
  });

  it('does not believe lateness past the stated limit', () => {
    const { stall, pass, tickLate } = clock();
    pass(EVENT_LOOP_STALL_SAMPLE_MS + EVENT_LOOP_STALL_UNKNOWN_AFTER_MS);
    expect(stall.stalledMs()).toBe(0);
    tickLate(-EVENT_LOOP_STALL_SAMPLE_MS);
    expect(stall.stalledMs()).toBe(0);
  });

  it('measures a real stall of the real loop', async () => {
    const stall = new EventLoopStallClock();
    const before = stall.stalledMs();
    await sleep(120);
    expect(stall.stalledSince(before)).toBeLessThan(100);
    const quiet = stall.stalledMs();
    stallTheLoop(400);
    const seen = stall.stalledSince(quiet);
    stall.stop();
    expect(seen).toBeGreaterThanOrEqual(300);
    expect(seen).toBeLessThan(600);
  });

  it('measures nothing on a fake clock and leaves no timer on it', () => {
    vi.useFakeTimers({ now: new Date('2026-12-31T02:46:00Z') });
    try {
      const stall = new EventLoopStallClock();
      const before = stall.stalledMs();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(60_000);
      expect(stall.stalledSince(before)).toBe(0);
      stall.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('what a stalled loop takes off the evidence', () => {
  const SLOW = EVENT_DB_SLOW_CALL_MS;

  it('an answer read late by a stalled loop is not a slow database', () => {
    expect(classifyEventDbOutcome(200, undefined, SLOW + 100, { loopStalledMs: 1_900 })).toBe(
      'neutral'
    );
    // Nor is it proof of a prompt one.
    expect(classifyEventDbOutcome(200, undefined, SLOW + 100, { loopStalledMs: 1_900 })).not.toBe(
      'ok'
    );
  });

  it('an answer the database really held is still slow, stall or no stall', () => {
    expect(classifyEventDbOutcome(200, undefined, SLOW + 100)).toBe('slow');
    expect(classifyEventDbOutcome(200, undefined, SLOW + 100, { loopStalledMs: 0 })).toBe('slow');
    expect(classifyEventDbOutcome(200, undefined, SLOW + 100, { loopStalledMs: 99 })).toBe('slow');
    expect(classifyEventDbOutcome(200, undefined, 2 * SLOW + 100, { loopStalledMs: SLOW })).toBe(
      'slow'
    );
    expect(classifyEventDbOutcome(200, undefined, SLOW + 100, { loopStalledMs: Number.NaN })).toBe(
      'slow'
    );
    expect(classifyEventDbOutcome(200, undefined, SLOW + 100, { loopStalledMs: -5_000 })).toBe(
      'slow'
    );
  });

  it('a real refusal is congestion whatever the loop did', () => {
    expect(classifyEventDbOutcome(503, undefined, 100, { loopStalledMs: 5_000 })).toBe('congested');
    expect(classifyEventDbOutcome(504, undefined, SLOW + 1, { loopStalledMs: 5_000 })).toBe(
      'congested'
    );
    expect(classifyEventDbOutcome(500, '57014', SLOW + 1, { loopStalledMs: 5_000 })).toBe(
      'congested'
    );
    expect(classifyEventDbOutcome(409, '55P03', 50, { loopStalledMs: 5_000 })).toBe('congested');
  });

  it('a prompt answer is still a prompt answer', () => {
    expect(classifyEventDbOutcome(200, undefined, 120, { loopStalledMs: 5_000 })).toBe('ok');
  });

  it('a deadline that came due while the loop was stalled is not congestion; one the database earned is', () => {
    const timeout = new Error('supabase_timeout');
    expect(classifyEventDbFailure(timeout, SLOW + 100, 1_900)).toBe('neutral');
    expect(classifyEventDbFailure(timeout, SLOW + 100)).toBe('congested');
    expect(classifyEventDbFailure(timeout, 15_000, 3_000)).toBe('congested');
    expect(classifyEventDbFailure(timeout, 15_000, Number.NaN)).toBe('congested');
  });
});

describe('the real bounded fetch', () => {
  const TOURNAMENT = '8dc7e413-de2f-40fe-be2b-8e819e709e5a';
  const AUTHORITY = {
    tournamentId: TOURNAMENT,
    leaseGeneration: '22222222-2222-4222-8222-222222222222',
  };

  beforeEach(async () => {
    vi.resetModules();
    captured.fetches.length = 0;
    await import('./client.js');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** One event call through client.ts; resolves with what the bulkhead was told. */
  async function outcomeOfOneCall(databaseMs: number, stallMs: number): Promise<string[]> {
    const { eventDatabaseBulkhead } = await import('./eventDatabaseBulkhead.js');
    const { runWithTournamentDataAuthority } = await import('./dataActorContext.js');
    const told: string[] = [];
    const release = eventDatabaseBulkhead.release.bind(eventDatabaseBulkhead);
    vi.spyOn(eventDatabaseBulkhead, 'release').mockImplementation((permit, outcome) => {
      told.push(outcome);
      release(permit, outcome);
    });
    let answerAfterMs = 20;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await sleep(answerAfterMs);
        return new Response('{}', { status: 200 });
      })
    );
    // Let the stall clock take a few on-time ticks first.
    const warm = runWithTournamentDataAuthority(AUTHORITY, () =>
      captured.fetches[0]('https://example.test/rest/v1/rpc/x', { method: 'POST' })
    );
    await warm;
    await sleep(150);
    told.length = 0;
    answerAfterMs = databaseMs;
    const call = runWithTournamentDataAuthority(AUTHORITY, () =>
      captured.fetches[0]('https://example.test/rest/v1/rpc/x', { method: 'POST' })
    ) as Promise<Response>;
    await sleep(20); // the request has left
    if (stallMs > 0) stallTheLoop(stallMs);
    expect((await call).status).toBe(200);
    return told;
  }

  it('a 100 ms answer read late by a stalled loop is not reported slow', async () => {
    const told = await outcomeOfOneCall(100, EVENT_DB_SLOW_CALL_MS + 300);
    expect(told).toEqual(['neutral']);
  }, 20_000);

  it('an answer the database took that long over is reported slow', async () => {
    const told = await outcomeOfOneCall(EVENT_DB_SLOW_CALL_MS + 300, 0);
    expect(told).toEqual(['slow']);
  }, 20_000);
});
