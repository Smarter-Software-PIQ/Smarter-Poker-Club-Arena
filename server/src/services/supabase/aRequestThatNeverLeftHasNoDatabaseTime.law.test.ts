/**
 * A REQUEST THAT NEVER LEFT HAS NO DATABASE TIME (Nightly 35K, December 30 2026).
 *
 * The Nightly 35K restart loop began with time in the engine's own queue being
 * reported as a slow database (queueWaitIsNotDatabaseSlowness.law.test.ts).
 * The same mistake stood in three more places, each of which tells a
 * controller or an alarm that the database is unhealthy:
 *
 *   1. A call that ran out its deadline while still parked behind its event's
 *      bound was counted in poker_db_lost_replies_total (the DatabaseRepliesLost
 *      alarm), though it was never sent and the database lost nothing.
 *   2. The same call's whole parked time was observed into
 *      poker_db_rpc_duration_ms as if the database had taken it.
 *   3. A lock timeout on the purchase lane (purchases queueing behind one
 *      another) raised the streak the hand-path halving rule reads, so the next
 *      single slow hand-path answer halved the event's bound.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({
  fetches: [] as Array<typeof fetch>,
  rpcAttempts: [] as number[],
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options: { global: { fetch: typeof fetch } }) => {
    captured.fetches.push(options.global.fetch);
    return {};
  },
}));
vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../../observability/engineInstruments.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../observability/engineInstruments.js')>()),
  recordDbRpcAttempt: (_input: unknown, durationMs: number) => {
    captured.rpcAttempts.push(durationMs);
  },
}));

const TOURNAMENT = '11111111-1111-4111-8111-111111111111';
const AUTHORITY = {
  tournamentId: TOURNAMENT,
  leaseGeneration: '22222222-2222-4222-8222-222222222222',
};
const DEADLINE_MS = 100;

beforeEach(async () => {
  vi.resetModules();
  captured.fetches.length = 0;
  captured.rpcAttempts.length = 0;
  vi.stubEnv('SUPABASE_TIMEOUT_MS', String(DEADLINE_MS));
  await import('./client.js');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('a request that never left has no database time', () => {
  it('a call that times out parked is not a lost database reply and has no database duration', async () => {
    const { eventDatabaseBulkhead, EVENT_DB_MAX_IN_FLIGHT } =
      await import('./eventDatabaseBulkhead.js');
    const { runWithTournamentDataAuthority } = await import('./dataActorContext.js');
    const { dbReplyTotals, resetDbReplyTotalsForTests } = await import('./dbReplyMetrics.js');
    resetDbReplyTotalsForTests();
    const held = Array.from({ length: EVENT_DB_MAX_IN_FLIGHT }, () =>
      eventDatabaseBulkhead.acquire(TOURNAMENT, undefined, 'high')
    );
    expect(held.every((permit) => !(permit instanceof Promise))).toBe(true);
    const transport = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', transport);
    try {
      const outcome = await runWithTournamentDataAuthority(AUTHORITY, () =>
        captured.fetches[0]('https://example.test/rest/v1/rpc/x', { method: 'POST' }).then(
          () => 'success',
          (error: Error) => error.message
        )
      );
      // The caller still hears the ordinary timeout.
      expect(outcome).toBe('supabase_timeout');
      expect(transport).not.toHaveBeenCalled();
      // The database was never asked: nothing was lost and nothing was timed.
      expect(dbReplyTotals().lost).toEqual({ deadline: 0, network: 0, gateway: 0 });
      expect(captured.rpcAttempts).toEqual([]);
    } finally {
      for (const permit of held) eventDatabaseBulkhead.release(permit as never, 'neutral');
    }
  });

  it('a call the database really held past the deadline is still a lost reply, timed from its send', async () => {
    const { runWithTournamentDataAuthority } = await import('./dataActorContext.js');
    const { dbReplyTotals, resetDbReplyTotalsForTests } = await import('./dbReplyMetrics.js');
    resetDbReplyTotalsForTests();
    const transport = vi.fn(
      (_input: unknown, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason), {
            once: true,
          });
        })
    );
    vi.stubGlobal('fetch', transport);
    const outcome = await runWithTournamentDataAuthority(AUTHORITY, () =>
      captured.fetches[0]('https://example.test/rest/v1/rpc/x', { method: 'POST' }).then(
        () => 'success',
        (error: Error) => error.message
      )
    );
    expect(outcome).toBe('supabase_timeout');
    expect(transport).toHaveBeenCalled();
    expect(dbReplyTotals().lost.deadline).toBe(1);
    expect(captured.rpcAttempts).toHaveLength(1);
    expect(captured.rpcAttempts[0]).toBeGreaterThanOrEqual(DEADLINE_MS - 20);
  });

  it('a failed attempt is timed only while the gateway or the money lane held it', async () => {
    const { databaseHeldMsOfFailedAttempt } = await import('./client.js');
    const never = {
      gatewayDispatched: false,
      sentAt: 0,
      moneyLaneAskedAt: 0,
      moneyLaneReturnedAt: 0,
    };
    // 14 s parked, never sent (also: ended between its slot and its send).
    expect(databaseHeldMsOfFailedAttempt(14_000, { ...never, sentAt: 10 })).toBeNull();
    // Sent at 13 s after 13 s parked, deadline at 15 s: the database held it 2 s.
    expect(
      databaseHeldMsOfFailedAttempt(15_000, { ...never, gatewayDispatched: true, sentAt: 13_000 })
    ).toBe(2_000);
    // Still with the money lane when the deadline fired: that is database time.
    expect(databaseHeldMsOfFailedAttempt(15_000, { ...never, moneyLaneAskedAt: 5_000 })).toBe(
      10_000
    );
    // The lane gave it back unanswered and it then timed out parked: never sent again.
    expect(
      databaseHeldMsOfFailedAttempt(15_000, {
        ...never,
        moneyLaneAskedAt: 5_000,
        moneyLaneReturnedAt: 5_100,
      })
    ).toBeNull();
  });

  it('congestion on the purchase lane does not arm the hand-path bound to halve', async () => {
    const { EventDatabaseBulkhead, EVENT_DB_SLOW_CALL_MS } =
      await import('./eventDatabaseBulkhead.js');
    let clock = 0;
    const bulkhead = new EventDatabaseBulkhead({ log: () => {}, now: () => clock });
    const limitOf = () => bulkhead.snapshot().events.find((e) => e.key === 'event')?.limit;
    const keepsTheEvent = await bulkhead.acquire('event');
    const purchase = await bulkhead.acquire('event', undefined, 'normal', 'serialized_rebuy');
    const handPath = await bulkhead.acquire('event');
    const full = limitOf();
    // Purchases queueing behind one another in the database: a lane lock timeout.
    bulkhead.release(purchase, 'congested');
    // One slow hand-path answer on its own is not yet a reason to halve.
    clock += EVENT_DB_SLOW_CALL_MS;
    bulkhead.release(handPath, 'slow');
    expect(limitOf()).toBe(full);
    // Two in a row still are.
    const second = await bulkhead.acquire('event');
    clock += EVENT_DB_SLOW_CALL_MS;
    bulkhead.release(second, 'slow');
    expect(limitOf()).toBeLessThan(full!);
    bulkhead.release(keepsTheEvent, 'neutral');
    bulkhead.openForShutdown();
  });
});
