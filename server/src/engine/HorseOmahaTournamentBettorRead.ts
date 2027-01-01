/**
 * omahaTournamentFacingBetPriceReadsTheBettor (default OFF, read `=== true`; PLO lane worker bettor28 for lead-28,
 * 2026-12-27). Root cause: docs/horse-root-causes.d/omaha-tournament-facing-bet-price-read-nothing-about-the-bettor.md.
 *
 * THE DEFECT. In a PLO4/PLO5 tournament the facing-bet value rule (omahaFacingBetEv, ON) prices a call against a value
 * region and a non-value share taken from one fixed table for every bettor. Every read that makes those two numbers
 * his (people's measured shares, his own bet frequency, what he showed) was written for cash and carries "not a
 * tournament". One player bet big in a quarter of his heads-up Omaha Sit & Go hands and the Horses folded 156 times in
 * 204: the price they folded on knew nothing about him.
 *
 * THE READ. Two facts of THIS BETTOR'S PUBLIC RECORD, whoever he is (nothing reads whether he is a person or a Horse,
 * and nothing is keyed on a player), both from the lifetime record every Horse shares (the opponent HUD packet):
 *
 *  (a) HOW OFTEN HE BETS WHEN HE CAN on this street (the first wager of the street: <street>.betCk, or <street>.barrel
 *      when he was the aggressor of the street before), beside PEOPLE's measured rate of the same statistic
 *      (HorseOmahaObservedManiacBet.OBSERVED_MANIAC_BET_PEOPLE: people only, never the all-player packet prior, which
 *      is mostly Horse play). g = his rate over people's, bounded to [1/2, 2]. The non-value share is the table's
 *      share times the engine's own bluff factor for a bet rate beside the reference
 *      (HorseOmahaPricedMode.omahaPricedBluffFactor with no kind: the relation the cash priced mode already uses; no
 *      new number about players is typed here). The value region is not moved: the frequency says how many hands he
 *      bets, not which. A raise has no measured people's rate: (a) is silent there.
 *  (b) WHAT HE SHOWED AFTER HIS BETS OF THIS STREET (sd.strong.<street>: shown hands after a bet or raise of the
 *      street, and how many were a straight or better), beside people's measured share. The record also keeps the
 *      big-wager cells (sd.strongBig.<street>, vs.<street>.<line>.bg), but no people's rate has been measured for
 *      them, and his cell beside people's all-size share would compare two different things; they are the fields to
 *      take once people's rate for them is measured. The price is moved to people's non-value share
 *      times (his not-strong share over people's not-strong share), with weight shown / (shown + 8): the more he has
 *      shown, the less the frequency in (a) matters, because what he showed IS the make-up of his bets.
 *
 * THE SHOWN-HAND BIAS, STATED AND CORRECTED. A hand is shown only when the bet was called and the hand reached showdown.
 *  - River: a called river bet is shown (the caller's decision does not depend on the bettor's cards), so the shown
 *    hands are an unbiased sample of what he bets on the river. Used as it stands.
 *  - Turn: the hand is shown as it stood AT SHOWDOWN, after the river card: a draw that got there counts as strong,
 *    and bets that folded the caller out on the river are never seen. Both overstate his turn strength, so a turn
 *    read counts each shown hand as OMAHA_BETTOR_READ_TURN_SHOWN_WEIGHT of a hand.
 *  - Bets nobody called are never seen on any street; the read says nothing of them and does not pretend to: with no
 *    shown hand the weight of (b) is zero and only (a) speaks.
 *
 * BOTH WAYS. Against a bettor whose called big bets were nearly all strong the non-value share falls and the price
 * folds more; against one who bets big often and showed weak hands it rises and the price calls more. With no record
 * of him the read returns null and the price is the one before, exactly.
 *
 * Pure arithmetic on counts handed in. No card, no label, no random draw.
 */
import { omahaPricedBluffFactor } from './HorseOmahaPricedMode.js';

/** The bounds of his bet rate over people's. */
export const OMAHA_BETTOR_READ_RATE_BOUNDS: readonly [number, number] = [0.5, 2];
/** Pseudo-observations behind the frequency price when his shown hands move it (the value rule's own prior strength). */
export const OMAHA_BETTOR_READ_SHOWN_PRIOR = 8;
/** A shown hand after a TURN bet counts as this much of a hand (the showdown-strength bias; a river one counts 1). */
export const OMAHA_BETTOR_READ_TURN_SHOWN_WEIGHT = 0.5;
/** The non-value share is kept inside the value rule's own bounds. */
export const OMAHA_BETTOR_READ_SHARE_BOUNDS: readonly [number, number] = [0.02, 0.65];
export interface OmahaTournamentBettorRecord {
  /** his chances to make this wager on this street heads-up and how often he made it; people's rate */
  rate: { n: number; hits: number; k: number; people: number | null };
  /** his shown hands after a wager of this street, how many were strong; people's strong share */
  shown: { n: number; strong: number; people: number | null };
}

export interface OmahaTournamentBettorRead {
  /** the value region and the non-value share the price uses */
  valueShare: number;
  bluffShare: number;
  /** his bet rate over people's, bounded (1: no evidence) */
  g: number;
  /** the weight of what he showed (0: nothing shown) */
  shownWeight: number;
  /** the non-value share from the frequency alone, before what he showed */
  frequencyShare: number;
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * The value region and non-value share for this bettor, or null when his record says nothing (no chance counted and
 * nothing shown, or people's rates are not known): the price before stands exactly.
 */
export function omahaTournamentBettorRead(
  spot: { street: 'turn' | 'river'; valueShare: number; priorBluff: number },
  record: OmahaTournamentBettorRecord | null
): OmahaTournamentBettorRead | null {
  if (!record) return null;
  const q = spot.priorBluff;
  const v = spot.valueShare;
  if (!ok(q) || !ok(v) || !(q > 0) || !(q < 1) || !(v > 0)) return null;
  const { rate, shown } = record;
  // (a) his rate over people's, shrunk to people's rate with the statistic's own weight
  let g = 1;
  if (ok(rate.people) && rate.people > 0 && ok(rate.n) && rate.n > 0 && ok(rate.hits)) {
    const k = ok(rate.k) && rate.k > 0 ? rate.k : 0;
    const his = (Math.min(rate.n, Math.max(0, rate.hits)) + k * rate.people) / (rate.n + k);
    g = clamp(
      his / rate.people,
      OMAHA_BETTOR_READ_RATE_BOUNDS[0],
      OMAHA_BETTOR_READ_RATE_BOUNDS[1]
    );
  }
  const [lo, hi] = OMAHA_BETTOR_READ_SHARE_BOUNDS;
  const frequencyShare = clamp(q * omahaPricedBluffFactor(g), lo, hi);
  const valueShare = v;
  // (b) what he showed after such bets, beside people
  let shownWeight = 0;
  let bluffShare = frequencyShare;
  if (
    ok(shown.people) &&
    shown.people > 0 &&
    shown.people < 1 &&
    ok(shown.n) &&
    shown.n > 0 &&
    ok(shown.strong)
  ) {
    const n = shown.n * (spot.street === 'turn' ? OMAHA_BETTOR_READ_TURN_SHOWN_WEIGHT : 1);
    const weak = 1 - Math.min(shown.n, Math.max(0, shown.strong)) / shown.n;
    shownWeight = n / (n + OMAHA_BETTOR_READ_SHOWN_PRIOR);
    const shownShare = clamp((q * weak) / (1 - shown.people), lo, hi);
    bluffShare = clamp((1 - shownWeight) * frequencyShare + shownWeight * shownShare, lo, hi);
  }
  if (g === 1 && shownWeight === 0) return null;
  return { valueShare, bluffShare, g, shownWeight, frequencyShare };
}
