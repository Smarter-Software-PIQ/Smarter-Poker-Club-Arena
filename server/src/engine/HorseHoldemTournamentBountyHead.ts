/**
 * THE HEAD IN A TOURNAMENT ALL-IN PRICE (holdemTournamentAllInPriceCountsTheBounty, default OFF; lane lead-20 worker
 * nlh-bountycall, 2026-12-13).
 *
 * Root cause (docs/horse-root-causes.d/a-knockout-was-worth-nothing-in-a-tournament-all-in-price.md): in a PKO, a flat
 * knockout or a mystery bounty event after the bounty period starts, the Horse that knocks a player out is paid cash for
 * it. The all-in call price (HorseHoldemTournamentAllInCall.priceAllInCall) took that cash only under two bundled OFF
 * options, the chip-only Nash caller table and the chip-only open-jam chart never took it, so a covering Horse folded
 * calls and jams the price of the head makes profitable.
 *
 * This file is the arithmetic only (pure: no clock, no random draw, no identity read, no I/O):
 *
 *   head in chips = cash the knockout pays now / cash value of one chip
 *   cash value of one chip = (regular prize pool + bounty money still in play) / chips in play
 *
 *  - PKO: the cash paid now is HALF the head. The other half is added to the Horse's own head; it is NOT counted (it
 *    is paid only to whoever later knocks the Horse out, or to the Horse if it wins the event, and nothing in the
 *    engine values a Horse's own head).
 *  - Flat knockout: the whole head.
 *  - Mystery bounty: the mean of the chests still unopened, and only while the bounty period is active; before it
 *    begins (and after it completes) there is no head.
 *  - Bounty money still in play: the mean live head times the players left (every live player of a PKO or flat
 *    knockout holds a head; the context lists only heads above zero, so the product never understates it), and for a
 *    mystery event the unopened chests times their mean. NOT `bountyPoolCents` (tournaments.bounty_pool), which is
 *    everything ever collected and never shrinks.
 *  - The Horse must COVER the player (its chips this hand at least his). Otherwise no head.
 *  - A figure that cannot be read (no trusted context, no chips in play, no pools, a satellite) gives NO head: the
 *    price is then exactly the chip price. Nothing is guessed, and there is no fallback to a buy-in share.
 *
 * Two rules for where the head joins a decision live in HorseLogic.ts; the second is here because it is arithmetic:
 * a decision the chip-only chart owns (the Nash caller table, the open-jam chart) changes only where
 * min(chip EV, 0) + head EV > 0. The chart says the chip EV of its fold is not above zero, so a model that
 * disagrees with the chart can never carry a call or a jam by itself: the head has to pay for it.
 */

/** What the price reads of the tournament context (TournamentBrainContext; a replay installs the same fields). */
export interface BountyHeadContext {
  readonly isPko?: boolean;
  readonly isBounty?: boolean;
  readonly isMysteryBounty?: boolean;
  readonly mysteryBountyStage?: 'none' | 'pending' | 'active' | 'complete';
  readonly satellite?: boolean;
  readonly bountyByUser?: Readonly<Record<string, number>>;
  readonly meanBountyCents?: number;
  readonly mysteryMeanCents?: number;
  readonly mysteryChestsLeft?: number;
  readonly prizePoolCents?: number;
  readonly playersLeft?: number;
  readonly stacks?: readonly number[];
  readonly avgStackChips?: number | null;
}

export type BountyHeadKind = 'pko' | 'flat' | 'mystery';

export interface BountyHeadValue {
  readonly kind: BountyHeadKind;
  /** The cash the knockout pays now, cents. */
  readonly cashCents: number;
  /** (regular prize pool + bounty money still in play) / chips in play. */
  readonly centsPerChip: number;
  /** cashCents / centsPerChip. */
  readonly chips: number;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The kind of live head this event pays right now, or null (not a bounty event, a satellite, a mystery event whose
 *  bounty period is not active). */
export function bountyHeadKind(t: BountyHeadContext | null | undefined): BountyHeadKind | null {
  if (!t || t.satellite === true) return null;
  if (t.isMysteryBounty === true) return t.mysteryBountyStage === 'active' ? 'mystery' : null;
  if (t.isPko === true) return 'pko';
  if (t.isBounty === true) return 'flat';
  return null;
}

/** Chips in play: every live stack the context lists, else the average stack times the players left; 0 = unreadable. */
function chipsInPlay(t: BountyHeadContext): number {
  if (Array.isArray(t.stacks) && t.stacks.length > 0) {
    let sum = 0;
    for (const s of t.stacks) if (fin(s) && s > 0) sum += s;
    if (sum > 0) return sum;
  }
  if (fin(t.avgStackChips) && t.avgStackChips > 0 && fin(t.playersLeft) && t.playersLeft > 0)
    return t.avgStackChips * t.playersLeft;
  return 0;
}

/** The cash value of one chip, cents: (regular prize pool + bounty money still in play) / chips in play. Null when a
 *  figure is unreadable. */
export function bountyHeadCentsPerChip(t: BountyHeadContext | null | undefined): number | null {
  const kind = bountyHeadKind(t);
  if (!t || kind === null) return null;
  const prize = t.prizePoolCents;
  if (!fin(prize) || prize < 0) return null;
  let remaining: number;
  if (kind === 'mystery') {
    if (!fin(t.mysteryChestsLeft) || !fin(t.mysteryMeanCents)) return null;
    remaining = Math.max(0, t.mysteryChestsLeft) * Math.max(0, t.mysteryMeanCents);
  } else {
    if (!fin(t.meanBountyCents) || !fin(t.playersLeft)) return null;
    remaining = Math.max(0, t.meanBountyCents) * Math.max(0, t.playersLeft);
  }
  const chips = chipsInPlay(t);
  if (!(chips > 0) || !(prize + remaining > 0)) return null;
  return (prize + remaining) / chips;
}

/**
 * The head the Horse wins by knocking `target` out, in chips. Null: no head (not a live-bounty event, the Horse does
 * not cover him, he carries no head, or a figure is unreadable).
 */
export function bountyHeadChips(input: {
  readonly tournament: BountyHeadContext | null | undefined;
  readonly targetUserId: string | undefined;
  readonly heroTotalChips: number;
  readonly targetTotalChips: number;
}): BountyHeadValue | null {
  const t = input.tournament;
  const kind = bountyHeadKind(t);
  if (!t || kind === null) return null;
  if (!fin(input.heroTotalChips) || !fin(input.targetTotalChips) || !(input.targetTotalChips > 0))
    return null;
  if (!(input.heroTotalChips >= input.targetTotalChips - 1e-9)) return null;
  let cashCents: number;
  if (kind === 'mystery') {
    if (!fin(t.mysteryChestsLeft) || !(t.mysteryChestsLeft > 0)) return null;
    cashCents = fin(t.mysteryMeanCents) ? Math.max(0, t.mysteryMeanCents) : 0;
  } else {
    const head =
      input.targetUserId !== undefined &&
      t.bountyByUser &&
      Object.prototype.hasOwnProperty.call(t.bountyByUser, input.targetUserId)
        ? t.bountyByUser[input.targetUserId]
        : undefined;
    if (!fin(head) || !(head > 0)) return null;
    cashCents = kind === 'pko' ? head * 0.5 : head;
  }
  if (!(cashCents > 0)) return null;
  const centsPerChip = bountyHeadCentsPerChip(t);
  if (centsPerChip === null || !(centsPerChip > 0)) return null;
  const chips = cashCents / centsPerChip;
  if (!fin(chips) || !(chips > 0)) return null;
  return { kind, cashCents, centsPerChip, chips };
}

/**
 * A decision the chip-only chart owns: the head changes the chart's fold only where min(chip EV, 0) + head EV > 0
 * (see the file header). `chipEv` is the model's chip EV of the call or jam against folding, `headEv` the head's.
 */
export function bountyHeadCarriesChartFold(chipEv: number, headEv: number): boolean {
  if (!fin(chipEv) || !fin(headEv) || !(headEv > 0)) return false;
  return Math.min(chipEv, 0) + headEv > 0;
}

/** One player still to act behind a first-in jam, as the jam price reads him. */
export interface BountyHeadJamCaller {
  /** The probability he calls the jam (the width of his first-caller range). */
  readonly callProbability: number;
  /** The Horse's equity against that range. */
  readonly equity: number;
  /** The chips the two contest: the smaller of the Horse's chips this hand and his. */
  readonly effective: number;
  /** His chips already in the pot this street (a posted blind). */
  readonly bet: number;
  /** The head the Horse wins by knocking him out, chips (0: not covered, or none). */
  readonly headChips: number;
}

export interface BountyHeadJamPrice {
  /** Chip EV of the jam against folding, losses weighted by the bubble factor. */
  readonly chipEv: number;
  /** The heads' EV: for each caller, P(he is the first caller) x equity x his head. */
  readonly headEv: number;
  /** The largest head counted, chips (the per-hand record's band). */
  readonly headChips: number;
  readonly jam: boolean;
}

/**
 * THE FIRST-IN JAM WITH THE HEAD. Callers in the order they act; the first caller is priced (an overcall is not: it
 * adds chips to win and takes equity, and the chip EV is capped at zero below anyway). Fold = 0.
 *   chip EV = P(nobody calls) x pot + sum_j P(j first) x [eq_j x (pot + eff_j - bet_j) - BF x (1 - eq_j) x (eff_j - heroBet)]
 *   head EV = sum_j P(j first) x eq_j x head_j
 * The jam replaces the chart's fold only where min(chip EV, 0) + head EV > 0.
 */
export function priceBountyHeadOpenJam(args: {
  readonly pot: number;
  readonly heroBet: number;
  readonly bubbleFactor: number;
  readonly callers: readonly BountyHeadJamCaller[];
}): BountyHeadJamPrice | null {
  const { pot, heroBet, callers } = args;
  if (!fin(pot) || !(pot > 0) || !fin(heroBet) || heroBet < 0 || callers.length === 0) return null;
  const bf = fin(args.bubbleFactor) && args.bubbleFactor >= 1 ? args.bubbleFactor : 1;
  let nobody = 1;
  let chipEv = 0;
  let headEv = 0;
  let headChips = 0;
  for (const c of callers) {
    if (!fin(c.callProbability) || !fin(c.equity) || !fin(c.effective) || !fin(c.bet)) return null;
    const p = Math.max(0, Math.min(1, c.callProbability));
    const eq = Math.max(0, Math.min(1, c.equity));
    const first = nobody * p;
    const head = fin(c.headChips) && c.headChips > 0 ? c.headChips : 0;
    chipEv +=
      first *
      (eq * (pot + Math.max(0, c.effective - c.bet)) -
        bf * (1 - eq) * Math.max(0, c.effective - heroBet));
    headEv += first * eq * head;
    if (first > 0 && head > headChips) headChips = head;
    nobody *= 1 - p;
  }
  chipEv += nobody * pot;
  return { chipEv, headEv, headChips, jam: bountyHeadCarriesChartFold(chipEv, headEv) };
}

/** The band of a head in big blinds, for the per-hand record (the receipt names the band of the value used). */
export type BountyHeadBand = 'under_2bb' | '2_to_5bb' | '5_to_10bb' | '10bb_plus';
export function bountyHeadBand(headChips: number, bigBlind: number): BountyHeadBand {
  const bb = bigBlind > 0 ? headChips / bigBlind : 0;
  return bb < 2 ? 'under_2bb' : bb < 5 ? '2_to_5bb' : bb < 10 ? '5_to_10bb' : '10bb_plus';
}
