/**
 * THE PAIRED-BOARD FOLD IS PRICED (omahaPairedBoardFoldIsPriced, default OFF, read `=== true`; PLO lead-24 worker
 * pairedfold25, 2026-12-22; docs/horse-root-causes.d/paired-board-fold-was-never-priced.md).
 *
 * Owner, 2026-10-25: a Horse must not call off a stack on a paired board without a full house. Owner, 2026-11-15: that
 * rule is REWRITTEN: no blanket rules; a fold or a call depends on the hand, the player and the pot size to value,
 * "NOT ALWAYS FOLD TO A BIG BET". PLO6: if it is not the nuts it is probably not good.
 *
 * The fold (HorsePloPairedBoardFold.ploPairedBoardMustFold) still read no price: every hand below a full house folded
 * to a committing bet, and the one exception built on 2026-11-15 (omahaPairedBoardFoldRespectsPrice) covers only a
 * straight or flush at a price of 0.25 or better, or a stack 60% in. Measured on Nov 22 - Dec 22 (Horse bettors, every
 * card known): hands beaten by at most 2% of the unseen two-card holdings, folded 90% of the time on the flop, had
 * +0.24 (cash) and +0.455 (tournaments) more all-in equity than the price asked.
 *
 * With the option on, where that fold is about to run, the call is priced:
 *
 *  HAND    the exact share of unseen two-card holdings that make a better Omaha hand than the Horse's on this board
 *          (its own cards and known dead cards removed, so its blockers to the full houses and quads count).
 *  RANGE   a measured table (HorseOmahaPairedBoardFoldPriceTables.json, scripts/ops/omaha-paired-board-fold-price-fit.py):
 *          the mean all-in equity that hands of that share had against the ACTUAL cards of the bettors of the same
 *          cell: game group (PLO4/5, or PLO6 on its own rows), cash or tournament, street, first bet or raise, bet
 *          size, heads-up or multiway, with its error clustered by bettor. One table for every bettor: nobody's
 *          identity is read.
 *  PRICE   call / (pot + call), the part of an all-in the Horse cannot match left out, plus the tournament survival
 *          premium exactly as the 2026-11-15 exception adds it.
 *  STACK   a call that does not end the betting (flop or turn, chips behind, the bettor not all in heads-up) is
 *          charged the measured shortfall of such calls against their all-in equity (PLO4/5). PLO6 has no such call
 *          on record, so in PLO6 the price stands the fold aside only when the call ends the betting.
 *
 * The fold stands aside when equity - 2 errors - charge >= price in a cell of at least 30 decisions and 10 bettors;
 * otherwise it stands, with a receipt naming its cell. Pure: no random draw, no telemetry, no opponent memory.
 * Never on the PLO6 river (plo6RiverFacingBetIsPricedOnShownHands owns it).
 */
import type { ActionRecord, Card, SeatPlayer } from '../types.js';
import { scoreOmahaHiPartial } from './HorseEval.js';
import { fiveCardScoreOfMasks } from './HorseFiveCardScore.js';
import { RANKS, RANK_VALUES, SUITS } from './PokerEngine.js';
import TABLES from './HorseOmahaPairedBoardFoldPriceTables.json';

export const PAIRED_FOLD_PRICE_VERSION: string = (TABLES as { version: string }).version;
/** Errors the equity must clear the price by. */
export const PAIRED_FOLD_PRICE_Z = 2;
/** A cell prices a call only with this many decisions and this many distinct bettors. */
export const PAIRED_FOLD_PRICE_MIN_N = 30;
export const PAIRED_FOLD_PRICE_MIN_BETTORS = 10;
export const PAIRED_FOLD_PRICE_VARIANTS: ReadonlySet<string> = new Set(['plo4', 'plo5', 'plo6']);
const TRIPS = 4;

type Cell = [n: number, equity: number, se: number, bettors: number];
const CELLS = (TABLES as unknown as { cells: Record<string, Cell> }).cells;
const CHARGES = (TABLES as unknown as { charge: Record<string, { charge: number }> }).charge;
const X_EDGES = (TABLES as unknown as { xEdges: number[] }).xEdges;
const SIZE_EDGES = (TABLES as unknown as { sizeEdges: number[] }).sizeEdges;

export interface PairedBoardFoldPriceInput {
  gameVariant: string | undefined;
  tournament: boolean;
  stage: string;
  board: Card[];
  hero: Pick<SeatPlayer, 'cards' | 'stack' | 'bet' | 'user_id' | 'seat'> & {
    knownDeadCards?: Card[];
  };
  players: Array<
    Pick<SeatPlayer, 'seat' | 'user_id' | 'is_folded' | 'is_all_in' | 'bet'> & {
      is_sitting_out?: boolean;
    }
  >;
  currentBet: number;
  toCall?: number;
  pot: number;
  /** The engine's tournament survival premium (icmRisk); 0 or absent in cash. */
  icmRisk?: number;
  actionHistory?: readonly ActionRecord[];
}

export type PairedBoardFoldPriceReason =
  | 'stand_aside'
  | 'priced_fold'
  | 'thin_cell'
  | 'no_cell'
  | 'plo6_chips_behind';

export interface PairedBoardFoldPriceVerdict {
  /** The fold stands aside: the decision it was given stands. */
  standAside: boolean;
  reason: PairedBoardFoldPriceReason;
  /** The table cell read (null: none exists for this spot). */
  key: string | null;
  n: number;
  bettors: number;
  equity: number;
  se: number;
  /** The realization charge applied (0 when the call ends the betting). */
  charge: number;
  price: number;
  /** Share of unseen two-card holdings that beat the Horse's hand. */
  beaten: number;
  /** The call ends the betting. */
  final: boolean;
  tripsOrBetter: boolean;
}

/** The exact share of unseen two-card holdings that make a better Omaha hand on this board. Null on overlap.
 *  Counted on rank masks (fiveCardScoreOfMasks), a holding leaving the count at its first better five cards: the same
 *  number as scoring every holding with scoreOmahaHiPartial (law), for a fraction of the time. */
export function pairedFoldBeatenShare(
  hole: Card[],
  board: Card[],
  dead: Card[] = []
): number | null {
  const key = (c: Card) => `${c.rank}${c.suit}`;
  const seen = new Set([...hole, ...board].map(key));
  if (seen.size !== hole.length + board.length) return null;
  for (const c of dead) seen.add(key(c));
  const mine = scoreOmahaHiPartial(hole, board);
  const bits: number[] = [];
  const suits: string[] = [];
  for (const rank of RANKS)
    for (const suit of SUITS)
      if (!seen.has(`${rank}${suit}`)) {
        bits.push(1 << RANK_VALUES[rank]);
        suits.push(suit);
      }
  // every three board cards: their rank masks and their suit when all three share one
  const t1: number[] = [];
  const t2: number[] = [];
  const t3: number[] = [];
  const ts: string[] = [];
  for (let x = 0; x < board.length; x++)
    for (let y = x + 1; y < board.length; y++)
      for (let z = y + 1; z < board.length; z++) {
        let once = 0;
        let twice = 0;
        let thrice = 0;
        for (const c of [board[x], board[y], board[z]]) {
          const b = 1 << RANK_VALUES[c.rank];
          thrice |= twice & b;
          twice |= once & b;
          once |= b;
        }
        t1.push(once);
        t2.push(twice);
        t3.push(thrice);
        ts.push(
          board[x].suit === board[y].suit && board[y].suit === board[z].suit ? board[x].suit : ''
        );
      }
  let beaters = 0;
  let total = 0;
  for (let i = 0; i < bits.length; i++)
    for (let j = i + 1; j < bits.length; j++) {
      total++;
      for (let t = 0; t < t1.length; t++) {
        let once = t1[t];
        let twice = t2[t];
        let thrice = t3[t];
        let four = thrice & bits[i];
        thrice |= twice & bits[i];
        twice |= once & bits[i];
        once |= bits[i];
        four |= thrice & bits[j];
        thrice |= twice & bits[j];
        twice |= once & bits[j];
        once |= bits[j];
        const flush = ts[t] !== '' && suits[i] === ts[t] && suits[j] === ts[t];
        if (fiveCardScoreOfMasks(once, twice, thrice, four, flush) > mine) {
          beaters++;
          break;
        }
      }
    }
  return total > 0 ? beaters / total : null;
}

const xBin = (x: number): number =>
  x <= X_EDGES[0] ? 0 : x <= X_EDGES[1] ? 1 : x <= X_EDGES[2] ? 2 : 3;
const sizeBin = (b: number): number => (b < SIZE_EDGES[0] ? 0 : b < SIZE_EDGES[1] ? 1 : 2);

/** Wagers on the street that raised the level: 1 = a first bet is faced, 2 or more = a raise. */
function levelRaises(history: readonly ActionRecord[] | undefined, stage: string): number {
  let level = 0;
  let raises = 0;
  for (const a of history ?? []) {
    if (String(a.stage) !== stage) continue;
    if (a.action !== 'bet' && a.action !== 'raise' && a.action !== 'all_in') continue;
    const amt = Number.isFinite(a.amount) ? Math.max(0, a.amount) : 0;
    if (amt > level + 1e-9) {
      level = amt;
      raises++;
    }
  }
  return raises;
}

/**
 * The priced verdict for a spot the paired-board fold is about to fold, or null outside the option's scope (not
 * PLO4/5/6, the PLO6 river, a board that is not a paired flop / turn / river, nothing to call). The caller has already
 * established that the fold applies (below a full house, a committing bet).
 */
export function pairedBoardFoldPrice(
  i: PairedBoardFoldPriceInput
): PairedBoardFoldPriceVerdict | null {
  try {
    const variant = String(i.gameVariant ?? '').toLowerCase();
    if (!PAIRED_FOLD_PRICE_VARIANTS.has(variant)) return null;
    const st =
      i.stage === 'flop' ? 'f' : i.stage === 'turn' ? 't' : i.stage === 'river' ? 'r' : null;
    if (st === null) return null;
    const gg = variant === 'plo6' ? 'plo6' : 'plo45';
    if (gg === 'plo6' && st === 'r') return null;
    const board = i.board ?? [];
    if (board.length !== (st === 'f' ? 3 : st === 't' ? 4 : 5)) return null;
    if (new Set(board.map((c) => c.rank)).size >= board.length) return null;
    const hole = i.hero.cards ?? [];
    if (hole.length !== Number(variant.at(-1))) return null;
    const stack = Number.isFinite(i.hero.stack) ? Math.max(0, i.hero.stack) : 0;
    const heroBet = Number.isFinite(i.hero.bet) ? Math.max(0, i.hero.bet || 0) : 0;
    const toCall = Number.isFinite(i.toCall)
      ? Math.max(0, i.toCall as number)
      : Math.max(0, (i.currentBet || 0) - heroBet);
    const pot = Number.isFinite(i.pot) ? Math.max(0, i.pot) : 0;
    const call = Math.min(toCall, stack);
    if (!(call > 0.005) || !(pot > 0)) return null;
    const beaten = pairedFoldBeatenShare(hole, board, i.hero.knownDeadCards ?? []);
    if (beaten === null) return null;
    const tripsOrBetter = Math.floor(scoreOmahaHiPartial(hole, board) / 0x100000) >= TRIPS;

    const live = i.players.filter((p) => !p.is_folded && p.is_sitting_out !== true);
    const headsUp = live.length === 2;
    const bettorAllIn = i.players.some(
      (p) => p.user_id !== i.hero.user_id && !p.is_folded && p.is_all_in && (p.bet || 0) > heroBet
    );
    const final = call >= stack - 0.005 || st === 'r' || (bettorAllIn && headsUp);
    const livePot = Math.max(0, pot - (toCall - call));
    const risk =
      Number.isFinite(i.icmRisk) && (i.icmRisk as number) > 0 ? (i.icmRisk as number) : 0;
    const price =
      call / (livePot + call) +
      (risk > 0 && stack > 0 ? risk * Math.sqrt(Math.min(1, call / stack)) : 0);

    const fmt = i.tournament ? 'trn' : 'cash';
    const kind = levelRaises(i.actionHistory, i.stage) >= 2 ? 'r' : 'b';
    const size = sizeBin(pot > toCall ? toCall / (pot - toCall) : 9);
    const x = xBin(beaten);
    const hu = headsUp ? 'hu' : 'mw';
    const keys = [
      `L0|${gg}|${fmt}|${st}|${kind}|${size}|${x}|${hu}`,
      `L1|${gg}|${fmt}|${st}|${kind}|${size}|${x}`,
      `L2|${gg}|${st}|${kind}|${size}|${x}`,
    ];
    let key: string | null = null;
    let cell: Cell | null = null;
    for (const k of keys) {
      const c = CELLS[k];
      if (c && c[0] >= PAIRED_FOLD_PRICE_MIN_N && c[3] >= PAIRED_FOLD_PRICE_MIN_BETTORS) {
        key = k;
        cell = c;
        break;
      }
    }
    const base = { beaten, final, tripsOrBetter, price };
    if (cell === null || key === null) {
      // the thin cells: the first level that holds any rows, then the pooled fallback; never enough to price a call
      const thinKey = [...keys, `L3|${gg}|${kind}|${x}|${hu}`].find((k) => CELLS[k] !== undefined);
      if (thinKey === undefined)
        return {
          ...base,
          standAside: false,
          reason: 'no_cell',
          key: null,
          n: 0,
          bettors: 0,
          equity: 0,
          se: 1,
          charge: 0,
        };
      const t = CELLS[thinKey];
      return {
        ...base,
        standAside: false,
        reason: 'thin_cell',
        key: thinKey,
        n: t[0],
        bettors: t[3],
        equity: t[1],
        se: t[2],
        charge: 0,
      };
    }
    const [n, equity, se, bettors] = cell;
    if (!final && gg === 'plo6')
      return {
        ...base,
        standAside: false,
        reason: 'plo6_chips_behind',
        key,
        n,
        bettors,
        equity,
        se,
        charge: 0,
      };
    const charge = final ? 0 : (CHARGES[`plo45|${fmt}`]?.charge ?? 1);
    const standAside = equity - PAIRED_FOLD_PRICE_Z * se - charge >= price - 1e-12;
    return {
      ...base,
      standAside,
      reason: standAside ? 'stand_aside' : 'priced_fold',
      key,
      n,
      bettors,
      equity,
      se,
      charge,
    };
  } catch {
    return null;
  }
}
