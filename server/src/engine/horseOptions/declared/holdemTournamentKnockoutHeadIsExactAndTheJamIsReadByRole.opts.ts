export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT KNOCKOUT HEAD IS EXACT AND THE JAM IS READ BY ROLE (the successor of #13386; 2026-12-18, lane
     *  lead-23 worker bounty4; HorseHoldemTournamentExactHead.ts). In a No Limit Hold'em tournament with a live bounty
     *  (PKO, flat knockout, mystery bounty while its bounty period is active), preflop: where the Horse covers an all-in
     *  player, the all-in call price adds the cash his knockout pays now in chips at (regular pool per final chip +
     *  bounty money in play now / chips in play now); a lone jammer is read from the measured jam range of his role
     *  (first-in / re-jam / over a 3-bet, by depth and players behind) on the fixed class table, no draw, and a fold
     *  becomes a call only where the price holds at that equity less 2 standard errors. The option only adds: a call
     *  or jam the option-off price or chart makes stands. A chip-only chart's fold changes only where
     *  min(chip EV, 0) + head EV > 0. Rides on holdemTournamentAllInCallIsPriced; where it is on its three
     *  predecessors are read as off.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole?: boolean;
  }
}
