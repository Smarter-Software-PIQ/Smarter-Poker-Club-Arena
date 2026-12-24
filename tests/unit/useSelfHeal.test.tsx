/**
 * A DIAMOND SPINS PAGE MENDS ITSELF (owner ruling 2026-12-22: "if the game
 * silently fails (it has done that for me before, it needs to self heal and
 * auto refresh)"). The page's own retries come first; past five failures in a
 * row the page refreshes itself exactly once, and a page that has already done
 * so says plainly that it cannot reach the game and lets the player go. Never
 * a reload loop, never a held player on a page that cannot progress.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import {
  HEAL_RELOAD_AFTER,
  HEAL_RELOAD_EVERY_MS,
  HEAL_SHOW_AFTER,
  claimHealReload,
  selfHealDoor,
  useSelfHeal,
} from '../../src/hooks/useSelfHeal';

const reload = vi.fn();
const original = selfHealDoor.reload;
beforeEach(() => {
  sessionStorage.clear();
  reload.mockClear();
  selfHealDoor.reload = reload;
});
afterEach(() => {
  selfHealDoor.reload = original;
  vi.restoreAllMocks();
});
const mount = (failures: number, release = vi.fn()) =>
  renderHook(({ count }) => useSelfHeal('plinko:club', count, release), {
    initialProps: { count: failures },
  });

describe('useSelfHeal', () => {
  it('says nothing for one failed try, and resumes from the second', () => {
    const view = mount(0);
    expect(view.result.current).toEqual({ resuming: false, unreachable: false });
    view.rerender({ count: 1 });
    expect(view.result.current.resuming).toBe(false);
    view.rerender({ count: HEAL_SHOW_AFTER });
    expect(view.result.current).toEqual({ resuming: true, unreachable: false });
    expect(reload).not.toHaveBeenCalled();
  });

  it('refreshes the page once at the limit, letting go of the hold first', () => {
    const order: string[] = [];
    const release = vi.fn(() => order.push('release'));
    reload.mockImplementation(() => order.push('reload'));
    const view = mount(HEAL_RELOAD_AFTER - 1, release);
    expect(reload).not.toHaveBeenCalled();
    view.rerender({ count: HEAL_RELOAD_AFTER });
    expect(order).toEqual(['release', 'reload']);
    // Further failures before the document is replaced never reload again.
    view.rerender({ count: HEAL_RELOAD_AFTER + 3 });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(view.result.current.unreachable).toBe(false);
  });

  it('never loops: a page that already refreshed itself says it is unreachable and lets go', () => {
    mount(HEAL_RELOAD_AFTER).unmount();
    expect(reload).toHaveBeenCalledTimes(1);
    // The same page again, after its refresh, still failing.
    const view = mount(HEAL_RELOAD_AFTER);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(view.result.current).toEqual({ resuming: false, unreachable: true });
    // A try that succeeds ends it at once.
    view.rerender({ count: 0 });
    expect(view.result.current).toEqual({ resuming: false, unreachable: false });
  });

  it('gives the refresh back after its window, and keeps each page its own', () => {
    const now = 1_000_000;
    expect(claimHealReload('wheel:club', now)).toBe(true);
    expect(claimHealReload('wheel:club', now + HEAL_RELOAD_EVERY_MS - 1)).toBe(false);
    expect(claimHealReload('crash:club', now)).toBe(true);
    expect(claimHealReload('wheel:club', now + HEAL_RELOAD_EVERY_MS)).toBe(true);
  });

  it('does not refresh a browser that cannot remember it refreshed', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('Storage Is Full');
      },
    });
    try {
      const view = mount(HEAL_RELOAD_AFTER);
      expect(reload).not.toHaveBeenCalled();
      expect(view.result.current.unreachable).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
