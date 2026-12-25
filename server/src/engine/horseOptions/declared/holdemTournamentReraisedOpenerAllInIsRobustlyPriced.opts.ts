export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT RE-RAISED OPENER, THE ALL IN PRICED AT THE WORSE OF TWO ANSWERS (2026-12-22, worker reraise25;
     *  HorseHoldemTournamentReraisedOpenerAllIn.ts). The narrower successor of
     *  holdemTournamentReraisedOpenerIsPricedByHandClass: one move, the all-in 4-bet at 40bb or less, made only where it beats
     *  folding and calling both when the re-raiser answers as Horses do and when he answers as people do (they folded 10 of
     *  172). Flat calls and folds are otherwise left alone; aces, kings, queens and ace-king are never touched. No random
     *  draw, no identity. Takes precedence over the four older options of the family. Default OFF: only explicit true turns
     *  it on; unset or false decides exactly as before. */
    holdemTournamentReraisedOpenerAllInIsRobustlyPriced?: boolean;
  }
}
