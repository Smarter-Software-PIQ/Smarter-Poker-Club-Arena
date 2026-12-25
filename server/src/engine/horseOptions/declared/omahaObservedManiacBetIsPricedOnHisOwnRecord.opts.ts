export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * omahaObservedManiacBetIsPricedOnHisOwnRecord (PLO lead-21 worker maniac21 2026-12-17, default OFF, read
     * `=== true`): PLO4/PLO5 cash, turn and river, a Horse heads-up facing the first wager of the street by a bettor
     * his own record shows to be a maniac raiser (the preflop detector's evidence) with at least 40 lifetime hands:
     * the facing-bet price's non-value share is his own (his bet frequencies of this hand's streets beside people's,
     * and his lifetime shown wagers where his 72-hour cell is empty) in place of people's pooled cell. Call or fold,
     * both ways; never a raise (HorseOmahaObservedManiacBet.ts).
     */
    omahaObservedManiacBetIsPricedOnHisOwnRecord?: boolean;
  }
}
