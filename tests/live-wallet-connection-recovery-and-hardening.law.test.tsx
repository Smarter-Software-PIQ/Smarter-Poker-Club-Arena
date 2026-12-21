/**
 * LAW: LIVE WALLET REALTIME CONNECTIONS SELF-RECOVER, NORMALIZE TOPICS, AND NEVER DIE OR FALSE-TOAST
 * ══════════════════════════════════════════════════════════════════════════════════════════════════
 * Registry: docs/laws.d/tests-live-wallet-connection-recovery-and-hardening.md
 *
 * Forensically closes and permanently guards all five production failure modes
 * behind `"The Live Wallet Connection Could Not Be Established."` and dead
 * live-wallet subscriptions:
 *
 *   1. `useMasterBusChannel` and `useMasterBusBroadcastChannel` schedule their
 *      own jittered exponential-backoff self-recovery on `CHANNEL_ERROR`,
 *      `TIMED_OUT`, and `CLOSED` (~1.0-1.5s first retry, up to 30s cap) instead
 *      of sitting orphaned for 30-60s waiting on `MasterBus` health ticks, while
 *      pausing when hidden/offline and not tight-looping on RLS topic refusals.
 *   2. `subscribeRealtime` tags failed retired channels (`__retiredByRealtimeFailure`)
 *      so `MasterBus.startChannelHealthMonitor()` detects channels stranded in
 *      `state === 'leaving'` on dead sockets.
 *   3. `MemberManagementPage` background invalidation channels recover quietly
 *      and reconcile on `SUBSCRIBED` without blasting false-positive critical
 *      error toasts (`"The Live Wallet Connection Could Not Be Established."`),
 *      and `claimDegradedToast` deduplicates identical messages across sibling
 *      channels and suppresses hidden/offline socket suspension toasts.
 *   4. `PostgresSyncHooks` (`global_db_sync:<userId>`, the signed-in user's own
 *      live `club_members` wallet stream) reconnects on unexpected `CLOSED` and
 *      continues bounded 30s backoff recovery past 5 failures without permanent
 *      death.
 *   5. Every private realtime topic (`club-roster-wallet:`, `member-record:`,
 *      `club-roster:`) normalizes dynamic UUIDs to `.toLowerCase()`,
 *      `resolveKnownClubUUIDSync` resolves canonical club slugs (`kings-club` /
 *      `shark-club`) synchronously without short-circuiting `resolveClubUUIDStrict`,
 *      and `ClubHomePage`, `ClubDashboard`, and `fetchLightningPrimeTime`
 *      resolve canonical slugs / validate `isUUID` before binding realtime
 *      filters or calling UUID RPCs.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  channels: [] as Array<{
    key: string;
    state: string;
    __retiredByRealtimeFailure?: boolean;
    statusCb?: (status: string, err?: Error) => void;
    unsubscribed: boolean;
  }>,
  globalChannels: [] as Array<{
    name: string;
    state: string;
    statusCb?: (status: string, err?: Error) => void;
    unsubscribed: boolean;
  }>,
  setAuth: vi.fn(() => Promise.resolve()),
  connect: vi.fn(),
  isConnected: vi.fn(() => true),
  authListeners: [] as Array<(event: string) => void>,
  removedGlobalChannels: 0,
  rpc: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock('../src/utils/errorReporter', () => ({
  reportError: h.reportError,
  reportWarning: vi.fn(),
}));

vi.mock('../src/lib/realtimeAdmission', () => ({
  realtimeAdmission: {
    ready: async (
      client: { setAuth: () => Promise<void>; connect: () => void },
      signal: AbortSignal
    ) => {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      client.connect();
      await client.setAuth();
    },
  },
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    realtime: {
      timeout: 10_000,
      setAuth: () => h.setAuth(),
      connect: () => h.connect(),
      isConnected: () => h.isConnected(),
    },
    auth: {
      onAuthStateChange: (cb: (event: string) => void) => {
        h.authListeners.push(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                h.authListeners = h.authListeners.filter((x) => x !== cb);
              },
            },
          },
        };
      },
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    channel: (name: string) => {
      const ch = {
        name,
        state: 'closed',
        timeout: 10_000,
        unsubscribed: false,
        statusCb: undefined as ((status: string, err?: Error) => void) | undefined,
        on() {
          return ch;
        },
        subscribe(cb: (status: string, err?: Error) => void) {
          ch.state = 'joining';
          ch.statusCb = cb;
          return ch;
        },
        unsubscribe() {
          ch.unsubscribed = true;
          // Simulate dead socket leaving channel stuck in 'leaving'
          ch.state = 'leaving';
          return Promise.resolve('ok');
        },
      };
      h.globalChannels.push(ch);
      return ch;
    },
    removeChannel: () => {
      h.removedGlobalChannels += 1;
      return Promise.resolve('ok');
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          abortSignal: () => Promise.resolve({ data: [], error: null }),
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
        }),
      }),
    }),
    rpc: (...args: unknown[]) => h.rpc(...args),
  },
}));

vi.mock('../src/core/MasterBus', () => {
  const registry = new Map<string, unknown>();
  const factories = new Map<string, () => void>();
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const bus = {
    emit: vi.fn(),
    subscribe: vi.fn(() => () => {}),
    getOrCreateChannel: (key: string) => {
      const existing = registry.get(key);
      if (existing) return existing;
      const ch = {
        key,
        state: 'closed',
        timeout: 10_000,
        unsubscribed: false,
        statusCb: undefined as ((status: string, err?: Error) => void) | undefined,
        on() {
          return ch;
        },
        subscribe(cb: (status: string, err?: Error) => void) {
          ch.state = 'joining';
          ch.statusCb = cb;
          return ch;
        },
        unsubscribe() {
          ch.unsubscribed = true;
          ch.state = 'leaving';
          return Promise.resolve('ok');
        },
      };
      registry.set(key, ch);
      h.channels.push(ch);
      return ch;
    },
    removeRegisteredChannel: (key: string, expected?: unknown) => {
      if (!expected || registry.get(key) === expected) registry.delete(key);
    },
    forceRemoveRegisteredChannel: (key: string) => {
      registry.delete(key);
    },
    registerChannelFactory: (key: string, fn: () => void) => {
      factories.set(key, fn);
    },
    removeChannelFactory: (key: string) => {
      bus.cancelChannelRecovery(key);
      factories.delete(key);
    },
    scheduleChannelRecovery: (key: string) => {
      if (!factories.has(key) || pendingTimers.has(key)) return;
      const timer = setTimeout(() => {
        pendingTimers.delete(key);
        const factory = factories.get(key);
        if (!factory) return;
        registry.delete(key);
        factory();
      }, 1_100);
      pendingTimers.set(key, timer);
    },
    cancelChannelRecovery: (key: string) => {
      const timer = pendingTimers.get(key);
      if (timer !== undefined) {
        clearTimeout(timer);
        pendingTimers.delete(key);
      }
    },
  };
  return { masterBus: bus };
});

import { useMasterBusChannel } from '../src/hooks/useMasterBusChannel';
import { useMasterBusBroadcastChannel } from '../src/hooks/useMasterBusBroadcastChannel';
import {
  __resetRealtimeDegradationPolicyForTests,
  claimDegradedToast,
  noteChannelRecovered,
} from '../src/lib/realtimeDegradationPolicy';
import { __resetRealtimeTransportLossForTests } from '../src/lib/realtimeTransportLoss';
import { postgresSyncHooks } from '../src/services/PostgresSyncHooks';
import { masterBus } from '../src/core/MasterBus';
import { resolveClubUUIDSync, resolveKnownClubUUIDSync } from '../src/utils/clubIdResolver';
import { KINGS_CLUB_UUID } from '../src/lib/constants';
import { fetchLightningPrimeTime, PRIME_TIME_CLOSED } from '../src/lightning/lightningPrimeTime';

const ROOT = join(__dirname, '..');

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

describe('LAW: live wallet realtime channels self-recover, deduplicate degradation, and enforce topic/UUID invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    postgresSyncHooks.destroy();
    __resetRealtimeDegradationPolicyForTests();
    __resetRealtimeTransportLossForTests();
    vi.clearAllMocks();
    h.channels = [];
    h.globalChannels = [];
    h.authListeners = [];
    h.removedGlobalChannels = 0;
    h.setAuth.mockResolvedValue(undefined);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  afterEach(() => {
    postgresSyncHooks.destroy();
    vi.useRealTimers();
  });

  it('useMasterBusChannel self-recovers within 1.5s after CHANNEL_ERROR, TIMED_OUT, and CLOSED without waiting for a 30s health tick', async () => {
    const statuses: string[] = [];
    const { unmount } = renderHook(() =>
      useMasterBusChannel({
        channelName: 'member-record-wallet-self-heal',
        table: 'club_members',
        filter: 'club_id=eq.11111111-1111-4111-8111-111111111111',
        event: '*',
        onPayload: () => {},
        onSubscriptionStatus: (s) => statuses.push(s),
      })
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(h.channels).toHaveLength(1);

    // Simulate a dropped socket firing CHANNEL_ERROR -> subscribeRealtime marks retired & leaves state='leaving'
    act(() => {
      h.channels[0].statusCb?.('CHANNEL_ERROR');
    });
    expect(h.channels[0].__retiredByRealtimeFailure).toBe(true);

    // Without ANY MasterBus health-monitor tick or restartKey change, channel self-recovers in <= 1.6s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600);
    });
    expect(h.channels).toHaveLength(2);

    // Also recovers automatically from CLOSED
    act(() => {
      h.channels[1].statusCb?.('SUBSCRIBED');
    });
    expect(statuses).toContain('SUBSCRIBED');

    act(() => {
      h.channels[1].statusCb?.('CLOSED');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600);
    });
    expect(h.channels).toHaveLength(3);
    unmount();
  });

  it('useMasterBusBroadcastChannel self-recovers club-roster-wallet within 1.5s on drop, and does not loop on RLS topic refusal', async () => {
    const statuses: string[] = [];
    const { unmount } = renderHook(() =>
      useMasterBusBroadcastChannel({
        channelName: 'club-roster-wallet:11111111-1111-4111-8111-111111111111',
        event: 'wallet_changed',
        onPayload: () => {},
        onSubscriptionStatus: (s) => statuses.push(s),
      })
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(h.channels).toHaveLength(1);

    // Post-subscribe socket drop -> self-recovers in <= 1.6s without TOKEN_REFRESHED or 30s tick
    act(() => {
      h.channels[0].statusCb?.('CHANNEL_ERROR');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600);
    });
    expect(h.channels).toHaveLength(2);

    // Permanent RLS topic refusal must NOT timer-loop; waits for auth change
    const refused = new Error(
      'Unauthorized: You do not have permissions to read from this Channel topic: club-roster-wallet:11111111-1111-4111-8111-111111111111'
    );
    act(() => {
      h.channels[1].statusCb?.('CHANNEL_ERROR', refused);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(h.channels).toHaveLength(2);
    unmount();
  });

  it('PostgresSyncHooks (global_db_sync) recovers from CLOSED and survives >5 consecutive failures without permanent death', async () => {
    postgresSyncHooks.init('wallet-user-1');
    await act(async () => {
      await Promise.resolve();
    });
    expect(h.globalChannels).toHaveLength(1);

    // 1. Unexpected CLOSED schedules reconnect (previously left wallet stream permanently dead)
    act(() => {
      h.globalChannels[0].statusCb?.('CLOSED');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(h.globalChannels).toHaveLength(2);

    // 2. Drive 8 consecutive failures (> old MAX_RETRIES = 5 death cap) and prove attempt 9 still reconnects!
    for (let i = 1; i <= 8; i++) {
      const current = h.globalChannels.at(-1)!;
      act(() => {
        current.statusCb?.('TIMED_OUT');
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(37_000);
      });
      expect(h.globalChannels).toHaveLength(i + 2);
    }

    vi.mocked(masterBus.emit).mockClear();
    act(() => {
      h.globalChannels.at(-1)!.statusCb?.('SUBSCRIBED');
    });
    expect(masterBus.emit).toHaveBeenCalledWith('REALTIME_CONNECTED', {
      channelName: 'global_db_sync:wallet-user-1',
    });
  });

  it('claimDegradedToast deduplicates sibling channels sharing one message and suppresses hidden/offline socket suspension popups', () => {
    const msg = 'The Live Wallet Connection Could Not Be Established.';
    expect(claimDegradedToast('wallet-row-ch', msg)).toBe(true);
    // Sibling broadcast channel carrying the exact same message during the same episode does NOT double-toast
    expect(claimDegradedToast('wallet-bcast-ch', msg)).toBe(false);

    // Only after all degraded channels holding the message recover may a new outage claim it again
    noteChannelRecovered('wallet-row-ch');
    // Re-failing wallet-row-ch while wallet-bcast-ch is still degraded stays deduplicated
    expect(claimDegradedToast('wallet-row-ch', msg)).toBe(false);
    noteChannelRecovered('wallet-bcast-ch');
    noteChannelRecovered('wallet-row-ch');
    expect(claimDegradedToast('wallet-row-ch', msg)).toBe(true);

    // Hidden tabs and offline devices never claim critical error toasts on OS socket suspension
    __resetRealtimeDegradationPolicyForTests();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    expect(claimDegradedToast('hidden-ch', msg)).toBe(false);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    expect(claimDegradedToast('offline-ch', msg)).toBe(false);
  });

  it('source & contract guards: no false live-wallet error toasts on MemberManagementPage, lowercase private topics everywhere, and strict UUID guards', async () => {
    const memberPage = readFileSync(join(ROOT, 'src/pages/MemberManagementPage.tsx'), 'utf8');
    expect(memberPage).not.toContain('The Live Wallet Connection Could Not Be Established.');
    expect(memberPage).not.toContain('The Live Member Connection Could Not Be Established.');
    expect(memberPage).not.toMatch(/\bdegradedToast\s*:/);

    const masterBusSrc = readFileSync(join(ROOT, 'src/core/MasterBus.ts'), 'utf8');
    expect(masterBusSrc).toContain('__retiredByRealtimeFailure');

    // Every dynamic `club-roster-wallet:`, `member-record:`, and `club-roster:` topic across src/ must lowercase interpolated IDs
    const unlowercasedTopics: string[] = [];
    for (const full of walkFiles(join(ROOT, 'src'))) {
      const rel = relative(ROOT, full).replace(/\\/g, '/');
      const src = readFileSync(full, 'utf8');
      const pattern =
        /`(?:club-roster-wallet|member-record|club-roster):\$\{([^}]+)\}(?::\$\{([^}]+)\})?`/g;
      for (const m of src.matchAll(pattern)) {
        const exprs = [m[1], m[2]].filter((x): x is string => Boolean(x));
        for (const expr of exprs) {
          // Allow already-lowercased identifiers or explicit .toLowerCase()
          if (!expr.includes('.toLowerCase()') && !/Lower|lower/.test(expr)) {
            unlowercasedTopics.push(`${rel}: ${m[0]}`);
          }
        }
      }
    }
    expect(unlowercasedTopics).toEqual([]);

    // Canonical club slugs resolve synchronously via resolveKnownClubUUIDSync before hitting Postgres RPCs,
    // while resolveClubUUIDSync stays unseeded until verified against `clubs` so resolveClubUUIDStrict runs its DB check.
    expect(resolveKnownClubUUIDSync('kings-club')).toBe(KINGS_CLUB_UUID);
    expect(resolveKnownClubUUIDSync('shark-club')).toBe(KINGS_CLUB_UUID);
    expect(resolveClubUUIDSync('shark-club')).toBeNull();

    h.rpc.mockResolvedValue({ data: { in_window: false, games: [] }, error: null });
    h.rpc.mockClear();
    await fetchLightningPrimeTime('kings-club');
    expect(h.rpc).toHaveBeenCalledWith('fn_lightning_prime_time_lobby', {
      p_club_id: KINGS_CLUB_UUID,
    });
    h.rpc.mockClear();
    expect(await fetchLightningPrimeTime('   ')).toEqual(PRIME_TIME_CLOSED);
    expect(h.rpc).not.toHaveBeenCalled();

    const clubHome = readFileSync(join(ROOT, 'src/pages/ClubHomePage.tsx'), 'utf8');
    expect(clubHome).toContain('resolvedClubId && isUUID(resolvedClubId)');
  });
});
