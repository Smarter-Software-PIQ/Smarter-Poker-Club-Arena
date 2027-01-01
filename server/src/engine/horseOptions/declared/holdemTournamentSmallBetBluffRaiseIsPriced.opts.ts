export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE PRICED BLUFF RAISE OF A SMALL FIRST BET, IN POSITION (2026-12-28, PLO/NLH lane worker blockraise28;
     *  HorseLogic.holdemSmallBetBluffRaise, HorseHoldemSmallBetBluffRaise.ts). No-limit hold'em tournaments; a live pay jump weighs the chips at risk, bounty events stand aside.
     *  Heads-up, flop and turn: a fold or a call of a first bet of .10 to .35 pot becomes a raise only where
     *  that prices above both on a board that favors the Horse. Default OFF: only explicit true turns it on;
     *  unset or false decides exactly as before. */
    holdemTournamentSmallBetBluffRaiseIsPriced?: boolean;
  }
}
