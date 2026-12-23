export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE OBSERVER ENTRY READS THE FLOOR RECORD, WINDOWED (2026-12-20, PLO lead-24 worker styleB24;
     *  horseDecision/entryReadFloor.ts). Three opponent reads a decision took from the deciding Horse's own per-worker
     *  observer entry (median 6 hands on the opponent) take each seated player's RECENT FLOOR-WIDE window instead, as of
     *  the decision's own time: the fold-vs-aggression rate and the vpip rate from the newest 100 floor hands within
     *  24 h, the probe tally from the newest 400 within 24 h (windows measured per read family: styleB24/MEASURE.md).
     *  Same estimators and thresholds; every other read unchanged. Read in the worker's observer read view
     *  (observerReads.run) and by HorseMind; HorseLogic reads it only for the per-hand receipts. Default OFF: only
     *  explicit true turns it on; unset or false is exactly as before. Independent of styleEvidenceIsTheSameOnEveryWorker. */
    observerEntryReadsTheFloorRecordWindowed?: boolean;
  }
}
