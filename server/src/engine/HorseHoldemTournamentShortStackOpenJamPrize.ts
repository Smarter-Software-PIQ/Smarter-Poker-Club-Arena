/**
 * HOLD'EM TOURNAMENT SHORT-STACK OPEN JAM, PRICED ON PRIZE VALUE AND THE COST OF WAITING
 * (holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost, default OFF; PLO lead-24 worker shortstack24, 2026-12-21;
 * owner order Dec 21 11:38 AM: the shorter Horse stacks must understand the value and position they are in, how important it
 * is to finish in the money, and protect their stack; standing rulings: no blanket rule, not passive, priced from the cards,
 * the price, the stacks and measured data).
 *
 * WHY (lane shortstack24/STEP1.md, hands dealt Dec 4-21, field stacks known, luck removed). A short Horse that is folded to
 * at 15 bb or less answers from the chip-EV Nash push/fold table (HorseLogic Case A, V71). That table has no prize input:
 * its open shoves are chip-positive (+1.1 bb) at every stage, but prize-negative within 2% of the field of the money
 * (-4.35 +/- 0.73 bp of the prize pool per shove, n 763) and on the bubble (-26.2 +/- 10.3 bp, n 250), with the fold
 * charged the forced bets the Horse posts in its next hand. Two existing prize readers of the spot are off
 * (nashPushFoldIcm: hero's factor against the field's largest stack, no cost of waiting; holdemTournamentAllInIsPricedOn-
 * OpponentPrizeEquity: one opponent, a full orbit charged to the fold, which is the bound that makes every stage read
 * positive and hides the leak, a 1.4x zone and a 1.05 floor).
 *
 * WHAT. For every live player still to act behind the Horse, the pairwise Malmuth-Harville bubble factor of the Horse
 * against him over the whole field (shorter stacks at other tables included), risking the chips the two can contest, the
 * bust valued where icmBustPaysPlace says, and the FOLD valued at the Horse's stack less the chips it has posted in this hand
 * and less the forced bets it posts in its next hand (the cost of waiting). The factors are averaged with each player's
 * chip-Nash share of calling a jam at their effective depth (who would actually call). One clock population per decision:
 * one estimator, every outcome estimated from it. Pure: public stacks, the payout ladder and seat order; no identity beyond
 * the stack slots; no draw from the global random stream; no fitted table.
 */
import { createIcmEquityEstimator, icmBustPaysPlaceOn } from './IcmModel.js';
import { nashV2CallWidth, type NashCallerKind } from './HorseNashPushFoldV2.js';

/** The factor's ceiling: the same clamp the engine's bubble factors use (IcmModel.bubbleFactorOf). */
export const SHORT_OPEN_JAM_PRIZE_FACTOR_MAX = 5;

/** One live player still to act behind the Horse. */
export interface ShortOpenJamPrizeOpponent {
  /** his slot in the field vector */
  idx: number;
  /** his chips in this hand (stack plus what he has posted) */
  chips: number;
  /** his seat kind for the chip-Nash call share: the small blind, the big blind, or an unposted seat */
  kind: NashCallerKind;
}

export interface ShortOpenJamPrizeInput {
  /** the field's stack vector (the Horse's and every player's at this table set to their chips in this hand) */
  stacks: number[];
  /** the payout ladder (any scale) */
  payouts: number[];
  heroIdx: number;
  /** the Horse's chips in this hand (stack plus what it has posted) */
  heroChips: number;
  /** chips lost by folding now: posted in this hand plus the forced bets of its next hand */
  foldCostChips: number;
  opponents: ShortOpenJamPrizeOpponent[];
  /** players still to act behind the Horse (the Nash table's key) */
  behind: number;
  /** dead ante in big blinds (the Nash table's key) */
  anteBB: number;
  bigBlind: number;
  /** the share of the award paid by place (1 outside bounty events) */
  payoutWeight: number;
  /** the estimator's clock owner (the deciding seat's id: same clocks for the same seat and field) */
  seatOwner?: string;
}

export interface ShortOpenJamPrizeResult {
  /** the weighted factor moved toward 1 by the payout weight (>= 1) */
  factor: number;
  /** the raw weighted factor and each opponent's [factor, weight], for receipts and tests */
  raw: number;
  perOpponent: Array<[number, number]>;
}

/**
 * The weighted pairwise prize factor of a first-in jam, or null where it cannot be priced (no live opponent behind, no
 * call share, a degenerate field). Never throws for a well-formed input.
 */
export function shortStackOpenJamPrizeFactor(
  input: ShortOpenJamPrizeInput
): ShortOpenJamPrizeResult | null {
  const { stacks, payouts, heroIdx, heroChips, opponents } = input;
  if (!(heroChips > 0) || !(input.bigBlind > 0) || opponents.length === 0) return null;
  if (!(heroIdx >= 0 && heroIdx < stacks.length)) return null;
  const live = stacks.filter((s) => Number.isFinite(s) && s > 0).length;
  if (live < 3) return null;
  const base = stacks.slice();
  base[heroIdx] = heroChips;
  for (const o of opponents) if (o.idx >= 0 && o.idx < base.length) base[o.idx] = o.chips;
  const est = createIcmEquityEstimator(
    base,
    payouts,
    heroIdx,
    [heroIdx, ...opponents.map((o) => o.idx)],
    undefined,
    input.seatOwner
  );
  const folded = base.slice();
  folded[heroIdx] = Math.max(0, heroChips - Math.max(0, input.foldCostChips));
  const now = est.estimate(folded).equity;
  const mass = payouts.reduce((a, p) => a + (Number.isFinite(p) && p > 0 ? p : 0), 0);
  if (!(mass > 0)) return null;
  const paidAt = (place: number): number => {
    const p = payouts[place - 1];
    return Number.isFinite(p) && (p as number) > 0 ? (p as number) : 0;
  };
  const perOpponent: Array<[number, number]> = [];
  let num = 0;
  let den = 0;
  for (const o of opponents) {
    if (!(o.chips > 0) || o.idx < 0 || o.idx >= base.length || o.idx === heroIdx) continue;
    const risk = Math.min(heroChips, o.chips);
    const depthBB = risk / input.bigBlind;
    const w = nashV2CallWidth(input.behind, o.kind, depthBB, input.anteBB, 1) / 100;
    if (!(w > 0)) continue;
    const up = base.slice();
    up[heroIdx] = heroChips + risk;
    up[o.idx] = o.chips - risk;
    const down = base.slice();
    down[heroIdx] = heroChips - risk;
    down[o.idx] = o.chips + risk;
    const gain = est.estimate(up).equity - now;
    const busts = (down[heroIdx] ?? 0) <= 0;
    const downEq = busts ? (icmBustPaysPlaceOn() ? paidAt(live) : 0) : est.estimate(down).equity;
    const loss = now - downEq;
    const f =
      gain <= 1e-12
        ? SHORT_OPEN_JAM_PRIZE_FACTOR_MAX
        : Math.max(1, Math.min(SHORT_OPEN_JAM_PRIZE_FACTOR_MAX, loss / gain));
    perOpponent.push([f, w]);
    num += f * w;
    den += w;
  }
  if (!(den > 0)) return null;
  const raw = num / den;
  const weight = Math.max(0, Math.min(1, input.payoutWeight));
  return { factor: 1 + (raw - 1) * weight, raw, perOpponent };
}

/**
 * The forced bets a seat posts in the NEXT hand (the cost of waiting one hand): the button moves one dealt seat
 * clockwise. order: the dealt seats from the small blind round to the button (HorseLogic dealtSeatOrder). Three or more
 * dealt: next hand the current big blind posts the small blind and the current first seat after the big blind posts the
 * big blind (plus the big-blind ante where the table plays one). Heads-up: the button posts the small blind, so the
 * current button posts the big blind next hand and the other seat the small blind. A per-player ante is posted by every
 * seat. Chips.
 */
export function nextHandForcedBets(args: {
  order: number[];
  seat: number;
  smallBlind: number;
  bigBlind: number;
  /** the ante as the table carries it (gs.ante) */
  ante: number;
  bigBlindAnte: boolean;
  /** the big-blind ante total the next big blind posts (AnteMath.bigBlindAnteTotal); 0 without one */
  bigBlindAnteTotal: number;
}): number {
  const { order, seat } = args;
  const n = order.length;
  if (n < 2 || !order.includes(seat)) return 0;
  const sb = Math.max(0, args.smallBlind);
  const bb = Math.max(0, args.bigBlind);
  const perPlayerAnte = !args.bigBlindAnte && args.ante > 0 ? args.ante : 0;
  const bbAnte = args.bigBlindAnte ? Math.max(0, args.bigBlindAnteTotal) : 0;
  let cost = perPlayerAnte;
  if (n === 2) {
    // order is [non-button, button]: the button posts the big blind next
    cost += seat === order[1] ? bb + bbAnte : sb;
    return cost;
  }
  if (seat === order[1]) cost += sb;
  if (seat === order[2]) cost += bb + bbAnte;
  return cost;
}
