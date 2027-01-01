import type { LobbyEntry } from './lobbyEntries';
import { featuredNow } from '../../lib/featuredOnItsDay';
import { compareTournamentEntriesByStartWithinOrder } from '../../lib/tournamentStartOrder';

/**
 * TOURNAMENT FAVORITES NEVER JUMP THE CLOCK (Dan 2026-11-05).
 *
 * "WHY WOULD TOURNAMENTS THAT ARE STARTING IN 22 HOURS EVER BE DISPLAYED
 *  BEFORE TOURNAMENTS STARTING IN 22 MINUTES?! FAVORITES THAT START MORE THEN
 *  24 HOURS OUT, SHOULD NOT BE DISPLAYED."
 *
 * Since the star follows the schedule (migration 20261105183133), one star
 * lights every future edition of that schedule. The old favorite tier floated
 * all of them above tonight's board: tomorrow's and the next day's editions sat
 * on top, tonight's events were pushed down, and on the ALL tab the ten-event
 * cap was filled by future editions so tonight's events vanished.
 *
 * The rules, superseding the October 31 favorite tier for scheduled MTTs:
 *   1. A scheduled MTT keeps its place in the board's chosen order (by default
 *      the start clock). A star marks it; it never promotes it. Host pins of
 *      today still float (featuredOnItsDay.ts).
 *   2. A starred MTT that has not started and starts more than 18 hours from
 *      now is not displayed at all (Dan: "FAVORITES ONLY SHOW WHEN THEY ARE
 *      18 HOURS AWAY FROM STARTING, NOT 24").
 *   3. Seat-first formats (Spins, Sit N Gos) have no start clock to jump, so
 *      their favorites keep floating below the host pins.
 */
/** Dan 2026-11-05 (17:07 Chicago): 18 hours, superseding the 24 he first gave. */
export const FAVORITE_DISPLAY_HORIZON_MS = 18 * 60 * 60 * 1000;

/** True when this row is a starred MTT that starts more than 18 hours out. */
export function isFavoriteBeyondHorizon(
  entry: LobbyEntry,
  favoriteIds: ReadonlySet<string>,
  now: number = Date.now()
): boolean {
  if (entry.kind !== 'mtt' || !favoriteIds.has(entry.id) || !entry.startTime) return false;
  if (entry.status === 'running' || entry.status === 'late_reg') return false;
  const start = new Date(entry.startTime).getTime();
  return Number.isFinite(start) && start - now > FAVORITE_DISPLAY_HORIZON_MS;
}

/** Drop starred MTTs beyond the 18 hour horizon; same array when none apply. */
export function withoutFavoritesBeyondHorizon(
  rows: LobbyEntry[],
  favoriteIds: ReadonlySet<string>,
  now: number = Date.now()
): LobbyEntry[] {
  if (favoriteIds.size === 0) return rows;
  const kept = rows.filter((entry) => !isFavoriteBeyondHorizon(entry, favoriteIds, now));
  return kept.length === rows.length ? rows : kept;
}

/** A favorite floats only in a seat-first format; a scheduled MTT never does. */
function floatsAsFavorite(entry: LobbyEntry, favoriteIds: ReadonlySet<string>): boolean {
  return entry.kind !== 'cash' && entry.kind !== 'mtt' && favoriteIds.has(entry.id);
}

/** A tournament currently in late registration (still open for entry). */
export function isLateRegistrationTournament(entry: LobbyEntry): boolean {
  return entry.kind !== 'cash' && entry.status === 'late_reg';
}

/** A tournament in its starting-soon window (imminent start, open for entry). */
export function isStartingSoonTournament(entry: LobbyEntry): boolean {
  return entry.kind !== 'cash' && entry.status === 'starting_soon';
}

/**
 * Stable priority over an already sorted schedule; cash stars never rank rows.
 *
 * A SCHEDULED MTT IS NEVER PINNED ABOVE THE CLOCK (owner 2027-01-01): "always
 * make sure that the 'recommended' are in order from starting time, all
 * displays should be starting time ... they should never be in a random order."
 * This ends the 2026-10-31 pin tier for scheduled events: the Nightly 35K (7 PM)
 * and the 100 Chip Mystery Bounty (9 PM) stood above the 8 AM game all day. The
 * FEATURED chip stays. A featured seat-first game has no start time and still
 * floats.
 *
 * Tier order (Dan 2026-11-05, 2026-12-26, 2027-01-01):
 *   1. Featured games with no start time (`pinned`)
 *   2. Seat-first favorites (`favorites`)
 *   3. Tournaments in late registration (`lateReg`), in start-time order: always
 *      at the top under pins/favorites until late reg closes (when `status`
 *      becomes `'running'` and `runningLast` sinks them to the bottom)
 *   4. Tournaments starting soon (`startingSoon`), in start-time order, never
 *      buried below higher buy-in or later-starting events
 *   5. Remaining rows in their sorted order (`rest`)
 *
 * Both timed tiers sort by start with the shared module
 * (src/lib/tournamentStartOrder.ts, owner 2027-01-01: "they should never be in
 * a random order"). Two events on the same minute keep the order of the list
 * they came from, which the board and the page have already made deterministic
 * (start, name, id), so a sort the player chose still decides between them.
 */
export function prioritizeTournamentFavorites(
  rows: LobbyEntry[],
  favoriteIds: ReadonlySet<string>,
  currentPins?: ReadonlySet<LobbyEntry>
): LobbyEntry[] {
  const pins =
    currentPins ??
    featuredNow(rows, (entry) => ({
      pinned: entry.kind !== 'cash' && entry.featured,
      started: entry.status === 'running' || entry.status === 'late_reg',
      startTime: entry.startTime,
      clubId: (entry.raw as { club_id?: string | null }).club_id,
      name: entry.name,
    }));
  const pinned: LobbyEntry[] = [];
  const favorites: LobbyEntry[] = [];
  const lateReg: LobbyEntry[] = [];
  const startingSoon: LobbyEntry[] = [];
  const rest: LobbyEntry[] = [];
  for (const entry of rows) {
    if (entry.kind !== 'cash' && entry.kind !== 'mtt' && pins.has(entry)) pinned.push(entry);
    else if (floatsAsFavorite(entry, favoriteIds)) favorites.push(entry);
    else if (isLateRegistrationTournament(entry)) lateReg.push(entry);
    else if (isStartingSoonTournament(entry)) startingSoon.push(entry);
    else rest.push(entry);
  }
  if (lateReg.length > 1) lateReg.sort(compareTournamentEntriesByStartWithinOrder);
  if (startingSoon.length > 1) startingSoon.sort(compareTournamentEntriesByStartWithinOrder);
  return pinned.length || favorites.length || lateReg.length || startingSoon.length
    ? pinned.concat(favorites, lateReg, startingSoon, rest)
    : rows;
}

/**
 * The ALL tab's tournaments: the first `cap` in order, plus every featured,
 * late registration and starting soon event beyond it (Dan 2026-12-26). Each
 * keeps its place; a featured event is kept here by name, not by standing
 * first (owner 2027-01-01).
 */
export function withinAllTabCap(rows: LobbyEntry[], cap: number): LobbyEntry[] {
  return rows.filter(
    (entry, index) =>
      index < cap ||
      (entry.kind !== 'cash' && entry.featured) ||
      isLateRegistrationTournament(entry) ||
      isStartingSoonTournament(entry)
  );
}

/** An MTT whose registration has closed: status Running, nobody can enter. */
export function isRegistrationClosedMtt(entry: LobbyEntry): boolean {
  return entry.kind === 'mtt' && entry.status === 'running';
}

/**
 * Dan 2026-11-05: "REGISTRATION CLOSED, 'RUNNING' TOURNAMENTS SHOULD ALWAYS
 * 100% OF THE TIME BE ON THE BOTTOM." Applied after every sort, pin and
 * favorite tier, so nothing can float one back up. Stable; the same array is
 * returned when nothing moves.
 */
export function runningLast(rows: LobbyEntry[]): LobbyEntry[] {
  if (!rows.some(isRegistrationClosedMtt)) return rows;
  const open: LobbyEntry[] = [];
  const closed: LobbyEntry[] = [];
  for (const row of rows) (isRegistrationClosedMtt(row) ? closed : open).push(row);
  if (open.every((row, index) => row === rows[index])) return rows;
  return open.concat(closed);
}
