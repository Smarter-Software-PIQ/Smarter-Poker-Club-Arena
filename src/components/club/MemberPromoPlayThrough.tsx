import { PromoMessage } from './PromoMessage';
import { PromoStatement } from './PromoStatement';
import { PromoStatusPanel } from '../wallet/PromoStatusPanel';
import {
  hasActivePromoPlayThrough,
  hasPromoRestrictionDetails,
} from '../../utils/promoPlayThroughVisibility';
import { MemberIntegrityReview } from './MemberIntegrityReview';
import { useEffect, useRef, useState } from 'react';
import {
  overrideMemberPromoPlayThrough,
  readStaffBlockedDepositors,
  readStaffMemberCashoutDiagnostic,
  type StaffBlockedDepositorsReport,
  type StaffMemberCashoutDiagnostic,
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
  memberName,
  canOverride = false,
  showCashoutRecap = false,
}: {
  clubId: string;
  userId: string;
  revision: number;
  memberName?: string;
  canOverride?: boolean;
  showCashoutRecap?: boolean;
}) {
  const { members, status, viewerId, requested, loading, reload } = useMemberPromoPlayThrough(
    clubId,
    [userId],
    showCashoutRecap
  );
  const summary = members?.[userId];
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [diagnostic, setDiagnostic] = useState<StaffMemberCashoutDiagnostic | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [blockedReport, setBlockedReport] = useState<StaffBlockedDepositorsReport | null>(null);
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [blockedError, setBlockedError] = useState<string | null>(null);
  const active = useRef(true);
  const scope = `${viewerId}:${clubId}:${userId}:${canOverride}`;
  useEffect(() => setConfirming(false), [status?.computed_at, loading]);
  const liveScope = useRef(scope);
  liveScope.current = scope;
  const requestInFlight = useRef<symbol | null>(null);
  useEffect(() => {
    requestInFlight.current = null;
    setPending(false);
    setConfirming(false);
    setReason('');
    setMessage(null);
    setDiagnostic(null);
    setDiagError(null);
  }, [scope]);

  const checkDiagnostic = async () => {
    if (diagLoading) return;
    const requestScope = scope;
    setDiagLoading(true);
    setDiagError(null);
    try {
      const result = await readStaffMemberCashoutDiagnostic(clubId, userId);
      if (!active.current || liveScope.current !== requestScope) return;
      setDiagnostic(result);
    } catch (error) {
      reportError(error, 'MemberPromoPlayThrough.diagnostic');
      if (!active.current || liveScope.current !== requestScope) return;
      setDiagError(
        error instanceof Error ? error.message : 'Cashout Diagnostic Could Not Be Loaded'
      );
    } finally {
      if (active.current && liveScope.current === requestScope) setDiagLoading(false);
    }
  };
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const unlock = async () => {
    if (
      !canOverride ||
      !summary?.override_available ||
      loading ||
      status?.verified === false ||
      requestInFlight.current ||
      !reason.trim()
    )
      return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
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
  const checkBlockedDepositors = async () => {
    if (blockedLoading) return;
    const requestScope = scope;
    setBlockedLoading(true);
    setBlockedError(null);
    try {
      const report = await readStaffBlockedDepositors(clubId, 50);
      if (!active.current || liveScope.current !== requestScope) return;
      setBlockedReport(report);
    } catch (error) {
      if (!active.current || liveScope.current !== requestScope) return;
      setBlockedError(
        error instanceof Error ? error.message : 'Blocked Depositors Could Not Be Read'
      );
    } finally {
      if (active.current && liveScope.current === requestScope) setBlockedLoading(false);
    }
  };

  const activePromo = summary ? hasActivePromoPlayThrough(summary) : false;
  const showReview = canOverride && summary?.integrity_review_available === true;
  const showOverride =
    canOverride && summary?.override_available === true && status?.verified !== false;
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
          {status ? (
            <PromoStatusPanel status={status}>
              {viewerId && memberName && (
                <PromoMessage
                  key={scope + viewerId + status.computed_at}
                  name={memberName}
                  actor={viewerId}
                  status={status}
                />
              )}
              <PromoStatement clubId={status.clubId} userId={userId} revision={revision} />
            </PromoStatusPanel>
          ) : hasPromoRestrictionDetails(summary) ? (
            <PromoPlayThroughFigure summary={summary} inlineDetails={showCashoutRecap} />
          ) : (
            <p role="status">No Current Promo Restrictions.</p>
          )}
          <button className="promo-progress__retry" type="button" onClick={() => void reload()}>
            Refresh Promo Progress
          </button>
          <button
            className="promo-progress__retry"
            type="button"
            disabled={diagLoading}
            onClick={() => void checkDiagnostic()}
          >
            {diagLoading ? 'Checking Cashout Eligibility...' : 'Check Cashout Eligibility'}
          </button>
          <button
            className="promo-progress__retry"
            type="button"
            disabled={blockedLoading}
            onClick={() => void checkBlockedDepositors()}
          >
            {blockedLoading ? 'Scanning Blocked Depositors...' : 'Check Club Blocked Depositors'}
          </button>
          {diagError && <p role="alert">{diagError}</p>}
          {blockedError && <p role="alert">{blockedError}</p>}
          {diagnostic && (
            <div className="mm-field" data-testid="staff-cashout-diagnostic">
              <p>
                <strong>Cashout Status:</strong>{' '}
                {diagnostic.blocked
                  ? `Blocked (${diagnostic.block_reason ?? 'Restricted'}): ${diagnostic.block_detail ?? ''}`
                  : `Clear - Routes To ${diagnostic.routes_to === 'owner_15th' ? 'Club Owner (15th)' : 'Agent Immediately'}`}
              </p>
              <p>
                Cashable Now: {formatWalletChips(diagnostic.cashable_now)} · Open Promo:{' '}
                {formatWalletChips(diagnostic.open_promo_chips)}
                {diagnostic.in_play_chips > 0
                  ? ` · In Play: ${formatWalletChips(diagnostic.in_play_chips)}`
                  : ''}{' '}
                · Net Deposits: {formatWalletChips(diagnostic.net_deposits)} · Fees Paid:{' '}
                {formatWalletChips(diagnostic.fees_paid)} /{' '}
                {formatWalletChips(diagnostic.fees_required)} · Account Age:{' '}
                {diagnostic.account_age_days}d
              </p>
              {diagnostic.active_grants.length > 0 && (
                <ul data-testid="staff-active-promo-grants">
                  {diagnostic.active_grants.map((grant) => (
                    <li key={grant.grant_id}>
                      {grant.source_kind.replace(/_/g, ' ')} ·{' '}
                      {grant.granted_at ? new Date(grant.granted_at).toLocaleDateString() : ''} ·{' '}
                      {formatWalletChips(grant.remaining_amount)} /{' '}
                      {formatWalletChips(grant.original_amount)} Chips
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {blockedReport && (
            <div className="mm-field" data-testid="staff-blocked-depositors-report">
              <p>
                <strong>Blocked Depositors In Club:</strong> {blockedReport.count}
              </p>
              {blockedReport.items.length > 0 && (
                <ul>
                  {blockedReport.items.map((item) => (
                    <li key={item.user_id}>
                      {item.display_name} · Net Deposits: {formatWalletChips(item.net_deposits)} ·
                      Open Promo: {formatWalletChips(item.open_promo_chips)} · Fees Remaining:{' '}
                      {formatWalletChips(item.fees_remaining)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <details className="mm-field" data-testid="staff-promo-rules-reference">
            <summary>Cashout And Diamond Spin Rules</summary>
            <ul>
              <li>Promo Chips Carry A 4x Play-Through Fee Requirement Before Cashout.</li>
              <li>
                Balances Under 25 Promo Chips Can Be Cleared In One Click Or Released For Own Funds
                When A New Unrestricted Deposit Over 25 Chips Arrives.
              </li>
              <li>
                Diamond Spins Paid With Purchased Diamonds Win Regular Chips. Spins Paid With Any
                Other Diamonds Win Promo Chips. A Spin That Uses Both Shows Its Split Before It Is
                Played.
              </li>
              <li>
                Own Cashable Funds Route To The Agent Immediately; Promo-Only Cashouts Route To The
                Club Owner For The 15th Payout Date.
              </li>
            </ul>
          </details>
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
        <details key={scope} className="mm-field">
          <summary>Administrative Override</summary>
          <p>
            Releases Eligible Promo Restrictions For This Member. Source Review Holds Remain. The
            Reason Is Recorded.
          </p>
          {summary && (
            <p>
              Pending Promo Chips: {formatWalletChips(summary.locked)} · Restricted Winnings:{' '}
              {formatWalletChips(summary.profit_locked ?? 0)}
            </p>
          )}
          <label className="mm-field__label" htmlFor="promo-override-reason">
            Reason For Promo Unlock
          </label>
          <input
            id="promo-override-reason"
            value={reason}
            maxLength={500}
            disabled={pending || loading || confirming}
            onChange={(event) => setReason(event.target.value)}
            autoComplete="off"
          />
          <button
            className="promo-progress__retry"
            type="button"
            disabled={pending || loading || !reason.trim()}
            onClick={() => {
              void unlock();
            }}
          >
            {pending
              ? 'Recording Promo Unlock...'
              : confirming
                ? 'Confirm Promo Override'
                : 'Unlock Promo With Reason'}
          </button>
          {confirming && (
            <button
              className="promo-progress__retry"
              type="button"
              onClick={() => setConfirming(false)}
            >
              Cancel Override
            </button>
          )}
        </details>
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
