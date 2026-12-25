export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE PAIRED-BOARD FOLD IS PRICED (2026-12-22, PLO lead-24 worker pairedfold25; HorseOmahaPairedBoardFoldPrice.ts).
     *  PLO4/PLO5/PLO6, cash and tournaments, every street but the PLO6 river: where the paired-board fold is about to
     *  fold a call, raise or all-in, the call is priced first (exact share of holdings that beat the hand, measured
     *  equity of the cell, price, chips behind); priced, the fold stands aside and the call stands (a raise still folds). It never
     *  turns a call into a fold. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    omahaPairedBoardFoldIsPriced?: boolean;
  }
}
