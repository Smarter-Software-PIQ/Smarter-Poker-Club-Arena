/**
 * ═══ THE BIG BLIND'S CALL OF ONE SMALL OPEN, PRICED AT THE EFFECTIVE DEPTH (2026-12-22, PLO lead-24 bbcall24) ════════
 * holdemTournamentBigBlindCallIsPricedAtEffectiveDepth, default OFF. Wired in HorseHoldemTournamentRaiseDefenceWiring.
 *
 * WHY. The preflop policy reads the Horse's OWN stack where the question is what he can win or lose against this raiser.
 * At 12 bb or less of his own (and in the M zones) a hold'em tournament Horse facing a raise jams or folds: there is no call.
 * Replayed over all 169 hands, the same 11.5 bb effective pot after one 2.2 bb open: 11.5 bb of his own calls 0.0%, 40 bb of
 * his own against an 11.5 bb raiser calls 42.7%. At 12-25 bb of his own the call bar carries a further 0.05. In one week
 * (Dec 4-10) 14,979 big-blind folds held a hand worth calling, +0.918 +/- 0.116 bb a fold (lane blindval24).
 *
 * WHAT. Only a FOLD is replaced: a call, a raise or an all in the engine chose is never read or changed here. The fold becomes
 * the call where the call is worth BIG_BLIND_CALL_MARGIN_BB at the lower of two realised shares, and the all in (12 bb
 * effective or less) where that beats such a call by the margin on the opener's measured fold and on 0.15 fewer folds.
 * Every input is measured on play dealt before 2026-12-11 (HorseHoldemTournamentBigBlindCall.data.ts) or read from the table: no
 * random draw, no clock, nobody's identity, no unshown card. Bars: lane bbcall24/BARS.md.
 */
import type { Card } from '../types.js';
import { HOLDEM_CLASSES, STRENGTH_ORDER, holdemClassOf } from './HorseHoldemTournamentAllInCall.js';
import { classVsClassEquity } from './HorseHoldemTournamentRaiseDefence.js';
import {
  BIG_BLIND_CALL_ADD_EDGES,
  BIG_BLIND_CALL_CLASSES,
  BIG_BLIND_CALL_DEPTH_EDGES,
  BIG_BLIND_CALL_OPENER_FOLD,
  BIG_BLIND_CALL_OPEN_RANGES,
  BIG_BLIND_CALL_SHARE,
} from './HorseHoldemTournamentBigBlindCall.data.js';

export const BIG_BLIND_CALL_OPTION =
  'holdemTournamentBigBlindCallIsPricedAtEffectiveDepth' as const;
/** The least value (bb over folding) that replaces a fold, and the least lead of the all in over the call. */
export const BIG_BLIND_CALL_MARGIN_BB = 0.25;
/** The second share the call must also clear (the lane's flat price before it was measured). */
export const BIG_BLIND_CALL_LOWER_SHARE = 0.7;
/** The all in must also stand with the opener folding this much less often than measured. */
export const BIG_BLIND_CALL_FOLD_STRESS = 0.15;
export const BIG_BLIND_CALL_MAX_EFF_BB = 25;
export const BIG_BLIND_CALL_JAM_MAX_EFF_BB = 12;
export const BIG_BLIND_CALL_MAX_OPEN_BB = 2.5;

export type BigBlindOpenerGroup = 'ep' | 'hj' | 'co' | 'btn' | 'sb';
export type BigBlindHandShape = keyof typeof BIG_BLIND_CALL_SHARE.shape;

if (
  BIG_BLIND_CALL_CLASSES.length !== 169 ||
  BIG_BLIND_CALL_CLASSES.some((c, i) => c !== HOLDEM_CLASSES[i])
)
  throw new Error('big blind call: the table class order is not HOLDEM_CLASSES');

const bucket = (x: number, edges: readonly number[]): number => {
  let i = 0;
  while (i < edges.length && x > edges[i]) i++;
  return i;
};
const RANKS = 'AKQJT98765432';

/** The hand shape the realised share is measured by. */
export function bigBlindHandShape(cls: string): BigBlindHandShape {
  const a = RANKS.indexOf(cls[0]);
  if (cls.length === 2) return a >= 8 ? 'pair22-66' : 'pair77+';
  const b = RANKS.indexOf(cls[1]);
  const s = cls[2] === 's' ? 'suited' : 'off';
  if (a === 0) return `A-${s}`;
  if (b <= 4) return `broadway-${s}`;
  if (b - a <= 2 && b <= 10) return `connected-${s}`;
  if (a <= 2) return `K/Q-high-${s}`;
  return `junk-${s}`;
}

/**
 * The opener's seat group, counted back from the big blind that was really posted: 'sb' where he posted the small blind,
 * else the live seats between him and the blinds (0 button, 1 cutoff, 2 hijack, more early). `dealtInOrder` is every dealt
 * seat in the order they act before the flop, the big blind last. A dead small blind therefore moves nobody's group.
 */
export function bigBlindOpenerGroup(
  opener: number,
  dealtInOrder: readonly number[],
  smallBlind: number | null
): BigBlindOpenerGroup | null {
  if (opener === smallBlind) return 'sb';
  const seats = dealtInOrder.slice(0, -1).filter((s) => s !== smallBlind);
  const i = seats.indexOf(opener);
  if (i < 0) return null;
  const after = seats.length - 1 - i;
  return after === 0 ? 'btn' : after === 1 ? 'co' : after === 2 ? 'hj' : 'ep';
}

/** The measured opening range of a seat group holding `chipsBB`: his own cell, else the seat group's, else every seat's. */
export function bigBlindOpenRange(
  group: BigBlindOpenerGroup,
  chipsBB: number
): { shares: readonly number[]; cell: string } {
  for (const cell of [`${group}|${bucket(chipsBB, BIG_BLIND_CALL_DEPTH_EDGES)}`, group]) {
    const shares = BIG_BLIND_CALL_OPEN_RANGES[cell];
    if (shares) return { shares, cell };
  }
  return { shares: BIG_BLIND_CALL_OPEN_RANGES.all, cell: 'all' };
}
/** The measured fold of the opener to a big blind all in that asks `addBB` more of him. */
export function bigBlindOpenerFold(
  group: BigBlindOpenerGroup,
  addBB: number
): { fold: number; cell: string } {
  const a = bucket(addBB, BIG_BLIND_CALL_ADD_EDGES);
  for (const cell of [`${group}|${a}`, `${a}`]) {
    const fold = BIG_BLIND_CALL_OPENER_FOLD[cell];
    if (fold !== undefined) return { fold, cell };
  }
  return { fold: BIG_BLIND_CALL_OPENER_FOLD.all, cell: 'all' };
}
/** The realised share of the pot, over its equity, that a really played big-blind call earned. */
export function bigBlindRealisedShare(
  cls: string,
  group: BigBlindOpenerGroup,
  effBB: number
): number {
  const s = BIG_BLIND_CALL_SHARE;
  return (
    s.base +
    s.blindOpener[group === 'sb' ? 1 : 0] +
    s.shape[bigBlindHandShape(cls)] +
    s.short[effBB <= BIG_BLIND_CALL_JAM_MAX_EFF_BB ? 1 : 0]
  );
}
/** The hero class's equity against the strongest `top` part (0..1) of a range given as per-class shares. */
function equityVsTop(hero: number, shares: readonly number[], top: number): number {
  let left = Number.POSITIVE_INFINITY;
  if (top < 1) {
    left = 0;
    for (let i = 0; i < 169; i++) left += shares[i];
    left *= Math.max(1e-9, top);
  }
  let num = 0;
  let den = 0;
  for (const v of STRENGTH_ORDER) {
    const w = Math.min(shares[v], left);
    if (w > 0) {
      num += w * classVsClassEquity(hero, v);
      den += w;
      left -= w;
      if (!(left > 1e-12)) break;
    }
  }
  return den > 0 ? num / den : 0;
}

export interface BigBlindCallSpot {
  readonly cards: readonly Card[];
  readonly group: BigBlindOpenerGroup;
  /** Big blinds: the pot before the answer, the call, the Horse's chips and the raiser's at the hand's start (bets
   *  included), the Horse's posted blind, the raise. */
  readonly potBB: number;
  readonly callBB: number;
  readonly heroBB: number;
  readonly raiserBB: number;
  readonly heroBetBB: number;
  readonly openBB: number;
  readonly canShove: boolean;
  /** The engine's bubble factor (1 or more; null: none is live). Asked only once a chip price clears the margin. */
  readonly bubbleFactor: () => number | null;
}
export interface BigBlindCallVerdict {
  readonly action: 'fold' | 'call' | 'all_in';
  readonly call: number;
  readonly lowerCall: number;
  /** Null above BIG_BLIND_CALL_JAM_MAX_EFF_BB or where no all in is offered. */
  readonly allIn: number | null;
  readonly equity: number;
  readonly share: number;
  readonly fold: number | null;
  readonly bubble: number;
  readonly rangeCell: string;
  readonly foldCell: string | null;
}

/** The priced answer that replaces a fold ('fold': the fold stands); null where the hand cannot be priced. */
export function priceBigBlindCall(s: BigBlindCallSpot): BigBlindCallVerdict | null {
  const cls = s.cards.length === 2 ? holdemClassOf(s.cards[0] as Card, s.cards[1] as Card) : null;
  const h = cls === null ? -1 : HOLDEM_CLASSES.indexOf(cls);
  if (cls === null || h < 0) return null;
  const nums = [s.potBB, s.callBB, s.heroBB, s.raiserBB, s.heroBetBB, s.openBB];
  if (!nums.every(Number.isFinite) || !(s.callBB > 0)) return null;
  const effBB = Math.min(s.heroBB, s.raiserBB);
  const range = bigBlindOpenRange(s.group, s.raiserBB);
  const equity = equityVsTop(h, range.shares, 1);
  const share = bigBlindRealisedShare(cls, s.group, effBB);
  const callAt = (r: number, f: number) => {
    const q = Math.max(0, Math.min(1, r * equity));
    return q * s.potBB - f * (1 - q) * s.callBB;
  };
  // the all in: the opener folds at his measured rate, else he holds the top of his range
  const add = effBB - s.openBB;
  const jams = s.canShove && effBB <= BIG_BLIND_CALL_JAM_MAX_EFF_BB && add > 0;
  const of = jams ? bigBlindOpenerFold(s.group, add) : null;
  const risk = effBB - s.heroBetBB;
  const called = (p: number) => equityVsTop(h, range.shares, 1 - p);
  const low = of ? Math.max(0, of.fold - BIG_BLIND_CALL_FOLD_STRESS) : 0;
  const parts = of ? [of.fold, low].map((p) => ({ p, e: called(p) })) : [];
  const jamAt = (f: number): number | null =>
    of
      ? Math.min(
          ...parts.map(
            ({ p, e }) => p * s.potBB + (1 - p) * (e * (s.potBB + add) - f * (1 - e) * risk)
          )
        )
      : null;
  const answer = (f: number): BigBlindCallVerdict => {
    const call = callAt(share, f);
    const lowerCall = callAt(Math.min(share, BIG_BLIND_CALL_LOWER_SHARE), f);
    const allIn = jamAt(f);
    const M = BIG_BLIND_CALL_MARGIN_BB;
    // The all in only takes the place of a call worth making: a hand not worth the call stays folded, however often the
    // opener folds today (against late opens at 8-12 bb the all in alone would price in any two cards).
    const action = !(lowerCall > M)
      ? 'fold'
      : allIn !== null && allIn > call + M
        ? 'all_in'
        : 'call';
    return {
      action,
      call,
      lowerCall,
      allIn,
      equity,
      share,
      fold: of?.fold ?? null,
      bubble: f,
      rangeCell: range.cell,
      foldCell: of?.cell ?? null,
    };
  };
  const chips = answer(1);
  // A bubble factor only lowers a price, so a fold in chips stands without asking for one.
  if (chips.action === 'fold') return chips;
  const f = s.bubbleFactor();
  return f !== null && Number.isFinite(f) && f > 1 ? answer(f) : chips;
}
