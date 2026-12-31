/**
 * LAW - A QUESTION ASKED BEFORE ITS WINDOW IS HERE IS STILL ASKED, AND NEVER ANSWERED YES (2026-12-31).
 *
 * The confirm and tournament sign-up windows left the first download. Both stand in front of
 * money, so what matters is the moment before they arrive: the question waits, it is shown, and
 * one that never gets a window is answered no, in words the player can see.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const emit = vi.hoisted(() => vi.fn());
vi.mock('../src/core/MasterBus', () => ({ masterBus: { emit, subscribe: () => () => {} } }));
vi.mock('../src/services/WalletService', () => ({
  WalletService: { readPlayerBalance: async () => ({ balance: 500 }) },
}));

const entry = { name: 'Nightly', buyInAmount: 10, buyInFee: 1, unitCents: 1 } as never;
const settled = async (answer: Promise<unknown>) =>
  Promise.race([answer.then((value) => ({ value })), Promise.resolve().then(() => 'open')]);

vi.setConfig({ testTimeout: 40_000 });
beforeEach(() => {
  vi.resetModules();
  emit.mockClear();
});
afterEach(() => vi.useRealTimers());

describe('a question waits for its window', () => {
  it('confirm: the host is there at once, and the window follows', async () => {
    const { ConfirmHost, confirmDialog, isConfirmHostMounted } =
      await import('../src/components/common/confirmDialog');
    render(<ConfirmHost />);
    // cashierDuplicateSendGuard reads this before a send: it must not depend on the window.
    expect(isConfirmHostMounted()).toBe(true);
    let answer!: Promise<boolean>;
    act(() => {
      answer = confirmDialog({ title: 'Send Chips', message: 'Send 50?', confirmText: 'Send It' });
    });
    fireEvent.click(await screen.findByRole('button', { name: /send it/i }, { timeout: 20_000 }));
    expect(await answer).toBe(true);
    // The second question is drawn without a wait: the window is here.
    act(() => {
      answer = confirmDialog({ title: 'Again', message: 'Send 60?', confirmText: 'Send It' });
    });
    expect(screen.getByRole('button', { name: /send it/i })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(await answer).toBe(false);
  });

  it('confirm: taking the host away while the window loads answers no', async () => {
    const { ConfirmHost, confirmDialog } = await import('../src/components/common/confirmDialog');
    const { unmount } = render(<ConfirmHost />);
    let answer!: Promise<boolean>;
    act(() => {
      answer = confirmDialog({ message: 'Send 50?' });
    });
    unmount();
    expect(await answer).toBe(false);
  });

  it('sign up: a tap that beats the host is shown when it mounts', async () => {
    const { SignUpHost, signUpDialog } = await import('../src/components/tournament/signUpDialog');
    const answer = signUpDialog(entry);
    expect(await settled(answer)).toBe('open');
    render(<SignUpHost />);
    expect(await screen.findByRole('dialog', {}, { timeout: 20_000 })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(await answer).toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });

  it('sign up: with no host at all it is answered no, and the player is told', async () => {
    const { HOST_WAIT_MS, signUpDialog } =
      await import('../src/components/tournament/signUpDialog');
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = signUpDialog(entry);
    vi.advanceTimersByTime(HOST_WAIT_MS);
    expect(await answer).toBe(false);
    vi.useRealTimers();
    await vi.waitFor(() =>
      expect(emit).toHaveBeenCalledWith(
        'SHOW_TOAST',
        expect.objectContaining({ message: expect.stringContaining('Nothing Was Charged') })
      )
    );
  });
});
