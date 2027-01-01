export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT COLD-CALL PRICE READS THE ANSWERS BEHIND BY THE KIND OF EVENT (2026-12-27, PLO lead-28 workers
     *  item13b28 and item13v2-28; the next version of holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead, read at
     *  HorseLogic.coldCallGivesWay). The same price, conditions and hand-offs; what a player still to act does once the
     *  all in has been called is read from the answer table of the event's kind, a bounty event (isPko, isBounty or
     *  isMysteryBounty of the public stage) or not (HorseHoldemTournamentColdCallBehindByEventKind.data.ts). Where on it
     *  reads whatever the one-owner option, its scope and the predecessor say. It only ever turns a call into the fold,
     *  reads no identity and draws nothing. Default OFF: only explicit true turns it on. */
    holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent?: boolean;
  }
}
