/**
 * HOLD'EM TOURNAMENT RE-RAISED OPENER: THE ALL-IN 4-BET PRICED ON THE OPTION'S OWN TABLES
 * (option holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables, default OFF; job ownline31, 2026-12-26;
 * docs/horse-root-causes.d/the-reraised-opener-all-in-read-its-hurdle-from-a-table-refuted-against-people.md).
 *
 * The successor of holdemTournamentReraisedOpenerAllInIsRobustlyPriced (HorseHoldemTournamentReraisedOpenerAllIn.ts, graded
 * 2026-12-26, Evidence MET on Horse-only evidence, held from every acting state). The same node, the same three prices
 * (reraisedOpenerAllInPrice: the all in when he answers as Horses do, when he answers as people do, and the call as a
 * hurdle) and the same rule. Two things differ, each for a measured reason:
 *
 *  1. THE HURDLE IS READ FROM A HORSE-ONLY TABLE OF ITS OWN. The predecessor stood aside where the engine's own
 *     non-all-in 4-bet line is measured to be worth more, and read that line from
 *     HorseHoldemTournamentReraisedOpener.data.ts, a file fitted on Horses and people together that the data refute
 *     against people (who re-raises). This option reads the same quantity from
 *     HorseHoldemTournamentReraisedOpenerAllInOwnLine.data.ts: the same fit rule on hands where both players are
 *     Horses. It prices on no pooled table. The hurdle can only REMOVE an all in. Said plainly: a Horse-only hurdle
 *     is not evidence against people; the option's bars judge a bar on hands with a person dealt in.
 *  2. IT STANDS ASIDE IN SATELLITES AND WHERE THE EVENT CANNOT BE READ. On the predecessor's graded window the all
 *     in was priced 0.60 +/- 0.40 big blinds too high in satellite events (n 349). It prices only where the event
 *     SAYS it is not a satellite and its field is readable (satellite === false and players left above 0). "Not said
 *     to be a satellite" is not enough: a satellite recorded before its entry closed carries a stage with no satellite
 *     field, and the live engine, when it holds no context for the event, hands the decision satellite false and
 *     players left 0 as defaults (ServerTableEngineTurns). Both are left alone.
 *
 * No clock, no random draw, no identity: the same state gives the same answer whatever answer was handed in (the
 * all in, or every handed answer untouched). Off (absent or false): the decision it was given, untouched.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import {
  OPENER_RERAISE_JAM_MAX_BB,
  reraisedOpenerExactLine,
  reraisedOpenerHandPlace,
  reraisedOpenerIsStrongHand,
  type OpenerReraiseHost,
} from './HorseHoldemTournamentOpenerReraise.js';
import {
  reraisedOpenerAllInPrice,
  type ReraisedOpenerAllInPrice,
} from './HorseHoldemTournamentReraisedOpenerAllIn.js';
import {
  RERAISED_OPENER_ALL_IN_OWN_LINE_CELLS,
  RERAISED_OPENER_ALL_IN_OWN_LINE_DEPTH_EDGES,
  RERAISED_OPENER_ALL_IN_OWN_LINE_TIER_EDGES,
} from './HorseHoldemTournamentReraisedOpenerAllInOwnLine.data.js';

export const RERAISED_OPENER_ALL_IN_OWN_TABLES_OPTION =
  'holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables' as const;

const bucket = (x: number, edges: readonly number[]): number => {
  for (let i = 0; i < edges.length; i++) if (x < edges[i]) return i;
  return edges.length;
};

/**
 * The Horse-only measured value of the engine's own non-all-in 4-bet line in the node's cell (effective depth, the
 * Horse's hand tier): realised chips from the decision onward over the pot at the decision, mean - 2 SE. Null where
 * the cell has no measurement of its own (an unmeasured cell never stands aside).
 */
export function reraisedOpenerAllInOwnLine(
  depthBB: number,
  handPlace: number
): { low: number; cell: string } | null {
  if (!Number.isFinite(depthBB) || !Number.isFinite(handPlace)) return null;
  const cell = `${bucket(depthBB, RERAISED_OPENER_ALL_IN_OWN_LINE_DEPTH_EDGES)}|${bucket(handPlace, RERAISED_OPENER_ALL_IN_OWN_LINE_TIER_EDGES)}`;
  const c = RERAISED_OPENER_ALL_IN_OWN_LINE_CELLS[cell];
  if (!c || c.own !== true || !Number.isFinite(c.low)) return null;
  return { low: c.low, cell };
}

/** Why the option stood aside before any price: the event's kind. Null: it did not. */
export type ReraisedOpenerAllInOwnTablesAside = 'satellite' | 'event_unread';

/**
 * May the event be priced? Only when it SAYS it is not a satellite and its field is readable. A satellite says so; an
 * event that is absent, that does not state the fact (a recorded stage that was unavailable), or that holds the live
 * engine's defaults for a missing context (satellite false, players left 0) is unread. Reads two public facts of the
 * event; no stack, no card, no player.
 */
export function reraisedOpenerAllInOwnTablesAside(
  tournament: HorseGameStateV2['tournament'] | null | undefined
): ReraisedOpenerAllInOwnTablesAside | null {
  if (tournament?.satellite === true) return 'satellite';
  if (tournament?.satellite !== false) return 'event_unread';
  return Number(tournament.playersLeft) > 0 ? null : 'event_unread';
}

export interface ReraisedOpenerAllInOwnTablesVerdict extends ReraisedOpenerAllInPrice {
  /** The own Horse-only line's value at this pot, null where unmeasured. */
  readonly lineValueBB: number | null;
  /** The own line's cell, null where unmeasured. */
  readonly lineCell: string | null;
  readonly bubble: number;
  /** The rule's answer: true = all in, false = the handed answer stood. */
  readonly allIn: boolean;
  /** The all in cleared both answers and the call hurdle, and only the own line stopped it. */
  readonly stoppedByLine: boolean;
  /** The handed answer was not already the canonical all in. */
  readonly changed: boolean;
}
let verdict: ReraisedOpenerAllInOwnTablesVerdict | null = null;
let unpriced: 'strong_hand' | 'unpriced' | ReraisedOpenerAllInOwnTablesAside | null = null;
/** The priced verdict of the last decision this option ran on (receipts, the grade and tests; read only). */
export const reraisedOpenerAllInOwnTablesOfLastDecision =
  (): ReraisedOpenerAllInOwnTablesVerdict | null => verdict;
export const reraisedOpenerAllInOwnTablesUnpricedOfLastDecision = ():
  | 'strong_hand'
  | 'unpriced'
  | ReraisedOpenerAllInOwnTablesAside
  | null => unpriced;
export function clearReraisedOpenerAllInOwnTables(): void {
  verdict = null;
  unpriced = null;
}

/** The first dealt seat after the dealer acts first postflop: true when `hero` acts after `other`. */
function actsAfterPostflop(gs: HorseGameStateV2, hero: number, other: number): boolean {
  const seats = (gs.dealtSeatIds ?? gs.players.map((p) => p.seat)).slice().sort((a, b) => a - b);
  const d = gs.dealerSeat;
  if (d === undefined || !seats.includes(d)) return false;
  const rank = (s: number) =>
    (seats.indexOf(s) - seats.indexOf(d) - 1 + seats.length) % seats.length;
  return rank(hero) > rank(other);
}

/** The option on the decision's final answer. Off (absent or false): the decision it was given, untouched. */
export function holdemReraisedOpenerAllInOwnTablesReference(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  host: Pick<OpenerReraiseHost, 'inScope' | 'pairwiseFactor'>
): HorseDecision {
  clearReraisedOpenerAllInOwnTables();
  if (opts.holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables !== true) return decision;
  if (gs.stage !== 'preflop' || !host.inScope || gs.allInOrFold === true) return decision;
  const bb = gs.bigBlind;
  if (!(bb > 0) || player.cards.length !== 2) return decision;
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (!(toCall > 0) || toCall >= player.stack - 1e-9) return decision;
  const history = (gs.actionHistory ?? [])
    .filter((a) => a.stage === 'preflop')
    .map((a) => ({ seat: a.seat, action: String(a.action), amount: Number(a.amount) || 0 }));
  const line = reraisedOpenerExactLine(history, player.seat, bb);
  if (line === null) return decision;
  const raiser = gs.players.find((p) => p.seat === line.reraiserSeat);
  if (!raiser || raiser.is_folded || raiser.is_all_in === true || !(raiser.stack > 1e-9))
    return decision;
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
  if (legal && !legal.includes('all_in') && !legal.includes('raise')) return decision;
  const allInTo = Math.min(player.stack + player.bet, raiser.stack + raiser.bet);
  const depthBB = allInTo / bb;
  if (!(depthBB <= OPENER_RERAISE_JAM_MAX_BB)) return decision;
  // The node is reached. The event's kind is read before any card: a satellite, or an event that cannot be read, is
  // left alone (the price was measured too high in satellites; an unread event may be one).
  const aside = reraisedOpenerAllInOwnTablesAside(gs.tournament);
  if (aside !== null) {
    unpriced = aside;
    return decision;
  }
  if (reraisedOpenerIsStrongHand(player.cards as Card[])) {
    unpriced = 'strong_hand';
    return decision;
  }
  const blinds = gs.blindSeats as { smallBlind?: number | null; bigBlind?: number } | undefined;
  const pot = gs.pot ?? 0;
  const bubbleCall = host.pairwiseFactor(raiser, toCall) ?? 1;
  const bubbleAllIn = host.pairwiseFactor(raiser, allInTo - player.bet) ?? 1;
  const price = reraisedOpenerAllInPrice({
    hero: player.cards as Card[],
    depthBB,
    seat:
      raiser.seat === blinds?.smallBlind ? 'sb' : raiser.seat === blinds?.bigBlind ? 'bb' : 'other',
    sizeRatio: line.reraiseTo / line.openTo,
    actedAfterOpen: line.actedAfterOpen,
    potBB: pot / bb,
    callBB: toCall / bb,
    heroAddBB: (allInTo - player.bet) / bb,
    villainAddBB: (allInTo - raiser.bet) / bb,
    inPosition: actsAfterPostflop(gs, player.seat, raiser.seat),
    spr: Math.min(player.stack - toCall, raiser.stack) / Math.max(1e-9, pot + toCall),
    bubbleCall,
    bubbleAllIn,
  });
  if (price === null) {
    unpriced = 'unpriced';
    return decision;
  }
  const worst = Math.min(price.horse, price.people);
  const place = reraisedOpenerHandPlace(player.cards as Card[]);
  const own = place === null ? null : reraisedOpenerAllInOwnLine(depthBB, place);
  const lineValueBB = own ? (own.low * pot) / bb : null;
  const clears = worst > Math.max(0, price.call) + 1e-12;
  const allIn = clears && (lineValueBB === null || worst >= lineValueBB);
  const changed = allIn && decision.action !== 'all_in';
  verdict = {
    ...price,
    lineValueBB,
    lineCell: own ? own.cell : null,
    bubble: Math.max(bubbleCall, bubbleAllIn),
    allIn,
    stoppedByLine: clears && !allIn,
    changed,
  };
  return changed ? { action: 'all_in', thinkTime: decision.thinkTime } : decision;
}
