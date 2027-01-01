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
import { TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST } from '../../src/utils/tournamentEntryWindow';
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
import { fetchUnionTournaments } from '../../src/pages/UnionDetailPage';
import MessengerChat from '../../src/components/messenger/dock/MessengerChat';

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

  it('TablePage gates mystery-chest-${tableId} on isMysteryBountyTable, guards tournData === null monotonically, and uses attachMysteryChestOpenedListener', () => {
    const tablePage = stripComments(readSrc('src/pages/TablePage.tsx'));
    expect(tablePage).toContain(
      'const [isMysteryBountyTable, setIsMysteryBountyTable] = useState(false);'
    );
    expect(tablePage).toContain('if (!tableId || !isMysteryBountyTable) return;');
    expect(tablePage).toContain('if (isMounted && tournData) {');
    expect(tablePage).toContain(
      'setIsMysteryBountyTable((prev) => prev || isMysteryBountyTableRow(tournData));'
    );
    expect(tablePage).not.toContain('setIsMysteryBountyTable(isMysteryBountyTableRow(tournData));');
    expect(tablePage).toContain('const detachOpenedListener = attachMysteryChestOpenedListener(');
    expect(tablePage).toContain('detachOpenedListener();');
    expect(tablePage).toContain("if (chan.state !== 'joined' && chan.state !== 'joining')");
    expect(tablePage).toContain('}, [tableId, isMysteryBountyTable]);');

    // Behavioral monotonicity check: once detected as Mystery Bounty, a subsequent
    // transient null or partial row cannot clobber the flag back to false.
    const applyMonotonic = (prev: boolean, row: Parameters<typeof isMysteryBountyTableRow>[0]) =>
      row ? prev || isMysteryBountyTableRow(row) : prev;
    expect(applyMonotonic(false, { is_mystery_bounty: true })).toBe(true);
    expect(applyMonotonic(true, null)).toBe(true);
    expect(applyMonotonic(true, undefined)).toBe(true);
    expect(applyMonotonic(true, { is_mystery_bounty: false })).toBe(true);
    expect(applyMonotonic(false, { is_mystery_bounty: false, tournament_type: 'MTT' })).toBe(false);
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

describe('Phase 15/16: UnionDetailPage explicit projection, active-first query, and NULLS LAST guard', () => {
  it('replaces wide *, clubs(name) projection with explicit tournament and artwork projection, queries active statuses with nullsFirst: false, and shares fetchUnionTournaments across load and refresh', () => {
    const src = stripComments(readSrc('src/pages/UnionDetailPage.tsx'));
    expect(src).not.toContain(".select('*, clubs(name)')");
    expect(src).not.toContain('.limit(0)');
    expect(src).not.toContain(".eq('is_xmtt', true)");
    // Never fall back to bare DESC ordering without nullsFirst: false (PostgreSQL defaults to NULLS FIRST).
    expect(src).not.toContain(".order('start_time', { ascending: false })");

    expect(src).toContain('const UNION_TOURNAMENTS_SELECT =');
    expect(src).toContain('const UNION_TOURNAMENTS_LIMIT = 200;');
    expect(src).toContain('const UNION_RECENT_CLOSED_TOURNAMENTS_LIMIT = 50;');
    expect(src).toContain(
      "const UNION_ACTIVE_TOURNAMENT_STATUSES = ['REGISTERING', 'ANNOUNCED', 'RUNNING'] as const;"
    );
    expect(src).toContain(
      "const UNION_CLOSED_TOURNAMENT_STATUSES = ['COMPLETED', 'CANCELLED'] as const;"
    );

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
      'game_type',
      'tournament_type',
      'guaranteed_prize',
      'clubs(name)',
      // What decides whether late registration is open, so the list can keep
      // such an event on top (owner 2027-01-01, tournamentStartOrder.ts).
      ...TOURNAMENT_ENTRY_WINDOW_COLUMN_LIST.filter((column) => column !== 'status'),
    ];
    const selectMatch = src.match(/const UNION_TOURNAMENTS_SELECT\s*=\s*'([^']+)'/);
    expect(selectMatch).not.toBeNull();
    const projectedCols = selectMatch![1].split(',').map((s) => s.trim());
    for (const field of requiredFields) {
      expect(projectedCols).toContain(field);
    }

    // Shared helper queries active + recent closed in Promise.all with nullsFirst: false.
    const selectUses = src.match(/\.select\(UNION_TOURNAMENTS_SELECT \+ extra\)/g) ?? [];
    expect(selectUses).toHaveLength(2);
    expect(projectedCols).toEqual(requiredFields);
    expect(src.match(/readMttArtworkProjection<Tournament\[\]>\(\(extra\)/g)).toHaveLength(2);
    expect(src).toContain(".in('status', [...UNION_ACTIVE_TOURNAMENT_STATUSES])");
    expect(src).toContain(".in('status', [...UNION_CLOSED_TOURNAMENT_STATUSES])");
    expect(src).toContain(".order('start_time', { ascending: true, nullsFirst: false })");
    expect(src).toContain(".order('start_time', { ascending: false, nullsFirst: false })");
    expect(src).toContain('.limit(UNION_TOURNAMENTS_LIMIT)');
    expect(src).toContain('.limit(UNION_RECENT_CLOSED_TOURNAMENTS_LIMIT)');

    // Both initial load and CreateTournamentModal onSuccess call the shared helper.
    const helperCalls = src.match(/fetchUnionTournaments\(/g) ?? [];
    expect(helperCalls.length).toBeGreaterThanOrEqual(3); // 1 export def + 2 call sites
  });

  it('fetchUnionTournaments preserves live dated MTTs even when >= 200 historical NULL-start_time SNG/Spin rows exist', async () => {
    const from = vi.mocked(supabase.from);
    const originalFrom = from.getMockImplementation();

    type Row = {
      id: string;
      union_id: string;
      name: string;
      status: string;
      start_time: string | null;
    };

    const historicalNullRows: Row[] = Array.from({ length: 240 }, (_, i) => ({
      id: `sng-closed-${i}`,
      union_id: 'union-1',
      name: `Historical Spin ${i}`,
      status: 'COMPLETED',
      start_time: null,
    }));
    const allRows: Row[] = [
      ...historicalNullRows,
      {
        id: 'mtt-closed-new',
        union_id: 'union-1',
        name: 'Yesterday Major',
        status: 'COMPLETED',
        start_time: '2026-12-12T20:00:00Z',
      },
      {
        id: 'mtt-closed-old',
        union_id: 'union-1',
        name: 'Last Week Major',
        status: 'CANCELLED',
        start_time: '2026-12-08T20:00:00Z',
      },
      {
        id: 'mtt-running',
        union_id: 'union-1',
        name: 'Live Running MTT',
        status: 'RUNNING',
        start_time: '2026-12-13T15:00:00Z',
      },
      {
        id: 'mtt-reg-late',
        union_id: 'union-1',
        name: 'Evening Registering MTT',
        status: 'REGISTERING',
        start_time: '2026-12-13T21:00:00Z',
      },
      {
        id: 'mtt-reg-soon',
        union_id: 'union-1',
        name: 'Soonest Registering MTT',
        status: 'REGISTERING',
        start_time: '2026-12-13T17:00:00Z',
      },
      {
        id: 'sng-reg-null',
        union_id: 'union-1',
        name: 'Active SNG Starts When Full',
        status: 'REGISTERING',
        start_time: null,
      },
      {
        id: 'mtt-announced',
        union_id: 'union-1',
        name: 'Announced Sunday MTT',
        status: 'ANNOUNCED',
        start_time: '2026-12-14T18:00:00Z',
      },
    ];

    const recordedQueries: Array<{
      statuses: string[] | null;
      orderCol: string | null;
      orderOpts: { ascending?: boolean; nullsFirst?: boolean } | null;
      limit: number | null;
    }> = [];

    from.mockImplementation((() => {
      const state: {
        unionId: string | null;
        statuses: string[] | null;
        orderCol: string | null;
        orderOpts: { ascending?: boolean; nullsFirst?: boolean } | null;
        limit: number | null;
      } = {
        unionId: null,
        statuses: null,
        orderCol: null,
        orderOpts: null,
        limit: null,
      };
      const builder: Record<string, unknown> = {
        select: vi.fn(() => builder),
        eq: vi.fn((col: string, val: string) => {
          if (col === 'union_id') state.unionId = val;
          return builder;
        }),
        in: vi.fn((col: string, vals: string[]) => {
          if (col === 'status') state.statuses = vals;
          return builder;
        }),
        order: vi.fn((col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) => {
          state.orderCol = col;
          state.orderOpts = opts ?? {};
          return builder;
        }),
        limit: vi.fn((n: number) => {
          state.limit = n;
          return builder;
        }),
        then: (resolve: (v: unknown) => unknown) => {
          recordedQueries.push({
            statuses: state.statuses,
            orderCol: state.orderCol,
            orderOpts: state.orderOpts,
            limit: state.limit,
          });
          let rows = allRows.filter((r) => !state.unionId || r.union_id === state.unionId);
          if (state.statuses) {
            rows = rows.filter((r) => state.statuses!.includes(r.status));
          }
          // Faithful PostgreSQL ORDER BY emulation: DESC defaults to NULLS FIRST unless nullsFirst: false!
          if (state.orderCol === 'start_time') {
            const asc = state.orderOpts?.ascending !== false;
            const nullsFirst =
              state.orderOpts?.nullsFirst !== undefined ? state.orderOpts.nullsFirst : !asc;
            rows = [...rows].sort((a, b) => {
              if (a.start_time === null && b.start_time === null) return 0;
              if (a.start_time === null) return nullsFirst ? -1 : 1;
              if (b.start_time === null) return nullsFirst ? 1 : -1;
              const diff = new Date(a.start_time).getTime() - new Date(b.start_time).getTime();
              return asc ? diff : -diff;
            });
          }
          if (typeof state.limit === 'number') {
            rows = rows.slice(0, state.limit);
          }
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        },
      };
      return builder;
    }) as never);

    try {
      const { tournaments, activeError, closedError } = await fetchUnionTournaments(
        'union-1',
        'phase16.test'
      );
      expect(activeError).toBeNull();
      expect(closedError).toBeNull();
      expect(recordedQueries).toHaveLength(2);
      expect(recordedQueries[0]).toEqual({
        statuses: ['REGISTERING', 'ANNOUNCED', 'RUNNING'],
        orderCol: 'start_time',
        orderOpts: { ascending: true, nullsFirst: false },
        limit: 200,
      });
      expect(recordedQueries[1]).toEqual({
        statuses: ['COMPLETED', 'CANCELLED'],
        orderCol: 'start_time',
        orderOpts: { ascending: false, nullsFirst: false },
        limit: 50,
      });

      // Every live tournament survives (5 active) + bounded 50 closed = 55 total.
      expect(tournaments).toHaveLength(55);
      // Active tournaments come first in the shared start order (owner 2027-01-01,
      // tournamentStartOrder.ts): enterable events strictly by start time whatever
      // their status, a row with no start after them, closed running below, then
      // finished events newest first.
      expect(tournaments.slice(0, 6).map((t) => t.id)).toEqual([
        'mtt-reg-soon',
        'mtt-reg-late',
        'mtt-announced',
        'sng-reg-null',
        'mtt-running',
        'mtt-closed-new',
      ]);
      expect(tournaments.some((t) => t.id === 'mtt-closed-old')).toBe(true);
    } finally {
      from.mockImplementation(originalFrom as never);
    }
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

  it('MessengerChat guards shared typing:${id} broadcast listeners against stacking and ref-counts ownedByDock teardown', () => {
    const chat = stripComments(readSrc('src/components/messenger/dock/MessengerChat.jsx'));
    expect(chat).toContain('const typingBroadcastListeners = new WeakMap();');
    expect(chat).toContain('let liveListeners = typingBroadcastListeners.get(rawLive);');
    expect(chat).toContain('if (!liveListeners) {');
    expect(chat).toContain('ownedByDock: !liveWasJoined');
    expect(chat).toContain('liveListeners.typing.add(onTyping);');
    expect(chat).toContain('liveListeners.readReceipt.add(onReadReceipt);');
    expect(chat).toContain('liveListeners.typing.delete(onTyping);');
    expect(chat).toContain('liveListeners.readReceipt.delete(onReadReceipt);');
    expect(chat).toContain('if (!liveWasJoined) live.subscribe();');
    expect(chat).toContain('liveListeners.typing.size === 0 &&');
    expect(chat).toContain('liveListeners.readReceipt.size === 0 &&');
    expect(chat).toContain('liveListeners.ownedByDock');
    expect(chat).toContain('liveListeners.ownedByDock = false;');
    expect(chat).toContain('services.supabase.removeChannel(live);');
    expect(chat).not.toContain('if (!liveWasJoined) services.supabase.removeChannel(live);');
  });

  it('MessengerChat keeps shared typing:${id} alive when Mount A unmounts before Mount B, then tears down after Mount B unmounts', async () => {
    const makeHarness = (initialTypingState: 'closed' | 'joined') => {
      const broadcastHandlers: Record<string, Array<(event: { payload?: unknown }) => void>> = {
        typing: [],
        read_receipt: [],
      };
      const sharedTypingChannel: Record<string, unknown> = {
        topic: 'typing:conv-shared',
        state: initialTypingState,
        on: vi.fn(
          (
            _type: string,
            filter: { event: string },
            cb: (event: { payload?: unknown }) => void
          ) => {
            if (broadcastHandlers[filter.event]) {
              broadcastHandlers[filter.event].push(cb);
            }
            return sharedTypingChannel;
          }
        ),
        subscribe: vi.fn(() => {
          sharedTypingChannel.state = 'joined';
          return sharedTypingChannel;
        }),
        send: vi.fn().mockResolvedValue('ok'),
      };

      const removedChannels: unknown[] = [];
      const services = {
        supabase: {
          channel: vi.fn((name: string) => {
            if (name === 'typing:conv-shared') return sharedTypingChannel;
            const convChan: Record<string, unknown> = {
              topic: name,
              on: vi.fn(() => convChan),
              subscribe: vi.fn(() => convChan),
            };
            return convChan;
          }),
          removeChannel: vi.fn((ch: unknown) => {
            removedChannels.push(ch);
            if (ch === sharedTypingChannel) {
              sharedTypingChannel.state = 'closed';
            }
            return Promise.resolve('ok');
          }),
        },
        request: vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => ({ success: true, messages: [], hasMore: false }),
        })),
        listenBroadcast: vi.fn(() => () => {}),
        broadcastSync: vi.fn(),
        uploadMedia: vi.fn(),
      };

      const continuityController = {
        errors: new Map(),
        state: () => ({
          draft: { text: '', replyToId: null, conflict: null },
          position: { messageId: null, offset: 0 },
        }),
        edit: vi.fn(),
        write: vi.fn().mockResolvedValue(undefined),
        read: vi.fn().mockResolvedValue(undefined),
        acceptLocal: vi.fn(),
        acceptCommit: vi.fn(),
        clearDraftIfUnchanged: vi.fn(),
        resolve: vi.fn(),
        subscribe: vi.fn(() => () => {}),
      };
      // The owner's sync contract (dockContinuityOwner.mjs), idle here.
      const continuityOwner = {
        get: () => continuityController,
        subscribe: () => () => {},
        flush: () => {},
        needsAttention: () => false,
      };
      const identity = { current: 'actor-1' };
      const conversation = {
        id: 'conv-shared',
        otherUser: { id: 'peer-2', username: 'PeerTwo', full_name: 'Peer Two' },
      };

      return {
        sharedTypingChannel,
        broadcastHandlers,
        removedChannels,
        services,
        props: {
          actorId: 'actor-1',
          identity,
          conversation,
          services,
          continuityOwner,
          onMinimize: vi.fn(),
          onClose: vi.fn(),
          onRead: vi.fn(),
        },
      };
    };

    // Case 1: Dock creates/owns channel across two concurrent mounts.
    const owned = makeHarness('closed');
    const mountA = render(React.createElement(MessengerChat as never, owned.props));
    const mountB = render(React.createElement(MessengerChat as never, owned.props));
    await act(async () => {
      await Promise.resolve();
    });

    // Only one broadcast listener pair registered and only one subscribe() call.
    expect(owned.broadcastHandlers.typing).toHaveLength(1);
    expect(owned.broadcastHandlers.read_receipt).toHaveLength(1);
    expect(owned.sharedTypingChannel.subscribe).toHaveBeenCalledTimes(1);

    // Mount A unmounts FIRST: shared channel MUST NOT be torn down while Mount B is live!
    mountA.unmount();
    expect(owned.removedChannels).not.toContain(owned.sharedTypingChannel);
    expect(owned.sharedTypingChannel.state).toBe('joined');

    // Mount B STILL receives live typing broadcasts after Mount A unmounted.
    act(() => {
      owned.broadcastHandlers.typing[0]({ payload: { userId: 'peer-2' } });
    });
    expect(mountB.container.textContent).toMatch(/typing/i);

    // Mount B unmounts SECOND: last dock listener leaves, so owned channel IS removed once.
    mountB.unmount();
    expect(owned.removedChannels.filter((ch) => ch === owned.sharedTypingChannel)).toHaveLength(1);

    // Case 2: Channel was already joined by an external caller before dock mounted.
    const external = makeHarness('joined');
    const mountExt = render(React.createElement(MessengerChat as never, external.props));
    await act(async () => {
      await Promise.resolve();
    });
    expect(external.sharedTypingChannel.subscribe).not.toHaveBeenCalled();
    mountExt.unmount();
    expect(external.removedChannels).not.toContain(external.sharedTypingChannel);
  });
});
