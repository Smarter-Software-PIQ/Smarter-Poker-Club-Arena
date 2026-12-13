/**
 * Phase 15 Client Realtime, Polling & Egress regression suite.
 *
 * Covers:
 *   1. TablePage mystery-chest-${tableId} channel gating (Mystery Bounty tables
 *      only) + WeakMap broadcast listener de-stacking.
 *   2. hudStreamerHide.ts skipping 60s live_streams interval polls while tab is
 *      hidden while preserving visibilitychange catch-up.
 *   3. ShareHand.tsx keeping lazyWithRetry with zero raw React.lazy( calls.
 *   4. UnionDetailPage.tsx explicit 13-field tournament projection + bounded
 *      newest-first limit + removal of dead .limit(0) secondary PostgREST call.
 *   5. ThemeSettingsModal.tsx, useTableStudioCollections.ts, and MessengerChat.jsx
 *      Realtime channel isolation and duplicate listener stacking guards.
 */
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';
import {
  HUD_STREAM_RECHECK_MS,
  __resetHudStreamHiddenForTests,
  useHudStreamHidden,
} from '../../src/services/playerHud/hudStreamerHide';
import {
  attachMysteryChestOpenedListener,
  isMysteryBountyTableRow,
} from '../../src/utils/mysteryBountyTable';
import { useTableStudioCollections } from '../../src/hooks/useTableStudioCollections';

const ROOT = resolve(__dirname, '../..');
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

describe('Phase 15: TablePage mystery-chest channel gating and broadcast de-stacking', () => {
  it('isMysteryBountyTableRow identifies Mystery Bounty events and excludes cash, Spin, SNG, PKO, and regular MTT rows', () => {
    expect(isMysteryBountyTableRow(null)).toBe(false);
    expect(isMysteryBountyTableRow(undefined)).toBe(false);
    expect(isMysteryBountyTableRow({})).toBe(false);
    expect(
      isMysteryBountyTableRow({
        is_mystery_bounty: false,
        tournament_type: 'MTT',
        variant: 'nlh',
      })
    ).toBe(false);
    expect(
      isMysteryBountyTableRow({
        is_mystery_bounty: false,
        tournament_type: 'SPIN',
        variant: 'spin',
      })
    ).toBe(false);
    expect(
      isMysteryBountyTableRow({
        is_mystery_bounty: false,
        tournament_type: 'SNG',
        variant: 'sng',
      })
    ).toBe(false);
    expect(
      isMysteryBountyTableRow({
        is_mystery_bounty: false,
        tournament_type: 'PKO',
        variant: 'pko',
      })
    ).toBe(false);

    expect(isMysteryBountyTableRow({ is_mystery_bounty: true })).toBe(true);
    expect(isMysteryBountyTableRow({ tournament_type: 'mystery_bounty' })).toBe(true);
    expect(isMysteryBountyTableRow({ tournament_type: 'MYSTERY' })).toBe(true);
    expect(isMysteryBountyTableRow({ variant: 'mystery_bounty' })).toBe(true);
    expect(isMysteryBountyTableRow({ variant: 'Mystery' })).toBe(true);
  });

  it('attachMysteryChestOpenedListener registers one .on(broadcast) per shared channel and detaches cleanly', () => {
    const handlers: Array<(msg: { payload?: unknown }) => void> = [];
    const mockChannel = {
      on: vi.fn(
        (
          _type: 'broadcast',
          _filter: { event: string },
          cb: (msg: { payload?: unknown }) => void
        ) => {
          handlers.push(cb);
          return mockChannel;
        }
      ),
    };

    const callsA: unknown[] = [];
    const callsB: unknown[] = [];
    const callsC: unknown[] = [];

    const detachA = attachMysteryChestOpenedListener(mockChannel, (msg) =>
      callsA.push(msg.payload)
    );
    const detachB = attachMysteryChestOpenedListener(mockChannel, (msg) =>
      callsB.push(msg.payload)
    );

    expect(mockChannel.on).toHaveBeenCalledTimes(1);
    expect(mockChannel.on).toHaveBeenCalledWith(
      'broadcast',
      { event: 'mystery_chest_opened' },
      expect.any(Function)
    );

    handlers[0]({ payload: { awardId: 'award-1', slot: 2 } });
    expect(callsA).toEqual([{ awardId: 'award-1', slot: 2 }]);
    expect(callsB).toEqual([{ awardId: 'award-1', slot: 2 }]);

    // Detach A and attach C: still exactly 1 underlying .on() binding.
    detachA();
    const detachC = attachMysteryChestOpenedListener(mockChannel, (msg) =>
      callsC.push(msg.payload)
    );
    expect(mockChannel.on).toHaveBeenCalledTimes(1);

    handlers[0]({ payload: { awardId: 'award-2', slot: 1 } });
    expect(callsA).toHaveLength(1);
    expect(callsB).toHaveLength(2);
    expect(callsC).toEqual([{ awardId: 'award-2', slot: 1 }]);

    detachB();
    detachC();
    handlers[0]({ payload: { awardId: 'award-3', slot: 3 } });
    expect(callsB).toHaveLength(2);
    expect(callsC).toHaveLength(1);
  });

  it('TablePage gates mystery-chest-${tableId} on isMysteryBountyTable and uses attachMysteryChestOpenedListener', () => {
    const tablePage = stripComments(readSrc('src/pages/TablePage.tsx'));
    expect(tablePage).toContain(
      'const [isMysteryBountyTable, setIsMysteryBountyTable] = useState(false);'
    );
    expect(tablePage).toContain('if (!tableId || !isMysteryBountyTable) return;');
    expect(tablePage).toContain('setIsMysteryBountyTable(isMysteryBountyTableRow(tournData));');
    expect(tablePage).toContain('const detachOpenedListener = attachMysteryChestOpenedListener(');
    expect(tablePage).toContain('detachOpenedListener();');
    expect(tablePage).toContain("if (chan.state !== 'joined' && chan.state !== 'joining')");
    expect(tablePage).toContain('}, [tableId, isMysteryBountyTable]);');
  });
});

describe('Phase 15: hudStreamerHide skips hidden-tab interval polls and resumes on visibilitychange', () => {
  const from = vi.mocked(supabase.from);
  const originalFrom = from.getMockImplementation();
  let visibilityDescriptor: PropertyDescriptor | undefined;
  let currentVisibility: DocumentVisibilityState = 'visible';

  function setVisibility(state: DocumentVisibilityState) {
    currentVisibility = state;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => currentVisibility,
    });
  }

  function HookHost({ viewerId }: { viewerId: string }) {
    useHudStreamHidden(viewerId, true);
    return null;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    __resetHudStreamHiddenForTests();
    visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    setVisibility('visible');

    from.mockImplementation((() => {
      const builder: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'is', 'limit']) {
        builder[m] = vi.fn(() => builder);
      }
      builder.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve);
      return builder;
    }) as never);
    from.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    __resetHudStreamHiddenForTests();
    from.mockImplementation(originalFrom as never);
    if (visibilityDescriptor) {
      Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
    } else {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  it('does not poll live_streams while hidden and immediately catches up on visibilitychange to visible', async () => {
    render(React.createElement(HookHost, { viewerId: 'viewer-phase15' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(from).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledWith('live_streams');

    // Hide the tab and advance three full polling intervals: zero polls should fire.
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUD_STREAM_RECHECK_MS * 3);
    });
    expect(from).toHaveBeenCalledTimes(1);

    // Return to visible: visibilitychange immediately triggers catch-up read.
    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(from).toHaveBeenCalledTimes(2);

    // While visible, the next scheduled interval runs normally.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HUD_STREAM_RECHECK_MS);
    });
    expect(from).toHaveBeenCalledTimes(3);
  });
});

describe('Phase 15: ShareHand lazyWithRetry verification', () => {
  it('ShareHand.tsx uses lazyWithRetry and contains zero raw React.lazy calls', () => {
    const shareHand = stripComments(readSrc('src/components/table/ShareHand.tsx'));
    expect(shareHand).not.toMatch(/React\.lazy\s*\(/);
    expect(shareHand).toMatch(/lazyWithRetry\(\(\) => import\(['"]\.\/ShareTablePreview['"]\)\)/);
  });
});

describe('Phase 15: UnionDetailPage explicit projection and dead query removal', () => {
  it('replaces wide *, clubs(name) projection with explicit 13-field projection + bounded limit and removes dead .limit(0) query', () => {
    const src = stripComments(readSrc('src/pages/UnionDetailPage.tsx'));
    expect(src).not.toContain(".select('*, clubs(name)')");
    expect(src).not.toContain('.limit(0)');
    expect(src).not.toContain(".eq('is_xmtt', true)");

    expect(src).toContain('const UNION_TOURNAMENTS_SELECT =');
    expect(src).toContain('const UNION_TOURNAMENTS_LIMIT = 200;');

    const requiredFields = [
      'id',
      'club_id',
      'union_id',
      'name',
      'status',
      'hide_club_name',
      'buy_in_amount',
      'buy_in_fee',
      'current_players',
      'max_players',
      'format_contract',
      'start_time',
      'clubs(name)',
    ];
    const selectMatch = src.match(/const UNION_TOURNAMENTS_SELECT\s*=\s*'([^']+)'/);
    expect(selectMatch).not.toBeNull();
    const projectedCols = selectMatch![1].split(',').map((s) => s.trim());
    for (const field of requiredFields) {
      expect(projectedCols).toContain(field);
    }

    // Both initial load and modal refresh use the narrow projection and bounded newest-first limit.
    const selectUses = src.match(/\.select\(UNION_TOURNAMENTS_SELECT\)/g) ?? [];
    expect(selectUses).toHaveLength(2);
    const limitUses = src.match(/\.limit\(UNION_TOURNAMENTS_LIMIT\)/g) ?? [];
    expect(limitUses).toHaveLength(2);
    const orderUses = src.match(/\.order\('start_time', \{ ascending: false \}\)/g) ?? [];
    expect(orderUses).toHaveLength(2);
  });
});

describe('Phase 15: Realtime duplicate listener stacking guards', () => {
  it('ThemeSettingsModal isolates table-studio-entitlements channel topics per mount', () => {
    const modal = stripComments(readSrc('src/components/table/ThemeSettingsModal.tsx'));
    expect(modal).not.toContain('.channel(`table-studio-entitlements:${userId}`)');
    expect(modal).toContain('.channel(`table-studio-entitlements:${userId}:${instanceSuffix}`)');
  });

  it('useTableStudioCollections isolates table-studio-preferences channel topics per mount', () => {
    const hookSrc = stripComments(readSrc('src/hooks/useTableStudioCollections.ts'));
    expect(hookSrc).not.toContain('.channel(`table-studio-preferences:${realtimeOwner}`)');
    expect(hookSrc).toContain(
      '.channel(`table-studio-preferences:${realtimeOwner}:${instanceSuffix}`)'
    );

    const channelSpy = vi.mocked(supabase.channel);
    const originalImpl = channelSpy.getMockImplementation();
    const seenTopics: string[] = [];
    channelSpy.mockImplementation(((topic: string) => {
      seenTopics.push(topic);
      const ch = {
        on: vi.fn(() => ch),
        subscribe: vi.fn(() => ch),
      };
      return ch as never;
    }) as never);

    function MountProbe() {
      useTableStudioCollections(true, 'user-phase15');
      return null;
    }

    try {
      const first = render(React.createElement(MountProbe));
      first.unmount();
      const second = render(React.createElement(MountProbe));
      second.unmount();

      expect(seenTopics).toHaveLength(2);
      expect(seenTopics[0]).toMatch(/^table-studio-preferences:user-phase15:/);
      expect(seenTopics[1]).toMatch(/^table-studio-preferences:user-phase15:/);
      expect(seenTopics[0]).not.toBe(seenTopics[1]);
    } finally {
      channelSpy.mockImplementation(originalImpl as never);
    }
  });

  it('MessengerChat guards shared typing:${id} broadcast listeners against stacking while preserving liveWasJoined teardown', () => {
    const chat = stripComments(readSrc('src/components/messenger/dock/MessengerChat.jsx'));
    expect(chat).toContain('const typingBroadcastListeners = new WeakMap();');
    expect(chat).toContain('let liveListeners = typingBroadcastListeners.get(rawLive);');
    expect(chat).toContain('if (!liveListeners) {');
    expect(chat).toContain('liveListeners.typing.add(onTyping);');
    expect(chat).toContain('liveListeners.readReceipt.add(onReadReceipt);');
    expect(chat).toContain('liveListeners.typing.delete(onTyping);');
    expect(chat).toContain('liveListeners.readReceipt.delete(onReadReceipt);');
    expect(chat).toContain('if (!liveWasJoined) live.subscribe();');
    expect(chat).toContain('if (!liveWasJoined) services.supabase.removeChannel(live);');
  });
});
