export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaTournamentCommitZoneReraisePriceStandsAsideInPlo5 (default off, read `=== true`; PLO lane plohead28, 2026-12-27): the commit-zone re-raise price of
     * omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced stands aside in PLO5; the zone's bar decides there as before. Does nothing
     * while that option is off. HorseOmahaCommitZoneReraisePrice.ts. */
    omahaTournamentCommitZoneReraisePriceStandsAsideInPlo5?: boolean;
  }
}
