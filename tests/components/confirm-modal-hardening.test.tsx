import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import {
  ConfirmHost,
  confirmDialog,
  confirmDialogChoice,
} from '../../src/components/common/confirmDialog';
import { confirmWindowIsHere } from '../helpers/confirmWindow';

describe('ConfirmHost & ConfirmModal hardening', () => {
  beforeAll(confirmWindowIsHere, 30_000);

  afterEach(() => {
    cleanup();
    document.body.style.overflow = '';
    vi.useRealTimers();
  });

  it('disables Confirm on frame 0 when cooldownSeconds > 0 and restarts cooldown for back-to-back identical prompts', async () => {
    vi.useFakeTimers();
    render(<ConfirmHost />);

    const p1 = confirmDialog({
      title: 'Duplicate Send Check',
      message: 'Send 500 Chips again?',
      confirmText: 'Send Anyway',
      cooldownSeconds: 3,
    });
    const p2 = confirmDialog({
      title: 'Duplicate Send Check',
      message: 'Send 500 Chips again?',
      confirmText: 'Send Anyway',
      cooldownSeconds: 3,
    });

    await act(async () => {
      await Promise.resolve();
    });

    const btn1 = screen.getByRole('button', { name: /Send Anyway \(3s\)/i });
    expect((btn1 as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });

    const unlocked1 = screen.getByRole('button', { name: /^Send Anyway$/i });
    expect((unlocked1 as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(unlocked1);
    expect(await p1).toBe(true);

    // Second identical prompt must remount via key and restart its 3s cooldown.
    const btn2 = screen.getByRole('button', { name: /Send Anyway \(3s\)/i });
    expect((btn2 as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(await p2).toBe(false);
  });

  it('stops Escape propagation so underlying modal listeners do not fire and restores prior body overflow', async () => {
    document.body.style.overflow = 'hidden';
    const underlyingWindowKey = vi.fn();
    window.addEventListener('keydown', underlyingWindowKey);
    try {
      render(<ConfirmHost />);
      const p = confirmDialog({
        title: 'Confirm',
        message: 'Proceed?',
      });
      await act(async () => {
        await Promise.resolve();
      });

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(await p).toBe(false);
      expect(underlyingWindowKey).not.toHaveBeenCalled();
      expect(document.body.style.overflow).toBe('hidden');
    } finally {
      window.removeEventListener('keydown', underlyingWindowKey);
    }
  });

  it('resolves pending queued promises with cancel when ConfirmHost unmounts', async () => {
    const { unmount } = render(<ConfirmHost />);
    const p1 = confirmDialogChoice({ message: 'First?' });
    const p2 = confirmDialogChoice({ message: 'Second?' });

    await act(async () => {
      await Promise.resolve();
    });

    unmount();

    expect(await p1).toBe('cancel');
    expect(await p2).toBe('cancel');
  });
});
