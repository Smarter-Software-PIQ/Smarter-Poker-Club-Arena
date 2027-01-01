/**
 * WHAT THE WHERE SESSIONS END SECTION PRINTS (2027-01-01)
 *
 * Pure rules for src/components/club/ClubDropoffCase.tsx. Nothing here reads
 * or writes.
 */
import type { ClubDropoffReport } from './clubDropoffReport';

/** Page history is kept for a day; the reader is asked for that one day. */
export const DROPOFF_DAYS = 1;
/** "18.4%": a share to one decimal, as every rate on the platform prints. */
export const sharePercent = (share: number): string => `${(share * 100).toFixed(1)}%`;

/** Something to show: locations are on, and a session ended or a page was seen. */
export const dropoffHasContent = (report: ClubDropoffReport): boolean =>
  report.showLocations && (report.sessions > 0 || report.pages.length > 0);
