/**
 * preflopRaiseReadsTheFloorRecordWindowed (default OFF; readsB2-24, 2026-12-20; bars readsB2-24/BARS-B2.md): the windowed
 * floor pfr read a decision is handed for one seated player, and the per-hand receipt mark. The window comes from
 * observerEntryReadsTheFloorRecordWindowed's entry-read floor (entryReadFloor.ts pfrView): one floor, one seed, one
 * arming. No imports, so HorseMind, the observer read view and HorseLogic can share it without a cycle. Telemetry only:
 * the mark never feeds an action.
 */

/** One seated player's pfr window from the entry-read floor, as of the decision's own time (BARS-B2 R2). */
export interface FloorPfrRead {
  /** the newest 400 floor hands within 24 h: hands dealt in and hands he raised preflop */
  hands: number;
  pfr: number;
}

let mark: { read: boolean; differs: boolean; seeding: boolean } | null = null;

/** The read view laid (or, seeding, did not lay) the pfr windows over this decision's state. */
export function markFloorPfrRead(seeding: boolean): void {
  mark = { read: !seeding, differs: false, seeding };
}

/** The pfr rate returned for a seated player differs from today's because of the floor window (per decision). */
export function noteFloorPfrReadDiffers(): void {
  if (mark) mark.differs = true;
}

/** The mark of the decision just made, cleared by the take (HorseLogic, outermost decision only). */
export function takeFloorPfrRead(): { read: boolean; differs: boolean; seeding: boolean } | null {
  const m = mark;
  mark = null;
  return m;
}
