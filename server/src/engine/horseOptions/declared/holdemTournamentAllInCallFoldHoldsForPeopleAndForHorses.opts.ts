export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT ALL-IN CALL, FOLDED ONLY WHERE THE FOLD HOLDS FOR PEOPLE AND FOR HORSES (2026-12-26, PLO lead-27
     *  worker people27; HorseHoldemTournamentAllInCallBothPopulations.ts). The successor of
     *  holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls at the same node: the call (or the re-raise over an all in) is valued
     *  against folding in prize money twice, on tables measured on Horses alone and on people alone, and becomes a fold only
     *  where both say fold beyond their error. One rule for every opponent, no identity, no draw; it adds no call and no wager.
     *  Default OFF: only explicit true turns it on. */
    holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses?: boolean;
  }
}
