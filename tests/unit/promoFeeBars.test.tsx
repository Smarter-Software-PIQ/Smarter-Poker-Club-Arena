import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
import { PromoFeeBars } from '../../src/components/wallet/PromoPlayThroughProgress';
import { parsePromoPlayThrough } from '../../src/services/PromoPlayThroughService';

const raw = {
  success: true,
  locked: 43.87,
  wallet_locked: 43.87,
  wallet_profit_locked: 366.65,
  profit_locked: 366.65,
  profit_fee_target: 955.3,
  profit_fee_progress: 61.2,
  profit_fee_remaining: 894.1,
  profit_percent: 6.4,
  open_grants: 1,
  fee_target: 222,
  fee_progress: 61.2,
  fee_remaining: 160.8,
  percent: 27.5,
  wallet: 472.52,
  cashable: 62,
  next_expiry_at: null,
};
const show = (over = {}) =>
  render(
    <MemoryRouter>
      <PromoFeeBars summary={parsePromoPlayThrough({ ...raw, ...over })} />
    </MemoryRouter>
  );
afterEach(cleanup);

describe('the two promo fee bars', () => {
  it('shows paid, target and chips left for 4x and 2x, and names the rules as 4x and 2x', () => {
    const { container } = show();
    const four = screen.getByRole('progressbar', { name: '4x Fees On Promo Chips' });
    const two = screen.getByRole('progressbar', { name: '2x Fees On Profit' });
    expect(four).toHaveAttribute('aria-valuenow', '27.56');
    expect(two).toHaveAttribute('aria-valuenow', '6.4');
    const text = container.textContent ?? '';
    for (const words of [
      'Paid 61.20 Of 222.00',
      '160.80 Chips Left',
      'Paid 61.20 Of 955.30',
      '894.10 Chips Left',
    ])
      expect(text).toContain(words);
    expect(text).not.toMatch(/\b[42]\.00/);
  });

  it('shows the whole 4x and never a part of it, whatever the server sends', () => {
    show({ next_unlock_fees: 5.25, next_unlock_chips: 13.87 });
    expect(document.body.textContent).not.toMatch(/5\.25|13\.87/);
  });

  // 25 free chips and 100 won: 4x is 100 and 2x is 200, in fields of their own.
  const split = {
    locked: 25,
    wallet_locked: 25,
    profit_locked: 100,
    wallet_profit_locked: 100,
    fee_target: 100,
    fee_progress: 40,
    fee_remaining: 60,
    profit_fee_target: 300,
    profit_fee_progress: 40,
    profit_fee_remaining: 260,
    winnings_fee_target: 200,
    winnings_fee_progress: 0,
    winnings_fee_remaining: 200,
  };
  const closed = {
    locked: 0,
    wallet_locked: 0,
    fee_target: 0,
    fee_progress: 0,
    fee_remaining: 0,
    profit_fee_progress: 150,
    profit_fee_remaining: 150,
    winnings_fee_progress: 50,
    winnings_fee_remaining: 150,
  };
  it('the 2x bar is the 2x alone: Of 200 for 100 won, before and after the 4x is paid', () => {
    show(split);
    const two = () => screen.getByRole('progressbar', { name: '2x Fees On Profit' });
    expect(two()).toHaveAttribute('aria-valuenow', '0');
    expect(document.body.textContent).toContain('Paid 0.00 Of 200.00');
    expect(document.body.textContent).toContain(
      'After Your Free Chips, 200.00 Chips In Fees Left To Cash Out Your Winnings'
    );
    expect(document.body.textContent).not.toMatch(/300|260/);
    cleanup();
    show({ ...split, ...closed });
    expect(two()).toHaveAttribute('aria-valuenow', '25');
    expect(document.body.textContent).toContain('Paid 50.00 Of 200.00');
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
  });

  it.each([undefined, null, -1, 'x'])('reads a 2x figure of %s as not sent', (bad) => {
    show({ ...split, winnings_fee_remaining: bad });
    expect(document.body.textContent).toContain('Paid 40.00 Of 300.00');
  });

  it('has no 2x bar without locked profit', () => {
    show({ wallet_profit_locked: 0, profit_locked: 0 });
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    expect(screen.queryByText('2x Fees On Profit')).toBeNull();
  });

  it('never reads 100% while a fraction is still owed', () => {
    show({ fee_progress: 221.999, fee_remaining: 0.01 });
    expect(screen.getByRole('progressbar', { name: '4x Fees On Promo Chips' })).toHaveAttribute(
      'aria-valuenow',
      '99.99'
    );
  });

  it('marks a paid 4x met until the database closes it, then shows only the 2x', () => {
    show({ fee_progress: 222, fee_remaining: 0, percent: 100 });
    expect(screen.getByText('Met')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: '2x Fees On Profit' })).toBeTruthy();
    cleanup();
    show({ locked: 0, wallet_locked: 0, fee_target: 0, fee_progress: 0, fee_remaining: 0 });
    expect(screen.queryByRole('progressbar', { name: '4x Fees On Promo Chips' })).toBeNull();
    expect(screen.getByRole('progressbar', { name: '2x Fees On Profit' })).toBeTruthy();
  });
});
