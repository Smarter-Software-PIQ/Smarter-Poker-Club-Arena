/**
 * THE COMMITTED PRIZE POOL (2026-12-13, lane lead-20 worker nlh-bountycall; read by
 * holdemTournamentBountyHeadIsPricedOnTheCommittedPool, default OFF, and by nothing else).
 *
 * Root cause (docs/horse-root-causes.d/the-live-prize-pool-is-not-the-pool-that-is-paid-while-entry-is-open.md): while
 * entry is open the live context's prize pool (`TournamentBrainContext.prizePoolCents`) is the pool credited so far or the
 * advertised guarantee. A free-buy event is credited nothing until every entry window has closed (owner rule,
 * 2026-11-05), so a free-buy PKO reports 0.00 for its whole rebuy period; a guaranteed event reports the guarantee while
 * the entries already taken owe more. A price that converts money into chips with that figure prices a chip too low.
 *
 * This is the pool ALREADY OWED to the regular prize pool by the entries, rebuys and add-ons actually taken, from the
 * event's own terms. No forecast: an entry not yet taken adds nothing, so during open entry it still understates the
 * final pool (by how much is measured in the option's authority document). Bounty money is never in it (owner rule: the
 * prize pool and the bounty pool are separate). Pure arithmetic: no clock, no random draw, no I/O.
 *
 *   paid event      entry: buy-in less the bounty head; rebuy: its price less the fee less the head (the context's
 *                   purchase quote); add-on: its whole price (no fee, no head)
 *   free-buy event  no fee on anything; the entry is a 1-unit voucher (the rebuy price). With a bounty: every entry, rebuy (and in a mystery
 *                   event every add-on) gives its price less the head; a PKO or flat add-on gives its whole price.
 *                   Without a bounty: a guaranteed event counts only rebuys and add-ons (tickets add nothing to a
 *                   guaranteed pool), a non-guaranteed one counts the vouchers too
 *   guarantee       a floor only: the larger of the sum above and the guarantee; in a bounty event the guarantee is met
 *                   by prize and bounty money together, so the floor is the guarantee less the bounty money committed
 *   finalized       the credited pool, as written
 *
 * Checked against the pool actually paid on every completed event of the lane's cache (the rule's error is in the
 * authority document). Null: a figure the rule needs is unreadable, or the format has no such pool (a Spin's prize is
 * its multiplier).
 */
export interface CommittedPoolTerms {
  readonly format?: string | null;
  readonly freeBuy: boolean;
  readonly isPko: boolean;
  readonly isBounty: boolean;
  readonly isMysteryBounty: boolean;
  /** The entry's buy-in without its fee, cents (0 in a free-buy event). */
  readonly buyInCents: number | null;
  /** The head one entry or rebuy buys, cents (0: not a bounty event). */
  readonly bountyHeadCents: number;
  /** What one rebuy or re-entry costs, cents. */
  readonly recoveryCostCents: number | null;
  /** What one rebuy or re-entry adds to the regular prize pool, cents (price less fee less head). */
  readonly recoveryPrizeContributionCents: number | null;
  /** What one add-on costs, cents. */
  readonly addOnCostCents: number | null;
  readonly guaranteeCents: number;
  /** The pool credited so far (tournaments.prize_pool), cents. */
  readonly creditedPrizePoolCents: number;
  readonly finalized: boolean;
}

export interface CommittedPoolCounts {
  /** Players registered (first entries). */
  readonly entries: number;
  /** Rebuys and re-entries taken. */
  readonly recoveries: number;
  /** Add-ons taken. */
  readonly addOns: number;
}

const whole = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function committedPrizePoolCents(
  terms: CommittedPoolTerms,
  counts: CommittedPoolCounts
): number | null {
  if (terms.format === 'spin') return null;
  if (!whole(terms.creditedPrizePoolCents)) return null;
  if (terms.finalized) return terms.creditedPrizePoolCents;
  if (!whole(counts.entries) || !whole(counts.recoveries) || !whole(counts.addOns)) return null;
  if (!whole(terms.bountyHeadCents) || !whole(terms.guaranteeCents)) return null;
  const bountyEvent = terms.isPko || terms.isBounty || terms.isMysteryBounty;
  const head = bountyEvent ? terms.bountyHeadCents : 0;
  if (counts.recoveries > 0 && !terms.freeBuy && !whole(terms.recoveryPrizeContributionCents))
    return null;
  if (counts.addOns > 0 && !whole(terms.addOnCostCents)) return null;
  let recoveryPrize = terms.recoveryPrizeContributionCents ?? 0;
  const addOnCost = terms.addOnCostCents ?? 0;
  let entryPrize: number;
  let addOnPrize = addOnCost;
  let addOnHead = 0;
  if (terms.freeBuy) {
    const voucher =
      whole(terms.recoveryCostCents) && terms.recoveryCostCents > 0 ? terms.recoveryCostCents : 100;
    // a free-buy rebuy pays no fee: its whole price less the head (the paid events' quote takes a fee first)
    recoveryPrize = Math.max(0, voucher - head);
    if (head > 0) entryPrize = Math.max(0, voucher - head);
    else entryPrize = terms.guaranteeCents > 0 ? 0 : voucher;
    if (terms.isMysteryBounty && head > 0) {
      addOnHead = Math.min(addOnCost, head);
      addOnPrize = addOnCost - addOnHead;
    }
  } else {
    if (!whole(terms.buyInCents)) return null;
    entryPrize = Math.max(0, terms.buyInCents - head);
  }
  const owed =
    counts.entries * entryPrize + counts.recoveries * recoveryPrize + counts.addOns * addOnPrize;
  const bountyCommitted = head * (counts.entries + counts.recoveries) + addOnHead * counts.addOns;
  const floor = Math.max(0, terms.guaranteeCents - bountyCommitted);
  return Math.max(owed, floor);
}
