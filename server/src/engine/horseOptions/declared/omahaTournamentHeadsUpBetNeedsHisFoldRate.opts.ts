export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaTournamentHeadsUpBetNeedsHisFoldRate (default off, read `=== true`; PLO lane bettor28, 2026-12-27):
     * PLO4/PLO5 tournaments, turn and river, nothing to call, one opponent left: a bet that came from a dice roll (the
     * river bluff table, the turn bluff table, the thin bet) is made only if it is worth more than the check at this
     * opponent's fold rate (HorseOmahaHeadsUpBetNeedsHisFoldRate.ts). A rolled bet becomes a check; nothing is added. */
    omahaTournamentHeadsUpBetNeedsHisFoldRate?: boolean;
  }
}
