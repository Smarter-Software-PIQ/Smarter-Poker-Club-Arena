export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT BLIND DEFENCE: THE JAM IS PRICED ON MEASURED FOLDS (2026-12-11, PLO lead-19 bd3;
     *  HorseHoldemTournamentBlindDefenceMeasuredJam.ts). The successor of holdemTournamentBlindDefenceIsRobustlyPriced on
     *  the same node (three or more dealt, a blind facing the first, non-all-in raise, nobody else in, <= 25bb). The same
     *  robust rule; and where it turns a fold into a call, the all in is priced once more on the opener's measured fold to
     *  a blind's jam at his position and the price it lays him (each player once, a dominated cell refused): the call
     *  becomes the all in only where that price puts it 0.10bb above the call and every model puts it 0.10bb above
     *  folding. No random draw; a non-all-in raise is never replaced. With holdemTournamentBlindDefenceIsPriced on, that
     *  option owns the node. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds?: boolean;
  }
}
