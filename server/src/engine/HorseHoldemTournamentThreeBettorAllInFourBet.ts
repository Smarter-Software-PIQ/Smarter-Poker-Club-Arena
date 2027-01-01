/**
 * A 3-BETTOR CALLS AN ALL-IN 4-BET ON ITS MEASURED RANGE (holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange,
 * default OFF; PLO/NLH lane worker nlh32, 2026-12-25; root cause:
 * docs/horse-root-causes.d/a-three-bettor-facing-an-all-in-four-bet-had-no-price-above-25-bb.md).
 *
 * The defect. A Horse that 3-bet and is moved all in on above 25 big blinds is answered by the preflop reference's
 * fixed strength bars (HorsePreflop decidePreflopV7Core, the block for three or more raises: all in at 0.95, call at
 * 0.88 and only where the call is at most 30% of the stack or closes an all-in, else the exit p.reraised_fold). No
 * range, no pot and no price is read there. The all-in call price (holdemTournamentAllInCallIsPriced, on) stops at 25
 * big blinds unless the stack is committed. Measured Nov 7 - Dec 24 2026: Horse 3-bettors folded to a person's all-in
 * 4-bet 30 of 51 times at 25 bb+, JJ, 99, 88, AQo, AJo and 77 among them, needing 33% equity; people's all-in 4-bets at
 * 25 to 40 big blinds that were shown (22 hands, 14 people) hold 82o, A5o, 85o, K2o, 87o and Q8s beside the premiums.
 * On the same decisions the call is worth +12.6 +/- 2.5 big blinds each against that range (n 10, both halves) and
 * +5.5 +/- 0.4 against the real cards of Horse 4-bettors (n 1,142 folds, both halves).
 *
 * The fix is a price at that one node. Where the Horse made the second raise, exactly one opponent is left and he made
 * the third raise all in, nobody else is live or to act, the effective depth is above 25 and at most 40 big blinds and
 * the Horse holds a class of THREE_BETTOR_CALL_CLASSES: the Horse's exact preflop equity against the measured range
 * (HorseHoldemTournamentAllInFourBetRange.json: people's shown hands, each class spread over its combos, card removal
 * against the Horse's own two cards) is priced by the engine's own all-in call price (priceAllInCall: equity x W -
 * BF x (1 - equity) x C). The table keeps the opener's all-in 4-bets and a cold 4-bettor's apart, because the fit's
 * pooling test refutes one range (the opener's are stronger: p 0.017). The equity priced is the LOWER of the equity
 * against every shown hand and the equity against the opener's alone, for every 4-bettor: no input says which he is. A fold becomes the call only where the equity clears the equity the price needs by the
 * all-in call price's own lock margin (HOLDEM_TOURNAMENT_ALL_IN_LOCK_MARGIN).
 *
 * What is NOT here, because it is not measured: a depth above 40 big blinds (people's shown range there is 6 hands, and
 * against Horse 4-bettors the fold is right), a 4-bet that is not all in (4 shown hands), every other hand class.
 *
 * Near the money it stands aside (threeBettorStandsAsideNearTheMoney): its evidence is chips.
 *
 * One rule for every 4-bettor: nothing here reads who he is. Pure: no clock, no random draw, no identity.
 */
import table from './HorseHoldemTournamentAllInFourBetRange.json' with { type: 'json' };
import type { Card } from '../types.js';
import {
  HOLDEM_CLASSES,
  HOLDEM_TOURNAMENT_ALL_IN_LOCK_MARGIN,
  holdemClassComboCount,
  holdemClassOf,
  priceAllInCall,
  type AllInCallPrice,
} from './HorseHoldemTournamentAllInCall.js';
import { holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';

export const THREE_BETTOR_ALL_IN_FOUR_BET_OPTION =
  'holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange' as const;

/** The depth the table was measured at: above the first, at most the second (big blinds). */
export const THREE_BETTOR_DEPTH_ABOVE_BB: number = table.depth.aboveBB;
export const THREE_BETTOR_DEPTH_AT_MOST_BB: number = table.depth.atMostBB;
/** The table is read only as a population estimate: this many shown hands, from this many people, none above this share. */
export const THREE_BETTOR_MIN_SHOWN = 20;
export const THREE_BETTOR_MIN_PLAYERS = 8;
export const THREE_BETTOR_MAX_TOP_SHARE = 1 / 3;
/** The hand classes the measurement covers (DEFS-A T2..T5 of lane nlh32; aces and kings already continue). */
export const THREE_BETTOR_CALL_CLASSES: ReadonlySet<string> = new Set([
  'QQ',
  'AKs',
  'AKo',
  'JJ',
  'TT',
  '99',
  '88',
  'AQs',
  'AQo',
  'AJs',
  'AJo',
  'KQs',
  'ATs',
  '77',
]);

/** The opener's range (the stronger role, kept apart in the table) is read with this many shown hands from this many people. */
export const THREE_BETTOR_MIN_OPENER_SHOWN = 10;
export const THREE_BETTOR_MIN_OPENER_PLAYERS = 5;

export interface AllInFourBetRoleRange {
  readonly shown: number;
  readonly players: number;
  readonly topShare: number | null;
  readonly classes: Readonly<Record<string, number>>;
}
export interface AllInFourBetRangeTable {
  readonly depth: { readonly aboveBB: number; readonly atMostBB: number };
  readonly people: { readonly players: number; readonly topShare: number | null };
  readonly classes: Readonly<Record<string, number>>;
  readonly classesByRole: { readonly opener: AllInFourBetRoleRange };
}

function weights(
  classes: Readonly<Record<string, number>>
): { range: Float64Array; shown: number } | null {
  let shown = 0;
  const range = new Float64Array(HOLDEM_CLASSES.length);
  for (const [cls, n] of Object.entries(classes)) {
    const i = HOLDEM_CLASSES.indexOf(cls);
    if (i < 0 || !Number.isFinite(n) || !(n > 0)) return null;
    range[i] = n / holdemClassComboCount(cls);
    shown += n;
  }
  return { range, shown };
}

/** The measured range as a weight per combo of each of the 169 classes; null where the table is not a population estimate. */
export function allInFourBetMeasuredRange(
  t: Pick<AllInFourBetRangeTable, 'people' | 'classes'> = table as AllInFourBetRangeTable
): Float64Array | null {
  const w = weights(t.classes);
  if (
    w === null ||
    !(w.shown >= THREE_BETTOR_MIN_SHOWN) ||
    !(t.people.players >= THREE_BETTOR_MIN_PLAYERS) ||
    t.people.topShare === null ||
    !(t.people.topShare <= THREE_BETTOR_MAX_TOP_SHARE)
  )
    return null;
  return w.range;
}

/**
 * The opener's shown all-in 4-bets alone: the stronger of the two roles the table keeps apart (the fit's pooling test
 * refutes one range for the opener and a cold 4-bettor). Null where it is too thin to read.
 */
export function allInFourBetOpenerRange(
  r: AllInFourBetRoleRange = (table as AllInFourBetRangeTable).classesByRole.opener
): Float64Array | null {
  const w = weights(r.classes);
  if (
    w === null ||
    w.shown !== r.shown ||
    !(w.shown >= THREE_BETTOR_MIN_OPENER_SHOWN) ||
    !(r.players >= THREE_BETTOR_MIN_OPENER_PLAYERS) ||
    r.topShare === null ||
    !(r.topShare <= THREE_BETTOR_MAX_TOP_SHARE)
  )
    return null;
  return w.range;
}

const STORED_RANGE: Float64Array | null = allInFourBetMeasuredRange();
const STORED_OPENER_RANGE: Float64Array | null = allInFourBetOpenerRange();

/** Players left at or under this many times the places paid: near the money. */
export const THREE_BETTOR_NEAR_MONEY = 1.5;

/** The public stage this option reads, as the trusted tournament context carries it. */
export interface ThreeBettorPublicStage {
  readonly playersLeft?: number | null;
  readonly spotsPaid?: number | null;
  readonly inMoney?: boolean;
  readonly nearBubble?: boolean;
  readonly handForHand?: boolean;
  readonly handForHandExpected?: boolean;
  readonly finalTable?: boolean;
}

/**
 * NEAR THE MONEY THIS OPTION STANDS ASIDE (hh14407, 2026-12-27). The range and the evidence are chips: what a chip lost
 * is worth beside a pay jump is another option's to price (one owner per decision), and the call this one adds risks
 * the whole stack. True near or in the money and at a final table, and where the public stage cannot be read. An event
 * that pays one place has no pay jump: false at any number of players.
 */
export function threeBettorStandsAsideNearTheMoney(
  stage: ThreeBettorPublicStage | null | undefined
): boolean {
  const left = stage?.playersLeft;
  const paid = stage?.spotsPaid;
  if (
    !stage ||
    typeof left !== 'number' ||
    typeof paid !== 'number' ||
    !(left > 0) ||
    !(paid > 0) ||
    !Number.isFinite(left) ||
    !Number.isFinite(paid)
  )
    return true;
  if (paid === 1) return false;
  return (
    stage.inMoney === true ||
    stage.nearBubble === true ||
    stage.handForHand === true ||
    stage.handForHandExpected === true ||
    stage.finalTable === true ||
    left <= Math.max(paid + 1, Math.ceil(paid * THREE_BETTOR_NEAR_MONEY))
  );
}

export interface ThreeBettorAllInFourBetPrice {
  /** The equity the call is priced on: the lower of the two below. */
  readonly equity: number;
  /** The Horse's exact equity against every shown all-in 4-bet, and against the opener's alone. */
  readonly equityPooled: number;
  readonly equityOpener: number;
  /** The engine's own all-in call price of the call. */
  readonly price: AllInCallPrice;
  /** True where the equity clears the needed equity by the lock margin: the fold becomes the call. */
  readonly calls: boolean;
}

/**
 * The price of the call at the node; null where the node is not the measured one (depth, hand class, a table that is
 * not a population estimate) or the price cannot be taken. The caller establishes the public shape of the node (the
 * Horse's own second raise, one opponent all in with the third raise, nobody else live or to act).
 */
export function threeBettorAllInFourBetPrice(args: {
  hero: readonly Card[];
  effectiveBB: number;
  /** The chips the call costs (the Horse's stack at most). */
  call: number;
  /** The chips the Horse can win: the pot it can contest, its own chips already in included. */
  winnable: number;
  bubbleFactor: number;
  range?: Float64Array | null;
  openerRange?: Float64Array | null;
}): ThreeBettorAllInFourBetPrice | null {
  const range = args.range === undefined ? STORED_RANGE : args.range;
  const openerRange = args.openerRange === undefined ? STORED_OPENER_RANGE : args.openerRange;
  if (range === null || openerRange === null) return null;
  if (
    !Number.isFinite(args.effectiveBB) ||
    !(args.effectiveBB > THREE_BETTOR_DEPTH_ABOVE_BB) ||
    !(args.effectiveBB <= THREE_BETTOR_DEPTH_AT_MOST_BB)
  )
    return null;
  if (args.hero.length !== 2) return null;
  const cls = holdemClassOf(args.hero[0], args.hero[1]);
  if (cls === null || !THREE_BETTOR_CALL_CLASSES.has(cls)) return null;
  const equityPooled = holdemExactHeadsUpEquity(args.hero, range);
  const equityOpener = holdemExactHeadsUpEquity(args.hero, openerRange);
  if (equityPooled === null || equityOpener === null) return null;
  const equity = Math.min(equityPooled, equityOpener);
  const price = priceAllInCall({
    call: args.call,
    bubbleFactor: args.bubbleFactor,
    scenarios: [{ probability: 1, equity, winnable: args.winnable }],
  });
  if (price === null) return null;
  return {
    equity,
    equityPooled,
    equityOpener,
    price,
    calls: price.margin >= HOLDEM_TOURNAMENT_ALL_IN_LOCK_MARGIN,
  };
}
