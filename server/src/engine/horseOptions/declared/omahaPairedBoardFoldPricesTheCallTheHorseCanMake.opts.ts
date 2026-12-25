export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE PAIRED-BOARD FOLD PRICES THE CALL THE HORSE CAN MAKE (2026-12-25, PLO lead-26 worker hupair31;
     *  HorsePloPairedBoardFold.pairedBoardCallablePrice). PLO4/PLO5/PLO6, cash and tournaments: the fold's under-15%
     *  line reads the bet faced capped at the Horse's stack over the pot that call can win, not the whole bet faced.
     *  Under the line the fold stands aside and the brain's priced decision stands. It never turns a call into a fold.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    omahaPairedBoardFoldPricesTheCallTheHorseCanMake?: boolean;
  }
}
