/**
 * WHERE PLAY AGAIN LEADS (Dan 2026-12-30). One finder for every "next game"
 * question: the result card asks the same module an invite link asks
 * (src/lib/nextOpenGame.ts), so the two can never disagree about what "the
 * same game" is or whose club it may be in.
 *
 *   1. the same game: same owner, format, buy-in, game and seats;
 *   2. none open: the closest one in the same club at the same buy-in;
 *   3. none at that buy-in: the list of open games.
 *
 * Nothing is bought by any of this. The table's own confirm sheet asks before
 * a chip moves. Loaded on demand: the result host is in the first download.
 */
import {
  findClosestOpenGame,
  findNextOpenGame,
  isWhenFullGame,
  nextOpenGamePath,
  openGamesListPath,
  readWhenFullGame,
} from '../lib/nextOpenGame';
import { awaitTournamentResultEnrichment } from '../utils/tournamentResultEnrichment';
import { tableService } from './TableService';

export interface PlayAgainDestination {
  path: string;
  /** The live table to warm up, when the path opens one. */
  tableId?: string;
  /** The open game itself; absent when none is open and the path is the list. */
  tournamentId?: string;
  /** Said once on arrival when it is not the very same game. */
  note?: string;
}

export const CLOSEST_GAME_NOTE = 'That Game Is Not Open Right Now, Here Is The Closest One';

export async function findPlayAgainDestination(
  tournamentId: string
): Promise<PlayAgainDestination> {
  const origin = await awaitTournamentResultEnrichment(readWhenFullGame(tournamentId));
  if (!origin || !isWhenFullGame(origin) || origin.satellite_target_id)
    return { path: openGamesListPath(origin) };
  const same = await awaitTournamentResultEnrichment(findNextOpenGame(origin));
  const next = same ?? (await awaitTournamentResultEnrichment(findClosestOpenGame(origin)));
  if (!next) return { path: openGamesListPath(origin) };
  const note = same ? undefined : CLOSEST_GAME_NOTE;
  const { tournamentId: nextId } = next;
  if (!next.seatFirst) return { path: nextOpenGamePath(next), tournamentId: nextId, note };
  const table = await awaitTournamentResultEnrichment(
    tableService.resolveTournamentLiveTable(next.tournamentId)
  );
  return table
    ? { path: `/table/${table}`, tableId: table, tournamentId: nextId, note }
    : { path: nextOpenGamePath(next), tournamentId: nextId, note };
}
