export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * horseBluffIsPricedNeverRolled (lead-19 nocoin19 2026-12-11, default OFF, read `=== true`): the rolled bluff sites
     * (the flop/turn bluff table, the barrel-plan intent, continuation and give-up, the heads-up and multiway river
     * bluff tables, the c-bet / semi-bluff / pure-bluff ladder) bet exactly when the bet beats the check on each live
     * opponent's measured fold, at the size band's midpoint; with the three determinism options implied
     * (HorseBluffIsPricedNeverRolled.ts).
     */
    horseBluffIsPricedNeverRolled?: boolean;
  }
}
