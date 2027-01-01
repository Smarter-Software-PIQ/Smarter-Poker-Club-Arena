import {
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../../utils/tournamentEntryWindow';
import { STARTING_SOON_WINDOW_MINUTES } from '../../utils/tournamentFilters';

export interface TournamentLobbyOrderRow extends TournamentEntryWindowRow {
  isPinned: boolean;
  status: string;
  startTime: string;
  /** Tie-breakers only: two events on the same minute never trade places between renders. */
  name?: string | null;
  id?: string | null;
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
 *   4. Name, then id (2026-12-31). The comparator used to answer 0 for two events on
 *      the same minute, so their order was whatever order the reads returned them in
 *      and could differ between two loads of the same board.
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
  const byName = compareText(a.name, b.name);
  return byName !== 0 ? byName : compareText(a.id, b.id);
}

/** Code-unit order, never the browser's locale, so every device agrees. */
function compareText(a: string | null | undefined, b: string | null | undefined): number {
  const left = String(a ?? '');
  const right = String(b ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

/* ── The board's sections ─────────────────────────────────────────────── */

export interface TournamentLobbyGroup {
  label: string;
  order: number;
}

export const RUNNING_LOBBY_GROUP: TournamentLobbyGroup = { label: 'Running', order: 999 };

/**
 * Seat-first games (Spins, Sit N Gos) sit after today's scheduled events and
 * before tomorrow's (2026-12-31).
 *
 * WHY: a Spin or Sit N Go lobby is a REGISTERING row whose `start_time` is the
 * minute the lobby was opened, often days ago. The board sectioned every row by
 * `start_time`, and a start in the past reads as "Now" (order 0). Measured on the
 * Midway Union board on 2026-12-31 17:18 Chicago: about eighty empty Spin and
 * Sit N Go lobbies stood in "Now", above "Starting Soon", so the scheduled event
 * starting in 12 minutes was some eighty cards down the page. A game with no
 * start clock is not "Now"; it is available whenever a player wants it, so it
 * gets its own section instead of the clock's first one.
 */
export const STARTS_WHEN_FULL_LOBBY_GROUP: TournamentLobbyGroup = {
  label: 'Starts When Full',
  order: 3.5,
};

export interface TournamentLobbyGroupRow extends Pick<
  TournamentLobbyOrderRow,
  keyof TournamentEntryWindowRow | 'status' | 'startTime'
> {
  /** `tournamentStartsWhenFull(row)`: the format has no start clock. */
  startsWhenFull: boolean;
  /** The viewer holds an entry. Their own game stays where the clock puts it. */
  isRegistered?: boolean | null;
}

/**
 * Which section of `/tournaments` a row belongs in. `byClock` is the board's
 * time sectioning (`tournamentLobbyTimeGroup`), passed in so this stays pure.
 * Never reads who the entrants are (CLAUDE.md 10.5) and never drops a row.
 */
export function tournamentLobbyGroup(
  row: TournamentLobbyGroupRow,
  byClock: (startTime: string, now: number) => TournamentLobbyGroup,
  now: number = Date.now()
): TournamentLobbyGroup {
  if (isClosedRunningTournamentRow(row, now)) return RUNNING_LOBBY_GROUP;
  const status = String(row.status || '').toUpperCase();
  const waitingToFill = status === 'REGISTERING' || status === 'ANNOUNCED';
  if (row.startsWhenFull && waitingToFill && row.isRegistered !== true) {
    return STARTS_WHEN_FULL_LOBBY_GROUP;
  }
  return byClock(row.startTime, now);
}

/**
 * Order inside "Starts When Full": cheapest first, then name, then id. The
 * stored `start_time` of these rows is not a start, so it is not an order.
 */
export function compareStartsWhenFullRow(
  a: { buyIn: number; name?: string | null; id?: string | null },
  b: { buyIn: number; name?: string | null; id?: string | null }
): number {
  const pa = Number.isFinite(a.buyIn) ? a.buyIn : Infinity;
  const pb = Number.isFinite(b.buyIn) ? b.buyIn : Infinity;
  if (pa !== pb) return pa < pb ? -1 : 1;
  const byName = compareText(a.name, b.name);
  return byName !== 0 ? byName : compareText(a.id, b.id);
}
