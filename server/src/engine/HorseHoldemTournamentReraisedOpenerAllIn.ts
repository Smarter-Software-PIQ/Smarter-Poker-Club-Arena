/**
 * THE RE-RAISED OPENER'S ALL IN, PRICED SO THAT IT DOES NOT NEED THE RE-RAISER TO FOLD
 * (holdemTournamentReraisedOpenerAllInIsRobustlyPriced, default OFF; worker reraise25, 2026-12-22).
 *
 * The narrower successor of holdemTournamentReraisedOpenerIsPricedByHandClass (HorseHoldemTournamentOpenerReraise.ts), graded
 * once on Dec 21 hands: Evidence NOT MET on its call-price bar alone. Two things were learned from it (lane reraise25):
 *  - its call price is right on average only because its cells miss in both directions, so flat calls are left alone here;
 *  - its all-in price took the re-raiser's fold from Horses, who fold 37% of the time. People who had re-raised and met a
 *    4-bet folded 10 of 172 (public actions). Priced that way and never folded to, each fold turned into an all in lost
 *    2.26 +/- 0.12 bb (n 4,344).
 *
 * Node: the predecessor's exact public line (reraisedOpenerExactLine: folds, the Horse's one raise, folds, one re-raise by
 * another seat, folds) in a no-limit hold'em tournament; the re-raise is not all in; the call does not end the betting; the
 * all in is legal and at most OPENER_RERAISE_JAM_MAX_BB effective; the Horse does not hold a RERAISED_OPENER_STRONG_HANDS hand.
 *
 * The rule, a test on the state alone (never on the answer handed in):
 *   horse  = the all in's value when he answers as Horses do (per hand class: a logistic in the price he gets, his class and
 *            his size ratio, fitted on Horse re-raisers, each counted once);
 *   people = its value when he answers as people do (the weakest RERAISED_OPENER_ALL_IN_PEOPLE_FOLD of his range folds);
 *   call   = equity times the measured realisation: only a hurdle, never a reason to call.
 *   min(horse, people) > max(0, call) and not under the measured non-all-in 4-bet line: all in, whatever was handed in.
 *   Otherwise the handed answer is returned untouched. A call is never made and never folded.
 * Every loss is weighted by the pairwise bubble factor in the prize zone. Both answers are applied to every re-raiser: nothing
 * reads whether he is a person or a Horse. No clock, no random draw, no unshown card (the tables are fitted on hands where
 * both players are Horses; the people's answer is their public action).
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
  holdemClassOf,
  holdemTopOfRange,
} from './HorseHoldemTournamentAllInCall.js';
import { classVsClassEquity, equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import {
  OPENER_RERAISE_JAM_MAX_BB,
  reraisedOpenerClassScore,
  reraisedOpenerExactLine,
  reraisedOpenerFourBetLine,
  reraisedOpenerHandPlace,
  reraisedOpenerIsStrongHand,
  type OpenerReraiseHost,
  type ReraiserSeat,
} from './HorseHoldemTournamentOpenerReraise.js';
import {
  RERAISED_OPENER_ALL_IN_ANSWER,
  RERAISED_OPENER_ALL_IN_BETA,
  RERAISED_OPENER_ALL_IN_DEPTH_EDGES,
  RERAISED_OPENER_ALL_IN_PEOPLE_FOLD,
  RERAISED_OPENER_ALL_IN_POS_EDGES,
  RERAISED_OPENER_ALL_IN_RANGES,
  RERAISED_OPENER_ALL_IN_REALISATION,
  RERAISED_OPENER_ALL_IN_SIZE_EDGES,
  RERAISED_OPENER_ALL_IN_SPR_EDGES,
} from './HorseHoldemTournamentReraisedOpenerAllIn.data.js';

export const RERAISED_OPENER_ALL_IN_OPTION =
  'holdemTournamentReraisedOpenerAllInIsRobustlyPriced' as const;

const bucket = (x: number, edges: readonly number[]): number => {
  for (let i = 0; i < edges.length; i++) if (x < edges[i]) return i;
  return edges.length;
};

/** ln of each class's strength place (the share of all hands stronger than its middle combo). */
const LN_PLACE: Float64Array = (() => {
  const out = new Float64Array(169);
  let cum = 0;
  for (const i of STRENGTH_ORDER) {
    const n = holdemClassComboCount(HOLDEM_CLASSES[i]);
    out[i] = Math.log((cum + n / 2) / 1326);
    cum += n;
  }
  return out;
})();

/** Combos of a class left once the two hero cards are out. */
function combosLeft(cls: string, hero: readonly Card[]): number {
  const taken = (rank: string): string[] =>
    hero.filter((c) => c.rank === rank).map((c) => String(c.suit));
  const a = taken(cls[0]);
  if (cls.length === 2) return ((4 - a.length) * (3 - a.length)) / 2;
  const b = taken(cls[1]);
  const suitedLeft = 4 - new Set([...a, ...b]).size;
  return cls.endsWith('s') ? suitedLeft : (4 - a.length) * (4 - b.length) - suitedLeft;
}

/** The measured cell of a non-all-in re-raise: the most specific cell with its own weights. */
export function reraisedOpenerAllInCell(
  depthBB: number,
  seat: ReraiserSeat,
  sizeRatio: number,
  actedAfterOpen: number
): string {
  const d = `raise|${bucket(depthBB, RERAISED_OPENER_ALL_IN_DEPTH_EDGES)}`;
  const z = `${d}|${seat}|${bucket(sizeRatio, RERAISED_OPENER_ALL_IN_SIZE_EDGES)}`;
  const keys = [z, `${d}|${seat}`, d];
  if (Number.isInteger(actedAfterOpen) && actedAfterOpen >= 1)
    keys.unshift(`${z}|${bucket(actedAfterOpen, RERAISED_OPENER_ALL_IN_POS_EDGES)}`);
  return keys.find((k) => RERAISED_OPENER_ALL_IN_RANGES[k]?.own === true) ?? 'raise';
}

/** The spot in big blinds, as the law's independent calculation and the grade read it. */
export interface ReraisedOpenerAllInSpot {
  hero: readonly Card[];
  depthBB: number;
  seat: ReraiserSeat;
  /** Re-raise-to over open-to. */
  sizeRatio: number;
  actedAfterOpen: number;
  /** The pot now, less what the Horse cannot win. */
  potBB: number;
  callBB: number;
  /** The chips each player adds when the all in is called. */
  heroAddBB: number;
  villainAddBB: number;
  inPosition: boolean;
  /** Stack-to-pot after the call. */
  spr: number;
  bubbleCall: number;
  bubbleAllIn: number;
}
export interface ReraisedOpenerAllInPrice {
  horse: number;
  people: number;
  call: number;
  equityCall: number;
  rangeCell: string;
  realisationCell: string;
}

/** The three prices of the spot, or null where the Horse's cards or the range cannot be read. */
export function reraisedOpenerAllInPrice(
  s: ReraisedOpenerAllInSpot
): ReraisedOpenerAllInPrice | null {
  if (s.hero.length !== 2 || !(s.depthBB > 0) || !(s.sizeRatio > 0)) return null;
  const cls = holdemClassOf(s.hero[0], s.hero[1]);
  const h = cls === null ? -1 : HOLDEM_CLASSES.indexOf(cls);
  const rangeCell = reraisedOpenerAllInCell(s.depthBB, s.seat, s.sizeRatio, s.actedAfterOpen);
  const w = RERAISED_OPENER_ALL_IN_RANGES[rangeCell]?.w;
  if (h < 0 || !w) return null;
  const { potBB: P, heroAddBB: H, villainAddBB: V } = s;
  const bf = s.bubbleAllIn >= 1 ? s.bubbleAllIn : 1;
  const bfc = s.bubbleCall >= 1 ? s.bubbleCall : 1;
  const odds = V / (P + H + V);
  const [a0, a1, a2, a3, a4, a5] = RERAISED_OPENER_ALL_IN_ANSWER;
  const size = a5 * Math.log(s.sizeRatio);
  const tilt = RERAISED_OPENER_ALL_IN_BETA * reraisedOpenerClassScore(h);
  const range = new Float64Array(169);
  let mass = 0;
  let equity = 0;
  let horse = 0;
  for (let v = 0; v < 169; v++) {
    range[v] = w[v] > 0 ? w[v] * Math.exp(tilt * reraisedOpenerClassScore(v)) : 0;
    const m = range[v] * combosLeft(HOLDEM_CLASSES[v], s.hero);
    if (!(m > 0)) continue;
    const e = classVsClassEquity(h, v);
    const x = LN_PLACE[v];
    const calls =
      1 / (1 + Math.exp(-(a0 + a1 * odds + a2 * x + a3 * odds * x + a4 * x * x + size)));
    mass += m;
    equity += m * e;
    horse += m * ((1 - calls) * P + calls * (e * (P + V) - bf * (1 - e) * H));
  }
  if (!(mass > 0)) return null;
  equity /= mass;
  horse /= mass;
  const f = RERAISED_OPENER_ALL_IN_PEOPLE_FOLD;
  const ePeople = equityVsRange(s.hero, holdemTopOfRange(range, 1 - f));
  if (ePeople === null) return null;
  const people = f * P + (1 - f) * (ePeople * (P + V) - bf * (1 - ePeople) * H);
  const pos = s.inPosition ? 'ip' : 'oop';
  const realisationCell =
    [`${pos}|${bucket(Math.max(0, s.spr), RERAISED_OPENER_ALL_IN_SPR_EDGES)}`, pos].find(
      (k) => RERAISED_OPENER_ALL_IN_REALISATION[k]?.own === true
    ) ?? 'all';
  const q = Math.max(
    0,
    Math.min(1, RERAISED_OPENER_ALL_IN_REALISATION[realisationCell].r * equity)
  );
  const call = q * P - bfc * (1 - q) * s.callBB;
  if (![horse, people, call].every(Number.isFinite)) return null;
  return { horse, people, call, equityCall: equity, rangeCell, realisationCell };
}

export interface ReraisedOpenerAllInVerdict extends ReraisedOpenerAllInPrice {
  /** The measured non-all-in 4-bet line's value at this pot, null where unmeasured. */
  readonly lineValueBB: number | null;
  readonly bubble: number;
  /** The rule's answer: true = all in, false = the handed answer stood. */
  readonly allIn: boolean;
  /** The handed answer was not already the canonical all in. */
  readonly changed: boolean;
}
let verdict: ReraisedOpenerAllInVerdict | null = null;
let unpriced: 'strong_hand' | 'unpriced' | null = null;
/** The priced verdict of the last decision this option ran on (receipts, the grade and tests; read only). */
export const reraisedOpenerAllInOfLastDecision = (): ReraisedOpenerAllInVerdict | null => verdict;
export const reraisedOpenerAllInUnpricedOfLastDecision = (): 'strong_hand' | 'unpriced' | null =>
  unpriced;
export function clearReraisedOpenerAllIn(): void {
  verdict = null;
  unpriced = null;
}

/** The first dealt seat after the dealer acts first postflop: true when `hero` acts after `other`. */
function actsAfterPostflop(gs: HorseGameStateV2, hero: number, other: number): boolean {
  const seats = (gs.dealtSeatIds ?? gs.players.map((p) => p.seat)).slice().sort((a, b) => a - b);
  const d = gs.dealerSeat;
  if (d === undefined || !seats.includes(d)) return false;
  const rank = (s: number) =>
    (seats.indexOf(s) - seats.indexOf(d) - 1 + seats.length) % seats.length;
  return rank(hero) > rank(other);
}

/** The option on the decision's final answer. Off (absent or false): the decision it was given, untouched. */
export function holdemReraisedOpenerAllInReference(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  host: Pick<OpenerReraiseHost, 'inScope' | 'pairwiseFactor'>
): HorseDecision {
  clearReraisedOpenerAllIn();
  if (opts.holdemTournamentReraisedOpenerAllInIsRobustlyPriced !== true) return decision;
  if (gs.stage !== 'preflop' || !host.inScope || gs.allInOrFold === true) return decision;
  const bb = gs.bigBlind;
  if (!(bb > 0) || player.cards.length !== 2) return decision;
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (!(toCall > 0) || toCall >= player.stack - 1e-9) return decision;
  const history = (gs.actionHistory ?? [])
    .filter((a) => a.stage === 'preflop')
    .map((a) => ({ seat: a.seat, action: String(a.action), amount: Number(a.amount) || 0 }));
  const line = reraisedOpenerExactLine(history, player.seat, bb);
  if (line === null) return decision;
  const raiser = gs.players.find((p) => p.seat === line.reraiserSeat);
  if (!raiser || raiser.is_folded || raiser.is_all_in === true || !(raiser.stack > 1e-9))
    return decision;
  if (
    gs.players.some(
      (p) =>
        p.seat !== player.seat &&
        p.seat !== raiser.seat &&
        !p.is_folded &&
        p.is_sitting_out !== true
    )
  )
    return decision;
  const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
  if (legal && !legal.includes('all_in') && !legal.includes('raise')) return decision;
  const allInTo = Math.min(player.stack + player.bet, raiser.stack + raiser.bet);
  const depthBB = allInTo / bb;
  if (!(depthBB <= OPENER_RERAISE_JAM_MAX_BB)) return decision;
  if (reraisedOpenerIsStrongHand(player.cards as Card[])) {
    unpriced = 'strong_hand';
    return decision;
  }
  const blinds = gs.blindSeats as { smallBlind?: number | null; bigBlind?: number } | undefined;
  const pot = gs.pot ?? 0;
  const bubbleCall = host.pairwiseFactor(raiser, toCall) ?? 1;
  const bubbleAllIn = host.pairwiseFactor(raiser, allInTo - player.bet) ?? 1;
  const price = reraisedOpenerAllInPrice({
    hero: player.cards as Card[],
    depthBB,
    seat:
      raiser.seat === blinds?.smallBlind ? 'sb' : raiser.seat === blinds?.bigBlind ? 'bb' : 'other',
    sizeRatio: line.reraiseTo / line.openTo,
    actedAfterOpen: line.actedAfterOpen,
    potBB: pot / bb,
    callBB: toCall / bb,
    heroAddBB: (allInTo - player.bet) / bb,
    villainAddBB: (allInTo - raiser.bet) / bb,
    inPosition: actsAfterPostflop(gs, player.seat, raiser.seat),
    spr: Math.min(player.stack - toCall, raiser.stack) / Math.max(1e-9, pot + toCall),
    bubbleCall,
    bubbleAllIn,
  });
  if (price === null) {
    unpriced = 'unpriced';
    return decision;
  }
  const worst = Math.min(price.horse, price.people);
  const place = reraisedOpenerHandPlace(player.cards as Card[]);
  const fourBet = place === null ? null : reraisedOpenerFourBetLine(depthBB, place);
  const lineValueBB = fourBet ? (fourBet.low * pot) / bb : null;
  const allIn =
    worst > Math.max(0, price.call) + 1e-12 && (lineValueBB === null || worst >= lineValueBB);
  const changed = allIn && decision.action !== 'all_in';
  verdict = { ...price, lineValueBB, bubble: Math.max(bubbleCall, bubbleAllIn), allIn, changed };
  return changed ? { action: 'all_in', thinkTime: decision.thinkTime } : decision;
}
