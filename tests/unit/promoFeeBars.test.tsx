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

  it('names the next quarter in the figures the server sends, and stays silent without them', () => {
    show({ next_unlock_fees: 5.25, next_unlock_chips: 13.87 });
    expect(screen.getByText('5.25 More In Fees Unlocks 13.87 Chips')).toBeTruthy();
    cleanup();
    show();
    expect(screen.queryByText(/More In Fees Unlocks/)).toBeNull();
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

  it('keeps a finished 4x on screen, marked met, while the 2x is owed', () => {
    show({ fee_progress: 222, fee_remaining: 0, percent: 100 });
    expect(screen.getByText('Met')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: '2x Fees On Profit' })).toBeTruthy();
  });
});
