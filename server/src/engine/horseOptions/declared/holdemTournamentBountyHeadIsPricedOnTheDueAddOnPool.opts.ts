export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT BOUNTY HEAD IS PRICED ON THE DUE ADD-ON POOL (the successor of #13367; 2026-12-13, lane lead-20
     *  worker bounty3; HorseHoldemTournamentDueAddOnPoolHead.ts, HorseTournamentDueAddOns.ts). In a No Limit Hold'em
     *  tournament with a live bounty (PKO, flat knockout, mystery bounty while its bounty period is active), preflop:
     *  where the Horse covers an all-in player, the all-in call price adds the cash his knockout pays now in chips at
     *  (committed prize pool + the add-ons the seated field is due at the measured rate + bounty money still in play) /
     *  (chips in play + the due add-ons' chips), weighted by the Horse's equity; a re-jam in that pot is read from the
     *  measured re-jam range. The chip-only Nash caller table, the big blind's chart against a small-blind jam and the
     *  open-jam chart keep every call or jam they make; their fold is priced with the head and changes only where
     *  min(chip EV, 0) + head EV > 0. Rides on holdemTournamentAllInCallIsPriced.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool?: boolean;
  }
}
