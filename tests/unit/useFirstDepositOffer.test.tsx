import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEPOSIT_OFFER_WAIT_MS, useFirstDepositOffer } from '../../src/hooks/useFirstDepositOffer';

const mocks = vi.hoisted(() => ({ ready: vi.fn(), profile: vi.fn(), report: vi.fn() }));
vi.mock('../../src/lib/clubPromoReady', () => ({ readClubPromoReady: mocks.ready }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: mocks.report }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.profile }) }) }) },
}));

const deposit = {
  id: 'c1',
  title: 'First Deposit Bonus',
  state: 'deposit',
  matchPercent: 25,
  contactPhone: '+17085551234',
};
const read = (wanted = true) =>
  renderHook(({ on }) => useFirstDepositOffer('club-a', 'player-a', on), {
    initialProps: { on: wanted },
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.profile.mockResolvedValue({
    data: { player_number: 4821, alias: 'Ace & King' },
    error: null,
  });
});
afterEach(() => vi.useRealTimers());

describe('the first deposit offer', () => {
  it('asks nothing until the player is out of chips', () => {
    expect(read(false).result.current).toEqual({ settled: false, offer: null });
    expect(mocks.ready).not.toHaveBeenCalled();
  });

  it('writes the text to the club number', async () => {
    mocks.ready.mockResolvedValue({ campaigns: [{ ...deposit, state: 'claimed' }, deposit] });
    const { result } = read();
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.offer?.textHref).toMatch(/^sms:\+17085551234\?body=/);
    const body = new URL(result.current.offer!.textHref).searchParams.get('body');
    expect(body).toContain('25% First Deposit Bonus');
    expect(body).toContain('My Poker Alias Is Ace & King');
    expect(body).not.toContain('4821');
  });

  it('has no offer when the club has not published a number', async () => {
    mocks.ready.mockResolvedValue({ campaigns: [{ ...deposit, contactPhone: null }] });
    const { result } = read();
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.offer).toBeNull();
  });

  it('settles without an offer when the read fails, and reports it', async () => {
    mocks.ready.mockRejectedValue(new Error('down'));
    const { result } = read();
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.offer).toBeNull();
    expect(mocks.report).toHaveBeenCalled();
  });

  it('a slow answer never holds the popup and never rewrites it later', async () => {
    vi.useFakeTimers();
    let answer!: (v: unknown) => void;
    mocks.ready.mockReturnValue(new Promise((done) => (answer = done)));
    const { result } = read();
    act(() => void vi.advanceTimersByTime(DEPOSIT_OFFER_WAIT_MS));
    expect(result.current).toEqual({ settled: true, offer: null });
    await act(async () => answer({ campaigns: [deposit] }));
    expect(result.current.offer).toBeNull();
  });
});
