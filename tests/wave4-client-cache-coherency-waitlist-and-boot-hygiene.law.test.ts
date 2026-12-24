/**
 * Registry: docs/laws.d/tests-wave4-client-cache-coherency-waitlist-and-boot-hygiene.md
 *
 * Permanent Wave 4 regression law covering all 5 client cache coherency,
 * waitlist wake/coalescing, active-login pairing, tournament standings/board,
 * initial-SUBSCRIBED deduplication, and page-0 `{ count: 'exact' }` invariants.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8');

const fx = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111' } as { id: string } | null,
  authChangeCbs: [] as Array<(event: string, session: unknown) => void>,
  broadcastOptions: null as {
    channelName: string | null;
    event: string;
    onPayload: (msg: unknown) => void;
    onSubscriptionStatus?: (status: string) => void;
  } | null,
  headerStore: {
    _userId: null as string | null,
    loadOnce: vi.fn((uid: string) => {
      fx.headerStore._userId = uid;
    }),
    teardown: vi.fn(() => {
      fx.headerStore._userId = null;
    }),
    refreshAppearance: vi.fn(async () => undefined),
  },
  tableWaitlistCalls: 0,
  cashGameWaitlistCalls: 0,
  pairingQueryCalls: 0,
  ownProfileRpcCalls: 0,
  hudSummaryRpcCalls: 0,
  jackpotRpcCalls: 0,
  selectCalls: [] as Array<{
    table: string;
    projection: string;
    options: unknown;
    limit: number | null;
  }>,
  tableWaitlistResponder: vi.fn<(uid: string) => Promise<{ data: unknown; error: unknown }>>(),
  cashGameWaitlistResponder: vi.fn<(uid: string) => Promise<{ data: unknown; error: unknown }>>(),
  pairingQueryResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  ownProfileResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  hudSummaryResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  jackpotResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  rpcResponder:
    vi.fn<(name: string, args?: unknown) => Promise<{ data: unknown; error: unknown }>>(),
  handFactsRows: [] as Array<Record<string, unknown>>,
  handFactsExactCount: null as number | null,
  liveStandingsRows: [] as Array<Record<string, unknown>>,
  standingsRows: [] as Array<Record<string, unknown>>,
  watchSubscribeCbs: [] as Array<(status: string) => void>,
  waitlistSubscribeCbs: [] as Array<(status: string) => void>,
  pairingSubscribeCbs: [] as Array<{ topic: string; cb: (status: string) => void }>,
  jackpotSubscribeCbs: [] as Array<(status: string) => void>,
  removedChannelTopics: [] as string[],
  tournamentEventCbs: new Map<string, (ev: unknown) => void>(),
}));

vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: fx.user }),
}));
vi.mock('../src/lib/authUtils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/authUtils')>();
  return {
    ...actual,
    readLocalSession: () => (fx.user ? { userId: fx.user.id, accessToken: 'tok' } : null),
  };
});
vi.mock('../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: (opts: typeof fx.broadcastOptions) => {
    fx.broadcastOptions = opts;
  },
}));
vi.mock('../src/stores/useHeaderDataStore', () => ({
  useHeaderDataStore: {
    getState: () => fx.headerStore,
  },
}));
vi.mock('../src/stores/useUserStore', () => {
  const fn = ((selector?: (s: { user: typeof fx.user }) => unknown) =>
    typeof selector === 'function'
      ? selector({ user: fx.user })
      : { user: fx.user }) as unknown as {
    (selector?: (s: { user: typeof fx.user }) => unknown): unknown;
    getState: () => { user: typeof fx.user };
    subscribe: () => () => void;
  };
  fn.getState = () => ({ user: fx.user });
  fn.subscribe = () => () => {};
  return { useUserStore: fn };
});
vi.mock('../src/stores/useArenaStore', () => ({ useArenaStore: {} }));
vi.mock('../src/stores/useClubStore', () => ({ useClubStore: {} }));
vi.mock('../src/stores/useTableStore', () => ({ useTableStore: {} }));
vi.mock('../src/stores/useUnionStore', () => ({ useUnionStore: {} }));
vi.mock('../src/stores/useWalletStore', () => ({ useWalletStore: {} }));
vi.mock('../src/stores/useSettingsStore', () => ({ useSettingsStore: {} }));
vi.mock('../src/services/tableWarmup', () => ({ warmTable: vi.fn() }));
vi.mock('../src/services/SoundService', () => ({
  soundService: { playSeatTaken: vi.fn(), playBuyInConfirm: vi.fn() },
  haptic: { medium: vi.fn(), light: vi.fn() },
}));
vi.mock('../src/lib/cashSeatOfferTiming', () => ({
  recordCashSeatOfferStage: vi.fn(),
}));
vi.mock('../src/services/WaitlistService', () => ({
  waitlistService: {
    joinWaitlist: vi.fn(async () => null),
    getPosition: vi.fn(async () => null),
  },
}));
vi.mock('../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: {
    subscribeToTournament: (id: string, callbacks: { onEvent: (ev: unknown) => void }) => {
      fx.tournamentEventCbs.set(id, callbacks.onEvent);
      return () => {
        fx.tournamentEventCbs.delete(id);
      };
    },
  },
}));
vi.mock('../src/services/EngineStateClient', () => ({
  engineChannelClient: {
    onStatusChange: () => () => {},
  },
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    channel: vi.fn((topic: string) => {
      const ch: Record<string, unknown> = { topic };
      ch.on = vi.fn(() => ch);
      ch.subscribe = vi.fn((cb?: (status: string) => void) => {
        if (cb) {
          if (topic.includes('global-waitlist-auto-seat-watch')) {
            fx.watchSubscribeCbs.push(cb);
          } else if (topic.includes('global-waitlist-auto-seat')) {
            fx.waitlistSubscribeCbs.push(cb);
          } else if (topic.startsWith('pairing-')) {
            fx.pairingSubscribeCbs.push({ topic, cb });
          } else if (topic.startsWith('diamond-jackpot:')) {
            fx.jackpotSubscribeCbs.push(cb);
          } else {
            cb('SUBSCRIBED');
          }
        }
        return ch;
      });
      ch.unsubscribe = vi.fn(() => Promise.resolve('ok'));
      return ch;
    }),
    removeChannel: vi.fn((ch?: { topic?: string }) => {
      if (ch?.topic) fx.removedChannelTopics.push(ch.topic);
      return Promise.resolve('ok');
    }),
    auth: {
      getSession: vi.fn(() =>
        Promise.resolve({
          data: { session: fx.user ? { user: { id: fx.user.id } } : null },
          error: null,
        })
      ),
      onAuthStateChange: vi.fn((cb: (event: string, session: unknown) => void) => {
        fx.authChangeCbs.push(cb);
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
    },
    from: vi.fn((table: string) => {
      if (table === 'table_waitlist') {
        let queriedUid = '';
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn((col: string, val: string) => {
            if (col === 'user_id') queriedUid = val;
            return {
              in: vi.fn(() => {
                fx.tableWaitlistCalls += 1;
                return fx.tableWaitlistResponder(queriedUid);
              }),
            };
          }),
        };
      }
      if (table === 'cash_game_waitlist') {
        let queriedUid = '';
        const chain: Record<string, unknown> = {};
        chain.select = vi.fn(() => chain);
        chain.eq = vi.fn((col: string, val: string) => {
          if (col === 'user_id') queriedUid = val;
          return chain;
        });
        chain.limit = vi.fn(() => {
          fx.cashGameWaitlistCalls += 1;
          return fx.cashGameWaitlistResponder(queriedUid);
        });
        return chain;
      }
      if (table === 'ca_pairing_requests') {
        const q: Record<string, unknown> = {};
        q.select = vi.fn(() => q);
        q.eq = vi.fn(() => q);
        q.gte = vi.fn(() => {
          fx.pairingQueryCalls += 1;
          return fx.pairingQueryResponder();
        });
        q.maybeSingle = vi.fn(() => {
          fx.pairingQueryCalls += 1;
          return fx.pairingQueryResponder();
        });
        return q;
      }
      if (table === 'ca_hand_facts' || table === 'tournament_players_public') {
        let projection = '';
        let selectOpts: unknown = undefined;
        let limitVal: number | null = null;
        let rangeStart: number | null = null;
        let rangeEnd: number | null = null;
        let isTournamentIn = false;

        const resolveQuery = () => {
          fx.selectCalls.push({ table, projection, options: selectOpts, limit: limitVal });
          const opts = (selectOpts ?? {}) as { count?: string; head?: boolean };
          const source =
            table === 'ca_hand_facts'
              ? fx.handFactsRows
              : isTournamentIn
                ? fx.liveStandingsRows
                : fx.standingsRows;
          const total =
            table === 'ca_hand_facts' && fx.handFactsExactCount !== null
              ? fx.handFactsExactCount
              : source.length;
          if (opts.head === true) {
            return Promise.resolve({
              data: null,
              error: null,
              count: opts.count === 'exact' ? total : null,
            });
          }
          const start = rangeStart ?? 0;
          const maxRows =
            rangeStart !== null && rangeEnd !== null
              ? rangeEnd - rangeStart + 1
              : (limitVal ?? 1000);
          const slice = source.slice(start, start + maxRows);
          return Promise.resolve({
            data: slice,
            error: null,
            count: opts.count === 'exact' ? total : null,
          });
        };

        const b: Record<string, unknown> = {
          select: (cols: string, opts?: unknown) => {
            projection = cols;
            selectOpts = opts;
            return b;
          },
          eq: () => b,
          is: () => b,
          gte: () => b,
          lte: () => b,
          gt: () => b,
          in: (col: string) => {
            if (col === 'tournament_id') isTournamentIn = true;
            return b;
          },
          order: () => b,
          limit: (n: number) => {
            limitVal = n;
            return b;
          },
          range: (s: number, e: number) => {
            rangeStart = s;
            rangeEnd = e;
            return b;
          },
          abortSignal: () => b,
          then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
            resolveQuery().then(onFulfilled, onRejected),
        };
        return b;
      }
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn(async () => ({ data: null, error: null })),
      };
    }),
    rpc: vi.fn((name: string, args?: unknown) => {
      if (name === 'get_my_full_profile') {
        const builder: Record<string, unknown> = {};
        builder.eq = vi.fn(() => builder);
        builder.select = vi.fn(() => builder);
        builder.abortSignal = vi.fn(() => builder);
        builder.maybeSingle = vi.fn(() => {
          fx.ownProfileRpcCalls += 1;
          return fx.ownProfileResponder();
        });
        return builder;
      }
      if (name === 'fn_tournament_hud_summary') {
        fx.hudSummaryRpcCalls += 1;
        const p = fx.hudSummaryResponder();
        return Object.assign(p, { abortSignal: () => p });
      }
      if (name === 'fn_poker_diamond_jackpot_for_club') {
        fx.jackpotRpcCalls += 1;
        return fx.jackpotResponder();
      }
      return fx.rpcResponder(name, args);
    }),
  },
}));

vi.unmock('../src/core/MasterBus');

import { masterBus } from '../src/core/MasterBus';
import { HeaderAppearanceSync } from '../src/hooks/useHeaderAppearanceSync';
import GlobalWaitlistListener from '../src/components/common/GlobalWaitlistListener';
import StatsLiveRecords from '../src/pages/stats/StatsLiveRecords';
import {
  __resetActiveLoginForTests,
  enrollDevice,
  startApproveListener,
  startSingleActiveLogin,
} from '../src/lib/activeLogin';
import { __resetDeviceSightingForTests } from '../src/lib/deviceSighting';
import { invalidateOwnProfileCache, ownProfile } from '../src/lib/ownProfile';
import { parseStandingsProjectionColumns } from '../src/services/tournamentStandingsCache';
import {
  __resetTournamentStandingsCacheForTests,
  hasWarmTournamentStandingsCache,
  readTournamentStandings,
} from '../src/services/readTournamentStandings';
import {
  __resetTournamentHudSummaryForTests,
  hasWarmTournamentHudSummaryCache,
  readTournamentHudSummary,
} from '../src/services/readTournamentHudSummary';
import { subscribeTournamentStandings } from '../src/services/tournamentStandingsUpdates';
import { readMyLiveStandings } from '../src/pages/tournament/myLiveStandings';
import { subscribeDiamondJackpot } from '../src/lib/diamondJackpotFeed';
import { readServerCashSessionProfit } from '../src/hooks/useServerCashSessionProfit';
import { readTournamentHourVpip } from '../src/services/readTournamentHourVpip';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const SID_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const SID_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const DEV_1 = 'cccccccc-3333-4333-8333-333333333333';

function jwtFor(sessionId: string, sub: string): string {
  const payload = Buffer.from(JSON.stringify({ session_id: sessionId, sub }))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `header.${payload}.sig`;
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function LocationProbe() {
  const loc = useLocation();
  return React.createElement('div', { 'data-testid': 'loc' }, `${loc.pathname}${loc.search}`);
}

describe('LAW: Wave 4 client cache coherency, waitlist wake/coalescing, pairing & single-pass reads', () => {
  beforeEach(() => {
    fx.user = { id: USER_A };
    fx.authChangeCbs.length = 0;
    fx.broadcastOptions = null;
    fx.headerStore._userId = null;
    fx.headerStore.loadOnce.mockClear();
    fx.headerStore.teardown.mockClear();
    fx.headerStore.refreshAppearance.mockClear();
    fx.tableWaitlistCalls = 0;
    fx.cashGameWaitlistCalls = 0;
    fx.pairingQueryCalls = 0;
    fx.ownProfileRpcCalls = 0;
    fx.hudSummaryRpcCalls = 0;
    fx.jackpotRpcCalls = 0;
    fx.selectCalls = [];
    fx.handFactsRows = [];
    fx.handFactsExactCount = null;
    fx.liveStandingsRows = [];
    fx.standingsRows = [];
    fx.watchSubscribeCbs.length = 0;
    fx.waitlistSubscribeCbs.length = 0;
    fx.pairingSubscribeCbs.length = 0;
    fx.jackpotSubscribeCbs.length = 0;
    fx.removedChannelTopics.length = 0;
    fx.tournamentEventCbs.clear();

    fx.tableWaitlistResponder.mockReset().mockResolvedValue({ data: [], error: null });
    fx.cashGameWaitlistResponder.mockReset().mockResolvedValue({ data: [], error: null });
    fx.pairingQueryResponder.mockReset().mockResolvedValue({ data: [], error: null });
    fx.ownProfileResponder.mockReset().mockResolvedValue({
      data: {
        id: USER_A,
        username: 'kingfish',
        display_name: 'Dan',
        alias: 'KingFish',
        avatar_url: 'https://cdn.smarter.poker/social.webp',
        arena_avatar_url: '/avatars/table/free_shark@2x.webp',
        use_avatar_as_profile_pic: true,
        equipped_frame: 'gold_ring',
        equipped_aura: 'cyan_pulse',
        tier: 'Newcomer',
        is_vip: true,
        vip_tier: 'lifetime',
        vip_expires_at: null,
        diamonds: 500,
        settings: {
          theme: 'light',
          soundVolume: 80,
          achievementNotifications: true,
          settlementAlerts: true,
        },
      },
      error: null,
    });
    fx.hudSummaryResponder.mockReset().mockResolvedValue({
      data: {
        active_count: 10,
        total_count: 25,
        avg_stack: 15000,
        largest_stack: 40000,
        smallest_stack: 3000,
        add_ons_taken: 2,
        hero_is_entrant: true,
        hero_added_on: false,
        hero: {
          user_id: USER_A,
          username: 'KingFish',
          chips: 22000,
          rank: 2,
          rebuys: 0,
          current_bounty: null,
          bounties_collected: null,
          bounty_winnings: null,
        },
        top_players: [{ user_id: 'u-top', username: 'TopStack', chips: 40000, rank: 1 }],
      },
      error: null,
    });
    fx.jackpotResponder.mockReset().mockResolvedValue({
      data: {
        version: 1,
        pool_id: 'pool-1',
        enabled: true,
        main_balance: 1000,
        mini_enabled: true,
        backup_balance: 500,
        reserve_floor: 100,
        stakes: [],
        hits: [],
      },
      error: null,
    });
    fx.rpcResponder.mockReset().mockResolvedValue({ data: { ok: true }, error: null });

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '';
    masterBus.reset();
    invalidateOwnProfileCache();
    __resetActiveLoginForTests();
    __resetDeviceSightingForTests();
    __resetTournamentStandingsCacheForTests();
    __resetTournamentHudSummaryForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    masterBus.reset();
    invalidateOwnProfileCache();
    __resetActiveLoginForTests();
    __resetTournamentStandingsCacheForTests();
    __resetTournamentHudSummaryForTests();
    document.body.innerHTML = '';
  });

  describe('1. HeaderAppearanceSync boot sabotage fix & own-row ownProfile(userId) coalescing', () => {
    it('skips refreshAppearance & PROFILE_UPDATED on initial clean SUBSCRIBED (preserving boot ownProfile cache), but refreshes on post-disconnect reconnect SUBSCRIBED', async () => {
      const profileUpdatedEvents: unknown[] = [];
      const off = masterBus.subscribe('PROFILE_UPDATED', (ev) => {
        profileUpdatedEvents.push(ev.payload);
      });

      // Prime boot ownProfile L1 cache
      const bootRead = await ownProfile(USER_A)
        .select('avatar_url, arena_avatar_url, equipped_frame, equipped_aura')
        .maybeSingle();
      expect(bootRead.data).toEqual({
        avatar_url: 'https://cdn.smarter.poker/social.webp',
        arena_avatar_url: '/avatars/table/free_shark@2x.webp',
        equipped_frame: 'gold_ring',
        equipped_aura: 'cyan_pulse',
      });
      expect(fx.ownProfileRpcCalls).toBe(1);

      render(React.createElement(HeaderAppearanceSync));
      expect(fx.headerStore.loadOnce).toHaveBeenCalledWith(USER_A);

      // Initial clean SUBSCRIBED ~100ms after boot must NOT fire refreshAppearance or wipe ownProfile cache!
      act(() => {
        fx.broadcastOptions?.onSubscriptionStatus?.('SUBSCRIBED');
      });
      expect(fx.headerStore.refreshAppearance).not.toHaveBeenCalled();
      expect(profileUpdatedEvents).toHaveLength(0);

      // Boot L1 cache is STILL warm for sibling boot readers!
      await ownProfile(USER_A).select('username, arena_avatar_url').maybeSingle();
      expect(fx.ownProfileRpcCalls).toBe(1);

      // Disconnect followed by reconnect SUBSCRIBED MUST refresh appearance & emit PROFILE_UPDATED!
      act(() => {
        fx.broadcastOptions?.onSubscriptionStatus?.('CHANNEL_ERROR');
        fx.broadcastOptions?.onSubscriptionStatus?.('SUBSCRIBED');
      });
      expect(fx.headerStore.refreshAppearance).toHaveBeenCalledTimes(1);
      expect(profileUpdatedEvents).toHaveLength(1);

      off();
    });

    it('routes remaining own-row profiles reads through ownProfile(userId)', () => {
      expect(readRepo('src/stores/useHeaderDataStore.ts')).toContain('ownProfile(userId');
      expect(readRepo('src/components/modals/useCompleteProfile.ts')).toContain(
        'ownProfile(userId)'
      );
      expect(readRepo('src/components/modals/useCompleteProfile.ts')).not.toContain(
        ".from('profiles')"
      );
      expect(readRepo('src/pages/SettingsPage.tsx')).not.toContain(
        ".from('profiles')\n      .select('is_vip"
      );
      expect(readRepo('src/pages/SettingsPage.tsx')).not.toContain(
        "supabase.from('profiles').select('settings')"
      );
      // Its one profile read was VIP, which the entitlement answer replaced (2026-12-23).
      expect(readRepo('src/components/table/TableMenu.tsx')).not.toMatch(
        /from\('profiles'\)\s*\.select/
      );
    });
  });

  describe('2. ownProfile unaliased JSON projection & synchronous mutation invalidation', () => {
    it('projects unaliased settings->theme / settings->>theme to PostgREST jsonKey and avoids sourceCol alias collisions', async () => {
      const unaliasedObj = await ownProfile(USER_A).select('settings->theme').maybeSingle();
      expect(unaliasedObj.data).toEqual({ theme: 'light' });

      const unaliasedText = await ownProfile(USER_A).select('settings->>soundVolume').maybeSingle();
      expect(unaliasedText.data).toEqual({ soundVolume: '80' });

      // Explicit alias colliding with sourceCol (`settings:settings->>theme`) extracts nested key, not raw container
      const collidingAlias = await ownProfile(USER_A)
        .select('settings:settings->>theme')
        .maybeSingle();
      expect(collidingAlias.data).toEqual({ settings: 'light' });
      expect(fx.ownProfileRpcCalls).toBe(1);
    });

    it('invalidates synchronously on PLAYER_APPEARANCE_CHANGED, USER_PROFILE_LOADED, and UI_THEME_CHANGED, and wires invalidateOwnProfileCache across all 10 mutation owners', async () => {
      for (const [event, payload] of [
        [
          'PLAYER_APPEARANCE_CHANGED',
          { userId: USER_A, avatar: '/avatars/table/free_fox@2x.webp', source: 'avatar-picker' },
        ],
        ['USER_PROFILE_LOADED', { userId: USER_A, avatarUrl: '/avatars/table/free_fox@2x.webp' }],
        ['UI_THEME_CHANGED', { key: 'theme', value: 'dark', userId: USER_A }],
      ] as const) {
        invalidateOwnProfileCache(USER_A);
        const before = fx.ownProfileRpcCalls;
        await ownProfile(USER_A).select('diamonds').maybeSingle();
        expect(fx.ownProfileRpcCalls).toBe(before + 1);
        // Cached hit
        await ownProfile(USER_A).select('diamonds').maybeSingle();
        expect(fx.ownProfileRpcCalls).toBe(before + 1);
        // Bus event evicts cache synchronously
        masterBus.emit(event as never, payload as never);
        await ownProfile(USER_A).select('diamonds').maybeSingle();
        expect(fx.ownProfileRpcCalls).toBe(before + 2);
      }

      for (const rel of [
        'src/services/AvatarService.ts',
        'src/components/modals/CompleteProfileModal.tsx',
        'src/lib/persistAccountSettings.ts',
        'src/lib/persistInterfaceTheme.ts',
        'src/stores/useUserStore.ts',
        'src/components/wallet/DiamondWalletTransfer.tsx',
        'src/pages/PromoVaultPage.tsx',
        'src/services/AdCampaignService.ts',
        'src/services/ThrowableService.ts',
        'src/services/VIPService.ts',
      ]) {
        expect(readRepo(rel), `${rel} must call invalidateOwnProfileCache`).toContain(
          'invalidateOwnProfileCache('
        );
      }
    });
  });

  describe('3. GlobalWaitlistListener trailing coalescing, sticky hidden-tab notification priority & epoch fencing', () => {
    it('executes a trailing refresh when a second same-source sync trigger arrives while an older SELECT snapshot is in flight (Bug A)', async () => {
      const offeredTableId = '44444444-4444-4444-8444-444444444444';
      let resolveFirstRead!: (val: { data: unknown; error: null }) => void;
      const now = Date.now();
      const notifiedRow = {
        id: '55555555-5555-4555-8555-555555555555',
        table_id: offeredTableId,
        user_id: USER_A,
        status: 'notified',
        notified_at: new Date(now).toISOString(),
        hold_expires_at: new Date(now + 55_000).toISOString(),
      };

      fx.tableWaitlistResponder
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirstRead = resolve;
            })
        )
        .mockResolvedValue({ data: [notifiedRow], error: null });

      render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/clubs/midway'] },
          React.createElement(GlobalWaitlistListener),
          React.createElement(LocationProbe)
        )
      );

      await act(async () => {
        await flushMicrotasks();
      });
      expect(fx.tableWaitlistCalls).toBe(1);

      // Same-source ('sync') WAITLIST_CHANGED arrives while mount 'sync' SELECT is in flight!
      await act(async () => {
        masterBus.emit('WAITLIST_CHANGED', undefined);
        resolveFirstRead({ data: [], error: null });
        await flushMicrotasks(12);
      });

      expect(fx.tableWaitlistCalls).toBe(2);
      expect(screen.getByTestId('loc').textContent).toBe(`/table/${offeredTableId}?buyin=1`);
    });

    it('preserves sticky notification priority over fallback_poll / sync when tab hides mid-flight (Bug B)', async () => {
      vi.useFakeTimers();
      const offeredTableId = '44444444-4444-4444-8444-555555555555';
      let resolveInFlight!: (val: { data: unknown; error: null }) => void;
      const now = Date.now();
      const notifiedRow = {
        id: '55555555-5555-4555-8555-666666666666',
        table_id: offeredTableId,
        user_id: USER_A,
        status: 'notified',
        notified_at: new Date(now).toISOString(),
        hold_expires_at: new Date(now + 55_000).toISOString(),
      };

      // Initial mount completes cleanly with []
      fx.tableWaitlistResponder.mockResolvedValueOnce({ data: [], error: null });

      render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/clubs/midway'] },
          React.createElement(GlobalWaitlistListener),
          React.createElement(LocationProbe)
        )
      );

      await act(async () => {
        await flushMicrotasks(10);
      });
      expect(fx.tableWaitlistCalls).toBe(1);

      // Start an in-flight 'sync' refresh (and arm fallback poll) via WAITLIST_CHANGED
      fx.tableWaitlistResponder
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveInFlight = resolve;
            })
        )
        .mockResolvedValue({ data: [notifiedRow], error: null });

      await act(async () => {
        masterBus.emit('WAITLIST_CHANGED', undefined);
        await flushMicrotasks(8);
      });
      expect(fx.tableWaitlistCalls).toBe(2);

      // 1) NOTIFICATION_RECEIVED queues 'notification' while 'sync' is in flight
      // 2) Fallback poll ticks (5s) with 'fallback_poll' while tab is still visible -> MUST NOT overwrite 'notification'!
      // 3) Tab becomes hidden before first in-flight read resolves!
      await act(async () => {
        masterBus.emit('NOTIFICATION_RECEIVED', {
          notification: { type: 'waitlist_seat_open' },
        });
        await vi.advanceTimersByTimeAsync(5_100);
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'hidden',
        });
        resolveInFlight({ data: [], error: null });
        await flushMicrotasks(12);
      });

      expect(fx.tableWaitlistCalls).toBe(3);
      expect(screen.getByTestId('loc').textContent).toBe(`/table/${offeredTableId}?buyin=1`);
    });

    it('fences in-flight refreshes across rapid userA -> userB switches, reconnects WAITLIST_CHANNEL_KEY on CLOSED, and registers pageshow wake recovery', async () => {
      let resolveUserA!: (val: { data: unknown; error: null }) => void;
      const tableB = '66666666-6666-4666-8666-666666666666';
      const now = Date.now();
      fx.tableWaitlistResponder.mockImplementation((uid: string) => {
        if (uid === USER_A) {
          return new Promise((resolve) => {
            resolveUserA = resolve;
          });
        }
        return Promise.resolve({
          data: [
            {
              id: '77777777-7777-4777-8777-777777777777',
              table_id: tableB,
              user_id: USER_B,
              status: 'waiting',
              notified_at: null,
              hold_expires_at: null,
            },
          ],
          error: null,
        });
      });

      const view = render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/clubs/midway'] },
          React.createElement(GlobalWaitlistListener),
          React.createElement(LocationProbe)
        )
      );

      await act(async () => {
        await flushMicrotasks();
      });
      expect(fx.tableWaitlistCalls).toBe(1);

      // Switch immediately to USER_B while USER_A's table_waitlist Promise is still pending!
      fx.user = { id: USER_B };
      view.rerender(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/clubs/midway'] },
          React.createElement(GlobalWaitlistListener),
          React.createElement(LocationProbe)
        )
      );

      await act(async () => {
        await flushMicrotasks(10);
      });

      // USER_B's read MUST NOT have waited behind USER_A's hung Promise!
      expect(fx.tableWaitlistCalls).toBe(2);
      expect(fx.waitlistSubscribeCbs.length).toBeGreaterThanOrEqual(1);

      // Late USER_A seat-offer resolution is completely ignored
      await act(async () => {
        resolveUserA({
          data: [
            {
              id: '88888888-8888-4888-8888-888888888888',
              table_id: '99999999-9999-4999-8999-999999999999',
              user_id: USER_A,
              status: 'notified',
              notified_at: new Date(now).toISOString(),
              hold_expires_at: new Date(now + 55_000).toISOString(),
            },
          ],
          error: null,
        });
        await flushMicrotasks(8);
      });
      expect(screen.getByTestId('loc').textContent).toBe('/clubs/midway');

      const gwlSrc = readRepo('src/components/common/GlobalWaitlistListener.tsx');
      expect(gwlSrc).toContain("window.addEventListener('pageshow'");
      expect(gwlSrc).toMatch(
        /status === 'CHANNEL_ERROR'\s*\|\|\s*status === 'TIMED_OUT'\s*\|\|\s*status === 'CLOSED'/
      );
    });
  });

  describe('4. activeLogin verdict timer coalescing, account-switch scoping, reconnect backoff & SIGNED_OUT overlay cleanup', () => {
    it('coalesces timer poll ticks onto in-flight readVerdict, re-scopes pairing-approve on userA -> userB switch with reconnect recovery, and removes open DOM prompts on SIGNED_OUT', async () => {
      vi.useFakeTimers();

      // Part A: waitForPairingVerdict timer tick coalesces onto slow initial readVerdict
      let resolveVerdictRead!: (val: { data: unknown; error: null }) => void;
      fx.rpcResponder.mockImplementation(async (name: string) => {
        if (name === 'ca_claim_active_login') {
          return {
            data: { ok: true, needs_choice: true, devices: [{ id: DEV_1, label: 'Mac Studio' }] },
            error: null,
          };
        }
        if (name === 'ca_request_pairing') {
          return { data: { ok: true, request_id: 'req-coalesce-1' }, error: null };
        }
        return { data: { ok: true }, error: null };
      });
      fx.pairingQueryResponder.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveVerdictRead = resolve;
          })
      );

      startSingleActiveLogin();
      await enrollDevice(jwtFor(SID_A, USER_A));
      await flushMicrotasks(8);

      const sameBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        (b.textContent || '').includes('Same As Mac Studio')
      );
      expect(sameBtn).toBeTruthy();
      sameBtn!.click();
      await flushMicrotasks(8);
      expect(fx.pairingQueryCalls).toBe(1);

      // Advance 2.6s so fastMs (2500ms) timer poll fires while initial readVerdict is STILL in flight!
      await vi.advanceTimersByTimeAsync(2_600);
      await flushMicrotasks(6);
      expect(fx.pairingQueryCalls).toBe(1);

      // Sign out while waiting -> cancels wait, clears myDeviceId, removes waiting dialog!
      fx.authChangeCbs[0]?.('SIGNED_OUT', null);
      resolveVerdictRead({ data: { status: 'pending' }, error: null });
      await flushMicrotasks(8);
      expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(0);

      // Open promptSameOrNew again and verify SIGNED_OUT removes the DOM alertdialog immediately!
      await enrollDevice(jwtFor('dddddddd-4444-4444-8444-444444444444', USER_A));
      await flushMicrotasks(8);
      expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
      fx.authChangeCbs[0]?.('SIGNED_OUT', null);
      await flushMicrotasks(6);
      expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(0);

      // Part B: Account switch userA -> userB re-scopes pairing-approve:<uid> and recovers after CLOSED backoff
      fx.pairingQueryResponder.mockResolvedValue({ data: [], error: null });
      fx.rpcResponder.mockResolvedValue({
        data: { ok: true, bound: true, device_id: DEV_1 },
        error: null,
      });

      fx.user = { id: USER_A };
      await enrollDevice(jwtFor(SID_A, USER_A));
      await flushMicrotasks(8);
      expect(fx.pairingSubscribeCbs.some((s) => s.topic === `pairing-approve:${USER_A}`)).toBe(
        true
      );

      // Switch session to USER_B without intervening SIGNED_OUT
      fx.user = { id: USER_B };
      startApproveListener();
      await flushMicrotasks(10);
      expect(fx.removedChannelTopics).toContain(`pairing-approve:${USER_A}`);
      const subB = fx.pairingSubscribeCbs.filter((s) => s.topic === `pairing-approve:${USER_B}`);
      expect(subB.length).toBeGreaterThanOrEqual(1);

      // Simulate CLOSED on pairing-approve:USER_B and advance backoff timer -> re-subscribes!
      const countBeforeClose = fx.pairingSubscribeCbs.filter(
        (s) => s.topic === `pairing-approve:${USER_B}`
      ).length;
      subB.at(-1)!.cb('CLOSED');
      await vi.advanceTimersByTimeAsync(1_100);
      await flushMicrotasks(8);
      const countAfterReconnect = fx.pairingSubscribeCbs.filter(
        (s) => s.topic === `pairing-approve:${USER_B}`
      ).length;
      expect(countAfterReconnect).toBeGreaterThan(countBeforeClose);
    });
  });

  describe('5. Tournament standings/HUD/board coherency, initial-SUBSCRIBED dedup & page-0 count:exact removal', () => {
    it('splits standings projections only at top-level commas, invalidates standings & HUD caches on tournament lifecycle events + standings flushes, and tolerates 0-chip rebuy-prompt opponents', async () => {
      vi.useFakeTimers();

      // 5a. Paren-aware projection split
      const cols = parseStandingsProjectionColumns(
        'id, profile:profiles!user_id(player_number, avatar_url:arena_avatar_url), chips'
      );
      expect([...cols]).toEqual([
        'id',
        'profile:profiles!user_id(player_number, avatar_url:arena_avatar_url)',
        'chips',
      ]);

      // 5b. Lifecycle invalidation of both readTournamentStandings & readTournamentHudSummary
      fx.standingsRows = [{ id: '00000001', user_id: USER_A, chips: 10000, status: 'playing' }];
      for (const [ev, payload] of [
        ['TOURNAMENT_REGISTERED', { tournamentId: 'mtt-1', userId: USER_A }],
        ['TOURNAMENT_UNREGISTERED', { tournamentId: 'mtt-1', userId: USER_A }],
        ['TOURNAMENT_UPDATED', { tournamentId: 'mtt-1', status: 'RUNNING' }],
        [
          'PLAYER_ELIMINATED',
          { tournamentId: 'mtt-1', userId: USER_B, position: 9, prize: 0, username: 'Rival' },
        ],
      ] as const) {
        await readTournamentStandings('mtt-1', 'id, user_id, chips, status', false, undefined, {
          maxAgeMs: 2_500,
        });
        await readTournamentHudSummary('mtt-1', { topN: 5, maxAgeMs: 2_500 });
        expect(hasWarmTournamentStandingsCache('mtt-1', 'id, chips')).toBe(true);
        expect(hasWarmTournamentHudSummaryCache('mtt-1', 0)).toBe(true);

        masterBus.emit(ev as never, payload as never);
        expect(hasWarmTournamentStandingsCache('mtt-1', 'id, chips')).toBe(false);
        expect(hasWarmTournamentHudSummaryCache('mtt-1', 0)).toBe(false);
      }

      // 5c. tournamentStandingsUpdates flush ALSO invalidates readTournamentHudSummary cache
      await readTournamentHudSummary('mtt-flush', { topN: 5, maxAgeMs: 2_500 });
      expect(hasWarmTournamentHudSummaryCache('mtt-flush', 0)).toBe(true);
      const unsub = subscribeTournamentStandings('mtt-flush', () => {});
      fx.tournamentEventCbs.get('mtt-flush')?.({ type: 'standings_changed' });
      await vi.advanceTimersByTimeAsync(110);
      expect(hasWarmTournamentHudSummaryCache('mtt-flush', 0)).toBe(false);
      unsub();

      // 5d. readMyLiveStandings keeps hero's live rank when an opponent is at 0 chips in a rebuy prompt, while rejecting negative chips
      fx.liveStandingsRows = [
        { tournament_id: 'ev-rebuy', user_id: USER_A, chips: 12500 },
        { tournament_id: 'ev-rebuy', user_id: USER_B, chips: 0 },
      ];
      const liveRanks = await readMyLiveStandings(
        USER_A,
        ['ev-rebuy'],
        new AbortController().signal
      );
      expect(liveRanks.get('ev-rebuy')).toEqual({ rank: 1, remaining: 2, chips: 12500 });

      fx.liveStandingsRows = [
        { tournament_id: 'ev-bad', user_id: USER_A, chips: 12500 },
        { tournament_id: 'ev-bad', user_id: USER_B, chips: -1 },
      ];
      const badRanks = await readMyLiveStandings(USER_A, ['ev-bad'], new AbortController().signal);
      expect(badRanks.size).toBe(0);

      // 5e. useMyTournamentBoard stabilizes standings on activeIdsKey and drops unused events from seats deps
      const boardSrc = readRepo('src/pages/tournament/useMyTournamentBoard.ts');
      expect(boardSrc).toContain('activeIdsKey');
      expect(boardSrc).toContain('[owner, activeIdsKey, revision]');
      expect(boardSrc).toContain('[owner, tables, revision]');
    });

    it('eliminates duplicate initial clean SUBSCRIBED reads in StatsLiveRecords, diamondJackpotFeed, TournamentDetails & MessengerChat, and omits page-0 { count: "exact" } on < 1000-row reads', async () => {
      // StatsLiveRecords skips initial SUBSCRIBED onChange, fires only after disconnect -> SUBSCRIBED
      const onStatsChange = vi.fn();
      render(
        React.createElement(StatsLiveRecords, {
          userId: USER_A,
          clubIds: ['club-1'],
          enabled: true,
          onChange: onStatsChange,
        })
      );
      act(() => {
        fx.broadcastOptions?.onSubscriptionStatus?.('CONNECTING');
        fx.broadcastOptions?.onSubscriptionStatus?.('SUBSCRIBED');
      });
      expect(onStatsChange).not.toHaveBeenCalled();
      act(() => {
        fx.broadcastOptions?.onSubscriptionStatus?.('CHANNEL_ERROR');
        fx.broadcastOptions?.onSubscriptionStatus?.('SUBSCRIBED');
      });
      expect(onStatsChange).toHaveBeenCalledTimes(1);

      // diamondJackpotFeed skips duplicate read on initial clean SUBSCRIBED, re-reads after disconnect -> SUBSCRIBED
      const unsubJackpot = subscribeDiamondJackpot('club-jp', () => {});
      await flushMicrotasks(6);
      expect(fx.jackpotRpcCalls).toBe(1);
      fx.jackpotSubscribeCbs[0]?.('SUBSCRIBED');
      await flushMicrotasks(6);
      expect(fx.jackpotRpcCalls).toBe(1);
      fx.jackpotSubscribeCbs[0]?.('TIMED_OUT');
      fx.jackpotSubscribeCbs[0]?.('SUBSCRIBED');
      await flushMicrotasks(6);
      expect(fx.jackpotRpcCalls).toBe(2);
      unsubJackpot();

      // TournamentDetails & MessengerChat initial-SUBSCRIBED guards
      expect(readRepo('src/pages/tournament/TournamentDetails.tsx')).toContain(
        'isInitialCleanSubscribe'
      );
      expect(readRepo('src/components/messenger/dock/MessengerChat.jsx')).toContain(
        'isInitialCleanSubscribe'
      );

      // useServerCashSessionProfit omits { count: 'exact' } on < 1000-row page-0 reads
      fx.selectCalls = [];
      fx.rpcResponder.mockResolvedValue({
        data: { started_at: '2026-12-21T00:00:00.000Z', hands_played: 2 },
        error: null,
      });
      fx.handFactsRows = [
        { hand_id: 'h1', net: 10 },
        { hand_id: 'h2', net: -3.5 },
      ];
      const profit = await readServerCashSessionProfit('tbl-1', USER_A);
      expect(profit).toEqual({
        startedAt: Date.parse('2026-12-21T00:00:00.000Z'),
        hands: 2,
        net: 6.5,
      });
      expect(fx.selectCalls).toHaveLength(1);
      expect(fx.selectCalls[0]?.options).toBeUndefined();

      // readTournamentHourVpip uses .limit(1001) without { count: 'exact' } and rejects > 1000 truncation
      fx.selectCalls = [];
      const now = Date.parse('2026-12-21T02:00:00.000Z');
      fx.handFactsRows = [{ played_at: '2026-12-21T01:30:00.000Z', vpip: true }];
      const vpipOk = await readTournamentHourVpip('mtt-vpip', USER_A, now);
      expect(vpipOk).toHaveLength(1);
      expect(fx.selectCalls).toHaveLength(1);
      expect(fx.selectCalls[0]?.options).toBeUndefined();
      expect(fx.selectCalls[0]?.limit).toBe(1001);

      fx.handFactsRows = Array.from({ length: 1001 }, () => ({
        played_at: '2026-12-21T01:30:00.000Z',
        vpip: true,
      }));
      const vpipTruncated = await readTournamentHourVpip('mtt-vpip', USER_A, now);
      expect(vpipTruncated).toBeNull();

      // CashierTradePage loadHeldTicketCount uses .limit(1000) without unconditional { count: 'exact' }
      const cashierSlice = readRepo('src/pages/CashierTradePage.tsx').slice(
        readRepo('src/pages/CashierTradePage.tsx').indexOf('const loadHeldTicketCount'),
        readRepo('src/pages/CashierTradePage.tsx').indexOf('const loadClub =')
      );
      expect(cashierSlice).toContain(".select('value')");
      expect(cashierSlice).toContain('.limit(1000)');
      expect(cashierSlice).toContain("{ count: 'exact', head: true }");
    });
  });
});
