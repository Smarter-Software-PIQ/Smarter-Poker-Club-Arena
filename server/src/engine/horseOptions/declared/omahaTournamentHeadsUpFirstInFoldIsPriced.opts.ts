export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE HEADS-UP OMAHA SMALL BLIND'S FOLD IS PRICED (2026-12-23, PLO lane worker spins27; HorseHeadsUpFirstInPrice.ts).
     *  Pot-limit Omaha high tournaments, two dealt and two left, not a satellite: a small blind that folds first in at 20 to
     *  60 big blinds effective raises to two big blinds where the measured price of that raise (game and hand, one standard
     *  error down) is above the fold. Under 20 big blinds HorseOmahaTournamentFirstIn stands. No draw, no identity.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    omahaTournamentHeadsUpFirstInFoldIsPriced?: boolean;
  }
}
