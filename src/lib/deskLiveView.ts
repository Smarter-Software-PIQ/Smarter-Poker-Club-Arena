/**
 * THE AGENT DESK'S LIVE READING OF ITS OWN PLAYER LIST (2027-01-01)
 *
 * Player Management's tags, roll-up and live keys (src/lib/rosterAttention.ts,
 * src/lib/rosterLiveView.ts), worked out for the desk's rows from the one live
 * answer the desk already watches for its table strips. Nothing here reads,
 * writes or requests: seats and locations come in, maps go out.
 *
 * The desk asks presence only for the rows on screen, so "online" here is the
 * live answer's own word for it: a page report that is current (online now
 * and under five minutes old). A club that hides locations therefore has
 * nobody Browsing on the desk.
 */
import type { LiveSeat, LiveSeatAnswer } from './clubLiveSeats';
import type { MemberLocations } from './memberLocation';
import { attentionFlags, attentionKey } from './rosterAttention';
import type { LiveFilterState } from './rosterLiveView';

export interface DeskLiveRow {
  userId: string;
  /** The Player Wallet figure the desk prints on this row. */
  chipBalance: number;
}

export const deskRowId = (row: { userId: string }): string => row.userId;

const NO_TABLES: readonly LiveSeat[] = [];
const NO_STATES: ReadonlyMap<string, LiveFilterState> = new Map();
const NO_FLAGS: ReadonlyMap<string, string> = new Map();

/** The live state of each listed member who is seated or has a current page. */
export function deskLiveStates(
  rows: readonly DeskLiveRow[],
  seats: LiveSeatAnswer,
  locations: MemberLocations
): ReadonlyMap<string, LiveFilterState> {
  if (seats.size === 0 && locations.size === 0) return NO_STATES;
  const out = new Map<string, LiveFilterState>();
  for (const row of rows) {
    const tables = seats.get(row.userId) ?? NO_TABLES;
    const seated = tables.length > 0;
    const online = seated || locations.get(row.userId)?.online === true;
    if (seated || online) out.set(row.userId, { seated, online, tables });
  }
  return out.size ? out : NO_STATES;
}

/**
 * Each listed member's Needs Attention tags, as the one comparable key the
 * card takes. `showsWallet` says whether the desk prints that row's Player
 * Wallet: a wallet the viewer is not shown is never called empty.
 */
export function deskAttention<T extends DeskLiveRow>(
  rows: readonly T[],
  states: ReadonlyMap<string, LiveFilterState>,
  locations: MemberLocations,
  now: number,
  showsWallet: (row: T) => boolean
): ReadonlyMap<string, string> {
  if (states.size === 0) return NO_FLAGS;
  const out = new Map<string, string>();
  for (const row of rows) {
    const state = states.get(row.userId);
    if (!state) continue;
    const flags = attentionFlags({
      tables: state.tables,
      location: !state.seated && state.online ? locations.get(row.userId) : undefined,
      wallet: row.chipBalance,
      canViewFinancials: showsWallet(row),
      now,
    });
    if (flags.length) out.set(row.userId, attentionKey(flags));
  }
  return out.size ? out : NO_FLAGS;
}
