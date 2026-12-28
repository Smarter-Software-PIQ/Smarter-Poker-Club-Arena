export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HEADS-UP, AN OPEN THE HORSE WOULD FOLD TO A SHOVE IS NOT RAISED SMALL (2026-12-27, PLO/NLH lane worker huopen28;
     *  HorseLogic.holdemHeadsUpOpenNotRaisedSmallScope and HorseTournamentUtility firstInSmallRaiseGivesWay). The last
     *  two players of a no-limit hold'em tournament (never a satellite), the Horse first in, the stack in play (the
     *  smaller whole stack of the two) 15 big blinds or less, the standing answer a small raise its own two cards
     *  fold to a shove over at the engine's base all-in price: where the decision's own evaluation values the all-in
     *  at least as high as that raise, the answer is the highest-valued of all-in, limp and fold. It replaces a
     *  small raise only (a fold never becomes an all-in), reads no opponent record and no identity, draws nothing.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall?: boolean;
  }
}
