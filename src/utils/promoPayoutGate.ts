/**
 * What a person looking at a promo cashout is told BEFORE they tap anything:
 * who decides it and when it can be paid. The server owns both rules; these
 * words only repeat them, so nobody meets them as a refusal.
 */
import type { PlayerCashoutTimeline } from '../services/PromoPlayThroughService';
import { formatWalletChips } from './format';
export interface PromoPayoutFacts {
  isPromoOnly?: boolean;
  canDecide?: boolean;
  payoutOpensAt?: string | null;
}

export type PromoPayoutGate =
  /** An ordinary request, or a promo one this person may approve now. */
  | { state: 'open' }
  /** Someone else decides: the club owner, co-owner or admin. */
  | { state: 'owner'; title: string; payout: string }
  /** This person decides it and may decline now, but not approve yet. */
  | { state: 'waiting'; title: string; payout: string };

/** A malformed or missing date is unknown, never an invented one. */
export function parsePayoutOpensAt(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

/**
 * "January 15", read in UTC so a payout opens on the same day for every viewer.
 * Midnight on the 15th anywhere in the Americas is still the 15th in UTC, while
 * a western clock would print the 14th for a UTC one.
 */
export function promoPayoutDay(payoutOpensAt: string | null | undefined): string | null {
  const opens = parsePayoutOpensAt(payoutOpensAt);
  return opens
    ? new Date(opens).toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
        timeZone: 'UTC',
      })
    : null;
}

export function promoPayoutLabel(
  payoutOpensAt: string | null | undefined,
  now: number = Date.now()
): string {
  const day = promoPayoutDay(payoutOpensAt);
  if (!day) return 'Pays 15th Of Month';
  return `${Date.parse(payoutOpensAt as string) > now ? 'Payout Opens' : 'Payout Opened'} ${day}`;
}

export function promoPayoutGate(
  facts: PromoPayoutFacts,
  now: number = Date.now()
): PromoPayoutGate {
  const opens = parsePayoutOpensAt(facts.payoutOpensAt);
  if (facts.isPromoOnly !== true && !opens) return { state: 'open' };
  const payout = promoPayoutLabel(opens, now);
  if (facts.canDecide !== true) return { state: 'owner', title: 'Owner Approval Required', payout };
  if (opens && Date.parse(opens) > now)
    return { state: 'waiting', title: 'Approval Is Not Open Yet', payout };
  return { state: 'open' };
}

/** Why he may not request anything yet, in one sentence; null when his promo does not stop him. */
export function promoFeesFirstLine(
  timeline: Pick<PlayerCashoutTimeline, 'promoFeesFirst' | 'promoReceived'> | null
): string | null {
  const fees = timeline?.promoFeesFirst ?? 0;
  if (fees <= 0) return null;
  const received = timeline?.promoReceived ?? 0;
  return `Pay ${formatWalletChips(fees)} More In Fees On Your Free Chips Before You Can Cash Out${
    received > 0
      ? `. Your Target Is 4 Times All ${formatWalletChips(received)} Promo Chips Received. Deposits Do Not Reduce It`
      : ''
  }.`;
}
