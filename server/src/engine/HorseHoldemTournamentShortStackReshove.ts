/**
 * THE SHORT-STACK RE-SHOVE OVER A RAISE, PRICED (holdemTournamentShortStackReshoveIsPriced, default OFF; lead-20 worker
 * reshove20, 2026-12-14; lane audit design F3).
 *
 * The leak it answers (lane audit exactfolds20, Dec 6-13, hands with a person dealt in, every Horse decision priced on its
 * own cards): a Horse NOT in a blind folded to a raise where a call or a short re-shove alone beats folding 1,378 times in
 * the week (1,748 bb, SE 58; 12.3 prize-pool %), 628 of them at 10 bb or less. Nothing priced the re-shove or the call
 * against what the raiser actually opens at his seat and depth, or what the players left answer to a re-shove.
 *
 * Node (every condition, else the decision is returned unchanged): a two-card no-limit hold'em tournament hand, one board,
 * no straddle, no bomb pot, not All-In-Or-Fold, not a satellite (the host's scope); preflop; the Horse is NOT the small or
 * big blind and has not acted this hand; before it: folds, ONE first-in raise that is not all in (nobody limped), then only
 * folds and calls that are not all in; effective depth (the Horse's chips against the largest other live stack) at most
 * RESHOVE_MAX_BB. The answer is the best of fold, call and all in, each priced on the Horse's own two cards:
 * - the raiser's range: his MEASURED first-in opening range for his seat (button / cutoff / hijack / earlier) and depth
 *   (HorseHoldemTournamentShortStackReshove.data.ts; each player once, a cell needs 10 players and no player over 30% of
 *   its hands, else its parent); a caller's: the measured flat-call range for his depth; a player who has not acted: all
 *   hands;
 * - the call: R x equity against the raiser's range x (pot + call) - call, R the MEASURED realisation of a non-blind call
 *   of a single open (callers before 0 / 1+, stack-to-pot after the call);
 * - the all in: each player who can answer (in table order from the Horse: those behind, the raiser, the callers) folds
 *   at his MEASURED fold rate to an all-in re-shove over an open (role, chips to add, price); the first to call holds the
 *   top of his range; over-calls after a call are not modelled;
 * - prize zone: every loss is weighted by the engine's exact pairwise bubble factor against THAT player (the host's
 *   pairwiseFactor: HorseLogic.opponentPayJumpFactor, Malmuth-Harville on the real stack vector); 1 elsewhere;
 * - bounty: not priced here (the committed-pool head function is not on main), so in a bounty event an option-off all
 *   in that covers a live player is kept: its chip price is only a lower bound.
 * A non-all-in re-raise is never made and an option-off non-all-in re-raise is never replaced. Two-way: a call or an all
 * in becomes a fold where the price says fold. This is a re-shove over a raise, never an open shove. HorseLogic runs it
 * as the LAST step of the decision (holdemShortStackReshoveFinal), on the answer every rule and arbiter has given, so the
 * priced answer is a function of the state alone.
 *
 * Pure arithmetic: no clock, no random draw, no identity (nothing reads whether a player is a person or a Horse), no
 * unshown card.
 *
 * THE SUCCESSOR (holdemTournamentShortStackReshoveIsPricedOnEveryAnswer, default OFF; lead-21 worker reshove21,
 * 2026-12-17). The generic final-step law (aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts) hands the option
 * every answer the option-off engine could give at a node; the predecessor above answers some of them and keeps others
 * (116 of 116 probe nodes mixed): it keeps an option-off non-all-in re-raise ("kept_raise"), an option-off all in that
 * covers a live player in a bounty event ("kept_bounty"), and an option-off answer whose own price is not offered. The
 * option-off answer varies by seed, so the seed passed through those kept paths (the B8 failure of the opener-facing-a-
 * re-raise price, hand 828881f8). The successor answers EVERY priced node with the best priced action (reshoveBest) in
 * one canonical form (fold; call for the call amount; all_in for the all in), whatever it was handed. Bounty: in a
 * bounty event where the Horse covers any live player (any answer could win a head this price does not count), or where
 * a bounty price option is on (it owns the bounty: never counted twice), the node is not priced and every handed answer
 * passes through untouched; in a bounty event where the Horse covers nobody no answer can win a head, so the chip price
 * is exact and the node is priced. Unpriced nodes pass every answer through. With only the predecessor's switch on,
 * every line below behaves exactly as graded; the successor takes precedence where both are on.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
  holdemTopOfRange,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import {
  RESHOVE_ADD_EDGES,
  RESHOVE_BIN_EDGES,
  RESHOVE_CALL_RANGES,
  RESHOVE_DEPTH_EDGES,
  RESHOVE_OPEN_RANGES,
  RESHOVE_PRICE_EDGES,
  RESHOVE_REALISATION,
  RESHOVE_RESPONSE,
  RESHOVE_SPR_EDGES,
} from './HorseHoldemTournamentShortStackReshove.data.js';

export const RESHOVE_OPTION = 'holdemTournamentShortStackReshoveIsPriced' as const;
/** The successor: every priced node answered with the best priced action, whatever the option-off answer was. */
export const RESHOVE_EVERY_ANSWER_OPTION =
  'holdemTournamentShortStackReshoveIsPricedOnEveryAnswer' as const;
/** The node's deepest effective stack (big blinds): the owner's 3-bet shove line (TOURNAMENT_THREE_BET_SHOVE_MAX_BB). */
export const RESHOVE_MAX_BB = 25;

export type ReshoveSeatGroup = 'btn' | 'co' | 'hj' | 'ep';
export type ReshoveRole = 'raiser' | 'caller' | 'behind_blind' | 'behind_other';
export type ReshoveAction = 'fold' | 'call' | 'all_in';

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
  for (let b = 0; b < RESHOVE_BIN_EDGES.length; b++) {
    const hi = RESHOVE_BIN_EDGES[b];
    if (x < hi) return shares[b] / (hi - lo);
    lo = hi;
  }
  return 0;
}

function rangeOfShares(shares: readonly number[]): HoldemClassRange | null {
  const range = new Float64Array(169);
  let max = 0;
  for (let i = 0; i < 169; i++) {
    const w = densityAt(shares, CLASS_PLACE[i]);
    range[i] = w;
    if (w > max) max = w;
  }
  if (!(max > 0)) return null;
  for (let i = 0; i < 169; i++) range[i] /= max;
  return range;
}

/** Every hand (a player who has not acted yet). */
const ALL_HANDS: HoldemClassRange = new Float64Array(169).fill(1);

/** The raiser's measured first-in opening range: the most specific own cell (seat group + depth, depth, all). */
export function reshoveOpenRange(
  group: ReshoveSeatGroup,
  depthBB: number
): { range: HoldemClassRange; cell: string } | null {
  if (!Number.isFinite(depthBB) || !(depthBB > 0)) return null;
  const d = bucket(depthBB, RESHOVE_DEPTH_EDGES);
  let cell = 'all';
  for (const k of [`${group}|${d}`, `${d}`])
    if (RESHOVE_OPEN_RANGES[k]?.own === true) {
      cell = k;
      break;
    }
  const range = rangeOfShares(RESHOVE_OPEN_RANGES[cell].shares);
  return range ? { range, cell } : null;
}

/** A caller's measured flat-call range for his depth (else all). */
export function reshoveCallRange(
  depthBB: number
): { range: HoldemClassRange; cell: string } | null {
  if (!Number.isFinite(depthBB) || !(depthBB > 0)) return null;
  const d = `${bucket(depthBB, RESHOVE_DEPTH_EDGES)}`;
  const cell = RESHOVE_CALL_RANGES[d]?.own === true ? d : 'all';
  const range = rangeOfShares(RESHOVE_CALL_RANGES[cell].shares);
  return range ? { range, cell } : null;
}

/** The measured realisation of a non-blind call of a single open (callers before 0 / 1+, stack-to-pot after the call). */
export function reshoveRealisation(
  callersBefore: number,
  spr: number
): { r: number; cell: string } {
  const nc = callersBefore > 0 ? 1 : 0;
  const b = bucket(Math.max(0, spr), RESHOVE_SPR_EDGES);
  for (const k of [`${nc}|${b}`, `${nc}`])
    if (RESHOVE_REALISATION[k]?.own === true) return { r: RESHOVE_REALISATION[k].r, cell: k };
  return { r: RESHOVE_REALISATION.all.r, cell: 'all' };
}

/** A player's measured fold to an all-in re-shove over an open: the most specific own cell (role, chips to add, price). */
export function reshoveFold(
  role: ReshoveRole,
  addBB: number,
  price: number
): { fold: number; cell: string } {
  const a = bucket(Math.max(0, addBB), RESHOVE_ADD_EDGES);
  const p = bucket(Math.max(0, price), RESHOVE_PRICE_EDGES);
  for (const k of [`${role}|${a}|${p}`, `${role}|${a}`, role])
    if (RESHOVE_RESPONSE[k]?.own === true) return { fold: RESHOVE_RESPONSE[k].fold, cell: k };
  return { fold: RESHOVE_RESPONSE.all.fold, cell: 'all' };
}

/** One player who can answer the all in, in table order. */
export interface ReshoveAnswerer {
  /** His measured fold rate (0..1). */
  fold: number;
  /** The Horse's equity against the part of his range that calls. */
  equity: number;
  /** The chips each puts in when he calls (big blinds; capped by the shorter stack). */
  heroAddBB: number;
  villainAddBB: number;
  /** The pairwise bubble factor against him (1 off the prize zone). */
  bubble: number;
}

/** The spot, in big blinds. */
export interface ReshoveSpot {
  /** The pot now (every chip in). */
  potBB: number;
  /** The call (capped at the Horse's stack). */
  callBB: number;
  /** The Horse's equity against the raiser's range. */
  equityCall: number;
  /** The measured realisation of the call. */
  realisation: number;
  /** The bubble factor of the call's risk against the raiser (1 off the prize zone). */
  bubbleCall: number;
  /** The players who can answer the all in, in table order; null where the all in is not offered. */
  answerers: readonly ReshoveAnswerer[] | null;
}

export interface ReshoveEvs {
  fold: number;
  call: number;
  all_in: number | null;
}

/** EV from the decision onward relative to folding (the fold is 0), losses weighted by the bubble factor. */
export function reshoveEvs(s: ReshoveSpot): ReshoveEvs {
  const bfc = Number.isFinite(s.bubbleCall) && s.bubbleCall >= 1 ? s.bubbleCall : 1;
  const q = Math.max(0, Math.min(1, s.realisation * s.equityCall));
  const call = q * s.potBB - bfc * (1 - q) * s.callBB;
  let allIn: number | null = null;
  if (s.answerers) {
    let allFold = 1;
    let v = 0;
    for (const a of s.answerers) {
      const f = Math.max(0, Math.min(1, a.fold));
      const e = Math.max(0, Math.min(1, a.equity));
      const bf = Number.isFinite(a.bubble) && a.bubble >= 1 ? a.bubble : 1;
      const first = allFold * (1 - f);
      v += first * (e * (s.potBB + a.villainAddBB) - bf * (1 - e) * a.heroAddBB);
      allFold *= f;
    }
    allIn = allFold * s.potBB + v;
  }
  return { fold: 0, call, all_in: allIn };
}

/** The best priced action (ties: fold before call before all in) and whether it replaces the option-off one. */
export function reshoveChoice(
  evs: ReshoveEvs,
  off: ReshoveAction
): { best: ReshoveAction; replace: boolean; gain: number } {
  const offEv = off === 'all_in' ? evs.all_in : evs[off];
  if (offEv === null || !Number.isFinite(offEv)) return { best: off, replace: false, gain: 0 };
  let best: ReshoveAction = 'fold';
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
export function reshoveBest(evs: ReshoveEvs): ReshoveAction {
  let best: ReshoveAction = 'fold';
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

// ── The wiring ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What HorseLogic supplies (its own helpers; nothing here re-implements them). */
export interface ReshoveHost {
  /** Two-card no-limit hold'em tournament, one board, no straddle, no bomb pot, a trusted context that is not a
   *  satellite (HorseLogic holdemAllInCallScope + the tournament context). */
  inScope: boolean;
  /** A bounty event (PKO, mystery or flat bounty): an option-off all in that covers a live player is kept. */
  bountyEvent: boolean;
  /** The exact pairwise bubble factor against this player for this many chips at risk, null outside the prize zone
   *  or where the context cannot place both players (HorseLogic.opponentPayJumpFactor). */
  pairwiseFactor: (opponent: SeatPlayer, riskChips: number) => number | null;
  /** The successor only: a bounty price option is on (holdemTournamentAllInPriceCountsTheBounty,
   *  holdemTournamentBountyHeadIsPricedOnTheCommittedPool or holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool); in a
   *  bounty event the successor then stands down so the bounty is never counted twice. Absent: false. */
  bountyPricedElsewhere?: boolean;
}

export interface ReshovePending {
  readonly shape: ReshoveAction;
  /** The option-off answer's shape ('raise': a non-all-in re-raise; 'other': anything else; the successor only). */
  readonly off: ReshoveAction | 'raise' | 'other';
  /** True when the successor (RESHOVE_EVERY_ANSWER_OPTION) priced this node. */
  readonly everyAnswer: boolean;
  readonly evs: ReshoveEvs;
  readonly rangeCell: string;
  readonly realisationCell: string;
  readonly foldCells: readonly string[];
  readonly bubble: number;
  readonly allInTo: number;
  readonly effBB: number;
  readonly callers: number;
  readonly changed: boolean;
}
let pending: ReshovePending | null = null;
/** Why the last decision on the node was not priced (receipts only; HorseLogic fires them by their literal keys). */
let unpricedWhy: 'kept_raise' | 'kept_bounty' | 'bounty_stand_down' | 'unpriced' | null = null;
export function clearReshovePending(): void {
  pending = null;
  unpricedWhy = null;
}
/** The node was reached but not priced (receipts only). */
export function reshoveUnpricedOfLastDecision():
  | 'kept_raise'
  | 'kept_bounty'
  | 'bounty_stand_down'
  | 'unpriced'
  | null {
  return unpricedWhy;
}
/** The priced verdict of the last decision, for receipts, the grade and tests; read only. */
export function reshoveOfLastDecision(): ReshovePending | null {
  return pending;
}

function shapeOf(d: HorseDecision, allInTo: number): ReshoveAction | 'raise' | 'other' {
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call' || d.action === 'check') return 'call';
  if (d.action === 'all_in') return 'all_in';
  if ((d.action === 'raise' || d.action === 'bet') && Number.isFinite(d.amount))
    return (d.amount as number) >= allInTo - 1e-9 ? 'all_in' : 'raise';
  return 'other';
}

/** True when `d` is this decision's priced answer, changed or kept (the commit-time blanket rules stand aside). */
export function reshoveOwns(d: HorseDecision): boolean {
  if (!pending) return false;
  return shapeOf(d, pending.allInTo) === pending.shape;
}

const total = (p: SeatPlayer): number =>
  (Number.isFinite(p.stack) ? p.stack : 0) + (Number.isFinite(p.bet) ? p.bet : 0);

/** The dealt seats in acting order from the seat after the dealer (small blind first, the button last). */
function seatOrder(gs: HorseGameStateV2): number[] | null {
  const dealer = gs.dealerSeat;
  if (typeof dealer !== 'number') return null;
  const dealt = gs.players
    .filter((p) => p.is_sitting_out !== true || p.is_all_in === true)
    .map((p) => p.seat);
  if (Array.isArray(gs.dealtSeatIds) && gs.dealtSeatIds.length > 0)
    for (const s of gs.dealtSeatIds) if (!dealt.includes(s)) dealt.push(s);
  const max = Math.max(dealer, ...dealt) + 1;
  const after = (s: number) => (s - dealer + max) % max || max;
  return [...new Set(dealt)].sort((a, b) => after(a) - after(b));
}

/**
 * The price on the decision's final answer (HorseLogic.holdemShortStackReshoveFinal, the last step of the decision). With
 * the option off (absent or false) it returns the decision it was given and touches nothing.
 */
export function holdemShortStackReshoveReference(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  host: ReshoveHost
): HorseDecision {
  pending = null;
  unpricedWhy = null;
  // The successor takes precedence where both switches are on.
  const every = opts.holdemTournamentShortStackReshoveIsPricedOnEveryAnswer === true;
  if (!every && opts.holdemTournamentShortStackReshoveIsPriced !== true) return decision;
  if (gs.stage !== 'preflop' || !host.inScope || gs.allInOrFold === true) return decision;
  const bb = gs.bigBlind;
  if (!(bb > 0) || player.cards.length !== 2) return decision;
  const blinds = gs.blindSeats as
    | { smallBlind?: number | null; bigBlind?: number | null }
    | undefined;
  if (!blinds || typeof blinds.bigBlind !== 'number') return decision;
  if (player.seat === blinds.smallBlind || player.seat === blinds.bigBlind) return decision;
  const history = (gs.actionHistory ?? []).filter((a) => a.stage === 'preflop');
  // Folds, ONE first-in raise that is not all in, then only folds and calls that are not all in; the Horse has not acted.
  let raiserSeat: number | null = null;
  let level = bb;
  const callers: number[] = [];
  for (const a of history) {
    if (a.seat === player.seat) return decision;
    const act = String(a.action);
    const amount = Number(a.amount) || 0;
    if (act === 'fold') continue;
    if (raiserSeat === null) {
      if ((act === 'raise' || act === 'bet') && amount > level + 1e-9) {
        raiserSeat = a.seat;
        level = amount;
        continue;
      }
      return decision; // a limp, a check or an all in first
    }
    if (act === 'call') {
      callers.push(a.seat);
      continue;
    }
    return decision; // a second raise or an all in
  }
  if (raiserSeat === null) return decision;
  const raiser = gs.players.find((p) => p.seat === raiserSeat);
  if (!raiser || raiser.is_folded || raiser.is_all_in === true || !(raiser.stack > 0))
    return decision;
  const callerPlayers: SeatPlayer[] = [];
  for (const s of callers) {
    const c = gs.players.find((p) => p.seat === s);
    if (!c || c.is_folded) continue;
    if (c.is_all_in === true || !(c.stack > 0)) return decision;
    callerPlayers.push(c);
  }
  const heroTotal = total(player);
  if (!(heroTotal > gs.currentBet + 1e-9)) return decision; // the Horse cannot raise: not this node
  const live = gs.players.filter(
    (p) =>
      p.seat !== player.seat && !p.is_folded && (p.is_sitting_out !== true || p.is_all_in === true)
  );
  const cover = Math.max(0, ...live.map(total));
  const effBB = Math.min(heroTotal, cover) / bb;
  if (!(effBB > 0) || effBB > RESHOVE_MAX_BB) return decision;
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (!(toCall > 0)) return decision;
  const order = seatOrder(gs);
  if (!order || !order.includes(player.seat) || !order.includes(raiser.seat)) return decision;
  const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
  const canCall = !legal || legal.includes('call');
  const canShove = !legal || legal.includes('all_in') || legal.includes('raise');
  const allInTo = heroTotal;
  const off = shapeOf(decision, allInTo);
  // The successor's bounty stand-down: a state-only test, before anything reads the handed answer, so every handed
  // answer passes through untouched alike. Covering a live player, any answer could win a head this price does not
  // count; a bounty price option on owns the bounty (never counted twice).
  if (
    every &&
    host.bountyEvent &&
    (host.bountyPricedElsewhere === true || live.some((p) => heroTotal >= total(p) - 1e-9))
  ) {
    unpricedWhy = 'bounty_stand_down';
    return decision;
  }
  // The predecessor: a non-all-in re-raise is never replaced; anything that is not fold, call or all in is left alone.
  // The successor prices every answer (a kept answer carries the seed into the answer).
  if (!every && off !== 'fold' && off !== 'call' && off !== 'all_in') {
    unpricedWhy = 'kept_raise';
    return decision;
  }
  // The raiser's seat group: seats to the button among the dealt seats.
  const ri = order.indexOf(raiser.seat);
  const toButton = order.length - 1 - ri;
  const group: ReshoveSeatGroup =
    toButton === 0 ? 'btn' : toButton === 1 ? 'co' : toButton === 2 ? 'hj' : 'ep';
  const opened = reshoveOpenRange(group, total(raiser) / bb);
  const heroCards = player.cards as Card[];
  const equityCall = opened ? equityVsRange(heroCards, opened.range) : null;
  if (!opened || equityCall === null) {
    unpricedWhy = 'unpriced';
    return decision;
  }
  const pot = Number.isFinite(gs.pot) ? Math.max(0, gs.pot) : 0;
  const call = Math.min(toCall, player.stack);
  const potBB = pot / bb;
  const callBB = call / bb;
  const spr = Math.min(player.stack - call, raiser.stack) / Math.max(1e-9, pot + call);
  const rr = reshoveRealisation(callerPlayers.length, spr);
  // The all in: every live player answers in table order from the Horse.
  const hi = order.indexOf(player.seat);
  const rotated = [...order.slice(hi + 1), ...order.slice(0, hi)];
  const answerers: ReshoveAnswerer[] = [];
  const foldCells: string[] = [];
  let coversOne = false;
  let bubbleMax = 1;
  const potAfterShove = pot + (allInTo - player.bet);
  for (const s of rotated) {
    const p = live.find((x) => x.seat === s);
    if (!p || p.is_all_in === true || !(p.stack > 0)) continue;
    const capped = Math.min(allInTo, total(p));
    const villainAdd = capped - p.bet;
    if (!(villainAdd > 0)) continue;
    const role: ReshoveRole =
      p.seat === raiser.seat
        ? 'raiser'
        : callerPlayers.some((c) => c.seat === p.seat)
          ? 'caller'
          : p.seat === blinds.smallBlind || p.seat === blinds.bigBlind
            ? 'behind_blind'
            : 'behind_other';
    const fr = reshoveFold(
      role,
      villainAdd / bb,
      villainAdd / Math.max(1e-9, potAfterShove + villainAdd)
    );
    foldCells.push(fr.cell);
    const own =
      role === 'raiser'
        ? opened.range
        : role === 'caller'
          ? (reshoveCallRange(total(p) / bb)?.range ?? ALL_HANDS)
          : ALL_HANDS;
    const callsPart = holdemTopOfRange(own, Math.max(0, 1 - fr.fold));
    const eq = equityVsRange(heroCards, callsPart) ?? equityVsRange(heroCards, own);
    if (eq === null) {
      unpricedWhy = 'unpriced';
      return decision;
    }
    if (allInTo >= total(p) - 1e-9) coversOne = true;
    const heroAdd = capped - player.bet;
    const bubble = host.pairwiseFactor(p, heroAdd) ?? 1;
    if (bubble > bubbleMax) bubbleMax = bubble;
    answerers.push({
      fold: fr.fold,
      equity: eq,
      heroAddBB: heroAdd / bb,
      villainAddBB: villainAdd / bb,
      bubble,
    });
  }
  if (!every && off === 'all_in' && host.bountyEvent && coversOne) {
    unpricedWhy = 'kept_bounty';
    return decision;
  }
  const bubbleCall = host.pairwiseFactor(raiser, call) ?? 1;
  if (bubbleCall > bubbleMax) bubbleMax = bubbleCall;
  const evs = reshoveEvs({
    potBB,
    callBB,
    equityCall,
    realisation: rr.r,
    bubbleCall,
    answerers: canShove && answerers.length > 0 ? answerers : null,
  });
  const usable: ReshoveEvs = canCall ? evs : { ...evs, call: Number.NaN };
  if (every) {
    // One canonical answer: the best priced action whatever was handed; the handed object only where it already is it.
    const best = reshoveBest(usable);
    const thinkTime = decision.thinkTime;
    const out: HorseDecision =
      best === 'fold'
        ? { action: 'fold', thinkTime }
        : best === 'call'
          ? { action: 'call', amount: call, thinkTime }
          : { action: 'all_in', thinkTime };
    const handedAmount = decision.amount ?? null;
    const same =
      decision.action === out.action &&
      (out.action === 'call'
        ? handedAmount !== null && Math.abs(Number(handedAmount) - call) < 1e-9
        : handedAmount === null);
    pending = {
      shape: best,
      off,
      everyAnswer: true,
      evs,
      rangeCell: opened.cell,
      realisationCell: rr.cell,
      foldCells,
      bubble: bubbleMax,
      allInTo,
      effBB,
      callers: callerPlayers.length,
      changed: !same,
    };
    return same ? decision : out;
  }
  const choice = reshoveChoice(usable, off as ReshoveAction);
  pending = {
    shape: choice.replace ? choice.best : (off as ReshoveAction),
    off,
    everyAnswer: false,
    evs,
    rangeCell: opened.cell,
    realisationCell: rr.cell,
    foldCells,
    bubble: bubbleMax,
    allInTo,
    effBB,
    callers: callerPlayers.length,
    changed: choice.replace,
  };
  if (!choice.replace) return decision;
  const thinkTime = decision.thinkTime;
  if (choice.best === 'fold') return { action: 'fold', thinkTime };
  if (choice.best === 'call') return { action: 'call', amount: call, thinkTime };
  return { action: 'all_in', thinkTime };
}
