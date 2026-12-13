export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT BOUNTY HEAD IS PRICED ON THE COMMITTED POOL (the successor of #13363; 2026-12-13, lane lead-20 worker nlh-bountycall;
     *  HorseHoldemTournamentCommittedPoolHead.ts). In a No Limit Hold'em tournament with a live bounty (PKO, flat knockout,
     *  mystery bounty while its bounty period is active), preflop: where the Horse covers an all-in player, the all-in
     *  call price adds the cash his knockout pays now (PKO half the head, flat the whole head, mystery the mean unopened
     *  chest) in chips at (committed regular prize pool + bounty money still in play) / chips in play, weighted by the Horse's
     *  equity. The chip-only Nash caller table, the big blind's chart against a small-blind jam and the open-jam chart
     *  keep every call or jam they make; their fold is priced with the head and changes only where
     *  min(chip EV, 0) + head EV > 0. The head only: no range, no read. Rides on holdemTournamentAllInCallIsPriced.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentBountyHeadIsPricedOnTheCommittedPool?: boolean;
  }
}
