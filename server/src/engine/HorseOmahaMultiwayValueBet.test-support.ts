/**
 * Test support for the priced multiway value bet (omahaMultiwayValueBetIsPriced): the spot it prices, built from a
 * committed real state. Shared by anOmahaMultiwayValueBetIsFast (where it was written, 2026-11-26) and
 * theMultiwayValueBetIsPricedOncePerDecision (2026-12-11).
 */
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import type { PricedState } from './HorseOmahaFacingBetPriced.test-support.js';

/** The state checked to the Horse by `opponents` live players (copies of the live opponent at free seats). */
export function omahaMultiwayCheckedTo(
  s: PricedState,
  opponents: number
): { player: SeatPlayer; gs: HorseGameStateV2 } | null {
  const opp = (s.gs.players ?? []).find(
    (p) => p.seat !== s.player.seat && !p.is_folded && !p.is_all_in && !p.is_sitting_out
  );
  if (!opp) return null;
  const players = [...(s.gs.players ?? [])];
  const dealtSeatIds = [...((s.gs as { dealtSeatIds?: number[] }).dealtSeatIds ?? [])];
  while (
    players.filter(
      (p) => p.seat !== s.player.seat && !p.is_folded && !p.is_all_in && !p.is_sitting_out
    ).length < opponents
  ) {
    const used = new Set(players.map((p) => p.seat));
    let seat = 1;
    while (used.has(seat)) seat++;
    players.push({ ...opp, seat, user_id: `p${seat}`, username: `p${seat}`, cards: [] });
    dealtSeatIds.push(seat);
  }
  const street = s.gs.stage;
  const live = players.filter(
    (p) => p.seat !== s.player.seat && !p.is_folded && !p.is_all_in && !p.is_sitting_out
  );
  if (live.length !== opponents) return null;
  const actionHistory = [
    ...(s.gs.actionHistory ?? []).filter((a) => a.stage !== street),
    ...live.map((p) => ({ stage: street, seat: p.seat, action: 'check', amount: 0 })),
  ];
  const gs = {
    ...s.gs,
    players: players.map((p) => ({ ...p, bet: 0 })),
    dealtSeatIds,
    toCall: 0,
    currentBet: 0,
    legalActions: ['check', 'bet'],
    actionHistory,
  } as unknown as HorseGameStateV2;
  return { player: { ...s.player, bet: 0 }, gs };
}
