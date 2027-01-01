/**
 * THE STACK IN PLAY OF A HEADS-UP TOURNAMENT HAND (2026-12-28, PLO/NLH lane worker huopen3 for lead-28).
 *
 * One definition for the rule that decides and for the check that accepts its receipt. Heads-up no chip above the
 * smaller stack can be won or lost. An option that asks a preflop line at that depth changes which source ROUTE a
 * decision comes from, and HorsePhase6Attribution.necessaryReferenceRouteGates refuses a receipt whose route the public
 * state could not have produced; the engine then folds the seat on the liveness fallback. On 2026-12-28 the check still
 * asked the Horse's OWN stack where holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay asked the stack in play: with
 * the option on, 108 of 108 decisions of a covering Horse were refused (found before it was ever switched on). Both
 * now call this file.
 *
 * Public facts only: stacks, bets, seats, the tournament's stage. No option is read here.
 */
import { horsePolicyDealtPlayers } from './multiway/DealtSeatCensus.js';

interface SeatFacts {
  seat: number;
  user_id: string;
  stack: number;
  bet: number;
  is_folded?: boolean;
  is_sitting_out?: boolean;
}
interface HandFacts {
  gameMode?: string;
  bigBlind?: number;
  allInOrFold?: boolean;
  dealtSeatIds?: readonly number[];
  players: readonly SeatFacts[];
  tournament?: {
    schemaVersion?: number;
    contextStatus?: string;
    satellite?: boolean;
  } | null;
}

/**
 * The smaller whole stack of the two, in chips (what is behind plus what is in on this street), or null: not a
 * tournament hand, All-In-Or-Fold, a satellite, an untrusted or missing tournament context, any count of players dealt
 * in but two, or not exactly one live opponent with chips.
 */
export function headsUpTournamentStackInPlay(player: SeatFacts, gs: HandFacts): number | null {
  const tournamentHand = gs.gameMode
    ? gs.gameMode === 'tournament'
    : gs.tournament != null || (gs.bigBlind ?? 0) >= 10;
  if (!tournamentHand || gs.allInOrFold === true) return null;
  const t = gs.tournament;
  if (!t || t.satellite === true) return null;
  if (t.schemaVersion === 1 && t.contextStatus !== 'complete') return null;
  const dealt =
    gs.dealtSeatIds === undefined
      ? gs.players.length
      : horsePolicyDealtPlayers(gs.players as never, player.seat, gs.dealtSeatIds as never).length;
  if (dealt !== 2) return null;
  const live = gs.players.filter(
    (p) => p.seat !== player.seat && !p.is_folded && p.is_sitting_out !== true
  );
  if (live.length !== 1) return null;
  const his = live[0].stack + live[0].bet;
  const own = player.stack + player.bet;
  return his > 0 && own > 0 ? Math.min(own, his) : null;
}
