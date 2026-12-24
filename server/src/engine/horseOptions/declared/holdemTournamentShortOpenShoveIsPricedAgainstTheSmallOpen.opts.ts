export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT SHORT STACK, FIRST IN: THE SHOVE AGAINST THE SMALL OPEN (2026-12-22, PLO lead-24 worker firstin24;
     *  HorseHoldemFirstInShortStackPrice.ts). A Horse covering everyone behind (cutoff, button, small blind) that would shove
     *  into 10 to 20 bb compares it with a 2.2 bb open, both priced from really played hands, and opens where that is worth more
     *  beyond the error of the two prices. It never adds a shove, never folds. No identity, no draw.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen?: boolean;
  }
}
