export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine (default off, read `=== true`; PLO lane bettor28,
     * 2026-12-27): PLO4/PLO5 tournaments, after the flop, first to act: the out-of-position check rules keep holding
     * at 14 big blinds or less where the stack behind is more than half the pot (HorseOmahaTournamentScope.ts,
     * omahaOutOfPositionCheckCashOnlyExcludes). A bet becomes a check; nothing is added. */
    omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine?: boolean;
  }
}
