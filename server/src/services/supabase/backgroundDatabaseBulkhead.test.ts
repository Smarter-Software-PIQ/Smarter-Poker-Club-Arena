import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_DB_MAX_IN_FLIGHT,
  BACKGROUND_DB_MAX_PARKED,
  BackgroundDatabaseBulkhead,
  currentBackgroundDbLaneSource,
  isInBackgroundDbLane,
  runInBackgroundDbLane,
  type BackgroundDbPermit,
} from './backgroundDatabaseBulkhead.js';
import {
  SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
  SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
  SUPABASE_MAX_CONNECTIONS,
  getSupabaseKeepAliveStats,
} from './client.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BackgroundDatabaseBulkhead (Wave 5B)', () => {
  it('uses synchronous fast-path under maxInFlight and caps concurrency strictly at BACKGROUND_DB_MAX_IN_FLIGHT', async () => {
    expect(BACKGROUND_DB_MAX_IN_FLIGHT).toBe(4);
    expect(BACKGROUND_DB_MAX_PARKED).toBe(256);

    const bulkhead = new BackgroundDatabaseBulkhead();
    const permits: BackgroundDbPermit[] = [];

    for (let i = 0; i < BACKGROUND_DB_MAX_IN_FLIGHT; i++) {
      const acquired = bulkhead.acquire(`sweep-${i}`);
      // Synchronous fast-path: no Promise allocation under bound.
      expect(acquired instanceof Promise).toBe(false);
      permits.push(acquired as BackgroundDbPermit);
    }

    expect(bulkhead.snapshot()).toMatchObject({
      open: false,
      inFlight: 4,
      maxInFlight: 4,
      parked: 0,
      admittedTotal: 4,
      parkedTotal: 0,
    });

    // 5th and 6th calls park FIFO.
    const order: string[] = [];
    const fifth = bulkhead.acquire('sweep-5');
    const sixth = bulkhead.acquire('sweep-6');
    expect(fifth instanceof Promise).toBe(true);
    expect(sixth instanceof Promise).toBe(true);

    const p5 = (fifth as Promise<BackgroundDbPermit>).then((p) => {
      order.push('fifth');
      return p;
    });
    const p6 = (sixth as Promise<BackgroundDbPermit>).then((p) => {
      order.push('sixth');
      return p;
    });

    expect(bulkhead.snapshot()).toMatchObject({
      inFlight: 4,
      parked: 2,
      parkedTotal: 2,
      parkedBySource: { 'sweep-5': 1, 'sweep-6': 1 },
    });

    bulkhead.release(permits[0]!);
    const permit5 = await p5;
    expect(order).toEqual(['fifth']);
    expect(bulkhead.snapshot()).toMatchObject({ inFlight: 4, parked: 1 });

    // Releasing an already-released permit is idempotent.
    bulkhead.release(permits[0]!);
    expect(bulkhead.snapshot().inFlight).toBe(4);

    bulkhead.release(permits[1]!);
    const permit6 = await p6;
    expect(order).toEqual(['fifth', 'sixth']);

    bulkhead.release(permits[2]!);
    bulkhead.release(permits[3]!);
    bulkhead.release(permit5);
    bulkhead.release(permit6);
    expect(bulkhead.snapshot()).toMatchObject({
      inFlight: 0,
      parked: 0,
      inFlightBySource: {},
      parkedBySource: {},
    });
  });

  it('honors caller AbortSignal before acquire and while parked without leaking slots', async () => {
    const bulkhead = new BackgroundDatabaseBulkhead({ maxInFlight: 1, maxParked: 4 });
    const preAborted = new AbortController();
    preAborted.abort(new Error('already_cancelled'));
    expect(() => bulkhead.acquire('pre', preAborted.signal)).toThrow('already_cancelled');

    const first = bulkhead.acquire('holder') as BackgroundDbPermit;
    const ctl = new AbortController();
    const parked = bulkhead.acquire('waiter', ctl.signal) as Promise<BackgroundDbPermit>;
    expect(bulkhead.snapshot().parked).toBe(1);

    const reason = new Error('supabase_timeout');
    ctl.abort(reason);
    await expect(parked).rejects.toBe(reason);

    expect(bulkhead.snapshot()).toMatchObject({
      inFlight: 1,
      parked: 0,
      parkTimeoutsTotal: 1,
    });

    bulkhead.release(first);
    expect(bulkhead.snapshot()).toMatchObject({ inFlight: 0, parked: 0 });
  });

  it('refuses with supabase_timeout when maxParked is reached', () => {
    const bulkhead = new BackgroundDatabaseBulkhead({ maxInFlight: 1, maxParked: 2 });
    const p1 = bulkhead.acquire('s1') as BackgroundDbPermit;
    const w1 = bulkhead.acquire('s2') as Promise<BackgroundDbPermit>;
    const w2 = bulkhead.acquire('s3') as Promise<BackgroundDbPermit>;
    expect(() => bulkhead.acquire('s4')).toThrow('supabase_timeout');
    expect(bulkhead.snapshot().refusedFullTotal).toBe(1);

    bulkhead.openForShutdown();
    void w1.catch(() => {});
    void w2.catch(() => {});
    bulkhead.release(p1);
  });

  it('openForShutdown releases all parked waiters immediately and passes through future calls', async () => {
    const bulkhead = new BackgroundDatabaseBulkhead({ maxInFlight: 1, maxParked: 8 });
    const held = bulkhead.acquire('s1') as BackgroundDbPermit;
    const w1 = bulkhead.acquire('s2') as Promise<BackgroundDbPermit>;
    const w2 = bulkhead.acquire('s3') as Promise<BackgroundDbPermit>;

    bulkhead.openForShutdown();
    const [r1, r2] = await Promise.all([w1, w2]);
    expect(r1.source).toBeNull();
    expect(r2.source).toBeNull();

    const after = bulkhead.acquire('s4');
    expect(after instanceof Promise).toBe(false);
    expect((after as BackgroundDbPermit).source).toBeNull();
    expect(bulkhead.snapshot()).toMatchObject({ open: true, parked: 0 });

    bulkhead.release(held);
    expect(bulkhead.snapshot().inFlight).toBe(0);
  });

  it('scopes background lane membership via AsyncLocalStorage without leaking outside', async () => {
    expect(isInBackgroundDbLane()).toBe(false);
    expect(currentBackgroundDbLaneSource()).toBeNull();

    await runInBackgroundDbLane('HorseLifecycleManager', async () => {
      expect(isInBackgroundDbLane()).toBe(true);
      expect(currentBackgroundDbLaneSource()).toBe('HorseLifecycleManager');
      await Promise.resolve();
      expect(isInBackgroundDbLane()).toBe(true);
      expect(currentBackgroundDbLaneSource()).toBe('HorseLifecycleManager');
    });

    expect(isInBackgroundDbLane()).toBe(false);
    expect(currentBackgroundDbLaneSource()).toBeNull();
  });

  it('getSupabaseKeepAliveStats safely reads undici dispatcher.stats and returns null when absent', () => {
    expect(getSupabaseKeepAliveStats(null)).toBeNull();
    expect(getSupabaseKeepAliveStats({})).toBeNull();
    expect(
      getSupabaseKeepAliveStats({
        get stats() {
          throw new Error('unavailable');
        },
      })
    ).toBeNull();

    const multiOrigin = getSupabaseKeepAliveStats({
      stats: {
        'https://db.supabase.co': {
          connected: 12,
          free: 8,
          pending: 1,
          queued: 0,
          running: 4,
          size: 12,
        },
        'https://other.supabase.co': {
          connected: 2,
          free: 2,
          pending: 0,
          queued: 0,
          running: 0,
          size: 2,
        },
      },
    });
    expect(multiOrigin).toEqual({
      active: true,
      keepAliveTimeoutMs: SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
      keepAliveMaxTimeoutMs: SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
      maxConnections: SUPABASE_MAX_CONNECTIONS,
      origins: {
        'https://db.supabase.co': {
          connected: 12,
          free: 8,
          pending: 1,
          queued: 0,
          running: 4,
          size: 12,
        },
        'https://other.supabase.co': {
          connected: 2,
          free: 2,
          pending: 0,
          queued: 0,
          running: 0,
          size: 2,
        },
      },
      totals: {
        connected: 14,
        free: 10,
        pending: 1,
        queued: 0,
        running: 4,
        size: 14,
      },
    });
  });
});
