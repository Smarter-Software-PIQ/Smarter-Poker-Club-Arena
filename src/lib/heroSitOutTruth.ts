/**
 * NOT DEALT IN IS NOT SITTING OUT (Dan 2026-12-13).
 *
 * Dan, verbatim: "WHEN YOU SIT DOWN TO A GAME, IT SHOULD NEVER EVER EVER MAKE
 * YOU CLICK, 'IM BACK' OR MAKE YOUR STATUS 'SITTING OUT' WHEN YOU FIRST JOIN A
 * GAME."
 *
 * THE CAUSE, read from the engine. `ServerTableEngine.includeOccupiedSeats`
 * appends every seated player who is not in the current hand to the published
 * roster with `is_sitting_out: true` ("Not dealt in"). That one flag therefore
 * means two different things on the wire: a player who sat out, and a player
 * who simply has no cards this hand - which is every player who has just
 * bought in and is waiting for the next deal. The client mapped the flag
 * straight to the seat status `sitting_out`, and the footer read that status
 * as "You Are Sitting Out / I'm Back" with a five-minute eviction countdown.
 *
 * Three escape hatches had been added over time (waiting for the button,
 * waiting for the big blind, and a fifteen-second timer after the buy-in).
 * None of them is the fact. A player released to post on the next deal is in
 * neither waiting list, and any hand that outlasts fifteen seconds outlasts
 * the timer, so a new player was told they were sitting out on a seat they
 * had held for a few seconds. Production rows agree it was never true: of 446
 * live seats joined in the six hours before this was written, none carried
 * `table_seats.is_sitting_out`.
 *
 * THE FACT is published beside the roster on every snapshot: the engine's own
 * sit-out record (`disconnect_states[userId].state === 'SAT_OUT'`), which is
 * set only by a player's own Sit Out, a forced sit-out after timeouts, or a
 * held leave. The other authority is the seat row (`table_seats.is_sitting_out`),
 * which the engine writes for the same events. A hero is sitting out when one
 * of those two says so. A roster flag alone never does.
 */
import type { DisconnectFsmState } from '../utils/mapEngineSnapshot';

export interface HeroSitOutFacts {
  /** `table_seats.is_sitting_out` for the hero's live row, or an explicit local sit-out. */
  rowSaysSittingOut: boolean;
  /** The hero's seat status as the snapshot mapper painted it. */
  seatStatus: string | null | undefined;
  /** The engine's own sit-out record for the hero, when the snapshot carried one. */
  engineSitOutState: DisconnectFsmState | null | undefined;
  /** The engine is holding the hero until the button passes. */
  waitingForButton: boolean;
  /** The engine is holding the hero for the big blind. */
  waitingForEntryBlind: boolean;
}

/** True only when an authority says the hero sat out; never from "not dealt in". */
export function heroSeatIsSittingOut(facts: HeroSitOutFacts): boolean {
  if (facts.rowSaysSittingOut) return true;
  if (facts.waitingForButton || facts.waitingForEntryBlind) return false;
  return facts.seatStatus === 'sitting_out' && facts.engineSitOutState === 'SAT_OUT';
}

/**
 * The hero's own seat, between buying in and the first deal: seated, not dealt
 * in, and not sat out by any authority. The seat says "Joining" for it, the
 * same word a chair wears the moment it is taken.
 */
export function heroSeatIsWaitingForFirstDeal(facts: HeroSitOutFacts): boolean {
  return (
    facts.seatStatus === 'sitting_out' &&
    !facts.waitingForButton &&
    !facts.waitingForEntryBlind &&
    !heroSeatIsSittingOut(facts)
  );
}

/**
 * ANY OTHER CASH SEAT, the same truth (Dan 2026-12-13: "FULLY BUILD, FIX AND
 * ENHANCE ALL OF THESE"). The roster flag marks a villain who has just sat
 * down exactly as it marks one who sat out, so every player at the table read
 * the newcomer's seat as "Sitting Out". A seat with chips that the roster
 * says is not dealt in, and that the engine's sit-out record does not list as
 * sat out, is joining.
 *
 * Deliberately narrower than the hero's rule: it speaks only when the
 * snapshot carried sit-out records at all (an engine that publishes none
 * keeps the old badge), and never for an empty stack, which is a bust waiting
 * on a rebuy decision and not an arrival.
 */
export function seatIsWaitingForFirstDeal(seat: {
  seatStatus: string | null | undefined;
  stack: number | null | undefined;
  engineSitOutState: DisconnectFsmState | null | undefined;
  engineRecordsPresent: boolean;
}): boolean {
  return (
    seat.seatStatus === 'sitting_out' &&
    seat.engineRecordsPresent &&
    seat.engineSitOutState !== 'SAT_OUT' &&
    Number(seat.stack) > 0
  );
}
