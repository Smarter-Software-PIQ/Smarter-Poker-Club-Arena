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
 * where the price says fold. The priced answer stands: no later blanket rule, the Phase 7 arbiter or Phase 8 changes it.
 *
 * Pure arithmetic: no clock, no random draw, no identity (nothing reads whether the re-raiser is a person or a Horse;
 * he is told apart only by his own record), no unshown card.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { noteFire } from './BrainTelemetry.js';
import type { OpponentExploitRead } from './HorseOpponentExploit.js';
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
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

export const OPENER_RERAISE_OPTION = 'holdemTournamentOpenerFacingReraiseIsPriced' as const;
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
  readonly off: OpenerReraiseAction;
  readonly evs: OpenerReraiseEvs;
  readonly rangeCell: string;
  readonly realisationCell: string | null;
  readonly foldCell: string | null;
  readonly bubble: number;
  readonly allInTo: number;
  readonly changed: boolean;
}
let pending: OpenerReraisePending | null = null;
export function clearOpenerReraisePending(): void {
  pending = null;
}
/** The priced verdict of the last decision, for receipts, the grade and tests; read only. */
export function openerReraiseOfLastDecision(): OpenerReraisePending | null {
  return pending;
}

const RAISE_ACTIONS = new Set(['raise', 'bet', 'all_in']);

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

/** The per-hand rule receipt of a priced answer. */
export function openerReraiseRuleReceipt(shape: OpenerReraiseAction): string {
  return shape === 'fold'
    ? 'holdem_tournament_opener_reraise_fold'
    : shape === 'call'
      ? 'holdem_tournament_opener_reraise_call'
      : 'holdem_tournament_opener_reraise_all_in';
}

/** True when `after` changes the priced answer `before` (the Phase 7 arbiter, Phase 8): the change is refused. */
export function openerReraiseReversal(before: HorseDecision, after: HorseDecision): boolean {
  if (!pending) return false;
  if (shapeOf(before, pending.allInTo) !== pending.shape) return false;
  return (
    shapeOf(after, pending.allInTo) !== pending.shape ||
    (pending.shape === 'call' && after.amount !== before.amount)
  );
}

/** Postflop order: the first dealt seat after the dealer acts first; true when `hero` acts after `other`. */
function actsAfterPostflop(gs: HorseGameStateV2, hero: number, other: number): boolean {
  const seats = (gs.dealtSeatIds ?? gs.players.map((p) => p.seat)).slice().sort((a, b) => a - b);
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
 * The reference step (HorseLogic calls it once, at the end of the reference, after the all-in call price and the
 * raise defence). With the option off (absent or false) it returns the decision it was given and touches nothing.
 */
export function holdemOpenerReraiseReference(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  tele: boolean,
  host: OpenerReraiseHost
): HorseDecision {
  pending = null;
  if (opts.holdemTournamentOpenerFacingReraiseIsPriced !== true) return decision;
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
  // A non-all-in 4-bet is never replaced; anything that is not fold, call or all in is left alone.
  if (off !== 'fold' && off !== 'call' && off !== 'all_in') {
    if (tele) noteFire('holdem_tournament_opener_reraise_kept_raise_seen');
    return decision;
  }
  // Where the call itself ends the betting, the all in IS the call.
  const offShape: OpenerReraiseAction = off === 'all_in' && callEnds ? 'call' : off;
  const blinds = gs.blindSeats as { smallBlind?: number | null; bigBlind?: number } | undefined;
  const seat: ReraiserSeat =
    raiser.seat === blinds?.smallBlind ? 'sb' : raiser.seat === blinds?.bigBlind ? 'bb' : 'other';
  let own: number | null = null;
  if (opts.mind !== false) {
    try {
      own = rejamOwnScale(host.read(raiser.user_id), gs.gameVariant);
    } catch {
      own = null;
    }
  }
  const measured = openerReraiseRange(jam3 ? 'jam' : 'raise', effBB, seat, own);
  const equityCall = measured ? equityVsRange(player.cards as Card[], measured.range) : null;
  if (!measured || equityCall === null) {
    if (tele) noteFire('holdem_tournament_opener_reraise_unpriced_seen');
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
    const rr = openerReraiseRealisation(ip, spr);
    realisation = rr.r;
    realisationCell = rr.cell;
  }
  let jam: OpenerReraiseSpot['jam'] = null;
  let foldCell: string | null = null;
  const jamOffered = !callEnds && canShove && effBB <= OPENER_RERAISE_JAM_MAX_BB;
  if (jamOffered) {
    const fj = openerReraiseFoldToJam(effBB, seat);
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
  if (off === 'all_in' && !callEnds && !jamOffered) return decision; // a deep all in: outside what this prices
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
  const choice = openerReraiseChoice(usable, offShape);
  pending = {
    shape: choice.replace ? choice.best : offShape,
    off: offShape,
    evs,
    rangeCell: measured.cell,
    realisationCell,
    foldCell,
    bubble: Math.max(bubbleCall, bubbleJam),
    allInTo: Math.max(allInTo, player.bet + call),
    changed: choice.replace,
  };
  if (tele) {
    noteFire('holdem_tournament_opener_reraise_priced_seen');
    if (bubbleCall > 1 || bubbleJam > 1)
      noteFire('holdem_tournament_opener_reraise_prize_zone_seen');
    if (!choice.replace) noteFire('holdem_tournament_opener_reraise_kept_seen');
  }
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
