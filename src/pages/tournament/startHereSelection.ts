import {
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../../utils/tournamentEntryWindow';

/**
 * START HERE: A NEW PLAYER'S FIRST-DAY PATH (2026-12-31).
 *
 * Measured on the Midway Union, December 17 to 31: of 207 real players, 170
 * entered a free tournament and 65 entered a paid one. The tournament lobby had
 * nothing that told a player who had only played Free Buys which small paid
 * event to try next; the cheapest scheduled event of the day sat in clock order
 * among forty others.
 *
 * This module picks, from the rows the lobby has ALREADY loaded, the next Free
 * Buy and the cheapest scheduled paid event a player can still enter. It is a
 * hint and nothing else: it grants no chips and no tickets, it never invents an
 * event, and it never reads who the entrants are (CLAUDE.md 10.5).
 */

export interface StartHereRow extends TournamentEntryWindowRow {
  id: string;
  name: string;
  /** Total price of one entry (prize part plus fee). 0 is free. */
  buyIn: number;
  status: string;
  startTime: string;
  /** Spins and Sit N Gos: no start clock, so never "the next event". */
  startsWhenFull: boolean;
  /** true: entered. false: not entered. null: the read did not answer. */
  isRegistered: boolean | null;
}

export interface StartHerePick<Row extends StartHereRow = StartHereRow> {
  row: Row;
  /** Entry is open in a game already under way (late registration). */
  openNow: boolean;
}

export interface StartHere<Row extends StartHereRow = StartHereRow> {
  free: StartHerePick<Row> | null;
  paid: StartHerePick<Row> | null;
}

/**
 * What the lobby knows about the viewer's paid history.
 *   true  - has entered a paid tournament at least once
 *   false - has never entered one
 *   null  - not known (signed out, still reading, or the read failed)
 * Only `false` shows the strip: a read that did not answer is never treated as
 * "never paid" (CLAUDE.md 10.86 rule 1).
 */
export type PaidEntryHistory = boolean | null;

/** A paid event further out than this is not "next"; a nearer one is preferred. */
export const START_HERE_HORIZON_MS = 24 * 60 * 60 * 1000;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** An entry can be bought right now: not started yet, or late registration is open. */
function candidate<Row extends StartHereRow>(row: Row, now: number): StartHerePick<Row> | null {
  if (row.startsWhenFull) return null;
  if (!Number.isFinite(row.buyIn) || row.buyIn < 0) return null;
  const status = String(row.status || '').toUpperCase();
  const start = Date.parse(row.startTime);
  if (status === 'REGISTERING' || status === 'ANNOUNCED') {
    // A stored start in the past on a row still taking entries is not a time
    // the strip can print as "Starts".
    return Number.isFinite(start) && start > now ? { row, openNow: false } : null;
  }
  return tournamentEntryWindowOpen(row, now) ? { row, openNow: true } : null;
}

function startOf(pick: StartHerePick): number {
  return Date.parse(pick.row.startTime);
}

/** Upcoming first (soonest), then games open now (most recently started), then name, id. */
function compareByClock(a: StartHerePick, b: StartHerePick): number {
  if (a.openNow !== b.openNow) return a.openNow ? 1 : -1;
  const sa = startOf(a);
  const sb = startOf(b);
  if (sa !== sb) return a.openNow ? sb - sa : sa - sb;
  return compareText(a.row.name, b.row.name) || compareText(a.row.id, b.row.id);
}

/**
 * The strip's two events, or null when the strip is not shown.
 *
 * Free: the next Free Buy to start; when none is still to start, one whose late
 * registration is open now.
 * Paid: the cheapest scheduled event that can still be entered, preferring one
 * inside the next 24 hours; ties go to the soonest start, then name, then id.
 */
export function selectStartHere<Row extends StartHereRow>(
  rows: readonly Row[],
  options: { hasPaidEntry: PaidEntryHistory; dismissed: boolean; now?: number }
): StartHere<Row> | null {
  if (options.hasPaidEntry !== false || options.dismissed) return null;
  const now = options.now ?? Date.now();
  // An entry the viewer already holds in a paid event on this board is itself
  // the answer, whatever the history read said a moment earlier.
  if (hasPaidEntryOnBoard(rows)) return null;

  const picks = rows.flatMap((row) => {
    const pick = candidate(row, now);
    return pick ? [pick] : [];
  });

  const free = picks.filter((pick) => pick.row.buyIn === 0).sort(compareByClock)[0] ?? null;

  const priced = picks.filter((pick) => pick.row.buyIn > 0);
  const near = priced.filter(
    (pick) => pick.openNow || startOf(pick) - now <= START_HERE_HORIZON_MS
  );
  const paid =
    (near.length ? near : priced).sort(
      (a, b) => a.row.buyIn - b.row.buyIn || compareByClock(a, b)
    )[0] ?? null;

  return free || paid ? { free, paid } : null;
}

/** True when a loaded row shows the viewer holding an entry in a paid event. */
export function hasPaidEntryOnBoard(rows: readonly StartHereRow[]): boolean {
  return rows.some((row) => row.isRegistered === true && row.buyIn > 0);
}

/** The strip's line under an event's name. `clock` formats a start for the viewer. */
export function startHereLine(
  pick: StartHerePick,
  priceLabel: string,
  clock: (startTime: string) => string
): string {
  const price = pick.row.buyIn === 0 ? 'Free Entry' : `Buy-In ${priceLabel}`;
  const when = pick.openNow ? 'Open Now' : `Starts ${clock(pick.row.startTime)}`;
  return `${price} · ${when}`;
}
