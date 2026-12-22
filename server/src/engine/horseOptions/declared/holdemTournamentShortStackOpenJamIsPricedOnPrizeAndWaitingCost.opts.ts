export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT SHORT-STACK OPEN JAM, PRICED ON PRIZE VALUE AND THE COST OF WAITING (2026-12-21, PLO lead-24
     *  worker shortstack24; HorseHoldemTournamentShortStackOpenJamPrize.ts). Folded to at 15 bb or less (the chip push/fold
     *  table's zone), the jam is read at the prize factor of the players actually behind (each one's pairwise
     *  Malmuth-Harville factor over the whole field, weighted by his chip-Nash call share), the fold charged the chips the
     *  Horse has posted and the forced bets of its next hand; never above the chip answer. No identity, no global draw, no
     *  fitted table. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost?: boolean;
  }
}
