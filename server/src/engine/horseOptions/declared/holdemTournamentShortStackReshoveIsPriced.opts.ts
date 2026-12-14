export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT SHORT-STACK RE-SHOVE OVER A RAISE, PRICED (2026-12-14, lead-20 worker reshove20;
     *  HorseHoldemTournamentShortStackReshove.ts). A Horse that is not in a blind faces one first-in raise that is not all
     *  in (and only callers) at 25bb effective or less: fold, call or all in priced on its own two cards against the
     *  raiser's MEASURED opening range (seat, depth; each player once, a dominated cell refused), the call at the MEASURED
     *  realisation, the all in against the MEASURED fold of every player who can answer a re-shove, prize-zone losses
     *  weighted by the exact pairwise bubble factor against each. The best of the three (a function of the state alone)
     *  stands against later rules; never makes or replaces a non-all-in re-raise; in a bounty event keeps an option-off
     *  all in that covers a live player (the bounty is not priced here). No random draw. Default OFF: only explicit true
     *  turns it on; unset or false decides exactly as before. */
    holdemTournamentShortStackReshoveIsPriced?: boolean;
  }
}
