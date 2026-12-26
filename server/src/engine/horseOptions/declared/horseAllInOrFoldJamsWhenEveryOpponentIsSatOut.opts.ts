export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE ALL-IN-OR-FOLD PART OF horseBetsWhenEveryOpponentIsSatOut (2026-12-25, PLO lead-26 worker seat37;
     *  HorseEveryOpponentSatOut.ts). HELD OFF-ONLY under the owner's hold on All-In-Or-Fold. At an All-In-Or-Fold
     *  No Limit Hold'em tournament table, when every opponent still in the hand is a seat the engine is acting for
     *  and the answer is a fold, the answer is the all-in, priced on the measured share of such seats that fold.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    horseAllInOrFoldJamsWhenEveryOpponentIsSatOut?: boolean;
  }
}
