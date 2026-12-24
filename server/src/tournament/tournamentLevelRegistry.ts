/**
 * THE TOURNAMENT'S CURRENT BLIND LEVEL, AS THIS PROCESS KNOWS IT (2026-12-06).
 *
 * The tournament manager owns the level clock; a table engine deals hands at
 * the stakes on its own `tables` row and never learned the level NUMBER. The
 * free time bank per level (Dan 2026-12-06: "GIVE EACH PLAYER ONE TIME BANK
 * PER LEVEL, (THEY DO NOT CARRY OVER)") needs the number, so the manager
 * publishes it here every time it sets `currentLevel`, and the table engine
 * reads it when it deals.
 *
 * Unknown (no manager in this process yet) answers null, and a null level
 * grants nothing: a player is never handed a bank for a level nobody named.
 */
import { forgetTournamentHudSnapshot } from './tournamentHudRegistry.js';
import { clearTournamentTimeBankCache } from './tournamentTimeBankCache.js';

export interface PublishedTournamentBlinds {
  small_blind: number;
  big_blind: number;
  ante: number;
}

const levels = new Map<string, number>();
const blindsByTournament = new Map<string, PublishedTournamentBlinds>();

export function publishTournamentLevel(
  tournamentId: string,
  level: unknown,
  blinds?: PublishedTournamentBlinds | null
): void {
  if (!tournamentId) return;
  const n = Number(level);
  if (Number.isSafeInteger(n) && n >= 0) levels.set(tournamentId, n);
  if (
    blinds &&
    Number.isFinite(blinds.small_blind) &&
    blinds.small_blind > 0 &&
    Number.isFinite(blinds.big_blind) &&
    blinds.big_blind > 0 &&
    Number.isFinite(blinds.ante) &&
    blinds.ante >= 0
  ) {
    blindsByTournament.set(tournamentId, {
      small_blind: blinds.small_blind,
      big_blind: blinds.big_blind,
      ante: blinds.ante,
    });
  } else {
    // Omitted or invalid blinds must clear any cached entry so tables never
    // read stale pre-break or Day-1 blinds from the shared registry.
    blindsByTournament.delete(tournamentId);
  }
}

export function publishTournamentBlinds(
  tournamentId: string,
  blinds: PublishedTournamentBlinds | null | undefined
): void {
  if (!tournamentId) return;
  if (
    blinds &&
    Number.isFinite(blinds.small_blind) &&
    blinds.small_blind > 0 &&
    Number.isFinite(blinds.big_blind) &&
    blinds.big_blind > 0 &&
    Number.isFinite(blinds.ante) &&
    blinds.ante >= 0
  ) {
    blindsByTournament.set(tournamentId, {
      small_blind: blinds.small_blind,
      big_blind: blinds.big_blind,
      ante: blinds.ante,
    });
  } else {
    blindsByTournament.delete(tournamentId);
  }
}

export function tournamentLevelFor(tournamentId: string | null | undefined): number | null {
  if (!tournamentId) return null;
  return levels.get(tournamentId) ?? null;
}

export function tournamentBlindsFor(
  tournamentId: string | null | undefined
): PublishedTournamentBlinds | null {
  if (!tournamentId) return null;
  const cached = blindsByTournament.get(tournamentId);
  return cached ? { ...cached } : null;
}

export function forgetTournamentLevel(tournamentId: string): void {
  levels.delete(tournamentId);
  blindsByTournament.delete(tournamentId);
  forgetTournamentHudSnapshot(tournamentId);
  clearTournamentTimeBankCache(tournamentId);
}
