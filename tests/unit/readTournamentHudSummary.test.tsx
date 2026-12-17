import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.fn();
const fromMock = vi.fn();
const standingsMock = vi.fn();

const busListeners = new Map<string, Set<(ev: { type: string; payload: unknown }) => void>>();

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: vi.fn((type: string, cb: (ev: { type: string; payload: unknown }) => void) => {
      let set = busListeners.get(type);
      if (!set) {
        set = new Set();
        busListeners.set(type, set);
      }
      set.add(cb);
      return () => set?.delete(cb);
    }),
    emit: vi.fn((type: string, payload: unknown) => {
      const set = busListeners.get(type);
      if (!set) return;
      for (const cb of set) cb({ type, payload });
    }),
    hasChannel: vi.fn(() => false),
    getOrCreateChannel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    })),
    removeRegisteredChannel: vi.fn(),
    registerChannelFactory: vi.fn(),
    removeChannelFactory: vi.fn(),
    unregisterChannelFactory: vi.fn(),
  },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    get rpc() {
      return rpcMock;
    },
    from: (...args: unknown[]) => fromMock(...args),
    channel: vi.fn(() => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    })),
    removeChannel: vi.fn(),
    auth: {
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
  },
}));

vi.mock('../../src/services/readTournamentStandings', () => ({
  readTournamentStandings: (...args: unknown[]) => standingsMock(...args),
  STANDINGS_TTL_CACHE_MS: 2_500,
  hasWarmTournamentStandingsCache: () => false,
  pickBreakEntryStandingsJitterMs: () => 0,
}));

vi.mock('../../src/services/MysteryBountyService', () => ({
  MysteryBountyService: {
    getInventory: vi.fn(async () => null),
  },
}));

vi.mock('../../src/services/SoundService', () => ({
  soundService: {
    isEnabled: vi.fn(() => false),
    playTurnAlert: vi.fn(),
    playTimerWarning: vi.fn(),
  },
  haptic: {
    light: vi.fn(),
    medium: vi.fn(),
  },
}));

import { masterBus } from '../../src/core/MasterBus';
import {
  readTournamentHudSummary,
  hasWarmTournamentHudSummaryCache,
  invalidateTournamentHudSummaryCache,
  __resetTournamentHudSummaryForTests,
} from '../../src/services/readTournamentHudSummary';
import { TournamentBreakScreen } from '../../src/components/table/TournamentBreakScreen';

const SAMPLE_SUMMARY = {
  active_count: 14,
  total_count: 42,
  avg_stack: 31_450,
  largest_stack: 92_000,
  smallest_stack: 4_100,
  add_ons_taken: 7,
  hero_is_entrant: true,
  hero_added_on: true,
  hero: {
    user_id: 'hero-1',
    username: 'HeroAce',
    chips: 48_000,
    rank: 3,
    rebuys: 1,
    current_bounty: 250,
    bounties_collected: 2,
    bounty_winnings: 175.5,
  },
  top_players: [
    { user_id: 'p-1', username: 'Leader1', chips: 92_000, rank: 1 },
    { user_id: 'p-2', username: 'Leader2', chips: 61_000, rank: 2 },
    { user_id: 'hero-1', username: 'HeroAce', chips: 48_000, rank: 3 },
  ],
};

function mockTournamentRow() {
  const chain = () => ({
    select: () => chain(),
    eq: () => chain(),
    abortSignal: () => chain(),
    maybeSingle: async () => ({
      data: {
        current_level: 3,
        blind_level_state: { index: 3, small_blind: 200, big_blind: 400, ante: 40 },
        blind_structure: [],
        prize_pool: 10_000,
        guaranteed_prize: 10_000,
        bounty_pool: 0,
        total_rake: 0,
        prize_pool_finalized: true,
        current_players: 14,
        max_players: 42,
      },
      error: null,
    }),
  });
  fromMock.mockImplementation(() => chain());
}

describe('Item #13b: readTournamentHudSummary RPC service & BreakScreen consumer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T20:20:00.000Z'));
    rpcMock.mockReset();
    fromMock.mockReset();
    standingsMock.mockReset();
    __resetTournamentHudSummaryForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('fetches validated summary, coalesces in-flight superset reads, serves TTL cache, and invalidates on AUTH_STATE_CHANGED', async () => {
    let resolveRpc!: (val: { data: unknown; error: null }) => void;
    rpcMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRpc = resolve;
        })
    );

    const pTop5 = readTournamentHudSummary('t-13b', { topN: 5 });
    const pTop0 = readTournamentHudSummary('t-13b', { topN: 0 });
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith('fn_tournament_hud_summary', {
      p_tournament_id: 't-13b',
      p_top_n: 5,
    });

    resolveRpc({ data: SAMPLE_SUMMARY, error: null });
    const [r5, r0] = await Promise.all([pTop5, pTop0]);

    expect(r5.aborted).toBe(false);
    expect(r5.fallback).toBe(false);
    expect(r5.data?.active_count).toBe(14);
    expect(r5.data?.top_players).toHaveLength(3);
    expect(r0.data?.top_players).toHaveLength(0);
    expect(r0.data?.hero?.rank).toBe(3);

    expect(hasWarmTournamentHudSummaryCache('t-13b', 5)).toBe(true);
    expect(hasWarmTournamentHudSummaryCache('t-13b', 0)).toBe(true);

    // TTL cache hit skips RPC
    const cached = await readTournamentHudSummary('t-13b', { topN: 2, maxAgeMs: 2_500 });
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(cached.data?.top_players).toHaveLength(2);

    // AUTH_STATE_CHANGED clears cached hero stats so accounts cannot bleed
    masterBus.emit('AUTH_STATE_CHANGED', { userId: 'hero-2', isAuthenticated: true });
    expect(hasWarmTournamentHudSummaryCache('t-13b', 0)).toBe(false);

    // Explicit invalidation also drops cache
    rpcMock.mockResolvedValueOnce({ data: SAMPLE_SUMMARY, error: null });
    await readTournamentHudSummary('t-13b', { topN: 0 });
    invalidateTournamentHudSummaryCache('t-13b');
    expect(hasWarmTournamentHudSummaryCache('t-13b', 0)).toBe(false);
  });

  it('opens 5-minute circuit breaker on PGRST202/42883 and recovers after cooldown', async () => {
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: {
        code: 'PGRST202',
        message: 'Could not find the function public.fn_tournament_hud_summary',
      },
    });

    const first = await readTournamentHudSummary('t-missing', { topN: 0 });
    expect(first).toEqual({ data: null, fallback: true, aborted: false });
    expect(rpcMock).toHaveBeenCalledTimes(1);

    // Subsequent call within 5 min skips PostgREST completely (no 404 spam)
    const second = await readTournamentHudSummary('t-other', { topN: 5 });
    expect(second).toEqual({ data: null, fallback: true, aborted: false });
    expect(rpcMock).toHaveBeenCalledTimes(1);

    // After 5 min + 1s, breaker closes and retries cleanly
    vi.advanceTimersByTime(5 * 60_000 + 1_000);
    rpcMock.mockResolvedValueOnce({ data: SAMPLE_SUMMARY, error: null });
    const third = await readTournamentHudSummary('t-other', { topN: 0 });
    expect(third.fallback).toBe(false);
    expect(third.data?.active_count).toBe(14);
    expect(rpcMock).toHaveBeenCalledTimes(2);
  });

  it('applies per-tournament transient cooldown without tripping the 5-min global breaker', async () => {
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: { code: '57014', message: 'statement timeout' },
    });
    const t1 = await readTournamentHudSummary('t-timeout', { topN: 0 });
    expect(t1).toEqual({ data: null, fallback: true, aborted: false });

    // A different tournament is NOT blocked by t-timeout's transient cooldown
    rpcMock.mockResolvedValueOnce({ data: SAMPLE_SUMMARY, error: null });
    const t2 = await readTournamentHudSummary('t-healthy', { topN: 0 });
    expect(t2.fallback).toBe(false);
    expect(t2.data?.active_count).toBe(14);

    // Malformed / null unauthorized payload also falls back safely
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    const unauth = await readTournamentHudSummary('t-unauth', { topN: 0 });
    expect(unauth).toEqual({ data: null, fallback: true, aborted: false });
  });

  it('honors pre-aborted and in-flight AbortSignal without triggering fallback', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const resPre = await readTournamentHudSummary('t-abort', {
      topN: 0,
      signal: preAborted.signal,
    });
    expect(resPre).toEqual({ data: null, fallback: false, aborted: true });
    expect(rpcMock).not.toHaveBeenCalled();

    const inFlightAbort = new AbortController();
    rpcMock.mockImplementationOnce(() => new Promise(() => {}));
    const pending = readTournamentHudSummary('t-abort-2', {
      topN: 0,
      signal: inFlightAbort.signal,
    });
    inFlightAbort.abort();
    const resMid = await pending;
    expect(resMid).toEqual({ data: null, fallback: false, aborted: true });
  });

  it('TournamentBreakScreen uses the #13b RPC fast path without calling readTournamentStandings, and falls back on PGRST202', async () => {
    vi.useRealTimers();
    mockTournamentRow();
    rpcMock.mockResolvedValueOnce({ data: SAMPLE_SUMMARY, error: null });
    standingsMock.mockResolvedValue({ data: [], error: null });

    const { unmount } = render(
      <TournamentBreakScreen
        isVisible={true}
        isActive={true}
        tournamentId="t-break-rpc"
        tournamentName="Sunday Major"
        heroUserId="hero-1"
        phase="counting_down"
        breakTimeRemaining={180}
        breakEndsAtMs={Date.now() + 180_000}
        addOnNotice={{ cost: 100, chips: 20_000, asset: 'chips' }}
        onAddOn={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Add-On Confirmed/i)).toBeTruthy();
    });
    expect(rpcMock).toHaveBeenCalledWith('fn_tournament_hud_summary', {
      p_tournament_id: 't-break-rpc',
      p_top_n: 5,
    });
    expect(standingsMock).not.toHaveBeenCalled();
    const statValues = Array.from(document.querySelectorAll('.break-screen__stat-value')).map(
      (el) => el.textContent?.trim()
    );
    expect(statValues).toContain('14');
    expect(screen.getByText(/Your Rank: #3 Of 14/i)).toBeTruthy();
    expect(screen.getByText('31,450')).toBeTruthy();
    expect(screen.getByText('Leader1')).toBeTruthy();
    unmount();

    // Fallback when RPC is missing (PGRST202): readTournamentStandings handles it cleanly
    __resetTournamentHudSummaryForTests();
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function' },
    });
    standingsMock.mockResolvedValueOnce({
      data: [
        {
          id: 'r1',
          user_id: 'hero-1',
          username: 'HeroAce',
          chips: 25_000,
          status: 'playing',
          add_on: false,
        },
        {
          id: 'r2',
          user_id: 'opp-2',
          username: 'Rival',
          chips: 15_000,
          status: 'playing',
          add_on: false,
        },
      ],
      error: null,
    });

    await act(async () => {
      render(
        <TournamentBreakScreen
          isVisible={true}
          isActive={true}
          tournamentId="t-break-fallback"
          tournamentName="Sunday Major"
          heroUserId="hero-1"
          phase="counting_down"
          breakTimeRemaining={180}
          breakEndsAtMs={Date.now() + 180_000}
        />
      );
    });

    await waitFor(() => {
      expect(standingsMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText('20,000')).toBeTruthy();
    });
  });
});
