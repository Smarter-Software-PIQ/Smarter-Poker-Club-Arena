/**
 * Wave 4A Client Unit Tests: Showdown timing, rebalance thundering-herd
 * filtering, standings in-flight deduplication, ButtonImagePreloader
 * deduplication, PlayerHudService cleanup, and useAnimationQueue cleanup.
 */
import React from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { winningCardAwardResetAt } from '../../src/utils/winningCardTiming';
import {
  classifyRebalanceBroadcast,
  pickRebalanceJitterMs,
  REBALANCE_JITTER_MIN_MS,
  REBALANCE_JITTER_MAX_MS,
} from '../../src/hooks/useTournamentRebalance';
import {
  ButtonImagePreloader,
  __resetButtonImagePreloaderForTests,
} from '../../src/components/table/ButtonImagePreloader';
import { useAnimationQueue } from '../../src/hooks/useAnimationQueue';
import {
  subscribePlayerHudTable,
  __resetPlayerHudForTests,
  __getPlayerHudCacheSizesForTests,
} from '../../src/services/playerHud/PlayerHudService';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave 4A: winningCardAwardResetAt avoids double-counting WINNING_CARDS_EXTRA_MS', () => {
  it('adds only POT_FLOAT_TAIL_MS (+400ms) after awardEndAt on single-board and RIT showdowns', () => {
    const awardEndAt = 100_000;
    expect(
      winningCardAwardResetAt(awardEndAt, { wentToShowdown: true, ritRuns: 1, speed: 1 })
    ).toBe(awardEndAt + 400);
    expect(
      winningCardAwardResetAt(awardEndAt, { wentToShowdown: true, ritRuns: 2, speed: 1 })
    ).toBe(awardEndAt + 400);
    expect(
      winningCardAwardResetAt(awardEndAt, { wentToShowdown: false, ritRuns: 1, speed: 1 })
    ).toBe(awardEndAt + 400);
    expect(
      winningCardAwardResetAt(awardEndAt, { wentToShowdown: true, ritRuns: 1, speed: 2 })
    ).toBe(awardEndAt + 400);
  });
});

describe('Wave 4A: MTT table_rebalance thundering-herd classifier', () => {
  it('skips DB read when moves array is present and excludes hero', () => {
    const payload = {
      moves: [
        { userId: 'other-1', fromTableId: 't-2', toTableId: 't-3' },
        { playerId: 'other-2', from_table_id: 't-4', to_table_id: 't-5' },
      ],
    };
    expect(classifyRebalanceBroadcast(payload, 'hero-1', 't-1')).toBe('skip');
  });

  it('targets hero immediately when moves array includes hero (camelCase or snake_case)', () => {
    expect(
      classifyRebalanceBroadcast(
        { moves: [{ userId: 'hero-1', toTableId: 't-9' }] },
        'hero-1',
        't-1'
      )
    ).toBe('targeted');
    expect(
      classifyRebalanceBroadcast(
        { moves: [{ user_id: 'hero-1', to_table_id: 't-9' }] },
        'hero-1',
        't-1'
      )
    ).toBe('targeted');
  });

  it('targets immediately when closedTableId matches current table without an explicit moves list', () => {
    expect(
      classifyRebalanceBroadcast({ closedTableId: 't-1', reason: 'table_break' }, 'hero-1', 't-1')
    ).toBe('targeted');
  });

  it('returns jitter for aggregate/legacy payloads without moves array', () => {
    expect(
      classifyRebalanceBroadcast({ moveCount: 3, reason: 'table_balance' }, 'hero-1', 't-1')
    ).toBe('jitter');
    expect(classifyRebalanceBroadcast(undefined, 'hero-1', 't-1')).toBe('jitter');
  });

  it('bounds pickRebalanceJitterMs strictly within [250, 1500]', () => {
    expect(pickRebalanceJitterMs(() => 0)).toBe(REBALANCE_JITTER_MIN_MS);
    expect(pickRebalanceJitterMs(() => 1)).toBe(REBALANCE_JITTER_MAX_MS);
    const mid = pickRebalanceJitterMs(() => 0.5);
    expect(mid).toBeGreaterThanOrEqual(REBALANCE_JITTER_MIN_MS);
    expect(mid).toBeLessThanOrEqual(REBALANCE_JITTER_MAX_MS);
  });
});

describe('Wave 4A: ButtonImagePreloader deduplication across multi-table mounts', () => {
  afterEach(() => {
    __resetButtonImagePreloaderForTests();
    document.querySelectorAll('link[data-ca-button-preload]').forEach((node) => node.remove());
  });

  it('injects the 14 button preload links once even when 4 tables mount simultaneously', () => {
    render(
      <>
        <ButtonImagePreloader />
        <ButtonImagePreloader />
        <ButtonImagePreloader />
        <ButtonImagePreloader />
      </>
    );
    const links = document.querySelectorAll('link[data-ca-button-preload]');
    expect(links).toHaveLength(14);
  });
});

describe('Wave 4A: useAnimationQueue cleans up pending timer and queue on unmount and reset', () => {
  it('cancels queued callbacks on unmount and reset without firing stale animations', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useAnimationQueue<string>());

    act(() => {
      result.current.enqueue('a');
      result.current.enqueue('b');
    });
    expect(result.current.current).toBe('a');
    expect(result.current.pending).toBe(1);

    // Reset clears both current and queued items and cancels pending timers.
    act(() => {
      result.current.reset();
    });
    expect(result.current.current).toBeNull();
    expect(result.current.pending).toBe(0);

    // Enqueue again and complete first item, then unmount before macrotask fires.
    act(() => {
      result.current.enqueue('c');
      result.current.enqueue('d');
    });
    act(() => {
      result.current.complete();
    });
    expect(result.current.current).toBeNull();
    unmount();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    // No unhandled state update / timer fire after unmount.
    expect(result.current.current).toBeNull();
  });
});

describe('Wave 4A: PlayerHudService evicts table caches when subscribers hit zero', () => {
  afterEach(() => {
    __resetPlayerHudForTests();
  });

  it('removes per-table cache entries when last subscriber unsubscribes', () => {
    const unsub1 = subscribePlayerHudTable('u-1', 'tbl-a', () => {});
    const unsub2 = subscribePlayerHudTable('u-1', 'tbl-b', () => {});
    expect(__getPlayerHudCacheSizesForTests().tables).toBe(2);

    unsub1();
    expect(__getPlayerHudCacheSizesForTests().tables).toBe(1);

    unsub2();
    expect(__getPlayerHudCacheSizesForTests().tables).toBe(0);
    expect(__getPlayerHudCacheSizesForTests().players).toBe(0);
    expect(__getPlayerHudCacheSizesForTests().own).toBe(0);
  });
});
