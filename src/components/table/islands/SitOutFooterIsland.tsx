import { memo, useEffect, useState } from 'react';
import { sitOutBadgeLabel, sitOutMsRemaining } from '../../../lib/sitOutDeadline';
import { useSharedSecondTick } from '../../../hooks/useSharedSecondTick';
import '../../../pages/TablePage.css';

export interface SitOutFooterIslandProps {
  heroIsSittingOut?: boolean;
  sitOutSince: number | null;
  isTournament: boolean;
  isVisible: boolean;
  blindOff: boolean;
  subject:
    | 'Sitting Out'
    | 'You Are Sitting Out'
    | 'You Timed Out Two Times, So You Are Sitting Out';
  ctaLabel: string;
  onSitBackIn: () => void;
}

/**
 * Isolated 1 Hz countdown island for the hero's sitting-out footer bar.
 *
 * Previously `sitOutTick` lived in `TablePage`'s top-level `useState` driven by
 * a dedicated `setInterval(..., 1000)`, forcing all 37,900+ lines of `TablePage`
 * to re-render every second while a cash player sat out. Isolating the tick
 * here via `useSharedSecondTick` restricts per-second reconciliation strictly
 * to this memoized footer bar and unsubscribes automatically once the countdown
 * reaches 0:00.
 */
export const SitOutFooterIsland = memo(function SitOutFooterIsland({
  heroIsSittingOut = true,
  sitOutSince,
  isTournament,
  isVisible,
  blindOff,
  subject,
  ctaLabel,
  onSitBackIn,
}: SitOutFooterIslandProps) {
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    setExpired(false);
  }, [sitOutSince, isTournament]);

  const initialRemaining = sitOutMsRemaining({
    sitOutSince,
    isTournament,
  });
  const shouldTick =
    heroIsSittingOut &&
    isVisible &&
    !blindOff &&
    !expired &&
    initialRemaining !== null &&
    initialRemaining > 0;
  const now = useSharedSecondTick(shouldTick);

  const remainingMs = blindOff
    ? null
    : sitOutMsRemaining({
        sitOutSince,
        isTournament,
        now: shouldTick ? now : Date.now(),
      });

  useEffect(() => {
    if (!expired && remainingMs !== null && remainingMs <= 0) {
      setExpired(true);
    }
  }, [expired, remainingMs]);

  if (!heroIsSittingOut) return null;

  const label = blindOff
    ? 'Posting Blinds Until Your Hand Count Ends'
    : sitOutBadgeLabel(remainingMs, subject);

  return (
    <div className="spectator-footer-bar" data-state="sitting-out">
      <span
        className="spectator-footer-bar__label"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {label}
      </span>
      <button type="button" className="spectator-footer-bar__cta" onClick={onSitBackIn}>
        {ctaLabel}
      </button>
    </div>
  );
});

export default SitOutFooterIsland;
