/**
 * THE CLUB'S DROP-OFF REPORT (2027-01-01)
 *
 * `ca_club_dropoff_report(club, days)` answers, to the club's owner of record
 * only, which pages members were on when a session ended (migration
 * 20270101154819). A session ended on the page the member was last heard on,
 * once nothing was heard for 30 minutes; a long stay on one page is not an
 * end. This file reads that answer and turns it into values;
 * it draws nothing. A database that does not have the function yet answers an
 * empty report, never an error.
 */
import { supabase } from './supabase';

export const CLUB_DROPOFF_REPORT_RPC = 'ca_club_dropoff_report';
export const DROPOFF_DEFAULT_DAYS = 7;

export interface ClubDropoffPage {
  area: string;
  page: string;
  /** Recorded visits to this page in the window. */
  visits: number;
  /** Visits that ended a session. */
  endedHere: number;
  /** endedHere / sessions, 0 to 1, three decimals. */
  share: number;
}

export interface ClubDropoffReport {
  /** False when the club turned locations off, or the caller is signed out. */
  showLocations: boolean;
  /** The window the database used, 1 to 30. */
  days: number;
  /** How far back the database keeps its counts, in hours. */
  historyHours: number;
  /** The first moment counted: the window's start, or the day counting began. */
  since: string | null;
  /** Sessions that ended in the window. */
  sessions: number;
  /** The pages that ended the most sessions first, 25 at most. */
  pages: ClubDropoffPage[];
}

export function emptyClubDropoffReport(days: number = DROPOFF_DEFAULT_DAYS): ClubDropoffReport {
  return { showLocations: true, days, historyHours: 24, since: null, sessions: 0, pages: [] };
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function count(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** One row of `pages`; null for anything that cannot be read. */
export function parseClubDropoffPage(row: unknown): ClubDropoffPage | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  const area = text(r.area);
  const page = text(r.page);
  if (!area || !page) return null;
  const share = Number(r.share);
  return {
    area,
    page,
    visits: count(r.visits),
    endedHere: count(r.ended_here),
    share: Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0,
  };
}

/** The whole answer; anything that is not one reads as an empty report. */
export function parseClubDropoffReport(
  data: unknown,
  askedDays: number = DROPOFF_DEFAULT_DAYS
): ClubDropoffReport {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return emptyClubDropoffReport(askedDays);
  }
  const d = data as Record<string, unknown>;
  const pages: ClubDropoffPage[] = [];
  if (Array.isArray(d.pages)) {
    for (const row of d.pages) {
      const parsed = parseClubDropoffPage(row);
      if (parsed) pages.push(parsed);
    }
  }
  return {
    showLocations: d.show_locations !== false,
    days: count(d.days) || askedDays,
    historyHours: count(d.history_hours) || 24,
    since: text(d.since) || null,
    sessions: count(d.sessions),
    pages,
  };
}

/** PostgREST: no function with that name and those arguments. */
function functionNotFound(error: { code?: string; message?: string }): boolean {
  return (
    error.code === 'PGRST202' || /could not find the function/i.test(String(error.message ?? ''))
  );
}

export async function readClubDropoffReport(
  clubId: string,
  days: number = DROPOFF_DEFAULT_DAYS
): Promise<ClubDropoffReport> {
  const asked = Number.isFinite(days) ? Math.min(30, Math.max(1, Math.floor(days))) : 7;
  if (!clubId) return emptyClubDropoffReport(asked);
  const { data, error } = (await supabase.rpc(CLUB_DROPOFF_REPORT_RPC, {
    p_club_id: clubId,
    p_days: asked,
  })) as { data: unknown; error: { code?: string; message?: string } | null };
  if (error) {
    if (functionNotFound(error)) return emptyClubDropoffReport(asked);
    throw new Error(error.message || 'Could not read the drop-off report.');
  }
  return parseClubDropoffReport(data, asked);
}
