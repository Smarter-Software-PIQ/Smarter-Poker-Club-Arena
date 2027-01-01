/**
 * A MEMBER'S LOCATION TRAIL (2027-01-01)
 *
 * `ca_member_location_trail(club, member)` answers the pages one member
 * visited in the last 24 hours, newest first, 50 rows at most, to a viewer
 * the live roster would show that member's location to (migration
 * 20270101040442). This file reads that answer and turns it into values; it
 * draws nothing. A database that does not have the function yet answers an
 * empty trail, never an error.
 */
import { titleCase } from '../utils/titleCase';
import { supabase } from './supabase';

export const MEMBER_LOCATION_TRAIL_RPC = 'ca_member_location_trail';

export interface MemberLocationTrailRow {
  area: string;
  page: string;
  /** The kind of thing inside the page, when the client said one. */
  detail: string | null;
  tableId: string | null;
  /** The table's name as the database named it. */
  tableName: string | null;
  /** When the member arrived (ms epoch). */
  at: number;
  /** Seconds until the member's next recorded page; null on the newest row. */
  seconds: number | null;
}

export interface MemberLocationTrail {
  /** False when the club turned locations off, or the caller is signed out. */
  showLocations: boolean;
  /** Newest first. */
  rows: MemberLocationTrailRow[];
}

export const NO_MEMBER_LOCATION_TRAIL: MemberLocationTrail = Object.freeze({
  showLocations: true,
  rows: [],
});

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** One row of `rows`; null for anything that cannot be read. */
export function parseMemberLocationTrailRow(row: unknown): MemberLocationTrailRow | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  const area = text(r.area);
  const page = text(r.page);
  const at = typeof r.at === 'string' ? Date.parse(r.at) : Number.NaN;
  if (!area || !page || !Number.isFinite(at)) return null;
  const tableId = text(r.table_id) || null;
  const rawName = text(r.table_name);
  const seconds = r.seconds === null || r.seconds === undefined ? Number.NaN : Number(r.seconds);
  return {
    area,
    page,
    detail: text(r.detail) || null,
    tableId,
    tableName: tableId && rawName ? titleCase(rawName) : null,
    at,
    seconds: Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null,
  };
}

/** The whole answer; anything that is not one reads as an empty trail. */
export function parseMemberLocationTrail(data: unknown): MemberLocationTrail {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return NO_MEMBER_LOCATION_TRAIL;
  const d = data as Record<string, unknown>;
  const rows: MemberLocationTrailRow[] = [];
  if (Array.isArray(d.rows)) {
    for (const row of d.rows) {
      const parsed = parseMemberLocationTrailRow(row);
      if (parsed) rows.push(parsed);
    }
  }
  return { showLocations: d.show_locations !== false, rows };
}

/** PostgREST: no function with that name and those arguments. */
function functionNotFound(error: { code?: string; message?: string }): boolean {
  return (
    error.code === 'PGRST202' || /could not find the function/i.test(String(error.message ?? ''))
  );
}

export async function readMemberLocationTrail(
  clubId: string,
  userId: string
): Promise<MemberLocationTrail> {
  if (!clubId || !userId) return NO_MEMBER_LOCATION_TRAIL;
  const { data, error } = (await supabase.rpc(MEMBER_LOCATION_TRAIL_RPC, {
    p_club_id: clubId,
    p_user_id: userId,
  })) as { data: unknown; error: { code?: string; message?: string } | null };
  if (error) {
    if (functionNotFound(error)) return NO_MEMBER_LOCATION_TRAIL;
    throw new Error(error.message || 'Could not read the location trail.');
  }
  return parseMemberLocationTrail(data);
}
