export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM RIVER FACING A BET IS PRICED ON PEOPLE'S RECENT RIVER BETS (2026-12-21, PLO lead-24 worker holdemfb24;
     *  HorseHoldemFacingBetPeoplePriorRecent.ts). The live holdemRiverFacingBetPriorIsPeopleMeasured price with
     *  people's cells from a rolling 14-day refit, each person counted once, cells under 5 people or with one person
     *  over 0.30 of their bets refused for their parent. When on it supersedes the live table. Default OFF: only
     *  explicit true turns it on; unset or false decides exactly as before. */
    holdemRiverFacingBetPriorIsRecentPeopleMeasured?: boolean;
  }
}
