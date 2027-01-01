import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import {
  LEADERBOARD_CACHE_PREFIX,
  leaderboardCacheKey,
  setCachedLeaderboardEntries,
} from '../../src/utils/leaderboardCache';

const h = vi.hoisted(() => ({
  user: { id: 'leaderboard-player' },
  getMemberships: vi.fn(),
  getClubLeaderboard: vi.fn(),
  tournamentStats: vi.fn(),
  exportCSV: vi.fn(),
  report: vi.fn(),
  refresh: async () => {},
  getUserRank: vi.fn(),
  getLeaderboardRewardSetup: vi.fn(),
  getUnionBoards: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: h.user, isHydrating: false }),
}));

vi.mock('../../src/services/ClubsService', () => ({
  getUserMemberships: h.getMemberships,
}));

vi.mock('../../src/lib/export', () => ({ exportToCSV: h.exportCSV }));
vi.mock('../../src/services/LeaderboardService', () => ({
  LeaderboardService: {
    getClubLeaderboard: h.getClubLeaderboard,
    getGlobalLeaderboard: vi.fn().mockResolvedValue([]),
    getClubTournamentStats: h.tournamentStats,
    getUserRank: h.getUserRank,
    getGlobalUserRank: h.getUserRank,
    getOwnWeekTotals: vi.fn().mockResolvedValue({ today: '2026-09-28', snapshots: [], live: [] }),
    getPeriodWindow: vi.fn().mockResolvedValue({ start_date: '2026-09-28' }),
    getLeaderboardSettlementStatus: vi.fn().mockResolvedValue({ program: null }),
    getManageableRewardContexts: vi.fn().mockResolvedValue([]),
    getLeaderboardRewardSetup: h.getLeaderboardRewardSetup,
    getUnionBoards: h.getUnionBoards,
    getPrizeStandings: vi.fn().mockResolvedValue(null),
    getLastWinners: vi.fn().mockResolvedValue(null),
    getRewardProgramHistory: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ error: h.toastError, success: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { subscribeDebounced: vi.fn(() => vi.fn()) },
}));

vi.mock('../../src/hooks/useVisibilityRefresh', () => ({
  useVisibilityRefresh: (refresh: () => Promise<void>) => {
    h.refresh = refresh;
    return { isRefreshing: false };
  },
}));

vi.mock('../../src/components/console/SpadeConsole', () => ({
  SpadeConsole: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

vi.mock('../../src/components/avatars/PlayerAvatar', () => ({
  PlayerAvatar: () => <span>Player Avatar</span>,
}));

vi.mock('../../src/components/leaderboard/LeaderboardPrizeWizard', () => ({
  LeaderboardPrizeWizard: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="leaderboard-prize-wizard" /> : null,
}));

vi.mock('../../src/components/leaderboard/LeaderboardSettlementCard', () => ({
  LeaderboardSettlementCard: () => null,
}));

vi.mock('../../src/utils/errorReporter', () => ({ reportError: h.report }));
import LeaderboardPage from '../../src/pages/LeaderboardPage';

function renderPage(path = '/leaderboard') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <CurrentSearch />
      <Routes>
        <Route path="/leaderboard" element={<LeaderboardPage />} />
      </Routes>
    </MemoryRouter>
  );
}

function CurrentSearch() {
  const location = useLocation();
  return <output data-testid="current-search">{location.search}</output>;
}

const memberships = [
  {
    club_id: 'club-one',
    role: 'player',
    club: { id: 'club-one', name: 'The Club', slug: 'the-club', club_id: '100001' },
  },
];

const cacheKey = leaderboardCacheKey(
  { kind: 'club', clubId: 'club-one', userId: 'leaderboard-player' },
  'profit',
  'weekly',
  0
);

function boardRow(username: string, value: number) {
  return {
    rank: 1,
    userId: 'leaderboard-player',
    username,
    value,
    metric: 'profit' as const,
    change: 0,
  };
}

describe('Leaderboard Page Recovery States', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    h.user.id = 'leaderboard-player';
    h.getMemberships.mockReset().mockResolvedValue(memberships);
    h.getClubLeaderboard.mockReset().mockResolvedValue([boardRow('Live Player', 100)]);
    h.getUserRank.mockReset().mockResolvedValue({ rank: 6, total: 20, value: 100 });
    h.getLeaderboardRewardSetup.mockReset().mockResolvedValue(null);
    h.toastError.mockReset();
    h.exportCSV.mockReset();
    h.tournamentStats.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('lists the union board for a member club player and points them to its prizes', async () => {
    h.getMemberships.mockResolvedValue([
      { ...memberships[0], club: { ...memberships[0].club, union_id: 'union-one' } },
    ]);
    h.getUnionBoards
      .mockReset()
      .mockResolvedValue([
        { id: 'union-one', name: 'The Union', slug: 'the-union', club_id: 55555 },
      ]);
    h.getLeaderboardRewardSetup.mockImplementation(async (id: string) =>
      id === 'union-one'
        ? {
            club_id: 'union-one',
            club_name: 'The Union',
            rewards_enabled: true,
            setup_complete: true,
            payout_metric: 'hands_played',
            weekly_prizes: [
              { rank: 1, amount: 250 },
              { rank: 2, amount: 150 },
              { rank: 3, amount: 100 },
            ],
            monthly_prizes: [],
            weekly_effective_from: '2999-01-06',
          }
        : null
    );
    renderPage('/leaderboard?club=the-club');
    const card = await screen.findByLabelText('Union Prizes');
    expect(card.textContent).toContain('500 Chips A Week, Ranked By Hands Played');
    expect(card.textContent).toContain('Starts Saturday, Jan 5 At 6:00 PM.');
    fireEvent.click(screen.getByRole('button', { name: 'View Union Leaderboard' }));
    await waitFor(() =>
      expect(screen.getByTestId('current-search').textContent).toBe('?club=the-union')
    );
    await screen.findByText('Union Rankings');
    // A plan that has not started yet promises nothing for this round.
    expect(screen.queryByLabelText('Prize Pool Breakdown')).toBeNull();
    expect(screen.queryByLabelText('Union Prizes')).toBeNull();
  });

  it('gives a club of its own the same boards a union has, and a member club none of its own', async () => {
    const { unmount } = renderPage('/leaderboard?club=the-club');
    const boards = await screen.findByLabelText('More Club Boards');
    expect(boards.textContent).toContain('Tournament Points');
    expect(boards.textContent).toContain('New Players');
    // Weekly Play is for the people who set the prizes.
    expect(boards.textContent).not.toContain('Weekly Play');
    unmount();
    h.getMemberships.mockResolvedValue([
      { ...memberships[0], club: { ...memberships[0].club, union_id: 'union-one' } },
    ]);
    h.getUnionBoards
      .mockReset()
      .mockResolvedValue([
        { id: 'union-one', name: 'The Union', slug: 'the-union', club_id: 55555 },
      ]);
    renderPage('/leaderboard?club=the-club');
    await screen.findByText('Club Rankings');
    await waitFor(() => expect(h.getUnionBoards).toHaveBeenCalled());
    expect(screen.queryByLabelText(/More .* Boards/)).toBeNull();
  });

  it('never points the union board to itself for a player who is also on its roster', async () => {
    h.getMemberships.mockResolvedValue([
      {
        club_id: 'union-one',
        role: 'player',
        club: {
          id: 'union-one',
          name: 'The Union',
          slug: 'the-union',
          club_id: '55555',
          union_id: 'union-one',
          is_union: true,
        },
      },
    ]);
    h.getLeaderboardRewardSetup.mockResolvedValue({
      club_id: 'union-one',
      club_name: 'The Union',
      rewards_enabled: true,
      setup_complete: true,
      payout_metric: 'hands_played',
      weekly_prizes: [{ rank: 1, amount: 250 }],
      monthly_prizes: [],
      weekly_effective_from: '2999-01-06',
    });
    renderPage('/leaderboard?club=the-union');
    await screen.findByText('Union Rankings');
    await screen.findByLabelText('Leaderboard Prize Program');
    expect(screen.queryByLabelText('Union Prizes')).toBeNull();
  });

  it('keeps a slow search intact through background refresh, then resumes when cleared', async () => {
    let finish!: (rows: unknown[]) => void;
    const pending = new Promise<unknown[]>((resolve) => {
      finish = resolve;
    });
    const row = { ...boardRow('First', 100), totalRanked: 2 };
    h.getClubLeaderboard.mockImplementation(async (_club, _metric, _period, _limit, offset) =>
      offset ? pending : [row]
    );
    renderPage();
    await screen.findByRole('button', { name: 'Export CSV' });
    const search = screen.getByLabelText('Search Players');
    fireEvent.change(search, { target: { value: '#2' } });
    await screen.findByText('Searching All Players...');
    const calls = h.getClubLeaderboard.mock.calls.length;
    await act(async () => {
      await h.refresh();
    });
    expect(h.getClubLeaderboard).toHaveBeenCalledTimes(calls);
    await act(async () => finish([{ ...row, rank: 2, userId: 'second' }]));
    await screen.findByText('1 Of 2');
    fireEvent.change(search, { target: { value: '' } });
    await act(async () => {
      await h.refresh();
    });
    expect(h.getClubLeaderboard).toHaveBeenCalledTimes(calls + 1);
  });

  it('leaving tournaments while a page arrives is cancellation, not a load failure', async () => {
    let finish!: (rows: unknown[]) => void;
    h.tournamentStats.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const page = renderPage('/leaderboard?tab=tournaments');
    await waitFor(() => expect(h.tournamentStats).toHaveBeenCalled());
    vi.useFakeTimers();
    h.report.mockClear();
    page.unmount();
    await act(async () => {
      finish([]);
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(h.report).not.toHaveBeenCalledWith(
      expect.anything(),
      'LeaderboardPage.Failed_to_load_tournament_stats'
    );
  });

  it('exports and searches beyond the first ranking page without requesting each keystroke', async () => {
    const field = Array.from({ length: 51 }, (_, index) => ({
      ...boardRow(index === 50 ? 'River Ace' : 'Player ' + index, 100 - index),
      userId: String(index),
      rank: index + 1,
      totalRanked: 51,
    }));
    h.getClubLeaderboard.mockImplementation(async (_club, _metric, _period, limit, offset) =>
      field.slice(offset, offset + limit)
    );
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(h.exportCSV.mock.calls[0]?.[0]).toEqual(field));
    const search = screen.getByLabelText('Search Players');
    fireEvent.change(search, { target: { value: '#51' } });
    expect(await screen.findByText('1 Of 51')).toBeInTheDocument();
    const calls = h.getClubLeaderboard.mock.calls.length;
    fireEvent.change(search, { target: { value: 'River Ace' } });
    expect(screen.getByText('1 Of 51')).toBeInTheDocument();
    expect(h.getClubLeaderboard).toHaveBeenCalledTimes(calls);
  });

  it('searches tournament pages beyond the first batch and explicitly reports no match', async () => {
    const field = Array.from({ length: 501 }, (_, i) => ({
      userId: String(i),
      username: 'Player ' + i,
      tournamentsPlayed: 1,
      wins: 0,
      finalTables: 0,
      itmFinishes: 0,
      totalPrizes: 0,
      roi: 0,
      biggestWin: 0,
    }));
    h.tournamentStats.mockImplementation(async (_club, limit, offset) =>
      field.slice(offset, offset + limit)
    );
    renderPage('/leaderboard?tab=tournaments');
    const search = await screen.findByLabelText('Search Players');
    fireEvent.change(search, { target: { value: '#501' } });
    expect(await screen.findByText('1 Of 501')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'Absent' } });
    expect(await screen.findByText('No Players Match Your Search.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(h.exportCSV.mock.calls[0][0][500]).toMatchObject({ rank: 501, userId: '500' });
  });

  it('Shows Unknown Movement Without A False Direction Or Hot Streak', async () => {
    h.getClubLeaderboard.mockResolvedValueOnce([
      { ...boardRow('Unknown Baseline Player', 100), change: null },
    ]);
    renderPage();
    expect(await screen.findByText('Unknown Baseline Player')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Rank Movement Unknown').length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Up \d/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Down \d/)).not.toBeInTheDocument();
  });

  it('Shows No Movement Badge For An Authoritative Zero', async () => {
    h.getClubLeaderboard.mockResolvedValueOnce([
      { ...boardRow('Known Baseline Player', 100), change: 0 },
    ]);
    renderPage();
    expect(await screen.findByText('Known Baseline Player')).toBeInTheDocument();
    expect(screen.queryByLabelText('Rank Movement Unknown')).not.toBeInTheDocument();
  });

  it('shows A Retryable Membership Error Instead Of A False Empty Club State', async () => {
    h.getMemberships.mockRejectedValueOnce(new Error('Network Unavailable'));
    renderPage();

    expect(await screen.findByText('Your Club List Could Not Be Loaded.')).toBeInTheDocument();
    expect(
      screen.queryByText('Join A Club To See Leaderboard Rankings, Or Switch To Global.')
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry Club List' }));

    await waitFor(() =>
      expect(screen.getByText('The Club', { selector: '.lb-club-readout' })).toBeInTheDocument()
    );
    expect(screen.queryByText('Your Club List Could Not Be Loaded.')).not.toBeInTheDocument();
  });

  it('Keeps Membership Recovery Pending Beyond Five Seconds Until The Read Resolves', async () => {
    vi.useFakeTimers();
    let resolveMemberships!: (value: typeof memberships) => void;
    h.getMemberships.mockReturnValueOnce(
      new Promise<typeof memberships>((resolve) => {
        resolveMemberships = resolve;
      })
    );
    renderPage();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });

    expect(screen.queryByText('Your Club List Could Not Be Loaded.')).not.toBeInTheDocument();

    await act(async () => {
      resolveMemberships(memberships);
    });

    expect(screen.getByText('The Club', { selector: '.lb-club-readout' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry Club List' })).not.toBeInTheDocument();
  });

  it('Keeps The Viewer Identity And Withholds Progress Until A Personal Rank Arrives', async () => {
    const original = h.user;
    const viewer = { ...original, username: 'screen', alias: 'PlayerAlias', vip_status: 'vip' };
    h.user = viewer;
    try {
      h.getClubLeaderboard.mockResolvedValueOnce([{ ...boardRow('Leader', 150), userId: 'other' }]);
      let finish!: (value: { rank: number; total: number; value: number }) => void;
      h.getUserRank.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      );
      renderPage();
      await waitFor(() => expect(h.getUserRank).toHaveBeenCalled());
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      expect(screen.queryByText('Find A Table')).not.toBeInTheDocument();
      await act(async () => finish({ rank: 101, total: 200, value: 50 }));
      expect(await screen.findByText('Of 200')).toBeInTheDocument();
      expect(screen.getByText('You (PlayerAlias)')).toBeInTheDocument();
      expect(screen.getByText('VIP Member')).toBeInTheDocument();
      expect(screen.getByRole('progressbar')).toBeInTheDocument();
    } finally {
      h.user = original;
    }
  });

  it('Reports A Personal-Rank Failure And Clears It After Retry', async () => {
    h.getUserRank
      .mockRejectedValueOnce(new Error('Rank Read Unavailable'))
      .mockResolvedValueOnce({ rank: 6, total: 20, value: 100 });
    renderPage();

    expect(await screen.findByText('Your Position Could Not Be Loaded.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry Position' }));

    await waitFor(() => expect(screen.getByText('Of 20')).toBeInTheDocument());
    expect(screen.queryByText('Your Position Could Not Be Loaded.')).not.toBeInTheDocument();
  });

  it('Disables Position Retry While The Rank-Only Request Is In Flight', async () => {
    let resolveRank!: (value: { rank: number; total: number; value: number }) => void;
    h.getUserRank.mockRejectedValueOnce(new Error('Rank Read Unavailable')).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRank = resolve;
      })
    );
    renderPage();

    const retryButton = await screen.findByRole('button', { name: 'Retry Position' });
    fireEvent.click(retryButton);

    await waitFor(() => expect(retryButton).toBeDisabled());
    expect(h.getUserRank).toHaveBeenCalledTimes(2);
    fireEvent.click(retryButton);
    expect(h.getUserRank).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveRank({ rank: 6, total: 20, value: 100 });
    });

    await waitFor(() => expect(screen.getByText('Of 20')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Retry Position' })).not.toBeInTheDocument();
  });

  it('Keeps A Cold Board Empty Until The Live Read Resolves Then Caches It', async () => {
    let resolveBoard!: (rows: ReturnType<typeof boardRow>[]) => void;
    h.getClubLeaderboard.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveBoard = resolve;
      })
    );
    renderPage();

    await waitFor(() => expect(h.getClubLeaderboard).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Live Player')).not.toBeInTheDocument();
    expect(screen.queryByText('Cached Player')).not.toBeInTheDocument();

    await act(async () => {
      resolveBoard([boardRow('Live Player', 100)]);
    });

    expect(await screen.findByText('Live Player')).toBeInTheDocument();
    expect(sessionStorage.getItem(LEADERBOARD_CACHE_PREFIX + cacheKey)).not.toBeNull();
  });

  it('Withholds Cached Identities Until The Live Eligibility Read', async () => {
    const cached = boardRow('Cached Player', 75);
    setCachedLeaderboardEntries(cacheKey, [cached]);
    let resolveBoard!: (rows: ReturnType<typeof boardRow>[]) => void;
    h.getClubLeaderboard.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveBoard = resolve;
      })
    );
    renderPage();

    expect(screen.queryByText('Cached Player')).not.toBeInTheDocument();
    await waitFor(() => expect(h.getClubLeaderboard).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Live Player')).not.toBeInTheDocument();

    await act(async () => {
      resolveBoard([boardRow('Live Player', 100)]);
    });

    expect(await screen.findByText('Live Player')).toBeInTheDocument();
    expect(screen.queryByText('Cached Player')).not.toBeInTheDocument();
  });

  it('Evicts An Expired Board And Never Paints Its Stale Rows', async () => {
    const now = 1_790_000_000_000;
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now);
    setCachedLeaderboardEntries(cacheKey, [boardRow('Expired Player', 50)]);
    dateNow.mockReturnValue(now + 5 * 60 * 1000 + 1);
    let resolveBoard!: (rows: ReturnType<typeof boardRow>[]) => void;
    h.getClubLeaderboard.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveBoard = resolve;
      })
    );
    renderPage();

    await waitFor(() => expect(h.getClubLeaderboard).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Expired Player')).not.toBeInTheDocument();
    expect(sessionStorage.getItem(LEADERBOARD_CACHE_PREFIX + cacheKey)).toBeNull();

    await act(async () => {
      resolveBoard([boardRow('Live Player', 100)]);
    });
    expect(await screen.findByText('Live Player')).toBeInTheDocument();
    dateNow.mockRestore();
  });

  it('Shows The Empty State After A Successful Read With No Rankings', async () => {
    h.getClubLeaderboard.mockResolvedValueOnce([]);
    renderPage();

    expect(await screen.findByText('No Rankings Yet For This Period.')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading Rankings...' })).not.toBeInTheDocument();
    expect(screen.queryByText('Rankings Could Not Be Loaded.')).not.toBeInTheDocument();
  });

  it('Reports A Ranking Read Failure And Recovers After Retry', async () => {
    h.getClubLeaderboard.mockRejectedValue(new Error('Read Unavailable'));
    renderPage();

    expect(
      await screen.findByText('Rankings Could Not Be Loaded.', {}, { timeout: 5000 })
    ).toBeInTheDocument();
    h.getClubLeaderboard.mockReset().mockResolvedValue([boardRow('Recovered Player', 120)]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry Rankings' }));

    expect(await screen.findByText('Recovered Player')).toBeInTheDocument();
    expect(screen.queryByText('Rankings Could Not Be Loaded.')).not.toBeInTheDocument();
  });

  it('Resets The Period Offset When A Different Period Is Selected', async () => {
    renderPage();
    expect(await screen.findByText('Live Player')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Previous Period' }));
    await waitFor(() =>
      expect(h.getClubLeaderboard).toHaveBeenLastCalledWith(
        'club-one',
        'profit',
        'weekly',
        50,
        0,
        -1,
        true
      )
    );

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() =>
      expect(h.getClubLeaderboard).toHaveBeenLastCalledWith(
        'club-one',
        'profit',
        'daily',
        50,
        0,
        0,
        true
      )
    );
  });

  it('Discards An Older Period Response After The Selected Period Changes', async () => {
    renderPage();
    expect(await screen.findByText('Live Player')).toBeInTheDocument();

    let resolveOldPeriod!: (rows: ReturnType<typeof boardRow>[]) => void;
    h.getClubLeaderboard.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOldPeriod = resolve;
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Previous Period' }));
    await waitFor(() =>
      expect(h.getClubLeaderboard).toHaveBeenLastCalledWith(
        'club-one',
        'profit',
        'weekly',
        50,
        0,
        -1,
        true
      )
    );

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() =>
      expect(h.getClubLeaderboard).toHaveBeenLastCalledWith(
        'club-one',
        'profit',
        'daily',
        50,
        0,
        0,
        true
      )
    );
    expect(await screen.findByText('Live Player')).toBeInTheDocument();

    await act(async () => {
      resolveOldPeriod([boardRow('Stale Weekly Player', 40)]);
    });

    expect(screen.queryByText('Stale Weekly Player')).not.toBeInTheDocument();
    expect(screen.getByText('Live Player')).toBeInTheDocument();
  });

  it('Does Not Cache A Ranking Response That Resolves After Unmount', async () => {
    let resolveBoard!: (rows: ReturnType<typeof boardRow>[]) => void;
    h.getClubLeaderboard.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveBoard = resolve;
      })
    );
    const page = renderPage();

    await waitFor(() => expect(h.getClubLeaderboard).toHaveBeenCalledTimes(1));
    page.unmount();

    await act(async () => {
      resolveBoard([boardRow('Unmounted Player', 80)]);
    });

    expect(sessionStorage.getItem(LEADERBOARD_CACHE_PREFIX + cacheKey)).toBeNull();
  });

  it('Withholds Both Account Caches And Rejects The Previous Account Read', async () => {
    const otherAccountKey = leaderboardCacheKey(
      { kind: 'club', clubId: 'club-one', userId: 'leaderboard-player-two' },
      'profit',
      'weekly',
      0
    );
    setCachedLeaderboardEntries(cacheKey, [boardRow('First Account Cache', 100)]);
    setCachedLeaderboardEntries(otherAccountKey, [boardRow('Second Account Cache', 200)]);

    let resolveFirstAccount!: (rows: ReturnType<typeof boardRow>[]) => void;
    h.getClubLeaderboard.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirstAccount = resolve;
      })
    );
    const firstAccountPage = renderPage();
    expect(screen.queryByText('First Account Cache')).not.toBeInTheDocument();
    await waitFor(() => expect(h.getClubLeaderboard).toHaveBeenCalledTimes(1));

    h.user.id = 'leaderboard-player-two';
    firstAccountPage.unmount();
    let resolveSecondAccount!: (rows: ReturnType<typeof boardRow>[]) => void;
    h.getClubLeaderboard.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSecondAccount = resolve;
      })
    );
    renderPage();

    await waitFor(() => expect(h.getClubLeaderboard).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Second Account Cache')).not.toBeInTheDocument();
    expect(screen.queryByText('First Account Cache')).not.toBeInTheDocument();

    await act(async () => {
      resolveFirstAccount([boardRow('Stale First Account Player', 10)]);
    });

    expect(screen.queryByText('Stale First Account Player')).not.toBeInTheDocument();
    expect(screen.queryByText('Second Account Cache')).not.toBeInTheDocument();

    await act(async () => {
      resolveSecondAccount([boardRow('Second Account Live Player', 220)]);
    });

    expect(await screen.findByText('Second Account Live Player')).toBeInTheDocument();
    expect(screen.queryByText('Second Account Cache')).not.toBeInTheDocument();
  });

  it('Clears An Unavailable Club Deep Link Instead Of Loading That Club', async () => {
    renderPage('/leaderboard?club=not-a-member-club');

    expect(
      await screen.findByText('The Club', { selector: '.lb-club-readout' })
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('current-search')).toHaveTextContent(''));
    expect(h.toastError).toHaveBeenCalledWith(
      'That Club Leaderboard Is Not Available To You. Showing Your Clubs Instead.'
    );
    expect(h.getClubLeaderboard).toHaveBeenCalledWith(
      'club-one',
      'profit',
      'weekly',
      50,
      0,
      0,
      true
    );
    expect(h.getClubLeaderboard).not.toHaveBeenCalledWith(
      'not-a-member-club',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
  });

  it('Keeps Prize Setup Hidden For A Member Even When They Follow An Owner Deep Link', async () => {
    h.getLeaderboardRewardSetup.mockResolvedValueOnce({
      club_id: 'club-one',
      club_name: 'The Club',
      can_manage: false,
      setup_complete: false,
      funding_label: 'Club Promo Wallet',
      funding_owner_type: 'club',
      program_version: 0,
    });
    renderPage('/leaderboard?club=the-club&setup=prizes');

    await waitFor(() => expect(h.getLeaderboardRewardSetup).toHaveBeenCalledWith('club-one'));
    expect(screen.queryByRole('button', { name: 'Set Up Prizes' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('leaderboard-prize-wizard')).not.toBeInTheDocument();
  });

  it('Opens Prize Setup For A Club Owner Authorized By The Server', async () => {
    h.getLeaderboardRewardSetup.mockResolvedValueOnce({
      club_id: 'club-one',
      club_name: 'The Club',
      can_manage: true,
      setup_complete: false,
      funding_label: 'Club Promo Wallet',
      funding_owner_type: 'club',
      program_version: 0,
    });
    renderPage();

    const setupButtons = await screen.findAllByRole('button', { name: 'Set Up Prizes' });
    expect(setupButtons).toHaveLength(2);
    fireEvent.click(setupButtons[0]);
    expect(await screen.findByTestId('leaderboard-prize-wizard')).toBeInTheDocument();
  });
});
