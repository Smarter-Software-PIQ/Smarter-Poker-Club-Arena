export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** STYLE EVIDENCE IS THE SAME ON EVERY WORKER (2026-12-18, PLO lead-23 worker styleA23;
     *  horseDecision/styleEvidenceFloor.ts). A decision's style read takes the postflop aggression, river size bucket
     *  and Horse reference rows of the players seated at its table from the worker's style evidence FLOOR (every
     *  completed hand of the floor filed once: own tables, the mirror, the boot reads) as of the decision's own time,
     *  never from the worker's own-table style maps. Same learner, classifier and thresholds. Read in the worker's
     *  observer read view (observerReads.run); HorseLogic reads it only for the per-hand receipts. Default OFF: only
     *  explicit true turns it on; unset or false is exactly as before. */
    styleEvidenceIsTheSameOnEveryWorker?: boolean;
  }
}
