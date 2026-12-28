import type {
  PlayerCashoutTimeline,
  PromoPlayThroughSummary,
} from '../services/PromoPlayThroughService';
import { chipCents } from './cashierAmount';
import { formatWalletChips } from './format';
import { promoPayoutDay } from './promoPayoutGate';
import { promoWinningsFees } from './promoPlayThroughVisibility';

export interface CashOutAnswer {
  /** Chips he can ask for today. */
  now: number;
  /** One line each: when it is paid, or what it waits for. */
  lines: string[];
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    timeZone: 'America/Chicago',
    month: 'long',
    day: 'numeric',
  });

/** Why he may not request anything yet, in one sentence; null when his promo does not stop him. */
export function promoFeesFirstLine(timeline: PlayerCashoutTimeline | null): string | null {
  const fees = timeline?.promoFeesFirst ?? 0;
  if (fees <= 0) return null;
  const received = timeline?.promoReceived ?? 0;
  return `Pay ${formatWalletChips(fees)} More In Fees On Your Free Chips Before You Can Cash Out${
    received > 0 ? `, Or Deposit More Than The ${formatWalletChips(received)} You Received` : ''
  }.`;
}

/** How much this player can cash out, when he is paid, and what the rest still needs. */
export function cashOutAnswer(
  summary: PromoPlayThroughSummary,
  timeline: PlayerCashoutTimeline,
  at = Date.now()
): CashOutAnswer {
  const chips = formatWalletChips;
  const lines: string[] = [];
  const limit = timeline.promoOnlyRemainingCap ?? null;
  const most = limit === null ? summary.cashable : Math.min(summary.cashable, limit);
  const opens = timeline.accountAgeEligibleAt ? Date.parse(timeline.accountAgeEligibleAt) : NaN;
  const young = Number.isFinite(opens) && opens > at;
  const small = most < timeline.minCashout;
  const needs = chipCents(timeline.minCashout - most);
  const owes = promoFeesFirstLine(timeline);
  const now = owes || young || small || timeline.hasPendingRequest ? 0 : most;
  if (owes) lines.push(owes);

  if (timeline.hasPendingRequest) {
    const waiting = timeline.items.find((item) => item.status === 'pending');
    const paid = promoPayoutDay(waiting?.payoutOpensAt);
    lines.push(
      waiting
        ? `Your ${chips(waiting.amount)} Chip Cashout Is Waiting For ${paid ? `The Club Owner, Who Can Pay It From ${paid}` : 'Approval'}.`
        : 'A Cashout Is Already Waiting For Approval.'
    );
  } else if (most > 0) {
    if (young)
      lines.push(
        owes
          ? `Your First Cashout Opens ${day(timeline.accountAgeEligibleAt!)}.`
          : `${chips(most)} Chips Are Ready. Your First Cashout Opens ${day(timeline.accountAgeEligibleAt!)}.`
      );
    if (small)
      lines.push(
        `Your Club's Smallest Cashout Is ${chips(timeline.minCashout)}, So You Need ${chips(needs)} More.`
      );
    if (!small) {
      const own = timeline.ownCashableNow ?? null;
      const promoDay = promoPayoutDay(
        timeline.isPromoOnly ? timeline.payoutOpensAt : timeline.promoPartOpensAt
      );
      const free = own === null ? most : Math.min(own, most);
      if (timeline.isPromoOnly && promoDay)
        lines.push(`The Club Owner Approves It And Pays It From ${promoDay}.`);
      else if (promoDay && free < most)
        lines.push(
          free > 0
            ? `Up To ${chips(free)} Goes To Your Agent Any Day. More Than That Includes Promo Money, Paid From ${promoDay}.`
            : `It Includes Promo Money, So The Club Owner Approves It And Pays It From ${promoDay}.`
        );
      else lines.push('Your Agent Can Approve It Any Day.');
    }
  }
  if (summary.locked > 0 && !owes)
    lines.push(
      `${chips(summary.locked)} Free Chips Can Follow After ${chips(summary.fee_remaining)} More In Fees.`
    );
  if ((summary.profit_locked ?? 0) > 0)
    lines.push(
      `${chips(summary.profit_locked!)} You Won With Free Chips Can Follow After ${summary.locked > 0 || owes ? 'That And ' : ''}${chips(promoWinningsFees(summary).remaining)} More In Fees.`
    );
  if (lines.length === 0) lines.push('You Have No Chips To Cash Out.');
  return { now, lines };
}
