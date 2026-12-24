export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT FIRST CALL OF A FIRST-IN ALL IN, PRICED WITH THE PLAYERS BEHIND (2026-12-22, PLO lead-24 worker
     *  coldcall24; HorseHoldemTournamentColdCallBehind.ts). Where the first-caller table answers call and somebody behind can
     *  still act, the call is priced in chips over everything they can do (over-calls and moves over the all in at their
     *  measured rates, side pots, heads) and becomes the fold where it is worth less than folding by more than one standard
     *  error, and still is with those answers a quarter rarer. It adds no call and no wager, reads no identity and draws
     *  nothing. Default OFF: only explicit true turns it on. */
    holdemTournamentColdCallPricesThePlayersBehind?: boolean;
  }
}
