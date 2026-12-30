import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { parsePromoStatus } from '../../src/services/PromoStatusService';
import { PromoStatusPanel } from '../../src/components/wallet/PromoStatusPanel';
import { PromoMessage } from '../../src/components/club/PromoMessage';
import { affectsPromoStatus } from '../../src/hooks/usePromoStatusEvents';
import { promoFacts } from '../../src/utils/promoStatusFacts';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/lib/appBase', () => ({ publicOrigin: () => location.origin }));
vi.mock('../../src/lib/authToken', () => ({
  getFreshAccessToken: async () => '.' + btoa(JSON.stringify({ sub: actor })) + '.',
}));
const actor = '41000000-0000-4000-8000-000000000001',
  member = '42000000-0000-4000-8000-000000000002',
  club = '43000000-0000-4000-8000-000000000003';
const raw = {
  success: true,
  verified: true,
  cashier_available: true,
  computed_at: '2026-12-29T18:00Z',
  locked: 56.5,
  promo_received: 60,
  fee_remaining: 236.5,
  fee_progress: 3.5,
  fee_target: 240,
  total_fees_remaining: 813.34,
  winnings_fee_target: 576.84,
  winnings_fee_progress: 0,
  winnings_fee_remaining: 576.84,
  profit_fee_remaining: 813.34,
  account_created_at: '2026-12-16T18:00Z',
  account_age_eligible_at: '2026-12-30T18:00Z',
  payout_opens_at: '2027-01-15T06:00Z',
  min_cashout: 50,
  available_now: 0,
  wallet: 344.92,
  cashable: 0,
  pending_count: 0,
  fee_credit_30d: 3.5,
  fee_days_30d: 2,
  open_grants: 1,
  percent: 1.45,
  next_expiry_at: null,
  cooldown_next_eligible_at: null,
  fee_times: 4,
  qualifying_fees: 3.5,
  principal_fee_credit: 3.5,
  used_24h: 0,
  ordinary_cashable: 0,
  promo_cleared_due: 0,
};
const status = parsePromoStatus(raw, club, member);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});
it('counts principal once, shows separate clocks and exposes all three progress measures', () => {
  expect(status.verified).toBe(true);
  expect(promoFacts(status)).toMatchObject({
    ageDays: 1,
    payoutDays: 17,
    estimate: 465,
    neededPerDay: 47.85,
  });
  render(<PromoStatusPanel status={status} />);
  expect(screen.getByText('813.34')).toBeTruthy();
  expect(screen.getAllByRole('progressbar').map((b) => b.getAttribute('aria-valuenow'))).toEqual([
    '1.45',
    '0',
    '92',
  ]);
});
it('rejects inconsistent balances, missing dates, extra fee credit and corrupt reads', () => {
  for (const fields of [
    { promo_cleared_due: 1 },
    { total_fees_remaining: 1049.84 },
    { winnings_fee_progress: 1 },
    { account_created_at: null },
    { available_now: 100 },
    { verified: false },
  ]) {
    const s = parsePromoStatus({ ...raw, ...fields }, club, member);
    const view = render(
      <PromoStatusPanel status={s}>
        <button>Action</button>
      </PromoStatusPanel>
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    view.unmount();
  }
  expect(() => parsePromoStatus({ ...raw, computed_at: 'invalid' }, club, member)).toThrow();
  expect(() => parsePromoStatus({ ...raw, fee_times: '' }, club, member)).toThrow();
});
it('accepts real targeted wallet and notice events without mixing clubs or actors', () => {
  expect(affectsPromoStatus({ source: 'promo', userId: member }, club, member, false)).toBe(true);
  expect(affectsPromoStatus({ walletType: 'PLAYER' }, club, member, false)).toBe(false);
  expect(affectsPromoStatus({ walletType: 'PLAYER' }, club, member, true)).toBe(true);
  expect(affectsPromoStatus({ userId: member, clubId: 'other' }, club, member, true)).toBe(false);
  expect(affectsPromoStatus({ userId: 'other', clubId: club }, club, member, true)).toBe(false);
  expect(
    affectsPromoStatus(
      { notification: { type: 'promo_play_through', user_id: member, data: { club_id: club } } },
      club,
      member,
      false
    )
  ).toBe(true);
});
it('only sends reviewed edits, retrying an unknown delivery with the same operation', async () => {
  const payloads: string[] = [];
  const network = vi.fn(async (url: string, opts: RequestInit) => {
    if (url.endsWith('/start-conversation')) {
      expect(JSON.parse(String(opts.body)).otherUserId).toBe(member);
      return Response.json({ success: true, conversationId: club });
    }
    payloads.push(String(opts.body));
    if (payloads.length === 1) throw new Error('Lost Receipt');
    return Response.json({
      success: true,
      msgId: actor,
      requestId: JSON.parse(payloads[0]).requestId,
    });
  });
  vi.stubGlobal('fetch', network);
  render(<PromoMessage actor={actor} name="Player" status={status} />);
  fireEvent.click(screen.getByText('Message Player'));
  const field = screen.getByLabelText('Review Message To Player') as HTMLTextAreaElement;
  expect(field.value).toContain('813.34');
  fireEvent.change(field, { target: { value: 'Reviewed' } });
  expect(network).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Send In Messenger'));
  fireEvent.click(await screen.findByText('Retry Same Message'));
  expect(await screen.findByText('Message Sent In Messenger')).toBeTruthy();
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
  expect(JSON.parse(payloads[0]).content).toBe('Reviewed');
});

it('keeps a refused welcome out of the promo retry path', async () => {
  const network = vi.fn(async (url: string) =>
    url.endsWith('/start-conversation')
      ? Response.json({ success: true, conversationId: club })
      : Response.json({ success: false, code: 'already_welcomed' }, { status: 409 })
  );
  vi.stubGlobal('fetch', network);
  render(<PromoMessage actor={actor} name="Player" status={status} />);
  fireEvent.click(screen.getByText('Message Player'));
  fireEvent.click(screen.getByText('Send In Messenger'));
  expect(await screen.findByText(/already been welcomed/i)).toBeTruthy();
  expect(screen.queryByText(/Retry Same Message|Send In Messenger/)).toBeNull();
  expect(network).toHaveBeenCalledTimes(2);
});
