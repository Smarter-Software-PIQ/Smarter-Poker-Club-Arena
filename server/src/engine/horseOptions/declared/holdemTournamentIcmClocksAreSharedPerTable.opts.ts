export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE PRIZE-PRESSURE CLOCKS ARE THE TABLE'S, NOT THE SEAT'S (2026-12-21, PLO lead-24 worker icm24;
     *  IcmModel.withIcmClocksSharedPerTable). In No Limit Hold'em tournament decisions priced by Monte Carlo (more than
     *  10 live), the Phase 7 utility reads one clock population per table field snapshot and the icmRisk premium one
     *  all-player population per field size, instead of one per deciding seat. Same trial rule, same caps, same
     *  60-player bluff limit. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentIcmClocksAreSharedPerTable?: boolean;
  }
}
