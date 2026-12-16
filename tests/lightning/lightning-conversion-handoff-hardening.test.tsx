import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLUSTER = '11111111-1111-4111-8111-111111111111';
const ANCHOR = '33333333-3333-4333-8333-333333333333';
const OTHER_TABLE = '44444444-4444-4444-8444-444444444444';
const POOL = '55555555-5555-4555-8555-555555555555';
const USER = '66666666-6666-4666-8666-666666666666';

const rpc = vi.fn();
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...a: unknown[]) => rpc(...a),
    channel: vi.fn(),
    removeChannel: vi.fn(),
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

const bus = vi.hoisted(() => {
  const handlers = new Map<string, Set<(event: { payload: unknown }) => void>>();
  return {
    masterBus: {
      subscribe: (type: string, handler: (event: { payload: unknown }) => void) => {
        if (!handlers.has(type)) handlers.set(type, new Set());
        handlers.get(type)!.add(handler);
        return () => handlers.get(type)?.delete(handler);
      },
      emit: (type: string, payload: unknown) => {
        handlers.get(type)?.forEach((handler) => handler({ payload }));
      },
      reset: () => handlers.clear(),
    },
  };
});
vi.mock('../../src/core/MasterBus', () => ({ masterBus: bus.masterBus }));

import {
  LIGHTNING_HANDOFF_AWAY_GUARD_MS,
  LIGHTNING_RECONCILE_THROTTLE_MS,
  isLightningHandoffNavigating,
  lightningHandoffDelay,
  markLightningHandoffNavigating,
  markLightningRoomEntering,
  resetLightningHandoffNavigationForTests,
  shouldSuppressTableAwayBeacon,
  useLightningAnchorHandoff,
} from '../../src/lightning/useLightningAnchorHandoff';
import { announceNativePause, announceNativeResume } from '../../src/lib/nativeResume';
import LightningEndedNotice from '../../src/components/table/LightningEndedNotice';
import {
  resetLightningRegistryForTests,
  setLightningEntryIntent,
} from '../../src/lightning/lightningSession';

const ROOT = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const NOT_YET = { pool_session_id: null, cluster_mode: 'must_move' };
const READY = {
  pool_session_id: POOL,
  state: 'active',
  cluster_mode: 'lightning',
  stack: 200,
  in_hand: false,
  anchor_table_id: ANCHOR,
  seat_number: 2,
  occupancy_id: null,
};

const sessionReads = () =>
  rpc.mock.calls.filter((call) => call[0] === 'fn_lightning_my_session').length;

beforeEach(() => {
  bus.masterBus.reset();
  vi.useFakeTimers();
  sessionStorage.clear();
  localStorage.clear();
  resetLightningRegistryForTests();
  resetLightningHandoffNavigationForTests();
  rpc.mockReset().mockResolvedValue({ data: NOT_YET, error: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useLightningAnchorHandoff missed-broadcast reconciliation', () => {
  it('reconciles on visibilitychange back to visible even when the broadcast was missed', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const follow = vi.fn();
    const { result } = renderHook(() =>
      useLightningAnchorHandoff({
        tableId: ANCHOR,
        clusterId: CLUSTER,
        userId: USER,
        isPoolSession: false,
        heroBoughtIn: true,
        follow,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(1);
    expect(result.current.readyPoolSessionId).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    // Tab backgrounds and misses the single fire-and-forget Broadcast completely.
    visibility.mockReturnValue('hidden');
    rpc.mockResolvedValue({ data: READY, error: null });

    // Player returns to the tab -> visibilitychange reconciles without needing unread broadcast.
    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(sessionReads()).toBe(2);
    expect(result.current.readyPoolSessionId).toBe(POOL);
    expect(follow).not.toHaveBeenCalled();

    // Once found, subsequent lifecycle events do not re-read.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIGHTNING_RECONCILE_THROTTLE_MS * 2);
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(2);
  });

  it('reconciles on window focus and window online, throttled and deduped', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const { result } = renderHook(() =>
      useLightningAnchorHandoff({
        tableId: ANCHOR,
        clusterId: CLUSTER,
        userId: USER,
        isPoolSession: false,
        heroBoughtIn: true,
        follow: vi.fn(),
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(1);

    // Burst of visibilitychange + focus + online within throttle window -> only 1 RPC.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(2);
    expect(result.current.readyPoolSessionId).toBeNull();

    // Hidden tab suppresses focus/online reads.
    visibility.mockReturnValue('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIGHTNING_RECONCILE_THROTTLE_MS + 100);
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(2);

    // Visible again after throttle window -> online discovers room.
    visibility.mockReturnValue('visible');
    rpc.mockResolvedValue({ data: READY, error: null });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(3);
    expect(result.current.readyPoolSessionId).toBe(POOL);
  });

  it('reconciles immediately when anchorHaltedForLightning transitions false -> true', async () => {
    const { result, rerender } = renderHook(
      ({ halted }) =>
        useLightningAnchorHandoff({
          tableId: ANCHOR,
          clusterId: CLUSTER,
          userId: USER,
          isPoolSession: false,
          heroBoughtIn: true,
          anchorHaltedForLightning: halted,
          follow: vi.fn(),
        }),
      { initialProps: { halted: false } }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(1);
    expect(result.current.readyPoolSessionId).toBeNull();

    rpc.mockResolvedValue({ data: READY, error: null });
    rerender({ halted: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(2);
    expect(result.current.readyPoolSessionId).toBe(POOL);

    // Staying halted does not flicker readyPoolSessionId or fire extra reads.
    rerender({ halted: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(2);
    expect(result.current.readyPoolSessionId).toBe(POOL);
  });

  it('never reconciles a Classic game (clusterId null) on focus, online, visibility, or halt', async () => {
    const { rerender } = renderHook(
      ({ halted }) =>
        useLightningAnchorHandoff({
          tableId: ANCHOR,
          clusterId: null,
          userId: USER,
          isPoolSession: false,
          heroBoughtIn: true,
          anchorHaltedForLightning: halted,
          follow: vi.fn(),
        }),
      { initialProps: { halted: false } }
    );
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      rerender({ halted: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('away-beacon guard during anchor -> Lightning room handoff', () => {
  it('allows /away beacons on connected Lightning pool rooms while suppressing handoff transition pagehide', () => {
    const now = 1_700_000_000_000;
    // Established Lightning pool room: /away beacon fires so the engine stamps absence immediately.
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: POOL,
        eventType: 'pagehide',
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: true,
        now,
      })
    ).toBe(false);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: POOL,
        eventType: undefined,
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: true,
        now,
      })
    ).toBe(false);

    // Anchor table actively handing off into Lightning: suppressed for anchor within window,
    // and spurious pre-connect iOS Safari pagehide on the incoming Lightning room is also suppressed.
    markLightningHandoffNavigating(ANCHOR, now);
    expect(isLightningHandoffNavigating(ANCHOR, now + 1_000)).toBe(true);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: ANCHOR,
        eventType: 'pagehide',
        isLightningRoom: false,
        seatAcquiredAtMs: null,
        engineWsConnected: true,
        now: now + 1_000,
      })
    ).toBe(true);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: POOL,
        eventType: 'pagehide',
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: false,
        now: now + 1_000,
      })
    ).toBe(true);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: POOL,
        eventType: 'pagehide',
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: true,
        now: now + 1_000,
      })
    ).toBe(false);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: OTHER_TABLE,
        eventType: 'pagehide',
        isLightningRoom: false,
        seatAcquiredAtMs: null,
        engineWsConnected: true,
        now: now + 1_000,
      })
    ).toBe(false);

    // After the handoff guard window expires, normal /away resumes.
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: ANCHOR,
        eventType: 'pagehide',
        isLightningRoom: false,
        seatAcquiredAtMs: null,
        engineWsConnected: true,
        now: now + LIGHTNING_HANDOFF_AWAY_GUARD_MS + 1,
      })
    ).toBe(false);

    // Existing 5 s fresh-join iOS Safari pagehide guard before WS connect stays intact.
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: OTHER_TABLE,
        eventType: 'pagehide',
        isLightningRoom: false,
        seatAcquiredAtMs: now,
        engineWsConnected: false,
        now: now + 2_000,
      })
    ).toBe(true);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: OTHER_TABLE,
        eventType: 'pagehide',
        isLightningRoom: false,
        seatAcquiredAtMs: now,
        engineWsConnected: true,
        now: now + 2_000,
      })
    ).toBe(false);
  });

  it('marks anchor navigation before calling follow() in both viewReady and entry-intent handoff', async () => {
    rpc.mockResolvedValue({ data: READY, error: null });
    let guardedAtFollow = false;
    const follow = vi.fn(() => {
      guardedAtFollow = isLightningHandoffNavigating(ANCHOR);
    });

    const { result } = renderHook(() =>
      useLightningAnchorHandoff({
        tableId: ANCHOR,
        clusterId: CLUSTER,
        userId: USER,
        isPoolSession: false,
        heroBoughtIn: true,
        follow,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.readyPoolSessionId).toBe(POOL);
    act(() => result.current.viewReady());
    expect(follow).toHaveBeenCalledWith(POOL);
    expect(guardedAtFollow).toBe(true);

    // Explicit entry intent auto-follow also marks the anchor navigation before follow().
    resetLightningHandoffNavigationForTests();
    guardedAtFollow = false;
    setLightningEntryIntent(ANCHOR, CLUSTER);
    renderHook(() =>
      useLightningAnchorHandoff({
        tableId: ANCHOR,
        clusterId: CLUSTER,
        userId: USER,
        isPoolSession: false,
        heroBoughtIn: true,
        follow,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(guardedAtFollow).toBe(true);
  });

  it('TablePage wires shouldSuppressTableAwayBeacon, anchorHaltedForLightning, and lobby clubId', () => {
    const tablePage = read('src/pages/TablePage.tsx');
    expect(tablePage).toContain('shouldSuppressTableAwayBeacon({');
    expect(tablePage).toContain('anchorHaltedForLightning:');
    expect(tablePage).toContain("tableState.dealingHaltedReason === 'lightning'");
    expect(tablePage).toMatch(
      /clubId=\{\s*lightningClubId \?\? \(actualClubIdLoaded \? actualClubIdRef\.current \|\| null : null\)\s*\}/
    );
    expect(tablePage).toContain('title="Lightning Live"');
    expect(tablePage).toContain('pill="Ready"');
    expect(tablePage).toContain('readyLightningSessionId={');
    expect(tablePage).toContain('setLightningAnchorFunding({ tableId, userId, funded: false });');
  });
});

describe('useLightningAnchorHandoff audit hardening (H3/H4/M1/M3/M4/M5)', () => {
  it('retries with bounded backoff on NOT_YET and transient error while anchorHaltedForLightning is true, pausing when hidden and stopping when found or unmounted', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    rpc
      .mockResolvedValueOnce({ data: NOT_YET, error: null }) // mount read
      .mockRejectedValueOnce(new Error('transient network')) // retry 1 fails
      .mockResolvedValueOnce({ data: NOT_YET, error: null }) // retry 2 pre-commit race
      .mockResolvedValueOnce({ data: READY, error: null }); // retry 3 discovers room

    const { result, unmount } = renderHook(() =>
      useLightningAnchorHandoff({
        tableId: ANCHOR,
        clusterId: CLUSTER,
        userId: USER,
        isPoolSession: false,
        heroBoughtIn: true,
        anchorHaltedForLightning: true,
        follow: vi.fn(),
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(1);
    expect(result.current.readyPoolSessionId).toBeNull();

    // Retry 1 after lightningHandoffDelay(1) throws transient error -> keeps backing off.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(lightningHandoffDelay(1));
    });
    expect(sessionReads()).toBe(2);
    expect(result.current.readyPoolSessionId).toBeNull();

    // Tab hides -> backoff timer is cancelled and no reads fire while hidden.
    visibility.mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(sessionReads()).toBe(2);

    // Tab returns visible -> reconciles (retry 2 returns NOT_YET) and resumes backoff.
    visibility.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(3);

    // Next backoff retry discovers READY and stops all timers.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(lightningHandoffDelay(3));
    });
    expect(sessionReads()).toBe(4);
    expect(result.current.readyPoolSessionId).toBe(POOL);
    expect(vi.getTimerCount()).toBe(0);

    // Unmount leaves zero timers.
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reconciles on pageshow (BFCache) and NATIVE_RESUME_EVENT even when visibilityState is hidden', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const { result } = renderHook(() =>
      useLightningAnchorHandoff({
        tableId: ANCHOR,
        clusterId: CLUSTER,
        userId: USER,
        isPoolSession: false,
        heroBoughtIn: true,
        follow: vi.fn(),
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(1);

    // iOS Safari BFCache restore via pageshow
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(2);
    expect(result.current.readyPoolSessionId).toBeNull();

    // Advance past throttle window, go hidden + native pause, then native resume while still hidden.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIGHTNING_RECONCILE_THROTTLE_MS + 100);
    });
    announceNativePause();
    visibility.mockReturnValue('hidden');
    rpc.mockResolvedValueOnce({ data: READY, error: null });

    await act(async () => {
      announceNativeResume();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sessionReads()).toBe(3);
    expect(result.current.readyPoolSessionId).toBe(POOL);
  });

  it('clears stale readyPoolSessionId when anchorHaltedForLightning flips true -> false after reversion', async () => {
    rpc.mockResolvedValueOnce({ data: READY, error: null });
    const follow = vi.fn();
    const { result, rerender } = renderHook(
      ({ halted }) =>
        useLightningAnchorHandoff({
          tableId: ANCHOR,
          clusterId: CLUSTER,
          userId: USER,
          isPoolSession: false,
          heroBoughtIn: true,
          anchorHaltedForLightning: halted,
          follow,
        }),
      { initialProps: { halted: true } }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.readyPoolSessionId).toBe(POOL);

    // Cluster reverts to Must Move: halt clears -> re-reads session and resets readyPoolSessionId.
    rpc.mockResolvedValueOnce({
      data: { pool_session_id: null, state: 'closed', cluster_mode: 'must_move' },
      error: null,
    });
    rerender({ halted: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.readyPoolSessionId).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('guards viewReady() against duplicate taps so follow() runs at most once', async () => {
    rpc.mockResolvedValueOnce({ data: READY, error: null });
    const follow = vi.fn();
    const { result } = renderHook(() =>
      useLightningAnchorHandoff({
        tableId: ANCHOR,
        clusterId: CLUSTER,
        userId: USER,
        isPoolSession: false,
        heroBoughtIn: true,
        follow,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.readyPoolSessionId).toBe(POOL);

    act(() => {
      result.current.viewReady();
      result.current.viewReady();
    });
    expect(follow).toHaveBeenCalledTimes(1);
    expect(follow).toHaveBeenCalledWith(POOL);
  });

  it('suppresses pre-connect pagehide /away beacon after markLightningRoomEntering within guard window', () => {
    const now = 1_700_000_000_000;
    markLightningRoomEntering(POOL, now);

    // Pre-connect pagehide on the entering Lightning room is suppressed.
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: POOL,
        eventType: 'pagehide',
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: false,
        now: now + 1_000,
      })
    ).toBe(true);

    // Different room, already-connected room, visibilitychange, or expired window are NOT suppressed.
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: OTHER_TABLE,
        eventType: 'pagehide',
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: false,
        now: now + 1_000,
      })
    ).toBe(false);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: POOL,
        eventType: 'pagehide',
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: true,
        now: now + 1_000,
      })
    ).toBe(false);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: POOL,
        eventType: 'visibilitychange',
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: false,
        now: now + 1_000,
      })
    ).toBe(false);
    expect(
      shouldSuppressTableAwayBeacon({
        tableId: POOL,
        eventType: 'pagehide',
        isLightningRoom: true,
        seatAcquiredAtMs: null,
        engineWsConnected: false,
        now: now + LIGHTNING_HANDOFF_AWAY_GUARD_MS + 1,
      })
    ).toBe(false);

    // LightningEntryPage calls markLightningRoomEntering before all 3 lightningRoomPath navigations.
    const entryPage = read('src/pages/LightningEntryPage.tsx');
    expect(entryPage.match(/markLightningRoomEntering\(/g)).toHaveLength(3);
  });

  it('LightningEndedNotice accepts Lightning Live / Ready props while preserving Session Results / Ended defaults', () => {
    const { rerender } = render(
      <LightningEndedNotice
        eyebrow="Lightning Games"
        title="Lightning Live"
        pill="Ready"
        text="Your Game Is Now Lightning. Your Seat Is Ready."
        onViewGame={vi.fn()}
      />
    );
    expect(screen.getByText('Lightning Live')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();

    rerender(<LightningEndedNotice onViewGame={vi.fn()} />);
    expect(screen.getByText('Session Results')).toBeInTheDocument();
    expect(screen.getByText('Ended')).toBeInTheDocument();
  });
});
