/**
 * The words a tournament break card uses (Dan 2026-11-07).
 *
 * Two facts the card used to hide:
 *  - while the break waits on the last hand, HOW MANY tables are still
 *    playing (one slow decision reads as "Waiting On 1 Table", not an
 *    unexplained wait);
 *  - that the 03:55 break overlaps the daily engine update and ends when the
 *    update ends, so it runs about ten minutes, not five.
 *
 * Popup copy rules apply (CLAUDE.md 5.7): Title Case, no em dashes.
 */
const tables = (n: number): string => `${n} Table${n === 1 ? '' : 's'}`;

const known = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n > 0;

export interface BreakConsoleTitleOptions {
  isFinalTable?: boolean;
  breakTitle?: string | null;
}

function sanitizeBreakTitle(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u2014\u2013]+/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

export function breakConsoleTitle(
  addOn: boolean,
  extendedForDailyUpdate: boolean,
  options?: BreakConsoleTitleOptions
): string {
  if (addOn) return 'Add-On Break';
  const serverTitle = sanitizeBreakTitle(options?.breakTitle);
  if (serverTitle) return serverTitle;
  if (extendedForDailyUpdate) return 'Extended Break';
  if (options?.isFinalTable) return 'Final Table Break';
  return 'Tournament Break';
}

export function breakWaitingLabel(tablesFinishing: number | null | undefined): string {
  return known(tablesFinishing)
    ? `Waiting On ${tables(tablesFinishing)} To Finish`
    : 'Waiting For Every Table To Finish';
}

export function breakCountdownLabel(extendedForDailyUpdate: boolean): string {
  return extendedForDailyUpdate ? 'Daily Update: Play Resumes In' : 'Play Resumes In';
}

export function breakMiniState(
  countingDown: boolean,
  extendedForDailyUpdate: boolean,
  tablesFinishing: number | null | undefined
): string {
  if (countingDown) return extendedForDailyUpdate ? 'Daily Update' : 'Paused';
  return known(tablesFinishing) ? `${tables(tablesFinishing)} Left` : 'Finishing Hands';
}
