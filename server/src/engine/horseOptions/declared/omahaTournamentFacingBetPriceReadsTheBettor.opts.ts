export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaTournamentFacingBetPriceReadsTheBettor (default off, read `=== true`; PLO lane bettor28, 2026-12-27):
     * PLO4/PLO5 tournaments, turn and river, heads-up pot, facing a wager over 70% of the pot or an all-in: the
     * facing-bet value rule's value region and non-value share are this bettor's, from his public lifetime record
     * (HorseOmahaTournamentBettorRead.ts). No record of him: the price before, exactly. */
    omahaTournamentFacingBetPriceReadsTheBettor?: boolean;
  }
}
