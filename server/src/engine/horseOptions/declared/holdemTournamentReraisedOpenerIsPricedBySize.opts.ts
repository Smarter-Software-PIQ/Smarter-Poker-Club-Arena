export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT RE-RAISED OPENER, PRICED BY THE RE-RAISE SIZE ON THE EXACT LINE (2026-12-18, lead-23 worker
     *  reraise22; HorseHoldemTournamentOpenerReraise.ts, HorseHoldemTournamentReraisedOpener.data.ts). The successor of
     *  holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer (graded once on Dec 17 hands: Evidence NOT MET on scope,
     *  one limp-re-raise priced, and on the realisation bar). Three source fixes: the node is the exact public line
     *  (folds, the Horse's raise, folds, one re-raise, folds); the re-raiser's measured range and fold to an all in are
     *  keyed on the re-raise size, and the call's realisation is fitted on calls with play left; and the option stands
     *  aside (the handed answer untouched, whatever it is) where the engine's own non-all-in 4-bet line is measured to
     *  be worth more than the best priced answer; it never touches aces, kings, queens or ace-king (2026-12-20,
     *  lead-24 worker reraise22b). One answer per state; a non-all-in raise is never made. No random
     *  draw, no identity. Takes precedence over both predecessors where several are on. Default OFF: only explicit true
     *  turns it on; unset or false decides exactly as before. */
    holdemTournamentReraisedOpenerIsPricedBySize?: boolean;
  }
}
