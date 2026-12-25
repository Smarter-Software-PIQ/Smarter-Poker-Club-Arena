import { render, screen, waitFor } from '@testing-library/react';
import { fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: unknown) =>
      Object.assign(Promise.resolve(rpc(name, args)), {
        abortSignal: () => Promise.resolve(rpc(name, args)),
      }),
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
import PromoWhoDepositsPanel from '../../src/components/promo/PromoWhoDepositsPanel';
import { PromoCashoutLimit } from '../../src/components/wallet/PromoCashoutLimit';
import { readPromoWhoDeposits } from '../../src/services/PromoOperatorAnalyticsService';
import { BANKROLL_CHALLENGE_RULES } from '../../src/config/bankrollChallengeRules';

const LABELS = {
  ...{ freeroll: 'Freeroll', leaderboard: 'Leaderboard', wheel_arcade: 'Wheel / Arcade' },
  ...{ promo_ticket: 'Promo Ticket', club_union_promo: 'Club / Union Promo' },
  agent_promo: 'Agent Promo',
};
const answer = {
  ok: true,
  depositors: { players: 46, given: 3967, fees: 14583 },
  free_players: { players: 260, given: 12098, fees: 1278, never_played: 98 },
  first_promos: [
    { bucket: 'club_union_promo', players: 40, depositors: 10 },
    { bucket: 'nonsense', players: 1, depositors: 1 },
  ],
  shared_browsers: [
    {
      last_seen: '2026-12-25',
      given: 50,
      players: [{ user_id: 'u1', name: 'five', club_id: CLUB }],
    },
  ],
};
beforeEach(() => rpc.mockReset());

describe('who deposits', () => {
  it('shows depositors apart from free players, the promo that brought them and shared browsers', async () => {
    rpc.mockReturnValue({ data: answer, error: null });
    const figures = await readPromoWhoDeposits('club', CLUB, 30);
    if (!figures) throw new Error('not read');
    expect(figures.firstPromos).toHaveLength(1);
    const inspect = vi.fn();
    render(<PromoWhoDepositsPanel figures={figures} labels={LABELS} onInspect={inspect} />);
    expect(screen.getByTestId('promo-who-depositors')).toHaveTextContent('14,583');
    expect(screen.getByTestId('promo-who-free')).toHaveTextContent('98 Never Played A Hand');
    expect(screen.getByTestId('promo-first-club_union_promo')).toHaveTextContent('25% Of Them');
    fireEvent.click(screen.getByRole('button', { name: 'five' }));
    expect(inspect).toHaveBeenCalledWith(CLUB, 'u1');
  });

  it('invents nothing when it is refused or not installed yet', async () => {
    rpc.mockReturnValue({ data: { ok: false, reason: 'not_authorized' }, error: null });
    expect(await readPromoWhoDeposits('club', CLUB, 30)).toBeNull();
    rpc.mockReturnValue({ data: null, error: { message: 'missing' } });
    expect(await readPromoWhoDeposits('club', CLUB, 30)).toBeNull();
  });
});

describe('the limit in the wallet', () => {
  const timeline = (cap: number | null, left: number | null) => ({
    data: {
      ...{ success: true, club_id: CLUB, min_cashout: 50, cooldown_hours: 0, used_24h: 0 },
      ...{
        promo_only_max_cap: cap,
        promo_only_remaining_cap: left,
        promo_cap_lifts_at_deposit: 100,
      },
    },
    error: null,
  });
  it('says what is left and the deposit that ends it', async () => {
    rpc.mockReturnValue(timeline(250, 180));
    render(<PromoCashoutLimit clubId={CLUB} />);
    expect(await screen.findByTestId('promo-cashout-limit')).toHaveTextContent(
      'You Can Cash Out 180.00 More Of Your 250.00 Free Play Limit. It Ends Once You Have Deposited 100.00.'
    );
  });
  it('says nothing to a player it does not hold', async () => {
    rpc.mockReturnValue(timeline(null, null));
    render(<PromoCashoutLimit clubId={CLUB} />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(screen.queryByTestId('promo-cashout-limit')).toBeNull();
  });
});

it('the challenge says how its winnings are cashed out', () => {
  const rule = BANKROLL_CHALLENGE_RULES.find((r) => r.title === 'Cashing Out What You Win');
  expect(rule?.line).toContain('Until You Have Deposited 100 Chips');
  expect(rule?.line).toContain('The Bonus Has No Fees To Pay');
});
