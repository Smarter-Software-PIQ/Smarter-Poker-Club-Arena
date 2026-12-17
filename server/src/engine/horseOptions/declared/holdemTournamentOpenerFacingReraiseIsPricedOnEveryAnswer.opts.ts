export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT OPENER FACING A RE-RAISE, PRICED ON EVERY ANSWER (2026-12-17, lead-21 worker reraise21;
     *  HorseHoldemTournamentOpenerReraise.ts). The successor of holdemTournamentOpenerFacingReraiseIsPriced (graded once:
     *  Evidence NOT MET on determinism only, hand 828881f8 seat 6): the same node, the same measured prices, but every
     *  priced node is answered with the best of fold, call and all in WHATEVER the option-off answer was, a non-all-in
     *  4-bet and an all in deeper than 40bb included (the predecessor kept those, and the option-off answer there varies
     *  by seed). One canonical answer per state; a non-all-in raise is never made. No random draw, no identity. Takes
     *  precedence over the predecessor where both are on. Default OFF: only explicit true turns it on; unset or false
     *  decides exactly as before. */
    holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer?: boolean;
  }
}
