import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_DB_MAX_IN_FLIGHT,
  BACKGROUND_DB_MAX_PARKED,
  BackgroundDatabaseBulkhead,
  backgroundDbBulkheadPrometheusLines,
  currentBackgroundDbLaneSource,
  isInBackgroundDbLane,
  runInBackgroundDbLane,
  runOutsideBackgroundDbLane,
  type BackgroundDbPermit,
} from './backgroundDatabaseBulkhead.js';
import {
  SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
  SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
  SUPABASE_MAX_CONNECTIONS,
  createSupabaseKeepAliveDispatcher,
  getSupabaseKeepAliveStats,
  warmSupabaseKeepAlivePool,
} from './client.js';
import { bindToProcessRoot } from './dataActorContext.js';

afterEach(() => {
  vi.useRealTimers();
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

  it('getSupabaseKeepAliveStats reads Node 22 undici v6 Symbol(clients) Map (including empty Map) and a live runtime Agent (Wave 6B)', async () => {
    const clientsSym = Symbol('clients');
    const v6Clients = new Map<string, unknown>([
      [
        'https://db.supabase.co',
        {
          stats: {
            connected: 6,
            free: 4,
            pending: 0,
            queued: 1,
            running: 2,
            size: 6,
          },
        },
      ],
      [
        'https://broken.supabase.co',
        {
          get stats() {
            throw new Error('pool_closed');
          },
        },
      ],
      [
        'https://auth.supabase.co',
        {
          stats: {
            connected: 3,
            free: 3,
            pending: 0,
            queued: 0,
            running: 0,
            size: 3,
          },
        },
      ],
    ]);
    const v6Dispatcher = { [clientsSym]: v6Clients };
    expect(getSupabaseKeepAliveStats(v6Dispatcher)).toEqual({
      active: true,
      keepAliveTimeoutMs: SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
      keepAliveMaxTimeoutMs: SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
      maxConnections: SUPABASE_MAX_CONNECTIONS,
      origins: {
        'https://db.supabase.co': {
          connected: 6,
          free: 4,
          pending: 0,
          queued: 1,
          running: 2,
          size: 6,
        },
        'https://auth.supabase.co': {
          connected: 3,
          free: 3,
          pending: 0,
          queued: 0,
          running: 0,
          size: 3,
        },
      },
      totals: {
        connected: 9,
        free: 7,
        pending: 0,
        queued: 1,
        running: 2,
        size: 9,
      },
    });

    // Empty Symbol(clients) Map on Node 22 undici 6.x still reports active: true with zero totals.
    const emptyV6Dispatcher = { [Symbol('clients')]: new Map() };
    expect(getSupabaseKeepAliveStats(emptyV6Dispatcher)).toEqual({
      active: true,
      keepAliveTimeoutMs: SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
      keepAliveMaxTimeoutMs: SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
      maxConnections: SUPABASE_MAX_CONNECTIONS,
      origins: {},
      totals: {
        connected: 0,
        free: 0,
        pending: 0,
        queued: 0,
        running: 0,
        size: 0,
      },
    });

    // Real runtime Agent constructed via createSupabaseKeepAliveDispatcher() after warming undici.
    const ctl = new AbortController();
    ctl.abort();
    await fetch('http://127.0.0.1:1', { signal: ctl.signal }).catch(() => {});
    const liveAgent = createSupabaseKeepAliveDispatcher();
    expect(liveAgent).toBeDefined();
    const liveStats = getSupabaseKeepAliveStats(liveAgent);
    expect(liveStats).toEqual({
      active: true,
      keepAliveTimeoutMs: SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
      keepAliveMaxTimeoutMs: SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
      maxConnections: SUPABASE_MAX_CONNECTIONS,
      origins: {},
      totals: {
        connected: 0,
        free: 0,
        pending: 0,
        queued: 0,
        running: 0,
        size: 0,
      },
    });
  });

  it('runOutsideBackgroundDbLane clears background lane for synchronous work, Promises, and spawned timers without leaking back in (Wave 6B)', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 16, 12, 0, 0) });

    let syncInLane: boolean | null = null;
    let syncSource: string | null = 'unset';
    let promiseInLane: boolean | null = null;
    let timerInLane: boolean | null = null;
    let afterNestedInLane: boolean | null = null;

    await runInBackgroundDbLane('HorseSessionRotator', async () => {
      expect(isInBackgroundDbLane()).toBe(true);
      expect(currentBackgroundDbLaneSource()).toBe('HorseSessionRotator');

      await runOutsideBackgroundDbLane(async () => {
        syncInLane = isInBackgroundDbLane();
        syncSource = currentBackgroundDbLaneSource();

        // A nested background lane run must not restore the outer lane upon exit (Node 22 safe).
        runInBackgroundDbLane('NestedSweep', () => {
          expect(isInBackgroundDbLane()).toBe(true);
          expect(currentBackgroundDbLaneSource()).toBe('NestedSweep');
        });
        afterNestedInLane = isInBackgroundDbLane();

        setTimeout(() => {
          timerInLane = isInBackgroundDbLane();
        }, 50);

        await Promise.resolve();
        promiseInLane = isInBackgroundDbLane();
      });

      // Outer background sweep still retains its lane after returning.
      expect(isInBackgroundDbLane()).toBe(true);
      expect(currentBackgroundDbLaneSource()).toBe('HorseSessionRotator');
    });

    await vi.advanceTimersByTimeAsync(100);
    expect(syncInLane).toBe(false);
    expect(syncSource).toBeNull();
    expect(afterNestedInLane).toBe(false);
    expect(promiseInLane).toBe(false);
    expect(timerInLane).toBe(false);
    expect(isInBackgroundDbLane()).toBe(false);
  });

  it('bindToProcessRoot clears inherited background lane while allowing explicit opt-in via runInBackgroundDbLane (Wave 6B)', async () => {
    const rootWork = bindToProcessRoot(() => ({
      beforeOptIn: isInBackgroundDbLane(),
      insideOptIn: runInBackgroundDbLane('TournamentBrainContext', () => ({
        inLane: isInBackgroundDbLane(),
        source: currentBackgroundDbLaneSource(),
      })),
      afterOptIn: isInBackgroundDbLane(),
    }));

    const result = runInBackgroundDbLane('HorseSessionRotator', () => rootWork());
    expect(result).toEqual({
      beforeOptIn: false,
      insideOptIn: { inLane: true, source: 'TournamentBrainContext' },
      afterOptIn: false,
    });
  });

  it('exposes BackgroundDatabaseBulkhead Prometheus exposition lines accurately (Wave 6B)', async () => {
    const bulkhead = new BackgroundDatabaseBulkhead({ maxInFlight: 1, maxParked: 1 });
    const p1 = bulkhead.acquire('sweep-a') as BackgroundDbPermit;
    const ctl = new AbortController();
    const parked = bulkhead.acquire('sweep-b', ctl.signal) as Promise<BackgroundDbPermit>;
    expect(() => bulkhead.acquire('sweep-c')).toThrow('supabase_timeout');

    const lines = bulkhead.toPrometheusLines().join('\n');
    expect(lines).toContain('poker_background_db_bulkhead_open 0');
    expect(lines).toContain('poker_background_db_bulkhead_in_flight 1');
    expect(lines).toContain('poker_background_db_bulkhead_max_in_flight 1');
    expect(lines).toContain('poker_background_db_bulkhead_parked_current 1');
    expect(lines).toContain('poker_background_db_bulkhead_admitted_total 1');
    expect(lines).toContain('poker_background_db_bulkhead_parked_total 1');
    expect(lines).toContain('poker_background_db_bulkhead_refused_full_total 1');

    ctl.abort(new Error('supabase_timeout'));
    await expect(parked).rejects.toThrow('supabase_timeout');
    bulkhead.release(p1);
    expect(bulkhead.toPrometheusLines().join('\n')).toContain(
      'poker_background_db_bulkhead_park_timeouts_total 1'
    );

    const singletonLines = backgroundDbBulkheadPrometheusLines().join('\n');
    expect(singletonLines).toContain('# TYPE poker_background_db_bulkhead_in_flight gauge');
    expect(singletonLines).toContain('poker_background_db_bulkhead_max_in_flight 4');
  });

  it('warmSupabaseKeepAlivePool pre-warms undici dispatcher and fires concurrent GET probes under a 2s budget without ever throwing (Wave 7B)', async () => {
    const calls: Array<{ url: string; method: string; hasDispatcher: boolean }> = [];
    const fakeDispatcher = { tag: 'warm-agent' };
    let resolveSecondWave!: () => void;
    const secondWaveGate = new Promise<void>((r) => {
      resolveSecondWave = r;
    });
    let secondWaveStarted = 0;

    const fakeFetch = vi.fn(async (input: any, init: any = {}) => {
      const hasDispatcher = init.dispatcher === fakeDispatcher;
      calls.push({ url: String(input), method: String(init.method), hasDispatcher });
      if (hasDispatcher) {
        secondWaveStarted += 1;
        if (secondWaveStarted === 3) resolveSecondWave();
        await secondWaveGate;
      }
      return new Response(null, { status: 200 });
    });

    // Default VITEST guard skips network calls cleanly.
    await warmSupabaseKeepAlivePool(4, { fetchFn: fakeFetch as unknown as typeof fetch });
    expect(fakeFetch).not.toHaveBeenCalled();

    // Explicit opt-in runs 1 cold init GET + 3 concurrent warm GET probes on dispatcher (never HEAD:
    // undici closes the socket after a HEAD, 2026-12-17).
    await warmSupabaseKeepAlivePool(4, {
      url: 'https://example.supabase.co',
      fetchFn: fakeFetch as unknown as typeof fetch,
      resolveDispatcher: () => fakeDispatcher,
      skipVitestGuard: true,
    });
    expect(calls).toHaveLength(4);
    expect(calls[0]).toEqual({
      url: 'https://example.supabase.co/auth/v1/health',
      method: 'GET',
      hasDispatcher: false,
    });
    expect(calls.slice(1)).toEqual([
      { url: 'https://example.supabase.co/auth/v1/health', method: 'GET', hasDispatcher: true },
      { url: 'https://example.supabase.co/auth/v1/health', method: 'GET', hasDispatcher: true },
      { url: 'https://example.supabase.co/auth/v1/health', method: 'GET', hasDispatcher: true },
    ]);

    // Invalid URL and throwing fetch never reject or throw.
    await expect(
      warmSupabaseKeepAlivePool(4, { url: 'not-a-valid-url', skipVitestGuard: true })
    ).resolves.toBeUndefined();
    await expect(
      warmSupabaseKeepAlivePool(4, {
        url: 'https://example.supabase.co',
        fetchFn: (async () => {
          throw new Error('network down');
        }) as unknown as typeof fetch,
        resolveDispatcher: () => fakeDispatcher,
        skipVitestGuard: true,
      })
    ).resolves.toBeUndefined();
  });
});
