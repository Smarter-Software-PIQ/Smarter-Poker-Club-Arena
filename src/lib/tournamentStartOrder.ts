/**
 * ONE ORDER FOR EVERY LIST OF TOURNAMENTS (owner, 2027-01-01 01:17 Chicago):
 *
 *   "And always make sure that the 'recommended' are in order from starting
 *    time, all displays should be starting time, and kept up at the top during
 *    'late register' they should never be in a random order."
 *
 * The default ("Recommended") order of tournaments, on every surface:
 *
 *   1. Events whose late registration is open right now, soonest start first.
 *      They stay on top for as long as late registration is open.
 *   2. Every other event that can still be entered, strictly by start time,
 *      soonest first.
 *   3. Games with no start time (a Spin or a Sit N Go starts when its last seat
 *      is bought): after the scheduled events, cheapest first. Their stored
 *      `start_time` is the minute the lobby row was made, not a start, so it
 *      is never an order (tests/a-seat-first-lobby-is-not-now.law.test.ts).
 *   4. Events nobody can enter any more (running with registration closed,
 *      bagged between days) at the bottom, soonest start first (owner,
 *      2026-11-05: "REGISTRATION CLOSED, 'RUNNING' TOURNAMENTS SHOULD ALWAYS
 *      100% OF THE TIME BE ON THE BOTTOM"). Finished events come after those.
 *
 * Ties are decided by start time, then name, then id, compared by code unit,
 * never by the browser's locale, so two devices and two loads always agree.
 * Nothing here reads a player count, a prize, a buy-in (beyond rule 3) or a
 * star: none of them may move a scheduled event off the clock, and a realtime
 * update to an entry count can never reorder the list.
 *
 * The one thing that stands above this order is the owner's own tier of
 * 2026-10-31 and 2026-12-26: today's locked host pins (Nightly 35K, 100 Chip
 * Mystery Bounty) lead a board, then seat-first favourites. That tier is
 * applied by its callers (`prioritizeTournamentFavorites`,
 * `compareTournamentLobbyRow`); inside it and below it, this order decides. A comparator
 * never answers 0 for two different rows, so the order never depends on the
 * order the rows were fetched in, on the order a realtime message arrived in,
 * or on the sort being stable.
 *
 * An order the player chose themselves (buy-in, players) stays as chosen; its
 * ties end in `compareTournamentTieBreak` for the same reason.
 *
 * Every surface that lists tournaments imports this file:
 * tests/every-tournament-list-is-in-start-order.law.test.ts.
 */
import {
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../utils/tournamentEntryWindow';

import { tournamentStartsWhenFull } from '../utils/tournamentPresentation';

export interface TournamentStartOrderKey {
  /** Late registration is open at this instant. */
  lateRegOpen: boolean;
  /** Under way (or bagged) and nobody can enter. */
  closed?: boolean;
  /** Completed or cancelled. */
  finished?: boolean;
  /** Epoch ms of the booked start; NaN or Infinity when the game has none. */
  startMs: number;
  /** Total price. Orders games with no start time only. */
  price?: number | null;
  name?: string | null;
  id?: string | null;
}

/** Code-unit order, never the browser's locale, so every device agrees. */
export function compareTournamentText(
  a: string | null | undefined,
  b: string | null | undefined
): number {
  const left = String(a ?? '');
  const right = String(b ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

function tier(key: TournamentStartOrderKey): number {
  if (key.finished) return 4;
  if (key.closed) return 3;
  if (key.lateRegOpen) return 0;
  return Number.isFinite(key.startMs) ? 1 : 2;
}

/** Start time, then name, then id. The end of every tournament comparator. */
export function compareTournamentTieBreak(
  a: Pick<TournamentStartOrderKey, 'startMs' | 'name' | 'id'>,
  b: Pick<TournamentStartOrderKey, 'startMs' | 'name' | 'id'>
): number {
  const aHas = Number.isFinite(a.startMs);
  const bHas = Number.isFinite(b.startMs);
  if (aHas !== bHas) return aHas ? -1 : 1;
  if (aHas && a.startMs !== b.startMs) return a.startMs < b.startMs ? -1 : 1;
  return compareTournamentText(a.name, b.name) || compareTournamentText(a.id, b.id);
}

/** The default ("Recommended") order. See the rules at the top of this file. */
export function compareTournamentStartOrder(
  a: TournamentStartOrderKey,
  b: TournamentStartOrderKey
): number {
  const ta = tier(a);
  const tb = tier(b);
  if (ta !== tb) return ta - tb;
  if (ta === 2) {
    const pa = Number.isFinite(Number(a.price)) && a.price != null ? Number(a.price) : Infinity;
    const pb = Number.isFinite(Number(b.price)) && b.price != null ? Number(b.price) : Infinity;
    if (pa !== pb) return pa < pb ? -1 : 1;
  }
  return compareTournamentTieBreak(a, b);
}

/** What a database row needs for its place in the order. */
export interface TournamentStartOrderRow extends TournamentEntryWindowRow {
  id?: string | null;
  name?: string | null;
  start_time?: string | null;
  buy_in_amount?: number | string | null;
  buy_in_fee?: number | string | null;
}

/**
 * The order key of a `tournaments` row, judged at `now`, so an event leaves the
 * top the moment its late registration closes. `startsWhenFull` is the
 * caller's `tournamentStartsWhenFull(row)`: such a row has no start time.
 */
export function tournamentStartOrderKey(
  row: TournamentStartOrderRow,
  now: number,
  startsWhenFull = false
): TournamentStartOrderKey {
  const status = String(row.status ?? '').toUpperCase();
  const finished =
    status === 'COMPLETED' ||
    status === 'CANCELLED' ||
    status === 'CANCELED' ||
    status === 'FAILED';
  const underWay =
    status === 'RUNNING' ||
    status === 'IN_PROGRESS' ||
    status === 'LATE_REG' ||
    status === 'LATE_REGISTRATION';
  const lateRegOpen = underWay && tournamentEntryWindowOpen(row, now);
  const startMs = startsWhenFull && !underWay ? NaN : Date.parse(String(row.start_time ?? ''));
  return {
    lateRegOpen,
    closed: !finished && (status === 'BAGGED' || (underWay && !lateRegOpen)),
    finished,
    startMs,
    price: (Number(row.buy_in_amount) || 0) + (Number(row.buy_in_fee) || 0),
    name: row.name,
    id: row.id,
  };
}

/** Sort rows into the default order, judged at one instant for the whole list. */
export function sortTournamentsByStart<Row extends TournamentStartOrderRow>(
  rows: readonly Row[],
  now: number,
  startsWhenFull: (row: Row) => boolean = () => false
): Row[] {
  const keys = new Map<Row, TournamentStartOrderKey>();
  for (const row of rows) keys.set(row, tournamentStartOrderKey(row, now, startsWhenFull(row)));
  return [...rows].sort((a, b) => compareTournamentStartOrder(keys.get(a)!, keys.get(b)!));
}

/**
 * Finished events for a history list: newest start first, a row with no start
 * last, then name, then id. Never arrival order.
 */
export function sortFinishedTournamentsNewestFirst<Row extends TournamentStartOrderRow>(
  rows: readonly Row[]
): Row[] {
  const startOf = (row: Row) => Date.parse(String(row.start_time ?? ''));
  return [...rows].sort((a, b) => {
    const sa = startOf(a);
    const sb = startOf(b);
    const aHas = Number.isFinite(sa);
    const bHas = Number.isFinite(sb);
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && sa !== sb) return sa > sb ? -1 : 1;
    return compareTournamentText(a.name, b.name) || compareTournamentText(a.id, b.id);
  });
}

/** The fields of a lobby board entry the order reads (LobbyEntry fits). */
export interface TournamentStartOrderEntry {
  id: string;
  name: string;
  /** 'mtt' is scheduled; any other tournament kind starts when full. */
  kind: string;
  status: string;
  /** Epoch ms, Infinity when none. */
  startValue: number;
  buyInValue?: number;
  /** The database row, read only for `tournamentStartsWhenFull`. */
  raw?: unknown;
}

/** The order key of a lobby board entry, whose `status` the board keeps live. */
export function tournamentStartOrderKeyOfEntry(
  entry: TournamentStartOrderEntry
): TournamentStartOrderKey {
  const scheduled = entry.kind === 'mtt' && !tournamentStartsWhenFull(entry.raw);
  return {
    lateRegOpen: entry.status === 'late_reg',
    closed: entry.kind === 'mtt' && entry.status === 'running',
    finished: entry.status === 'completed' || entry.status === 'closed',
    startMs: scheduled ? entry.startValue : NaN,
    price: entry.buyInValue,
    name: entry.name,
    id: entry.id,
  };
}

/** Compare two lobby board entries in the default order. */
export function compareTournamentEntriesByStart(
  a: TournamentStartOrderEntry,
  b: TournamentStartOrderEntry
): number {
  return compareTournamentStartOrder(
    tournamentStartOrderKeyOfEntry(a),
    tournamentStartOrderKeyOfEntry(b)
  );
}

/**
 * Start time alone, for lifting a tier (late registration, starting soon) out
 * of a list that is ALREADY in a deterministic order: with a stable sort, two
 * events on the same minute keep the order that list gave them, so a sort the
 * player chose still decides between them. Never the only comparator of a list.
 */
export function compareTournamentEntriesByStartWithinOrder(
  a: TournamentStartOrderEntry,
  b: TournamentStartOrderEntry
): number {
  const sa = tournamentStartOrderKeyOfEntry(a).startMs;
  const sb = tournamentStartOrderKeyOfEntry(b).startMs;
  const aHas = Number.isFinite(sa);
  const bHas = Number.isFinite(sb);
  if (aHas !== bHas) return aHas ? -1 : 1;
  return aHas && sa !== sb ? (sa < sb ? -1 : 1) : 0;
}

/** Start time, name, id for two lobby board entries: the end of a chosen sort. */
export function compareTournamentEntriesTieBreak(
  a: TournamentStartOrderEntry,
  b: TournamentStartOrderEntry
): number {
  return compareTournamentTieBreak(
    tournamentStartOrderKeyOfEntry(a),
    tournamentStartOrderKeyOfEntry(b)
  );
}
