import { beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  rank: vi.fn(),
  missions: vi.fn(),
  rakeback: vi.fn(),
  bankroll: vi.fn(),
}));
vi.mock('../../src/services/LeaderboardService', () => ({ default: { getUserRank: mock.rank } }));
vi.mock('../../src/services/DailyChallengeService', () => ({
  default: { getDashboard: mock.missions },
}));
vi.mock('../../src/lib/supabase', () => {
  const q: Record<string, unknown> = {};
  for (const f of ['select', 'eq']) q[f] = () => q;
  q.limit = () => mock.rakeback();
  return { supabase: { from: () => q, rpc: () => mock.bankroll() } };
});
import { readPromoNumbers } from '../../src/hooks/useClubPromoNumbers';

beforeEach(() => {
  mock.rank.mockResolvedValue({ rank: 12, total: 1840, value: 5 });
  mock.missions.mockResolvedValue({
    missions: [
      { tier: 'daily', completed: true, claimed: false },
      { tier: 'daily', completed: false, claimed: false },
      { tier: 'weekly', completed: true, claimed: true },
    ],
  });
  mock.rakeback.mockResolvedValue({
    data: [
      { id: 'a', club_id: 'c', period_end: '2026-12-01', rakeback_earned: 10.5, status: 'pending' },
      { id: 'b', club_id: 'c', period_end: '2099-12-01', rakeback_earned: 2, status: 'pending' },
    ],
    error: null,
  });
  mock.bankroll.mockResolvedValue({
    data: {
      enrolled: true,
      status: 'active',
      wallet_balance: 40,
      on_table: 60.5,
      target_amount: 1000,
    },
    error: null,
  });
});

it('gives each card this player its own figure', async () => {
  expect(await readPromoNumbers('c', 'me')).toEqual({
    leaderboards: 'You Are #12 Of 1,840 By Profit This Week',
    challenges: '1 Of 2 Done Today, 1 Reward To Claim',
    rakeback: '12.5 Chips Earned, Not Paid Yet',
    bankroll_challenge: 'You Have 100.5 Of 1,000',
  });
  expect(mock.rank).toHaveBeenCalledWith('me', 'c', 'profit', 'weekly');
});

it('leaves a figure out when it could not be read or does not apply, and never says zero', async () => {
  mock.rank.mockRejectedValue(new Error('down'));
  mock.missions.mockRejectedValue(new Error('down'));
  mock.rakeback.mockResolvedValue({ data: null, error: { message: 'down' } });
  mock.bankroll.mockResolvedValue({ data: { enrolled: true, status: 'ended' }, error: null });
  expect(await readPromoNumbers('c', 'me')).toEqual({});
  mock.rank.mockResolvedValue(null);
  mock.rakeback.mockResolvedValue({ data: [], error: null });
  mock.missions.mockResolvedValue({ missions: [] });
  expect(await readPromoNumbers('c', 'me')).toEqual({});
});
