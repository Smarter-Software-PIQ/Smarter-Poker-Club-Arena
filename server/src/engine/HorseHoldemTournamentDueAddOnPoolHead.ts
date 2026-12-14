/**
 * THE HEAD IN A TOURNAMENT ALL-IN PRICE, PRICED ON THE POOL THE SEATED FIELD IS DUE
 * (holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool, default OFF; lane lead-20 worker bounty3, 2026-12-13).
 * The successor of holdemTournamentBountyHeadIsPricedOnTheCommittedPool (#13367, graded NOT MET): the same head
 * arithmetic, with the chip priced on the committed pool PLUS the add-ons the seated entries are due at the measured rate,
 * and those add-ons' chips counted in play (HorseTournamentDueAddOns). The re-jam a covered player made is read from the
 * measured re-jam range (wired in HorseLogic; this file is the head arithmetic only).
 *
 * Root causes: docs/horse-root-causes.d/the-committed-pool-misses-the-add-ons-the-seated-field-is-due.md (a free-buy PKO's
 * prize pool is add-ons only, taken when entry ends: the committed pool is 0.00 for the whole rebuy period and the head
 * came out a median 1.226 times too large) and its predecessors'.
 *
 * Pure: no clock, no random draw, no identity read, no I/O.
 *
 *   head in chips = cash the knockout pays now / cash value of one chip
 *   cash value of one chip = (pricing prize pool + bounty money still in play) / (chips in play + due add-on chips)
 *
 *  - PKO: the cash paid now is HALF the head; the half added to the Horse's own head is NOT counted. Flat knockout: the
 *    whole head. Mystery bounty: the mean of the chests still unopened, only while the bounty period is active.
 *  - Bounty money still in play: the mean live head times the players left; mystery: unopened chests times their mean.
 *  - The Horse must COVER the player (its chips this hand at least his). Otherwise no head.
 *  - A figure that cannot be read (no trusted context, no pricing pool, no due add-on chips, no chips in play, a
 *    satellite) gives NO head: the price is then exactly the chip price.
 *
 * The pricing pool is a DERIVED figure used only to price a Horse decision; no payout ever reads it.
 *
 * A decision the chip-only chart owns (the Nash caller table, the open-jam chart) changes only where
 * min(chip EV, 0) + head EV > 0: the head has to pay for it.
 */

/** What the price reads of the tournament context (TournamentBrainContext; a replay installs the same fields). */
export interface DueHeadContext {
  readonly isPko?: boolean;
  readonly isBounty?: boolean;
  readonly isMysteryBounty?: boolean;
  readonly mysteryBountyStage?: 'none' | 'pending' | 'active' | 'complete';
  readonly satellite?: boolean;
  readonly bountyByUser?: Readonly<Record<string, number>>;
  readonly meanBountyCents?: number;
  readonly mysteryMeanCents?: number;
  readonly mysteryChestsLeft?: number;
  /** HorseTournamentDueAddOns.dueAddOnPricingPoolCents: the committed regular prize pool plus the add-ons the seated
   *  field is due at the measured rate (a derived pricing figure, never paid). */
  readonly dueAddOnPricingPoolCents?: number | null;
  /** The chips of those due add-ons (added to the chips in play). */
  readonly dueAddOnChips?: number | null;
  readonly playersLeft?: number;
  readonly stacks?: readonly number[];
  readonly avgStackChips?: number | null;
}

export type DueHeadKind = 'pko' | 'flat' | 'mystery';

export interface DueHeadValue {
  readonly kind: DueHeadKind;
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
export function dueHeadKind(t: DueHeadContext | null | undefined): DueHeadKind | null {
  if (!t || t.satellite === true) return null;
  if (t.isMysteryBounty === true) return t.mysteryBountyStage === 'active' ? 'mystery' : null;
  if (t.isPko === true) return 'pko';
  if (t.isBounty === true) return 'flat';
  return null;
}

/** Chips in play: every live stack the context lists, else the average stack times the players left; 0 = unreadable. */
function chipsInPlay(t: DueHeadContext): number {
  if (Array.isArray(t.stacks) && t.stacks.length > 0) {
    let sum = 0;
    for (const s of t.stacks) if (fin(s) && s > 0) sum += s;
    if (sum > 0) return sum;
  }
  if (fin(t.avgStackChips) && t.avgStackChips > 0 && fin(t.playersLeft) && t.playersLeft > 0)
    return t.avgStackChips * t.playersLeft;
  return 0;
}

/** The cash value of one chip, cents: (pricing prize pool + bounty money still in play) / (chips in play + the chips of
 *  the due add-ons). Null when a figure is unreadable. */
export function dueHeadCentsPerChip(t: DueHeadContext | null | undefined): number | null {
  const kind = dueHeadKind(t);
  if (!t || kind === null) return null;
  const prize = t.dueAddOnPricingPoolCents;
  if (!fin(prize) || prize < 0) return null;
  const dueChips = t.dueAddOnChips;
  if (!fin(dueChips) || dueChips < 0) return null;
  let remaining: number;
  if (kind === 'mystery') {
    if (!fin(t.mysteryChestsLeft) || !fin(t.mysteryMeanCents)) return null;
    remaining = Math.max(0, t.mysteryChestsLeft) * Math.max(0, t.mysteryMeanCents);
  } else {
    if (!fin(t.meanBountyCents) || !fin(t.playersLeft)) return null;
    remaining = Math.max(0, t.meanBountyCents) * Math.max(0, t.playersLeft);
  }
  const live = chipsInPlay(t);
  if (!(live > 0)) return null;
  const chips = live + dueChips;
  if (!(chips > 0) || !(prize + remaining > 0)) return null;
  return (prize + remaining) / chips;
}

/**
 * The head the Horse wins by knocking `target` out, in chips. Null: no head (not a live-bounty event, the Horse does
 * not cover him, he carries no head, or a figure is unreadable).
 */
export function dueHeadChips(input: {
  readonly tournament: DueHeadContext | null | undefined;
  readonly targetUserId: string | undefined;
  readonly heroTotalChips: number;
  readonly targetTotalChips: number;
}): DueHeadValue | null {
  const t = input.tournament;
  const kind = dueHeadKind(t);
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
  const centsPerChip = dueHeadCentsPerChip(t);
  if (centsPerChip === null || !(centsPerChip > 0)) return null;
  const chips = cashCents / centsPerChip;
  if (!fin(chips) || !(chips > 0)) return null;
  return { kind, cashCents, centsPerChip, chips };
}

/**
 * A decision the chip-only chart owns: the head changes the chart's fold only where min(chip EV, 0) + head EV > 0
 * (see the file header). `chipEv` is the model's chip EV of the call or jam against folding, `headEv` the head's.
 */
export function dueHeadCarriesChartFold(chipEv: number, headEv: number): boolean {
  if (!fin(chipEv) || !fin(headEv) || !(headEv > 0)) return false;
  return Math.min(chipEv, 0) + headEv > 0;
}

/** One player still to act behind a first-in jam, as the jam price reads him. */
export interface DueHeadJamCaller {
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

export interface DueHeadJamPrice {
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
export function priceDueHeadOpenJam(args: {
  readonly pot: number;
  readonly heroBet: number;
  readonly bubbleFactor: number;
  readonly callers: readonly DueHeadJamCaller[];
}): DueHeadJamPrice | null {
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
  return { chipEv, headEv, headChips, jam: dueHeadCarriesChartFold(chipEv, headEv) };
}

/** The band of a head in big blinds, for the per-hand record (the receipt names the band of the value used). */
export type DueHeadBand = 'under_2bb' | '2_to_5bb' | '5_to_10bb' | '10bb_plus';
export function dueHeadBand(headChips: number, bigBlind: number): DueHeadBand {
  const bb = bigBlind > 0 ? headChips / bigBlind : 0;
  return bb < 2 ? 'under_2bb' : bb < 5 ? '2_to_5bb' : bb < 10 ? '5_to_10bb' : '10bb_plus';
}
