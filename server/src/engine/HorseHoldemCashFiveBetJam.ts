/**
 * THE 5-BET ALL IN OF A CASH GAME IS PRICED BY DEPTH (holdemCashFiveBetJamIsPricedByDepth, default OFF; PLO/NLH lane
 * worker cashtwo25, 2026-12-22).
 *
 * WHY. Facing a 4-bet in No Limit Hold'em cash a Horse moved all in whenever its hand strength cleared one fixed bar
 * (HorsePreflop.ts, "5-bet pots": 0.95 plus a small deep-stack step), whatever the stacks. Tournaments have had a depth
 * rule on this node since 2026-10-25 (past 60 big blinds only aces and kings put the stack in); the cash side never got
 * one. Measured on Horse-only hands with every card known (Dec 4 - Dec 21 2026): the 4-bet that is not all in is exactly
 * aces, kings, queens and ace-king, and it never folds to the 5-bet all in (0 of 301), so queens and ace-king all in at
 * 100 big blinds or deeper lost 22 +/- 9 big blinds a time (n 79) while under 100 they did not lose
 * (docs/horse-root-causes.d/the-cash-five-bet-jam-had-no-depth-price.md).
 *
 * WHAT. At one node (heads-up against a 4-bet that is NOT all in, every other player folded, 3 or more dealt in) the three
 * answers are priced in chips from the decision on, on the measured table (HorseHoldemCashFourBetRanges.json,
 * scripts/ops/holdem-cash-four-bet-range-fit.mjs):
 *   fold  0
 *   jam   foldShare x pot + (1 - foldShare) x (equity against the hands that continue x the final pot less fees - the jam)
 *   call  realization x equity against the whole 4-bet range x the pot after the call less fees - the call
 * The range is the measured share of each hand class among 4-bets at that depth (four depth bands, each pulled toward
 * all depths with 20 pseudo 4-bets, read between band centres), the Horse's own two cards removed exactly; foldShare and
 * the continuing range come from his measured answer to a 5-bet all in by class; realization is the measured share of raw
 * equity that calls of a 4-bet turned into chips. HorsePreflop asks for this price only where its bar says all in: a jam
 * the price does not rank first becomes the call or the fold the price names. Nothing else is changed.
 *
 * WHO IT IS APPLIED TO. The table is the Horses' own play, so it is read only against a 4-bettor whose PUBLIC record sits
 * inside the players it was measured on: 20 or more straight hands on record and a looseness (VPIP pulled toward the
 * table size's starting guess) under the line no Horse on record reaches. A loose player, a thin record, a heads-up
 * table: the bar as it is (people's 4-bets are wider; 2 measured answers by people are no range). Aces and kings are never
 * moved off the all in (aces: owner ruling, they get the stack in before the flop whenever they can; kings: below). Nothing here reads who he is.
 * Pure: no clock, no draw, no I/O.
 */
import type { Card, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { horseCallDeductionFraction } from './HorseCallDeductions.js';
import {
  holdemExactClassIndex,
  holdemExactClassPair,
  holdemExactHeadsUpEquity,
} from './HorseHoldemPreflopExactEquity.js';
import { NASH_PUSH_FOLD_V2 } from './HorseNashPushFoldV2.data.js';
import tables from './HorseHoldemCashFourBetRanges.json' with { type: 'json' };

const CLASSES: readonly string[] = NASH_PUSH_FOLD_V2.classes;
const T = tables as unknown as {
  version: string;
  rule: {
    looseVpip: number;
    priorHands: number;
    startingVpip: { full: number; short: number };
    minHands: number;
    minDealt: number;
    shrinkBets: number;
  };
  depth: {
    bands: ReadonlyArray<readonly [number, number | null]>;
    centre: ReadonlyArray<number | null>;
  };
  fourBet: Readonly<Record<string, readonly number[]>>;
  answer: Readonly<Record<string, { n: number; continued: number }>>;
  call: { n: number; realization: number | null };
};
export const CASH_FOUR_BET_RANGES_VERSION: string = T.version;
export const CASH_FIVE_BET_RULE = T.rule;
/** The long public window's half-life in hands (HorseOpponentExploit EXPLOIT_LONG_HALF_LIFE_HANDS; the law checks it). */
export const CASH_FIVE_BET_RECORD_HALF_LIFE = 120;
const DECAY = Math.pow(0.5, 1 / CASH_FIVE_BET_RECORD_HALF_LIFE);
/** The decayed count of `minHands` straight hands. */
export const CASH_FIVE_BET_MIN_EVIDENCE = (1 - Math.pow(DECAY, T.rule.minHands)) / (1 - DECAY);

const combosOf = (cls: string): number => (cls.length === 2 ? 6 : cls.endsWith('s') ? 4 : 12);
const BANDS = T.depth.bands.length;
const K = T.rule.shrinkBets;
/** counts[b][v]: 4-bets of class v in band b; pooled over the bands in `all`. */
const COUNTS: Float64Array[] = Array.from({ length: BANDS }, () => new Float64Array(169));
const ALL = new Float64Array(169);
for (const [cls, row] of Object.entries(T.fourBet)) {
  const v = CLASSES.indexOf(cls);
  if (v < 0) throw new Error(`HorseHoldemCashFourBetRanges.json: unknown hand class ${cls}`);
  for (let b = 0; b < BANDS; b++) {
    COUNTS[b][v] = Number(row[b]) || 0;
    ALL[v] += COUNTS[b][v];
  }
}
const ALL_N = ALL.reduce((a, x) => a + x, 0);
if (!(ALL_N > 0)) throw new Error('HorseHoldemCashFourBetRanges.json holds no 4-bet');
/** share[b][v]: the band's share of class v, pulled toward every depth with K pseudo 4-bets. */
const SHARE: Float64Array[] = COUNTS.map((row) => {
  const n = row.reduce((a, x) => a + x, 0);
  return row.map((x, v) => (x + (K * ALL[v]) / ALL_N) / (n + K));
});
const CENTRE: number[] = T.depth.centre.map((c, b) =>
  typeof c === 'number' && Number.isFinite(c)
    ? c
    : ((T.depth.bands[b][0] as number) +
        (T.depth.bands[b][1] ?? (T.depth.bands[b][0] as number) * 1.3)) /
      2
);
/** continued[v]: the share of 5-bet all-ins the class continued against, pulled toward every class with K answers. */
const CONTINUED = (() => {
  let n = 0;
  let c = 0;
  for (const a of Object.values(T.answer)) {
    n += a.n;
    c += a.continued;
  }
  const all = n > 0 ? c / n : 1;
  const out = new Float64Array(169).fill(all);
  for (const [cls, a] of Object.entries(T.answer)) {
    const v = CLASSES.indexOf(cls);
    if (v >= 0) out[v] = (a.continued + K * all) / (a.n + K);
  }
  return out;
})();
/** The measured share of raw equity a call of a 4-bet realizes. */
export const CASH_FOUR_BET_CALL_REALIZATION: number =
  typeof T.call.realization === 'number' && Number.isFinite(T.call.realization)
    ? T.call.realization
    : 0;

/** The per-combo weight of every class in the 4-bet range at `depthBb` (band shares read between band centres). */
export function cashFourBetRangeAt(depthBb: number): Float64Array {
  const out = new Float64Array(169);
  let lo = 0;
  while (lo + 1 < BANDS && depthBb >= CENTRE[lo + 1]) lo++;
  const hi = Math.min(BANDS - 1, lo + 1);
  const span = CENTRE[hi] - CENTRE[lo];
  const t = depthBb <= CENTRE[lo] || !(span > 0) ? 0 : Math.min(1, (depthBb - CENTRE[lo]) / span);
  for (let v = 0; v < 169; v++) {
    const s = SHARE[lo][v] * (1 - t) + SHARE[hi][v] * t;
    if (s > 0) out[v] = s / combosOf(CLASSES[v]);
  }
  return out;
}

export interface CashFiveBetPrice {
  readonly answer: 'jam' | 'call' | 'fold';
  readonly jam: number;
  readonly call: number;
  /** The share of the 4-bet range that folds to the all in (the Horse's cards removed). */
  readonly foldShare: number;
  readonly equityCalled: number;
  readonly equityRange: number;
}

/**
 * The three answers in chips from the decision on. pot: every chip in the middle now; call: what the Horse owes; jam:
 * the chips the all in puts in (never more than the 4-bettor can match); fees: the share of a contested pot the table
 * takes after the all in / after the call. Null where the cards or the range cannot be read.
 */
export function cashFiveBetPrice(
  hero: readonly Card[],
  depthBb: number,
  pot: number,
  call: number,
  jam: number,
  fees: { jam: number; call: number }
): CashFiveBetPrice | null {
  const h = holdemExactClassIndex(hero);
  if (h < 0 || !(pot > 0) || !(call > 0) || !(jam >= call) || !Number.isFinite(depthBb))
    return null;
  const range = cashFourBetRangeAt(depthBb);
  const continuing = new Float64Array(169);
  let all = 0;
  let cont = 0;
  for (let v = 0; v < 169; v++) {
    if (!(range[v] > 0)) continue;
    const n = holdemExactClassPair(h, v).combos;
    continuing[v] = range[v] * CONTINUED[v];
    all += range[v] * n;
    cont += continuing[v] * n;
  }
  if (!(all > 0)) return null;
  const equityRange = holdemExactHeadsUpEquity(hero, range);
  const equityCalled = cont > 0 ? holdemExactHeadsUpEquity(hero, continuing) : 0;
  if (equityRange === null || equityCalled === null) return null;
  const foldShare = Math.min(1, Math.max(0, 1 - cont / all));
  const jamValue =
    foldShare * pot +
    (1 - foldShare) * (equityCalled * (pot + 2 * jam - call) * (1 - fees.jam) - jam);
  const callValue =
    CASH_FOUR_BET_CALL_REALIZATION * equityRange * (pot + call) * (1 - fees.call) - call;
  return {
    answer: jamValue >= Math.max(callValue, 0) ? 'jam' : callValue > 0 ? 'call' : 'fold',
    jam: jamValue,
    call: callValue,
    foldShare,
    equityCalled,
    equityRange,
  };
}

/** A player's public record of entering pots: decayed hands and VPIP hands of the long window, his ring sizes together. */
export interface PublicVpipRecord {
  readonly hands: number;
  readonly vpip: number;
}

/** His looseness as the option reads it, or null on fewer than `minHands` straight hands of record. */
export function cashFourBettorLooseness(
  record: PublicVpipRecord | null,
  size: 'full' | 'short'
): number | null {
  if (!record || !Number.isFinite(record.hands) || !Number.isFinite(record.vpip)) return null;
  if (record.hands < CASH_FIVE_BET_MIN_EVIDENCE - 1e-6) return null;
  return (
    (record.vpip + T.rule.priorHands * T.rule.startingVpip[size]) /
    (record.hands + T.rule.priorHands)
  );
}

export type CashFiveBetVerdict =
  | ({
      readonly kind: 'priced';
      readonly depthBb: number;
      readonly looseness: number;
    } & CashFiveBetPrice)
  /** The node is this rule's but it stands down, and why. */
  | {
      readonly kind: 'stands_down';
      readonly why: 'premium_pair' | 'heads_up_table' | 'thin_record' | 'loose' | 'unpriced';
    };

/**
 * The verdict at this node, or null where the node is not this rule's. The caller has checked the game (two-card No
 * Limit Hold'em cash, one board, no straddle, no bomb pot, no All-In-Or-Fold). `recordOf` hands one player's public
 * record.
 */
export function cashFiveBetVerdict(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  dealt: number,
  recordOf: (userId: string) => PublicVpipRecord | null
): CashFiveBetVerdict | null {
  if (gs.stage !== 'preflop' || player.cards.length !== 2) return null;
  const call = Math.max(0, gs.currentBet - player.bet);
  // the Horse can still raise: a call that takes its whole stack is the all-in call rule's node, not this one
  if (!(call > 0) || !(player.stack > call + 1e-9)) return null;
  const live = gs.players.filter(
    (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  if (live.length !== 1) return null;
  const opp = live[0];
  if (opp.is_all_in || !(opp.stack > 1e-9) || opp.bet < gs.currentBet - 1e-9) return null;
  // three full raises, the last one his
  let raises = 0;
  let last = -1;
  for (const a of gs.actionHistory ?? []) {
    if (a.stage !== 'preflop') continue;
    if (a.action === 'raise' || a.action === 'bet' || (a.action === 'all_in' && a.isFullRaise)) {
      raises += 1;
      last = a.seat;
    }
  }
  if (raises !== 3 || last !== opp.seat) return null;
  const stand = (why: Extract<CashFiveBetVerdict, { kind: 'stands_down' }>['why']) =>
    ({ kind: 'stands_down', why }) as const;
  // Aces: owner ruling. Kings: the premium rule of the wager rules moves them all in whenever the bar only calls, so a
  // price read at the bar alone would make their answer depend on the seed; and past 275 big blinds, the only depth
  // where the price would fold them, the measurement does not clear its error (7 decisions, -100 +/- 69).
  const pair = player.cards[0].rank === player.cards[1].rank ? player.cards[0].rank : null;
  if (pair === 'A' || pair === 'K') return stand('premium_pair');
  if (dealt < T.rule.minDealt) return stand('heads_up_table');
  const looseness = cashFourBettorLooseness(recordOf(opp.user_id), dealt <= 5 ? 'short' : 'full');
  if (looseness === null) return stand('thin_record');
  if (looseness >= T.rule.looseVpip) return stand('loose');
  const bb = Number(gs.bigBlind);
  const pot = Number(gs.pot);
  const jam = call + Math.min(player.stack - call, opp.stack);
  const depthBb =
    Math.min(player.stack + player.totalInvested, opp.stack + opp.totalInvested) /
    (bb > 0 ? bb : NaN);
  const feeJam = horseCallDeductionFraction(player, gs, jam);
  const feeCall = horseCallDeductionFraction(player, gs, call);
  if (feeJam === null || feeCall === null || feeJam >= 1 || feeCall >= 1) return stand('unpriced');
  const price = cashFiveBetPrice(player.cards, depthBb, pot, call, jam, {
    jam: feeJam,
    call: feeCall,
  });
  if (price === null) return stand('unpriced');
  return { kind: 'priced', depthBb, looseness, ...price };
}
