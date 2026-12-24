export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** NLH CASH (TABLE AND LIGHTNING), THE 5-BET ALL IN IS PRICED BY DEPTH (2026-12-22, cashtwo25;
     *  HorseHoldemCashFiveBetJam.ts, HorseHoldemCashFourBetRanges.json). Heads-up against a 4-bet that is NOT all in,
     *  3 or more dealt in, the 4-bettor's stored PUBLIC record inside the measured players (20+ hands, looseness under
     *  0.42): where the preflop bar says all in, the answer is the best of all in / call / fold in chips, priced on the
     *  measured 4-bet range and its answer to an all in at that depth. Aces and kings are never moved. No random draw, no
     *  identity. Every other node passes through untouched. Default OFF: only explicit true turns it on; unset or
     *  false decides exactly as before. */
    holdemCashFiveBetJamIsPricedByDepth?: boolean;
  }
}
