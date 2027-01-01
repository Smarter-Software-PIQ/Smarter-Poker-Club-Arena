export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT ONE-OWNER COLD-CALL PRICE STANDS ASIDE IN BOUNTY EVENTS (2026-12-27, PLO lead-28 worker
     *  item13b28; a scope of holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead, read at HorseLogic.coldCallOneOwnerIsOn).
     *  With both on, the one-owner option is read as off in a bounty event (isPko, isBounty or isMysteryBounty of the
     *  event's public stage): it acts only in events that are not bounty events, where its measured table holds. Alone
     *  it reads nothing and changes nothing. It adds no price, no call and no wager, reads no identity and draws nothing.
     *  Default OFF: only explicit true turns it on. */
    holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents?: boolean;
  }
}
