export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * omahaCardImpactRiverBetIsPriced (PLO / Horse strategy lane lead-20 worker cardimpact20 2026-12-13, default OFF,
     * read `=== true`): with omahaCardImpact on, a PLO4/PLO5 cash river bet that is not a value bet is priced by card
     * impact's own EV (fold equity, called, raised) beside the check and the value bets instead of being checked
     * whatever its price (HorseOmahaCardImpact.omahaCardImpactDecision).
     */
    omahaCardImpactRiverBetIsPriced?: boolean;
  }
}
