import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
const state = vi.hoisted(() => ({
  summary: {
    locked: 50,
    open_grants: 1,
    fee_target: 200,
    fee_progress: 100,
    fee_remaining: 100,
    percent: 50,
    wallet: 80,
    cashable: 30,
    next_expiry_at: null,
  },
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'player' } }) }));
vi.mock('../../src/hooks/usePromoPlayThrough', () => ({
  usePromoPlayThrough: () => ({
    requested: true,
    summary: state.summary,
    loading: false,
    error: false,
    reload: vi.fn(),
  }),
}));
vi.mock('../../src/hooks/useMemberPromoPlayThrough', () => ({
  useMemberPromoPlayThrough: () => ({
    requested: true,
    members: { player: state.summary },
    reload: vi.fn(),
  }),
}));
import {
  PromoPlayThroughFigure,
  PromoPlayThroughProgress,
} from '../../src/components/wallet/PromoPlayThroughProgress';
import { MemberPromoPlayThrough } from '../../src/components/club/MemberPromoPlayThrough';
const active = { ...state.summary };
afterEach(() => {
  cleanup();
  state.summary = { ...active };
});
it.each(['completed', 'refunded', 'busted'])(
  'shared figure disappears for a %s grant and returns for a new grant',
  (kind) => {
    const view = render(<PromoPlayThroughFigure summary={active} />);
    expect(screen.getByRole('progressbar')).toBeTruthy();
    view.rerender(
      <PromoPlayThroughFigure
        summary={{
          ...active,
          locked: 0,
          open_grants: 0,
          fee_target: 0,
          fee_progress: 0,
          fee_remaining: 0,
          percent: kind === 'completed' ? 100 : 0,
        }}
      />
    );
    expect(view.container.textContent).toBe('');
    view.rerender(<PromoPlayThroughFigure summary={active} />);
    expect(screen.getByRole('progressbar')).toBeTruthy();
  }
);
it('shared figure keeps a genuinely unfinished grant visible below rounded 100 percent', () => {
  render(
    <PromoPlayThroughFigure
      summary={{ ...active, percent: 100, fee_progress: 199.999, fee_remaining: 0.001 }}
    />
  );
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('99.99');
  expect(screen.queryByText('100%')).toBeNull();
});
it('shows an independent source review without a completed promo meter', () => {
  render(
    <PromoPlayThroughFigure
      summary={{
        ...active,
        locked: 50,
        expired_locked: 50,
        fee_target: 0,
        fee_progress: 0,
        fee_remaining: 0,
        percent: 100,
        integrity_held: 12,
      }}
    />
  );
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByText('Promo Chips')).toBeNull();
  expect(screen.getByText('12.00 Held For Source Review')).toBeTruthy();
});
it('hides completed progress and the empty promo card in wallet, cashout and member consumers', () => {
  const content = () => (
    <>
      <div data-testid="wallet">
        <PromoPlayThroughProgress clubId="club" />
      </div>
      <div data-testid="cashout">
        <PromoPlayThroughProgress clubId="club" cashoutRequested />
      </div>
      <MemberPromoPlayThrough clubId="club" userId="player" revision={1} />
    </>
  );
  const view = render(content());
  expect(screen.getAllByRole('progressbar')).toHaveLength(3);
  expect(screen.getAllByLabelText('Promo Play Through Details')).toHaveLength(3);
  state.summary = {
    ...active,
    locked: 0,
    fee_remaining: 0,
    fee_progress: 200,
    percent: 100,
    open_grants: 0,
  };
  view.rerender(content());
  expect(screen.getByTestId('cashout').textContent).toBe('');
  expect(screen.getAllByText('No Current Promo Restrictions.')).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Refresh Promo Progress' })).toHaveLength(2);
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByLabelText('Promo Play Through Details')).toBeNull();
  state.summary = { ...active, locked: 25 };
  view.rerender(content());
  expect(screen.getAllByRole('progressbar')).toHaveLength(3);
  expect(
    screen.getAllByText('Pay 100.00 More In Fees To Cash Out Your 25.00 Free Chips')
  ).toHaveLength(3);
});
it('a refunded unfinished fee still shows the real remaining requirement', () => {
  render(
    <PromoPlayThroughFigure
      summary={{ ...active, fee_progress: 20, fee_remaining: 180, percent: 10 }}
    />
  );
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('10');
  expect(
    screen.getByText('Pay 180.00 More In Fees To Cash Out Your 50.00 Free Chips')
  ).toBeTruthy();
});

it('shows a second balance only for wallet principal or restricted promo profits, never a review-only difference', () => {
  const view = render(
    <PromoPlayThroughFigure summary={{ ...active, wallet_locked: 0, locked: 50 }} />
  );
  expect(screen.queryByText(/Withdrawable Balance/)).toBeNull();
  view.rerender(
    <PromoPlayThroughFigure
      summary={{ ...active, wallet_locked: 0, locked: 0, integrity_held: 20 }}
    />
  );
  expect(screen.queryByText(/Withdrawable Balance/)).toBeNull();
  view.rerender(<PromoPlayThroughFigure summary={{ ...active, wallet_locked: 20 }} />);
  expect(screen.getByText('Withdrawable Balance: 0.00')).toBeTruthy();
  view.rerender(
    <PromoPlayThroughFigure
      summary={{
        ...active,
        locked: 0,
        fee_progress: 200,
        fee_remaining: 0,
        wallet_locked: 0,
        wallet_profit_locked: 10,
        profit_locked: 10,
        profit_fee_target: 100,
        profit_fee_progress: 99.999,
        profit_fee_remaining: 0.001,
      }}
    />
  );
  expect(screen.getByText('Withdrawable Balance: 30.00')).toBeTruthy();
  expect(screen.getByText(/^99.99% · Paid/)).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
  view.rerender(
    <PromoPlayThroughFigure
      summary={{
        ...active,
        locked: 0,
        fee_progress: 200,
        fee_remaining: 0,
        wallet_locked: 0,
        wallet_profit_locked: 0,
        profit_locked: 0,
        profit_fee_target: 100,
        profit_fee_progress: 100,
        profit_fee_remaining: 0,
      }}
    />
  );
  expect(view.container.textContent).toBe('');
});

it('requires actual wallet custody before adding a second balance to an aggregate promo meter', () => {
  render(<PromoPlayThroughFigure summary={active} />);
  expect(screen.getByRole('progressbar')).toBeTruthy();
  expect(screen.queryByText(/Withdrawable Balance/)).toBeNull();
});
it('keeps the cumulative target visible after the last chip is lost', () => {
  render(<PromoPlayThroughFigure summary={{ ...active, locked: 0, open_grants: 0 }} />);
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
  expect(screen.getByText('Pay 100.00 More In Fees To Cash Out')).toBeTruthy();
});
