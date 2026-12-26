import type { PromoPlayThroughSummary } from '../services/PromoPlayThroughService';

type VisibilitySummary = Pick<
  PromoPlayThroughSummary,
  'locked' | 'fee_target' | 'fee_progress' | 'fee_remaining'
> & {
  expired_locked?: number;
  wallet_locked?: number;
  wallet_profit_locked?: number;
  agent_locked?: number;
  agent_profit_locked?: number;
  profit_locked?: number;
  profit_fee_target?: number;
  profit_fee_progress?: number;
  profit_fee_remaining?: number;
  winnings_fee_target?: number | null;
  winnings_fee_progress?: number | null;
  winnings_fee_remaining?: number | null;
  integrity_held?: number;
  agent_integrity_held?: number;
  integrity_total_held?: number;
};

/** A completed or exhausted grant never leaves a progress meter behind. */
export function hasActivePromoPlayThrough(summary: VisibilitySummary): boolean {
  return (
    summary.locked > (summary.expired_locked ?? 0) &&
    summary.fee_target > 0 &&
    summary.fee_remaining > 0
  );
}

export function activePromoPercent(summary: VisibilitySummary): number {
  if (!hasActivePromoPlayThrough(summary)) return 0;
  // Rounded database percentages can reach 100 before the final fraction is earned.
  return Math.min(
    99.99,
    Math.max(0, Math.floor((summary.fee_progress / summary.fee_target) * 10000) / 100)
  );
}

/** Only the authoritative restrictions in this wallet justify a second balance. */
export function hasPromoWithdrawalRestriction(summary: VisibilitySummary): boolean {
  return (summary.wallet_locked ?? 0) > 0 || (summary.wallet_profit_locked ?? 0) > 0;
}

export function hasAgentPromoWithdrawalRestriction(summary: VisibilitySummary): boolean {
  return (summary.agent_locked ?? 0) > 0 || (summary.agent_profit_locked ?? 0) > 0;
}

export function hasActivePromoProfit(summary: VisibilitySummary): boolean {
  return (
    (summary.profit_locked ?? 0) > 0 &&
    (summary.profit_fee_target ?? 0) > 0 &&
    (summary.profit_fee_remaining ?? 0) > 0
  );
}

/**
 * The fees for winnings. `separate` is the 2x alone, from the winnings_* fields.
 * The profit_* fields count the 4x of the free chips in the same total; they
 * answer only for a database that does not send the others yet.
 */
export function promoWinningsFees(summary: VisibilitySummary): {
  target: number;
  progress: number;
  remaining: number;
  separate: boolean;
} {
  const {
    winnings_fee_target: target,
    winnings_fee_progress: progress,
    winnings_fee_remaining: remaining,
  } = summary;
  if (target != null && progress != null && remaining != null)
    return { target, progress, remaining, separate: true };
  return {
    target: summary.profit_fee_target ?? 0,
    progress: summary.profit_fee_progress ?? 0,
    remaining: summary.profit_fee_remaining ?? 0,
    separate: false,
  };
}

export function activePromoProfitPercent(summary: VisibilitySummary): number {
  if (!hasActivePromoProfit(summary)) return 0;
  const { progress, target } = promoWinningsFees(summary);
  if (target <= 0) return 0;
  return Math.min(99.99, Math.max(0, Math.floor((progress / target) * 10000) / 100));
}

export function sourceReviewHeld(summary: VisibilitySummary): number {
  return Math.max(
    summary.integrity_total_held ?? 0,
    (summary.integrity_held ?? 0) + (summary.agent_integrity_held ?? 0)
  );
}

export function hasPromoRestrictionDetails(summary: VisibilitySummary): boolean {
  return (
    hasActivePromoPlayThrough(summary) ||
    hasActivePromoProfit(summary) ||
    hasPromoWithdrawalRestriction(summary) ||
    hasAgentPromoWithdrawalRestriction(summary) ||
    (summary.expired_locked ?? 0) > 0 ||
    sourceReviewHeld(summary) > 0
  );
}
