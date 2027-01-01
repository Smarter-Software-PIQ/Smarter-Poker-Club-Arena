export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** NLH TOURNAMENTS, A COVERING SHOVE OVER A 3-BET IS AN ALL-IN (2026-12-26, lane lead-27 worker cm-3334).
     *  Preflop, a hand below QQ+/AK, at most 40 bb effective: a raise that puts every live opponent all in is not a
     *  4-bet that could fold, so rule 4a does not make it a flat call. It stands where the Horse had already entered
     *  the pot by choice; where he had not, he folds. The commit door reads the decision's own receipt. No identity,
     *  no random draw. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentCoveringShoveIsAnAllIn?: boolean;
  }
}
