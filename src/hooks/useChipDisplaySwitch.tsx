/**
 * WHAT A PRESS ON A CHIP AMOUNT DOES (Dan 2026-12-25 and 2026-12-31)
 *
 * One path for every surface that draws a table (live felt, tournament dock,
 * hand replays). A click throws the caller's setting at once. A hold is a peek:
 * `shown` reads the other unit until the finger lifts, and nothing is saved.
 *
 * "Are you sure?" beside the figure is off unless the player turns it on in
 * Table Settings: a click moves no chip and one more click undoes it. A peek
 * never asks, because it changes nothing.
 * The keyboard shortcut and the settings switches are already deliberate, so
 * they never ask.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChipDisplayPrompt } from '../components/table/ChipDisplayPrompt';
import { masterBus } from '../core/MasterBus';
import { useHoldToSwitchChipDisplay, type ChipPress } from './useHoldToSwitchChipDisplay';

interface ChipDisplaySwitchOptions {
  /** The player's saved choice; the question names the other one. */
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
  const [peeking, setPeeking] = useState(false);

  const handlers = useHoldToSwitchChipDisplay((at) => {
    if (latest.current.askFirst) setPress(at);
    else latest.current.onSwitch();
  }, setPeeking);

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
  /* What every figure prints right now. Only this may reach a formatter: reading
     the saved choice instead would leave that one figure behind during a peek. */
  return { handlers, prompt, shown: showBB !== (peeking && active) };
}

/* v2: the hold became a peek on 2026-12-31, so everybody is told once more. */
const TIP_SEEN_PREFIX = 'ca.chipDisplayTip.v2.seen:';

/** Tells a player once, on this device, that a stack can be clicked and held. */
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
      message: showBB
        ? 'Click Any Stack For Chip Totals, Hold To Peek'
        : 'Click Any Stack For BB, Hold To Peek',
      source: 'chipDisplayTip',
    });
  }, [userId, showBB, ready]);
}
