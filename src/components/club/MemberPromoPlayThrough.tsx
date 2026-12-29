import { chipCents } from '../../utils/cashierAmount';
import { promoRulesNow } from '../../services/PromoRulesService';
import { ArenaReadings } from '../ops/ArenaOps';
import {
  hasActivePromoPlayThrough,
  hasPromoRestrictionDetails,
  hasActivePromoProfit,
  hasPromoWithdrawalRestriction,
} from '../../utils/promoPlayThroughVisibility';
import { MemberIntegrityReview } from './MemberIntegrityReview';
import { useEffect, useRef, useState } from 'react';
import {
  overrideMemberPromoPlayThrough,
  type PromoPlayThroughSummary,
} from '../../services/PromoPlayThroughService';
import { formatWalletChips } from '../../utils/format';
import { reportError } from '../../utils/errorReporter';
import { formatPopupText } from '../../utils/popupStyle';
import '../../pages/MemberManagementPage.css';
import '../wallet/PromoPlayThroughProgress.css';
import './MemberPromoPlayThrough.css';
import { useMemberPromoPlayThrough } from '../../hooks/useMemberPromoPlayThrough';
import { PromoPlayThroughFigure } from '../wallet/PromoPlayThroughProgress';
export function MemberPromoPlayThrough({
  clubId,
  userId,
  revision,
  canOverride = false,
  showCashoutRecap = false,
}: {
  clubId: string;
  userId: string;
  revision: number;
  canOverride?: boolean;
  showCashoutRecap?: boolean;
}) {
  const { members, timing, minCashout, requested, loading, reload } = useMemberPromoPlayThrough(
    clubId,
    [userId],
    showCashoutRecap
  );
  const summary = members?.[userId];
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef(true);
  const scope = `${clubId}:${userId}`;
  const liveScope = useRef(scope);
  liveScope.current = scope;
  const requestInFlight = useRef<symbol | null>(null);
  useEffect(() => {
    requestInFlight.current = null;
    setPending(false);
    setReason('');
    setMessage(null);
  }, [scope]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const unlock = async () => {
    if (!canOverride || requestInFlight.current || !reason.trim()) return;
    const requestScope = scope;
    const operation = Symbol();
    requestInFlight.current = operation;
    setPending(true);
    setMessage(null);
    try {
      await overrideMemberPromoPlayThrough(clubId, userId, reason);
      if (
        !active.current ||
        liveScope.current !== requestScope ||
        requestInFlight.current !== operation
      )
        return;
      setReason('');
      setMessage('Promo Override Recorded. Source Review Holds Require Their Own Review.');
      reload();
    } catch (error) {
      reportError(error, 'MemberPromoPlayThrough.unlock');
      if (
        !active.current ||
        liveScope.current !== requestScope ||
        requestInFlight.current !== operation
      )
        return;
      // Re-read after an unknown outcome; do not replay a financial action.
      reload();
      setReason('');
      setMessage(error instanceof Error ? error.message : 'Promo Unlock Could Not Be Confirmed');
    } finally {
      if (requestInFlight.current === operation) {
        requestInFlight.current = null;
        if (active.current && liveScope.current === requestScope) setPending(false);
      }
    }
  };
  const activePromo = summary ? hasActivePromoPlayThrough(summary) : false;
  const showReview = canOverride && summary?.integrity_review_available === true;
  const showOverride = canOverride && summary?.override_available === true;
  if (!requested)
    return (
      <button type="button" className="promo-progress__retry" onClick={() => void reload()}>
        Check Promo Progress
      </button>
    );
  return (
    <section
      className="mm-stats mm-promo"
      aria-label={activePromo || !summary ? 'Promo Chips' : 'Chip Restrictions'}
    >
      {(activePromo || !summary) && <h3 className="mm-card__title">Promo Chips</h3>}
      {loading ? (
        <p role="status">Reading Promo Progress...</p>
      ) : summary ? (
        <>
          {(activePromo || hasActivePromoProfit(summary) || summary.locked > 0) && (
            <>
              <ArenaReadings
                label="Promo Cash Out Status"
                readings={[
                  {
                    id: 'chips',
                    label: 'Pending Promo Chips',
                    value: formatWalletChips(summary.locked),
                    // The cumulative fee target covers every credit, even chips already played.
                    sub:
                      summary.fee_target > 0 && promoRulesNow().feeTimes > 0
                        ? formatWalletChips(
                            chipCents(summary.fee_target / promoRulesNow().feeTimes)
                          ) + ' Received'
                        : undefined,
                    tone: 'live',
                  },
                  {
                    id: 'fees',
                    label: 'Promo Fees Left',
                    value: formatWalletChips(summary.fee_remaining),
                    sub: 'Of ' + formatWalletChips(summary.fee_target),
                    tone: activePromo ? 'attention' : undefined,
                  },
                  {
                    id: 'age',
                    label: 'Account Age Wait',
                    value: timing ? days(timing.ageDays) : 'Unavailable',
                    sub: 'To Request Cash Out',
                  },
                  {
                    id: 'payout',
                    label: 'Earliest Promo Payout',
                    value: timing ? days(timing.payoutDays) : 'Unavailable',
                    sub: timing?.payoutDate,
                  },
                ]}
              />
              <p className="arena-ops-copy">
                Dates Assume All Cash Out Requirements Are Met In Time. Winnings Fees Are Separate.
              </p>
              {!!summary.expired_locked && (
                <p className="arena-ops-copy">
                  Includes {formatWalletChips(summary.expired_locked)} Expired Chips Awaiting
                  Return.
                </p>
              )}
            </>
          )}
          {showCashoutRecap && <CashoutRecap summary={summary} minCashout={minCashout} />}
          {hasPromoRestrictionDetails(summary) ? (
            <PromoPlayThroughFigure summary={summary} inlineDetails={showCashoutRecap} />
          ) : (
            <p role="status">No Current Promo Restrictions.</p>
          )}
          <button className="promo-progress__retry" type="button" onClick={() => void reload()}>
            Refresh Promo Progress
          </button>
        </>
      ) : (
        <p role="status">
          Promo Progress Is Unavailable.{' '}
          <button type="button" onClick={reload}>
            Retry
          </button>
        </p>
      )}
      {showOverride && (
        <div className="mm-field">
          <label className="mm-field__label" htmlFor="promo-override-reason">
            Reason For Promo Unlock
          </label>
          <input
            id="promo-override-reason"
            value={reason}
            maxLength={500}
            disabled={pending}
            onChange={(event) => setReason(event.target.value)}
            autoComplete="off"
          />
          <button
            className="promo-progress__retry"
            type="button"
            disabled={pending || !reason.trim()}
            onClick={() => {
              void unlock();
            }}
          >
            {pending ? 'Recording Promo Unlock...' : 'Unlock Promo With Reason'}
          </button>
        </div>
      )}
      {message && <p role="status">{formatPopupText(message)}</p>}
      {showReview && (
        <MemberIntegrityReview
          clubId={clubId}
          userId={userId}
          revision={revision}
          onChanged={reload}
        />
      )}
    </section>
  );
}

function days(count: number) {
  return count + (count === 1 ? ' Day' : ' Days');
}

function CashoutRecap({
  summary,
  minCashout,
}: {
  summary: PromoPlayThroughSummary;
  minCashout: number | null;
}) {
  const showProjection =
    hasPromoWithdrawalRestriction(summary) &&
    (hasActivePromoPlayThrough(summary) || hasActivePromoProfit(summary));
  // Expired principal is reported across custody locations, so it cannot be
  // subtracted from this wallet precisely. Source-review holds outlast playthrough.
  const projectedBalance =
    summary.integrity_available && (summary.expired_locked ?? 0) === 0
      ? Math.max(0, summary.wallet - (summary.integrity_held ?? 0))
      : null;
  const formatEligible = (balance: number | null) =>
    minCashout === null || balance === null
      ? 'Unavailable'
      : `${formatWalletChips(balance >= minCashout ? balance : 0)} Chips`;

  return (
    <div role="group" aria-label="Cash Out Recap">
      <div className="mm-stat">
        <span className="mm-stat__label">Withdrawable Balance</span>
        <strong className="mm-stat__value">{formatWalletChips(summary.cashable)} Chips</strong>
      </div>
      <div className="mm-stat">
        <span className="mm-stat__label">Available Cash Out Balance</span>
        <strong className="mm-stat__value">{formatEligible(summary.cashable)}</strong>
      </div>
      <div className="mm-stat">
        <span className="mm-stat__label">Minimum Cash Out</span>
        <strong className="mm-stat__value">
          {minCashout === null
            ? 'Unavailable'
            : minCashout === 0
              ? 'No Minimum'
              : `${formatWalletChips(minCashout)} Chips`}
        </strong>
      </div>
      {showProjection && (
        <div className="mm-stat">
          <span className="mm-stat__label">Cash Out After All Fees Are Paid</span>
          <strong className="mm-stat__value">{formatEligible(projectedBalance)}</strong>
        </div>
      )}
    </div>
  );
}
