/**
 * Canonical postflop solver-node classification.
 *
 * The compact V31 corpus and the live horse must name a decision state the
 * same way.  A response policy is only eligible when the public betting line
 * proves that exact response node; an open-node policy is never substituted.
 * This module is deliberately deterministic and I/O-free so the worker-side
 * compact builder can mirror it byte-for-byte.
 */

import type { ActionRecord, HandStage, SeatPlayer } from '../types.js';
import { validateDealtSeatCensus } from './multiway/DealtSeatCensus.js';
import { seatRing, type PostedBlindSeats } from './HorseSeatRoles.js';

export type GtoV31NodeRole =
  | 'open'
  | 'cbet'
  | 'probe'
  | 'delayed_cbet'
  | 'barrel'
  | 'facing_bet'
  | 'facing_raise'
  | 'check_raise'
  | 'bet_raise'
  | 'all_in';

export type GtoV31FacingKind = 'none' | 'bet' | 'raise' | 'all_in';
export type GtoV31SizeBucket = 'none' | 'small' | 'mid' | 'big' | 'all_in';
/** Pot types a sealed V31 cell may carry (the database CHECKs the same four). */
export type GtoV31SealedPotType = 'limped' | 'srp' | '3bet' | '4bet_plus';
/**
 * Pot types the consult can ask for. A voluntary preflop call (a limp) before
 * the first raise puts the pot in a limped family of its own, because its
 * ranges are a limping range against an iso-raise, not an open against a
 * caller:
 *   'lrp'        limp, then exactly one raise (never an 'srp' cell)
 *   'l3bet'      limp, then exactly two raises (never a '3bet' cell)
 *   'l4bet_plus' limp, then three or more raises (never a '4bet_plus' cell)
 * No sealed cell carries any of them (the loader and the database both refuse
 * them), so every consult in a limped-then-raised pot misses with no_cell.
 */
export type GtoV31LimpedRaisedPotType = 'lrp' | 'l3bet' | 'l4bet_plus';
export type GtoV31PotType = GtoV31SealedPotType | GtoV31LimpedRaisedPotType;
export type GtoV31Position =
  | 'UTG'
  | 'UTG1'
  | 'UTG2'
  | 'UTG3'
  | 'MP'
  | 'HJ'
  | 'CO'
  | 'BTN'
  | 'SB'
  | 'BB';
export type GtoV31UtilityContext =
  | 'cash_ev'
  | 'chip_ev'
  | 'spin_ladder'
  | 'satellite'
  | 'bubble'
  | 'final_table'
  | 'in_money'
  | 'ladder';

export interface GtoDecisionContext {
  nodeRole: GtoV31NodeRole;
  facingKind: GtoV31FacingKind;
  facingSizeBucket: GtoV31SizeBucket;
}

/** Cell contract v3 adds one open role: a lead into the previous street's aggressor. */
export type GtoV31NodeRoleV3 = GtoV31NodeRole | 'donk';
export interface GtoDecisionContextV3 {
  nodeRole: GtoV31NodeRoleV3;
  facingKind: GtoV31FacingKind;
  facingSizeBucket: GtoV31SizeBucket;
}

const POSTFLOP_STREETS: HandStage[] = ['flop', 'turn', 'river'];

function committedOnStreet(
  history: ActionRecord[] | undefined,
  seat: number,
  street: HandStage
): { amount: number; acted: boolean } | null {
  let committed = 0;
  let acted = false;
  for (const action of Array.isArray(history) ? history : []) {
    if (action.stage !== street || action.seat !== seat || action.action === 'discard') continue;
    acted = true;
    const amount = action.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
    if (action.action === 'call') {
      if (amount <= 0) return null;
      committed += amount;
    } else if (action.action === 'bet' || action.action === 'raise' || action.action === 'all_in') {
      if (amount <= 0 || amount < committed) return null;
      committed = amount;
    } else if (action.action === 'fold' || amount !== 0) {
      // A seat that folded cannot own a later-street decision. Checks carry
      // no chips. Either shape is contradictory evidence, not a zero spend.
      return null;
    }
  }
  return { amount: committed, acted };
}

/**
 * Effective-stack depth in a Pio postflop tree is the stack behind at its flop
 * root. `stack + bet` only recovers the start of the current street, so turn
 * and river lookups must add back chips committed on completed postflop
 * streets. Otherwise a line solved from 80bb can silently consume a 20bb cell
 * after a large flop and turn.
 */
export function gtoV31FlopRootStack(args: {
  street: Extract<HandStage, 'flop' | 'turn' | 'river'>;
  player: Pick<SeatPlayer, 'seat' | 'stack' | 'bet'>;
  actionHistory?: ActionRecord[];
}): number | null {
  const stack = args.player.stack;
  const bet = args.player.bet;
  if (
    typeof stack !== 'number' ||
    !Number.isFinite(stack) ||
    stack < 0 ||
    typeof bet !== 'number' ||
    !Number.isFinite(bet) ||
    bet < 0
  ) {
    return null;
  }
  const streetIndex = POSTFLOP_STREETS.indexOf(args.street);
  if (streetIndex < 0) return null;
  const current = committedOnStreet(args.actionHistory, args.player.seat, args.street);
  // Postflop has no forced wager. A state/history disagreement means the
  // amount already spent on this street is unknowable, so a certified depth
  // lookup must decline rather than guess.
  if (current === null || Math.abs(current.amount - bet) > 0.005) return null;
  let rootStack = stack + bet;
  for (const priorStreet of POSTFLOP_STREETS.slice(0, streetIndex)) {
    const committed = committedOnStreet(args.actionHistory, args.player.seat, priorStreet);
    // Reaching a later street heads-up requires this seat to have completed
    // every earlier betting round. An absent street is missing evidence, not
    // proof that zero chips were committed.
    if (committed === null || !committed.acted) return null;
    rootStack += committed.amount;
  }
  return Number.isFinite(rootStack) && rootStack > 0 ? rootStack : null;
}

function wasDealtIn(player: SeatPlayer, requiredSeat?: number): boolean {
  return (
    player.seat === requiredSeat ||
    (Number(player.totalInvested) || 0) > 0 ||
    (Array.isArray(player.cards) && player.cards.length > 0) ||
    !player.is_sitting_out
  );
}

/** Seats in the original hand, not merely the players still live now. */
export function gtoV31DealtInSeats(players: SeatPlayer[], requiredSeat?: number): number[] {
  return (Array.isArray(players) ? players : [])
    .filter((player) => wasDealtIn(player, requiredSeat))
    .map((player) => player.seat)
    .filter((seat) => Number.isInteger(seat))
    .sort((a, b) => a - b);
}

const NON_BLIND_POSITIONS: Record<number, GtoV31Position[]> = {
  3: ['BTN'],
  4: ['CO', 'BTN'],
  5: ['HJ', 'CO', 'BTN'],
  6: ['UTG', 'HJ', 'CO', 'BTN'],
  7: ['UTG', 'MP', 'HJ', 'CO', 'BTN'],
  8: ['UTG', 'UTG1', 'MP', 'HJ', 'CO', 'BTN'],
  9: ['UTG', 'UTG1', 'UTG2', 'MP', 'HJ', 'CO', 'BTN'],
  10: ['UTG', 'UTG1', 'UTG2', 'UTG3', 'MP', 'HJ', 'CO', 'BTN'],
};

/**
 * Exact solver seat label for 2-10 handed tables.
 *
 * `tableSize` remains a separate key, so labels that collapse by convention
 * (for example five-handed HJ and six-handed HJ) can never share a cell.
 */
export function gtoV31Position(args: {
  seat: number;
  dealerSeat?: number;
  players: SeatPlayer[];
  dealtSeatIds?: number[];
  /** Given where the small blind is dead (HorseSeatRoles.ts): its empty slot keeps its place in the ring. */
  posted?: PostedBlindSeats;
}): { position: GtoV31Position; tableSize: number } | null {
  let seats: number[];
  try {
    seats =
      args.dealtSeatIds === undefined
        ? gtoV31DealtInSeats(args.players, args.seat)
        : validateDealtSeatCensus(args.players, args.seat, args.dealtSeatIds);
  } catch {
    return null;
  }
  if (
    args.dealerSeat === undefined ||
    !Number.isInteger(args.dealerSeat) ||
    seats.length < 2 ||
    seats.length > 10 ||
    new Set(seats).size !== seats.length ||
    !seats.includes(args.seat) ||
    !seats.includes(args.dealerSeat)
  ) {
    return null;
  }
  if (seats.length === 2) {
    return {
      position: args.seat === args.dealerSeat ? 'SB' : 'BB',
      tableSize: 2,
    };
  }
  const order = seatRing(args.dealerSeat, seats, args.posted);
  const tableSize = order.length;
  const index = order.indexOf(args.seat);
  if (index === 0) return { position: 'SB', tableSize };
  if (index === 1) return { position: 'BB', tableSize };
  const position = NON_BLIND_POSITIONS[tableSize]?.[index - 2];
  return position ? { position, tableSize } : null;
}

/** Preflop raise family carried into every postflop solver key. */
export function gtoV31PotType(history: ActionRecord[] | undefined): GtoV31PotType {
  const preflop = (Array.isArray(history) ? history : []).filter(
    (action) => action.stage === 'preflop'
  );
  const isRaise = (action: ActionRecord): boolean =>
    action.action === 'raise' ||
    action.action === 'bet' ||
    (action.action === 'all_in' && action.isFullRaise !== undefined);
  const raises = preflop.filter(isRaise).length;
  // Blinds and antes are not in the action history, so any call (or an all-in
  // that raises nothing) before the first raise is a voluntary limp.
  const firstRaise = preflop.findIndex(isRaise);
  const limpedFirst = preflop
    .slice(0, firstRaise < 0 ? preflop.length : firstRaise)
    .some((action) => action.action === 'call' || action.action === 'all_in');
  if (raises === 0) return 'limped';
  if (raises === 1) return limpedFirst ? 'lrp' : 'srp';
  if (raises === 2) return limpedFirst ? 'l3bet' : '3bet';
  return limpedFirst ? 'l4bet_plus' : '4bet_plus';
}

/**
 * The finite tournament-utility abstraction a compact policy was solved for.
 * Bounty events fail closed because ordinary Pio ICM does not price bounties.
 */
export function gtoV31UtilityContext(args: {
  objective: 'cash_ev' | 'chip_ev' | 'icm';
  family: 'cash' | 'spin' | 'tourney_ev' | 'tourney_icm';
  wtaBubbleGuardActive?: boolean;
  tournament?: {
    nearBubble?: boolean;
    inMoney?: boolean;
    finalTable?: boolean;
    satellite?: boolean;
    spotsPaid?: number;
    payoutPct?: readonly number[];
    bountyFactor?: number;
    mysteryChestsLeft?: number;
    meanBountyCents?: number;
  };
}): GtoV31UtilityContext | null {
  if (args.objective === 'cash_ev') return args.family === 'cash' ? 'cash_ev' : null;
  const tournament = args.tournament;
  // Inspect event utility before accepting even a chip-EV tournament cell.
  // Otherwise a bounty event with incomplete ICM inputs silently falls into
  // tourney_ev and consumes a freezeout policy that cannot price the head.
  if (
    (tournament?.bountyFactor ?? 0) > 0 ||
    (tournament?.mysteryChestsLeft ?? 0) > 0 ||
    (tournament?.meanBountyCents ?? 0) > 0
  ) {
    return null;
  }
  if (args.objective === 'chip_ev') {
    return args.family === 'spin' || args.family === 'tourney_ev' ? 'chip_ev' : null;
  }
  if (!tournament) return null;
  if (args.family === 'spin') return 'spin_ladder';
  if (args.family !== 'tourney_icm') return null;
  if (tournament.satellite) return 'satellite';
  if (tournament.finalTable) return 'final_table';
  const hasPrizeBelowFirst =
    Array.isArray(tournament.payoutPct) &&
    tournament.payoutPct.filter((p) => typeof p === 'number' && Number.isFinite(p) && p > 0)
      .length >= 2;
  const isPhantomWtaBubble =
    args.wtaBubbleGuardActive === true &&
    tournament.spotsPaid !== undefined &&
    tournament.spotsPaid <= 1 &&
    !hasPrizeBelowFirst;
  if (tournament.nearBubble && !isPhantomWtaBubble) return 'bubble';
  if (tournament.inMoney) return 'in_money';
  return 'ladder';
}

/** A heads-up solver tree cannot answer a pot with prior postflop third-party action. */
export function gtoV31HasHeadsUpPostflopLine(
  history: ActionRecord[] | undefined,
  heroSeat: number,
  opponentSeat: number
): boolean {
  const allowed = new Set([heroSeat, opponentSeat]);
  return (Array.isArray(history) ? history : []).every(
    (action) =>
      !POSTFLOP_STREETS.includes(action.stage) ||
      action.action === 'discard' ||
      allowed.has(action.seat)
  );
}

function isAggressive(action: ActionRecord | undefined): boolean {
  return (
    action?.action === 'bet' ||
    action?.action === 'raise' ||
    (action?.action === 'all_in' && action.isFullRaise !== undefined)
  );
}

function previousStreet(street: HandStage): HandStage | null {
  if (street === 'flop') return 'preflop';
  if (street === 'turn') return 'flop';
  if (street === 'river') return 'turn';
  return null;
}

function priorToPreviousStreet(street: HandStage): HandStage | null {
  if (street === 'turn') return 'preflop';
  if (street === 'river') return 'flop';
  return null;
}

/** Last aggressor on a street, or null when that street had no wager. */
export function lastAggressor(
  history: ActionRecord[] | undefined,
  street: HandStage
): number | null {
  const actions = Array.isArray(history) ? history : [];
  for (let index = actions.length - 1; index >= 0; index--) {
    const action = actions[index];
    if (action.stage === street && isAggressive(action)) return action.seat;
  }
  return null;
}

/**
 * Size family shared by corpus production and runtime lookup.
 *
 * The fraction is bet/pot-before for a bet and raise-increment/pot-after-call
 * for a raise.  Those denominators are intentionally different and must be
 * calculated before calling this function.
 */
export function gtoV31SizeBucket(
  fraction: number | null | undefined,
  allIn = false
): GtoV31SizeBucket {
  if (allIn) return 'all_in';
  if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction <= 0) return 'none';
  if (fraction < 0.6) return 'small';
  if (fraction < 1.1) return 'mid';
  return 'big';
}

function currentStreetActions(
  history: ActionRecord[] | undefined,
  street: HandStage
): ActionRecord[] {
  if (!Array.isArray(history)) return [];
  return history.filter((action) => action.stage === street && action.action !== 'discard');
}

function checkedThroughHeadsUp(
  history: ActionRecord[] | undefined,
  street: HandStage,
  heroSeat: number,
  opponentSeat: number
): boolean {
  const actions = currentStreetActions(history, street);
  if (actions.length !== 2) return false;
  return (
    actions.every((action) => action.action === 'check') &&
    new Set(actions.map((action) => action.seat)).size === 2 &&
    actions.some((action) => action.seat === heroSeat) &&
    actions.some((action) => action.seat === opponentSeat)
  );
}

/**
 * Classify the live public line at the instant hero must act.
 *
 * `pot` includes the wager currently faced, matching HorseGameState. For a
 * first bet, the raw wager divided by pot-before is the size. For a raise,
 * reconstruct the earlier decision boundary and divide the raise increment by
 * the pot after the raiser called the previous wager. The live hero's later
 * call boundary is larger and would systematically understate every raise.
 */
export function classifyGtoDecisionContext(args: {
  street: HandStage;
  hero: Pick<SeatPlayer, 'seat' | 'bet' | 'stack'>;
  opponents: Array<Pick<SeatPlayer, 'seat' | 'bet' | 'stack' | 'is_all_in'>>;
  actionHistory?: ActionRecord[];
  currentBet: number;
  pot: number;
}): GtoDecisionContext | null {
  return classifyDecisionContext(args, false) as GtoDecisionContext | null;
}

function classifyDecisionContext(
  args: {
    street: HandStage;
    hero: Pick<SeatPlayer, 'seat' | 'bet' | 'stack'>;
    opponents: Array<Pick<SeatPlayer, 'seat' | 'bet' | 'stack' | 'is_all_in'>>;
    actionHistory?: ActionRecord[];
    currentBet: number;
    pot: number;
  },
  /** Cell contract v3 only: name a lead into the previous aggressor 'donk'. */
  allowDonk: boolean
): GtoDecisionContextV3 | null {
  if (!POSTFLOP_STREETS.includes(args.street)) return null;
  const actions = currentStreetActions(args.actionHistory, args.street);
  if (
    !Number.isFinite(args.hero.bet) ||
    args.hero.bet < 0 ||
    !Number.isFinite(args.hero.stack) ||
    args.hero.stack <= 0 ||
    !Number.isFinite(args.currentBet) ||
    args.currentBet < args.hero.bet ||
    !Number.isFinite(args.pot) ||
    args.pot <= 0
  ) {
    return null;
  }
  const heroBet = args.hero.bet;
  const currentBet = args.currentBet;
  const toCall = Math.max(0, currentBet - heroBet);
  const lastAggressive = [...actions].reverse().find(isAggressive);

  // A response cell is certified from the public wager line, not merely from
  // currentBet. Missing or self-owned aggression while chips are owed is an
  // incomplete state; it must never fall through and consume an open policy.
  if (toCall > 0 && (!lastAggressive || lastAggressive.seat === args.hero.seat)) return null;

  if (toCall > 0 && lastAggressive) {
    const opponent = args.opponents.find((player) => player.seat === lastAggressive.seat);
    if (!opponent) return null;
    const wager = Number(lastAggressive.amount);
    // The latest wager target is the same number HandController publishes as
    // currentBet. If those two facts disagree, reconstructing either a size or
    // an effective all-in node would certify a state that never existed.
    if (!Number.isFinite(wager) || wager <= 0 || Math.abs(wager - currentBet) > 0.005) return null;
    const heroStack = args.hero.stack;
    // A covering opponent need not be all-in for the wager to put hero all-in.
    // Pio solves at effective stack, so a target that consumes every chip hero
    // can contest belongs to the all-in response node just as surely as an
    // opponent whose own stack reached zero.
    const allIn =
      lastAggressive.action === 'all_in' ||
      opponent.is_all_in === true ||
      wager >= heroBet + heroStack - 0.005;
    const lastAggressiveIndex = actions.lastIndexOf(lastAggressive);
    let heroAggressiveIndex = -1;
    for (let index = lastAggressiveIndex - 1; index >= 0; index--) {
      const action = actions[index];
      if (action.seat === args.hero.seat && isAggressive(action)) {
        heroAggressiveIndex = index;
        break;
      }
    }
    const heroAggressive = heroAggressiveIndex >= 0 ? actions[heroAggressiveIndex] : undefined;
    const opponentCheckedBeforeHeroBet =
      heroAggressiveIndex >= 0 &&
      actions
        .slice(0, heroAggressiveIndex)
        .some((action) => action.seat === lastAggressive.seat && action.action === 'check');

    let nodeRole: GtoV31NodeRole;
    let facingKind: GtoV31FacingKind;
    if (allIn) {
      nodeRole = 'all_in';
      facingKind = 'all_in';
    } else if (lastAggressive.action === 'raise') {
      if (!heroAggressive) return null;
      nodeRole =
        heroAggressive.action === 'raise' || heroAggressive.action === 'all_in'
          ? 'facing_raise'
          : opponentCheckedBeforeHeroBet
            ? 'check_raise'
            : 'bet_raise';
      facingKind = 'raise';
    } else {
      nodeRole = 'facing_bet';
      facingKind = 'bet';
    }

    let fraction: number | null = null;
    if (facingKind === 'bet') {
      const potBefore = args.pot - wager;
      if (potBefore <= 0) return null;
      fraction = wager / potBefore;
    } else if (facingKind === 'raise') {
      const priorActions = actions.slice(0, lastAggressiveIndex);
      const previousTarget = Math.max(
        0,
        ...priorActions.filter(isAggressive).map((action) => Number(action.amount) || 0)
      );
      const raiserPriorAggression = [...priorActions]
        .reverse()
        .find((action) => action.seat === lastAggressive.seat && isAggressive(action));
      const raiserPriorContribution = Math.max(0, Number(raiserPriorAggression?.amount) || 0);
      const raiseIncrement = Math.max(0, wager - previousTarget);
      const chipsAddedByRaise = wager - raiserPriorContribution;
      const raiserCall = previousTarget - raiserPriorContribution;
      const potBeforeRaise = args.pot - chipsAddedByRaise;
      const potAfterRaiserCall = potBeforeRaise + raiserCall;
      if (
        chipsAddedByRaise <= 0 ||
        raiserCall < 0 ||
        raiseIncrement <= 0 ||
        potBeforeRaise <= 0 ||
        potAfterRaiserCall <= 0
      ) {
        return null;
      }
      fraction = raiseIncrement / potAfterRaiserCall;
    }
    return {
      nodeRole,
      facingKind,
      facingSizeBucket: gtoV31SizeBucket(fraction, allIn),
    };
  }

  // Conversely, a proven current-street wager with no chips left to call is
  // not an unopened decision. Hero may already have matched it or the state
  // may be stale; either way the exact certified node is unknowable.
  if (lastAggressive) return null;

  const previous = previousStreet(args.street);
  const priorAggressor = previous ? lastAggressor(args.actionHistory, previous) : null;
  const older = priorToPreviousStreet(args.street);
  const olderAggressor = older ? lastAggressor(args.actionHistory, older) : null;
  const heroActedThisStreet = actions.some((action) => action.seat === args.hero.seat);
  if (heroActedThisStreet) {
    // A second decision with no wager to answer cannot be an open node. It
    // should normally have advanced the street; decline rather than applying
    // an opening policy to a stale or incomplete action history.
    return null;
  }

  let nodeRole: GtoV31NodeRoleV3 = 'open';
  if (priorAggressor === args.hero.seat) {
    nodeRole = args.street === 'flop' ? 'cbet' : 'barrel';
  } else if (priorAggressor !== null) {
    // Leading into the immediately previous street's aggressor is a donk/lead
    // node, not a probe. Phase 4 has no certified donk corpus, so do not
    // relabel it as one of the supported open roles. Cell contract v3 names
    // it 'donk' (its own cells, never an open cell).
    if (!allowDonk) return null;
    nodeRole = 'donk';
  } else if (args.street !== 'flop') {
    const opponentSeat = args.opponents.length === 1 ? args.opponents[0].seat : null;
    if (
      opponentSeat === null ||
      !previous ||
      !checkedThroughHeadsUp(args.actionHistory, previous, args.hero.seat, opponentSeat)
    ) {
      return null;
    }
    if (olderAggressor === args.hero.seat) nodeRole = 'delayed_cbet';
    else if (olderAggressor !== null) nodeRole = 'probe';
  }
  return { nodeRole, facingKind: 'none', facingSizeBucket: 'none' };
}

// ═══════════════════════════════════════════════════════════════════════════
// CELL CONTRACT V3 (2026-11-13, HV31 FLOP-3 B5). DORMANT.
// Used only for a dataset whose cells declare cell_contract_version 'v3'; no
// such dataset exists, and nothing above changes for v2. The World Hub
// pipeline (pio_upi.line_class_v3, analyze_node cell_contract='v3') produces
// the same three things this section reads from a live hand:
//   1. Depth: a 200 bb bucket. The v2 engine snaps every stack over 110 bb to
//      150; real horse cash hands have a median effective stack of 199 bb
//      (13,309 heads-up flop hands, 2026-11-11/12, v31-realplay decisions.csv).
//      150 v 200 splits at 173 bb, the geometric midpoint sqrt(150 x 200) =
//      173.2, the same rule as 80 v 150 at 110 (sqrt(80 x 150) = 109.5). On
//      the real distribution it is also the boundary with the least mean
//      |log(stack / bucket)| over 110-400 bb (0.1785, against 0.1950 at 150
//      and 0.1801 at 180); mean |log| error over 110-300 bb falls from 0.286
//      (all served by 150) to 0.124.
//   2. Role: 'donk' for a lead into the previous street's aggressor
//      (including the flop root after an in-position preflop raise).
//   3. Line: the cell key gains the size-bucketed public line, so a 0.75-pot
//      and a 1.5-pot flop bet lead to different turn and river cells (the
//      pilot tree had 13 colliding v2 keys over 74 of its 86 keyable nodes).
// ═══════════════════════════════════════════════════════════════════════════

export const GTO_V31_CELL_CONTRACT_V3 = 'v3' as const;
export type GtoV31CellContract = typeof GTO_V31_CELL_CONTRACT_V3;
export const GTO_V31_DEPTH_BUCKETS_V3: readonly number[] = Object.freeze([
  10, 20, 40, 80, 150, 200,
]);
/** Highest stack (bb) served by the 150 bucket under v3; above it, 200. */
export const GTO_V31_V3_150_MAX_BB = 173;

/** v3 primary depth bucket: v2's boundaries up to 110 bb, then 150 to 173 bb, then 200. */
export function gtoV31SnapDepthBucketV3(stackBB: number): number {
  if (!(stackBB > 0)) return 40;
  if (stackBB <= 12) return 10;
  if (stackBB <= 30) return 20;
  if (stackBB <= 60) return 40;
  if (stackBB <= 110) return 80;
  if (stackBB <= GTO_V31_V3_150_MAX_BB) return 150;
  return 200;
}

/** [primary, fallback]: the fallback is the log-nearest other v3 bucket (GtoPostflop.depthCandidates' rule). */
export function gtoV31DepthCandidatesV3(stackBB: number): number[] {
  const raw = stackBB > 0 && isFinite(stackBB) ? stackBB : 40;
  const primary = gtoV31SnapDepthBucketV3(raw);
  const fallback = GTO_V31_DEPTH_BUCKETS_V3.filter((d) => d !== primary).sort(
    (a, b) => Math.abs(Math.log(raw / a)) - Math.abs(Math.log(raw / b))
  )[0];
  return [primary, fallback];
}

const LINE_TOKEN = '(?:x|c|a|[br]-(?:small|mid|big))';
const LINE_STREET = `(?:${LINE_TOKEN}(?:\\.${LINE_TOKEN})*)?`;
/** v3 line class: streets split by '/', actions by '.' (World Hub pio_upi.LINE_CLASS_V3). */
export const GTO_V31_LINE_CLASS_V3 = new RegExp(`^${LINE_STREET}(?:/${LINE_STREET}){0,2}$`);

/** True when `line` is a well-formed v3 line for a node on `street`. */
export function gtoV31LineClassValidV3(line: unknown, street: unknown): line is string {
  const index = POSTFLOP_STREETS.indexOf(street as HandStage);
  return (
    typeof line === 'string' &&
    index >= 0 &&
    GTO_V31_LINE_CLASS_V3.test(line) &&
    line.split('/').length === index + 1
  );
}

/**
 * The public postflop line before hero's decision, as the v3 cell key names
 * it. Tokens: x check, c call, b-<bucket> bet, r-<bucket> raise, a any wager
 * that reaches the effective stack. Buckets are gtoV31SizeBucket's on the
 * classifier's denominators (a bet over the pot before it; a raise increment
 * over the pot after the raiser calls). The flop-root pot is the current pot
 * less every postflop chip. Null when the line is not a heads-up line between
 * hero and the opponent or the history disagrees with itself.
 */
export function gtoV31LineClassV3(args: {
  street: HandStage;
  heroSeat: number;
  opponentSeat: number;
  actionHistory?: ActionRecord[];
  pot: number;
  /** min(hero, opponent) flop-root stack in chips (gtoV31FlopRootStack). */
  effectiveRootChips: number;
}): string | null {
  const streetIndex = POSTFLOP_STREETS.indexOf(args.street);
  if (
    streetIndex < 0 ||
    !Number.isFinite(args.pot) ||
    args.pot <= 0 ||
    !Number.isFinite(args.effectiveRootChips) ||
    args.effectiveRootChips <= 0 ||
    args.heroSeat === args.opponentSeat ||
    !gtoV31HasHeadsUpPostflopLine(args.actionHistory, args.heroSeat, args.opponentSeat)
  ) {
    return null;
  }
  const seats = [args.heroSeat, args.opponentSeat];
  const streets = POSTFLOP_STREETS.slice(0, streetIndex + 1);
  let postflop = 0;
  for (const street of streets) {
    for (const seat of seats) {
      const committed = committedOnStreet(args.actionHistory, seat, street);
      if (committed === null) return null;
      postflop += committed.amount;
    }
  }
  let pot = args.pot - postflop;
  if (!(pot > 0)) return null;
  const total = new Map<number, number>(seats.map((seat) => [seat, 0]));
  const parts: string[] = [];
  for (const street of streets) {
    const contributions = new Map<number, number>(seats.map((seat) => [seat, 0]));
    let target = 0;
    let wager = false;
    const tokens: string[] = [];
    for (const action of currentStreetActions(args.actionHistory, street)) {
      const seat = action.seat;
      const own = contributions.get(seat);
      const spent = total.get(seat);
      if (own === undefined || spent === undefined) return null;
      const amount = Number(action.amount);
      let delta = 0;
      if (action.action === 'check') {
        if (wager) return null;
        tokens.push('x');
      } else if (
        action.action === 'call' ||
        (action.action === 'all_in' && !isAggressive(action))
      ) {
        if (!wager || !Number.isFinite(amount) || amount <= 0) return null;
        // A call records the chips it adds; a calling all-in records its street total.
        delta = action.action === 'call' ? amount : amount - own;
        if (delta <= 0) return null;
        tokens.push('c');
        wager = false;
      } else if (isAggressive(action)) {
        if (!Number.isFinite(amount) || amount <= own || (wager && amount <= target)) return null;
        delta = amount - own;
        const allIn =
          action.action === 'all_in' || spent + delta >= args.effectiveRootChips - 0.005;
        if (allIn) tokens.push('a');
        else if (wager) {
          const denominator = pot + target - own;
          if (!(denominator > 0)) return null;
          tokens.push('r-' + gtoV31SizeBucket((amount - target) / denominator));
        } else {
          tokens.push('b-' + gtoV31SizeBucket(amount / pot));
        }
        target = amount;
        wager = true;
      } else {
        return null;
      }
      contributions.set(seat, own + delta);
      total.set(seat, spent + delta);
      pot += delta;
    }
    parts.push(tokens.join('.'));
  }
  const line = parts.join('/');
  return gtoV31LineClassValidV3(line, args.street) ? line : null;
}

/**
 * The v3 decision context: the v2 classification, the 'donk' role where v2
 * declines a lead into the previous aggressor, and the line class. Null
 * exactly where a v3 cell cannot be named.
 */
export function classifyGtoDecisionContextV3(args: {
  street: HandStage;
  hero: Pick<SeatPlayer, 'seat' | 'bet' | 'stack'>;
  opponents: Array<Pick<SeatPlayer, 'seat' | 'bet' | 'stack' | 'is_all_in'>>;
  actionHistory?: ActionRecord[];
  currentBet: number;
  pot: number;
  effectiveRootChips: number;
}): (GtoDecisionContextV3 & { lineClass: string }) | null {
  if (args.opponents.length !== 1) return null;
  const context = classifyDecisionContext(args, true);
  if (!context) return null;
  const lineClass = gtoV31LineClassV3({
    street: args.street,
    heroSeat: args.hero.seat,
    opponentSeat: args.opponents[0].seat,
    actionHistory: args.actionHistory,
    pot: args.pot,
    effectiveRootChips: args.effectiveRootChips,
  });
  return lineClass === null ? null : { ...context, lineClass };
}
