export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT SHORT-STACK RE-SHOVE, PRICED ON EVERY ANSWER (2026-12-17, lead-21 worker reshove21;
     *  HorseHoldemTournamentShortStackReshove.ts). The successor of holdemTournamentShortStackReshoveIsPriced: the same
     *  node (a Horse not in a blind facing one non-all-in first-in raise plus only callers at 25bb effective or less) and
     *  the same measured prices, but every priced node is answered with the best of fold, call and all in WHATEVER the
     *  option-off answer was (the predecessor kept a handed non-all-in re-raise, a handed covering all in at a bounty
     *  event and a handed answer whose price is not offered, and the option-off answer varies by seed). One canonical
     *  answer per state; a non-all-in raise is never made; never an open shove. In a bounty event where the Horse covers a
     *  live player, or a bounty price option is on, the node is not priced and every answer passes through untouched.
     *  No random draw, no identity. Takes precedence over the predecessor where both are on. Default OFF: only explicit
     *  true turns it on; unset or false decides exactly as before. */
    holdemTournamentShortStackReshoveIsPricedOnEveryAnswer?: boolean;
  }
}
