/**
 * What is left of the promo cashout limit, in the wallet and not only on the
 * cashout form, with the deposit that ends it (Dan 2026-12-25). It says nothing
 * to a player the limit does not hold.
 */
import { useEffect, useState } from 'react';
import {
  readMyCashoutTimeline,
  type PlayerCashoutTimeline,
} from '../../services/PromoPlayThroughService';
import { formatWalletChips } from '../../utils/format';
import { reportError } from '../../utils/errorReporter';
import './PromoPlayThroughProgress.css';

export function PromoCashoutLimit({ clubId }: { clubId: string | null | undefined }) {
  const [timeline, setTimeline] = useState<PlayerCashoutTimeline | null>(null);
  useEffect(() => {
    setTimeline(null);
    if (!clubId) return;
    const request = new AbortController();
    readMyCashoutTimeline(clubId, 1, request.signal)
      .then((next) => {
        if (!request.signal.aborted) setTimeline(next);
      })
      .catch((error) => {
        // The rest of the wallet stands without this line.
        if (!request.signal.aborted) reportError(error, 'PromoCashoutLimit.read');
      });
    return () => request.abort();
  }, [clubId]);
  const cap = timeline?.promoOnlyMaxCap;
  const left = timeline?.promoOnlyRemainingCap;
  if (cap == null || cap <= 0 || left == null) return null;
  const liftsAt = timeline?.promoCapLiftsAtDeposit;
  return (
    <p className="promo-progress__next-line" data-testid="promo-cashout-limit">
      You Can Cash Out <strong>{formatWalletChips(left)}</strong> More Of Your{' '}
      <strong>{formatWalletChips(cap)}</strong> Free Play Limit.
      {liftsAt != null && liftsAt > 0
        ? ` It Ends Once You Have Deposited ${formatWalletChips(liftsAt)}.`
        : ''}
    </p>
  );
}
