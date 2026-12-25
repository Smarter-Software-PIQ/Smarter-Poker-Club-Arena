import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyChallengeDashboard } from '../../src/services/DailyChallengeService';

const mock = vi.hoisted(() => ({
  account: 'account-a',
  auth: vi.fn(),
  dashboard: vi.fn(),
  rewards: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: Object.assign(
    (select: (state: { user: { id: string } }) => unknown) =>
      select({ user: { id: mock.account } }),
    { getState: () => ({ user: { id: mock.account } }) }
  ),
}));
vi.mock('../../src/lib/supabase', () => ({ getAuthUser: mock.auth, supabase: {} }));
vi.mock('../../src/services/DailyChallengeService', async (original) => {
  const service = await original<typeof import('../../src/services/DailyChallengeService')>();
  return {
    ...service,
    dailyChallengeService: { ...service.dailyChallengeService, getDashboard: mock.dashboard },
  };
});
vi.mock('../../src/components/member-rewards/memberRewards', async (original) => ({
  ...(await original<typeof import('../../src/components/member-rewards/memberRewards')>()),
  rewardsRpc: mock.rewards,
}));
vi.mock('../../src/lib/analytics', () => ({ capture: vi.fn() }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/DailyMissionTelemetryService', () => ({
  dailyMissionReasonCode: () => 'test',
  recordDailyMissionOperation: vi.fn(),
}));
vi.mock('../../src/components/auth/AuthGuard', () => ({
  AuthGuard: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mock.toast }));
vi.mock('../../src/contexts/ClubWorkspaceContext', () => ({
  useClubWorkspace: () => ({ routeClubId: 'kings-club' }),
}));
vi.mock('../../src/components/challenges/dashboard/useDailyMissionRealtimeCatchUp', () => ({
  useDailyMissionRealtimeCatchUp: () => ({ realtimeState: 'live' }),
}));
vi.mock('../../src/components/challenges/dashboard/MissionAlertsPanel', () => ({
  MissionAlertsPanel: () => null,
}));
vi.mock('../../src/components/lobby/ArenaWorkspaceHeader', () => ({
  default: ({ title, id }: { title: string; id: string }) => <h1 id={id}>{title}</h1>,
}));

// Keep the actual route, legacy RewardGateway, loader and page. In particular,
// src/components/challenges/dashboard/useMissionCycleRoute.ts and
// src/components/challenges/dashboard/MissionCycleRail.tsx must survive the
// src/pages/DailyChallengesPage.tsx loading branch, not just a hook-only render.
import DailyChallengesRoute from '../../src/components/challenges/DailyChallengesRoute';

function receipt(diamondBalance = 111): DailyChallengeDashboard {
  return {
    missions: [],
    periodKeys: { daily: new Date().toISOString().slice(0, 10), weekly: 'week', monthly: 'month' },
    stats: {
      totalCompleted: 0,
      totalClaimed: 0,
      currentStreak: 0,
      totalDiamondsEarned: 0,
      milestoneStart: 0,
      nextMilestone: 7,
      milestoneReward: 25,
      milestoneProgressPercent: 0,
      daysToMilestone: 7,
    },
    streak: {
      streak: 0,
      freezesAvailable: 0,
      usedFreeze: false,
      frozenDate: null,
      lastFrozenDate: null,
      honoredFrozenDates: 0,
      consumedFreeze: false,
      consumedFrozenDate: null,
      nextFreezeIn: null,
    },
    diamondBalance,
    vault: { count: 0, diamonds: 0, items: [], pageSize: 100, hasMore: false },
    revision: 1,
    syncedAt: new Date().toISOString(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function LocationReadout() {
  const location = useLocation();
  return (
    <output aria-label="Current Route">
      {location.pathname}
      {location.search}
      {location.hash}
    </output>
  );
}

function App({ cycle = 'daily' }: { cycle?: string }) {
  return (
    <MemoryRouter initialEntries={[`/challenges/${cycle}?from=record&club=kings-club#ledger`]}>
      <button type="button">Another Control</button>
      <LocationReadout />
      <Routes>
        <Route path="/challenges/:cycle?" element={<DailyChallengesRoute />} />
      </Routes>
    </MemoryRouter>
  );
}

async function nextPaint() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

beforeAll(async () => {
  // Resolve the actual lazy page before the initial DOM query starts. The
  // transitions below control dashboard/reward promises; a cold CI module
  // transform must finish as fixture setup before those interactions begin.
  await import('../../src/pages/DailyChallengesPage');
});

beforeEach(() => {
  vi.clearAllMocks();
  mock.account = 'account-a';
  mock.auth.mockImplementation(async () => ({ data: { user: { id: mock.account } }, error: null }));
  mock.dashboard.mockReset().mockResolvedValue(receipt());
  mock.rewards.mockReset().mockResolvedValue({ program: 'legacy' });
});
afterEach(cleanup);

describe('challenge cycle focus through the real reward route', () => {
  it('keeps Arrow, End and Home working after the destination loads and when returning through Daily rewards', async () => {
    const weekly = deferred<DailyChallengeDashboard>();
    const daily = deferred<DailyChallengeDashboard>();
    const dailyGate = deferred<{ program: 'legacy' }>();
    mock.dashboard
      .mockResolvedValueOnce(receipt())
      .mockReturnValueOnce(weekly.promise)
      .mockReturnValueOnce(daily.promise);
    mock.rewards
      .mockResolvedValueOnce({ program: 'legacy' })
      .mockReturnValueOnce(dailyGate.promise);
    const user = userEvent.setup();
    render(<App />);
    (await screen.findByRole('tab', { name: /^Daily/ })).focus();
    await user.keyboard('{ArrowRight}');
    await screen.findByRole('region', { name: 'Loading Weekly Challenges' });
    expect(screen.queryByRole('tab')).toBeNull();
    // The old one-frame focus callback has already run before the new tab exists.
    await nextPaint();
    await act(async () => weekly.resolve(receipt()));
    const weeklyTab = await screen.findByRole('tab', { name: /^Weekly/ });
    expect(weeklyTab).toHaveFocus();
    expect(weeklyTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Current Route')).toHaveTextContent(
      '/challenges/weekly?from=record&club=kings-club#ledger'
    );

    await user.keyboard('{End}');
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Monthly/ })).toHaveFocus());
    expect(screen.getByRole('tab', { name: /^Monthly/ })).toHaveAttribute('aria-selected', 'true');
    expect(mock.dashboard).toHaveBeenCalledTimes(2);

    await user.keyboard('{Home}');
    await screen.findByText(/Checking Your Rewards/);
    expect(screen.queryByRole('tab')).toBeNull();
    expect(mock.dashboard).toHaveBeenCalledTimes(2);
    await nextPaint();
    await act(async () => dailyGate.resolve({ program: 'legacy' }));
    await screen.findByRole('region', { name: 'Loading Daily Challenges' });
    await nextPaint();
    await act(async () => daily.resolve(receipt()));
    expect(await screen.findByRole('tab', { name: /^Daily/ })).toHaveFocus();
    expect(screen.getByLabelText('Current Route')).toHaveTextContent(
      '/challenges/daily?from=record&club=kings-club#ledger'
    );
    expect(mock.rewards.mock.calls).toEqual([
      ['account-a', 'missions', 'sync'],
      ['account-a', 'missions', 'sync'],
    ]);
  });

  it('does not carry a pending focus request into a different account', async () => {
    const outgoing = deferred<DailyChallengeDashboard>();
    mock.dashboard
      .mockResolvedValueOnce(receipt())
      .mockReturnValueOnce(outgoing.promise)
      .mockResolvedValueOnce(receipt(222));
    const user = userEvent.setup();
    const view = render(<App />);
    (await screen.findByRole('tab', { name: /^Daily/ })).focus();
    await user.keyboard('{ArrowRight}');
    await screen.findByRole('region', { name: 'Loading Weekly Challenges' });
    await nextPaint();
    screen.getByRole('button', { name: 'Another Control' }).focus();
    mock.account = 'account-b';
    view.rerender(<App />);
    await screen.findByRole('tab', { name: /^Weekly/ });
    expect(mock.dashboard).toHaveBeenLastCalledWith('account-b');
    expect(screen.getByRole('button', { name: 'Another Control' })).toHaveFocus();
    await act(async () => outgoing.resolve(receipt(999)));
    expect(screen.queryByText('999')).toBeNull();
    expect(screen.getByRole('button', { name: 'Another Control' })).toHaveFocus();
  });

  it('does not manufacture tab focus when a bookmarked cycle finishes loading', async () => {
    const dashboard = deferred<DailyChallengeDashboard>();
    mock.dashboard.mockReturnValueOnce(dashboard.promise);
    render(<App cycle="weekly" />);
    screen.getByRole('button', { name: 'Another Control' }).focus();
    await screen.findByRole('region', { name: 'Loading Weekly Challenges' });
    await act(async () => dashboard.resolve(receipt()));
    await screen.findByRole('tab', { name: /^Weekly/ });
    expect(screen.getByRole('button', { name: 'Another Control' })).toHaveFocus();
    expect(mock.rewards).not.toHaveBeenCalled();
  });

  it('keeps the control the player chose while the new cycle was loading', async () => {
    const weekly = deferred<DailyChallengeDashboard>();
    mock.dashboard.mockResolvedValueOnce(receipt()).mockReturnValueOnce(weekly.promise);
    const user = userEvent.setup();
    render(<App />);
    (await screen.findByRole('tab', { name: /^Daily/ })).focus();
    await user.keyboard('{ArrowRight}');
    await screen.findByRole('region', { name: 'Loading Weekly Challenges' });
    await nextPaint();
    screen.getByRole('button', { name: 'Another Control' }).focus();
    await act(async () => weekly.resolve(receipt()));
    await screen.findByRole('tab', { name: /^Weekly/ });
    expect(screen.getByRole('button', { name: 'Another Control' })).toHaveFocus();
  });
});
