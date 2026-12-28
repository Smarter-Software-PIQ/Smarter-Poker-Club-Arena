/** Every promo cashout refusal says why and is final, so the form never hangs on it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CASHOUT_IDS as ID } from '../helpers/cashoutV2Receipt';

vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock('../../src/core/IdentityDNA', () => ({
  getIdentityDNAStatus: () => ({ loaded: true, authenticated: true, userId: ID.player }),
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => vi.fn()) },
}));
vi.mock('../../src/utils/retryAsync', () => ({ retryAsync: <T>(fn: () => Promise<T>) => fn() }));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: vi.fn(async (id: string) => id),
}));
import { cashoutService, CashoutRefusedError } from '../../src/services/CashoutService';
import { supabase } from '../../src/lib/supabase';

const rpc = vi.mocked(supabase.rpc);
beforeEach(() => rpc.mockReset());

describe('promo cashout refusals', () => {
  it.each([
    [
      '23514',
      'cashier_promo_account_age_min',
      '2027-01-06T18:51:53Z',
      'You Can Request From January 6',
    ],
    ['23514', 'cashier_promo_rake_unpaid', '24.38', 'Pay 24.38 More In Fees On Your Free Chips'],
    ['23514', 'cashier_promo_rake_unpaid', null, 'Pay The Fees On Your Free Chips'],
    ['23514', 'cashier_promo_only_max_cap', '55.00', 'You Can Still Cash Out 55.00 Chips'],
    ['23514', 'cashier_promo_only_max_cap', null, 'Exceeds The 100x Promo Limit'],
    ['42501', 'cashier_promo_only_owner_required', null, 'Need Club Owner Or Admin Approval'],
    ['P0001', 'cashier_promo_payout_not_open', '2027-01-15T06:00:00Z', 'Approved From January 15'],
    ['P0001', 'cashier_promo_payout_not_open', null, 'Approved From The 15th'],
  ])('%s %s (%s) is a definite answer', async (code, hint, details, words) => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code, message: hint, details, hint },
    } as never);
    const error = await cashoutService
      .requestCashout(ID.player, ID.club, 250, undefined, ID.operation, () => true)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CashoutRefusedError);
    expect((error as Error).message).toContain(words);
  });
});
