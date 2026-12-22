/**
 * Registry: docs/laws.d/tests-wave5-client-coherency-and-cpu-hardening.md
 *
 * Permanent Wave 5 regression law covering all 9 client coherency & CPU fixes:
 *  1. ClubHomePage warm-reload `get_club_home` suppression (`listsPaintedRef.current`)
 *  2. `fn_cash_game_lobby` active-owner passive single-flight coalescing + <2.5s poll skip
 *  3. `ownProfile({ fresh: true })` 50ms coalescing + L1 cache fill, HeaderAppearanceSync
 *     emit-before-refresh, expanded canonical columns & own-user self-read routing
 *  4. Tournament standings & HUD per-tournament generation isolation + pre-mutation flight detachment
 *  5. Initial-`SUBSCRIBED` duplicate read elimination (`MessengerDock`, `CashierPage`, `CashierTradePage`)
 *  6. `diamondJackpotFeed` single-flight + trailing dirty re-read on paid `main` hit `INSERT`
 *  7. Six `{ count: 'exact' }` double-scan eliminations (`AdminDashboardPage`, `playerNotesLibrary`,
 *     `mttScheduleReview`, `xmttLobbyReads`)
 *  8. Scoped `postgres_changes` filters (`AgentCashoutPanel`, `FlashPoolPage`) & dead `table_seats`
 *     WAL binding removal (`GlobalWaitlistListener`)
 *  9. Hidden-tab background poller guards (`LightningPrimeTimeBanner`, `TournamentPage`)
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8');

const fx = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111' } as { id: string } | null,
  broadcastOptions: null as {
    channelName: string | null;
    event: string;
    onPayload: (msg: unknown) => void;
    onSubscriptionStatus?: (status: string) => void;
  } | null,
  headerCallOrder: [] as string[],
  headerStore: {
    _userId: null as string | null,
    loadOnce: vi.fn((uid: string) => {
      fx.headerStore._userId = uid;
    }),
    teardown: vi.fn(() => {
      fx.headerStore._userId = null;
    }),
    refreshAppearance: vi.fn(async () => {
      fx.headerCallOrder.push('refreshAppearance');
    }),
  },
  cashLobbyRpcCalls: 0,
  ownProfileRpcCalls: 0,
  hudSummaryRpcCalls: 0,
  jackpotRpcCalls: 0,
  primeTimeRpcCalls: 0,
  profilesFromSelectCalls: 0,
  selectCalls: [] as Array<{
    table: string;
    projection: string;
    options: unknown;
    limit: number | null;
    range: [number, number] | null;
  }>,
  cashLobbyResponder: vi.fn<(gameId: string) => Promise<{ data: unknown; error: unknown }>>(),
  ownProfileResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  hudSummaryResponder:
    vi.fn<(tid: string, topN: number) => Promise<{ data: unknown; error: unknown }>>(),
  jackpotResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  primeTimeResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  rpcResponder:
    vi.fn<(name: string, args?: unknown) => Promise<{ data: unknown; error: unknown }>>(),
  standingsResponder:
    vi.fn<(tid: string) => Promise<{ data: Array<Record<string, unknown>>; error: unknown }>>(),
  notesRows: [] as Array<Record<string, unknown>>,
  activeTournamentsRows: [] as Array<Record<string, unknown>>,
  scheduleRulesRows: [] as Array<Record<string, unknown>>,
  xmttRows: [] as Array<Record<string, unknown>>,
  jackpotInsertCbs: [] as Array<(payload: { new: Record<string, unknown> }) => void>,
  jackpotSubscribeCbs: [] as Array<(status: string) => void>,
}));

vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: fx.user, isHydrating: false }),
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
vi.mock('../src/lightning/lightningSessionApi', () => ({
  fetchLightningPoolHealth: vi.fn(async () => null),
}));
vi.mock('../src/utils/unionScope', () => ({
  clubGamesOrFilter: vi.fn(async (id: string) => `club_id.eq.${id}`),
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    channel: vi.fn((topic: string) => {
      const ch: Record<string, unknown> = { topic };
      ch.on = vi.fn((_type: string, filter: { table?: string }, cb: unknown) => {
        if (
          topic.startsWith('diamond-jackpot:') &&
          filter?.table === 'poker_diamond_jackpot_hits' &&
          typeof cb === 'function'
        ) {
          fx.jackpotInsertCbs.push(cb as (payload: { new: Record<string, unknown> }) => void);
        }
        return ch;
      });
      ch.subscribe = vi.fn((cb?: (status: string) => void) => {
        if (cb) {
          if (topic.startsWith('diamond-jackpot:')) {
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
    removeChannel: vi.fn(() => Promise.resolve('ok')),
    from: vi.fn((table: string) => {
      let projection = '';
      let selectOpts: unknown = undefined;
      let limitVal: number | null = null;
      let rangeVal: [number, number] | null = null;
      let tournamentIdFilter = '';
      let statusIlikeFilter: string | null = null;

      const resolveRows = async () => {
        fx.selectCalls.push({
          table,
          projection,
          options: selectOpts,
          limit: limitVal,
          range: rangeVal,
        });
        const opts = (selectOpts ?? {}) as { count?: string; head?: boolean };
        if (table === 'tournament_players_public') {
          const res = await fx.standingsResponder(tournamentIdFilter);
          if (res.error) return { data: null, error: res.error, count: null };
          const all = res.data ?? [];
          if (opts.head === true) {
            return { data: null, error: null, count: opts.count === 'exact' ? all.length : null };
          }
          const sliced = limitVal !== null ? all.slice(0, limitVal) : all;
          return {
            data: sliced,
            error: null,
            count: opts.count === 'exact' ? all.length : null,
          };
        }
        if (table === 'player_notes') {
          const all = fx.notesRows;
          if (opts.head === true) {
            return { data: null, error: null, count: opts.count === 'exact' ? all.length : null };
          }
          const sliced = rangeVal
            ? all.slice(rangeVal[0], rangeVal[1] + 1)
            : limitVal !== null
              ? all.slice(0, limitVal)
              : all;
          return {
            data: sliced,
            error: null,
            count: opts.count === 'exact' ? all.length : null,
          };
        }
        if (table === 'tournaments') {
          const base = statusIlikeFilter
            ? fx.xmttRows.filter((r) => String(r.status ?? '').toLowerCase() === statusIlikeFilter)
            : fx.activeTournamentsRows.length > 0
              ? fx.activeTournamentsRows
              : fx.xmttRows;
          if (opts.head === true) {
            return { data: null, error: null, count: opts.count === 'exact' ? base.length : null };
          }
          const sliced = rangeVal
            ? base.slice(rangeVal[0], rangeVal[1] + 1)
            : limitVal !== null
              ? base.slice(0, limitVal)
              : base;
          return {
            data: sliced,
            error: null,
            count: opts.count === 'exact' ? base.length : null,
          };
        }
        if (table === 'tournament_schedules') {
          const all = fx.scheduleRulesRows;
          const sliced = limitVal !== null ? all.slice(0, limitVal) : all;
          return {
            data: sliced,
            error: null,
            count: opts.count === 'exact' ? all.length : null,
          };
        }
        if (table === 'profiles') {
          fx.profilesFromSelectCalls += 1;
          return {
            data: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                username: 'OtherPlayer',
                is_vip: false,
              },
            ],
            error: null,
            count: null,
          };
        }
        if (
          table === 'feature_purchases' ||
          table === 'avatar_unlocks' ||
          table === 'vip_feature_usage_monthly'
        ) {
          return { data: [], error: null, count: 0 };
        }
        if (table === 'throw_usage') {
          return { data: null, error: null, count: 0 };
        }
        return { data: [], error: null, count: null };
      };

      const builder: Record<string, unknown> = {
        select: (cols: string, opts?: unknown) => {
          projection = cols;
          selectOpts = opts;
          return builder;
        },
        eq: (col: string, val: string) => {
          if (col === 'tournament_id') tournamentIdFilter = val;
          return builder;
        },
        in: () => builder,
        is: () => builder,
        not: () => builder,
        or: () => builder,
        gt: () => builder,
        gte: () => builder,
        ilike: (col: string, val: string) => {
          if (col === 'status') statusIlikeFilter = val.toLowerCase();
          return builder;
        },
        order: () => builder,
        limit: (n: number) => {
          limitVal = n;
          return builder;
        },
        range: (s: number, e: number) => {
          rangeVal = [s, e];
          return builder;
        },
        abortSignal: () => builder,
        maybeSingle: async () => {
          if (table === 'profiles') {
            fx.profilesFromSelectCalls += 1;
            return {
              data: {
                id: '22222222-2222-4222-8222-222222222222',
                username: 'OtherPlayer',
                display_name: 'OtherPlayer',
                arena_avatar_url: '/avatars/table/free_fox@2x.webp',
                is_vip: false,
                vip_tier: null,
                vip_expires_at: null,
                equipped_frame: null,
                equipped_aura: null,
                club_arena_tos_accepted_at: null,
                club_arena_tos_revision: null,
              },
              error: null,
            };
          }
          const res = await resolveRows();
          return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : null, error: res.error };
        },
        then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
          resolveRows().then(onFulfilled, onRejected),
      };
      return builder;
    }),
    rpc: vi.fn((name: string, args?: Record<string, unknown>) => {
      if (name === 'fn_cash_game_lobby') {
        fx.cashLobbyRpcCalls += 1;
        return fx.cashLobbyResponder(String(args?.p_game_id ?? ''));
      }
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
        const p = fx.hudSummaryResponder(
          String(args?.p_tournament_id ?? ''),
          Number(args?.p_top_n ?? 0)
        );
        return Object.assign(p, { abortSignal: () => p });
      }
      if (name === 'fn_poker_diamond_jackpot_for_club') {
        fx.jackpotRpcCalls += 1;
        return fx.jackpotResponder();
      }
      if (name === 'fn_lightning_prime_time_lobby') {
        fx.primeTimeRpcCalls += 1;
        return fx.primeTimeResponder();
      }
      return fx.rpcResponder(name, args);
    }),
  },
}));

vi.unmock('../src/core/MasterBus');

import { masterBus } from '../src/core/MasterBus';
import {
  cancelSeatChange,
  fetchCashGameLobby,
  invalidateCashGameLobbyInFlight,
  requestSeatChange,
} from '../src/services/cashGameLobby';
import { useCashGameLobby } from '../src/components/table/useCashGameLobby';
import { fetchLightningLobbyState } from '../src/lightning/lightningLobbyFeed';
import {
  invalidateOwnProfileCache,
  isOwnAuthenticatedUser,
  ownProfile,
} from '../src/lib/ownProfile';
import { HeaderAppearanceSync } from '../src/hooks/useHeaderAppearanceSync';
import { vipService } from '../src/services/VIPService';
import { throwableService } from '../src/services/ThrowableService';
import { avatarService } from '../src/services/AvatarService';
import { profileService } from '../src/services/ProfileService';
import {
  __resetTournamentStandingsCacheForTests,
  hasWarmTournamentStandingsCache,
  invalidateTournamentStandingsCache,
  readTournamentStandings,
} from '../src/services/readTournamentStandings';
import {
  __resetTournamentHudSummaryForTests,
  hasWarmTournamentHudSummaryCache,
  invalidateTournamentHudSummaryCache,
  readTournamentHudSummary,
} from '../src/services/readTournamentHudSummary';
import { subscribeDiamondJackpot } from '../src/lib/diamondJackpotFeed';
import { readLibraryPage } from '../src/services/notes/playerNotesLibrary';
import { inspectSchedule } from '../src/utils/mttScheduleReview';
import { readXmttLobby } from '../src/services/xmttLobbyReads';
import LightningPrimeTimeBanner from '../src/components/lobby/LightningPrimeTimeBanner';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const CLUB_UUID = 'aaaaaaaa-1111-4111-8111-111111111111';

async function flushMicrotasks(turns = 24): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('LAW: Wave 5 client coherency & database CPU hardening', () => {
  beforeEach(() => {
    fx.user = { id: USER_A };
    fx.broadcastOptions = null;
    fx.headerCallOrder = [];
    fx.headerStore._userId = null;
    fx.headerStore.loadOnce.mockClear();
    fx.headerStore.teardown.mockClear();
    fx.headerStore.refreshAppearance.mockClear();
    fx.cashLobbyRpcCalls = 0;
    fx.ownProfileRpcCalls = 0;
    fx.hudSummaryRpcCalls = 0;
    fx.jackpotRpcCalls = 0;
    fx.primeTimeRpcCalls = 0;
    fx.profilesFromSelectCalls = 0;
    fx.selectCalls = [];
    fx.notesRows = [];
    fx.activeTournamentsRows = [];
    fx.scheduleRulesRows = [];
    fx.xmttRows = [];
    fx.jackpotInsertCbs.length = 0;
    fx.jackpotSubscribeCbs.length = 0;

    fx.cashLobbyResponder.mockReset().mockImplementation(async (gameId: string) => ({
      data: {
        game: { id: gameId, enabled: true },
        tables: [],
        must_move_list: [],
        waitlist: { waiting: 0 },
        seat_changes_requested: 0,
        lightning: {
          enabled: true,
          cluster_mode: 'lightning',
          lightning_enabled: true,
          joins_enabled: true,
          verdict: { live_eligible: 12, to_on: 0, to_off: 4 },
          thresholds: { on: 10, off: 4, lightning_allowed: true },
        },
        me: { user_id: fx.user?.id ?? USER_A, seated: false },
        as_of: new Date().toISOString(),
      },
      error: null,
    }));

    fx.ownProfileResponder.mockReset().mockResolvedValue({
      data: {
        id: USER_A,
        username: 'kingfish',
        display_name: 'Dan',
        alias: 'KingFish',
        display_name_preference: 'alias',
        use_real_name: false,
        avatar_url: 'https://cdn.smarter.poker/social.webp',
        arena_avatar_url: '/avatars/table/free_shark@2x.webp',
        equipped_frame: 'gold_ring',
        equipped_aura: 'cyan_pulse',
        tier: 'Newcomer',
        is_vip: true,
        vip_tier: 'lifetime',
        vip_expires_at: null,
        created_at: '2026-01-01T00:00:00.000Z',
        player_number: 7,
        diamonds: 500,
        login_streak: 5,
        streak_days: 14,
        level: 12,
        total_hands_played: 4200,
        bio: 'Cardshark',
        player_tags: [],
        settings: { theme: 'dark' },
        role: 'god',
        is_admin: true,
        phone_verified: true,
        sounds_enabled: true,
        vibrations_enabled: true,
        club_arena_tos_accepted_at: '2026-08-20T00:00:00.000Z',
        club_arena_tos_revision: '2026-08-16',
        status: 'active',
      },
      error: null,
    });

    fx.hudSummaryResponder.mockReset().mockImplementation(async () => ({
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
    }));

    fx.standingsResponder.mockReset().mockImplementation(async () => ({
      data: [{ id: 'row-1', user_id: USER_A, chips: 15000, status: 'playing' }],
      error: null,
    }));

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

    fx.primeTimeResponder.mockReset().mockResolvedValue({
      data: {
        in_window: false,
        alerts_enabled: false,
        evening_alerts_enabled: false,
        ends_at: null,
        next_starts_at: null,
        total_hands_today: 0,
        games: [],
      },
      error: null,
    });

    fx.rpcResponder.mockReset().mockResolvedValue({
      data: {
        ok: true,
        action: 'listed',
        request_id: 'req-1',
        position: 1,
        cancelled: 1,
        released_offers: 0,
      },
      error: null,
    });

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    localStorage.clear();
    sessionStorage.clear();
    masterBus.reset();
    invalidateCashGameLobbyInFlight();
    invalidateOwnProfileCache();
    __resetTournamentStandingsCacheForTests();
    __resetTournamentHudSummaryForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    masterBus.reset();
    invalidateCashGameLobbyInFlight();
    invalidateOwnProfileCache();
    __resetTournamentStandingsCacheForTests();
    __resetTournamentHudSummaryForTests();
  });

  it('1. ClubHomePage suppresses redundant get_club_home RPCs on warm reloads when listsPaintedRef.current is true', () => {
    const src = readRepo('src/pages/ClubHomePage.tsx');
    const warmBranchIdx = src.indexOf('if (listsPaintedRef.current) {');
    const warmCountIdx = src.indexOf(
      "Promise.resolve(supabase.rpc('get_club_players_playing', { p_club_key: clubData.id }))",
      warmBranchIdx
    );
    const coldRpcIdx = src.indexOf(
      "Promise.resolve(supabase.rpc('get_club_home', { p_club_key: clubId }))"
    );
    expect(warmBranchIdx).toBeGreaterThan(-1);
    expect(warmCountIdx).toBeGreaterThan(warmBranchIdx);
    expect(warmCountIdx).toBeLessThan(coldRpcIdx);

    const warmBlock = src.slice(warmBranchIdx, coldRpcIdx);
    expect(warmBlock).toContain('if (!automaticMembershipRef.current)');
    expect(warmBlock).toContain(
      'if (error || stale() || (getIsMounted && !getIsMounted())) return;'
    );
  });

  it('2. fn_cash_game_lobby coalesces concurrent passive reads per active viewer, detaches on mutations, and skips <2.5s poll ticks', async () => {
    vi.useFakeTimers();
    let resolveFlight1!: (val: { data: unknown; error: null }) => void;
    fx.cashLobbyResponder.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFlight1 = resolve;
        })
    );

    // Mount two useCashGameLobby readers AND call fetchLightningLobbyState concurrently for game-1
    const h1 = renderHook(() => useCashGameLobby('game-1', true, 2_000));
    const h2 = renderHook(() => useCashGameLobby('game-1', true, 2_000));
    const lightningPromise = fetchLightningLobbyState('game-1');

    expect(fx.cashLobbyRpcCalls).toBe(1);

    // Viewer B does NOT share Viewer A's passive flight
    const bPromise = fetchCashGameLobby('game-1', { passive: true, viewerId: USER_B });
    expect(fx.cashLobbyRpcCalls).toBe(2);
    await bPromise;

    await act(async () => {
      resolveFlight1({
        data: {
          game: { id: 'game-1', enabled: true },
          tables: [],
          must_move_list: [],
          waitlist: { waiting: 2 },
          seat_changes_requested: 0,
          lightning: {
            enabled: true,
            cluster_mode: 'lightning',
            lightning_enabled: true,
            joins_enabled: true,
            verdict: { live_eligible: 14, to_on: 0, to_off: 4 },
            thresholds: { on: 10, off: 4, lightning_allowed: true },
          },
          me: { user_id: USER_A, seated: false },
          as_of: new Date().toISOString(),
        },
        error: null,
      });
      await lightningPromise;
      await flushMicrotasks();
    });

    expect(h1.result.current.lobby?.waitlist.waiting).toBe(2);
    expect(h2.result.current.lobby?.waitlist.waiting).toBe(2);

    // With pollMs=2000 (<2500ms), advancing 1,500ms after a fresh mid-cycle receipt skips polling:
    // Simulate a fresh WAITLIST_CHANGED delivery at t=1,200ms, then verify the 2,000ms interval tick (800ms later) skips!
    const callsAfterMount = fx.cashLobbyRpcCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
      masterBus.emit('WAITLIST_CHANGED', undefined as void);
      await flushMicrotasks();
    });
    // Both h1 and h2 coalesced their post-WAITLIST_CHANGED refresh onto 1 single RPC!
    expect(fx.cashLobbyRpcCalls).toBe(callsAfterMount + 1);

    // At t=2,000ms (only 800ms after the t=1,200ms fresh receipt < min(2000, 2500)=2000ms), interval skips!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
      await flushMicrotasks();
    });
    expect(fx.cashLobbyRpcCalls).toBe(callsAfterMount + 1);

    // Seat-change mutations synchronously unlink passive flights
    let resolvePreMutation!: (val: { data: unknown; error: null }) => void;
    fx.cashLobbyResponder.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreMutation = resolve;
        })
    );
    const stalePassive = fetchCashGameLobby('game-mut', {
      passive: true,
      viewerId: USER_A,
      isOwnerActive: () => true,
    });
    const beforeMutCalls = fx.cashLobbyRpcCalls;
    await requestSeatChange('game-mut', null);
    const freshAfterSeatChange = fetchCashGameLobby('game-mut', {
      passive: true,
      viewerId: USER_A,
      isOwnerActive: () => true,
    });
    expect(fx.cashLobbyRpcCalls).toBe(beforeMutCalls + 1);
    resolvePreMutation({
      data: { game: { id: 'game-mut' }, tables: [], must_move_list: [], me: null },
      error: null,
    });
    await Promise.all([stalePassive, freshAfterSeatChange]);
    await cancelSeatChange('game-mut');

    h1.unmount();
    h2.unmount();
  });

  it('3. ownProfile({ fresh: true }) coalesces within 50ms & populates L1 cache, HeaderAppearanceSync emits PROFILE_UPDATED before refreshAppearance, and self-reads route through ownProfile', async () => {
    // 3a. HeaderAppearanceSync emits PROFILE_UPDATED BEFORE refreshAppearance
    const offBus = masterBus.subscribe('PROFILE_UPDATED', () => {
      fx.headerCallOrder.push('PROFILE_UPDATED');
    });
    render(React.createElement(HeaderAppearanceSync));
    act(() => {
      fx.broadcastOptions?.onPayload?.({ payload: { user_id: USER_A } });
    });
    expect(fx.headerCallOrder).toEqual(['PROFILE_UPDATED', 'refreshAppearance']);
    offBus();

    // 3b. Concurrent ownProfile(USER_A, { fresh: true }) calls within 50ms in same generation coalesce onto 1 RPC AND populate L1 cache
    invalidateOwnProfileCache();
    fx.ownProfileRpcCalls = 0;
    let resolveFresh!: (val: { data: unknown; error: unknown }) => void;
    const defaultOwnRow = await fx.ownProfileResponder();
    fx.ownProfileRpcCalls = 0;
    fx.ownProfileResponder.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFresh = resolve;
        })
    );

    const fresh1 = ownProfile(USER_A, { fresh: true })
      .select('arena_avatar_url, equipped_frame, equipped_aura')
      .maybeSingle();
    const fresh2 = ownProfile(USER_A, { fresh: true })
      .select(
        'role, is_admin, phone_verified, sounds_enabled, vibrations_enabled, club_arena_tos_accepted_at, club_arena_tos_revision, streak_days, level, total_hands_played, status'
      )
      .maybeSingle();

    expect(fx.ownProfileRpcCalls).toBe(1);
    resolveFresh(defaultOwnRow);
    const [r1, r2] = await Promise.all([fresh1, fresh2]);
    expect(r1.data).toEqual({
      arena_avatar_url: '/avatars/table/free_shark@2x.webp',
      equipped_frame: 'gold_ring',
      equipped_aura: 'cyan_pulse',
    });
    expect(r2.data).toEqual({
      role: 'god',
      is_admin: true,
      phone_verified: true,
      sounds_enabled: true,
      vibrations_enabled: true,
      club_arena_tos_accepted_at: '2026-08-20T00:00:00.000Z',
      club_arena_tos_revision: '2026-08-16',
      streak_days: 14,
      level: 12,
      total_hands_played: 4200,
      status: 'active',
    });

    // Follow-up normal ownProfile read AND service self-reads hit the 2s L1 cache (0 extra RPCs, 0 .from('profiles') queries!)
    expect(isOwnAuthenticatedUser(USER_A)).toBe(true);
    expect(isOwnAuthenticatedUser(USER_B)).toBe(false);
    fx.profilesFromSelectCalls = 0;

    await vipService.checkVIPStatus(USER_A);
    await throwableService.getThrowAllowance(USER_A);
    await avatarService.getUserAvatarUrl(USER_A);
    await avatarService.hasVipAccess(USER_A);
    await avatarService.getCosmetics(USER_A);
    await avatarService.getCosmeticCatalog(USER_A);
    await profileService.getProfile(USER_A);
    await profileService.getTOSStatus(USER_A);

    expect(fx.ownProfileRpcCalls).toBe(1);
    expect(fx.profilesFromSelectCalls).toBe(0);

    // Other-user read still uses .from('profiles')
    await avatarService.hasVipAccess(USER_B);
    expect(fx.profilesFromSelectCalls).toBe(1);

    // Source contracts for remaining routed surfaces & invalidators
    expect(readRepo('src/components/navigation/HamburgerMenu.tsx')).toContain(
      'ownProfile(user.id)'
    );
    expect(readRepo('src/components/navigation/HamburgerMenu.tsx')).toContain(
      'invalidateOwnProfileCache(user.id)'
    );
    expect(readRepo('src/services/ProfileService.ts')).toContain(
      'invalidateOwnProfileCache(userId)'
    );
    expect(readRepo('src/hooks/useClubNavigationAccess.ts')).toContain('ownProfile(user.id)');
    expect(readRepo('src/contexts/ClubWorkspaceContext.tsx')).toContain('ownProfile(user.id)');
    expect(readRepo('src/components/notifications/FirstRunPushPrompt.tsx')).toContain(
      'ownProfile(user.id)'
    );
    expect(readRepo('src/core/IdentityDNA.ts')).toContain('ownProfile(userId)');
  });

  it('4. Tournament standings & HUD isolate generations per tournament and detach pre-mutation in-flight promises', async () => {
    // 4a. readTournamentStandings: invalidating mtt-b detaches mtt-b in-flight without starving mtt-a TTL cache
    let resolveStandingsA!: (v: { data: Array<Record<string, unknown>>; error: null }) => void;
    let resolveStandingsB1!: (v: { data: Array<Record<string, unknown>>; error: null }) => void;
    let standingsBCalls = 0;
    fx.standingsResponder.mockImplementation((tid: string) => {
      if (tid === 'mtt-a') {
        return new Promise((resolve) => {
          resolveStandingsA = resolve;
        });
      }
      standingsBCalls += 1;
      if (standingsBCalls === 1) {
        return new Promise((resolve) => {
          resolveStandingsB1 = resolve;
        });
      }
      return Promise.resolve({
        data: [{ id: 'post-mut', user_id: USER_A, chips: 9000, status: 'playing' }],
        error: null,
      });
    });

    const pStandingsA = readTournamentStandings('mtt-a', 'id, user_id, chips, status');
    const pStandingsB1 = readTournamentStandings('mtt-b', 'id, user_id, chips, status');

    // Invalidate ONLY mtt-b mid-flight!
    invalidateTournamentStandingsCache('mtt-b');

    // Post-mutation caller for mtt-b MUST issue a fresh query instead of coalescing onto pStandingsB1
    const resStandingsB2 = await readTournamentStandings('mtt-b', 'id, user_id, chips, status');
    expect(standingsBCalls).toBe(2);
    expect(resStandingsB2.data?.[0]?.id).toBe('post-mut');

    // Stale pre-mutation B1 finishes without aborting, while A finishes and STILL populates mtt-a TTL cache!
    resolveStandingsB1({
      data: [{ id: 'pre-mut-stale', user_id: USER_A, chips: 20000, status: 'playing' }],
      error: null,
    });
    resolveStandingsA({
      data: [{ id: 'a-fresh', user_id: USER_A, chips: 30000, status: 'playing' }],
      error: null,
    });
    const [resB1, resA] = await Promise.all([pStandingsB1, pStandingsA]);
    expect(resB1.error).toBeNull();
    expect(resA.error).toBeNull();
    expect(hasWarmTournamentStandingsCache('mtt-a', 'id, chips')).toBe(true);
    // And mtt-b's cache holds the post-mutation data, NOT the late pre-mutation B1 response!
    const cachedB = await readTournamentStandings(
      'mtt-b',
      'id, user_id, chips, status',
      false,
      undefined,
      { maxAgeMs: 2_500 }
    );
    expect(cachedB.data?.[0]?.id).toBe('post-mut');

    // 4b. readTournamentHudSummary: invalidating hud-b detaches hud-b in-flight without starving hud-a TTL cache
    let resolveHudA!: (v: { data: unknown; error: null }) => void;
    let resolveHudB1!: (v: { data: unknown; error: null }) => void;
    let hudBCalls = 0;
    const makeHud = (activeCount: number) => ({
      active_count: activeCount,
      total_count: 20,
      avg_stack: 10000,
      largest_stack: 25000,
      smallest_stack: 2000,
      add_ons_taken: 0,
      hero_is_entrant: true,
      hero_added_on: false,
      hero: null,
      top_players: [],
    });
    fx.hudSummaryResponder.mockImplementation((tid: string) => {
      if (tid === 'hud-a') {
        return new Promise((resolve) => {
          resolveHudA = resolve;
        });
      }
      hudBCalls += 1;
      if (hudBCalls === 1) {
        return new Promise((resolve) => {
          resolveHudB1 = resolve;
        });
      }
      return Promise.resolve({ data: makeHud(8), error: null });
    });

    const pHudA = readTournamentHudSummary('hud-a', { topN: 0 });
    const pHudB1 = readTournamentHudSummary('hud-b', { topN: 0 });

    invalidateTournamentHudSummaryCache('hud-b');

    const resHudB2 = await readTournamentHudSummary('hud-b', { topN: 0 });
    expect(hudBCalls).toBe(2);
    expect(resHudB2.data?.active_count).toBe(8);

    resolveHudB1({ data: makeHud(9), error: null });
    resolveHudA({ data: makeHud(15), error: null });
    const [settledHudB1, settledHudA] = await Promise.all([pHudB1, pHudA]);
    expect(settledHudB1.aborted).toBe(false);
    expect(settledHudA.data?.active_count).toBe(15);
    expect(hasWarmTournamentHudSummaryCache('hud-a', 0)).toBe(true);
    const cachedHudB = await readTournamentHudSummary('hud-b', { topN: 0, maxAgeMs: 2_500 });
    expect(cachedHudB.data?.active_count).toBe(8);
  });

  it('5. MessengerDock, CashierPage, and CashierTradePage gate SUBSCRIBED refreshes on reconnect only', () => {
    for (const rel of [
      'src/components/messenger/dock/MessengerDock.jsx',
      'src/pages/CashierPage.tsx',
      'src/pages/CashierTradePage.tsx',
    ]) {
      const src = readRepo(rel);
      expect(src, `${rel} must track hasSubscribedOnce`).toContain('hasSubscribedOnce');
      expect(src, `${rel} must track hadRealtimeDisconnect`).toContain('hadRealtimeDisconnect');
      expect(src, `${rel} must gate initial clean SUBSCRIBED`).toContain('isInitialCleanSubscribe');
    }
  });

  it('6. diamondJackpotFeed coalesces paid main INSERT onto 1 single-flight RPC and executes a trailing dirty re-read when an INSERT arrives mid-flight', async () => {
    const hitRow = {
      id: 'hit-main-1',
      table_id: 'tbl-77',
      hand_number: 42,
      hand_id: 'hand-42',
      kind: 'main' as const,
      created_at: '2026-12-22T12:00:00.000Z',
      loser_name: 'AceCracked',
      winner_name: 'QuadKing',
      verdict: { loser_hand: 'Aces Full', winner_hand: 'Quad Tens' },
      receipt: {
        total: 1000,
        loser: { userId: USER_A, share: 500 },
        winner: { userId: USER_B, share: 300 },
        tableShare: 200,
        perPlayerShare: 50,
      },
    };
    const payloadWithHit = {
      version: 1,
      pool_id: 'pool-1',
      enabled: true,
      main_balance: 0,
      mini_enabled: true,
      backup_balance: 500,
      reserve_floor: 100,
      stakes: [],
      hits: [hitRow],
    };

    const bbjEvents: unknown[] = [];
    const offBbj = masterBus.subscribe('BBJ_HIT_GLOBAL', (ev) => {
      bbjEvents.push(ev.payload);
    });
    const snapshots: Array<{ hitsCount: number }> = [];

    // Case A: Idle feed receives paid main INSERT -> 1 single RPC (not 2!)
    const unsub = subscribeDiamondJackpot('club-jp-w5', (snap) => {
      snapshots.push({ hitsCount: snap.hits.length });
    });
    await flushMicrotasks(8);
    expect(fx.jackpotRpcCalls).toBe(1);

    fx.jackpotResponder.mockResolvedValueOnce({ data: payloadWithHit, error: null });
    fx.jackpotInsertCbs[0]?.({ new: { id: 'hit-main-1', paid: true, kind: 'main' } });
    await flushMicrotasks(10);

    expect(fx.jackpotRpcCalls).toBe(2); // Exactly +1 RPC (eliminated the duplicate 2nd RPC!)
    expect(bbjEvents).toHaveLength(1);
    expect(snapshots.at(-1)?.hitsCount).toBe(1);

    // Case B: INSERT arrives while an older pre-hit read is already in flight -> trailing dirty re-read!
    unsub();
    fx.jackpotInsertCbs.length = 0;
    fx.jackpotRpcCalls = 0;
    bbjEvents.length = 0;

    const hitRow2 = {
      ...hitRow,
      id: 'hit-main-2',
      hand_number: 43,
      hand_id: 'hand-43',
    };
    const payloadWithHit2 = {
      ...payloadWithHit,
      hits: [hitRow2],
    };

    let resolveStaleInitial!: (v: { data: unknown; error: null }) => void;
    fx.jackpotResponder
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStaleInitial = resolve;
          })
      )
      .mockResolvedValueOnce({ data: payloadWithHit2, error: null });

    const unsub2 = subscribeDiamondJackpot('club-jp-w5-trailing', (snap) => {
      snapshots.push({ hitsCount: snap.hits.length });
    });
    expect(fx.jackpotRpcCalls).toBe(1);

    // Paid main INSERT lands BEFORE initial read resolves
    fx.jackpotInsertCbs[0]?.({ new: { id: 'hit-main-2', paid: true, kind: 'main' } });
    expect(fx.jackpotRpcCalls).toBe(1); // Coalesced while initial read is in flight

    resolveStaleInitial({
      data: { ...payloadWithHit, main_balance: 1000, hits: [] },
      error: null,
    });
    await flushMicrotasks(32);

    // Trailing dirty re-read ran automatically and emitted BBJ_HIT_GLOBAL!
    expect(fx.jackpotRpcCalls).toBe(2);
    expect(bbjEvents).toHaveLength(1);

    unsub2();
    offBbj();
  });

  it('7. Eliminates all six remaining { count: "exact" } double-scans across AdminDashboardPage, playerNotesLibrary, mttScheduleReview, and xmttLobbyReads', async () => {
    // 7a. AdminDashboardPage source contracts
    const adminSrc = readRepo('src/pages/AdminDashboardPage.tsx');
    expect(adminSrc).toContain(".select('user_id, role, is_active')");
    expect(adminSrc).not.toContain(".select('user_id, role, is_active', { count: 'exact' })");
    expect(adminSrc).not.toContain(".select('user_id, created_at, role', { count: 'exact' })");
    expect(adminSrc).toContain(
      ".from('audit_trail')\n            .select('id', { count: 'exact', head: true })"
    );

    // 7b. playerNotesLibrary: page-0 < limit uses single pass with no count:exact
    fx.selectCalls = [];
    fx.notesRows = [
      {
        id: 'n1',
        target_user_id: USER_B,
        notes: 'Solid reg',
        tags: [],
        color_label: 'blue',
        updated_at: '2026-12-22T00:00:00.000Z',
        last_seen_at: null,
      },
    ];
    const notesPage = await readLibraryPage(USER_A, {
      sort: 'updated',
      search: '',
      offset: 0,
      limit: 50,
      names: null,
    });
    expect(notesPage.matched).toBe(1);
    const noteQueries = fx.selectCalls.filter((c) => c.table === 'player_notes');
    expect(noteQueries).toHaveLength(1);
    expect(noteQueries[0]?.options).toBeUndefined();

    // 7c. mttScheduleReview: .limit(501) single-pass truncation check with zero { count: 'exact' }
    fx.selectCalls = [];
    fx.activeTournamentsRows = [{ name: 'Sunday Major', start_time: '2026-12-28T18:00:00.000Z' }];
    fx.scheduleRulesRows = [];
    await inspectSchedule(CLUB_UUID, undefined, {
      name: 'Nightly Turbo',
      start: '2026-12-28T20:00:00.000Z',
    });
    const scheduleSelects = fx.selectCalls.filter(
      (c) => c.table === 'tournaments' || c.table === 'tournament_schedules'
    );
    expect(scheduleSelects).toHaveLength(2);
    for (const call of scheduleSelects) {
      expect(call.options).toBeUndefined();
      expect(call.limit).toBe(501);
    }

    // 7d. xmttLobbyReads: reuses countsPromise for status filters and single-pass page-0 inference for 'all'
    fx.selectCalls = [];
    fx.activeTournamentsRows = [];
    fx.xmttRows = [
      { id: 'xmtt-1', name: 'Event 1', status: 'REGISTERING', created_at: '2026-12-22T00:00:00Z' },
      { id: 'xmtt-2', name: 'Event 2', status: 'RUNNING', created_at: '2026-12-22T00:00:00Z' },
    ];
    const allRes = await readXmttLobby(CLUB_UUID, 'all', 50, new AbortController().signal);
    expect(allRes.total).toBe(2);
    const xmttRangeCalls = fx.selectCalls.filter((c) => c.range !== null);
    expect(xmttRangeCalls).toHaveLength(1);
    expect(xmttRangeCalls[0]?.options).toBeUndefined();
    // Only the 3 status head counts ran (no 4th 'all' head count needed since 2 < 50!)
    expect(fx.selectCalls.filter((c) => c.range === null)).toHaveLength(3);
  });

  it('8. Scopes postgres_changes filters in AgentCashoutPanel & FlashPoolPage and removes dead table_seats WAL bindings in GlobalWaitlistListener', () => {
    const agentSrc = readRepo('src/components/agent/AgentCashoutPanel.tsx');
    expect(agentSrc).toContain('if (!user?.id) return;');
    expect(agentSrc).toContain(
      'if (cancelled || !isMounted.current || (clubId && !resolved)) return;'
    );
    expect(agentSrc).toContain('`agent_id=eq.${user.id}`');
    expect(agentSrc).toContain('if (resolved) {');
    expect(agentSrc).toContain('acquiredChannel');
    expect(agentSrc).toContain('removeRegisteredChannel(channelKey, acquiredChannel)');

    const flashSrc = readRepo('src/pages/FlashPoolPage.tsx');
    expect(flashSrc).toContain('`club_id=eq.${resolvedClubId}`');

    const waitlistSrc = readRepo('src/components/common/GlobalWaitlistListener.tsx');
    expect(waitlistSrc).not.toContain("table: 'table_seats'");
    expect(waitlistSrc.match(/table:\s*'table_waitlist'/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('9. Pauses background polling while document.visibilityState === "hidden" and refreshes immediately on visibilitychange in LightningPrimeTimeBanner and TournamentPage', async () => {
    vi.useFakeTimers();

    // Start hidden -> LightningPrimeTimeBanner issues 0 RPCs while hidden!
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    const view = render(
      React.createElement(LightningPrimeTimeBanner, {
        clubId: CLUB_UUID,
        onJoin: () => {},
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
      await flushMicrotasks();
    });
    expect(fx.primeTimeRpcCalls).toBe(0);

    // Tab becomes visible -> immediately refreshes once!
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      await flushMicrotasks();
    });
    expect(fx.primeTimeRpcCalls).toBe(1);

    // Hide tab again -> 60s poll timer is cleared and never polls in background
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(180_000);
      await flushMicrotasks();
    });
    expect(fx.primeTimeRpcCalls).toBe(1);
    view.unmount();

    // TournamentPage 15s & 20s pollers gate on !isHidden(), guard pull() with pulling, and listen to visibilitychange
    const tournSrc = readRepo('src/pages/TournamentPage.tsx');
    expect(tournSrc).toContain('if (!alive || pulling) return;');
    expect(tournSrc).toContain(
      'const iv = setInterval(() => {\n      if (!isHidden()) void pull();\n    }, 15_000);'
    );
    expect(tournSrc).toContain(
      'const iv = setInterval(() => {\n      if (!isHidden()) void load();\n    }, 20_000);'
    );
  });
});
