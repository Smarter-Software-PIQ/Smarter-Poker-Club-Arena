/**
 * THE OPENER FACING A RE-RAISE, PRICED (holdemTournamentOpenerFacingReraiseIsPriced, default OFF; lead-20 worker
 * reraise20, 2026-12-13).
 *
 * The leak it answers (lane audit nlh7-trn-pre, Dec 6-13, person hands): in No Limit Hold'em tournaments the opener
 * folded 54.2% (333 of 614) to a re-raise that was not all in; 216 of those folds were proven wrong on the Horse's own
 * cards (475 bb in the week), because the facing-3-bet bars of HorsePreflop are a fixed share of the opener's range,
 * not a price against the re-raiser.
 *
 * Node (every condition, else the decision is returned unchanged): a two-card no-limit hold'em tournament hand, one
 * board, no straddle, no bomb pot, not All-In-Or-Fold (the host's scope test); preflop; the Horse made the FIRST raise
 * (nobody limped or raised before it) and now faces exactly ONE re-raise (raise index 2, all in or not) by one player;
 * everybody else has folded. The answer is the best of fold, call and all in, each priced on the Horse's own two
 * cards against the re-raiser's MEASURED re-raise range (HorseHoldemTournamentOpenerReraise.data.ts: by all-in or
 * not, his effective depth and his seat group, each player counted once, a cell needing 10 players and no player
 * over 30% of its hands, else its parent), stretched by his own record where it clears two standard errors
 * (HorseHoldemTournamentRejamRange.rejamOwnScale). The call of a non-all-in re-raise is taken at the MEASURED
 * realisation of the opener's call (same data file: realised chips over equity, by position and stack-to-pot after
 * the call); the all in at his MEASURED fold to the opener's all-in 4-bet (he calls with the top of his range). In the
 * prize zone every loss is weighted by the engine's exact pairwise bubble factor against the re-raiser (the host's
 * pairwiseFactor: HorseLogic.opponentPayJumpFactor). The answer is the best of the three, a function of the state
 * alone (the option-off answer at this point can differ from seed to seed, so keeping it within a margin would carry
 * that draw into the priced answer); a non-all-in 4-bet is never made and an option-off non-all-in 4-bet is never
 * replaced; the all in is offered only at OPENER_RERAISE_JAM_MAX_BB effective or less. Two-way: a call becomes a fold
 * where the price says fold. HorseLogic runs it as the LAST step of the decision (holdemOpenerReraiseFinal), on the
 * answer every rule and arbiter has already given, so the priced answer is a function of the state alone.
 *
 * Pure arithmetic: no clock, no random draw, no identity (nothing reads whether the re-raiser is a person or a Horse;
 * he is told apart only by his own record), no unshown card.
 *
 * THE SUCCESSOR (holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer, default OFF; lead-21 worker reraise21,
 * 2026-12-17). The predecessor above was graded once (Dec 14 hands) and failed only its determinism bar: at hand
 * 828881f8 seat 6 the option-off answer was a non-all-in 4-bet on two seeds and an all in on the third; the predecessor
 * keeps an option-off non-all-in 4-bet ("kept_raise") and an option-off all in deeper than OPENER_RERAISE_JAM_MAX_BB, so
 * the seed passed through those two kept paths. The successor answers EVERY priced node with the best priced action
 * (openerReraiseBest) whatever the option-off answer was, a non-all-in 4-bet and a deep all in included, and writes the
 * answer in one canonical form (fold; call for the call; all_in for the all in), so the answer is one function of the
 * cards, the stacks and the measured tables. Why the 4-bet is not priced as a fourth candidate: the re-raiser's answer
 * to a non-all-in 4-bet is measured on Horses only (4,471 answered 4-bets Nov 23 - Dec 13 from 986 re-raisers, 3 of them
 * with a person re-raising), pricing it needs two more measured layers (a called 4-bet pot's realisation, the answer to a
 * 5-bet: 176 in three weeks), and the engine's own 4-bet size does not exist on a seed whose off answer is not a 4-bet.
 * Where the node cannot be priced (no measured range or equity) the option-off answer passes through untouched, the same
 * for every off answer. With only the predecessor's switch on, every line below behaves exactly as graded.
 *
 * THE SECOND SUCCESSOR (holdemTournamentReraisedOpenerIsPricedBySize, default OFF; lead-23 worker reraise22,
 * 2026-12-18). The every-answer option was graded once (Dec 17 hands): chips +1.287 +/- 0.216 bb per changed decision
 * (n 3,074), but Evidence NOT MET on scope (one limp-re-raise priced) and on the realisation bar (-0.849 +/- 0.617 bb).
 * Three source fixes, all behind the new switch (with only an older switch on, every line behaves as graded):
 *  1. THE NODE IS THE EXACT PUBLIC LINE (reraisedOpenerExactLine): folds, the Horse's one raise, folds, one re-raise by
 *     another player, folds. preflopRoles() keys roles by seat, so a limper who re-raised lost his limp and the
 *     predecessors priced a limp-re-raise (hand 721d1ef3 seat 3) with tables that hold none.
 *  2. THE RE-RAISE SIZE KEYS THE RANGE AND THE FOLD TO AN ALL IN (HorseHoldemTournamentReraisedOpener.data.ts): the
 *     re-raise-to amount over the open-to amount, three classes. Against a re-raise of 3.4x or more the predecessors'
 *     pooled cell was 2.5 points of equity too kind (n 1,300 and 1,020 on two days). The realisation there is fitted
 *     on calls with play left only (the predecessors' low stack-to-pot cells counted 852 calls that end the betting).
 *  3. IT STANDS ASIDE WHERE THE ENGINE'S OWN 4-BET LINE IS MEASURED TO BE WORTH MORE (reraisedOpenerFourBetLine): where
 *     the measured realised value of production non-all-in 4-bets in the node's cell (depth, the Horse's hand tier;
 *     mean - 2 SE, over the pot) times the pot beats the best priced answer, the handed answer is returned untouched,
 *     WHATEVER it is. The test reads the state only, never the handed answer, so on every seed the answer there is the
 *     option-off answer (the reraise20 leak kept the 4-bet and re-priced the other answers at the same state). The
 *     every-answer option replaced those 4-bets with a call: -6.1 +/- 2.2 bb each (n 182, two days).
 *  4. IT NEVER TOUCHES ACES, KINGS, QUEENS OR ACE-KING (reraisedOpenerIsStrongHand; lead-24 worker reraise22b,
 *     2026-12-20, lead-23 ruling): the handed answer stands, whatever it is, with no priced verdict.
 *  5. THE RANGE IS KEYED ON THE OPENER'S POSITION (reraisedOpenerPositionClass; lead-24 worker rangefix24, 2026-12-20):
 *     under the size level, the number of players who acted after the Horse's open (every one of them folded or made the
 *     re-raise), three classes. Re-raisers re-raise far tighter against an early open, and the Horse's strong hands are
 *     mostly early opens, so the pooled cell priced the re-raiser too weak exactly when the Horse was strong (held out,
 *     pre-window: equity offset +0.022 / -0.012 / -0.033 by class without the level, -0.002 / -0.008 / -0.010 with it).
 * The tables are fitted with two more source fixes (data file header): each re-raise is counted as the prior before card
 * removal (the engine removes the Horse's cards itself), and the call's realisation is fitted on results with the
 * all-in run-out luck removed (held-out Dec 14-18: +0.154 +/- 0.240 bb overall, -0.290 +/- 0.214 at low stack-to-pot).
 *
 * THE THIRD SUCCESSOR (holdemTournamentReraisedOpenerIsPricedByHandClass, default OFF; lead-24 worker rangeclass24,
 * 2026-12-20). Everything of the second successor (exact line, strong hands untouched, stand-aside, fold to an all in,
 * the 4-bet line) except the re-raiser's RANGE and the call's realisation (HorseHoldemTournamentReraisedOpenerByClass.data.ts):
 *  - a weight per hand class, not ten strength bins (a bin spreads its share evenly over its classes, so the range's
 *    shape inside a bin was never measured);
 *  - the opener's position by its exact count (1 .. 7, 8 or more players acting after the open), not three groups;
 *  - the opener-hand association: the Horse with class o prices against w(x) * exp(beta * g(o) * g(x)) (g = centred log
 *    strength place), because stronger opens meet stronger re-raises beyond card removal (bigger opens carry stronger
 *    hands and meet tighter re-raises); a marginal table cannot carry that and priced every strong opener too kind;
 *  - no own-record stretch (a per-class table has no strength axis to stretch).
 * Held out (fit to Dec 13, hands of Dec 14-18): equity offset +0.0011 +/- 0.0011 (n 18,826) where the second successor's
 * table read -0.0056; call residual +0.194 +/- 0.240 bb (n 6,619). With only an older switch on, every line behaves as
 * before: this successor's tables are read only behind its own switch.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import type { OpponentExploitRead } from './HorseOpponentExploit.js';
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
  holdemClassOf,
  holdemTopOfRange,
  preflopRoles,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import {
  rejamOwnScale,
  REJAM_OWN_SCALE_MAX,
  REJAM_OWN_SCALE_MIN,
} from './HorseHoldemTournamentRejamRange.js';
import {
  OPENER_RERAISE_BIN_EDGES,
  OPENER_RERAISE_DEPTH_EDGES,
  OPENER_RERAISE_FOLD_TO_JAM,
  OPENER_RERAISE_RANGES,
  OPENER_RERAISE_REALISATION,
  OPENER_RERAISE_SPR_EDGES,
} from './HorseHoldemTournamentOpenerReraise.data.js';
import {
  RERAISED_OPENER_BIN_EDGES,
  RERAISED_OPENER_DEPTH_EDGES,
  RERAISED_OPENER_FOLD_TO_JAM,
  RERAISED_OPENER_FOUR_BET_LINE,
  RERAISED_OPENER_LINE_DEPTH_EDGES,
  RERAISED_OPENER_LINE_TIER_EDGES,
  RERAISED_OPENER_POS_EDGES,
  RERAISED_OPENER_RANGES,
  RERAISED_OPENER_REALISATION,
  RERAISED_OPENER_SIZE_EDGES,
  RERAISED_OPENER_SPR_EDGES,
} from './HorseHoldemTournamentReraisedOpener.data.js';
import {
  RERAISED_OPENER_BY_CLASS_BETA,
  RERAISED_OPENER_BY_CLASS_DEPTH_EDGES,
  RERAISED_OPENER_BY_CLASS_POS_EDGES,
  RERAISED_OPENER_BY_CLASS_RANGES,
  RERAISED_OPENER_BY_CLASS_REALISATION,
  RERAISED_OPENER_BY_CLASS_SIZE_EDGES,
  RERAISED_OPENER_BY_CLASS_SPR_EDGES,
} from './HorseHoldemTournamentReraisedOpenerByClass.data.js';
import { deadSmallBlindPostsOf, deadSmallBlindRing } from './HorseSeatRoles.js';

export const OPENER_RERAISE_OPTION = 'holdemTournamentOpenerFacingReraiseIsPriced' as const;
/** The successor: every priced node answered with the best priced action, whatever the option-off answer was. */
export const OPENER_RERAISE_EVERY_ANSWER_OPTION =
  'holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer' as const;
/** The second successor: the exact public line, the re-raise size in the range, standing aside for the 4-bet line. */
export const RERAISED_OPENER_BY_SIZE_OPTION =
  'holdemTournamentReraisedOpenerIsPricedBySize' as const;
/** The third successor: the second's node and answers, priced against per-hand-class ranges. */
export const RERAISED_OPENER_BY_CLASS_OPTION =
  'holdemTournamentReraisedOpenerIsPricedByHandClass' as const;
/** The all in is offered only at this effective depth (big blinds) or less. */
export const OPENER_RERAISE_JAM_MAX_BB = 40;

export type ReraiserSeat = 'sb' | 'bb' | 'other';
export type OpenerReraiseAction = 'fold' | 'call' | 'all_in';

const bucket = (x: number, edges: readonly number[]): number => {
  for (let i = 0; i < edges.length; i++) if (x < edges[i]) return i;
  return edges.length;
};

/** Each class's place in STRENGTH_ORDER: the share of all hands stronger than its middle combo (0..1). */
const CLASS_PLACE: Float64Array = (() => {
  const out = new Float64Array(169);
  let cum = 0;
  for (const i of STRENGTH_ORDER) {
    const n = holdemClassComboCount(HOLDEM_CLASSES[i]);
    out[i] = (cum + n / 2) / 1326;
    cum += n;
  }
  return out;
})();

function densityAt(shares: readonly number[], x: number): number {
  let lo = 0;
  for (let b = 0; b < OPENER_RERAISE_BIN_EDGES.length; b++) {
    const hi = OPENER_RERAISE_BIN_EDGES[b];
    if (x < hi) return shares[b] / (hi - lo);
    lo = hi;
  }
  return 0;
}

/** The measured cell of a re-raise: the most specific cell with its own measurement (kind, depth, seat). */
export function openerReraiseRangeCell(
  kind: 'raise' | 'jam',
  depthBB: number,
  seat: ReraiserSeat
): string {
  const d = bucket(depthBB, OPENER_RERAISE_DEPTH_EDGES);
  for (const k of [`${kind}|${d}|${seat}`, `${kind}|${d}`])
    if (OPENER_RERAISE_RANGES[k]?.own === true) return k;
  return kind;
}

/** The re-raiser's range: his cell's measured composition, stretched along the strength order by his own scale. */
export function openerReraiseRange(
  kind: 'raise' | 'jam',
  depthBB: number,
  seat: ReraiserSeat,
  ownScale: number | null
): { range: HoldemClassRange; cell: string; scale: number } | null {
  if (!Number.isFinite(depthBB) || !(depthBB > 0)) return null;
  const cell = openerReraiseRangeCell(kind, depthBB, seat);
  const shares = OPENER_RERAISE_RANGES[cell]?.shares;
  if (!shares) return null;
  const scale =
    ownScale !== null && Number.isFinite(ownScale) && ownScale > 0
      ? Math.max(REJAM_OWN_SCALE_MIN, Math.min(REJAM_OWN_SCALE_MAX, ownScale))
      : 1;
  const range = new Float64Array(169);
  let max = 0;
  for (let i = 0; i < 169; i++) {
    const w = densityAt(shares, CLASS_PLACE[i] / scale);
    range[i] = w;
    if (w > max) max = w;
  }
  if (!(max > 0)) return null;
  for (let i = 0; i < 169; i++) range[i] /= max;
  return { range, cell, scale };
}

/** His measured fold to the opener's all-in 4-bet (non-all-in re-raises), the most specific own cell. */
export function openerReraiseFoldToJam(
  depthBB: number,
  seat: ReraiserSeat
): { fold: number; cell: string } {
  const d = bucket(depthBB, OPENER_RERAISE_DEPTH_EDGES);
  for (const k of [`${d}|${seat}`, `${d}`])
    if (OPENER_RERAISE_FOLD_TO_JAM[k]?.own === true)
      return { fold: OPENER_RERAISE_FOLD_TO_JAM[k].fold, cell: k };
  return { fold: OPENER_RERAISE_FOLD_TO_JAM.all.fold, cell: 'all' };
}

/** The measured realisation of the opener's call of a non-all-in re-raise (position, stack-to-pot after the call). */
export function openerReraiseRealisation(ip: boolean, spr: number): { r: number; cell: string } {
  const pos = ip ? 'ip' : 'oop';
  const b = bucket(Math.max(0, spr), OPENER_RERAISE_SPR_EDGES);
  for (const k of [`${pos}|${b}`, pos])
    if (OPENER_RERAISE_REALISATION[k]?.own === true)
      return { r: OPENER_RERAISE_REALISATION[k].r, cell: k };
  return { r: OPENER_RERAISE_REALISATION.all.r, cell: 'all' };
}

/** The spot, in big blinds. */
export interface OpenerReraiseSpot {
  /** The pot now (every chip in, the Horse's own included), capped at what the Horse can win. */
  potBB: number;
  /** The call (capped at the Horse's stack). */
  callBB: number;
  /** The Horse's equity against the re-raiser's range (call) and against the part of it that calls an all in. */
  equityCall: number;
  /** The realisation of the call (1 where the call ends the betting). */
  realisation: number;
  /** Bubble factors (1 off the prize zone) for the call's risk and the all in's risk. */
  bubbleCall: number;
  bubbleJam: number;
  /** The all in, null where it is not offered. f: his fold; equity vs his calling part; heroAdd / villainAdd: the
   *  chips each adds when he calls. */
  jam: { fold: number; equity: number; heroAddBB: number; villainAddBB: number } | null;
}

export interface OpenerReraiseEvs {
  fold: number;
  call: number;
  all_in: number | null;
}

/** EV from the decision onward relative to nothing (the fold is 0), losses weighted by the bubble factor. */
export function openerReraiseEvs(s: OpenerReraiseSpot): OpenerReraiseEvs {
  const bfc = Number.isFinite(s.bubbleCall) && s.bubbleCall >= 1 ? s.bubbleCall : 1;
  const bfj = Number.isFinite(s.bubbleJam) && s.bubbleJam >= 1 ? s.bubbleJam : 1;
  const q = Math.max(0, Math.min(1, s.realisation * s.equityCall));
  const call = q * s.potBB - bfc * (1 - q) * s.callBB;
  let allIn: number | null = null;
  if (s.jam) {
    const f = Math.max(0, Math.min(1, s.jam.fold));
    const e = Math.max(0, Math.min(1, s.jam.equity));
    allIn =
      f * s.potBB +
      (1 - f) * (e * (s.potBB + s.jam.villainAddBB) - bfj * (1 - e) * s.jam.heroAddBB);
  }
  return { fold: 0, call, all_in: allIn };
}

/** The best priced action (ties: fold before call before all in) and whether it replaces the option-off one. */
export function openerReraiseChoice(
  evs: OpenerReraiseEvs,
  off: OpenerReraiseAction
): { best: OpenerReraiseAction; replace: boolean; gain: number } {
  const offEv = off === 'all_in' ? evs.all_in : evs[off];
  if (offEv === null || !Number.isFinite(offEv)) return { best: off, replace: false, gain: 0 };
  let best: OpenerReraiseAction = 'fold';
  let bestEv = -Infinity;
  for (const a of ['fold', 'call', 'all_in'] as const) {
    const v = a === 'all_in' ? evs.all_in : evs[a];
    if (v === null || !Number.isFinite(v)) continue;
    if (v > bestEv + 1e-12) {
      best = a;
      bestEv = v;
    }
  }
  if (best === off) return { best: off, replace: false, gain: 0 };
  return { best, replace: true, gain: bestEv - offEv };
}

/** The best priced action alone (ties: fold before call before all in); never reads the option-off answer. */
export function openerReraiseBest(evs: OpenerReraiseEvs): OpenerReraiseAction {
  let best: OpenerReraiseAction = 'fold';
  let bestEv = Number.isFinite(evs.fold) ? evs.fold : 0;
  for (const a of ['call', 'all_in'] as const) {
    const v = a === 'all_in' ? evs.all_in : evs[a];
    if (v === null || !Number.isFinite(v)) continue;
    if (v > bestEv + 1e-12) {
      best = a;
      bestEv = v;
    }
  }
  return best;
}

const RAISE_ACTIONS = new Set(['raise', 'bet', 'all_in']);

// ── The second successor's measured tables (holdemTournamentReraisedOpenerIsPricedBySize) ──────────────────────────

/** The size class of a non-all-in re-raise: the re-raise-to amount over the open-to amount. */
export function reraisedOpenerSizeClass(openTo: number, reraiseTo: number): number | null {
  if (!(openTo > 0) || !(reraiseTo > 0)) return null;
  return bucket(reraiseTo / openTo, RERAISED_OPENER_SIZE_EDGES);
}

/**
 * The opener's position class: the number of players who acted after the Horse's open and before its decision (each of
 * them folded or made the re-raise; reraisedOpenerExactLine counts them from the public actions), by
 * RERAISED_OPENER_POS_EDGES. Null for anything that is not a count of one or more.
 */
export function reraisedOpenerPositionClass(actedAfterOpen: number): number | null {
  if (!Number.isInteger(actedAfterOpen) || actedAfterOpen < 1) return null;
  return bucket(actedAfterOpen, RERAISED_OPENER_POS_EDGES);
}

/**
 * The measured cell of a re-raise with its size and the opener's position: kind, depth, seat, size and position
 * (non-all-in only), each with its parent.
 */
export function reraisedOpenerRangeCell(
  kind: 'raise' | 'jam',
  depthBB: number,
  seat: ReraiserSeat,
  size: number | null,
  position: number | null = null
): string {
  const d = bucket(depthBB, RERAISED_OPENER_DEPTH_EDGES);
  const keys = [`${kind}|${d}|${seat}`, `${kind}|${d}`];
  if (kind === 'raise' && size !== null) {
    keys.unshift(`${kind}|${d}|${seat}|${size}`);
    if (position !== null) keys.unshift(`${kind}|${d}|${seat}|${size}|${position}`);
  }
  for (const k of keys) if (RERAISED_OPENER_RANGES[k]?.own === true) return k;
  return kind;
}

/** The re-raiser's range from the size-keyed tables, stretched along the strength order by his own scale. */
export function reraisedOpenerRange(
  kind: 'raise' | 'jam',
  depthBB: number,
  seat: ReraiserSeat,
  size: number | null,
  position: number | null,
  ownScale: number | null
): { range: HoldemClassRange; cell: string; scale: number } | null {
  if (!Number.isFinite(depthBB) || !(depthBB > 0)) return null;
  const cell = reraisedOpenerRangeCell(kind, depthBB, seat, size, position);
  const shares = RERAISED_OPENER_RANGES[cell]?.shares;
  if (!shares) return null;
  const scale =
    ownScale !== null && Number.isFinite(ownScale) && ownScale > 0
      ? Math.max(REJAM_OWN_SCALE_MIN, Math.min(REJAM_OWN_SCALE_MAX, ownScale))
      : 1;
  const range = new Float64Array(169);
  let max = 0;
  for (let i = 0; i < 169; i++) {
    const x = CLASS_PLACE[i] / scale;
    let w = 0;
    let lo = 0;
    for (let b = 0; b < RERAISED_OPENER_BIN_EDGES.length; b++) {
      const hi = RERAISED_OPENER_BIN_EDGES[b];
      if (x < hi) {
        w = shares[b] / (hi - lo);
        break;
      }
      lo = hi;
    }
    range[i] = w;
    if (w > max) max = w;
  }
  if (!(max > 0)) return null;
  for (let i = 0; i < 169; i++) range[i] /= max;
  return { range, cell, scale };
}

/** His measured fold to the opener's all-in 4-bet, the most specific own cell (depth, seat, size). */
export function reraisedOpenerFoldToJam(
  depthBB: number,
  seat: ReraiserSeat,
  size: number | null
): { fold: number; cell: string } {
  const d = bucket(depthBB, RERAISED_OPENER_DEPTH_EDGES);
  const keys = [`${d}|${seat}`, `${d}`];
  if (size !== null) keys.unshift(`${d}|${seat}|${size}`);
  for (const k of keys)
    if (RERAISED_OPENER_FOLD_TO_JAM[k]?.own === true)
      return { fold: RERAISED_OPENER_FOLD_TO_JAM[k].fold, cell: k };
  return { fold: RERAISED_OPENER_FOLD_TO_JAM.all.fold, cell: 'all' };
}

/** The measured realisation of the opener's call with play left (position, stack-to-pot after the call). */
export function reraisedOpenerRealisation(ip: boolean, spr: number): { r: number; cell: string } {
  const pos = ip ? 'ip' : 'oop';
  const b = bucket(Math.max(0, spr), RERAISED_OPENER_SPR_EDGES);
  for (const k of [`${pos}|${b}`, pos])
    if (RERAISED_OPENER_REALISATION[k]?.own === true)
      return { r: RERAISED_OPENER_REALISATION[k].r, cell: k };
  return { r: RERAISED_OPENER_REALISATION.all.r, cell: 'all' };
}

/**
 * The measured value of the engine's own non-all-in 4-bet line in the node's cell (effective depth, the Horse's hand
 * tier): realised chips from the decision onward over the pot at the decision, mean - 2 SE. Null where the cell has no
 * measurement of its own (it has no parent: an unmeasured cell never stands aside).
 */
export function reraisedOpenerFourBetLine(
  depthBB: number,
  handPlace: number
): { low: number; cell: string } | null {
  if (!Number.isFinite(depthBB) || !Number.isFinite(handPlace)) return null;
  const cell = `${bucket(depthBB, RERAISED_OPENER_LINE_DEPTH_EDGES)}|${bucket(handPlace, RERAISED_OPENER_LINE_TIER_EDGES)}`;
  const c = RERAISED_OPENER_FOUR_BET_LINE[cell];
  if (!c || c.own !== true || !Number.isFinite(c.low)) return null;
  return { low: c.low, cell };
}

/** A hand's place in the strength order (0 strongest .. 1), null for anything that is not two hold'em cards. */
export function reraisedOpenerHandPlace(cards: readonly Card[]): number | null {
  if (cards.length !== 2) return null;
  const cls = holdemClassOf(cards[0], cards[1]);
  const i = cls === null ? -1 : HOLDEM_CLASSES.indexOf(cls);
  return i < 0 ? null : CLASS_PLACE[i];
}

/** The hands the second successor never touches (aces, kings, queens, ace-king suited and offsuit). */
export const RERAISED_OPENER_STRONG_HANDS: ReadonlySet<string> = new Set([
  'AA',
  'KK',
  'QQ',
  'AKs',
  'AKo',
]);

/** True when the Horse's two cards are one of RERAISED_OPENER_STRONG_HANDS (false for anything else). */
export function reraisedOpenerIsStrongHand(cards: readonly Card[]): boolean {
  if (cards.length !== 2) return false;
  const cls = holdemClassOf(cards[0], cards[1]);
  return cls !== null && RERAISED_OPENER_STRONG_HANDS.has(cls);
}

// ── The third successor's measured tables (holdemTournamentReraisedOpenerIsPricedByHandClass) ──────────────────────

/** The association score of a class: ln(strength place) minus its combo-weighted mean (the fit's g). */
const CLASS_G: Float64Array = (() => {
  const out = new Float64Array(169);
  let sum = 0;
  for (let i = 0; i < 169; i++) {
    out[i] = Math.log(CLASS_PLACE[i]);
    sum += out[i] * holdemClassComboCount(HOLDEM_CLASSES[i]);
  }
  const mean = sum / 1326;
  for (let i = 0; i < 169; i++) out[i] -= mean;
  return out;
})();

/** The association score the third successor uses (tests and the law's independent check read it). */
export function reraisedOpenerClassScore(classIndex: number): number {
  return CLASS_G[classIndex];
}

/** The opener's exact position class: players who acted after the open, by RERAISED_OPENER_BY_CLASS_POS_EDGES. */
export function reraisedOpenerClassPositionClass(actedAfterOpen: number): number | null {
  if (!Number.isInteger(actedAfterOpen) || actedAfterOpen < 1) return null;
  return bucket(actedAfterOpen, RERAISED_OPENER_BY_CLASS_POS_EDGES);
}

/**
 * The per-class cell of a re-raise: kind, depth, seat, then (non-all-in) size and the opener's exact position, the most
 * specific cell with its own measurement.
 */
export function reraisedOpenerClassRangeCell(
  kind: 'raise' | 'jam',
  depthBB: number,
  seat: ReraiserSeat,
  size: number | null,
  position: number | null
): string {
  const d = bucket(depthBB, RERAISED_OPENER_BY_CLASS_DEPTH_EDGES);
  const keys = [`${kind}|${d}|${seat}`, `${kind}|${d}`];
  if (kind === 'raise' && size !== null) {
    keys.unshift(`${kind}|${d}|${seat}|${size}`);
    if (position !== null) keys.unshift(`${kind}|${d}|${seat}|${size}|${position}`);
  }
  for (const k of keys) if (RERAISED_OPENER_BY_CLASS_RANGES[k]?.own === true) return k;
  return kind;
}

/**
 * The range of one per-class cell as the Horse holding `heroCards` prices it: the cell's weights tilted by the measured
 * opener-hand association, w(x) * exp(beta * g(hero) * g(x)), scaled to a maximum of 1. The Horse's own cards are removed
 * once, later, by equityVsRange (the table is fitted as the range before card removal). Null for a cell without its own
 * weights or cards that are not two hold'em cards. The pricing path and the calibration law both read the range here.
 */
export function reraisedOpenerClassRangeOfCell(
  cell: string,
  heroCards: readonly Card[]
): HoldemClassRange | null {
  if (heroCards.length !== 2) return null;
  const heroCls = holdemClassOf(heroCards[0], heroCards[1]);
  const hero = heroCls === null ? -1 : HOLDEM_CLASSES.indexOf(heroCls);
  const w = RERAISED_OPENER_BY_CLASS_RANGES[cell]?.w;
  if (hero < 0 || !w || w.length !== 169) return null;
  const kind: 'raise' | 'jam' = cell.startsWith('jam') ? 'jam' : 'raise';
  const tilt = RERAISED_OPENER_BY_CLASS_BETA[kind] * CLASS_G[hero];
  const range = new Float64Array(169);
  let max = 0;
  for (let i = 0; i < 169; i++) {
    const v = w[i] > 0 ? w[i] * Math.exp(tilt * CLASS_G[i]) : 0;
    range[i] = v;
    if (v > max) max = v;
  }
  if (!(max > 0)) return null;
  for (let i = 0; i < 169; i++) range[i] /= max;
  return range;
}

/** The re-raiser's per-class range at the node's most specific own cell, as the Horse holding `heroCards` prices it. */
export function reraisedOpenerClassRange(
  kind: 'raise' | 'jam',
  depthBB: number,
  seat: ReraiserSeat,
  size: number | null,
  position: number | null,
  heroCards: readonly Card[]
): { range: HoldemClassRange; cell: string } | null {
  if (!Number.isFinite(depthBB) || !(depthBB > 0)) return null;
  const cell = reraisedOpenerClassRangeCell(kind, depthBB, seat, size, position);
  const range = reraisedOpenerClassRangeOfCell(cell, heroCards);
  return range ? { range, cell } : null;
}

/** The third successor's measured realisation of the call with play left (position, stack-to-pot after the call). */
export function reraisedOpenerClassRealisation(
  ip: boolean,
  spr: number
): { r: number; cell: string } {
  const pos = ip ? 'ip' : 'oop';
  const b = bucket(Math.max(0, spr), RERAISED_OPENER_BY_CLASS_SPR_EDGES);
  for (const k of [`${pos}|${b}`, pos])
    if (RERAISED_OPENER_BY_CLASS_REALISATION[k]?.own === true)
      return { r: RERAISED_OPENER_BY_CLASS_REALISATION[k].r, cell: k };
  return { r: RERAISED_OPENER_BY_CLASS_REALISATION.all.r, cell: 'all' };
}

/** The size class of a non-all-in re-raise under the third successor's edges. */
export function reraisedOpenerClassSizeClass(openTo: number, reraiseTo: number): number | null {
  if (!(openTo > 0) || !(reraiseTo > 0)) return null;
  return bucket(reraiseTo / openTo, RERAISED_OPENER_BY_CLASS_SIZE_EDGES);
}

const VOLUNTARY_ACTIONS = new Set(['fold', 'call', 'check', 'bet', 'raise', 'all_in']);

/**
 * The exact public line of the node: folds, ONE raise by the Horse, folds, ONE re-raise (a raise or an all in above the
 * Horse's raise) by another seat, folds. Any other voluntary action before the decision (a limp, a completion, a call,
 * a check, an all in that is not a raise, a third raise) puts the decision outside the node. Returns the open-to and
 * re-raise-to amounts and the number of voluntary actions after the open (the folds and the re-raise: every player who
 * acted after the Horse), or null. Forced posts (blinds, antes) are not voluntary actions and are skipped.
 */
export function reraisedOpenerExactLine(
  history: ReadonlyArray<{ seat: number; action: string; amount: number }>,
  heroSeat: number,
  bigBlind: number
): { openTo: number; reraiseTo: number; reraiserSeat: number; actedAfterOpen: number } | null {
  let level = bigBlind;
  let open: number | null = null;
  let reraise: { to: number; seat: number } | null = null;
  let actedAfterOpen = 0;
  for (const a of history) {
    if (!VOLUNTARY_ACTIONS.has(a.action)) continue;
    if (open !== null) actedAfterOpen++;
    if (a.action === 'fold') continue;
    const raises = RAISE_ACTIONS.has(a.action) && a.amount > level + 1e-9;
    if (!raises) return null;
    if (open === null) {
      if (a.seat !== heroSeat) return null;
      open = a.amount;
    } else if (reraise === null) {
      if (a.seat === heroSeat) return null;
      reraise = { to: a.amount, seat: a.seat };
    } else return null;
    level = a.amount;
  }
  if (open === null || reraise === null) return null;
  return { openTo: open, reraiseTo: reraise.to, reraiserSeat: reraise.seat, actedAfterOpen };
}

// ── The wiring ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What HorseLogic supplies (its own helpers; nothing here re-implements them). */
export interface OpenerReraiseHost {
  /** Two-card no-limit hold'em tournament, one board, no straddle, no bomb pot (HorseLogic holdemAllInCallScope). */
  inScope: boolean;
  /** The opponent's read (HorseMind.opponentRead), null without one; not called with opts.mind === false. */
  read: (userId: string) => OpponentExploitRead | null;
  /** The exact pairwise bubble factor against the re-raiser for this many chips at risk, null outside the prize zone
   *  or where the context cannot place both players (HorseLogic.opponentPayJumpFactor). */
  pairwiseFactor: (opponent: SeatPlayer, riskChips: number) => number | null;
}

export interface OpenerReraisePending {
  readonly shape: OpenerReraiseAction;
  /** The option-off answer's shape ('raise': a non-all-in 4-bet; 'other': anything else; the successor only). */
  readonly off: OpenerReraiseAction | 'raise' | 'other';
  /** True when the successor (OPENER_RERAISE_EVERY_ANSWER_OPTION) priced this node. */
  readonly everyAnswer: boolean;
  readonly evs: OpenerReraiseEvs;
  readonly rangeCell: string;
  readonly realisationCell: string | null;
  readonly foldCell: string | null;
  readonly bubble: number;
  readonly allInTo: number;
  readonly changed: boolean;
  /** The equity against the re-raiser's range the call was priced with (receipts and the grade; read only). */
  readonly equityCall?: number;
  /** True when the second successor (RERAISED_OPENER_BY_SIZE_OPTION) priced this node. */
  readonly bySize?: boolean;
  /** True when the third successor (RERAISED_OPENER_BY_CLASS_OPTION) priced this node (bySize is then true as well). */
  readonly byClass?: boolean;
  /** The second successor stood aside: the measured 4-bet line beats the best priced answer; the handed answer stood. */
  readonly stoodAside?: boolean;
  /** The 4-bet line cell and its value in big blinds at this pot (the second successor; null where unmeasured). */
  readonly lineCell?: string | null;
  readonly lineValueBB?: number | null;
}
let pending: OpenerReraisePending | null = null;
/** Why the last decision on the node was not priced (receipts only; HorseLogic fires them by their literal keys). */
let unpricedWhy: 'kept_raise' | 'unpriced' | 'strong_hand' | null = null;
export function clearOpenerReraisePending(): void {
  pending = null;
  unpricedWhy = null;
}
/** The node was reached but not priced: a non-all-in 4-bet kept, or no range or equity (receipts only). */
export function openerReraiseUnpricedOfLastDecision():
  | 'kept_raise'
  | 'unpriced'
  | 'strong_hand'
  | null {
  return unpricedWhy;
}
/** The priced verdict of the last decision, for receipts, the grade and tests; read only. */
export function openerReraiseOfLastDecision(): OpenerReraisePending | null {
  return pending;
}

function shapeOf(d: HorseDecision, allInTo: number): OpenerReraiseAction | 'raise' | 'other' {
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call' || d.action === 'check') return 'call';
  if (d.action === 'all_in') return 'all_in';
  if ((d.action === 'raise' || d.action === 'bet') && Number.isFinite(d.amount))
    return (d.amount as number) >= allInTo - 1e-9 ? 'all_in' : 'raise';
  return 'other';
}

/** True when `d` is this decision's priced answer, changed or kept (the blanket rules after the reference stand aside). */
export function openerReraiseOwns(d: HorseDecision): boolean {
  if (!pending) return false;
  return shapeOf(d, pending.allInTo) === pending.shape;
}

/** Postflop order: the first dealt seat after the dealer acts first; true when `hero` acts after `other`. */
function actsAfterPostflop(gs: HorseGameStateV2, hero: number, other: number): boolean {
  const seats = (gs.dealtSeatIds ?? gs.players.map((p) => p.seat)).slice().sort((a, b) => a - b);
  // a dead small blind can leave the button's own seat empty too: the big blind then opens every later street
  const deadRing = deadSmallBlindRing(deadSmallBlindPostsOf(gs), seats);
  if (deadRing) return deadRing.indexOf(hero) > deadRing.indexOf(other);
  const d = gs.dealerSeat;
  if (d === undefined || !seats.includes(d)) return false;
  const rank = (s: number) => {
    const i = seats.indexOf(s);
    const di = seats.indexOf(d);
    return (i - di - 1 + seats.length) % seats.length;
  };
  return rank(hero) > rank(other);
}

/**
 * The price on the decision's final answer (HorseLogic.holdemOpenerReraiseFinal, the last step of the decision). With
 * the option off (absent or false) it returns the decision it was given and touches nothing.
 */
export function holdemOpenerReraiseReference(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  host: OpenerReraiseHost
): HorseDecision {
  pending = null;
  unpricedWhy = null;
  // The successors take precedence where several switches are on: the third (by hand class), the second (by size), then
  // the first (every answer). The third runs the second's node and answers; only its range and realisation differ.
  const byClass = opts.holdemTournamentReraisedOpenerIsPricedByHandClass === true;
  const bySize = byClass || opts.holdemTournamentReraisedOpenerIsPricedBySize === true;
  const every = bySize || opts.holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer === true;
  if (!every && opts.holdemTournamentOpenerFacingReraiseIsPriced !== true) return decision;
  if (gs.stage !== 'preflop' || !host.inScope || gs.allInOrFold === true) return decision;
  const bb = gs.bigBlind;
  if (!(bb > 0) || player.cards.length !== 2) return decision;
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (!(toCall > 0)) return decision;
  const history = (gs.actionHistory ?? [])
    .filter((a) => a.stage === 'preflop')
    .map((a) => ({ seat: a.seat, action: String(a.action), amount: Number(a.amount) || 0 }));
  let level = bb;
  const raises: Array<{ seat: number; amount: number }> = [];
  for (const a of history)
    if (RAISE_ACTIONS.has(a.action) && a.amount > level + 1e-9) {
      level = a.amount;
      raises.push({ seat: a.seat, amount: a.amount });
    }
  if (raises.length !== 2 || raises[0].seat !== player.seat || raises[1].seat === player.seat)
    return decision;
  // The second successor: the exact public line only (a limper who re-raises loses his limp in preflopRoles below).
  const line = bySize ? reraisedOpenerExactLine(history, player.seat, bb) : null;
  if (bySize && line === null) return decision;
  // The second successor never touches aces, kings, queens or ace-king: the handed answer stands, whatever it is, with
  // no priced verdict (a test on the Horse's own cards, never on the handed answer; lead-23 ruling 2026-12-18: the
  // every-answer option replaced those 4-bets with a call at -6.1 +/- 2.2 bb each, n 182).
  if (bySize && reraisedOpenerIsStrongHand(player.cards as Card[])) {
    unpricedWhy = 'strong_hand';
    return decision;
  }
  const raiser = gs.players.find((p) => p.seat === raises[1].seat);
  if (!raiser || raiser.is_folded) return decision;
  const allInSeats = new Set(gs.players.filter((p) => p.is_all_in === true).map((p) => p.seat));
  const roles = preflopRoles(history, allInSeats, bb);
  const heroRole = roles.get(player.seat);
  const raiserRole = roles.get(raiser.seat);
  if (!heroRole || heroRole.kind !== 'raise' || heroRole.raiseIndex !== 1) return decision;
  if (
    !raiserRole ||
    (raiserRole.kind !== 'raise' && raiserRole.kind !== 'rejam') ||
    raiserRole.raiseIndex !== 2
  )
    return decision;
  for (const [seat] of roles) if (seat !== player.seat && seat !== raiser.seat) return decision;
  // Everybody else folded: nobody left to act but the Horse.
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
  const canCall = !legal || legal.includes('call') || legal.includes('all_in');
  const canShove = !legal || legal.includes('all_in') || legal.includes('raise');
  const heroTotal = player.stack + player.bet;
  const raiserTotal = raiser.stack + raiser.bet;
  const allInTo = Math.min(heroTotal, raiserTotal);
  const effBB = allInTo / bb;
  const call = Math.min(toCall, player.stack);
  const jam3 = raiser.is_all_in === true || raiserRole.kind === 'rejam';
  const callEnds = jam3 || call >= player.stack - 1e-9 || raiser.stack <= 1e-9;
  const off = shapeOf(decision, Math.max(allInTo, player.bet + call));
  // The predecessor: a non-all-in 4-bet is never replaced; anything that is not fold, call or all in is left alone.
  // The successor prices every answer (the kept 4-bet carried the seed into the answer: hand 828881f8 seat 6).
  if (!every && off !== 'fold' && off !== 'call' && off !== 'all_in') {
    unpricedWhy = 'kept_raise';
    return decision;
  }
  // Where the call itself ends the betting, the all in IS the call.
  const offShape: OpenerReraiseAction | 'raise' | 'other' =
    off === 'all_in' && callEnds ? 'call' : off;
  const blinds = gs.blindSeats as { smallBlind?: number | null; bigBlind?: number } | undefined;
  const seat: ReraiserSeat =
    raiser.seat === blinds?.smallBlind ? 'sb' : raiser.seat === blinds?.bigBlind ? 'bb' : 'other';
  let own: number | null = null;
  // The third successor reads no own-record stretch (a per-class table has no strength axis to stretch).
  if (opts.mind !== false && !byClass) {
    try {
      own = rejamOwnScale(host.read(raiser.user_id), gs.gameVariant);
    } catch {
      own = null;
    }
  }
  const size = line !== null && !jam3 ? reraisedOpenerSizeClass(line.openTo, line.reraiseTo) : null;
  const position = line !== null && !jam3 ? reraisedOpenerPositionClass(line.actedAfterOpen) : null;
  const measured = byClass
    ? reraisedOpenerClassRange(
        jam3 ? 'jam' : 'raise',
        effBB,
        seat,
        line !== null && !jam3 ? reraisedOpenerClassSizeClass(line.openTo, line.reraiseTo) : null,
        line !== null && !jam3 ? reraisedOpenerClassPositionClass(line.actedAfterOpen) : null,
        player.cards as Card[]
      )
    : bySize
      ? reraisedOpenerRange(jam3 ? 'jam' : 'raise', effBB, seat, size, position, own)
      : openerReraiseRange(jam3 ? 'jam' : 'raise', effBB, seat, own);
  const equityCall = measured ? equityVsRange(player.cards as Card[], measured.range) : null;
  if (!measured || equityCall === null) {
    unpricedWhy = 'unpriced';
    return decision;
  }
  // The pot the Horse can win: every chip in, less what the re-raiser put in beyond what the Horse can match.
  const excess = Math.max(0, raiser.bet - (player.bet + call));
  const potBB = Math.max(0, (gs.pot ?? 0) - excess) / bb;
  const callBB = call / bb;
  let realisation = 1;
  let realisationCell: string | null = null;
  if (!callEnds) {
    const spr = Math.min(player.stack - call, raiser.stack) / Math.max(1e-9, (gs.pot ?? 0) + call);
    const ip = actsAfterPostflop(gs, player.seat, raiser.seat);
    const rr = byClass
      ? reraisedOpenerClassRealisation(ip, spr)
      : bySize
        ? reraisedOpenerRealisation(ip, spr)
        : openerReraiseRealisation(ip, spr);
    realisation = rr.r;
    realisationCell = rr.cell;
  }
  let jam: OpenerReraiseSpot['jam'] = null;
  let foldCell: string | null = null;
  const jamOffered = !callEnds && canShove && effBB <= OPENER_RERAISE_JAM_MAX_BB;
  if (jamOffered) {
    const fj = bySize
      ? reraisedOpenerFoldToJam(effBB, seat, size)
      : openerReraiseFoldToJam(effBB, seat);
    foldCell = fj.cell;
    const callsPart = holdemTopOfRange(measured.range, Math.max(0, 1 - fj.fold));
    const eqJam = equityVsRange(player.cards as Card[], callsPart);
    jam = {
      fold: fj.fold,
      equity: eqJam ?? equityCall,
      heroAddBB: (allInTo - player.bet) / bb,
      villainAddBB: (allInTo - raiser.bet) / bb,
    };
  }
  // The predecessor: a deep all in is outside what it prices and is kept. The successor replaces it with the best of
  // fold and call (the all in is not offered there), like any other answer.
  if (!every && off === 'all_in' && !callEnds && !jamOffered) return decision;
  const bubbleCall = host.pairwiseFactor(raiser, call) ?? 1;
  const bubbleJam = jam ? (host.pairwiseFactor(raiser, allInTo - player.bet) ?? 1) : 1;
  const evs = openerReraiseEvs({
    potBB,
    callBB,
    equityCall,
    realisation,
    bubbleCall,
    bubbleJam,
    jam,
  });
  const usable: OpenerReraiseEvs = canCall ? evs : { ...evs, call: Number.NaN };
  if (bySize) {
    const best = openerReraiseBest(usable);
    const bestEv = best === 'fold' ? 0 : best === 'call' ? usable.call : (usable.all_in as number);
    // Stand aside where the engine's own non-all-in 4-bet line is measured to be worth more than the best priced answer:
    // a test on the state alone (never on the handed answer), so the answer there is the option-off answer on every seed.
    const place = reraisedOpenerHandPlace(player.cards as Card[]);
    const fourBet =
      !callEnds && (!legal || legal.includes('raise')) && place !== null
        ? reraisedOpenerFourBetLine(effBB, place)
        : null;
    const lineValueBB = fourBet ? fourBet.low * potBB : null;
    const shared = {
      evs,
      rangeCell: measured.cell,
      realisationCell,
      foldCell,
      bubble: Math.max(bubbleCall, bubbleJam),
      allInTo: Math.max(allInTo, player.bet + call),
      equityCall,
      bySize: true,
      ...(byClass ? { byClass: true } : {}),
      lineCell: fourBet ? fourBet.cell : null,
      lineValueBB,
    };
    if (lineValueBB !== null && lineValueBB > bestEv + 1e-12) {
      pending = {
        shape: best,
        off: offShape,
        everyAnswer: true,
        ...shared,
        changed: false,
        stoodAside: true,
      };
      return decision;
    }
    const out = everyAnswer(decision, offShape, best, { ...shared, call, legal });
    // everyAnswer sets the module's pending verdict; read it back through its accessor (control flow cannot see that write)
    const priced = openerReraiseOfLastDecision();
    if (priced) pending = { ...priced, ...shared, stoodAside: false };
    return out;
  }
  if (every)
    return everyAnswer(decision, offShape, openerReraiseBest(usable), {
      evs,
      rangeCell: measured.cell,
      realisationCell,
      foldCell,
      bubble: Math.max(bubbleCall, bubbleJam),
      allInTo: Math.max(allInTo, player.bet + call),
      call,
      legal,
    });
  const choice = openerReraiseChoice(usable, offShape as OpenerReraiseAction);
  pending = {
    shape: choice.replace ? choice.best : (offShape as OpenerReraiseAction),
    off: offShape,
    everyAnswer: false,
    evs,
    rangeCell: measured.cell,
    realisationCell,
    foldCell,
    bubble: Math.max(bubbleCall, bubbleJam),
    allInTo: Math.max(allInTo, player.bet + call),
    changed: choice.replace,
  };
  if (!choice.replace) return decision;
  const thinkTime = decision.thinkTime;
  if (choice.best === 'fold') return { action: 'fold', thinkTime };
  if (choice.best === 'call') {
    if (legal && !legal.includes('call') && legal.includes('all_in'))
      return { action: 'all_in', thinkTime };
    return { action: 'call', amount: call, thinkTime };
  }
  return { action: 'all_in', thinkTime };
}

/**
 * The successor's answer: the best priced action in one canonical form, whatever the option-off answer was. The
 * option-off decision object is returned only where it already IS that canonical answer (same action, and for the call
 * the same amount), so every seed gives the same action and amount.
 */
function everyAnswer(
  decision: HorseDecision,
  offShape: OpenerReraiseAction | 'raise' | 'other',
  best: OpenerReraiseAction,
  p: {
    evs: OpenerReraiseEvs;
    rangeCell: string;
    realisationCell: string | null;
    foldCell: string | null;
    bubble: number;
    allInTo: number;
    call: number;
    legal: readonly string[] | null;
  }
): HorseDecision {
  const thinkTime = decision.thinkTime;
  let out: HorseDecision;
  if (best === 'fold') out = { action: 'fold', thinkTime };
  else if (best === 'call')
    out =
      p.legal && !p.legal.includes('call') && p.legal.includes('all_in')
        ? { action: 'all_in', thinkTime }
        : { action: 'call', amount: p.call, thinkTime };
  else out = { action: 'all_in', thinkTime };
  const same =
    decision.action === out.action &&
    (out.action !== 'call' ||
      Math.abs((Number(decision.amount) || 0) - (out.amount as number)) < 1e-9);
  pending = {
    shape: best,
    off: offShape,
    everyAnswer: true,
    evs: p.evs,
    rangeCell: p.rangeCell,
    realisationCell: p.realisationCell,
    foldCell: p.foldCell,
    bubble: p.bubble,
    allInTo: p.allInTo,
    changed: !same,
  };
  return same ? decision : out;
}
