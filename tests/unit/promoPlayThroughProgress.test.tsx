import { describe, it, expect, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { afterEach } from 'vitest';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
import {
  parsePromoPlayThrough,
  readMemberPromoPlayThrough,
  readMyPromoPlayThrough,
} from '../../src/services/PromoPlayThroughService';
import { PromoPlayThroughFigure } from '../../src/components/wallet/PromoPlayThroughProgress';
const progress = {
  success: true,
  locked: 50,
  wallet_locked: 50,
  open_grants: 1,
  fee_target: 200,
  fee_progress: 124,
  fee_remaining: 76,
  percent: 62,
  wallet: 80,
  cashable: 30,
  next_expiry_at: null,
};
afterEach(cleanup);
describe('promo play-through progress', () => {
  it('shows the actual fee target, locked principal, profit and percentage', () => {
    render(<PromoPlayThroughFigure summary={parsePromoPlayThrough(progress)} />);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('62');
    expect(screen.getByText('Paid 124.00 Of 200.00 Chips In Fees')).toBeTruthy();
    expect(
      screen.getByText('Pay 76.00 More In Fees To Cash Out Your 50.00 Free Chips')
    ).toBeTruthy();
    // The rule reads 4x; a chip amount never stands where the rule belongs (owner, 2026-12-24).
    expect(screen.getByText('Your Free Chips (4x In Fees)')).toBeTruthy();
    expect(screen.getByText('Withdrawable Balance: 30.00')).toBeTruthy();
  });
  it('prints integrity review holds separately from the promo fee target', () => {
    render(
      <PromoPlayThroughFigure
        summary={parsePromoPlayThrough({
          ...progress,
          integrity_held: 12,
          agent_integrity_held: '7',
        })}
      />
    );
    expect(screen.getByText('12.00 Held For Source Review')).toBeTruthy();
    expect(screen.getByText('7.00 Agent Chips Held For Source Review')).toBeTruthy();
    expect(screen.getByText('Paid 124.00 Of 200.00 Chips In Fees')).toBeTruthy();
  });
  it('shows expired principal awaiting return separately from fee progress', () => {
    render(
      <PromoPlayThroughFigure
        summary={parsePromoPlayThrough({ ...progress, expired_locked: 10 })}
      />
    );
    expect(
      screen.getByText('10.00 Expired Promo Awaiting Return To Its Original Fund')
    ).toBeTruthy();
    expect(screen.getByText('Paid 124.00 Of 200.00 Chips In Fees')).toBeTruthy();
    expect(parsePromoPlayThrough(progress).expired_locked).toBe(0);
    expect(() => parsePromoPlayThrough({ ...progress, expired_locked: null })).toThrow();
  });
  it('refuses a malformed review hold instead of dropping it', () => {
    expect(() => parsePromoPlayThrough({ ...progress, integrity_held: null })).toThrow();
    expect(() => parsePromoPlayThrough({ ...progress, agent_integrity_held: -1 })).toThrow();
  });
  it('accepts numeric database values without rounding money', () => {
    expect(parsePromoPlayThrough({ ...progress, locked: '50.25' }).locked).toBe(50.25);
  });
  it.each([
    null,
    {},
    { ...progress, success: false },
    { ...progress, locked: null },
    { ...progress, cashable: 81 },
    { ...progress, percent: 101 },
    { ...progress, wallet: -1 },
    { ...progress, fee_progress: 201 },
    { ...progress, open_grants: 1.2 },
    { ...progress, next_expiry_at: 'not a date' },
  ])('refuses missing or malformed money: %j', (row) => {
    expect(() => parsePromoPlayThrough(row)).toThrow();
  });
});

it('parses exact wallet custody and optional two-times profit fields without guessing from balance differences', () => {
  expect(parsePromoPlayThrough(progress).wallet_profit_locked).toBe(0);
  expect(
    parsePromoPlayThrough({
      ...progress,
      wallet_locked: 0,
      wallet_profit_locked: '10',
      profit_locked: 10,
      profit_fee_target: 100,
      profit_fee_progress: 50,
      profit_fee_remaining: 50,
      profit_percent: 50,
    }).wallet_locked
  ).toBe(0);
  expect(() => parsePromoPlayThrough({ ...progress, wallet_profit_locked: null })).toThrow();
  expect(() =>
    parsePromoPlayThrough({ ...progress, profit_fee_target: 100, profit_fee_progress: 101 })
  ).toThrow();
});

it('reads authoritative optional agent balances without borrowing the player wallet', () => {
  expect(parsePromoPlayThrough(progress).agent_wallet).toBeNull();
  expect(
    parsePromoPlayThrough({ ...progress, agent_wallet: null, agent_cashable: null }).agent_cashable
  ).toBeNull();
  const summary = parsePromoPlayThrough({
    ...progress,
    wallet_locked: 0,
    agent_locked: 12,
    agent_wallet: '70',
    agent_cashable: '53',
    agent_profit_locked: 5,
  });
  render(<PromoPlayThroughFigure summary={summary} />);
  expect(screen.getByText('Agent Wallet: 70.00')).toBeTruthy();
  expect(screen.getByText('Withdrawable Balance: 53.00')).toBeTruthy();
  expect(screen.queryByText('Withdrawable Balance: 30.00')).toBeNull();
  expect(() =>
    parsePromoPlayThrough({ ...progress, agent_wallet: 70, agent_cashable: 71 })
  ).toThrow();
  expect(() => parsePromoPlayThrough({ ...progress, agent_wallet: 70 })).toThrow();
});
it('hides agent balance duplication after actual P and W restrictions end while keeping source review separate', () => {
  const summary = {
    ...parsePromoPlayThrough(progress),
    wallet_locked: 0,
    locked: 0,
    agent_locked: 0,
    agent_profit_locked: 5,
    agent_wallet: 70,
    agent_cashable: 53,
    agent_integrity_held: 12,
  };
  const view = render(<PromoPlayThroughFigure summary={summary} />);
  expect(screen.getByText('Agent Wallet: 70.00')).toBeTruthy();
  view.rerender(
    <PromoPlayThroughFigure summary={{ ...summary, agent_profit_locked: 0, agent_cashable: 58 }} />
  );
  expect(screen.queryByText(/Agent Wallet:/)).toBeNull();
  expect(screen.queryByText(/Withdrawable Balance/)).toBeNull();
  expect(screen.getByText('12.00 Agent Chips Held For Source Review')).toBeTruthy();
});

it('does not invent wallet principal from an aggregate table/event lock when the wallet field is missing', () => {
  const summary = parsePromoPlayThrough({ ...progress, wallet_locked: undefined });
  expect(summary.wallet_locked).toBe(0);
  render(<PromoPlayThroughFigure summary={summary} />);
  expect(screen.getByRole('progressbar')).toBeTruthy();
  expect(screen.queryByText(/Withdrawable Balance/)).toBeNull();
});

it('reads original-club support eligibility only from its authoritative boolean', () => {
  expect(parsePromoPlayThrough(progress).override_available).toBe(false);
  expect(parsePromoPlayThrough({ ...progress, override_available: true }).override_available).toBe(
    true
  );
  expect(parsePromoPlayThrough({ ...progress, override_available: false }).override_available).toBe(
    false
  );
  expect(() => parsePromoPlayThrough({ ...progress, override_available: 'true' })).toThrow();
  expect(() => parsePromoPlayThrough({ ...progress, override_available: null })).toThrow();
});

it('requires an actual pending review boolean rather than inferring one from schema support', () => {
  const row = { ...progress, integrity_held: 0, agent_integrity_held: 0 };
  expect(parsePromoPlayThrough(row).integrity_available).toBe(true);
  expect(parsePromoPlayThrough(row).integrity_review_available).toBe(false);
  expect(
    parsePromoPlayThrough({ ...row, integrity_review_available: true }).integrity_review_available
  ).toBe(true);
  expect(() => parsePromoPlayThrough({ ...row, integrity_review_available: 1 })).toThrow();
});

it('keeps all explanations behind the tappable question mark and retains only the percentage beside it', () => {
  const view = render(<PromoPlayThroughFigure summary={parsePromoPlayThrough(progress)} />);
  const help = screen.getByLabelText('Promo Play Through Details');
  const details = help.closest('details')!;
  expect(help.textContent).toBe('?');
  expect(details.open).toBe(false);
  expect(
    document
      .getElementById(help.getAttribute('aria-controls')!)
      ?.contains(screen.getByText('Paid 124.00 Of 200.00 Chips In Fees'))
  ).toBe(true);
  expect(
    document
      .getElementById(help.getAttribute('aria-controls')!)
      ?.contains(screen.getByText(/To Cash Them Out, Pay 4x Their Amount/))
  ).toBe(true);
  expect(
    Array.from(view.container.querySelector('section')!.children)
      .filter((el) => el.tagName !== 'DETAILS')
      .map((el) => el.textContent)
      .join('')
  ).toBe('62%');
  fireEvent.click(help);
  expect(details.open).toBe(true);
  fireEvent.click(help);
  expect(details.open).toBe(false);
});

it('marks explicit self and roster progress queries on their individual requests', async () => {
  const club = '4b23ea14-11aa-451a-845d-382c8eaf9c39';
  const member = '49c4f935-e966-42bb-bb02-acecd93b5b06';
  const queries = [progress, { success: true, members: { [member]: progress } }].map((data) => ({
    setHeader: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockResolvedValue({ data, error: null }),
  }));
  for (const query of queries) rpc.mockReturnValueOnce(query);

  expect((await readMyPromoPlayThrough(club)).fee_progress).toBe(124);
  expect((await readMemberPromoPlayThrough(club, [member]))[member].fee_progress).toBe(124);
  expect(rpc.mock.calls).toEqual([
    ['fn_ca_my_promo_play_through', { p_club_id: club }],
    ['fn_ca_members_promo_play_through', { p_club_id: club, p_user_ids: [member] }],
  ]);
  for (const query of queries) {
    expect(query.setHeader).toHaveBeenCalledExactlyOnceWith('x-ca-promo-request', 'explicit');
    expect(query.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  }
});
