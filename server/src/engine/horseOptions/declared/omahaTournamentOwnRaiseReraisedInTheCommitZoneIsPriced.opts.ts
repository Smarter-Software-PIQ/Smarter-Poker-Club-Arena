export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced (default off, read `=== true`; PLO lane plocommit28, 2026-12-27):
     * PLO4/PLO5/PLO6 tournaments, preflop, inside the commitment zone: the Horse's own raise re-raised heads-up in the
     * pot is answered by the price (HorseOmahaCommitZoneReraisePrice.ts), never by the zone's fixed strength bar. */
    omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced?: boolean;
  }
}
