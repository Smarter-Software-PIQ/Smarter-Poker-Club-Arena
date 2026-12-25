export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * omahaPeoplePriorTurnAddNeedsHisOwnShownBets (PLO/NLH Strategy lane lead-25 worker plo28 2026-12-24, default OFF,
     * read `=== true`; acts only with omahaFacingBetPriorIsPeopleMeasured on): PLO4/PLO5 cash, heads-up, the TURN, a
     * call that leaves chips behind. The people-measured share turns the fold of the earlier reads into a call only
     * when the bettor's own shown turn bets of this size and line number at least OMAHA_PEOPLE_PRIOR_RECORD_BETS; under
     * that count the fold before the share stands (no record, no turn add). Fold-to-call adds only; it answers before
     * omahaPeoplePriorTurnCallIsPricedOverTwoStreets on the same decision.
     */
    omahaPeoplePriorTurnAddNeedsHisOwnShownBets?: boolean;
  }
}
