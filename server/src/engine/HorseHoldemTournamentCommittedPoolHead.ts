/**
 * THE HEAD IN A TOURNAMENT ALL-IN PRICE, PRICED ON THE COMMITTED POOL
 * (holdemTournamentBountyHeadIsPricedOnTheCommittedPool, default OFF; lane lead-20 worker nlh-bountycall, 2026-12-13).
 * The successor of holdemTournamentAllInPriceCountsTheBounty (#13363, graded NOT MET): the same rule, with the chip
 * priced on the pool the purchases already taken owe (HorseTournamentCommittedPool), not on the pool credited so far.
 *
 * Root causes: docs/horse-root-causes.d/the-live-prize-pool-is-not-the-pool-that-is-paid-while-entry-is-open.md (a
 * free-buy PKO reports a prize pool of 0.00 until entry closes, so the predecessor's head came out a median 1.44 times
 * too large) and the predecessor's own (a knockout was worth nothing in a tournament all-in price).
 *
 * This file is the arithmetic only (pure: no clock, no random draw, no identity read, no I/O):
 *
 *   head in chips = cash the knockout pays now / cash value of one chip
 *   cash value of one chip = (COMMITTED regular prize pool + bounty money still in play) / chips in play
 *
 *  - PKO: the cash paid now is HALF the head; the half added to the Horse's own head is NOT counted (nothing in the
 *    engine values a Horse's own head). Flat knockout: the whole head. Mystery bounty: the mean of the chests still
 *    unopened, only while the bounty period is active.
 *  - Bounty money still in play: the mean live head times the players left; for a mystery event the unopened chests
 *    times their mean. NOT `bountyPoolCents`, which never shrinks. Bounty money is never part of the prize pool.
 *  - The Horse must COVER the player (its chips this hand at least his). Otherwise no head.
 *  - A figure that cannot be read (no trusted context, no committed pool, no chips in play, a satellite) gives NO
 *    head: the price is then exactly the chip price. There is no fallback to the credited pool.
 *
 * A decision the chip-only chart owns (the Nash caller table, the open-jam chart) changes only where
 * min(chip EV, 0) + head EV > 0: the head has to pay for it.
 */

/** What the price reads of the tournament context (TournamentBrainContext; a replay installs the same fields). */
export interface PoolHeadContext {
  readonly isPko?: boolean;
  readonly isBounty?: boolean;
  readonly isMysteryBounty?: boolean;
  readonly mysteryBountyStage?: 'none' | 'pending' | 'active' | 'complete';
  readonly satellite?: boolean;
  readonly bountyByUser?: Readonly<Record<string, number>>;
  readonly meanBountyCents?: number;
  readonly mysteryMeanCents?: number;
  readonly mysteryChestsLeft?: number;
  /** HorseTournamentCommittedPool: what the purchases taken already owe the regular prize pool. */
  readonly committedPrizePoolCents?: number | null;
  readonly playersLeft?: number;
  readonly stacks?: readonly number[];
  readonly avgStackChips?: number | null;
}

export type PoolHeadKind = 'pko' | 'flat' | 'mystery';

export interface PoolHeadValue {
  readonly kind: PoolHeadKind;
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
export function poolHeadKind(t: PoolHeadContext | null | undefined): PoolHeadKind | null {
  if (!t || t.satellite === true) return null;
  if (t.isMysteryBounty === true) return t.mysteryBountyStage === 'active' ? 'mystery' : null;
  if (t.isPko === true) return 'pko';
  if (t.isBounty === true) return 'flat';
  return null;
}

/** Chips in play: every live stack the context lists, else the average stack times the players left; 0 = unreadable. */
function chipsInPlay(t: PoolHeadContext): number {
  if (Array.isArray(t.stacks) && t.stacks.length > 0) {
    let sum = 0;
    for (const s of t.stacks) if (fin(s) && s > 0) sum += s;
    if (sum > 0) return sum;
  }
  if (fin(t.avgStackChips) && t.avgStackChips > 0 && fin(t.playersLeft) && t.playersLeft > 0)
    return t.avgStackChips * t.playersLeft;
  return 0;
}

/** The cash value of one chip, cents: (committed regular prize pool + bounty money still in play) / chips in play. Null when a
 *  figure is unreadable. */
export function poolHeadCentsPerChip(t: PoolHeadContext | null | undefined): number | null {
  const kind = poolHeadKind(t);
  if (!t || kind === null) return null;
  const prize = t.committedPrizePoolCents;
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
export function poolHeadChips(input: {
  readonly tournament: PoolHeadContext | null | undefined;
  readonly targetUserId: string | undefined;
  readonly heroTotalChips: number;
  readonly targetTotalChips: number;
}): PoolHeadValue | null {
  const t = input.tournament;
  const kind = poolHeadKind(t);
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
  const centsPerChip = poolHeadCentsPerChip(t);
  if (centsPerChip === null || !(centsPerChip > 0)) return null;
  const chips = cashCents / centsPerChip;
  if (!fin(chips) || !(chips > 0)) return null;
  return { kind, cashCents, centsPerChip, chips };
}

/**
 * A decision the chip-only chart owns: the head changes the chart's fold only where min(chip EV, 0) + head EV > 0
 * (see the file header). `chipEv` is the model's chip EV of the call or jam against folding, `headEv` the head's.
 */
export function poolHeadCarriesChartFold(chipEv: number, headEv: number): boolean {
  if (!fin(chipEv) || !fin(headEv) || !(headEv > 0)) return false;
  return Math.min(chipEv, 0) + headEv > 0;
}

/** One player still to act behind a first-in jam, as the jam price reads him. */
export interface PoolHeadJamCaller {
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

export interface PoolHeadJamPrice {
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
export function pricePoolHeadOpenJam(args: {
  readonly pot: number;
  readonly heroBet: number;
  readonly bubbleFactor: number;
  readonly callers: readonly PoolHeadJamCaller[];
}): PoolHeadJamPrice | null {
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
  return { chipEv, headEv, headChips, jam: poolHeadCarriesChartFold(chipEv, headEv) };
}

/** The band of a head in big blinds, for the per-hand record (the receipt names the band of the value used). */
export type PoolHeadBand = 'under_2bb' | '2_to_5bb' | '5_to_10bb' | '10bb_plus';
export function poolHeadBand(headChips: number, bigBlind: number): PoolHeadBand {
  const bb = bigBlind > 0 ? headChips / bigBlind : 0;
  return bb < 2 ? 'under_2bb' : bb < 5 ? '2_to_5bb' : bb < 10 ? '5_to_10bb' : '10bb_plus';
}
