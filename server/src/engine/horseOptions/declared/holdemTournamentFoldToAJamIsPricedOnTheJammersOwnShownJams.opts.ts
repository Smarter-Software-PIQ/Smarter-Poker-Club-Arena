export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A FOLD TO A JAM IS PRICED ON THE JAMMER'S OWN SHOWN JAMS (2026-12-25, PLO/NLH lane worker rejam38;
     *  HorseHoldemTournamentJammersShownJams.ts). No-limit hold'em tournaments, preflop: the standing answer is a fold,
     *  one opponent is all in and nobody else is in the hand, and he re-jammed over the Horse's open or jammed over its
     *  3-bet. Where the decision carries his own record of SHOWN re-jams (8 or more; the lifetime profile's 18 counts by
     *  role, depth band and tier of the stored jam table), the fold is priced on the stored cell reweighted by his
     *  record (shrunk with 32 pseudo-jams) by the engine's own all-in call price, and becomes the call where that price
     *  says call. It only adds calls; it never raises or folds. No identity: one rule keeps the record for every
     *  player. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams?: boolean;
  }
}
