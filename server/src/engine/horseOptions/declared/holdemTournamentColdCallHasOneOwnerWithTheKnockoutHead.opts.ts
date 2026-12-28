export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT FIRST CALL OF A FIRST-IN ALL IN HAS ONE PRICED OWNER (2026-12-26, PLO lead-27 worker coldcall30;
     *  successor of holdemTournamentColdCallPricesThePlayersBehind, same price and table: HorseHoldemTournamentColdCallBehind.ts).
     *  The call is priced in chips over everything the players behind can do whoever made it: the first-caller table, or a
     *  bounty-head chart price that would turn the table's fold into the call (holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole
     *  and its predecessors). Where it loses by the predecessor's three conditions the answer is the fold, whatever the
     *  table drew. It adds no call and no wager, reads no identity and draws nothing. Default OFF: only explicit true
     *  turns it on. */
    holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead?: boolean;
  }
}
