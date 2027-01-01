/**
 * WHAT A PLAYER MANAGEMENT CARD SAYS ABOUT RIGHT NOW (2026-12-31)
 *
 * Pure readings of the one live answer (src/lib/clubLiveSeats.ts) for the
 * card, the filter keys and the session sort: a cash seat's result in big
 * blinds, the roll-up of a member on several cash tables, the line a location
 * strip prints, and which loaded members a filter key keeps. Nothing here
 * reads or writes; an unknown figure stays unknown and is never a zero.
 */
import type { LiveSeat } from './clubLiveSeats';
import type { MemberLocation } from './memberLocation';
import { needsAttention } from './rosterAttention';

/** The middle dot the location strip has always joined its parts with. */
const DOT = ' \u00b7 ';

/** A report this many seconds without input reads Idle. */
export const IDLE_AFTER_SECONDS = 180;
/** The page a client reports while it watches a table. */
export const WATCHING_PAGE = 'Watching A Table';

const cents = (value: number): number => Math.round(value * 100) / 100;

export const isCashSeat = (seat: LiveSeat): boolean => !seat.tournament_id && !seat.is_tournament;

/** Stack minus everything bought in; undefined unless both are known. */
export function sessionNet(seat: LiveSeat): number | undefined {
  if (seat.stack === undefined || seat.buyIn === undefined) return undefined;
  return cents(seat.stack - seat.buyIn);
}

/** The session result in big blinds, to one decimal. */
export function bigBlindResult(seat: LiveSeat): number | undefined {
  const net = sessionNet(seat);
  const blind = seat.bigBlind;
  if (net === undefined || blind === undefined || !Number.isFinite(blind) || blind <= 0)
    return undefined;
  return Math.round((net / blind) * 10) / 10;
}

/** "+34.5 BB", "-136.8 BB", "0.0 BB"; "-" when it is not known. */
export function bigBlindResultText(value: number | undefined): string {
  if (value === undefined) return '-';
  const figure = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return `${value > 0 ? '+' : value < 0 ? '-' : ''}${figure} BB`;
}

export type ResultTone = 'up' | 'down' | undefined;
export const resultTone = (value: number | undefined): ResultTone =>
  value === undefined || value === 0 ? undefined : value > 0 ? 'up' : 'down';

export interface CashRollup {
  tables: number;
  stack: number;
  inFor: number;
  result: number;
}

/**
 * One line for a member on two or more cash tables. Null unless EVERY cash
 * table carries both figures: a total that left a table out would be wrong.
 */
export function cashRollup(tables: readonly LiveSeat[]): CashRollup | null {
  const cash = tables.filter(isCashSeat);
  if (cash.length < 2) return null;
  if (!cash.every((seat) => seat.stack !== undefined && seat.buyIn !== undefined)) return null;
  const stack = cents(cash.reduce((sum, seat) => sum + (seat.stack as number), 0));
  const inFor = cents(cash.reduce((sum, seat) => sum + (seat.buyIn as number), 0));
  return { tables: cash.length, stack, inFor, result: cents(stack - inFor) };
}

/** A watcher of a table the database named. */
export function watchedTable(location: MemberLocation | undefined): string | null {
  if (!location || location.page !== WATCHING_PAGE) return null;
  return location.tableId && location.tableName ? location.tableName : null;
}

/**
 * The strip's line: "Watching PLO Madness 0.50/1" for a named table, else
 * area, page and the detail when the client said one.
 */
export function locationLine(location: MemberLocation): string {
  const table = watchedTable(location);
  if (table) return `Watching ${table}`;
  return [location.area, location.page, location.detail].filter(Boolean).join(DOT);
}

export const isIdle = (location: MemberLocation): boolean =>
  location.idleSeconds >= IDLE_AFTER_SECONDS;

/** "Idle 4m", "Idle 1h 05m". */
export function idleLabel(idleSeconds: number): string {
  const minutes = Math.max(0, Math.floor(idleSeconds / 60));
  if (minutes < 60) return `Idle ${minutes}m`;
  return `Idle ${Math.floor(minutes / 60).toLocaleString('en-US')}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** What the strip prints for an online member whose client has never said a page. */
export const PAGE_NOT_REPORTED = 'Page Not Reported Yet';

/**
 * Online, off a table, and no page on record (2027-01-01): a tab left open
 * from before page reporting shipped still heartbeats but never says where
 * it is. In a club that shows locations the card says so, instead of a bare
 * "Online" that read as broken. Never for a club that hides locations, a
 * seated member, an offline member or a member with any report on record.
 *
 * And only for a viewer whose live answer lists the whole club
 * (`wholeClub`, see readsWholeClubLocations): anyone else is listed only
 * their own downline's locations, so for them "no location" can also mean
 * "not yours to see", and the card must not call that unreported.
 */
export function pageNotReported(member: {
  locationsShown: boolean;
  wholeClub: boolean;
  seated: boolean;
  online: boolean;
  location: MemberLocation | undefined;
}): boolean {
  return (
    member.locationsShown && member.wholeClub && !member.seated && member.online && !member.location
  );
}

/**
 * The one viewer `ca_club_roster_live` lists every member's location to: the
 * club's owner. Every other role is listed their own downline only.
 */
export const readsWholeClubLocations = (viewerRole: string | null | undefined): boolean =>
  viewerRole === 'owner';

/**
 * "Seen 5 Mins Ago" and, when one is stored, the offline member's last page
 * ("Cashier"). The caller passes a location only for a card that reads Offline.
 */
export function seenParts(seen: string, location: MemberLocation | undefined): string[] {
  if (!seen) return [];
  return location ? [seen, location.page] : [seen];
}

/** The same as one line: "Seen 5 Mins Ago \u00b7 Cashier". */
export function seenWithLastLocation(seen: string, location: MemberLocation | undefined): string {
  return seenParts(seen, location).join(DOT);
}

/* ── The filter keys ─────────────────────────────────────────────────── */

export type LiveFilter = 'cash' | 'tournaments' | 'browsing' | 'attention';

export const LIVE_FILTERS: readonly LiveFilter[] = ['cash', 'tournaments', 'browsing', 'attention'];

export const LIVE_FILTER_LABEL: Record<LiveFilter, string> = {
  cash: 'At Cash',
  tournaments: 'In Tournaments',
  browsing: 'Browsing',
  attention: 'Needs Attention',
};

/** What the keys read of one member: the hook's LiveState plus its tags. */
export interface LiveFilterState {
  seated: boolean;
  online: boolean;
  tables: readonly LiveSeat[];
}

export function matchesLiveFilter(
  filter: LiveFilter,
  state: LiveFilterState | undefined,
  flagged: boolean
): boolean {
  if (filter === 'attention') return flagged;
  if (!state) return false;
  if (filter === 'cash') return state.tables.some(isCashSeat);
  if (filter === 'tournaments') return state.tables.some((seat) => !isCashSeat(seat));
  return !state.seated && state.online;
}

const byUserId = (row: { user_id: string }): string => row.user_id;

/** The keys' counts over any list of rows, given how a row names its member. */
export function liveFilterCountsBy<T>(
  rows: readonly T[],
  idOf: (row: T) => string,
  states: ReadonlyMap<string, LiveFilterState>,
  attention: ReadonlyMap<string, string>
): Record<LiveFilter, number> {
  const counts: Record<LiveFilter, number> = { cash: 0, tournaments: 0, browsing: 0, attention: 0 };
  for (const row of rows) {
    const id = idOf(row);
    const state = states.get(id);
    const flagged = needsAttention(attention.get(id));
    for (const filter of LIVE_FILTERS)
      if (matchesLiveFilter(filter, state, flagged)) counts[filter] += 1;
  }
  return counts;
}

/** The rows a key keeps; the same array back when no key is pressed. */
export function filterByLiveBy<T>(
  rows: readonly T[],
  idOf: (row: T) => string,
  filter: LiveFilter | null,
  states: ReadonlyMap<string, LiveFilterState>,
  attention: ReadonlyMap<string, string>
): readonly T[] {
  if (!filter) return rows;
  return rows.filter((row) => {
    const id = idOf(row);
    return matchesLiveFilter(filter, states.get(id), needsAttention(attention.get(id)));
  });
}

export function liveFilterCounts<T extends { user_id: string }>(
  rows: readonly T[],
  states: ReadonlyMap<string, LiveFilterState>,
  attention: ReadonlyMap<string, string>
): Record<LiveFilter, number> {
  return liveFilterCountsBy(rows, byUserId, states, attention);
}

export function filterByLive<T extends { user_id: string }>(
  rows: readonly T[],
  filter: LiveFilter | null,
  states: ReadonlyMap<string, LiveFilterState>,
  attention: ReadonlyMap<string, string>
): readonly T[] {
  return filterByLiveBy(rows, byUserId, filter, states, attention);
}

/* ── The session sort ────────────────────────────────────────────────── */

export type SessionSort = 'loss' | 'win';

export const SESSION_SORT_LABEL: Record<SessionSort, string> = {
  loss: 'Biggest Loss',
  win: 'Biggest Win',
};

/** A member's open cash result: the sum over the cash seats that carry one. */
export function memberSessionResult(tables: readonly LiveSeat[]): number | undefined {
  let total: number | undefined;
  for (const seat of tables) {
    if (!isCashSeat(seat)) continue;
    const net = sessionNet(seat);
    if (net !== undefined) total = cents((total ?? 0) + net);
  }
  return total;
}

/**
 * Seated cash players with a known result first (deepest loss first, or
 * biggest win first); everyone else after them in the order they came in.
 */
export function orderBySessionResult<T extends { user_id: string }>(
  rows: readonly T[],
  states: ReadonlyMap<string, LiveFilterState>,
  sort: SessionSort
): T[] {
  const keyed = rows.map((row, index) => ({
    row,
    index,
    result: memberSessionResult(states.get(row.user_id)?.tables ?? []),
  }));
  keyed.sort((a, b) => {
    if (a.result === undefined || b.result === undefined) {
      if (a.result === b.result) return a.index - b.index;
      return a.result === undefined ? 1 : -1;
    }
    const byResult = sort === 'loss' ? a.result - b.result : b.result - a.result;
    return byResult || a.index - b.index;
  });
  return keyed.map((entry) => entry.row);
}
