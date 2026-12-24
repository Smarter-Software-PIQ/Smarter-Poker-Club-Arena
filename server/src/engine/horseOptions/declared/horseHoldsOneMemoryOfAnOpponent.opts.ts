export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A HORSE HOLDS ONE MEMORY OF AN OPPONENT (2026-12-22, PLO lead-24 worker membug25; horseDecision/
     *  oneOpponentMemory.ts). A Horse read an opponent from a view keyed by the exact number of players dealt, emptied by
     *  a late completion, an idle spell or a boot: on 45% of decisions Dec 20-22 on fewer hands than it had held on him
     *  earlier in the same boot. On: every hand the Horse was dealt into with him, the same on every worker and across a
     *  boot, whatever the table size, format or variant of the card family (measured: the plain sum predicts people best).
     *  Read in the worker's observer read view (observerReads.run) from the live option switch;
     *  HorseLogic reads it only for the per-hand receipts. Default OFF: only explicit true turns it on; unset or false
     *  is exactly as before. */
    horseHoldsOneMemoryOfAnOpponent?: boolean;
  }
}
