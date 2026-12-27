import {
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../../utils/tournamentEntryWindow';
import { STARTING_SOON_WINDOW_MINUTES } from '../../utils/tournamentFilters';

export interface TournamentLobbyOrderRow extends TournamentEntryWindowRow {
  isPinned: boolean;
  status: string;
  startTime: string;
}

const STARTING_SOON_MS = STARTING_SOON_WINDOW_MINUTES * 60 * 1000;

/**
 * Live phase rank for `/tournaments` (`TournamentLobbyPage`), matching the
 * Club Lobby hierarchy (Dan 2026-12-26):
 *   0 = Late Registration Open (including DB `status = 'RUNNING'` with open late-reg window)
 *   1 = Starting Soon (within STARTING_SOON_WINDOW_MINUTES)
 *   2 = Registering / Announced (upcoming)
 *   3 = Running (registration closed) or Bagged (between multi-day sessions) — bottom
 *   4 = Completed / Cancelled
 */
export function tournamentLobbyPhaseRank(
  row: Pick<TournamentLobbyOrderRow, keyof TournamentEntryWindowRow | 'status' | 'startTime'>,
  now: number = Date.now()
): number {
  const status = String(row.status || '').toUpperCase();
  if (status === 'COMPLETED' || status === 'CANCELLED') return 4;
  if (status === 'BAGGED') return 3;
  if (
    status === 'LATE_REG' ||
    status === 'LATE_REGISTRATION' ||
    status === 'RUNNING' ||
    status === 'IN_PROGRESS'
  ) {
    return tournamentEntryWindowOpen(row, now) ? 0 : 3;
  }
  if (status === 'REGISTERING' || status === 'ANNOUNCED' || status === 'STARTING_SOON') {
    const startMs = Date.parse(row.startTime);
    if (Number.isFinite(startMs) && startMs - now <= STARTING_SOON_MS) return 1;
    return 2;
  }
  return 4;
}

/** True when a `/tournaments` row is running with registration closed (or bagged) and belongs in the bottom Running group. */
export function isClosedRunningTournamentRow(
  row: Pick<TournamentLobbyOrderRow, keyof TournamentEntryWindowRow | 'status' | 'startTime'>,
  now: number = Date.now()
): boolean {
  return tournamentLobbyPhaseRank(row, now) === 3;
}

/**
 * Canonical comparator for `/tournaments` (`TournamentLobbyPage`):
 *   1. Today's locked host pins (`isPinned`, already gated by `featuredNow`)
 *   2. Phase rank: Late Reg (0) → Starting Soon (1) → Registering (2) → Closed Running/Bagged (3) → Completed/Cancelled (4)
 *   3. Start time ascending (soonest first)
 */
export function compareTournamentLobbyRow(
  a: TournamentLobbyOrderRow,
  b: TournamentLobbyOrderRow,
  now: number = Date.now()
): number {
  const pa = tournamentLobbyPhaseRank(a, now);
  const pb = tournamentLobbyPhaseRank(b, now);
  // Registration-closed Running/Bagged events always sink to the bottom, even if pinned.
  const aClosed = pa >= 3;
  const bClosed = pb >= 3;
  if (aClosed !== bClosed) return aClosed ? 1 : -1;
  if (!aClosed && a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
  if (pa !== pb) return pa - pb;
  const sa = Date.parse(a.startTime);
  const sb = Date.parse(b.startTime);
  if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sa - sb;
  if (Number.isFinite(sa) !== Number.isFinite(sb)) return Number.isFinite(sa) ? -1 : 1;
  return 0;
}
