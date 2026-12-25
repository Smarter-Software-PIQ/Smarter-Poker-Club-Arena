export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT SHORT-STACK OPEN JAM, PRICED ON PRIZE VALUE AND THE COST OF WAITING (2026-12-21, PLO lead-24
     *  workers shortstack24 and shortfix24; HorseHoldemTournamentShortStackOpenJamPrize.ts). The last preflop answer of a
     *  Horse folded to at 20 bb or less, where it is an all in, against the fold in exact prize value over the whole field:
     *  the solved call ranges of the seats really behind, the fold charged measured shares of one orbit and of the next hand's
     *  forced bets. It only turns the shove into a fold (a check where free), whichever rule made it. No identity, no draw.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost?: boolean;
  }
}
