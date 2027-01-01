/**
 * What a player who has had promo chips can cash out, when he is paid, and what the
 * rest still needs (Dan 2026-12-27), with what is left of his promo cashout limit and
 * the deposit that ends it (Dan 2026-12-25). Both used to be only on the cashout form.
 */
import { useEffect, useState } from 'react';
import {
  readMyCashoutTimeline,
  type PlayerCashoutTimeline,
  type PromoPlayThroughSummary,
} from '../../services/PromoPlayThroughService';
import { usePromoRules } from '../../services/PromoRulesService';
import { cashOutAnswer } from '../../utils/cashOutAnswer';
import { formatWalletChips } from '../../utils/format';
import { reportError } from '../../utils/errorReporter';
import './PromoPlayThroughProgress.css';

export function PromoCashoutLimit({
  clubId,
  summary = null,
}: {
  clubId: string | null | undefined;
  summary?: PromoPlayThroughSummary | null;
}) {
  // Read once here for the wallet: the promo details above print the same numbers.
  usePromoRules();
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
  const capped = cap != null && cap > 0 && left != null;
  // The 14 days are only on file for a player who has had promo chips.
  const answer =
    timeline?.accountAgeEligibleAt && summary ? cashOutAnswer(summary, timeline) : null;
  if (!answer && !capped) return null;
  const liftsAt = timeline?.promoCapLiftsAtDeposit;
  const limit = capped && (
    <p className="promo-progress__next-line" data-testid="promo-cashout-limit">
      You Can Cash Out <strong>{formatWalletChips(left)}</strong> More Of Your{' '}
      <strong>{formatWalletChips(cap)}</strong> Free Play Limit.
      {liftsAt != null && liftsAt > 0
        ? ` It Ends Once You Have Deposited ${formatWalletChips(liftsAt)}.`
        : ''}
    </p>
  );
  if (!answer) return limit;
  return (
    <section className="promo-cashout-answer" data-testid="promo-cashout-answer">
      <h3>What You Can Cash Out</h3>
      <p>
        <strong>{formatWalletChips(answer.now)}</strong> Chips Now
      </p>
      <ul>
        {answer.lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {limit}
    </section>
  );
}
