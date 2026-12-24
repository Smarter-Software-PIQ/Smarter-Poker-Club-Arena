export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * omahaPeoplePriorTurnCallIsPricedOverTwoStreets (PLO/NLH Strategy lane lead-25 worker plo28 2026-12-24, default
     * OFF, read `=== true`; acts only with omahaFacingBetPriorIsPeopleMeasured on): PLO4/PLO5 cash, heads-up, the
     * TURN, a call that leaves chips behind. A call the people-measured share ADDS (the reads before that share fold)
     * is kept only where the same share's verdict still calls with the call's realization read river by river from
     * the hand's own exact counts (HorseOmahaRunoutRealization); otherwise the fold before the share stands. Call ->
     * fold only. The river, final calls, calls the reads before the share already make, and multiway pots are untouched.
     */
    omahaPeoplePriorTurnCallIsPricedOverTwoStreets?: boolean;
  }
}
