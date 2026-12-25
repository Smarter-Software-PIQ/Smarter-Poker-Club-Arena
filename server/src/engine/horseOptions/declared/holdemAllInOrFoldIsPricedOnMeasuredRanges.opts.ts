export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** ALL-IN-OR-FOLD, PRICED (2026-12-22, PLO lead-24 worker aof24; HorseAllInOrFoldPrice.ts). The finished answer of a No Limit
     *  Hold'em tournament dealt All-In-Or-Fold: the all-in against the fold at every depth, on the ranges players of these events
     *  really go all in with, players behind and side pots included, lost chips weighted by what a bust costs there. It changes the
     *  answer only where the price also holds against a table where everyone prices, and by more than 0.1 big blinds. Satellites,
     *  bounty events, thin cells and every other table: exactly as before. No identity, no draw.
     *  Default OFF: only explicit true turns it on. */
    holdemAllInOrFoldIsPricedOnMeasuredRanges?: boolean;
  }
}
