/**
 * THE SHOWN RE-JAM RECORD (lane PLO lead-26, worker rejam38, 2026-12-25; record only: nothing reads it to decide).
 *
 * Root cause, docs/horse-root-causes.d/a-players-own-shown-re-jams-were-kept-nowhere.md: a Horse facing a re-jam, or a
 * jam over its 3-bet, in a Hold'em tournament prices the jammer on one table for every player. Some players re-jam far
 * wider than that table (measured Nov 7 - Dec 24 2026), and what tells them apart is not a public frequency: it is the
 * hands they SHOWED when such a jam was called. The platform kept that nowhere.
 *
 * WHAT ONE HAND ADDS. For a No Limit Hold'em TOURNAMENT hand (no bomb pot, and only a hand whose own public node says
 * it is not All-In-Or-Fold), for each player who made a preflop all-in RAISE after exactly one earlier raise (role
 * re-jam) or exactly two (role over-3-bet) AND whose holding the showdown revealed (ShowdownReveal: an unmucked
 * showdown entry, nothing else): ONE count in the cell [role][depth band][tier].
 *  - depth band: min(his total, the largest total of an opponent still in) / big blind, in the stored table's bands;
 *    totals are stack + chips committed this street, each from that player's OWN public node row (the sum does not
 *    change during a street, and the hands page carries only the actor's row);
 *  - tier: where the shown hand CLASS sits in the stored jam-by-role cell of that role and band (SHOWN_JAM_TIERS).
 * Only the derived cell index leaves this module: no card and no class is returned or stored. The same rule for every
 * player: there is no person / Horse input, no account age, no name. A Horse's dealt cards are never read; a Horse's
 * jam counts only when shown, exactly like anyone's.
 *
 * A hand that cannot be read with certainty adds nothing (no node on the jam, no stated All-In-Or-Fold flag, no
 * opponent total known): the record may undercount, it never guesses.
 */
import { NASH_PUSH_FOLD_V2 } from '../HorseNashPushFoldV2.data.js';
import { showdownRevealOf } from '../opponentRecord/ShowdownReveal.js';
import {
  HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS,
  HOLDEM_TOURNAMENT_JAM_BY_ROLE_DEPTH_EDGES,
  HOLDEM_TOURNAMENT_JAM_BY_ROLE_VERSION,
} from '../HorseHoldemTournamentJamByRole.data.js';
import { HOLDEM_CLASSES_STRONGEST_FIRST } from './ShownJamStrengthOrder.js';

export const SHOWN_JAM_ROLES = ['rejam', 'over3'] as const;
export type ShownJamRole = (typeof SHOWN_JAM_ROLES)[number];
/**
 * THE STORED TABLE THE TIERS ARE CUT FROM. A stored count means "a shown jam in tier t of THIS version's cell". If the
 * jam table is ever refitted its thirds move, so the record stops counting (it adds nothing) until this pin is moved
 * on purpose, with the stored records rebuilt or versioned (ShownJamRecord.test.ts pins the masses too).
 */
export const SHOWN_JAM_TABLE_VERSION = 'holdem-tournament-jam-by-role-v1';
/** Upper edges (inclusive) of the depth bands, big blinds: the stored table's own. */
export const SHOWN_JAM_DEPTH_EDGES: readonly number[] = HOLDEM_TOURNAMENT_JAM_BY_ROLE_DEPTH_EDGES;
const CLASS_INDEX = new Map<string, number>(NASH_PUSH_FOLD_V2.classes.map((c, i) => [c, i]));
/**
 * tiers[cell][c] = the tier (0 strong, 1 middle, 2 weak) of hand class c (HorseNashPushFoldV2 class order) inside the
 * stored cell `<role>|<depth band>` (else the role's pooled cell): the cell's own mass cut in thirds along
 * HOLDEM_CLASSES_STRONGEST_FIRST (a class whose cumulative share to its midpoint is under 1/3 is tier 0, under 2/3
 * tier 1, else 2). mass[cell] = the cell's share in each tier. Empty when the table is not the pinned version.
 */
export const SHOWN_JAM_TIERS: Readonly<
  Record<string, { readonly tiers: string; readonly mass: readonly number[] }>
> = (() => {
  const out: Record<string, { tiers: string; mass: number[] }> = {};
  if (HOLDEM_TOURNAMENT_JAM_BY_ROLE_VERSION !== SHOWN_JAM_TABLE_VERSION) return out;
  const order = HOLDEM_CLASSES_STRONGEST_FIRST.map((n) => CLASS_INDEX.get(n) ?? -1);
  if (order.length !== 169 || new Set(order).size !== 169 || order.includes(-1)) return out;
  for (const role of SHOWN_JAM_ROLES)
    for (let band = 0; band <= SHOWN_JAM_DEPTH_EDGES.length; band++) {
      const cell =
        HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[`${role}|${band}`] ??
        HOLDEM_TOURNAMENT_JAM_BY_ROLE_CELLS[role];
      if (!cell || cell.shares.length !== 169) continue;
      const tier = new Array<number>(169).fill(2);
      const mass = [0, 0, 0];
      let cum = 0;
      for (const c of order) {
        const sh = cell.shares[c]!;
        const mid = cum + sh / 2;
        const t = mid < 1 / 3 ? 0 : mid < 2 / 3 ? 1 : 2;
        tier[c] = t;
        mass[t] = mass[t]! + sh;
        cum += sh;
      }
      out[`${role}|${band}`] = { tiers: tier.join(''), mass };
    }
  return out;
})();
export const SHOWN_JAM_BANDS = SHOWN_JAM_DEPTH_EDGES.length + 1;
export const SHOWN_JAM_TIER_COUNT = 3;
/** The record's length: role x depth band x tier. */
export const SHOWN_JAM_FIELDS = SHOWN_JAM_ROLES.length * SHOWN_JAM_BANDS * SHOWN_JAM_TIER_COUNT;

export const shownJamIndex = (role: number, band: number, tier: number): number =>
  (role * SHOWN_JAM_BANDS + band) * SHOWN_JAM_TIER_COUNT + tier;
export const shownJamBandOf = (depthBB: number): number => {
  let b = 0;
  while (b < SHOWN_JAM_DEPTH_EDGES.length && depthBB > SHOWN_JAM_DEPTH_EDGES[b]!) b++;
  return b;
};

/** A stored shown-jam record: exactly SHOWN_JAM_FIELDS safe non-negative integers. Anything else reads as none. */
export function validShownJams(x: unknown): x is number[] {
  return (
    Array.isArray(x) &&
    x.length === SHOWN_JAM_FIELDS &&
    x.every((n) => Number.isSafeInteger(n) && (n as number) >= 0)
  );
}

const RANKS = 'AKQJT98765432';
const SUIT_OF: Record<string, string> = {
  h: 'h',
  d: 'd',
  c: 'c',
  s: 's',
  hearts: 'h',
  diamonds: 'd',
  clubs: 'c',
  spades: 's',
};
/** One revealed card, as the hand stores it ({rank, suit}) or as text ('Td'); null when it is neither. */
function cardOf(x: unknown): { r: number; s: string } | null {
  let rank: unknown;
  let suit: unknown;
  if (typeof x === 'string' && x.length >= 2) {
    rank = x.slice(0, -1) === '10' ? 'T' : x[0];
    suit = x[x.length - 1];
  } else if (x && typeof x === 'object') {
    rank = (x as { rank?: unknown }).rank;
    suit = (x as { suit?: unknown }).suit;
  }
  if (typeof rank !== 'string' || typeof suit !== 'string') return null;
  const r = RANKS.indexOf(rank === '10' ? 'T' : rank.toUpperCase());
  const s = SUIT_OF[suit.toLowerCase()];
  return r >= 0 && s ? { r, s } : null;
}
/** The class index (HorseNashPushFoldV2 order) of a revealed two-card holding; -1 when it is not one. */
function classIndexOf(holding: readonly unknown[]): number {
  if (holding.length !== 2) return -1;
  const a = cardOf(holding[0]);
  const b = cardOf(holding[1]);
  if (!a || !b || (a.r === b.r && a.s === b.s)) return -1;
  const hi = RANKS[Math.min(a.r, b.r)]!;
  const lo = RANKS[Math.max(a.r, b.r)]!;
  const name = a.r === b.r ? `${hi}${lo}` : `${hi}${lo}${a.s === b.s ? 's' : 'o'}`;
  return CLASS_INDEX.get(name) ?? -1;
}

const rec = (x: unknown): Record<string, unknown> | null =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
const fin = (x: unknown): number | null => {
  const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN;
  return Number.isFinite(n) ? n : null;
};
const NOT_A_DECISION = new Set([
  'sb',
  'bb',
  'blind',
  'ante',
  'straddle',
  'post',
  'kill_blind',
  'return',
  'dead',
]);

/** One preflop all-in raise of the hand, public facts only (the role and the depth band; no card). */
export interface PublicJam {
  userId: string;
  role: number;
  band: number;
  depthBB: number;
}

/**
 * The hand's preflop re-jams and jams over a 3-bet, from the public action log alone. Null outside the record's scope
 * (not a Hold'em tournament hand, a bomb pot, an All-In-Or-Fold hand or one that does not say). Never throws.
 */
export function publicJamsOfHand(row: unknown): PublicJam[] | null {
  try {
    const r = rec(row);
    if (!r || String(r.game_variant ?? '').toLowerCase() !== 'nlh' || r.tournament_id == null)
      return null;
    const bomb = r.bomb_pot;
    if (Array.isArray(bomb) ? bomb.length > 0 : bomb !== null && bomb !== undefined && rec(bomb))
      return null;
    const bb = fin(r.big_blind);
    if (bb === null || !(bb > 0) || !Array.isArray(r.actions)) return null;
    type A = {
      seat: number;
      user: string | null;
      action: string;
      amount: number;
      node: Record<string, unknown> | null;
      stack: number | null;
      sb: number | null;
    };
    const pre: A[] = [];
    for (const a of r.actions) {
      const o = rec(a);
      if (!o || o.stage !== 'preflop' || typeof o.action !== 'string') continue;
      const seat = fin(o.seat);
      if (seat === null) continue;
      const node = rec(o.publicNode);
      const own =
        node && Array.isArray(node.seats)
          ? (node.seats.find((s) => Array.isArray(s) && fin(s[0]) === seat) as
              | unknown[]
              | undefined)
          : undefined;
      pre.push({
        seat,
        user: typeof o.userId === 'string' ? o.userId : null,
        action: o.action,
        amount: fin(o.amount) ?? 0,
        node,
        stack: own ? fin(own[1]) : null,
        sb: own ? fin(own[2]) : null,
      });
    }
    // each seat's preflop total (stack + committed this street): the same at every one of its own node rows
    const totalOf = new Map<number, number>();
    for (const a of pre)
      if (a.stack !== null && a.sb !== null && !totalOf.has(a.seat))
        totalOf.set(a.seat, a.stack + a.sb);
    const dealt = new Set<number>();
    for (const p of Array.isArray(r.players) ? r.players : []) {
      const seat = fin(rec(p)?.seat);
      if (seat !== null) dealt.add(seat);
    }
    const folded = new Set<number>();
    const out: PublicJam[] = [];
    let raises = 0;
    for (const a of pre) {
      if (NOT_A_DECISION.has(a.action)) continue;
      if (a.action === 'fold') {
        folded.add(a.seat);
        continue;
      }
      if (a.action !== 'raise' && a.action !== 'bet' && a.action !== 'all_in') continue;
      if (!a.node || a.stack === null || a.sb === null) return out.length ? out : [];
      const cb = fin(a.node.currentBet) ?? 0;
      const to =
        a.action === 'all_in'
          ? a.sb + a.stack
          : a.action === 'bet'
            ? Math.max(a.amount, a.sb)
            : a.amount;
      const inc = Math.max(0, to - a.sb);
      const aggressive = a.action === 'all_in' ? to > cb + 1e-9 : true;
      if (!aggressive) continue;
      const allIn = inc > 0 && inc >= a.stack - 1e-9;
      if (allIn && (raises === 1 || raises === 2) && a.user) {
        // an All-In-Or-Fold hand is out, and so is a hand whose node does not say which it is
        if (a.node.allInOrFold !== false) return null;
        let other = 0;
        for (const s of dealt)
          if (s !== a.seat && !folded.has(s)) other = Math.max(other, totalOf.get(s) ?? 0);
        if (other > 0) {
          const depthBB = Math.min(a.stack + a.sb, other) / bb;
          out.push({ userId: a.user, role: raises - 1, band: shownJamBandOf(depthBB), depthBB });
        }
      }
      raises++;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * The record cell each player's SHOWN re-jam of this hand falls in: user id (as the hand's action log spells it) to
 * the cell index. Empty when the hand adds nothing. A player counts at most once per hand (his first such jam).
 */
export function shownJamCellsOfHand(row: unknown): Record<string, number> | null {
  const jams = publicJamsOfHand(row);
  if (!jams || jams.length === 0) return null;
  const shown = showdownRevealOf(row);
  if (shown.size === 0) return null;
  const out: Record<string, number> = {};
  for (const j of jams) {
    if (Object.hasOwn(out, j.userId)) continue;
    const holding = shown.get(j.userId.toLowerCase());
    if (!holding) continue;
    const cls = classIndexOf(holding);
    const cell = SHOWN_JAM_TIERS[`${SHOWN_JAM_ROLES[j.role]}|${j.band}`];
    if (cls < 0 || !cell) continue;
    const tier = Number(cell.tiers[cls]);
    if (tier === 0 || tier === 1 || tier === 2) out[j.userId] = shownJamIndex(j.role, j.band, tier);
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Add one hand's cell to a profile's record (integers; a sum is the same in any order). An absent record starts at
 * zeros. A stored record this engine does not recognise (another release's shape) is returned UNTOUCHED: it is never
 * counted into and never replaced.
 */
export function addShownJam(record: unknown, cell: number): unknown {
  if (!Number.isInteger(cell) || cell < 0 || cell >= SHOWN_JAM_FIELDS) return record;
  if (record === undefined) {
    const fresh = new Array<number>(SHOWN_JAM_FIELDS).fill(0);
    fresh[cell] = 1;
    return fresh;
  }
  if (!validShownJams(record)) return record;
  record[cell] = record[cell]! + 1;
  return record;
}
