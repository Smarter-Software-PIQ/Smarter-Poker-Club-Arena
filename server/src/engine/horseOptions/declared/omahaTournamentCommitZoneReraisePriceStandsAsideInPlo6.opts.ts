export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaTournamentCommitZoneReraisePriceStandsAsideInPlo6 (default off, read `=== true`; PLO lane plohead28, 2026-12-27): the commit-zone re-raise price of
     * omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced stands aside in PLO6; the zone's bar decides there as before. Does nothing
     * while that option is off. HorseOmahaCommitZoneReraisePrice.ts. */
    omahaTournamentCommitZoneReraisePriceStandsAsideInPlo6?: boolean;
  }
}
