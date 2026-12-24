export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT SHORT STACK, FIRST IN: THE FOLD AGAINST THE SMALL OPEN (2026-12-22, PLO lead-24 worker firstin24;
     *  HorseHoldemFirstInShortStackPrice.ts). A first-in fold at 10 to 25 bb effective is compared with a 2.2 bb open priced
     *  from really played opens of the same class, seat, depth and cover, and opens where that is worth more beyond the error
     *  of the price. It never shoves, never folds an open. No identity, no draw.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen?: boolean;
  }
}
