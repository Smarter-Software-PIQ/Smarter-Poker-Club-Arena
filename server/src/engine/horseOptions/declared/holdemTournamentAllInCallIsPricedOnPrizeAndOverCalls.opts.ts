export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT ALL-IN CALL, PRICED ON PRIZE VALUE WITH OVER-CALLERS (2026-12-21, PLO lead-24 worker
     *  shortcalls24; HorseHoldemTournamentAllInCallPrize.ts). A cold preflop answer that puts chips in against an all in
     *  (25 bb effective or less) is judged by the call valued against folding in prize money over the whole field, with the players behind at their
     *  measured rates of over-calling, side pots, cover and the measured cost of waiting; a call worth less than folding
     *  becomes a fold, and so does a re-raise there. It adds no call and no wager, reads no identity and draws nothing. Supersedes the answer of
     *  holdemTournamentAllInCallIsPriced where on. Default OFF: only explicit true turns it on. */
    holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls?: boolean;
  }
}
