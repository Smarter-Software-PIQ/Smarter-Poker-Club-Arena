export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE PREFLOP RAISE READ COMES FROM THE FLOOR RECORD, WINDOWED (2026-12-20, PLO lead-24 worker readsB2-24; bars
     *  readsB2-24/BARS-B2.md). The pfr rate HorseMind.bandFor and isLagBully read of an opponent comes from his recent
     *  FLOOR-WIDE record (the newest 400 hands within 24 h of observerEntryReadsTheFloorRecordWindowed's entry-read floor,
     *  as of the decision's own time) instead of the deciding Horse's own per-worker observer entry, when that window
     *  holds at least 8 hands; the callers' gates and thresholds are unchanged. Measured held-out with the engine's own
     *  learner and the real gates (readsB2-24/m1). Read in the worker's observer read view (observerReads.run) and by
     *  HorseMind; HorseLogic reads it only for the per-hand receipts. Default OFF: only explicit true turns it on; unset
     *  or false is exactly as before. Reuses #13810's floor (one floor, one seed, one arming); independent of its reads. */
    preflopRaiseReadsTheFloorRecordWindowed?: boolean;
  }
}
