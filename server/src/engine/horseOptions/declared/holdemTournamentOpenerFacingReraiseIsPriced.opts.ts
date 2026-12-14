export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT OPENER FACING A RE-RAISE, PRICED (2026-12-13, lead-20 worker reraise20;
     *  HorseHoldemTournamentOpenerReraise.ts). The Horse opened (the first raise) and faces one re-raise, everybody else
     *  folded: fold, call or all in priced on its own two cards against the re-raiser's MEASURED re-raise range (all in or
     *  not, depth, seat group; each player once, a dominated cell refused; his own record where it clears 2 SE), the call
     *  at the MEASURED realisation, the all in at his MEASURED fold to an all-in 4-bet, prize-zone losses weighted by the
     *  exact pairwise bubble factor against him. The best of the three (a function of the state alone) stands against later
     *  rules; never makes or replaces a non-all-in 4-bet; all in only at 40bb effective or less. No random draw. Default OFF: only explicit true
     *  turns it on; unset or false decides exactly as before. */
    holdemTournamentOpenerFacingReraiseIsPriced?: boolean;
  }
}
