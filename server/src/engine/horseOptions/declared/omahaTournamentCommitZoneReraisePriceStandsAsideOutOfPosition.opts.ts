export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaTournamentCommitZoneReraisePriceStandsAsideOutOfPosition (default off, read `=== true`; PLO lane plohead28, 2026-12-27): the commit-zone re-raise price of
     * omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced stands aside out of position; the zone's bar decides there as before. Does nothing
     * while that option is off. HorseOmahaCommitZoneReraisePrice.ts. */
    omahaTournamentCommitZoneReraisePriceStandsAsideOutOfPosition?: boolean;
  }
}
