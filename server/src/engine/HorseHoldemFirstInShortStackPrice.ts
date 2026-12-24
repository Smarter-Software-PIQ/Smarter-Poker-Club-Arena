/**
 * HOLD'EM TOURNAMENTS: A SHORT STACK FIRST IN PRICES ALL THREE: FOLD, SMALL OPEN, SHOVE
 * (holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen and holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen,
 * both default OFF; PLO lead-24 worker firstin24, 2026-12-22; root cause:
 * docs/horse-root-causes.d/a-short-stack-first-in-never-priced-the-small-open.md).
 *
 * WHY. The push/fold chart answers "shove or fold". A hand it did not shove folded, and a hand it shoved never met the small
 * open. Really played hands (376,161 tournament hands, Dec 14-21 2026) say what that cost: a Horse covering everyone behind
 * shoved weak hands where the open earned 1.02 +/- 0.10 big blinds more, and folded hands whose open earned 0.75 +/- 0.04.
 *
 * WHAT. A small open and a shove are each priced from what really played ones earned (the table and its fit are in the repo):
 *   - chips against folding, by the hand class, the seat, the effective depth and whether the Horse covers everyone behind,
 *     with the error of that price;
 *   - the shares of the outcomes (nobody continues, the open is lost, stack lost, stack won, a part lost, a part won), so once
 *     entry is closed the same chips are valued as prize money, exactly (PrizeValue, shortfix24);
 *   - the knockout head of a covered player, for the share of hands that win his stack.
 * An action is compared only where it was REALLY PLAYED with that class in that cell; elsewhere the read says so
 * (FirstInWhyNot) and the answer stands. A price inside its own error (2 SE) decides nothing.
 * Pure: public stacks, seats, the payout ladder and the Horse's own cards. No identity, no random draw.
 */
import { FIRST_IN_SHORT_STACK_TABLE as TABLE } from './HorseHoldemFirstInShortStackPrice.data.js';
import { PrizeValue } from './HorseHoldemTournamentShortStackOpenJamPrize.js';

/** The effective depths (big blinds) at which the small open is compared: over MIN, at most MAX. */
export const FIRST_IN_MIN_BB = 10;
export const FIRST_IN_MAX_BB = 25;
/** The small open, in big blinds (the size really played: 2.0 to 2.3). */
export const FIRST_IN_OPEN_BB = 2.2;
/** A difference must beat this many standard errors of the prices it rests on. */
export const FIRST_IN_ERRORS = 2;
/** Before the money, nothing is changed with at most this share of the entrants left to bust (no proof there). */
export const FIRST_IN_NEAR_MONEY_SHARE = 0.02;
/** A raise of at least this share of the effective stack is a shove. */
export const FIRST_IN_SHOVE_SHARE = 0.8;

/** Why an action has no price in this spot: a closed list, so nothing is left out silently (law). */
export const FIRST_IN_WHY_NOT = [
  'satellite',
  'all_in_or_fold',
  'no_trusted_context',
  'near_the_money',
  'two_dealt',
  'no_ante',
  'blinds_unknown',
  'outside_the_priced_depths',
  'never_played_here',
  'above_the_shove_cap',
  'no_stack_slot',
  'no_payout_weight',
  'head_unknown',
  'no_legal_raise',
] as const;
export type FirstInWhyNot = (typeof FIRST_IN_WHY_NOT)[number];

export type FirstInSeat = 'EP' | 'LJ' | 'HJ' | 'CO' | 'BTN' | 'SB';
/** The seat as the table counts it: the posted small blind, else by the players still to act. */
export function firstInSeat(behind: number, smallBlind: boolean): FirstInSeat {
  if (smallBlind) return 'SB';
  return behind <= 2
    ? 'BTN'
    : behind === 3
      ? 'CO'
      : behind === 4
        ? 'HJ'
        : behind === 5
          ? 'LJ'
          : 'EP';
}
/** The depth band of a cell; null outside the priced depths. */
export function firstInBand(effectiveBB: number): 1 | 2 | 3 | 4 | null {
  if (!(effectiveBB > FIRST_IN_MIN_BB) || !(effectiveBB <= FIRST_IN_MAX_BB)) return null;
  return effectiveBB <= 12.001 ? 1 : effectiveBB <= 15.001 ? 2 : effectiveBB <= 20.001 ? 3 : 4;
}

const RANKS = '23456789TJQKA';
/** The class index of the table: AA, AKs, AKo, AQs, ... 22. */
export function firstInClassIndex(
  cards: ReadonlyArray<{ rank: string; suit: string }>
): number | null {
  if (cards.length !== 2) return null;
  const at = cards.map((c) => RANKS.indexOf(String(c.rank).replace('10', 'T')));
  if (at.some((r) => r < 0)) return null;
  const [hi, lo] = [Math.max(at[0]!, at[1]!), Math.min(at[0]!, at[1]!)];
  // before the high card's block: a higher card h has 2h + 1 classes
  let index = 0;
  for (let h = 12; h > hi; h--) index += 2 * h + 1;
  if (hi === lo) return index;
  return index + 1 + 2 * (hi - 1 - lo) + (cards[0]!.suit === cards[1]!.suit ? 0 : 1);
}

export interface FirstInSpot {
  classIndex: number;
  /** big blinds: the most the Horse can lose to anyone still to act, and its own stack (posts counted) */
  effectiveBB: number;
  ownBB: number;
  behind: number;
  smallBlind: boolean;
  covers: boolean;
  /** the pot now and what the Horse has posted live, big blinds */
  potBB: number;
  postedBB: number;
}

type ActionTable = (typeof TABLE)['open'] | (typeof TABLE)['shove'];
/** The regressors, in the order the fit wrote them (feat.py): class features by situation, then the depth curve and the cover. */
export function firstInFeatures(spot: FirstInSpot): number[] {
  const c = TABLE.classFeatures[spot.classIndex]!;
  const e = spot.effectiveBB / 10 - 1.5;
  const covers = spot.covers ? 1 : 0;
  const at = [1, e, Math.log(spot.behind), spot.smallBlind ? 1 : 0, covers];
  const x: number[] = [];
  for (const f of c) for (const s of at) x.push(f * s);
  x.push(e * e, ((Math.min(spot.ownBB, 40) - spot.effectiveBB) / 10) * covers);
  return x;
}

export interface FirstInActionPrice {
  /** chips against folding, big blinds, and the standard error of that price */
  chipsBB: number;
  errorBB: number;
  /** what can happen: the chance and the chips against folding; the means agree with chipsBB */
  outcomes: Array<{ chance: number; chipsBB: number; stackWon: boolean }>;
}
/** What a really played small open or shove of this hand in this spot was worth. */
export function firstInActionPrice(
  action: 'open' | 'shove',
  spot: FirstInSpot
): FirstInActionPrice {
  const t: ActionTable = TABLE[action];
  const x = firstInFeatures(spot);
  let chips = 0;
  for (let i = 0; i < x.length; i++) chips += t.beta[i]! * x[i]!;
  // |L' z|: the length of the standardised spot in the fit's own error
  const z = x.map((v, i) => (v - t.mean[i]!) / t.sd[i]!);
  let variance = 0;
  for (let j = 0; j < z.length; j++) {
    let s = 0;
    for (let i = j; i < z.length; i++) s += t.chol[i]![j]! * z[i]!;
    variance += s * s;
  }
  const risk = spot.effectiveBB - spot.postedBB;
  const c = TABLE.classFeatures[spot.classIndex]!;
  const sb = spot.smallBlind ? 1 : 0;
  const covers = spot.covers ? 1 : 0;
  const v = [1, risk, sb, Math.log(spot.behind), covers, c[2]!, c[1]!];
  v.push((risk * sb) / 10, (risk * c[2]!) / 10, (risk * covers) / 10, c[4]!);
  const worth = (outcome: number): number => {
    if (outcome === 0) return spot.potBB;
    if (outcome === 1) return -(FIRST_IN_OPEN_BB - spot.postedBB);
    const value = t.values[outcome]!.reduce((a, b, i) => a + b * v[i]!, 0);
    // a stack cannot be lost twice, nor a loss be a win
    if (outcome === 2 || outcome === 4) return Math.max(-risk, Math.min(0, value));
    return Math.max(0, value);
  };
  const score = t.logit.map((b) => b.reduce((a, w, i) => a + w * x[i]!, 0));
  const top = Math.max(...score);
  const weight = score.map((s) => Math.exp(s - top));
  const mass = weight.reduce((a, b) => a + b, 0);
  const outcomes = t.outcomes.map((o, i) => ({
    chance: weight[i]! / mass,
    chipsBB: worth(o),
    stackWon: o === 3,
  }));
  // the outcome shares give the shape, the regression the level: the difference is moved onto the outcomes that play on
  const mean = outcomes.reduce((a, o) => a + o.chance * o.chipsBB, 0);
  const open = t.outcomes.map((o) => o === 3 || o === 5);
  const movable = outcomes.reduce((a, o, i) => a + (open[i] ? o.chance : 0), 0);
  const shift = movable > 1e-9 ? (chips - mean) / movable : 0;
  outcomes.forEach((o, i) => {
    if (open[i]) o.chipsBB += shift;
  });
  return { chipsBB: chips, errorBB: Math.sqrt(variance), outcomes };
}

const bitAt = (hex: string | undefined, index: number): boolean =>
  hex !== undefined && ((parseInt(hex[index >> 2]!, 16) >> (index & 3)) & 1) === 1;
/** Was this class really opened small in this cell, beside the shove (also shoved there) or beside the fold? */
export function firstInOpenWasPlayed(against: 'shove' | 'fold', spot: FirstInSpot): boolean {
  const band = firstInBand(spot.effectiveBB);
  if (band === null) return false;
  const key = `${firstInSeat(spot.behind, spot.smallBlind)}|${spot.covers ? 1 : 0}|${band}`;
  const cells = against === 'shove' ? TABLE.playedAgainstShove : TABLE.playedAgainstFold;
  return bitAt(cells[key], spot.classIndex);
}

/** The field once entry is closed; null while it is open (chips are then the value). */
export interface FirstInPrizeField {
  /** live stacks at the other tables; chips behind of this table's folded players; of the live players behind (posts out) */
  otherTables: readonly number[];
  folded: readonly number[];
  behindLeft: readonly number[];
  payouts: readonly number[];
  /** the share of the award paid by place */
  payoutWeight: number;
  bustPaysPlace: boolean;
}

export interface FirstInPrices {
  /** all three in one unit: shares of the prizes, or big blinds while entry is open. The fold carries no waiting charge. */
  fold: number;
  open: number;
  shove: number;
  /** one big blind in that unit, here */
  bigBlind: number;
  openErrorBB: number;
  shoveErrorBB: number;
  openChipsBB: number;
  shoveChipsBB: number;
}
/** Fold, small open and shove on one scale. `headBB`: the knockout head of a player the Horse would bust, big blinds. */
export function firstInPrices(args: {
  spot: FirstInSpot;
  bigBlind: number;
  /** the Horse's chips once it has folded */
  stackBehind: number;
  headBB: number;
  field: FirstInPrizeField | null;
}): FirstInPrices {
  const { spot, bigBlind: bb, stackBehind, headBB, field } = args;
  const open = firstInActionPrice('open', spot);
  const shove = firstInActionPrice('shove', spot);
  let value = (chipsBB: number): number => chipsBB;
  let scale = 1;
  if (field) {
    const pot = spot.potBB * bb;
    const others = [...field.behindLeft, ...field.folded];
    const inPlay =
      field.otherTables.reduce((a, s) => a + (s > 0 ? s : 0), 0) +
      others.reduce((a, s) => a + s, 0) +
      stackBehind +
      pot;
    const seats = others.length;
    const live = field.otherTables.filter((s) => s > 0).length + seats + 1;
    const prizes = new PrizeValue(field.otherTables, field.payouts, seats, inPlay / live);
    const mass = field.payouts.reduce((a, b) => a + b, 0);
    // the chips the Horse does not win or loses go to the deepest player behind
    let deepest = 0;
    field.behindLeft.forEach((s, i) => {
      if (s > field.behindLeft[deepest]!) deepest = i;
    });
    const w = Math.max(0, Math.min(1, field.payoutWeight));
    value = (chipsBB) => {
      const hero = Math.max(0, stackBehind + chipsBB * bb);
      const table = others.slice();
      table[deepest] = Math.max(0, table[deepest]! + pot - (hero - stackBehind));
      return (w * prizes.of(hero, table, field.bustPaysPlace)) / mass + ((1 - w) * hero) / inPlay;
    };
    scale = (value(1) - value(-1)) / 2;
  }
  const worth = (p: FirstInActionPrice): number =>
    p.outcomes.reduce(
      (a, o) => a + o.chance * (value(o.chipsBB) + (o.stackWon ? headBB * scale : 0)),
      0
    );
  return {
    fold: value(0),
    open: worth(open),
    shove: worth(shove),
    bigBlind: scale,
    openErrorBB: open.errorBB,
    shoveErrorBB: shove.errorBB,
    openChipsBB: open.chipsBB,
    shoveChipsBB: shove.chipsBB,
  };
}

/** The open beats the shove by more than the error of the two prices, and is worth at least the fold. */
export function firstInOpenBeatsShove(p: FirstInPrices): boolean {
  const error = Math.hypot(p.openErrorBB, p.shoveErrorBB) * p.bigBlind;
  return p.open - p.shove > FIRST_IN_ERRORS * error && p.open >= p.fold;
}
/** The open beats the fold by more than the error of its price. */
export function firstInOpenBeatsFold(p: FirstInPrices): boolean {
  return p.open - p.fold > FIRST_IN_ERRORS * p.openErrorBB * p.bigBlind;
}
