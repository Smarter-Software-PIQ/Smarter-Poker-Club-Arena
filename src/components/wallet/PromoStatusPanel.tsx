import './PromoPlayThroughProgress.css';
import { type ReactNode } from 'react';
import { ArenaReadings } from '../ops/ArenaOps';
import { PromoRulesInlineLink } from '../legal/PromoRulesInlineLink';
import type { PromoStatus } from '../../services/PromoStatusService';
import { chips, dateLabel, daysLabel, promoFacts } from '../../utils/promoStatusFacts';
import { sourceReviewHeld } from '../../utils/promoPlayThroughVisibility';
import './PromoStatusPanel.css';

function Meter({
  title,
  paid,
  goal,
  left,
  percent,
  foot,
}: {
  title: string;
  paid?: number;
  goal?: number;
  left?: number;
  percent?: number;
  foot?: string;
}) {
  const value =
    percent ??
    (!left ? 100 : goal ? Math.min(99.99, Math.floor(((paid ?? 0) * 10000) / goal) / 100) : 0);
  return (
    <div className="ps-meter">
      <div>
        <b>{title}</b>
        <span>{value}%</span>
      </div>
      <div
        className="promo-bar__track"
        role="progressbar"
        aria-label={title}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span className="promo-bar__fill" style={{ width: value + '%' }} />
      </div>
      {foot ? (
        <small>{foot}</small>
      ) : (
        <div>
          <small>
            {chips(paid)} Of {chips(goal)} Chips In Fees
          </small>
          <b>{chips(left)} Left</b>
        </div>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ps-line">
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

export function PromoStatusPanel({
  status: s,
  children,
}: {
  status: PromoStatus;
  children?: ReactNode;
}) {
  if (!s.verified)
    return (
      <p role="alert">
        Verification Required. Promo Records Do Not Reconcile. Refresh Before Relying On These
        Figures.
      </p>
    );
  const f = promoFacts(s);
  const amount = (n: number | null) => (n == null ? 'Unavailable' : chips(n) + ' Chips');
  return (
    <section className="promo-status arena-workspace" aria-label="Promo Cash Out Status">
      <div className="ps-title" data-ready={(s.available_now ?? 0) > 0} role="status">
        {f.title}
      </div>
      <ArenaReadings
        label="Promo Summary"
        readings={[
          {
            id: 'chips',
            label: 'Pending Promo Chips',
            value: chips(s.locked),
            sub: chips(s.promo_received) + ' Received',
            tone: 'live',
          },
          {
            id: 'fees',
            label: 'Total Fees Left',
            value: chips(s.total_fees_remaining),
            sub: 'Promo + Winnings',
            tone: s.total_fees_remaining ? 'attention' : 'live',
          },
          {
            id: 'age',
            label: 'Account Age Wait',
            value: s.account_age_eligible_at ? daysLabel(f.ageDays) : 'No Wait',
            sub: dateLabel(s.account_age_eligible_at),
          },
          {
            id: 'payout',
            label: 'Earliest Promo Payout',
            value: f.payoutDays == null ? 'No Date' : daysLabel(f.payoutDays),
            sub: dateLabel(s.payout_opens_at),
          },
        ]}
      />
      <small>
        Promo Payout Requires All Conditions And Approval. You Can Play Before Cash Out.
      </small>
      {!!s.expired_locked && (
        <p role="alert">Includes {chips(s.expired_locked)} Expired Chips Awaiting Return.</p>
      )}
      {s.fee_target > 0 && (
        <Meter
          title="Promo Fees"
          paid={s.fee_progress}
          goal={s.fee_target}
          left={s.fee_remaining}
        />
      )}
      {!!s.winnings_fee_target && (
        <Meter
          title="Winnings Fees"
          paid={s.winnings_fee_progress ?? undefined}
          goal={s.winnings_fee_target}
          left={s.winnings_fee_remaining ?? undefined}
        />
      )}
      {s.account_age_eligible_at && (
        <Meter
          title="Account Age"
          percent={f.agePercent}
          foot={
            f.ageDays
              ? daysLabel(f.ageDays) + ' Remaining · ' + dateLabel(s.account_age_eligible_at)
              : 'Age Requirement Met'
          }
        />
      )}
      <details>
        <summary>Cash Out Checklist · {f.checks.filter((c) => !c.met).length} Outstanding</summary>
        {f.checks.map((c) => (
          <Row key={c.name} label={(c.met ? '✓ ' : '○ ') + c.name}>
            {c.info}
          </Row>
        ))}
        <small>
          The Payout Date Applies To Payment. A Request May Be Submitted Earlier. Winnings Fees
          Apply To Restricted Winnings.
        </small>
        <Row label="Next Return Of Unplayed Chips">{dateLabel(s.next_expiry_at)}</Row>
      </details>
      <details>
        <summary>Balance And Cash Out Limits</summary>
        <Row label="Player Wallet">{chips(s.wallet)}</Row>
        <Row label="Pending In Player Wallet">{chips(s.wallet_locked)}</Row>
        <Row label="Restricted Player Winnings">{chips(s.wallet_profit_locked)}</Row>
        {s.agent_wallet != null && (
          <>
            <Row label="Agent Wallet">{chips(s.agent_wallet)}</Row>
            <Row label="Pending In Agent Wallet">{chips(s.agent_locked)}</Row>
            <Row label="Restricted Agent Winnings">{chips(s.agent_profit_locked)}</Row>
            <Row label="Agent Wallet Available">{chips(s.agent_cashable)}</Row>
          </>
        )}
        <Row label="Held For Review">{chips(sourceReviewHeld(s))}</Row>
        <Row label="Withdrawable Balance">{chips(s.cashable)} Chips</Row>
        <Row label="Ordinary Cashable Chips">{chips(s.ordinary_cashable)}</Row>
        <Row label="Cashable Promo Portion">{chips(s.promo_cleared_due)}</Row>
        <Row label="Net Deposits">{chips(s.net_deposits)}</Row>

        {s.deposit_balance == null && (
          <small>
            Deposits And Unrestricted Winnings Share One Balance. Net Deposits Are Historical And
            Cannot Be Added To It.
          </small>
        )}
        <Row label="Minimum Cash Out">{chips(s.min_cashout)} Chips</Row>
        <Row label="Current Request Limit">
          {s.max_cashout_per_request ? chips(s.max_cashout_per_request) : 'No Cap'}
        </Row>
        <Row label="24 Hour Limit">
          {s.max_daily_cashout ? chips(s.max_daily_cashout) : 'No Cap'}
        </Row>
        <Row label="Used In Last 24 Hours">{chips(s.used_24h)}</Row>
        {s.promo_cap != null ? (
          <>
            <Row label="Lifetime Limit">{chips(s.promo_cap)}</Row>
            <Row label="Used">{chips(s.promo_used)}</Row>
            <Row label="Remaining">{chips(s.promo_remaining)}</Row>
            {s.cap_lifts_at_deposit != null && (
              <Row label="Net Deposits Needed To End Limit">
                {chips(s.cap_lifts_at_deposit)} Total
              </Row>
            )}
          </>
        ) : (
          <small>No Active Lifetime Limit</small>
        )}
      </details>
      <details>
        <summary>Cash Out Simulator</summary>
        <Row label="Available Cash Out Balance">{amount(s.available_now)}</Row>
        {s.total_fees_remaining > 0 && (
          <>
            {' '}
            <Row label="After Promo Fees">{chips(s.after_promo_fees)}</Row>
            <Row label="Cash Out After All Fees Are Paid">{amount(s.after_all_fees)}</Row>
          </>
        )}
        <Row label="After Temporary Restrictions Clear">{chips(s.after_all_restrictions)}</Row>
        <small>
          Uses The Current Player Wallet. Assumes No Further Spending. Permanent Limits Still Apply.
        </small>
      </details>
      {s.total_fees_remaining > 0 && (
        <details>
          <summary>Estimated Completion</summary>
          <Row label="Days Observed">{s.fee_days_30d ?? 'Unavailable'}</Row>
          <Row label="Average Fees Per Day">{chips(f.rate || null)}</Row>
          <Row label="Estimated Time For All Fees">
            {f.estimate ? daysLabel(f.estimate) : 'Insufficient Activity'}
          </Row>
          <Row label="Estimated Promo Payout">{f.estimatedPayout ?? 'Unavailable'}</Row>
          <Row label="Fees Per Day For Next Payout">{chips(f.neededPerDay)}</Row>
          <small>
            Based On Recent Qualifying Fees. Gameplay, Credits, Restrictions And Approval Can Change
            These Estimates.
          </small>
        </details>
      )}
      {children}
      <div className="ps-footer">
        <PromoRulesInlineLink label="How Promo Chips Work" className="promo-progress__rules-link" />
        <small>Updated {new Date(s.computed_at).toLocaleString()}</small>
      </div>
    </section>
  );
}
