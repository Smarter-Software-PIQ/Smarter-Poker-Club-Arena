/**
 * A PLAYER WHO CANNOT ENTER IS HEARD (2026-12-24).
 *
 * The Sign Up card opened with Confirm off the screen. The player closed it,
 * opened it again and got in; no error was raised, so nobody knew. The real
 * card is driven here.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ report: vi.fn(), balance: vi.fn() }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: mocks.report }));
vi.mock('../src/services/WalletService', () => ({
  WalletService: { readPlayerBalance: mocks.balance },
}));
vi.mock('../src/lib/supabase', () => ({ supabase: { from: vi.fn() } }));

import { signUpDialog, SignUpHost } from '../src/components/tournament/signUpDialog';
import { _resetEntryCardWatchForTests } from '../src/lib/entryCardWatch';
import { CHIP_UNIT_CENTS } from '../server/src/tournament/tournamentUnit';

let see: ((ratio: number) => void) | null = null;
class FakeObserver {
  constructor(callback: IntersectionObserverCallback) {
    see = (ratio) =>
      callback(
        [{ isIntersecting: ratio > 0, intersectionRatio: ratio } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver
      );
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

const codes = () =>
  mocks.report.mock.calls.map((call) => call[2]?.code).filter((code) => /^ENTRY_/.test(code));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function open(over: { tournamentId?: string; userId?: string } = {}) {
  act(() => {
    void signUpDialog({
      name: 'Midday Free Buy',
      buyInAmount: 10,
      buyInFee: 1,
      unitCents: CHIP_UNIT_CENTS,
      tournamentId: 'event-1',
      userId: 'player-1',
      clubId: 'club-1',
      isLateRegistration: true,
      ...over,
    });
  });
  await wait(0);
  screen.getByRole('dialog');
}
async function leave(how: 'Cancel Sign Up' | 'Confirm' | 'Escape' = 'Cancel Sign Up') {
  if (how === 'Escape')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  else fireEvent.click(screen.getByRole('button', { name: how }));
  await wait(0);
  expect(screen.queryByRole('dialog')).toBeNull();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  mocks.report.mockReset();
  mocks.balance.mockReset().mockResolvedValue({ balance: 500, source: 'rpc' });
  _resetEntryCardWatchForTests();
  render(<SignUpHost />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the same player closes and reopens the same card', () => {
  it.each(['Cancel Sign Up', 'Escape'] as const)('is reported after %s, once', async (how) => {
    await open();
    await wait(2_000);
    await leave(how);
    await wait(4_000);
    await open();
    expect(codes()).toEqual(['ENTRY_CARD_REOPENED']);
    const context = mocks.report.mock.calls.find((c) => c[2]?.code)![2];
    expect(context).toEqual({
      code: 'ENTRY_CARD_REOPENED',
      secondsAway: 4,
      tournamentId: 'event-1',
      late: true,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
  });

  it('is not reported after 15 seconds, for another event, or after Confirm', async () => {
    await open();
    await wait(2_000);
    await leave();
    await wait(15_500);
    await open();
    await wait(2_000);
    await leave();
    await open({ tournamentId: 'event-2' });
    await wait(2_000);
    await leave('Confirm');
    await open({ tournamentId: 'event-2' });
    expect(codes()).toEqual([]);
  });

  it('is not reported when an empty wallet explains it', async () => {
    mocks.balance.mockResolvedValue({ balance: 0, source: 'rpc' });
    await open();
    await wait(2_000);
    screen.getByText(/Insufficient Balance/);
    await leave();
    await open();
    expect(codes()).toEqual([]);
  });
});

describe('the card is open and Confirm is out of view', () => {
  it('is reported once', async () => {
    await open();
    act(() => see!(0.1));
    await wait(1_000);
    expect(codes()).toEqual([]);
    await wait(1_000);
    act(() => see!(0));
    await wait(10_000);
    expect(codes()).toEqual(['ENTRY_CONFIRM_HIDDEN']);
    expect(mocks.report.mock.calls.find((c) => c[2]?.code)![2].percentVisible).toBe(10);
  });

  it('is not reported when Confirm comes into view, or the card closes, first', async () => {
    await open();
    act(() => see!(0));
    await wait(1_000);
    act(() => see!(1));
    await wait(5_000);
    act(() => see!(0));
    await wait(1_000);
    await leave('Confirm');
    await wait(5_000);
    expect(codes()).toEqual([]);
  });
});
