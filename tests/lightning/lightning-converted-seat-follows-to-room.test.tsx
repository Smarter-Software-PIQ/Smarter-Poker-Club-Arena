import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLUSTER = '11111111-1111-4111-8111-111111111111';
const ANCHOR = '33333333-3333-4333-8333-333333333333';
const POOL = '55555555-5555-4555-8555-555555555555';
const USER = '66666666-6666-4666-8666-666666666666';
const OTHER = '44444444-4444-4444-8444-444444444444';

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
  resetLightningHandoffNavigationForTests,
  useLightningAnchorHandoff,
} from '../../src/lightning/useLightningAnchorHandoff';
import { resetLightningRegistryForTests } from '../../src/lightning/lightningSession';

const ROOT = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const READY = {
  pool_session_id: POOL,
  state: 'active',
  cluster_mode: 'lightning',
  stack: 208.75,
  in_hand: false,
  anchor_table_id: ANCHOR,
  seat_number: 1,
  occupancy_id: null,
};

beforeEach(() => {
  bus.masterBus.reset();
  vi.useFakeTimers();
  sessionStorage.clear();
  localStorage.clear();
  resetLightningRegistryForTests();
  resetLightningHandoffNavigationForTests();
  rpc.mockReset().mockResolvedValue({ data: READY, error: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/*
 * Dan 2026-12-17 (KingFish, NLH 0.50/1.00 Lightning Games): "I WAS JUST INSTA
 * KICKED OFF THE TABLE". Nobody stood him up: at 20:59 his Must Move game
 * turned Lightning, his seat and 208.75 went into the pool (session active),
 * and his tab stayed on the old table, which now showed other players'
 * Lightning hands and an inert EMPTY chair. The table must take him to his own
 * chair, and an open chair on that view must be a + that leads back in.
 */
describe('a seated player whose game turns Lightning goes with their seat', () => {
  const page = read('src/pages/TablePage.tsx');
  const mount = (opts: { halted: boolean; followWhenReady?: boolean; funded?: boolean }) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const follow = vi.fn();
    const hook = renderHook(() =>
      useLightningAnchorHandoff({
        tableId: ANCHOR,
        clusterId: CLUSTER,
        userId: USER,
        isPoolSession: false,
        heroBoughtIn: opts.funded ?? true,
        anchorHaltedForLightning: opts.halted,
        followWhenReady: opts.followWhenReady,
        follow,
      })
    );
    return { follow, hook };
  };

  it('the tab follows the chair into the room once, while the anchor is halted for Lightning', async () => {
    const { follow } = mount({ halted: true, followWhenReady: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(follow).toHaveBeenCalledTimes(1);
    expect(follow).toHaveBeenCalledWith(POOL);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(follow).toHaveBeenCalledTimes(1);
  });

  it('follows even when this device lost track of its own seat (the Lightning view hides the hero)', async () => {
    const { follow } = mount({ halted: true, followWhenReady: true, funded: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(follow).toHaveBeenCalledWith(POOL);
  });

  it('a session anchored at another table never moves this tab', async () => {
    rpc.mockResolvedValue({ data: { ...READY, anchor_table_id: OTHER }, error: null });
    const { follow } = mount({ halted: true, followWhenReady: true, funded: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(follow).not.toHaveBeenCalled();
  });

  it('never moves a tab whose anchor is not halted for Lightning', async () => {
    const { follow } = mount({ halted: false, followWhenReady: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(follow).not.toHaveBeenCalled();
  });

  it('callers that do not ask to follow keep View Game only', async () => {
    const { follow, hook } = mount({ halted: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(hook.result.current.readyPoolSessionId).toBe(POOL);
    expect(follow).not.toHaveBeenCalled();
  });

  it('the table view asks to follow', () => {
    expect(page).toMatch(/followWhenReady:\s*true/);
  });

  it('an open chair on the Lightning view of the old table is a +, not an inert EMPTY', () => {
    expect(page).toMatch(/\(!anchorLightningClusterId \|\| lightningObserver\) &&/);
  });

  it('a tap on it (or on Join Lightning) goes straight to the seat they already hold', () => {
    const entry = page.slice(page.indexOf('const openLightningAnchorEntry = () => {'));
    const body = entry.slice(0, entry.indexOf('\n  };'));
    expect(body).toMatch(/lightningHandoffRef\.current\?\.readyPoolSessionId/);
    expect(body.indexOf('viewReady()')).toBeGreaterThan(-1);
    expect(body.indexOf('viewReady()')).toBeLessThan(body.indexOf('lightningJoinRoute'));
    expect(page).toMatch(/lightningHandoffRef\.current = lightningHandoff;/);
  });
});
