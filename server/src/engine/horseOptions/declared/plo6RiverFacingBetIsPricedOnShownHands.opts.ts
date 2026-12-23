export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** PLO6 RIVER FACING A BET IS PRICED ON WHAT PLO6 BETTORS SHOW (2026-12-20, PLO lead-24 worker plo6river24;
     *  HorsePlo6RiverShownRange.ts). PLO6 cash river, facing the first wager or a raise of the Horse's own wager,
     *  heads-up or multiway: fold <-> call priced on the measured PLO6 shown-hand composition of the wager cell (each
     *  player counted once, PLO6 only, dominated cells refused), only when |equity - price| >= 2 x the error. Never
     *  makes or removes a raise. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    plo6RiverFacingBetIsPricedOnShownHands?: boolean;
  }
}
