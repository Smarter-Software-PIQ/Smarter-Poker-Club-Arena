import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
const mock = vi.hoisted(() => ({
  scenario: {} as Record<string, number | null>,
  override: vi.fn(),
  reload: vi.fn(),
  summary: {
    override_available: true,
    winnings_fee_remaining: 0,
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
vi.mock('../../src/services/PromoPlayThroughService', () => ({
  overrideMemberPromoPlayThrough: mock.override,
}));
vi.mock('../../src/hooks/useMemberPromoPlayThrough', () => ({
  useMemberPromoPlayThrough: (_club: string, users: string[], recap: boolean) => ({
    status: recap
      ? {
          ...mock.summary,
          verified: true,
          computed_at: '2026-12-29T19:00:00Z',
          account_created_at: '2026-12-16T19:00:00Z',
          account_age_eligible_at: '2026-12-30T19:00:00Z',
          payout_opens_at: '2027-01-15T06:00:00Z',
          min_cashout: 50,
          promo_received: 60,
          total_fees_remaining:
            mock.summary.fee_remaining + (mock.summary.winnings_fee_remaining ?? 0),
          ...mock.scenario,
        }
      : undefined,

    minCashout: 50,
    requested: true,
    loading: false,
    members: { [users[0]]: mock.summary },
    reload: mock.reload,
  }),
}));
vi.mock('../../src/components/club/MemberIntegrityReview', () => ({
  MemberIntegrityReview: () => <div>Source Review Controls</div>,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
import { MemberPromoPlayThrough } from '../../src/components/club/MemberPromoPlayThrough';
const props = {
  clubId: 'c0000000-0000-0000-0000-000000000001',
  userId: 'a0000000-0000-0000-0000-000000000001',
  revision: 1,
};
const originalSummary = { ...mock.summary };
afterEach(() => {
  mock.scenario = {};
  mock.summary = { ...originalSummary };
  cleanup();
  vi.clearAllMocks();
});
describe('existing owner promo override', () => {
  it('shows no action without current owner/admin authority', () => {
    render(<MemberPromoPlayThrough {...props} />);
    expect(screen.queryByRole('button', { name: 'Unlock Promo With Reason' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Cash Out Recap' })).toBeNull();
  });
  it('requires a reason and submits the exact scoped member once while pending', async () => {
    let resolve!: (result: unknown) => void;
    mock.override.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    render(<MemberPromoPlayThrough {...props} canOverride />);
    const button = screen.getByRole('button', { name: 'Unlock Promo With Reason' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason For Promo Unlock'), {
      target: { value: 'Reviewed Original Promo Grant' },
    });
    fireEvent.click(button);
    expect(mock.override).not.toHaveBeenCalled();
    const confirm = screen.getByRole('button', { name: 'Confirm Promo Override' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mock.override).toHaveBeenCalledTimes(1);
    expect(mock.override).toHaveBeenCalledWith(
      props.clubId,
      props.userId,
      'Reviewed Original Promo Grant'
    );
    resolve({ success: true });
    await waitFor(() => expect(mock.reload).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status').textContent).toContain('Promo Override Recorded');
  });
  it('re-reads an unknown result, clears the reason and does not automatically retry', async () => {
    mock.override.mockRejectedValue(new Error('Request Could Not Be Confirmed'));
    render(<MemberPromoPlayThrough {...props} canOverride />);
    fireEvent.change(screen.getByLabelText('Reason For Promo Unlock'), {
      target: { value: 'Original Reason' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock Promo With Reason' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Promo Override' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Request Could Not Be Confirmed')
    );
    expect(mock.override).toHaveBeenCalledTimes(1);
    expect(mock.reload).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('Reason For Promo Unlock') as HTMLInputElement).value).toBe('');
  });
  it('does not apply an old member response after the record unmounts', async () => {
    let resolve!: (result: unknown) => void;
    mock.override.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const view = render(<MemberPromoPlayThrough {...props} canOverride />);
    fireEvent.change(screen.getByLabelText('Reason For Promo Unlock'), {
      target: { value: 'Reviewed' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock Promo With Reason' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Promo Override' }));
    view.unmount();
    resolve({ success: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(mock.reload).not.toHaveBeenCalled();
  });
  it.each(['success', 'unknown'])(
    'ignores the previous member pending %s override',
    async (outcome) => {
      let finish!: (value?: unknown) => void;
      mock.override
        .mockReturnValueOnce(
          new Promise((resolve, reject) => {
            finish =
              outcome === 'success' ? resolve : () => reject(new Error('Old Unknown Result'));
          })
        )
        .mockResolvedValue({ success: true });
      const view = render(<MemberPromoPlayThrough {...props} canOverride />);
      fireEvent.change(screen.getByLabelText('Reason For Promo Unlock'), {
        target: { value: 'Old Reason' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Unlock Promo With Reason' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Promo Override' }));
      view.rerender(<MemberPromoPlayThrough {...props} userId={props.clubId} canOverride />);
      const input = screen.getByLabelText('Reason For Promo Unlock') as HTMLInputElement;
      expect(input.disabled).toBe(false);
      expect(input.value).toBe('');
      fireEvent.change(input, { target: { value: 'New Member Reason' } });
      await act(async () => {
        finish({ success: true });
      });
      expect(mock.reload).not.toHaveBeenCalled();
      expect(input.value).toBe('New Member Reason');
      expect(screen.queryByRole('status')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Unlock Promo With Reason' }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Promo Override' }));
      await waitFor(() => expect(mock.reload).toHaveBeenCalledTimes(1));
      expect(mock.override).toHaveBeenLastCalledWith(
        props.clubId,
        props.clubId,
        'New Member Reason'
      );
      expect(mock.override).toHaveBeenCalledTimes(2);
    }
  );
});

describe('support authority follows the original grant club', () => {
  it('keeps the source-club support action reachable without inventing a local balance or meter', () => {
    Object.assign(mock.summary, {
      locked: 0,
      open_grants: 0,
      fee_target: 0,
      fee_progress: 0,
      fee_remaining: 0,
      percent: 100,
      wallet: 0,
      cashable: 0,
      override_available: true,
    });
    render(<MemberPromoPlayThrough {...props} canOverride />);
    expect(screen.getByRole('button', { name: 'Unlock Promo With Reason' })).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText(/Withdrawable Balance/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Promo Chips' })).toBeNull();
  });
  it('honors authoritative lack of an overridable original gift even when aggregate promo is visible', () => {
    mock.summary.override_available = false;
    render(<MemberPromoPlayThrough {...props} canOverride />);
    expect(screen.queryByRole('button', { name: 'Unlock Promo With Reason' })).toBeNull();
  });
});

it('hides completed owner cards when review support exists but there is no pending case', () => {
  Object.assign(mock.summary, {
    locked: 0,
    open_grants: 0,
    fee_target: 0,
    fee_progress: 0,
    fee_remaining: 0,
    percent: 100,
    wallet: 0,
    cashable: 0,
    override_available: false,
    integrity_available: true,
    integrity_review_available: false,
  });
  render(<MemberPromoPlayThrough {...props} canOverride />);
  expect(screen.getByText('No Current Promo Restrictions.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Refresh Promo Progress' })).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByText('Source Review Controls')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Unlock Promo With Reason' })).toBeNull();
});

it('keeps a real evidence-only review reachable without a promo percentage', () => {
  Object.assign(mock.summary, {
    locked: 0,
    open_grants: 0,
    fee_target: 0,
    fee_progress: 0,
    fee_remaining: 0,
    percent: 100,
    wallet: 0,
    cashable: 0,
    override_available: false,
    integrity_available: true,
    integrity_review_available: true,
  });
  render(<MemberPromoPlayThrough {...props} canOverride />);
  expect(screen.getByText('Source Review Controls')).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Unlock Promo With Reason' })).toBeNull();
});

describe('owner wallet cashout recap', () => {
  it('shows the current amount and both full fee requirements, with review holds excluded from the projection', () => {
    Object.assign(mock.summary, {
      winnings_fee_target: 100,
      winnings_fee_progress: 95,
      winnings_fee_remaining: 5,
      wallet: 132,
      cashable: 49.99,
      wallet_locked: 50,
      wallet_profit_locked: 22.01,
      profit_locked: 22.01,
      profit_fee_target: 100,
      profit_fee_progress: 95,
      profit_fee_remaining: 5,
      integrity_available: true,
      integrity_held: 10,
    });
    mock.scenario = { available_now: 0, after_all_fees: 122 };
    render(<MemberPromoPlayThrough {...props} showCashoutRecap />);
    expect(screen.getByText('Available Cash Out Balance').nextSibling?.textContent).toBe(
      '0.00 Chips'
    );
    expect(screen.getByText('Cash Out After All Fees Are Paid').nextSibling?.textContent).toBe(
      '122.00 Chips'
    );
    expect(screen.getByText('Minimum Cash Out').nextSibling?.textContent).toBe('50.00 Chips');
    expect(screen.getByText('Withdrawable Balance').nextSibling?.textContent).toBe('49.99 Chips');
    expect(screen.getByText(/100.00 Of 200.00 Chips In Fees/)).toBeTruthy();
    expect(screen.getByText(/95.00 Of 100.00 Chips In Fees/)).toBeTruthy();
  });

  it.each([50, 50.01])('shows %s chips as available once the minimum is met', (cashable) => {
    mock.scenario = { available_now: cashable };
    Object.assign(mock.summary, { wallet: cashable, cashable, locked: 0, fee_remaining: 0 });
    render(<MemberPromoPlayThrough {...props} showCashoutRecap />);
    expect(screen.getByText('Available Cash Out Balance').nextSibling?.textContent).toBe(
      `${cashable.toFixed(2)} Chips`
    );
    expect(screen.queryByText('Cash Out After All Fees Are Paid')).toBeNull();
  });

  it('leaves the after-playthrough amount unavailable when expired principal is awaiting return', () => {
    Object.assign(mock.summary, {
      wallet_locked: 40,
      expired_locked: 10,
      integrity_available: true,
    });
    render(<MemberPromoPlayThrough {...props} showCashoutRecap />);
    expect(screen.getByText('Cash Out After All Fees Are Paid').nextSibling?.textContent).toBe(
      'Unavailable'
    );
  });
});

it('distinguishes received, pending, and fees even after some chips were played', () => {
  Object.assign(mock.summary, {
    locked: 56.5,
    agent_locked: 16.5,
    wallet_locked: 40,
    fee_target: 240,
    fee_progress: 3.5,
    fee_remaining: 236.5,
  });
  render(<MemberPromoPlayThrough {...props} showCashoutRecap />);
  expect(screen.getByText('Pending Promo Chips').nextSibling?.textContent).toBe('56.50');
  expect(screen.getAllByText('236.50 Left')).toHaveLength(2);
  expect(screen.getByText('60.00 Received')).toBeTruthy();
  expect(screen.getByText('Total Fees Left').nextSibling?.textContent).toBe('236.50');
  expect(screen.getByText('Account Age Wait').nextSibling?.textContent).toBe('1 Day');
  expect(screen.getByText('Earliest Promo Payout').nextSibling?.textContent).toBe('17 Days');
});
