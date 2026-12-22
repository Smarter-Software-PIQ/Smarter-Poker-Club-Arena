import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi, afterEach } from 'vitest';
import ClubPromotions, { openFreeroll } from '../../src/components/lobby/ClubPromotions';
import { readFileSync } from 'node:fs';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), used: false, verified: false, missing: false }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: mock.rpc,
    from: (table: string) =>
      table === 'tournaments'
        ? {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            in() {
              return this;
            },
            order() {
              return this;
            },
            or() {
              return this;
            },
            data: [],
          }
        : {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: mock.missing ? null : { phone_verified: mock.verified },
                }),
              }),
            }),
          },
  },
}));
vi.mock('../../src/hooks/useVipMenuOffer', () => ({
  useVipMenuOffer: () => ({ offer: { state: 'intro' }, localVip: false }),
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));
vi.mock('../../src/services/DiamondWheelService', () => ({
  default: {
    getStateV2: async () => ({ available: true }),
    welcomeState: async () => ({ ok: true, enabled: true, available: true, used: mock.used }),
    dailyBonusState: async () => ({ ticket_count: 0 }),
  },
}));
afterEach(cleanup);
it('claims only the server selection and rechecks used rewards', async () => {
  mock.rpc
    .mockResolvedValueOnce({ data: { offered: true, claim: 'reward' } })
    .mockResolvedValueOnce({ data: { paid: true } })
    .mockResolvedValue({ data: { offered: true } });
  const invite = vi.fn();
  render(
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="me"
        triviaHref="/trivia"
        onInvite={invite}
        tracked
        onTournament={vi.fn()}
      />
    </MemoryRouter>
  );

  expect(await screen.findByText('Free Diamond Spin')).toBeTruthy();
  expect(screen.getByText('Get 500 Diamonds')).toBeTruthy();
  expect(screen.getByText(/First Month.*25 Chips/)).toBeTruthy();
  expect(screen.getByText('Daily Bonus')).toBeTruthy();
  expect(screen.getByText('Daily Challenges')).toBeTruthy();
  expect(screen.getByText(/25 To 1K Bankroll Challenge/)).toBeTruthy();
  expect(screen.getByText('Bad Beat Jackpot')).toBeTruthy();
  expect(screen.getByText('Weekly Rakeback')).toBeTruthy();
  expect(screen.getByText('Achievements & Badges')).toBeTruthy();
  expect(screen.getByText('Leaderboards')).toBeTruthy();
  fireEvent.click(screen.getByText('Refer A Friend'));
  expect(invite).toHaveBeenCalledOnce();
  mock.used = true;
  mock.verified = true;
  fireEvent.click(screen.getByText('Claim 10 Chips'));
  expect(await screen.findByText('10 Chips Added To Your Club Wallet')).toBeTruthy();
  expect(mock.rpc).toHaveBeenNthCalledWith(2, 'fn_ca_promo_referral', {
    p_club_id: 'club',
    p_attribution_id: 'reward',
  });
  await screen.findByText(/Earn 10 Chips/);
  expect(screen.queryByText('Free Diamond Spin')).toBeNull();
  expect(screen.queryByText('Get 500 Diamonds')).toBeNull();
  expect(screen.queryByText('Claim 10 Chips')).toBeNull();
});
it('only lists open public freerolls with zero fee', () => {
  const t = {
    name: 'Free',
    id: 'x',
    status: 'REGISTERING',
    buy_in_amount: 0,
    buy_in_fee: 0,
    current_players: 1,
    max_players: 2,
  };
  expect(openFreeroll(t)).toBe(true);
  for (const change of [
    { buy_in_fee: 1 },
    { buy_in_amount: 1 },
    { status: 'FINISHED' },
    { is_private: true },
    { current_players: 2 },
  ])
    expect(openFreeroll({ ...t, ...change })).toBe(false);
});
it('binds the payout to a fresh Midway attribution and independent identity receipts', () => {
  const sql = readFileSync(
    'supabase/migrations/20261221135926_midway_verified_club_referral_bonus.sql',
    'utf8'
  );
  for (const rule of [
    'public.fn_caller_session_is_live() IS NOT TRUE',
    'uc.union_id=v_union',
    'a.inviter_id=v_actor',
    'a.fresh_signup',
    'p.phone_verified AND (p.email_verified',
    'referee_id uuid PRIMARY KEY',
    'device_hash text PRIMARY KEY',
    'phone_hash text NOT NULL UNIQUE',
    "fn_promo_disburse('union',v_union,'player',v_actor,10",
    'fade0000-0000-0000-0000-000000000001',
    'u.created_at >= c.launched_at',
  ])
    expect(sql).toContain(rule);
});
it('does not promise a phone reward when the account profile is missing', async () => {
  mock.missing = true;
  mock.verified = false;
  mock.rpc.mockResolvedValue({ data: { offered: false } });
  render(
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="missing"
        triviaHref={null}
        onInvite={vi.fn()}
        tracked
        onTournament={vi.fn()}
      />
    </MemoryRouter>
  );

  expect(await screen.findByText('Retry Unavailable Offers')).toBeTruthy();
  expect(screen.queryByText('Get 500 Diamonds')).toBeNull();
  expect(screen.queryByText(/Earn 10 Chips/)).toBeNull();
  mock.missing = false;
});
