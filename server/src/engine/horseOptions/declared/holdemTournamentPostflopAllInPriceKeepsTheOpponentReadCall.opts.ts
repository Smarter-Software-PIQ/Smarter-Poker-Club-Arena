export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE ALL-IN CALL PRICE KEEPS THE POSTFLOP CALL PRICED ON THE BETTOR'S OWN RECORD (2026-12-28, PLO/NLH lane worker
     *  gate3; HorseLogic.opponentReadPostflopCallStands, HorseStepOrder.ts). No-limit hold'em tournaments, flop, turn and
     *  river, facing an all-in: where the maniac call-down turned a fold into the call on the bettor's own bet-when-
     *  checked-to record and the all-in call price would fold it again, the call stands. Nothing else changes. Default
     *  OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall?: boolean;
  }
}
