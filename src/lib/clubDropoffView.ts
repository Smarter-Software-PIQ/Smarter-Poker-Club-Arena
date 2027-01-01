/**
 * WHAT THE WHERE SESSIONS END SECTION PRINTS (2027-01-01)
 *
 * Pure rules for src/components/club/ClubDropoffCase.tsx. Nothing here reads
 * or writes.
 */
import { cutFixed } from '../utils/format';
import type { ClubDropoffReport } from './clubDropoffReport';

/** Page history is kept for a day; the reader is asked for that one day. */
export const DROPOFF_DAYS = 1;
/** "18.4%": a share to one decimal. The database answers three decimals
 *  (0.184), so the thousandths are read as a whole number first: 0.306 * 100
 *  is 30.599999999999998 in floating point, and cutting that would print 30.5. */
export const sharePercent = (share: number): string =>
  `${cutFixed(Math.round(share * 1000) / 10, 1)}%`;

/** Something to show: locations are on, and a session ended or a page was seen. */
export const dropoffHasContent = (report: ClubDropoffReport): boolean =>
  report.showLocations && (report.sessions > 0 || report.pages.length > 0);
