/**
 * WHAT THE WHERE SESSIONS END SECTION PRINTS (2027-01-01)
 *
 * Pure rules for src/components/club/ClubDropoffCase.tsx. Nothing here reads
 * or writes.
 */
import { cutFixed } from '../utils/format';
import type { ClubDropoffReport } from './clubDropoffReport';

/** The windows an owner can ask for, and the one the section opens on. */
export const DROPOFF_WINDOWS = [
  { days: 1, label: '24 Hours' },
  { days: 7, label: '7 Days' },
  { days: 30, label: '30 Days' },
] as const;
export const DROPOFF_DAYS = 1;

const DAY_MS = 86_400_000;
const CHICAGO_DAY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

/** "Counted Since Jan 1, 2027", only while the count is younger than the window. */
export function countedSince(report: ClubDropoffReport, now: number = Date.now()): string | null {
  const since = report.since ? Date.parse(report.since) : Number.NaN;
  // The window starts on a whole hour, so up to an hour before is the window itself.
  if (!Number.isFinite(since) || since <= now - report.days * DAY_MS) return null;
  return `Counted Since ${CHICAGO_DAY.format(since)}`;
}

/** "18.4%": a share to one decimal. The database answers three decimals
 *  (0.184), so the thousandths are read as a whole number first: 0.306 * 100
 *  is 30.599999999999998 in floating point, and cutting that would print 30.5. */
export const sharePercent = (share: number): string =>
  `${cutFixed(Math.round(share * 1000) / 10, 1)}%`;

/** Something to show: locations are on, and a session ended or a page was seen. */
export const dropoffHasContent = (report: ClubDropoffReport): boolean =>
  report.showLocations && (report.sessions > 0 || report.pages.length > 0);
