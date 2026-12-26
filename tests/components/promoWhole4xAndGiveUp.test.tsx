/** The wallet names the whole 4x, and giving up a promo says what goes and what stays. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), reload: vi.fn(), summary: {} as unknown }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'u' } }) }));
vi.mock('../../src/hooks/usePromoPlayThrough', () => ({
  usePromoPlayThrough: () => ({
    summary: mocks.summary,
    requested: true,
    loading: false,
    error: null,
    reload: mocks.reload,
  }),
}));
import { PromoPlayThroughProgress } from '../../src/components/wallet/PromoPlayThroughProgress';
import { PromoPlayThroughFigure } from '../../src/components/wallet/PromoPlayThroughProgress';
import { parsePromoPlayThrough } from '../../src/services/PromoPlayThroughService';

const CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const answer = {
  success: true,
  locked: 75,
  wallet_locked: 75,
  profit_locked: 10,
  open_grants: 1,
  fee_target: 400,
  fee_progress: 130,
  fee_remaining: 270,
  percent: 32,
  wallet: 130,
  cashable: 45,
  next_expiry_at: null,
};
const show = () =>
  render(
    <MemoryRouter>
      <PromoPlayThroughProgress clubId={CLUB} autoRefresh />
    </MemoryRouter>
  );

beforeEach(() => {
  mocks.summary = parsePromoPlayThrough(answer);
  mocks.rpc.mockReset();
  mocks.reload.mockReset();
});
afterEach(cleanup);

describe('free chips that go back unless he plays', () => {
  it('names the day and the chips, and says nothing when there are none', () => {
    mocks.summary = parsePromoPlayThrough({
      ...answer,
      unplayed_back_at: '2027-01-02T22:28:38.44+00:00',
      unplayed_back_chips: 25,
    });
    show();
    expect(
      screen.getByText('Play One Hand Or Event Before January 2, Or 25.00 Free Chips Go Back.')
    ).toBeInTheDocument();
    cleanup();
    mocks.summary = parsePromoPlayThrough(answer);
    show();
    expect(screen.queryByText(/Free Chips Go Back\./)).toBeNull();
  });
});

describe('the whole 4x and Give Up Promo', () => {
  it('names one figure: all the fees left, for all the free chips', () => {
    render(
      <MemoryRouter>
        <PromoPlayThroughFigure summary={parsePromoPlayThrough(answer)} inlineDetails />
      </MemoryRouter>
    );
    expect(
      screen.getByText('Pay 270.00 More In Fees To Cash Out Your 75.00 Free Chips')
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Your Next|So Far|Quarter|Step/);
  });

  it('shows it on the wallet without opening the help', () => {
    show();
    expect(screen.getByTestId('promo-cash-out-line')).toHaveTextContent(
      'Pay 270.00 More In Fees To Cash Out Your 75.00 Free Chips'
    );
  });

  it('says what goes and what stays before anything is sent, and can be backed out of', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Give Up Promo' }));
    expect(screen.getByRole('group', { name: 'Give Up Promo' })).toHaveTextContent(
      '75.00 Free Chips And 10.00 Winnings From Them Go Back And The Fees Are Forgotten. ' +
        'The 45.00 Chips You Can Cash Out Now Stay Yours. This Cannot Be Undone.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Keep My Promo' }));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('gives up once confirmed and reads the wallet again', async () => {
    mocks.rpc.mockResolvedValue({ data: { success: true }, error: null });
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Give Up Promo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Give Up Promo' }));
    await waitFor(() => expect(mocks.reload).toHaveBeenCalled());
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('fn_ca_give_up_promo', { p_club_id: CLUB });
  });

  it('shows the refusal in plain words and changes nothing', async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        hint: 'promo_in_play',
        message: 'Leave Your Games First. Some Promo Chips Are Still In Play.',
      },
    });
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Give Up Promo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Give Up Promo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Leave Your Games First');
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it('offers nothing to give up when every chip can be cashed out', () => {
    mocks.summary = parsePromoPlayThrough({
      ...answer,
      locked: 0,
      wallet_locked: 0,
      profit_locked: 0,
    });
    show();
    expect(screen.queryByRole('button', { name: 'Give Up Promo' })).toBeNull();
  });
});
