/**
 * WHAT A CLICK ON A CHIP AMOUNT DOES (Dan 2026-12-25)
 *
 * One path for every surface that draws a table (live felt, tournament dock,
 * hand replays): the press asks "are you sure?" beside the figure, and Switch
 * throws the caller's setting. "Don't Ask Again" makes the next click instant.
 * The keyboard shortcut and the settings switches are already deliberate, so
 * they never ask.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChipDisplayPrompt } from '../components/table/ChipDisplayPrompt';
import { masterBus } from '../core/MasterBus';
import { useHoldToSwitchChipDisplay, type ChipPress } from './useHoldToSwitchChipDisplay';

interface ChipDisplaySwitchOptions {
  /** What the table prints now; the question names the other one. */
  showBB: boolean;
  askFirst: boolean;
  /** A table that is not on screen cannot be asking anything. */
  active?: boolean;
  onSwitch: () => void;
  onStopAsking: () => void;
}

export function useChipDisplaySwitch(options: ChipDisplaySwitchOptions) {
  const latest = useRef(options);
  latest.current = options;
  const [press, setPress] = useState<ChipPress | null>(null);

  const handlers = useHoldToSwitchChipDisplay((at) => {
    if (latest.current.askFirst) setPress(at);
    else latest.current.onSwitch();
  });

  const { showBB, active = true } = options;
  // Switched another way (keyboard, settings, another tab): the question is stale.
  useEffect(() => setPress(null), [showBB, active]);

  const cancel = useCallback(() => setPress(null), []);
  const confirm = useCallback((stopAsking: boolean) => {
    setPress(null);
    if (stopAsking && latest.current.askFirst) latest.current.onStopAsking();
    latest.current.onSwitch();
  }, []);

  const prompt: ReactNode =
    press && active ? (
      <ChipDisplayPrompt at={press} toBB={!showBB} onConfirm={confirm} onCancel={cancel} />
    ) : null;
  return { handlers, prompt };
}

const TIP_SEEN_PREFIX = 'ca.chipDisplayTip.seen:';

/** Tells a player once, on this device, that a stack can be clicked. */
export function useChipDisplayTip({
  userId,
  showBB,
  ready,
}: {
  userId: string | null | undefined;
  showBB: boolean;
  ready: boolean;
}) {
  useEffect(() => {
    if (!userId || !ready) return;
    try {
      const key = `${TIP_SEEN_PREFIX}${userId}`;
      if (localStorage.getItem(key)) return;
      // Marked first: four tables open at once still say it one time.
      localStorage.setItem(key, '1');
      if (!localStorage.getItem(key)) return;
    } catch {
      return; // No storage, no way to say it only once: say nothing.
    }
    masterBus.emit('SHOW_TOAST', {
      severity: 'info',
      message: showBB ? 'Click Any Stack For Chip Totals' : 'Click Any Stack For BB',
      source: 'chipDisplayTip',
    });
  }, [userId, showBB, ready]);
}
