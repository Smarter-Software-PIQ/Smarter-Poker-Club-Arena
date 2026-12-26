/**
 * A HEADS-UP NO-LIMIT HOLD'EM CASH FLOP OR TURN RAISE THAT CLOSES THE BETTING, PRICED (holdemFlopTurnClosingRaiseCallIsPriced,
 * default OFF; PLO / NLH strategy lane lead-24 worker raisefold24, 2026-12-22).
 *
 * WHY. The Horse bets, one opponent raises, and a call would end the betting. V66 charges the raise twice: its raise
 * stratum already prices the raiser on a raising range, then a fixed 0.10 of equity comes off again, one shade for every
 * hand from the 60th to the 96th percentile. With V66 off (range and shade) 4 of the 4 replayed folds of this kind call;
 * with the V20 cap off 0 of 4 do. Folds of top-15% hands here cost 107 +/- 21 bb each (40 folds, every card known); folds of
 * 60th-85th percentile hands are right.
 *
 * THE PRICE. win share x (pot + call - rake) - call, a fold = 0. The range is what people SHOWED when they made this
 * raise (HorseHoldemClosingRaiseRange.json: 58 raises, 30 players, each counted once), as a density per region of
 * holdings on this board, times the holdings each region still has. The table's own hands-shown check (Horse raisers
 * with every card known: shift +0.002 +/- 0.023) is applied, its error carried. A decision changes only when the value
 * clears one standard error. The Horse's own cards, the board, the pot, the price and the wagers are all it reads.
 *
 * SCOPE, each edge measured (the table's `pools`): not below the 85th percentile, not a 3rd or later wager of the
 * street, not with chips behind after the call. Never raises, applies no equity floor, draws nothing at random.
 */
import type { Card } from '../types.js';
import { holdemCardId, packHoldemBoardBits, scoreHoldemPlus2Ids } from './HorseEval.js';
import table from './HorseHoldemClosingRaiseRange.json' with { type: 'json' };

const FROM: readonly number[] = table.regions.from;
const DENSITY: readonly number[] = table.density;
const REGIONS = DENSITY.length;
const DRAW = FROM.length;
export const CLOSING_RAISE_TOP_CLASS: number = table.topClassFrom;
/** Holdings priced per region (at a fixed stride) and the stride over the 990 flop runouts (cost law). */
const REGION_SAMPLE = 24;
const FLOP_RUNOUT_STRIDE = 9;

const topStraight = (m: number): number => {
  const q = (m << 1) | ((m >> 12) & 1);
  for (let t = 13; t >= 4; t--) if (((q >> (t - 4)) & 31) === 31) return t;
  return 0;
};
/** A flush draw using a hole card, or straight outs of two ranks the board alone does not make. */
function realDraw(board: ArrayLike<number>, nb: number, a: number, b: number): boolean {
  let bm = 0;
  const suits = [0, 0, 0, 0];
  for (let i = 0; i < nb; i++) {
    bm |= 1 << ((board[i] as number) >> 2);
    suits[(board[i] as number) & 3]!++;
  }
  const sa = a & 3;
  const sb = b & 3;
  if (suits[sa]! + (sa === sb ? 2 : 1) === 4 || suits[sb]! + (sa === sb ? 2 : 1) === 4) return true;
  const full = bm | (1 << (a >> 2)) | (1 << (b >> 2));
  if (topStraight(full)) return false;
  let outs = 0;
  for (let r = 0; r < 13; r++)
    if (!((full >> r) & 1)) {
      const t = topStraight(full | (1 << r));
      if (t && t > topStraight(bm | (1 << r))) outs++;
    }
  return outs >= 2;
}

export interface ClosingRaiseShare {
  /** share of holdings the Horse's hand beats on this board now, ties half */
  percentile: number;
  /** win share against the range and its standard error (range sampling + the hands-shown check); 0 when out of class */
  win: number;
  se: number;
}

/** The Horse's percentile and its win share against people's closing-raise range. Null: not a flop or a turn. */
export function closingRaiseShare(
  hero: readonly Card[],
  board: readonly Card[]
): ClosingRaiseShare | null {
  const nb = board.length;
  if (hero.length !== 2 || (nb !== 3 && nb !== 4)) return null;
  const dead = new Uint8Array(52);
  const ids = new Uint8Array(5);
  const take = (c: Card): number => {
    const id = holdemCardId(c);
    if (id < 0 || dead[id]) return -1;
    dead[id] = 1;
    return id;
  };
  for (let i = 0; i < nb; i++) {
    const id = take(board[i] as Card);
    if (id < 0) return null;
    ids[i] = id;
  }
  const h0 = take(hero[0] as Card);
  const h1 = take(hero[1] as Card);
  if (h0 < 0 || h1 < 0) return null;
  const now = packHoldemBoardBits(ids, nb);
  const mineNow = scoreHoldemPlus2Ids(now, h0, h1, false);
  const live: number[] = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) live.push(c);
  const held: Array<{ a: number; b: number; v: number }> = [];
  let beaten = 0;
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i]!;
      const b = live[j]!;
      const v = scoreHoldemPlus2Ids(now, a, b, false);
      held.push({ a, b, v });
      beaten += v < mineNow ? 1 : v === mineNow ? 0.5 : 0;
    }
  const n = held.length;
  const percentile = beaten / n;
  if (percentile < CLOSING_RAISE_TOP_CLASS) return { percentile, win: 0, se: 0 };
  held.sort((x, y) => x.v - y.v || x.a - y.a || x.b - y.b);
  const byRegion: Array<Array<{ a: number; b: number }>> = Array.from(
    { length: REGIONS },
    () => []
  );
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && held[j + 1]!.v === held[i]!.v) j++;
    const p = (i + j + 1) / 2 / n;
    const strong = FROM.findIndex((from) => p >= from);
    for (let k = i; k <= j; k++) {
      const x = held[k]!;
      const g = strong >= 0 ? strong : realDraw(ids, nb, x.a, x.b) ? DRAW : DRAW + 1;
      byRegion[g]!.push(x);
    }
    i = j + 1;
  }
  const runouts: Array<[number, number]> = [];
  if (nb === 4) for (const c of live) runouts.push([c, -1]);
  else {
    let k = 0;
    for (let i = 0; i < live.length; i++)
      for (let j = i + 1; j < live.length; j++)
        if (k++ % FLOP_RUNOUT_STRIDE === 0) runouts.push([live[i]!, live[j]!]);
  }
  const picks = byRegion.map((list) => {
    if (list.length <= REGION_SAMPLE) return list;
    const step = list.length / REGION_SAMPLE;
    return Array.from({ length: REGION_SAMPLE }, (_, k) => list[Math.floor((k + 0.5) * step)]!);
  });
  const win = new Float64Array(REGIONS);
  const cnt = new Float64Array(REGIONS);
  for (const [x, y] of runouts) {
    ids[nb] = x;
    if (y >= 0) ids[nb + 1] = y;
    const bits = packHoldemBoardBits(ids, 5);
    const mine = scoreHoldemPlus2Ids(bits, h0, h1, false);
    for (let g = 0; g < REGIONS; g++)
      for (const { a, b } of picks[g]!) {
        if (a === x || b === x || a === y || b === y) continue;
        const v = scoreHoldemPlus2Ids(bits, a, b, false);
        cnt[g]! += 1;
        win[g]! += mine > v ? 1 : mine === v ? 0.5 : 0;
      }
  }
  let total = 0;
  let share = 0;
  for (let g = 0; g < REGIONS; g++) {
    const w = DENSITY[g]! * byRegion[g]!.length;
    if (!cnt[g]) continue;
    total += w;
    share += (w * win[g]!) / cnt[g]!;
  }
  if (!(total > 0)) return null;
  share /= total;
  let spread = 0;
  for (let g = 0; g < REGIONS; g++)
    if (cnt[g])
      spread += ((DENSITY[g]! * byRegion[g]!.length) / total) * (win[g]! / cnt[g]! - share) ** 2;
  return {
    percentile,
    win: Math.min(1, Math.max(0, share + table.shownHands.shift)),
    se: Math.sqrt(spread / table.fit.players + table.shownHands.se ** 2),
  };
}

/** The one decision: a call worth more than a fold by `marginSE` standard errors, a fold worth more by the same, or stands. */
export function closingRaiseVerdict(
  share: ClosingRaiseShare,
  winnable: number,
  toCall: number,
  rake: number
): 'call' | 'fold' | 'stands' {
  if (share.percentile < CLOSING_RAISE_TOP_CLASS) return 'stands';
  const prize = (winnable + toCall) * (1 - rake);
  const value = share.win * prize - toCall;
  const margin = table.marginSE * share.se * prize;
  return value > margin ? 'call' : value < -margin ? 'fold' : 'stands';
}
