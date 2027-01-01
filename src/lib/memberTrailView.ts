/**
 * WHAT THE ACTIVITY TRAIL DIALOG PRINTS (2027-01-01)
 *
 * Pure wording for src/components/club/MemberTrailDialog.tsx: its three
 * states, a row's arrival time, how long the member stayed and the row's
 * line in the location strip's own words. Nothing here reads or writes.
 */
import type { MemberLocationTrailRow } from './memberLocationTrail';
import { locationLine } from './rosterLiveView';

export const TRAIL_EMPTY = 'No Pages Recorded In The Last 24 Hours';
export const TRAIL_FAILED = 'The Trail Could Not Be Loaded';
export const TRAIL_HIDDEN = 'This Club Does Not Show Where Members Are';

/** "4m", "1h 05m"; under a minute reads "Under 1m". */
export function stayLabel(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return 'Under 1m';
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60).toLocaleString('en-US')}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** "3:42 PM", or "Yesterday 11:02 PM" for a row from before today. */
export function arrivedLabel(at: number, now: number): string {
  const time = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return new Date(at).toDateString() === new Date(now).toDateString() ? time : `Yesterday ${time}`;
}

/** The row's line, in the location strip's own words. */
export function trailLine(row: MemberLocationTrailRow): string {
  return locationLine({
    label: '',
    area: row.area,
    page: row.page,
    detail: row.detail,
    tableId: row.tableId,
    tableName: row.tableName,
    idleSeconds: 0,
    online: false,
    seenAt: row.at,
  });
}
