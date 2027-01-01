/**
 * WHERE A MEMBER IS, AS ONE VALUE (2026-12-31)
 *
 * The combined reader `ca_club_roster_live` answers a row per member the
 * viewer may see: the area and page their own client last said, the kind of
 * thing inside the page, the table (named by the database, never by a
 * client), how long they have been idle, whether that report is current, and
 * when it was said. This file only turns those rows into values; it reads
 * nothing. `label` is the line the card has printed since the first version
 * ("World Hub · Trivia").
 */
import { withStakes } from '../utils/tableEyebrow';
import { titleCase } from '../utils/titleCase';

export interface MemberLocation {
  /** "World Hub · Trivia": area and page, the card's existing line. */
  label: string;
  area: string;
  page: string;
  /** The kind of thing inside the page ("1v1 Match"), when the client said one. */
  detail: string | null;
  tableId: string | null;
  /** The table's name with its stakes, as the database named it. */
  tableName: string | null;
  /** Seconds with no input; 0 while active. */
  idleSeconds: number;
  /** Online now AND this report is under five minutes old. */
  online: boolean;
  /** When this was said (ms epoch), or null when the row carried no time. */
  seenAt: number | null;
}

export type MemberLocations = ReadonlyMap<string, MemberLocation>;

export const NO_MEMBER_LOCATIONS: MemberLocations = new Map();

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** One row of `locations`; null for anything that cannot be read. */
export function parseMemberLocation(row: unknown): [string, MemberLocation] | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  const userId = text(r.user_id);
  const area = text(r.area);
  const page = text(r.page);
  if (!userId || !area || !page) return null;
  const tableId = text(r.table_id) || null;
  const rawName = text(r.table_name);
  const tableName =
    tableId && rawName ? withStakes(titleCase(rawName), text(r.table_stakes)) : null;
  const idle = Number(r.idle_seconds);
  const seen = typeof r.seen_at === 'string' ? Date.parse(r.seen_at) : Number.NaN;
  return [
    userId,
    {
      label: `${area} \u00b7 ${page}`,
      area,
      page,
      detail: text(r.detail) || null,
      tableId,
      tableName,
      idleSeconds: Number.isFinite(idle) && idle > 0 ? Math.floor(idle) : 0,
      // The older door lists only members who are online with a fresh report.
      online: r.online === undefined ? true : r.online === true,
      seenAt: Number.isFinite(seen) ? seen : null,
    },
  ];
}

export function parseMemberLocations(rows: unknown): Map<string, MemberLocation> {
  const out = new Map<string, MemberLocation>();
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    const parsed = parseMemberLocation(row);
    if (parsed) out.set(parsed[0], parsed[1]);
  }
  return out;
}

function sameLocation(a: MemberLocation, b: MemberLocation): boolean {
  return (
    a.label === b.label &&
    a.detail === b.detail &&
    a.tableId === b.tableId &&
    a.tableName === b.tableName &&
    a.idleSeconds === b.idleSeconds &&
    a.online === b.online &&
    a.seenAt === b.seenAt
  );
}

/** True when two answers say the same thing about the same members. */
export function sameMemberLocations(a: MemberLocations, b: MemberLocations): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, value] of a) {
    const other = b.get(id);
    if (!other || !sameLocation(value, other)) return false;
  }
  return true;
}

/** The line the card prints today: only for a report that is current. */
export function currentLocationLabel(location: MemberLocation | undefined): string | undefined {
  return location && location.online ? location.label : undefined;
}
