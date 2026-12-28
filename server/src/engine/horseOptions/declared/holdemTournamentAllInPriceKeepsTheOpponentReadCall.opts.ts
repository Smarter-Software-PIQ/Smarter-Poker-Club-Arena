export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE ALL-IN CALL PRICE KEEPS THE CALL PRICED ON THE OPPONENT'S OWN READ (2026-12-27, PLO/NLH lane worker gate28;
     *  HorseLogic.opponentReadCallStands, HorseStepOrder.ts). No-limit hold'em tournaments, preflop: where the maniac
     *  call-down turned a fold into the call on the raiser's own measured width and the all-in call price, which
     *  reads nothing about the player, would fold it again, the call stands. Nothing else changes. Default OFF: only
     *  explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentAllInPriceKeepsTheOpponentReadCall?: boolean;
  }
}
