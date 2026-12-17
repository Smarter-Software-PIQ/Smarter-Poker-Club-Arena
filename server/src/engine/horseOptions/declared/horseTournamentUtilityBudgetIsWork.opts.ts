export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE TOURNAMENT UTILITY ARBITER STOPS ON WORK, NOT THE CLOCK (2026-12-17, PLO lead-21 worker determ21;
     *  HorseTournamentUtilityWorkBudget.ts). The Phase 13 joint arbiter and Phase 7's joint-sample pricing stop after a
     *  measured count of evaluation units instead of 4 ms of wall clock, so a node's answer never depends on machine
     *  load; a 4 s wall-clock safety stop remains as a last resort (counter, reference answer). Default OFF: only
     *  explicit true turns it on; unset or false decides exactly as before. */
    horseTournamentUtilityBudgetIsWork?: boolean;
  }
}
