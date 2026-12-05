/**
 * A HEADS-UP NO-LIMIT HOLD'EM CASH TURN OR RIVER WAGER PRICED BOTH WAYS (PLO-OWNER lead-14 lane NLH2SIDE, 2026-12-03;
 * option holdemFacingWagerIsPricedBothWays, default OFF; docs/horse-option-authority.d/holdemFacingWagerIsPricedBothWays.md).
 *
 * WHY. Every people-record reader built before it could only turn the brain's FOLD into a call (they were built to cure
 * over-folding): holdemRiverFacingBetPriorIsPeopleMeasured, holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced. A call
 * came from range-read equity and fixed one-pair shades that never read what THIS bettor's bets were shown to be, so a
 * value-honest bettor was paid off (NLH-CASH audit 2026-12-03: river calls -7.44 +/- 2.87 bb, turn -9.32 +/- 4.65, his
 * raises -81 +/- 33) while loose people's bets were still over-folded (turn after a checked flop 77% fold vs 45%).
 *
 * WHAT IT PRICES. Heads-up, the turn or the river, the Horse facing (F) the street's first bet or (R) a raise of its own
 * first wager of the street. His holdings are every two-card hand the board and the Horse's cards leave him, in the six
 * regions of HorseHoldemFacingBetPeoplePrior by their standing on the current board. The Horse's wins against each
 * region: on the river the exact showdown share, on the turn the exact equity over every river card (no later betting
 * counted). The shares of his wager by region, evidence order OWN -> PEOPLE -> EQUILIBRIUM:
 *  - river first bet: his shown river first bets of this line and size -> people's river cell (existing);
 *  - turn first bet: his first turn bets on this FLOP line and size (checked flop: the stab record; after a flop wager:
 *    HorseHoldemBetRead.holdemBetReadTurnLineOf), hidden bets counted -> people's turn cell of that flop line (the
 *    people table's turn cells, hidden bets counted) shrunk through the pooled size cell to the anchor;
 *  - raise: his raises of a heads-up turn/river first bet (holdemBetReadRaiseOf) -> people's raises
 *    (HorseHoldemFacingRaisePeoplePriorTables.json, scripts/ops/holdem-people-facing-raise-prior-fit.mjs) -> anchor;
 *  - the anchor: a wager laying the caller `toCall` to win `winnable` bluffs toCall / (winnable + toCall).
 * The value of the call and its error are holdemFacingBetPrice's (the error of the not-top share about THIS bettor).
 * The verdict: call when value - error > 0, fold when value + error < 0, else none (the decision stands).
 *
 * The same functions for every opponent: nothing is keyed on an account, a name or a person/Horse flag. Public actions,
 * shown cards and the Horse's own cards only. Pure; reads frozen tables; draws nothing from fastRandom.
 */
import {
  HOLDEM_FACING_BET_REGION_FROM,
  HOLDEM_FACING_BET_OWN_PRIOR_BETS,
  HOLDEM_FACING_BET_PRIOR_BETS,
  HOLDEM_TURN_FACING_BET_OWN_PRIOR_BETS,
  holdemFacingBetAnchor,
  holdemFacingBetSizeCell,
  type HoldemFacingBetLine,
  type HoldemFacingBetPot,
  type HoldemFacingBetPrice,
  type HoldemFacingBetRegions,
  type HoldemFacingBetShares,
} from './HorseHoldemFacingBetPeoplePrior.js';
import type { Card } from '../types.js';
import { holdemCardId, packHoldemBoardBits, scoreHoldemPlus2Ids } from './HorseEval.js';
import betTables from './HorseHoldemFacingBetPeoplePriorTables.json' with { type: 'json' };
import raiseTables from './HorseHoldemFacingRaisePeoplePriorTables.json' with { type: 'json' };

const BT = betTables as unknown as { cells: Record<string, HoldemFacingBetRegions> };
const RT = raiseTables as unknown as {
  version: string;
  ownShown: { priorStrength: number | null };
  cells: Record<string, HoldemFacingBetRegions>;
};
export const HOLDEM_FACING_RAISE_PEOPLE_PRIOR_VERSION: string = RT.version;
/** The measured between-raiser prior strength of people's raises (the river bets' when the fit could not measure it). */
export const HOLDEM_FACING_RAISE_OWN_PRIOR_BETS: number =
  RT.ownShown.priorStrength ?? HOLDEM_FACING_BET_OWN_PRIOR_BETS;

const R = 6;
const zeros = (): number[] => new Array<number>(R).fill(0);
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function shrink(
  cell: HoldemFacingBetRegions | undefined,
  parent: HoldemFacingBetRegions
): { p: HoldemFacingBetRegions; n: number } {
  const k = HOLDEM_FACING_BET_PRIOR_BETS;
  const c = cell ?? zeros();
  let n = 0;
  for (let i = 0; i < R; i++) n += c[i] as number;
  const p = zeros();
  for (let i = 0; i < R; i++) p[i] = ((c[i] as number) + k * (parent[i] as number)) / (n + k);
  return { p, n };
}
function total(c: readonly number[]): number {
  let n = 0;
  for (let i = 0; i < R; i++) n += fin(c[i]) && (c[i] as number) > 0 ? (c[i] as number) : 0;
  return n;
}
/** His counts against `k` pseudo-wagers of people's shares; no record: people's shares with the margin of a bettor
 *  about whom nothing is known (K_own discounted by the sampling error of people's cell). */
function ownOver(
  people: HoldemFacingBetShares,
  k: number,
  record: readonly number[] | null | undefined
): HoldemFacingBetShares & { shown: number } {
  const kEff = (k * people.n) / (k + people.n);
  const n = record ? total(record) : 0;
  if (!record || !(n > 0)) return { share: people.share, n: kEff, shown: 0 };
  const p = zeros();
  for (let i = 0; i < R; i++) {
    const v = fin(record[i]) && (record[i] as number) > 0 ? (record[i] as number) : 0;
    p[i] = (v + k * (people.share[i] as number)) / (n + k);
  }
  return { share: p, n: kEff + n, shown: n };
}

/** The anchor ratio of a wager laying `toCall` to win `winnable`: the s with s / (1 + 2 s) = toCall / (winnable + toCall). */
export function holdemFacingWagerAnchorRatio(toCall: number, winnable: number): number {
  const d = winnable - toCall;
  return toCall > 0 && d > 0 ? toCall / d : 0;
}

/** People's shares for the first bet of a heads-up turn of `ratio` pots on flop line `line`, in this pot type. */
export function holdemTurnFacingWagerPeopleShares(
  ratio: number,
  line: HoldemFacingBetLine,
  pot: HoldemFacingBetPot | null
): HoldemFacingBetShares {
  const size = holdemFacingBetSizeCell(ratio);
  const any = shrink(BT.cells[`turn|any|${size}|all|all`], holdemFacingBetAnchor(ratio));
  const cash = shrink(BT.cells[`turn|cash|${size}|all|all`], any.p);
  let last = shrink(BT.cells[`turn|cash|${size}|${line}|all`], cash.p);
  if (pot) last = shrink(BT.cells[`turn|cash|${size}|${line}|${pot}`], last.p);
  return { share: last.p, n: last.n + HOLDEM_FACING_BET_PRIOR_BETS };
}
/** The shares of THIS bettor's first turn bet on flop line `line`: his record of that line and size -> people's. */
export function holdemTurnFacingWagerOwnShares(
  ratio: number,
  line: HoldemFacingBetLine,
  pot: HoldemFacingBetPot | null,
  record: readonly number[] | null | undefined
): HoldemFacingBetShares & { shown: number } {
  return ownOver(
    holdemTurnFacingWagerPeopleShares(ratio, line, pot),
    HOLDEM_TURN_FACING_BET_OWN_PRIOR_BETS,
    record
  );
}

/** People's shares for a raise of a heads-up `street` first bet in this pot type; `anchorRatio` sets the anchor. */
export function holdemFacingRaisePeopleShares(
  street: 'turn' | 'river',
  pot: HoldemFacingBetPot | null,
  anchorRatio: number
): HoldemFacingBetShares {
  const any = shrink(RT.cells[`raise|any|${street}|all`], holdemFacingBetAnchor(anchorRatio));
  const cash = shrink(RT.cells[`raise|cash|${street}|all`], any.p);
  const last = pot ? shrink(RT.cells[`raise|cash|${street}|${pot}`], cash.p) : cash;
  return { share: last.p, n: last.n + HOLDEM_FACING_BET_PRIOR_BETS };
}
/** The shares of THIS player's raise: his raises on that street -> people's. */
export function holdemFacingRaiseOwnShares(
  street: 'turn' | 'river',
  pot: HoldemFacingBetPot | null,
  anchorRatio: number,
  record: readonly number[] | null | undefined
): HoldemFacingBetShares & { shown: number } {
  return ownOver(
    holdemFacingRaisePeopleShares(street, pot, anchorRatio),
    HOLDEM_FACING_RAISE_OWN_PRIOR_BETS,
    record
  );
}

/** The two-sided verdict of a price: call when its value clears its error, fold when it is below zero by more than
 *  its error, else null (the decision stands). */
export function holdemFacingWagerVerdict(
  price: HoldemFacingBetPrice | null
): 'call' | 'fold' | null {
  if (!price || !fin(price.value) || !fin(price.error)) return null;
  if (price.value - price.error > 0) return 'call';
  if (price.value + price.error < 0) return 'fold';
  return null;
}

/** The bettor's line on the flop for a turn first bet: x nobody wagered, b he made the flop's last wager, c the other. */
export function holdemFacingWagerFlopLineOf(
  history: ReadonlyArray<{ seat: number; stage?: unknown; action?: unknown }> | undefined,
  bettorSeat: number
): HoldemFacingBetLine {
  let last: number | null = null;
  for (const a of Array.isArray(history) ? history : []) {
    const act = String(a.action);
    if (String(a.stage) === 'flop' && (act === 'bet' || act === 'raise' || act === 'all_in'))
      last = a.seat;
  }
  return last === null ? 'x' : last === bettorSeat ? 'b' : 'c';
}

/**
 * The Horse's exact equity on this turn (every river card, ties half) against his holdings of each TURN region: the
 * same numbers as HorseHoldemFacingBetPeoplePrior.holdemTurnFacingBetRegionEquities, bit for bit (the law compares them),
 * at a fraction of its cost. On a river card the score of a holding depends only on the ranks of its two cards and on
 * which of them is of the one suit that has three or more cards on the five-card board (no other suit can make a flush;
 * with no such suit, on the ranks alone), so each such class is scored once per river card and every holding of the
 * class reads it. Null when the cards do not make a turn. Draws nothing from fastRandom.
 */
export function holdemTurnFacingWagerRegionEquities(
  hero: readonly Card[],
  board: readonly Card[]
): { wins: HoldemFacingBetRegions; holdings: number } | null {
  if (hero.length !== 2 || board.length !== 4) return null;
  const dead = new Uint8Array(64);
  const ids = new Uint8Array(5);
  const suitCount = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const id = holdemCardId(board[i] as Card);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
    ids[i] = id;
    suitCount[id & 3] = (suitCount[id & 3] as number) + 1;
  }
  const h0 = holdemCardId(hero[0] as Card);
  const h1 = holdemCardId(hero[1] as Card);
  if (h0 < 0 || h1 < 0 || h0 === h1 || dead[h0] || dead[h1]) return null;
  dead[h0] = 1;
  dead[h1] = 1;
  const bits4 = packHoldemBoardBits(ids, 4);
  const ha = new Int32Array(1326);
  const hb = new Int32Array(1326);
  let n = 0;
  // where each holding stands on the turn: sorted by score (packed with its index, so the native numeric sort orders
  // equal scores as the stable sort of the scores would and every tie group is read whole)
  const packed = new Float64Array(1326);
  const score = new Float64Array(1326);
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      ha[n] = a;
      hb[n] = b;
      const v = scoreHoldemPlus2Ids(bits4, a, b, false);
      score[n] = v;
      packed[n] = v * 2048 + n;
      n++;
    }
  }
  if (n < 2) return null;
  const order = packed.subarray(0, n).sort();
  const regionOf = new Uint8Array(n);
  const from = HOLDEM_FACING_BET_REGION_FROM;
  for (let i = 0; i < n; ) {
    let j = i;
    const v = score[(order[i] as number) % 2048] as number;
    while (j + 1 < n && score[(order[j + 1] as number) % 2048] === v) j++;
    const p = (i + j) / 2 / (n - 1);
    let region = R - 1;
    for (let r = 0; r < R; r++)
      if (p >= (from[r] as number)) {
        region = r;
        break;
      }
    for (let k = i; k <= j; k++) regionOf[(order[k] as number) % 2048] = region;
    i = j + 1;
  }
  // the holdings by class (ranks and which card is of the flush suit), per flush suit a river card can make: counts by
  // turn region, the total, and the holdings of each class
  const index = new Int32Array(52 * 52).fill(-1);
  for (let i = 0; i < n; i++) index[(ha[i] as number) * 52 + (hb[i] as number)] = i;
  type Classes = {
    k: number;
    slotOf: Int32Array;
    counts: Float64Array;
    total: Float64Array;
    members: Int32Array[];
  };
  const classes: (Classes | undefined)[] = [undefined, undefined, undefined, undefined, undefined];
  const classesOf = (dom: number): Classes => {
    const have = classes[dom + 1];
    if (have) return have;
    const keySlot = new Int32Array(26 * 26).fill(-1);
    const slotOf = new Int32Array(n);
    const list: number[][] = [];
    for (let i = 0; i < n; i++) {
      const a = ha[i] as number;
      const b = hb[i] as number;
      const ka = ((a >> 2) << 1) | ((a & 3) === dom ? 1 : 0);
      const kb = ((b >> 2) << 1) | ((b & 3) === dom ? 1 : 0);
      const key = ka < kb ? ka * 26 + kb : kb * 26 + ka;
      let k = keySlot[key] as number;
      if (k < 0) {
        k = list.length;
        keySlot[key] = k;
        list.push([]);
      }
      slotOf[i] = k;
      (list[k] as number[]).push(i);
    }
    const counts = new Float64Array(list.length * R);
    const total = new Float64Array(list.length);
    for (let i = 0; i < n; i++) {
      const k = slotOf[i] as number;
      counts[k * R + (regionOf[i] as number)] =
        (counts[k * R + (regionOf[i] as number)] as number) + 1;
      total[k] = (total[k] as number) + 1;
    }
    const made: Classes = {
      k: list.length,
      slotOf,
      counts,
      total,
      members: list.map((m) => Int32Array.from(m)),
    };
    classes[dom + 1] = made;
    return made;
  };
  const win = zeros();
  const cnt = zeros();
  const out = new Int32Array(52);
  for (let c = 0; c < 52; c++) {
    if (dead[c]) continue;
    ids[4] = c;
    const bits5 = packHoldemBoardBits(ids, 5);
    const mine = scoreHoldemPlus2Ids(bits5, h0, h1, false);
    // the one suit that can make a flush on this five-card board (three or more of it), or none
    let dom = -1;
    for (let s2 = 0; s2 < 4; s2++)
      if ((suitCount[s2] as number) + ((c & 3) === s2 ? 1 : 0) >= 3) dom = s2;
    const t = classesOf(dom);
    // the holdings that hold the river card are not his: taken out of their class for this card
    let nOut = 0;
    for (let x = 0; x < 52; x++) {
      if (x === c || dead[x]) continue;
      const i = index[x < c ? x * 52 + c : c * 52 + x] as number;
      if (i < 0) continue;
      const k = t.slotOf[i] as number;
      const at = k * R + (regionOf[i] as number);
      t.counts[at] = (t.counts[at] as number) - 1;
      t.total[k] = (t.total[k] as number) - 1;
      out[nOut++] = i;
    }
    for (let k = 0; k < t.k; k++) {
      if (!((t.total[k] as number) > 0)) continue;
      const m = t.members[k] as Int32Array;
      let rep = -1;
      for (let q = 0; q < m.length; q++) {
        const i = m[q] as number;
        if (ha[i] !== c && hb[i] !== c) {
          rep = i;
          break;
        }
      }
      if (rep < 0) continue;
      const v = scoreHoldemPlus2Ids(bits5, ha[rep] as number, hb[rep] as number, false);
      const w = mine > v ? 1 : mine === v ? 0.5 : 0;
      const base = k * R;
      for (let r = 0; r < R; r++) {
        const x = t.counts[base + r] as number;
        if (!(x > 0)) continue;
        cnt[r] = (cnt[r] as number) + x;
        win[r] = (win[r] as number) + x * w;
      }
    }
    for (let q = 0; q < nOut; q++) {
      const i = out[q] as number;
      const k = t.slotOf[i] as number;
      const at = k * R + (regionOf[i] as number);
      t.counts[at] = (t.counts[at] as number) + 1;
      t.total[k] = (t.total[k] as number) + 1;
    }
  }
  const wins = zeros();
  for (let r = 0; r < R; r++)
    wins[r] = (cnt[r] as number) > 0 ? (win[r] as number) / (cnt[r] as number) : 0;
  return { wins, holdings: n };
}
