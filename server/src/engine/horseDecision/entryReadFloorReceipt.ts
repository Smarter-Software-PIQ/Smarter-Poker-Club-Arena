/**
 * observerEntryReadsTheFloorRecordWindowed (default OFF; entryReadFloor.ts): the windowed floor read a decision is
 * handed for one seated player, and the per-hand receipt mark. No imports, so HorseMind, the observer read view and
 * HorseLogic can share it without a cycle. Telemetry only: the mark never feeds an action.
 */

/** One seated player's windows from the entry-read floor, as of the decision's own time (BARS-B W3). */
export interface EntryFloorRead {
  /** the newest 100 hands within 24 h: hands, folds, facedAggr (fold-vs-aggression) and vpip */
  hands: number;
  folds: number;
  facedAggr: number;
  vpip: number;
  /** the newest 400 hands within 24 h: the probe tally */
  ctBets: number;
  ctProbes: number;
}

let mark: { read: boolean; differs: boolean; seeding: boolean } | null = null;

/** The read view laid (or, seeding, did not lay) the floor windows over this decision's state. */
export function markEntryFloorRead(seeding: boolean): void {
  mark = { read: !seeding, differs: false, seeding };
}

/** A consumer returned a value different from today's read because of the floor window (per decision). */
export function noteEntryFloorReadDiffers(): void {
  if (mark) mark.differs = true;
}

/** The mark of the decision just made, cleared by the take (HorseLogic, outermost decision only). */
export function takeEntryFloorRead(): { read: boolean; differs: boolean; seeding: boolean } | null {
  const m = mark;
  mark = null;
  return m;
}
