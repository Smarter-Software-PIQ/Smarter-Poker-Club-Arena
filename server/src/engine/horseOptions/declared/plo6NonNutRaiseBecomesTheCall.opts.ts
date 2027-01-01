export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** plo6NonNutRaiseBecomesTheCall (default off, read `=== true`; PLO lane bettor3, 2026-12-28): PLO6 cash and
     * tournaments, facing a wager after the flop: a raise that is not the nuts on the turn or river, or that is a draw out
     * of position on the flop or turn, becomes the call (HorsePlo6NonNutRaiseBecomesTheCall.ts). Never a fold. */
    plo6NonNutRaiseBecomesTheCall?: boolean;
  }
}
