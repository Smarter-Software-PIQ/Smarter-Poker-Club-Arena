/**
 * THE DECISION'S COPY OF THE JAMMER'S SHOWN RE-JAM RECORD (option
 * holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams, default OFF; rejam38, 2026-12-25).
 *
 * The main thread puts the record of the ONE all-in opponent into the decision request (`shownJams`,
 * services/OpponentHudStore.shownJamsSnapshotField) only while the option is not off and only at the option's own
 * node; the decision worker installs it here for that decision and clears it after. Absent, nothing is installed and
 * the accessor answers null: the option then does nothing. Keyed by the opponent's public user id; the value is the
 * 18 derived counts of ShownJamRecord (no card, no identity flag).
 */
import { validShownJams } from './ShownJamRecord.js';

export type ShownJamsField = Readonly<Record<string, readonly number[]>>;
let installed: ShownJamsField | null = null;

export function installDecisionShownJams(field: unknown): void {
  installed = null;
  if (!field || typeof field !== 'object' || Array.isArray(field)) return;
  const out: Record<string, readonly number[]> = {};
  for (const [user, record] of Object.entries(field as Record<string, unknown>))
    if (validShownJams(record)) out[user] = record;
  if (Object.keys(out).length) installed = out;
}
export function clearDecisionShownJams(): void {
  installed = null;
}
/** The record this decision carries for that opponent; null when it carries none. */
export function decisionShownJamsOf(userId: string | null | undefined): readonly number[] | null {
  if (!installed || typeof userId !== 'string') return null;
  return Object.hasOwn(installed, userId) ? installed[userId]! : null;
}
