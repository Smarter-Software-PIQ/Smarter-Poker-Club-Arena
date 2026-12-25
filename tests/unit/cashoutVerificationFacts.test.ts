import { afterEach, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc, from: vi.fn() } }));
import * as cashout from '../../src/lib/clubMinCashout';

const CLUB = '22222222-2222-4222-8222-222222222222';
const PLAYER = '44444444-4444-4444-8444-444444444444';
afterEach(() => rpc.mockReset());

it('reads deposits, payments and the 10x room, and a missing figure is never a zero', async () => {
  rpc.mockResolvedValueOnce({
    data: { ok: true, net_deposits: 20, cashouts_paid_total: 0, promo_cap_remaining: '430.50' },
    error: null,
  });
  expect(await cashout.fetchPlayerCashoutVerification(CLUB, PLAYER)).toMatchObject({
    netDeposits: 20,
    cashoutsPaidTotal: 0,
    promoCapRemaining: 430.5,
  });
  rpc.mockResolvedValueOnce({ data: { ok: true, promo_cap_remaining: null }, error: null });
  expect(await cashout.fetchPlayerCashoutVerification(CLUB, PLAYER)).toMatchObject({
    netDeposits: null,
    cashoutsPaidTotal: null,
    promoCapRemaining: null,
  });
});
