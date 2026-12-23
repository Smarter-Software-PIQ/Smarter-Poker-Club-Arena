import React, { useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ROOT = resolve(__dirname, '../..');

type FakeEngineCallbacks = {
  tableId: string;
  onSnapshot: (snap: Record<string, unknown>, seq: number) => void;
  onStatus: (status: string) => void;
  onError?: (err: { code?: number; reason?: string }) => void;
  onEvent?: (payload: Record<string, unknown>) => void;
  onUserEvent?: (payload: Record<string, unknown>) => void;
};

const engineClients: FakeEngineCallbacks[] = [];

vi.mock('../../src/services/EngineStateClient', () => ({
  default: class FakeEngineStateClient {
    constructor(opts: FakeEngineCallbacks) {
      engineClients.push(opts);
    }
    noteScheduledRestart() {}
    setOwnUserId() {}
    async connect() {}
    disconnect() {}
    requestSnapshot() {}
    reconnectNow() {}
    probeLink() {}
    sendRenderAck() {}
  },
}));

import {
  shouldCommitHiddenSnapshot,
  useEngineTableState,
} from '../../src/hooks/useEngineTableState';
import { REALTIME_REFUSAL_COOLDOWN_MS, RealtimeAdmission } from '../../src/lib/realtimeAdmission';
import { supabase } from '../../src/lib/supabase';
import { supabaseConnectionWatchdog } from '../../src/utils/supabaseConnectionWatchdog';
import { masterBus } from '../../src/core/MasterBus';
import ErrorBoundary from '../../src/components/common/ErrorBoundary';
import { canAdoptStaleShellOnIdle, isShellTableRoute } from '../../src/hooks/useShellUpdateGate';

afterEach(() => {
  cleanup();
  engineClients.length = 0;
  supabaseConnectionWatchdog.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('1. useEngineTableState — non-blocking FIFO delivery & hidden-slot churn gating', () => {
  it('delivers back-to-back discrete onEvent and onUserEvent frames in strict FIFO order without flushSync', () => {
    const delivered: string[] = [];

    function Harness() {
      const { lastEvent, lastUserEvent } = useEngineTableState('table-fifo', {
        ownUserId: 'hero-1',
        isVisible: true,
      });
      useEffect(() => {
        if (lastEvent?.type) delivered.push(`event:${String(lastEvent.type)}`);
      }, [lastEvent]);
      useEffect(() => {
        if (lastUserEvent?.kind) delivered.push(`user:${String(lastUserEvent.kind)}`);
      }, [lastUserEvent]);
      return null;
    }

    render(<Harness />);
    expect(engineClients).toHaveLength(1);

    act(() => {
      engineClients[0].onEvent?.({ type: 'HAND_STARTED' });
      engineClients[0].onEvent?.({ type: 'PLAYER_ACTION' });
      engineClients[0].onUserEvent?.({ kind: 'hole_cards' });
      engineClients[0].onEvent?.({ type: 'COMMUNITY_CARDS_DEALT' });
      engineClients[0].onUserEvent?.({ kind: 'pre_action' });
    });

    expect(delivered).toEqual([
      'event:HAND_STARTED',
      'event:PLAYER_ACTION',
      'user:hole_cards',
      'event:COMMUNITY_CARDS_DEALT',
      'user:pre_action',
    ]);
  });

  it('parks intermediate villain cosmetic snapshots while hidden, commits hero turns immediately, and syncs on visible', () => {
    let renderCount = 0;
    let latestPot: unknown = null;
    let latestCurrentPlayer: unknown = null;

    function HiddenTableHarness({ visible }: { visible: boolean }) {
      renderCount += 1;
      const { snapshot } = useEngineTableState('table-hidden', {
        ownUserId: 'hero-1',
        isVisible: visible,
      });
      latestPot = snapshot?.pot ?? null;
      latestCurrentPlayer = snapshot?.current_player ?? null;
      return null;
    }

    const baseSnap = {
      table_id: 'table-hidden',
      hand_number: 42,
      hand_id: 'h-42',
      stage: 'flop',
      max_seats: 6,
      pot: 100,
      current_player: 'villain-2',
      players: [
        { seat: 1, user_id: 'hero-1', stack: 500, bet: 0, status: 'active' },
        { seat: 2, user_id: 'villain-2', stack: 400, bet: 20, status: 'active' },
      ],
    };

    const view = render(<HiddenTableHarness visible={false} />);
    act(() => {
      engineClients[0].onSnapshot(baseSnap, 1);
    });
    const afterInitialCommit = renderCount;
    expect(latestPot).toBe(100);

    // Villain bet/pot cosmetic delta on hidden tab: parked without re-rendering
    act(() => {
      engineClients[0].onSnapshot(
        {
          ...baseSnap,
          pot: 140,
          current_player: 'villain-3',
          players: [
            { seat: 1, user_id: 'hero-1', stack: 500, bet: 0, status: 'active' },
            { seat: 2, user_id: 'villain-2', stack: 360, bet: 60, status: 'active' },
          ],
        },
        2
      );
    });
    expect(renderCount).toBe(afterInitialCommit);
    expect(latestPot).toBe(100);

    // Becoming visible flushes the deferred snapshot immediately
    view.rerender(<HiddenTableHarness visible={true} />);
    expect(latestPot).toBe(140);

    // Hide again, then transition turn to hero-1: MUST commit immediately even while hidden!
    view.rerender(<HiddenTableHarness visible={false} />);
    act(() => {
      engineClients[0].onSnapshot(
        {
          ...baseSnap,
          pot: 200,
          current_player: 'hero-1',
        },
        3
      );
    });
    expect(latestPot).toBe(200);
    expect(latestCurrentPlayer).toBe('hero-1');
    expect(
      shouldCommitHiddenSnapshot(baseSnap, { ...baseSnap, current_player: 'hero-1' }, 'hero-1')
    ).toBe(true);
  });
});

describe('2. RealtimeAdmission & sendRest — recoverable latches and wake GET-only retry', () => {
  it('auto-recovers RealtimeAdmission refusal after cooldown or online event instead of latching forever', () => {
    vi.useFakeTimers();
    let shouldFail = true;
    let attempts = 0;

    class FlakySocket {
      url: string;
      addEventListener = vi.fn();
      constructor(url: string | URL) {
        attempts += 1;
        if (shouldFail) {
          throw new Error('Offline WebSocket refused');
        }
        this.url = String(url);
      }
    }

    const admission = new RealtimeAdmission(FlakySocket as unknown as typeof WebSocket);
    // First attempt refuses and latches
    const s1 = new admission.transport('wss://example.supabase.co/realtime/v1/websocket');
    expect(s1.readyState).toBe(3);
    expect(attempts).toBe(1);
    expect(admission.getRefusedError()).not.toBeNull();

    // Immediate retry within cooldown is short-circuited (no reconnect storm)
    new admission.transport('wss://example.supabase.co/realtime/v1/websocket');
    expect(attempts).toBe(1);

    // After 15s cooldown, transport probes again and succeeds
    shouldFail = false;
    vi.advanceTimersByTime(REALTIME_REFUSAL_COOLDOWN_MS + 50);
    const s3 = new admission.transport('wss://example.supabase.co/realtime/v1/websocket');
    expect(attempts).toBe(2);
    expect(admission.getRefusedError()).toBeNull();
    expect(s3.url).toContain('wss://example.supabase.co');

    // Re-latch and prove immediate recovery on window `online`
    shouldFail = true;
    new admission.transport('wss://example.supabase.co/realtime/v1/websocket');
    expect(admission.getRefusedError()).not.toBeNull();
    shouldFail = false;
    window.dispatchEvent(new Event('online'));
    expect(admission.getRefusedError()).toBeNull();
    new admission.transport('wss://example.supabase.co/realtime/v1/websocket');
    expect(attempts).toBe(4);
  });

  it('retries a wake-window TypeError("Load failed") once after 300ms strictly for GET/HEAD, never for POST or RPC writes', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://unit.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-for-unit-tests');
    const actualSupabase =
      await vi.importActual<typeof import('../../src/lib/supabase')>('../../src/lib/supabase');
    const realFetch = globalThis.fetch;
    try {
      const now = Date.now();
      actualSupabase.noteSupabaseForegroundWake(now);

      // 1. Idempotent GET succeeds on single 300ms silent retry
      const getFetch = vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Load failed'))
        .mockResolvedValueOnce(new Response(JSON.stringify([{ id: 1 }]), { status: 200 }));
      globalThis.fetch = getFetch as unknown as typeof fetch;

      const getPromise = actualSupabase.sendRest(
        'https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/clubs?select=id',
        {
          method: 'GET',
        }
      );
      await vi.advanceTimersByTimeAsync(actualSupabase.WAKE_GET_RETRY_DELAY_MS + 20);
      const getResp = await getPromise;
      expect(getResp.status).toBe(200);
      expect(getFetch).toHaveBeenCalledTimes(2);

      // 2. Non-idempotent POST write MUST NEVER retry on wake TypeError
      const postFetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
      globalThis.fetch = postFetch as unknown as typeof fetch;
      await expect(
        actualSupabase.sendRest('https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/club_members', {
          method: 'POST',
          body: '{}',
        })
      ).rejects.toThrow('Load failed');
      expect(postFetch).toHaveBeenCalledTimes(1);

      // 3. /rest/v1/rpc/* MUST NEVER retry even if invoked with GET
      const rpcFetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
      globalThis.fetch = rpcFetch as unknown as typeof fetch;
      await expect(
        actualSupabase.sendRest(
          'https://kuklfnapbkmacvwxktbh.supabase.co/rest/v1/rpc/fn_take_seat_and_buy_in',
          {
            method: 'GET',
          }
        )
      ).rejects.toThrow('Load failed');
      expect(rpcFetch).toHaveBeenCalledTimes(1);
    } finally {
      actualSupabase.noteSupabaseForegroundWake(0);
      globalThis.fetch = realFetch;
    }
  });
});

describe('3. supabaseConnectionWatchdog — non-clobbering channel recovery', () => {
  it('reconnects transport and calls channel.rejoin() without calling channel.subscribe() or clobbering consumer callbacks', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://certification.supabase.invalid');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'sb_publishable_certification');
    const realFetch = globalThis.fetch;
    const sbRecord = supabase as unknown as Record<string, unknown>;
    const prevGetChannels = sbRecord.getChannels;
    const prevRealtime = sbRecord.realtime;
    try {
      const consumerCallback = vi.fn();
      const subscribeSpy = vi.fn();
      const rejoinSpy = vi.fn();
      const connectSpy = vi.fn();
      const fakeChannel = {
        state: 'closed',
        topic: 'realtime:club-1',
        rejoin: rejoinSpy,
        subscribe: subscribeSpy,
        consumerCallback,
      };
      sbRecord.getChannels = vi.fn().mockReturnValue([fakeChannel]);
      sbRecord.realtime = {
        isConnected: vi.fn().mockReturnValue(false),
        connect: connectSpy,
      };
      const busSpy = vi.spyOn(masterBus, 'emit');

      const wd = supabaseConnectionWatchdog as unknown as {
        checkHealth: () => Promise<void>;
        consecutiveFailures: number;
        isConnected: boolean;
      };
      wd.isConnected = false;
      wd.consecutiveFailures = 5;

      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
      }) as unknown as typeof fetch;

      await wd.checkHealth();

      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(rejoinSpy).toHaveBeenCalledTimes(1);
      expect(subscribeSpy).not.toHaveBeenCalled();
      expect(busSpy).toHaveBeenCalledWith(
        'CONNECTION_RESTORED',
        expect.objectContaining({ timestamp: expect.any(Number) })
      );
    } finally {
      sbRecord.getChannels = prevGetChannels;
      sbRecord.realtime = prevRealtime;
      globalThis.fetch = realFetch;
    }
  });
});

describe('4. ErrorBoundary — resetKeys auto-reset and in-place Try Again recovery', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('resets automatically when resetKeys change and recovers in-place via Try Again button', () => {
    let shouldCrash = true;
    const onReset = vi.fn(() => {
      shouldCrash = false;
    });

    function CrashableTable({ label }: { label: string }) {
      if (shouldCrash) {
        throw new Error('Transient table render fault');
      }
      return <div data-testid="recovered-table">{label}</div>;
    }

    const view = render(
      <ErrorBoundary resetKeys={['/table/t-1']} onReset={onReset}>
        <CrashableTable label="Table 1 Live" />
      </ErrorBoundary>
    );

    expect(screen.getByText('Something Went Wrong')).toBeTruthy();

    // Clicking "Try Again" invokes onReset and re-renders children cleanly in-place
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('recovered-table').textContent).toBe('Table 1 Live');

    // Crash again, then navigate to a new route key -> auto-resets via resetKeys!
    shouldCrash = true;
    view.rerender(
      <ErrorBoundary resetKeys={['/table/t-1']}>
        <CrashableTable label="Table 1 Crashed" />
      </ErrorBoundary>
    );
    expect(screen.getByText('Something Went Wrong')).toBeTruthy();

    shouldCrash = false;
    view.rerender(
      <ErrorBoundary resetKeys={['/table/t-2']}>
        <CrashableTable label="Table 2 Healthy" />
      </ErrorBoundary>
    );
    expect(screen.getByTestId('recovered-table').textContent).toBe('Table 2 Healthy');
  });
});

describe('5. public/sw-bus.js — World Hub cache isolation and 25-write trimCache throttling', () => {
  function loadServiceWorkerSandbox() {
    const swSource = readFileSync(resolve(ROOT, 'public/sw-bus.js'), 'utf8');
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const deletedCaches: string[] = [];
    let keysScanCount = 0;

    const initialCacheNames = [
      'static-assets',
      'framework-js',
      'pages-html',
      'trivia-art-v1',
      'club-arena-20260101000000',
      'club-arena-20260822000000',
      'club-arena-media-v1',
    ];

    const fakeCache = {
      keys: vi.fn(async () => {
        keysScanCount += 1;
        return [];
      }),
      delete: vi.fn(async () => true),
      put: vi.fn(async () => undefined),
      match: vi.fn(async () => undefined),
    };

    const sandbox: Record<string, unknown> = {
      URL,
      Set,
      Map,
      Promise,
      Date,
      Math,
      Number,
      String,
      setTimeout,
      clearTimeout,
      caches: {
        keys: vi.fn(async () => [...initialCacheNames]),
        delete: vi.fn(async (key: string) => {
          deletedCaches.push(key);
          return true;
        }),
        open: vi.fn(async () => fakeCache),
      },
      fetch: vi.fn(async () => ({
        ok: true,
        clone: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }),
      })),
    };
    sandbox.self = {
      location: { origin: 'https://smarter.poker' },
      clients: {
        claim: vi.fn(async () => undefined),
        matchAll: vi.fn(async () => []),
      },
      skipWaiting: vi.fn(async () => undefined),
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };

    vm.runInNewContext(`${swSource}\n;globalThis.__trimCache = trimCache;`, sandbox);
    return {
      listeners,
      deletedCaches,
      getKeysScanCount: () => keysScanCount,
      trimCache: sandbox.__trimCache as (
        name: string,
        max: number,
        force?: boolean
      ) => Promise<void>,
    };
  }

  it('activate deletes ONLY stale club-arena-* caches and preserves World Hub caches on smarter.poker', async () => {
    const h = loadServiceWorkerSandbox();
    const pending: Promise<unknown>[] = [];
    for (const handler of h.listeners.get('activate') ?? []) {
      handler({
        waitUntil: (p: Promise<unknown>) => {
          pending.push(p);
        },
      });
    }
    await Promise.all(pending);

    expect(h.deletedCaches).toEqual(['club-arena-20260101000000']);
    expect(h.deletedCaches).not.toContain('static-assets');
    expect(h.deletedCaches).not.toContain('framework-js');
    expect(h.deletedCaches).not.toContain('pages-html');
    expect(h.deletedCaches).not.toContain('trivia-art-v1');
    expect(h.deletedCaches).not.toContain('club-arena-20260822000000');
    expect(h.deletedCaches).not.toContain('club-arena-media-v1');
  });

  it('throttles trimCache so cache.keys() runs once every 25 writes per cache name', async () => {
    const h = loadServiceWorkerSandbox();
    for (let i = 1; i <= 24; i += 1) {
      await h.trimCache('club-arena-media-v1', 600);
    }
    expect(h.getKeysScanCount()).toBe(0);

    await h.trimCache('club-arena-media-v1', 600);
    expect(h.getKeysScanCount()).toBe(1);

    for (let i = 1; i <= 24; i += 1) {
      await h.trimCache('club-arena-media-v1', 600);
    }
    expect(h.getKeysScanCount()).toBe(1);

    await h.trimCache('club-arena-media-v1', 600);
    expect(h.getKeysScanCount()).toBe(2);
  });
});

describe('6. useShellUpdateGate — active table deferral and safe idle lobby transition gate', () => {
  it('blocks shell adoption on /table/* routes, live background tables, reload holds, unsaved work, and cashier routes', () => {
    expect(isShellTableRoute('/hub/club-arena/table/abc-123')).toBe(true);
    expect(isShellTableRoute('/hub/club-arena/clubs/shark-club')).toBe(false);

    expect(
      canAdoptStaleShellOnIdle({
        stale: true,
        pathname: '/hub/club-arena/table/abc-123',
        hasActiveTables: false,
      })
    ).toBe(false);

    expect(
      canAdoptStaleShellOnIdle({
        stale: true,
        pathname: '/hub/club-arena/clubs/shark-club',
        hasActiveTables: true,
      })
    ).toBe(false);

    expect(
      canAdoptStaleShellOnIdle({
        stale: true,
        pathname: '/hub/club-arena/clubs/shark-club/cashier',
        hasActiveTables: false,
      })
    ).toBe(false);

    expect(
      canAdoptStaleShellOnIdle({
        stale: true,
        pathname: '/hub/club-arena/clubs/shark-club',
        hasActiveTables: false,
        reloadBlocked: true,
      })
    ).toBe(false);

    expect(
      canAdoptStaleShellOnIdle({
        stale: true,
        pathname: '/hub/club-arena/clubs/shark-club',
        previousPathname: '/hub/club-arena/table/abc-123',
        hasActiveTables: false,
        reloadBlocked: false,
        unsavedWork: false,
      })
    ).toBe(true);
  });
});
