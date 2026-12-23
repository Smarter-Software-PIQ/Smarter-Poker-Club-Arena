/**
 * Registry: docs/laws.d/tests-wave6-client-forensic-coherency-and-cpu.md
 *
 * Permanent Wave 6 regression law covering all 10 client forensic coherency & CPU fixes:
 *  CA-C1. `ownProfile(userId, { fresh: true })` generation fence race against older non-fresh flights
 *  CA-C2. `DiamondService.getBalance({ fresh })`, `useWalletStore.loadDiamonds({ force: true })`,
 *         `ChipMintModal` unknown-outcome fresh balance re-read, and `CashierPage` mint ordering
 *  CA-C3. `invalidateOwnProfileCache` across remaining diamond/profile mutation services & replay branch
 *  CA-C4. Ordered `profiles` write -> `invalidateOwnProfileCache` -> `SETTINGS_CHANGED` in `HamburgerMenu`
 *         & `TableMenu`, plus partial-mock-safe `readCachedOrInFlightOwnProfile` across remaining self-reads
 *  CA-C5. `ClubHomePage` `listsPaintedRef` gate (`tablesRead && tournamentsRead`), `clubNames` reset &
 *         pre-`lobbyPainted` population, and `!isLightningClubArena` warm `get_club_players_playing` wake
 *  CA-C6. `GameServerAPI` in-table cash mutation `invalidateCashGameLobbyInFlight` & `GameLobbyPanel`
 *         passive `fetchCashGameLobby` drawer coalescing
 *  CA-C7. `TournamentService` (`processRebuy`, `processAddOn`, `leaveTournamentSeatAndRefund`) &
 *         `TournamentBreakScreen` paired `TournamentStandings` + `TournamentHudSummary` invalidations
 *  CA-C8. Hidden-tab background poller guards + catch-up (`TournamentDealReview`, `TablePage`
 *         `bountyMapPollTimer` & `resolveTournamentLiveTable`) + silent 15s `TournamentDealReview` poll
 *  CA-C9. Initial clean `SUBSCRIBED` duplicate-read suppression + post-disconnect reconnect re-sync in
 *         `AgentPromoPanel` and `useMysteryBounty`
 *  CA-C10. `useHeldTicketCount` bounded (128-entry, 15s TTL) single-flight + L1 count cache & synchronous
 *          `announceTicketsChanged()` generation invalidation
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  sliceBetween,
  sliceBlockAfter,
  sliceEnclosingBlock,
  sliceMethod,
} from './helpers/sourceWindow';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8');

const fx = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111' } as { id: string } | null,
  ownProfileRpcCalls: 0,
  profilesFromSelectCalls: 0,
  ticketCountCalls: 0,
  cashLobbyRpcCalls: 0,
  hudSummaryRpcCalls: 0,
  standingsSelectCalls: 0,
  agentDownlineCalls: 0,
  mysteryInventoryCalls: 0,
  dealReviewGetCalls: 0,
  ticketCountResponder: vi.fn<() => Promise<{ count: number | null; error: unknown }>>(),
  ownProfileResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  cashLobbyResponder: vi.fn<(gameId: string) => Promise<{ data: unknown; error: unknown }>>(),
  hudSummaryResponder:
    vi.fn<(tid: string, topN: number) => Promise<{ data: unknown; error: unknown }>>(),
  standingsResponder:
    vi.fn<(tid: string) => Promise<{ data: Array<Record<string, unknown>>; error: unknown }>>(),
  rpcResponder:
    vi.fn<
      (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
    >(),
  dealReviewResponder: vi.fn<() => Promise<unknown>>(),
  channelSubscribeCbs: new Map<string, (status: string, err?: Error) => void>(),
}));

vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: fx.user, isHydrating: false }),
}));

vi.mock('../src/lib/authUtils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/authUtils')>();
  return {
    ...actual,
    readLocalSession: () =>
      fx.user
        ? {
            userId: fx.user.id,
            accessToken:
              'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJzZXNzaW9uX2lkIjoic2Vzcy0xIn0.sig',
            expiresAt: Date.now() + 3_600_000,
          }
        : null,
  };
});

vi.mock('../src/services/TournamentDealService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/TournamentDealService')>();
  return {
    ...actual,
    getTournamentDealReview: (..._args: unknown[]) => {
      fx.dealReviewGetCalls += 1;
      return fx.dealReviewResponder();
    },
  };
});

vi.mock('../src/services/MysteryBountyService', () => ({
  MysteryBountyService: {
    getInventory: vi.fn(async (tid: string) => {
      fx.mysteryInventoryCalls += 1;
      return { tournamentId: tid, totalChests: 3, remainingChests: 2, tiers: [] };
    }),
    getAllAwards: vi.fn(async () => ({ total: 0, rows: [] })),
    getLeaderboard: vi.fn(async () => []),
  },
}));

vi.mock('../src/lib/supabase', () => ({
  getAuthUser: vi.fn(async () => ({
    data: { user: fx.user },
    error: null,
  })),
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
      refreshSession: vi.fn(async () => ({ data: { session: null }, error: null })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
    channel: vi.fn((topic: string) => {
      const ch: Record<string, unknown> = { topic };
      ch.on = vi.fn(() => ch);
      ch.subscribe = vi.fn((cb?: (status: string, err?: Error) => void) => {
        if (cb) {
          fx.channelSubscribeCbs.set(topic, cb);
        }
        return ch;
      });
      ch.unsubscribe = vi.fn(() => Promise.resolve('ok'));
      return ch;
    }),
    removeChannel: vi.fn(() => Promise.resolve('ok')),
    from: vi.fn((table: string) => {
      let selectOpts: { count?: string; head?: boolean } | undefined;
      let tournamentIdFilter = '';

      const resolveRows = async () => {
        if (table === 'tournament_tickets' && selectOpts?.head === true) {
          fx.ticketCountCalls += 1;
          const res = await fx.ticketCountResponder();
          return { data: null, error: res.error, count: res.count };
        }
        if (table === 'tournament_players_public') {
          fx.standingsSelectCalls += 1;
          const res = await fx.standingsResponder(tournamentIdFilter);
          return { data: res.data, error: res.error, count: res.data?.length ?? 0 };
        }
        if (table === 'club_members') {
          fx.agentDownlineCalls += 1;
          return { data: [], error: null, count: 0 };
        }
        if (table === 'agents') {
          return { data: { id: 'ag-1', promo_wallet_balance: 250 }, error: null };
        }
        if (table === 'profiles') {
          fx.profilesFromSelectCalls += 1;
          return {
            data: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                username: 'OtherUser',
                role: 'player',
                player_number: 99,
              },
            ],
            error: null,
          };
        }
        if (table === 'unions' || table === 'referrals' || table === 'diamond_transactions') {
          return { data: [], error: null, count: 0 };
        }
        if (table === 'tournaments') {
          return {
            data: [
              {
                id: tournamentIdFilter || '33333333-3333-4333-8333-333333333333',
                club_id: 'aaaaaaaa-1111-4111-8111-111111111111',
                name: 'Wave 6 Event',
                status: 'RUNNING',
                buy_in_amount: 100,
                buy_in_fee: 10,
                starting_chips: 10000,
                is_rebuy: true,
                rebuy_cost: 100,
                rebuy_chips: 10000,
                add_on_available: true,
                addon_cost: 100,
                addon_chips: 10000,
                current_level: 1,
                blind_structure: [
                  { level: 1, small_blind: 50, big_blind: 100, duration_minutes: 10 },
                ],
                payout_structure: [{ place: 1, percentage: 100 }],
                current_players: 5,
                max_players: 100,
                prize_pool: 500,
                start_time: new Date(Date.now() - 60_000).toISOString(),
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null, count: 0 };
      };

      const builder: Record<string, unknown> = {
        select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
          selectOpts = opts;
          return builder;
        },
        update: () => builder,
        eq: (col: string, val: string) => {
          if (col === 'tournament_id' || (table === 'tournaments' && col === 'id')) {
            tournamentIdFilter = val;
          }
          return builder;
        },
        in: () => builder,
        is: () => builder,
        not: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        range: () => builder,
        abortSignal: () => builder,
        single: async () => {
          const res = await resolveRows();
          return {
            data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data,
            error: res.error,
          };
        },
        maybeSingle: async () => {
          const res = await resolveRows();
          return {
            data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data,
            error: res.error,
          };
        },
        then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
          resolveRows().then(onFulfilled, onRejected),
      };
      return builder;
    }),
    rpc: vi.fn((name: string, args?: Record<string, unknown>) => {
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
      if (name === 'fn_cash_game_lobby') {
        fx.cashLobbyRpcCalls += 1;
        return fx.cashLobbyResponder(String(args?.p_game_id ?? ''));
      }
      if (name === 'fn_tournament_hud_summary') {
        fx.hudSummaryRpcCalls += 1;
        const p = fx.hudSummaryResponder(
          String(args?.p_tournament_id ?? ''),
          Number(args?.p_top_n ?? 0)
        );
        return Object.assign(p, { abortSignal: () => p });
      }
      const p = fx.rpcResponder(name, args);
      return Object.assign(p, { abortSignal: () => p });
    }),
  },
}));

vi.unmock('../src/core/MasterBus');

import { masterBus } from '../src/core/MasterBus';
import { AUTH_STORAGE_KEY } from '../src/lib/authUtils';
import {
  invalidateOwnProfileCache,
  ownProfile,
  readCachedOrInFlightOwnProfile,
} from '../src/lib/ownProfile';
import { DiamondService } from '../src/services/DiamondService';
import { useWalletStore } from '../src/stores/useWalletStore';
import { PermissionService } from '../src/services/PermissionService';
import { referralService } from '../src/services/ReferralService';
import { settleDiamondAdjustment } from '../src/services/DiamondAdjustmentService';
import { fetchCashGameLobby, invalidateCashGameLobbyInFlight } from '../src/services/cashGameLobby';
import {
  addChips,
  notifyServerKickOccupancy,
  notifyServerLeave,
  notifyServerLeaveOccupancy,
  requestRabbitHunt,
  setSitOut,
} from '../src/services/GameServerAPI';
import { tournamentService } from '../src/services/TournamentService';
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
import TournamentDealReview from '../src/components/tournament/TournamentDealReview';
import AgentPromoPanel from '../src/components/agent/AgentPromoPanel';
import { useMysteryBounty } from '../src/hooks/useMysteryBounty';
import { announceTicketsChanged, useHeldTicketCount } from '../src/hooks/useHeldTicketCount';

const USER_A = '11111111-1111-4111-8111-111111111111';
const CLUB_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const CLUB_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const TOURN_A = '33333333-3333-4333-8333-333333333333';
const TABLE_A = '44444444-4444-4444-8444-444444444444';
const GAME_A = '55555555-5555-4555-8555-555555555555';

function makeProfileRow(overrides: Record<string, unknown> = {}) {
  return {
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
    tier: 'vip',
    is_vip: true,
    vip_tier: 'lifetime',
    vip_expires_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    player_number: 77,
    diamonds: 500,
    login_streak: 5,
    streak_days: 14,
    level: 12,
    total_hands_played: 4200,
    bio: 'Cardshark',
    player_tags: [],
    settings: { theme: 'dark' },
    role: 'admin',
    is_admin: true,
    phone_verified: true,
    sounds_enabled: true,
    vibrations_enabled: true,
    club_arena_tos_accepted_at: '2026-08-20T00:00:00.000Z',
    club_arena_tos_revision: '2026-08-16',
    status: 'active',
    ...overrides,
  };
}

async function flushMicrotasks(turns = 16): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('LAW: Wave 6 client forensic coherency & database CPU hardening (CA-C1..CA-C10)', () => {
  beforeEach(() => {
    fx.user = { id: USER_A };
    fx.ownProfileRpcCalls = 0;
    fx.profilesFromSelectCalls = 0;
    fx.ticketCountCalls = 0;
    fx.cashLobbyRpcCalls = 0;
    fx.hudSummaryRpcCalls = 0;
    fx.standingsSelectCalls = 0;
    fx.agentDownlineCalls = 0;
    fx.mysteryInventoryCalls = 0;
    fx.dealReviewGetCalls = 0;
    fx.channelSubscribeCbs.clear();

    fx.ownProfileResponder.mockReset().mockResolvedValue({
      data: makeProfileRow(),
      error: null,
    });
    fx.ticketCountResponder.mockReset().mockResolvedValue({
      count: 3,
      error: null,
    });
    fx.cashLobbyResponder.mockReset().mockImplementation(async (gameId: string) => ({
      data: {
        game: { id: gameId, enabled: true },
        tables: [
          {
            id: TABLE_A,
            name: 'Main 1',
            role: 'main',
            main_index: 1,
            lifecycle: 'live',
            status: 'running',
            max_players: 9,
            seated: 4,
            open_seats: 5,
            seat_change_queue: 0,
            seats: [],
          },
        ],
        must_move_list: [],
        waitlist: { waiting: 1, players: [] },
        seat_changes_requested: 0,
        me: {
          user_id: USER_A,
          seated: true,
          table_id: TABLE_A,
          seat_number: 1,
          stack: 200,
          role: 'main',
          main_index: 1,
          lifecycle: 'live',
          on_main_one: true,
          joined_game_at: null,
          must_move_position: null,
          seat_change: { available: false, used_at: null, request: null },
          pending_move: null,
        },
        as_of: new Date().toISOString(),
      },
      error: null,
    }));
    fx.hudSummaryResponder.mockReset().mockResolvedValue({
      data: {
        active_count: 5,
        total_count: 10,
        avg_stack: 20000,
        largest_stack: 35000,
        smallest_stack: 5000,
        add_ons_taken: 1,
        hero_is_entrant: true,
        hero_added_on: false,
        hero: null,
        top_players: [],
      },
      error: null,
    });
    fx.standingsResponder.mockReset().mockResolvedValue({
      data: [{ id: 'row-1', user_id: USER_A, chips: 20000, status: 'playing' }],
      error: null,
    });
    fx.rpcResponder.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
    fx.dealReviewResponder.mockReset().mockResolvedValue({
      actorId: USER_A,
      tournamentId: TOURN_A,
      state: 'reviewing',
      reviewId: '55555555-5555-4555-8555-555555555555',
      expiresAt: '2026-12-31T05:00:00+00:00',
      proposalId: 'prop-1',
      revision: 'a'.repeat(64),
      proposal: {
        reviewId: '55555555-5555-4555-8555-555555555555',
        expiresAt: '2026-12-31T05:00:00+00:00',
        actorId: USER_A,
        tournamentId: TOURN_A,
        proposalId: 'prop-1',
        revision: 'a'.repeat(64),
        shares: [
          { userId: USER_A, place: 1, chips: '6000', amountCents: '6000' },
          {
            userId: '22222222-2222-4222-8222-222222222222',
            place: 2,
            chips: '4000',
            amountCents: '4000',
          },
        ],
        poolCents: '10000',
        dealCents: '10000',
        voterIds: [],
      },
    });

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({
        access_token:
          'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEiLCJzZXNzaW9uX2lkIjoic2Vzcy0xIn0.sig',
      })
    );
    useWalletStore.getState().reset();
    masterBus.reset();
    invalidateOwnProfileCache();
    invalidateCashGameLobbyInFlight();
    announceTicketsChanged();
    __resetTournamentStandingsCacheForTests();
    __resetTournamentHudSummaryForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    masterBus.reset();
    invalidateOwnProfileCache();
    invalidateCashGameLobbyInFlight();
    __resetTournamentStandingsCacheForTests();
    __resetTournamentHudSummaryForTests();
  });

  it('CA-C1: ownProfile(userId, { fresh: true }) fences out an older non-fresh in-flight response finishing second while still coalescing <=50ms sibling fresh calls', async () => {
    let resolveStaleNonFresh!: (v: { data: unknown; error: null }) => void;
    let resolveFresh!: (v: { data: unknown; error: null }) => void;

    fx.ownProfileResponder
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStaleNonFresh = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFresh = resolve;
          })
      );

    // 1. Start an older non-fresh ownProfile read (e.g. background boot/header read before mutation)
    const stalePromise = ownProfile(USER_A).select('diamonds').maybeSingle();
    expect(fx.ownProfileRpcCalls).toBe(1);

    // 2. Direct `{ fresh: true }` read starts WITHOUT calling invalidateOwnProfileCache first,
    //    plus a second `{ fresh: true }` sibling within 50ms that must coalesce onto the same fresh flight
    const freshPromise1 = ownProfile(USER_A, { fresh: true }).select('diamonds').maybeSingle();
    const freshPromise2 = ownProfile(USER_A, { fresh: true }).select('role').maybeSingle();
    expect(fx.ownProfileRpcCalls).toBe(2);

    // 3. Fresh flight resolves FIRST with post-mutation diamonds = 900
    resolveFresh({ data: makeProfileRow({ diamonds: 900 }), error: null });
    const [freshRes1, freshRes2] = await Promise.all([freshPromise1, freshPromise2]);
    expect(freshRes1.data).toEqual({ diamonds: 900 });
    expect(freshRes2.data).toEqual({ role: 'admin' });

    // 4. Older non-fresh flight resolves SECOND with pre-mutation stale diamonds = 100
    resolveStaleNonFresh({ data: makeProfileRow({ diamonds: 100 }), error: null });
    await stalePromise;

    // 5. Follow-up cached read MUST still see 900 (never overwritten by the older generation's 100!)
    const cachedAfter = await ownProfile(USER_A).select('diamonds').maybeSingle();
    expect(fx.ownProfileRpcCalls).toBe(2);
    expect(cachedAfter.data).toEqual({ diamonds: 900 });
  });

  it('CA-C2: useWalletStore.loadDiamonds({ force: true }) & DiamondService.getBalance({ fresh: true }) bypass the 2s ownProfile L1 cache, and ChipMintModal/CashierPage enforce fresh ordering', async () => {
    // Populate 2s ownProfile L1 cache + 30s wallet store stamp with 500 diamonds
    fx.ownProfileResponder.mockResolvedValueOnce({
      data: makeProfileRow({ diamonds: 500 }),
      error: null,
    });
    await useWalletStore.getState().loadDiamonds(USER_A);
    expect(useWalletStore.getState().diamonds).toBe(500);
    expect(fx.ownProfileRpcCalls).toBe(1);

    // Within 2s, a forced reload MUST forward `{ fresh: true }` to DiamondService.getBalance -> ownProfile
    // and read the updated 350 diamonds from DB instead of the 2s L1 cached 500!
    fx.ownProfileResponder.mockResolvedValueOnce({
      data: makeProfileRow({ diamonds: 350 }),
      error: null,
    });
    await useWalletStore.getState().loadDiamonds(USER_A, { force: true });
    expect(fx.ownProfileRpcCalls).toBe(2);
    expect(useWalletStore.getState().diamonds).toBe(350);

    // Direct DiamondService.getBalance(USER_A, { fresh: true }) also bypasses the 2s L1 cache
    fx.ownProfileResponder.mockResolvedValueOnce({
      data: makeProfileRow({ diamonds: 275 }),
      error: null,
    });
    const directFresh = await DiamondService.getBalance(USER_A, { fresh: true });
    expect(fx.ownProfileRpcCalls).toBe(3);
    expect(directFresh.balance).toBe(275);

    // ChipMintModal catch recovery passes fresh=true to readBalance
    const mintModalSrc = readRepo('src/components/wallet/ChipMintModal.tsx');
    expect(mintModalSrc).toContain('await readBalance(userId, () => isMounted.current, true);');

    // CashierPage invalidates ownProfile + emits BALANCE_UPDATED BEFORE loadBalances(user.id, true)
    const cashierSrc = readRepo('src/pages/CashierPage.tsx');
    const emitIdx = cashierSrc.indexOf(
      "masterBus.emit('BALANCE_UPDATED', { source: 'chip_mint', userId: user.id });"
    );
    const loadIdx = cashierSrc.indexOf(
      'loadBalances(user.id, true)',
      emitIdx > -1 ? emitIdx - 200 : 0
    );
    const invIdx = cashierSrc.lastIndexOf('invalidateOwnProfileCache(user.id)', loadIdx);
    expect(invIdx).toBeGreaterThan(-1);
    expect(emitIdx).toBeGreaterThan(invIdx);
    expect(loadIdx).toBeGreaterThan(emitIdx);
  });

  it('CA-C3: diamond/profile mutations invalidate ownProfile L1 cache across all remaining services and TablePage idempotent time-bank replay', async () => {
    // Seed L1 cache
    await ownProfile(USER_A).select('diamonds').maybeSingle();
    expect(fx.ownProfileRpcCalls).toBe(1);

    // Settle a diamond adjustment for USER_A -> must evict USER_A's L1 cache immediately
    fx.rpcResponder.mockResolvedValueOnce({
      data: {
        ok: true,
        replayed: false,
        adjustment_id: 'adj-1',
        target_kind: 'diamond_wallet',
        target_id: USER_A,
        amount: 250,
        source: 'diamond_house',
        supply_moved: 0,
        legs: [{ leg: 1 }],
        proposed_by: 'staff-1',
        approved_by: 'staff-2',
        settled_by: 'staff-2',
        settled_at: '2026-12-23T00:00:00Z',
      },
      error: null,
    });
    const adj = await settleDiamondAdjustment('adj-1');
    expect(adj.ok).toBe(true);
    expect(await readCachedOrInFlightOwnProfile(USER_A, 'diamonds')).toBeNull();

    // Re-seed L1 cache, then test GameServerAPI.requestRabbitHunt invalidation
    await ownProfile(USER_A).select('diamonds').maybeSingle();
    expect(await readCachedOrInFlightOwnProfile(USER_A, 'diamonds')).not.toBeNull();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          cards: [{ rank: 'A', suit: 's' }],
          diamonds_spent: 5,
          diamonds_remaining: 495,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const hunt = await requestRabbitHunt(TABLE_A, 99);
    expect(hunt.success).toBe(true);
    expect(await readCachedOrInFlightOwnProfile(USER_A, 'diamonds')).toBeNull();

    // Verify all remaining diamond mutation modules wire invalidateOwnProfileCache
    for (const rel of [
      'src/services/DiamondGamesService.ts',
      'src/services/DiamondWheelService.ts',
      'src/services/WheelBatchService.ts',
      'src/services/WheelBonusEntryService.ts',
      'src/services/DiamondBonusService.ts',
      'src/services/DiamondChoiceService.ts',
      'src/services/DiamondAdjustmentService.ts',
      'src/services/GameServerAPI.ts',
    ]) {
      expect(readRepo(rel), `${rel} must reference invalidateOwnProfileCache`).toContain(
        'invalidateOwnProfileCache'
      );
    }

    const tableSrc = readRepo('src/pages/TablePage.tsx');
    const replayBranchSlice = sliceBlockAfter(
      tableSrc,
      'if (result.idempotent === true && result.granted === false)'
    );
    expect(replayBranchSlice).toContain('invalidateOwnProfileCache(requestedUserId)');
  });

  it('CA-C4: HamburgerMenu & TableMenu await profiles writes + invalidateOwnProfileCache before emitting SETTINGS_CHANGED, and remaining self-reads hit warm ownProfile cache', async () => {
    // Seed warm ownProfile L1 cache
    await ownProfile(USER_A).select('role, player_number, is_vip, tier, is_admin').maybeSingle();
    const rpcBefore = fx.ownProfileRpcCalls;
    fx.profilesFromSelectCalls = 0;

    const perms = await PermissionService.getUserPermissions(USER_A);
    expect(perms.level).toBe('PLATFORM_ADMIN');
    const stats = await referralService.getStats(USER_A);
    expect(stats.code).toBeTruthy();

    expect(fx.ownProfileRpcCalls).toBe(rpcBefore);
    expect(fx.profilesFromSelectCalls).toBe(0);

    // Ordering contract in TableMenu.tsx: update -> invalidateOwnProfileCache -> SETTINGS_CHANGED
    const tableMenuSrc = readRepo('src/components/table/TableMenu.tsx');
    const tmSlice = sliceMethod(tableMenuSrc, 'const handleUseRealNameToggle =');
    expect(tmSlice.indexOf('.update({ use_real_name: newValue }')).toBeGreaterThan(-1);
    expect(tmSlice.indexOf('invalidateOwnProfileCache(user.id)')).toBeGreaterThan(
      tmSlice.indexOf('.update({ use_real_name: newValue }')
    );
    expect(tmSlice.indexOf("masterBus.emit('SETTINGS_CHANGED'")).toBeGreaterThan(
      tmSlice.indexOf('invalidateOwnProfileCache(user.id)')
    );

    // Ordering contract in HamburgerMenu.tsx: await updateSetting -> SETTINGS_CHANGED
    const hmSrc = readRepo('src/components/navigation/HamburgerMenu.tsx');
    const hmSlice = sliceMethod(hmSrc, 'const handleUseRealNameToggle =');
    expect(hmSlice.indexOf('await updateSetting(')).toBeGreaterThan(-1);
    expect(hmSlice.indexOf("masterBus.emit('SETTINGS_CHANGED'")).toBeGreaterThan(
      hmSlice.indexOf('await updateSetting(')
    );

    // Remaining self-read surfaces consult readCachedOrInFlightOwnProfile while preserving literal .from('profiles').select(...)
    for (const rel of [
      'src/pages/TablePage.tsx',
      'src/components/navigation/HamburgerMenu.tsx',
      'src/components/auth/PlatformStaffGuard.tsx',
      'src/hooks/useFinancialAdminScope.ts',
      'src/services/PermissionService.ts',
      'src/services/ReferralService.ts',
    ]) {
      const src = readRepo(rel);
      expect(src, `${rel} must consult readCachedOrInFlightOwnProfile`).toContain(
        'readCachedOrInFlightOwnProfile'
      );
      expect(src, `${rel} must preserve literal .from('profiles') fallback`).toContain(
        ".from('profiles')"
      );
    }
    // SettingsPanel's one self-read was VIP. The entitlement answer replaced it (2026-12-23), so it
    // reads no profile at all.
    expect(readRepo('src/components/table/SettingsPanel.tsx')).not.toMatch(/from\('profiles'\)/);
  });

  it('CA-C5: ClubHomePage gates listsPaintedRef on tablesRead && tournamentsRead, resets & populates clubNames pre-lobbyPainted, and refreshes playersPlaying for Diamond Arena', () => {
    const src = readRepo('src/pages/ClubHomePage.tsx');

    // 1. listsPaintedRef.current = true ONLY inside `if (tablesRead && tournamentsRead)`
    const beforeComplete = sliceBetween(
      src,
      '// Merge club tournaments + XMTT tournaments',
      '// A failed or unconfirmed half is not a loaded list; the next load retries.'
    );
    expect(beforeComplete).not.toContain('listsPaintedRef.current = true');
    const completeSlice = sliceBlockAfter(src, 'if (tablesRead && tournamentsRead)');
    expect(completeSlice).toContain('listsPaintedRef.current = true');
    expect(completeSlice).toContain('setGameListsLoaded(true)');

    // 2. setClubNames({}) in clubId reset effect, and setClubNames(home.club_names) BEFORE `if (lobbyPainted) return;`
    const resetSlice = sliceBetween(src, 'const prevClubIdRef = useRef', '}, [clubId]);');
    expect(resetSlice).toContain('setClubNames({})');
    expect(resetSlice).toContain('listsPaintedRef.current = false');

    const preGuardSlice = sliceBetween(
      src,
      "Promise.resolve(supabase.rpc('get_club_home'",
      'if (lobbyPainted) return;'
    );
    expect(preGuardSlice).toContain('home.club_names');
    expect(preGuardSlice).toContain('setClubNames(');

    // 3. Warm-reload get_club_players_playing gated on !isLightningClubArena (not !automaticMembershipRef.current)
    const warmSlice = sliceBetween(
      src,
      'if (listsPaintedRef.current) {',
      "Promise.resolve(supabase.rpc('get_club_home'"
    );
    expect(warmSlice).toContain('if (!isLightningClubArena)');
    expect(warmSlice).not.toContain('if (!automaticMembershipRef.current)');
  });

  it('CA-C6: GameServerAPI invalidates passive cash lobby flights on in-table mutations and GameLobbyPanel coalesces drawer queue reads passively', async () => {
    const startPassiveFlight = () => {
      let resolveFlight!: (v: { data: unknown; error: null }) => void;
      fx.cashLobbyResponder.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFlight = resolve;
          })
      );
      const flight = fetchCashGameLobby(GAME_A, { passive: true, viewerId: USER_A });
      return {
        flight,
        settle: () =>
          resolveFlight({
            data: {
              game: { id: GAME_A, enabled: true },
              tables: [{ id: TABLE_A, seats: [] }],
              must_move_list: [],
              waitlist: { waiting: 0 },
              seat_changes_requested: 0,
              me: null,
              as_of: new Date().toISOString(),
            },
            error: null,
          }),
      };
    };

    const mutations: Array<() => Promise<unknown>> = [
      () => addChips(TABLE_A, 100, 'op-1'),
      () => setSitOut(TABLE_A, true),
      () => notifyServerKickOccupancy(TABLE_A, USER_A, 1, 'occ-1', 'admin kick'),
      () => notifyServerLeaveOccupancy(TABLE_A, 1, 'occ-1'),
      () => notifyServerLeave(TABLE_A),
    ];

    for (const runMutation of mutations) {
      const pre = startPassiveFlight();
      const callsBefore = fx.cashLobbyRpcCalls;

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, applied: 100 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      await runMutation();

      // Immediate return to lobby MUST start a new post-mutation RPC rather than joining `pre.flight`!
      const post = fetchCashGameLobby(GAME_A, { passive: true, viewerId: USER_A });
      expect(fx.cashLobbyRpcCalls).toBe(callsBefore + 1);
      pre.settle();
      await Promise.all([pre.flight, post]);
    }

    const panelSrc = readRepo('src/components/lobby/GameLobbyPanel.tsx');
    expect(panelSrc).toContain('withPassiveCashGameLobbyScope(viewerId, () =>');
    expect(panelSrc).toContain('fetchCashGameLobby(gameId)');
  });

  it('CA-C7: TournamentService (processRebuy, processAddOn, leaveTournamentSeatAndRefund) & TournamentBreakScreen invalidate both Standings and HUD caches', async () => {
    const warmBoth = async () => {
      await readTournamentStandings(TOURN_A, 'id, user_id, chips, status');
      await readTournamentHudSummary(TOURN_A, { topN: 5 });
      expect(hasWarmTournamentStandingsCache(TOURN_A, 'id, user_id, chips, status', false)).toBe(
        true
      );
      expect(hasWarmTournamentHudSummaryCache(TOURN_A, 5)).toBe(true);
    };

    // 1. processRebuy
    await warmBoth();
    fx.rpcResponder.mockResolvedValueOnce({
      data: {
        success: true,
        new_stack: 20000,
        atomic_tournament_chip_purchase: 'v1',
        rebuy_type: 'rebuy',
        seated: true,
        table_id: TABLE_A,
        seat_number: 3,
      },
      error: null,
    });
    await tournamentService.processRebuy(TOURN_A, USER_A, 'rebuy-tok-w6');
    expect(hasWarmTournamentStandingsCache(TOURN_A, 'id, user_id, chips, status', false)).toBe(
      false
    );
    expect(hasWarmTournamentHudSummaryCache(TOURN_A, 5)).toBe(false);

    // 2. processAddOn
    await warmBoth();
    fx.rpcResponder.mockResolvedValueOnce({
      data: {
        success: true,
        new_stack: 30000,
        atomic_tournament_chip_purchase: 'v1',
        rebuy_type: 'addon',
      },
      error: null,
    });
    await tournamentService.processAddOn(TOURN_A, USER_A);
    expect(hasWarmTournamentStandingsCache(TOURN_A, 'id, user_id, chips, status', false)).toBe(
      false
    );
    expect(hasWarmTournamentHudSummaryCache(TOURN_A, 5)).toBe(false);

    // 3. leaveTournamentSeatAndRefund
    await warmBoth();
    fx.rpcResponder.mockImplementationOnce(async (_name, args) => ({
      data: {
        ok: true,
        request_id: args?.p_request_id,
        registration_id: 'reg-w6',
        refunded_chips: 110,
        returned_ticket_value: 0,
        wallet_chips_from_satellite_entitlements: 0,
      },
      error: null,
    }));
    await tournamentService.leaveTournamentSeatAndRefund(TABLE_A, USER_A);
    expect(hasWarmTournamentStandingsCache(TOURN_A, 'id, user_id, chips, status', false)).toBe(
      false
    );
    expect(hasWarmTournamentHudSummaryCache(TOURN_A, 5)).toBe(false);

    // 4. TournamentBreakScreen pairs invalidateTournamentStandingsCache with all 4 invalidateTournamentHudSummaryCache calls
    const breakSrc = readRepo('src/components/table/TournamentBreakScreen.tsx');
    const hudMatches = breakSrc.match(/invalidateTournamentHudSummaryCache\(tournamentId\)/g) ?? [];
    const standingsMatches =
      breakSrc.match(/invalidateTournamentStandingsCache\(tournamentId\)/g) ?? [];
    expect(hudMatches.length).toBeGreaterThanOrEqual(4);
    expect(standingsMatches.length).toBe(hudMatches.length);
  });

  it('CA-C8: TournamentDealReview skips hidden-tab poll ticks, catches up on visibilitychange, and never disable-flickers Agree/Cancel buttons on 15s background polls; TablePage guards both pollers', async () => {
    vi.useFakeTimers();
    render(
      React.createElement(TournamentDealReview, {
        tournamentId: TOURN_A,
        actorId: USER_A,
        players: [
          { user_id: USER_A, username: 'Dan' },
          { user_id: '22222222-2222-4222-8222-222222222222', username: 'Rival' },
        ],
      })
    );

    await act(async () => {
      await flushMicrotasks();
    });
    expect(fx.dealReviewGetCalls).toBe(1);
    const agreeBtn = screen.getByRole('button', {
      name: 'Agree To This Split',
    }) as HTMLButtonElement;
    expect(agreeBtn.disabled).toBe(false);

    // Hold the 15s background poll in flight and verify the Agree button stays ENABLED (zero loading flicker!)
    let resolveBackgroundPoll!: (v: unknown) => void;
    const currentSnapshot = await fx.dealReviewResponder();
    fx.dealReviewResponder.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBackgroundPoll = resolve;
        })
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(fx.dealReviewGetCalls).toBe(2);
    expect(
      (screen.getByRole('button', { name: 'Agree To This Split' }) as HTMLButtonElement).disabled
    ).toBe(false);

    await act(async () => {
      resolveBackgroundPoll(currentSnapshot);
      await flushMicrotasks();
    });

    // Hide the tab: 30s of interval ticks must fire ZERO background polls
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    const callsWhileVisible = fx.dealReviewGetCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fx.dealReviewGetCalls).toBe(callsWhileVisible);

    // Returning tab to visible triggers an immediate silent catch-up read
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await flushMicrotasks();
    });
    expect(fx.dealReviewGetCalls).toBe(callsWhileVisible + 1);

    // TablePage guards both bountyMapPollTimer (inside refreshBountyMap) and resolveTournamentLiveTable pollers while hidden + catches up on visibilitychange
    const tableSrc = readRepo('src/pages/TablePage.tsx');
    const bountySlice = sliceEnclosingBlock(tableSrc, 'bountyMapPollTimer = setInterval(', 0, 1);
    expect(bountySlice).toContain("document.visibilityState === 'hidden'");
    expect(bountySlice).toContain('visibilitychange');

    const liveTableSlice = sliceEnclosingBlock(
      tableSrc,
      'tableService.resolveTournamentLiveTable(tournId)',
      0,
      2
    );
    expect(liveTableSlice).toContain("document.visibilityState === 'hidden'");
    expect(liveTableSlice).toContain('visibilitychange');
  });

  it('CA-C9: AgentPromoPanel & useMysteryBounty suppress duplicate initial clean SUBSCRIBED reads while re-syncing on post-disconnect SUBSCRIBED', async () => {
    // 1. AgentPromoPanel
    render(
      React.createElement(AgentPromoPanel, {
        clubId: CLUB_A,
        userId: USER_A,
        role: 'agent',
      })
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(fx.agentDownlineCalls).toBe(1);

    const agentSubCb = fx.channelSubscribeCbs.get(`agent-promo-${CLUB_A}-${USER_A}`);
    expect(agentSubCb).toBeTypeOf('function');

    // Initial clean SUBSCRIBED (~100ms after mount) must NOT trigger a 2nd club_members scan
    await act(async () => {
      agentSubCb!('SUBSCRIBED');
      await flushMicrotasks();
    });
    expect(fx.agentDownlineCalls).toBe(1);

    // Disconnect -> reconnect SUBSCRIBED MUST immediately re-sync
    await act(async () => {
      agentSubCb!('TIMED_OUT');
      agentSubCb!('SUBSCRIBED');
      await flushMicrotasks();
    });
    expect(fx.agentDownlineCalls).toBe(2);

    // 2. useMysteryBounty
    const mb = renderHook(() => useMysteryBounty(TOURN_A, true));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(fx.mysteryInventoryCalls).toBe(1);

    const mbSubCb = fx.channelSubscribeCbs.get(`t-break-${TOURN_A}`);
    expect(mbSubCb).toBeTypeOf('function');

    vi.useFakeTimers();
    await act(async () => {
      mbSubCb!('SUBSCRIBED');
      await vi.advanceTimersByTimeAsync(400);
      await flushMicrotasks();
    });
    expect(fx.mysteryInventoryCalls).toBe(1);

    await act(async () => {
      mbSubCb!('CHANNEL_ERROR');
      mbSubCb!('SUBSCRIBED');
      await vi.advanceTimersByTimeAsync(400);
      await flushMicrotasks();
    });
    expect(fx.mysteryInventoryCalls).toBe(2);
    mb.unmount();
  });

  it('CA-C10: useHeldTicketCount coalesces concurrent mounts onto 1 head count, serves remounts/visibility wakes within 15s from L1 cache, and invalidates synchronously on announceTicketsChanged()', async () => {
    let resolveFirstCount!: (v: { count: number | null; error: null }) => void;
    fx.ticketCountResponder.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstCount = resolve;
        })
    );

    // Two concurrent mounts for the same (userId, clubUuid) coalesce onto 1 single-flight DB query
    const h1 = renderHook(() => useHeldTicketCount(CLUB_A));
    const h2 = renderHook(() => useHeldTicketCount(CLUB_A));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(fx.ticketCountCalls).toBe(1);

    await act(async () => {
      resolveFirstCount({ count: 4, error: null });
      await flushMicrotasks();
    });
    expect(h1.result.current).toBe(4);
    expect(h2.result.current).toBe(4);

    // Navigation remount within 15s TTL while another subscriber is mounted hits L1 cache with ZERO extra PostgREST calls!
    h1.unmount();
    const h3 = renderHook(() => useHeldTicketCount(CLUB_A));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(h3.result.current).toBe(4);
    expect(fx.ticketCountCalls).toBe(1);

    // Tab visibility wake re-reads fresh from DB (honoring cashierTicketBookClient law) while coalescing
    // BOTH mounted hooks (h2 & h3) onto 1 single-flight PostgREST head-count instead of 2!
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    fx.ticketCountResponder.mockResolvedValueOnce({ count: 5, error: null });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await flushMicrotasks();
    });
    expect(h2.result.current).toBe(5);
    expect(h3.result.current).toBe(5);
    expect(fx.ticketCountCalls).toBe(2);

    // Different club does not share CLUB_A's count
    fx.ticketCountResponder.mockResolvedValueOnce({ count: 1, error: null });
    const hClubB = renderHook(() => useHeldTicketCount(CLUB_B));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(hClubB.result.current).toBe(1);
    expect(fx.ticketCountCalls).toBe(3);

    // announceTicketsChanged() synchronously bumps generation + clears cache/in-flight,
    // and both mounted CLUB_A hooks coalesce their immediate refresh onto 1 DB call!
    fx.ticketCountResponder.mockResolvedValueOnce({ count: 7, error: null });
    fx.ticketCountResponder.mockResolvedValueOnce({ count: 2, error: null });
    await act(async () => {
      announceTicketsChanged();
      await flushMicrotasks();
    });
    expect(h2.result.current).toBe(7);
    expect(h3.result.current).toBe(7);
    expect(hClubB.result.current).toBe(2);
    // Only +1 call for CLUB_A (coalesced across h2 & h3) and +1 call for CLUB_B!
    expect(fx.ticketCountCalls).toBe(5);

    h2.unmount();
    h3.unmount();
    hClubB.unmount();
  });
});
