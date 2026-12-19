import { memo, useEffect, useState, type ReactNode } from 'react';
import { useSharedSecondTick } from '../../../hooks/useSharedSecondTick';

export interface RitCountdownIslandProps {
  isOpen: boolean;
  isVisible?: boolean;
  deadlineAtMs?: number | null;
  fallbackTimeRemaining: number;
  children: (timeRemaining: number) => ReactNode;
}

/**
 * Isolated 1 Hz countdown island for Run It Twice / Run It 3 Times prompts.
 *
 * Replaces `TablePage`'s top-level `setRitTimer` 1s `setInterval` so countdown
 * ticks during an all-in consent prompt re-render ONLY this island and its
 * `RunItTwicePrompt` child, never `TablePage` or sibling modals in `TableModalsLayer`.
 */
export const RitCountdownIsland = memo(function RitCountdownIsland({
  isOpen,
  isVisible = true,
  deadlineAtMs,
  fallbackTimeRemaining,
  children,
}: RitCountdownIslandProps) {
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    setExpired(false);
  }, [deadlineAtMs, isOpen]);

  const hasLiveDeadline =
    isOpen &&
    isVisible &&
    !expired &&
    typeof deadlineAtMs === 'number' &&
    Number.isFinite(deadlineAtMs) &&
    deadlineAtMs > 0;

  const now = useSharedSecondTick(hasLiveDeadline);

  const effectiveTimeRemaining =
    isOpen && typeof deadlineAtMs === 'number' && Number.isFinite(deadlineAtMs) && deadlineAtMs > 0
      ? expired
        ? 0
        : Math.max(0, Math.ceil((deadlineAtMs - now) / 1_000))
      : fallbackTimeRemaining;

  useEffect(() => {
    if (hasLiveDeadline && effectiveTimeRemaining <= 0) {
      setExpired(true);
    }
  }, [hasLiveDeadline, effectiveTimeRemaining]);

  return <>{children(effectiveTimeRemaining)}</>;
});

export default RitCountdownIsland;
