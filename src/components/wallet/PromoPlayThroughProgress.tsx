import { useEffect, useState } from 'react';
import PromoPlayThroughHelp from './PromoPlayThroughHelp';
import { PROMO_FEE_FRESHNESS_NOTE } from '../../lib/freerollPromoDisclosure';
import { PromoRulesInlineLink } from '../legal/PromoRulesInlineLink';
import { useAuthUser } from '../../hooks/useAuthUser';
import { usePromoPlayThrough } from '../../hooks/usePromoPlayThrough';
import { formatWalletChips } from '../../utils/format';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import {
  readPromoIntegrityReview,
  type PromoIntegrityReview,
} from '../../services/PromoIntegrityService';
import {
  giveUpMyPromo,
  type PromoPlayThroughSummary,
} from '../../services/PromoPlayThroughService';
import {
  activePromoPercent,
  activePromoProfitPercent,
  hasActivePromoProfit,
  hasPromoWithdrawalRestriction,
  hasAgentPromoWithdrawalRestriction,
  hasActivePromoPlayThrough,
  hasPromoRestrictionDetails,
} from '../../utils/promoPlayThroughVisibility';
import './PromoPlayThroughProgress.css';

export function PromoPlayThroughFigure({
  summary,
  inlineDetails = false,
}: {
  summary: PromoPlayThroughSummary;
  inlineDetails?: boolean;
}) {
  if (!hasPromoRestrictionDetails(summary)) return null;
  const active = hasActivePromoPlayThrough(summary);
  const percent = activePromoPercent(summary);
  return (
    <section className="promo-progress" aria-label={active ? 'Promo Chips' : 'Chip Restrictions'}>
      {active && (
        <div
          className="promo-progress__ring"
          role="progressbar"
          aria-label="Promo Fee Progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <svg viewBox="0 0 44 44" aria-hidden="true">
            <circle className="promo-progress__track" cx="22" cy="22" r="18" />
            <circle
              className="promo-progress__value"
              cx="22"
              cy="22"
              r="18"
              pathLength="100"
              strokeDasharray={`${percent} 100`}
            />
          </svg>
          <strong>{percent}%</strong>
        </div>
      )}
      {inlineDetails ? (
        <PromoPlayThroughDetails summary={summary} compact />
      ) : (
        <PromoPlayThroughHelp>
          <PromoPlayThroughDetails summary={summary} />
        </PromoPlayThroughHelp>
      )}
    </section>
  );
}

/** 100 only once nothing is left: a rounded 99.996 is not finished. */
function feeBarPercent(paid: number, target: number, left: number): number {
  if (left <= 0) return 100;
  if (target <= 0) return 0;
  return Math.min(99.99, Math.max(0, Math.floor((paid / target) * 10000) / 100));
}

function PromoFeeBar({
  label,
  paid,
  target,
  left,
  next,
}: {
  label: string;
  paid: number;
  target: number;
  left: number;
  next?: string | null;
}) {
  const percent = feeBarPercent(paid, target, left);
  return (
    <div className="promo-bar">
      <div className="promo-bar__head">
        <strong>{label}</strong>
        <span>{percent}%</span>
      </div>
      <div
        className="promo-bar__track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span className="promo-bar__fill" style={{ width: `${percent}%` }} />
      </div>
      <div className="promo-bar__facts">
        <span>
          Paid {formatWalletChips(paid)} Of {formatWalletChips(target)}
        </span>
        <span>{left > 0 ? `${formatWalletChips(left)} Chips Left` : 'Met'}</span>
      </div>
      {next && <div className="promo-bar__next">{next}</div>}
    </div>
  );
}

/** The next quarter, in the server's own figures; silent when it sends none. */
function nextUnlockWords(summary: PromoPlayThroughSummary): string | null {
  const fees = summary.next_unlock_fees ?? 0;
  const chips = summary.next_unlock_chips ?? 0;
  return fees > 0 && chips > 0
    ? `${formatWalletChips(fees)} More In Fees Unlocks ${formatWalletChips(chips)} Chips`
    : null;
}

/** The cashout page's two rules, each with its own bar. The wallet and roster keep the ring. */
export function PromoFeeBars({ summary }: { summary: PromoPlayThroughSummary }) {
  if (!hasPromoRestrictionDetails(summary)) return null;
  const profit = hasActivePromoProfit(summary);
  // A finished 4x stays on screen while the 2x is still owed.
  const principal = hasActivePromoPlayThrough(summary) || (profit && summary.fee_target > 0);
  return (
    <section
      className="promo-bars"
      aria-label={principal || profit ? 'Promo Fees' : 'Chip Restrictions'}
    >
      {principal && (
        <PromoFeeBar
          label="4x Fees On Promo Chips"
          paid={summary.fee_progress}
          target={summary.fee_target}
          left={summary.fee_remaining}
          next={nextUnlockWords(summary)}
        />
      )}
      {profit && (
        <PromoFeeBar
          label="2x Fees On Profit"
          paid={summary.profit_fee_progress ?? 0}
          target={summary.profit_fee_target ?? 0}
          left={summary.profit_fee_remaining ?? 0}
        />
      )}
      <PromoPlayThroughHelp>
        <PromoPlayThroughDetails summary={summary} />
      </PromoPlayThroughHelp>
    </section>
  );
}

function PromoPlayThroughDetails({
  summary,
  compact = false,
}: {
  summary: PromoPlayThroughSummary;
  compact?: boolean;
}) {
  const active = hasActivePromoPlayThrough(summary);
  return (
    <div className="promo-progress__copy">
      {!compact && (
        <>
          <p>
            Pay Rake And Tournament Fees To Unlock Your Free Chips. The Total Is 4x The Free Chips
            You Got, And Each Quarter You Pay Unlocks A Quarter Of Them. Players With Less Than 25
            Chips Deposited Collect Approved Cashouts On The 15th Of Every Month.
          </p>
          <p>
            Your Own Chips Need No Fees And Are Used First. Winnings From Free Chips Unlock After
            All The Free Chips Are Paid For, Plus 2x Those Winnings In Fees.
          </p>
        </>
      )}
      {active && (
        <>
          <span className="sc-label sc-ink--blue">Your Free Chips (4x In Fees)</span>
          <span>
            Paid {formatWalletChips(summary.fee_progress)} Of{' '}
            {formatWalletChips(summary.fee_target)} Chips In Fees
          </span>
          {(summary.next_unlock_chips ?? 0) > 0 && (
            <strong className="promo-progress__next" data-testid="promo-next-unlock">
              {formatWalletChips(summary.next_unlock_fees ?? 0)} More In Fees Unlocks Your Next{' '}
              {formatWalletChips(summary.next_unlock_chips ?? 0)}
            </strong>
          )}
          <span>
            {formatWalletChips(summary.fee_remaining)} More Unlocks All{' '}
            {formatWalletChips(summary.locked)}
          </span>
          {(summary.unlocked_so_far ?? 0) > 0 && (
            <span>{formatWalletChips(summary.unlocked_so_far ?? 0)} Unlocked So Far</span>
          )}
        </>
      )}
      {hasActivePromoProfit(summary) && (
        <>
          <span className="sc-label sc-ink--blue">Your Winnings (Plus 2x In Fees)</span>
          <span>
            {activePromoProfitPercent(summary)}% · Paid{' '}
            {formatWalletChips(summary.profit_fee_progress ?? 0)} Of{' '}
            {formatWalletChips(summary.profit_fee_target ?? 0)} Chips In Fees
          </span>
          <span>
            {formatWalletChips(summary.profit_fee_remaining ?? 0)} Chips In Fees Left To Unlock Your
            Winnings
          </span>
        </>
      )}
      {!compact && hasPromoWithdrawalRestriction(summary) && (
        <span>Withdrawable Balance: {formatWalletChips(summary.cashable)}</span>
      )}
      {hasAgentPromoWithdrawalRestriction(summary) &&
        summary.agent_wallet != null &&
        summary.agent_cashable != null && (
          <div aria-label="Agent Wallet Restrictions">
            <span>Agent Wallet: {formatWalletChips(summary.agent_wallet)}</span>
            <br />
            <span>Withdrawable Balance: {formatWalletChips(summary.agent_cashable)}</span>
          </div>
        )}
      {(summary.integrity_held ?? 0) > 0 && (
        <span>{formatWalletChips(summary.integrity_held ?? 0)} Held For Source Review</span>
      )}
      {(summary.agent_integrity_held ?? 0) > 0 && (
        <span>
          {formatWalletChips(summary.agent_integrity_held ?? 0)} Agent Chips Held For Source Review
        </span>
      )}
      {(summary.integrity_total_held ?? 0) >
        (summary.integrity_held ?? 0) + (summary.agent_integrity_held ?? 0) && (
        <span>
          {formatWalletChips(summary.integrity_total_held ?? 0)} Total Held For Source Review
        </span>
      )}
      {(summary.expired_locked ?? 0) > 0 && (
        <span>
          {formatWalletChips(summary.expired_locked ?? 0)} Expired Promo Awaiting Return To Its
          Original Fund
        </span>
      )}
      {active && summary.next_expiry_at && (
        <span>Next Expiry: {new Date(summary.next_expiry_at).toLocaleDateString()}</span>
      )}
      <span className="promo-progress__freshness">{PROMO_FEE_FRESHNESS_NOTE}</span>
      <PromoRulesInlineLink label="How Promo Chips Work" className="promo-progress__rules-link" />
    </div>
  );
}

/** The roster shares the same active-principal rule as wallet and cashout. */
export function PromoPlayThroughInline({
  summary,
}: {
  summary: PromoPlayThroughSummary | null | undefined;
}) {
  if (!summary)
    return (
      <span className="member-promo">
        {summary === undefined ? 'Reading Promo...' : 'Promo Unavailable'}
      </span>
    );
  if (!hasPromoRestrictionDetails(summary)) return null;
  return (
    <span className="promo-progress__inline">
      {hasActivePromoPlayThrough(summary) && (
        <span
          role="progressbar"
          aria-label="Promo Fee Progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={activePromoPercent(summary)}
        >
          {activePromoPercent(summary)}%
        </span>
      )}
      <PromoPlayThroughHelp>
        <PromoPlayThroughDetails summary={summary} />
      </PromoPlayThroughHelp>
    </span>
  );
}

function hasSourceReviewHold(summary: PromoPlayThroughSummary): boolean {
  return (
    (summary.integrity_held ?? 0) > 0 ||
    (summary.agent_integrity_held ?? 0) > 0 ||
    (summary.integrity_total_held ?? 0) > 0
  );
}

function PlayerSourceReviewDetails({ clubId, userId }: { clubId: string; userId: string }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<PromoIntegrityReview | null>(null);

  const loadDetails = async () => {
    setOpen(true);
    setLoading(true);
    setError(null);
    try {
      const resolvedClub = await resolveClubUUID(clubId);
      const data = await readPromoIntegrityReview(resolvedClub, userId);
      setReview(data);
    } catch {
      setError('Hold Details Are Unavailable.');
    } finally {
      setLoading(false);
    }
  };

  if (!open) {
    return (
      <button className="promo-progress__retry" type="button" onClick={() => void loadDetails()}>
        View Hold Details
      </button>
    );
  }

  return (
    <div className="promo-progress__copy" role="region" aria-label="Source Review Hold Details">
      {loading && <p role="status">Reading Hold Details...</p>}
      {!loading && error && (
        <p role="status">
          {error}{' '}
          <button
            className="promo-progress__retry"
            type="button"
            onClick={() => void loadDetails()}
          >
            Retry
          </button>
        </p>
      )}
      {!loading && !error && review && (
        <>
          {review.cases.length === 0 ? (
            <p role="status">No Active Source Review Cases.</p>
          ) : (
            review.cases.map((item) => (
              <p key={item.case_id}>
                {item.reason}: {formatWalletChips(item.held)} Held
                {item.original_amount != null
                  ? ` Of ${formatWalletChips(item.original_amount)} Original`
                  : ''}{' '}
                · Pending Club Review ({new Date(item.created_at).toLocaleDateString()})
              </p>
            ))
          )}
        </>
      )}
    </div>
  );
}

function formatPromoFreshnessLabel(
  computedAt: string | null | undefined,
  refreshedLive: boolean | undefined
): string {
  if (refreshedLive) return 'Updated Just Now';
  if (!computedAt) return 'Updated Just Now';
  const parsedMs = Date.parse(computedAt);
  if (!Number.isFinite(parsedMs)) return 'Updated Just Now';
  const ageSec = Math.max(0, Math.floor((Date.now() - parsedMs) / 1000));
  if (ageSec < 60) return 'Updated Just Now';
  const ageMin = Math.floor(ageSec / 60);
  if (ageMin < 60) return `Updated ${ageMin}m Ago`;
  const ageHours = Math.floor(ageMin / 60);
  return `Updated ${ageHours}h Ago`;
}

/** Hands the locked promo back. The words name exactly what goes and what stays. */
function GiveUpPromo({
  clubId,
  summary,
  onDone,
}: {
  clubId: string;
  summary: PromoPlayThroughSummary;
  onDone: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = summary.locked;
  const winnings = summary.profit_locked ?? 0;
  if (locked <= 0 && winnings <= 0) return null;
  if (!asking)
    return (
      <div className="arena-switch promo-progress__keys">
        <button className="promo-progress__key" type="button" onClick={() => setAsking(true)}>
          Give Up Promo
        </button>
      </div>
    );
  const giveUp = async () => {
    setBusy(true);
    setError(null);
    try {
      await giveUpMyPromo(clubId);
      onDone();
      setAsking(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The Promo Could Not Be Given Up. Try Again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="promo-progress__give-up" role="group" aria-label="Give Up Promo">
      <p>
        {locked > 0 && `${formatWalletChips(locked)} Locked Free Chips`}
        {locked > 0 && winnings > 0 && ' And '}
        {winnings > 0 && `${formatWalletChips(winnings)} Locked Winnings`} Go Back And The Fees Are
        Forgotten. Your {formatWalletChips(summary.cashable)} Unlocked Chips Stay Yours. This Cannot
        Be Undone.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="arena-switch promo-progress__keys">
        <button
          className="promo-progress__key"
          type="button"
          disabled={busy}
          onClick={() => setAsking(false)}
        >
          Keep My Promo
        </button>
        <button
          className="promo-progress__key promo-progress__key--danger"
          type="button"
          disabled={busy}
          onClick={() => void giveUp()}
        >
          {busy ? 'Giving Up...' : 'Give Up Promo'}
        </button>
      </div>
    </div>
  );
}

export function PromoPlayThroughProgress({
  clubId,
  cashoutRequested = false,
  autoRefresh = false,
  onSummaryChange,
}: {
  clubId: string | null | undefined;
  cashoutRequested?: boolean;
  autoRefresh?: boolean;
  onSummaryChange?: (summary: PromoPlayThroughSummary | null) => void;
}) {
  const { user } = useAuthUser();
  const { summary, requested, loading, error, reload } = usePromoPlayThrough(
    clubId,
    user?.id,
    cashoutRequested,
    autoRefresh
  );
  useEffect(() => {
    onSummaryChange?.(summary);
  }, [summary, onSummaryChange]);
  if (!clubId || !user?.id) return null;
  if (!requested && !cashoutRequested && !autoRefresh)
    return (
      <button className="promo-progress__retry" type="button" onClick={() => void reload()}>
        Check Promo Progress
      </button>
    );
  if (loading && !summary)
    return (
      <p className="sc-copy" role="status">
        Reading Promo Progress...
      </p>
    );
  if (!requested)
    return (
      <p className="sc-copy" role="status">
        Reading Promo Progress...
      </p>
    );
  if (error || !summary)
    return (
      <p className="sc-copy" role="status">
        Promo Progress Is Unavailable.{' '}
        <button
          className="promo-progress__retry"
          type="button"
          onClick={() => {
            void reload();
          }}
        >
          Retry
        </button>
      </p>
    );
  const freshnessLabel = formatPromoFreshnessLabel(summary.computed_at, summary.refreshed_live);
  if (cashoutRequested) {
    const hasDetails = hasPromoRestrictionDetails(summary);
    const hasHold = hasSourceReviewHold(summary);
    if (!hasDetails && !hasHold) return null;
    return (
      <div>
        <PromoFeeBars summary={summary} />
        {hasHold && <PlayerSourceReviewDetails clubId={clubId} userId={user.id} />}
        <div className="promo-progress__refresh-bar" data-testid="promo-live-refresh-bar">
          <span className="promo-progress__updated" data-testid="promo-live-refresh-status">
            {loading ? 'Refreshing...' : freshnessLabel}
          </span>
          <button
            className="promo-progress__retry"
            type="button"
            disabled={loading}
            aria-label="Refresh Promo Progress"
            onClick={() => void reload()}
          >
            Refresh
          </button>
        </div>
      </div>
    );
  }
  return (
    <div>
      {hasPromoRestrictionDetails(summary) ? (
        <>
          <PromoPlayThroughFigure summary={summary} />
          {(summary.next_unlock_chips ?? 0) > 0 && (
            <p className="promo-progress__next-line" data-testid="promo-next-unlock-line">
              <strong>{formatWalletChips(summary.next_unlock_fees ?? 0)}</strong> More In Fees
              Unlocks <strong>{formatWalletChips(summary.next_unlock_chips ?? 0)}</strong>
            </p>
          )}
        </>
      ) : (
        <p role="status">No Current Promo Restrictions.</p>
      )}
      {hasSourceReviewHold(summary) ? (
        <PlayerSourceReviewDetails clubId={clubId} userId={user.id} />
      ) : (
        <GiveUpPromo clubId={clubId} summary={summary} onDone={() => void reload()} />
      )}
      <div className="promo-progress__refresh-bar" data-testid="promo-live-refresh-bar">
        <span className="promo-progress__updated" data-testid="promo-live-refresh-status">
          {loading ? 'Refreshing...' : freshnessLabel}
        </span>
        <button
          className="promo-progress__retry"
          type="button"
          disabled={loading}
          onClick={() => void reload()}
        >
          Refresh Promo Progress
        </button>
      </div>
    </div>
  );
}
