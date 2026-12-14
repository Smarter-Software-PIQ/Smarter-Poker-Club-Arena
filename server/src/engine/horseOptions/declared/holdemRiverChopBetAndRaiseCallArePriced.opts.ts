export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM RIVER: A CHOP-ONLY BET AND A CALL OF A RAISE ARE PRICED (2026-12-13, PLO lead-20 riverraise2;
     *  HorseHoldemRiverChopAndRaise.ts). NLH cash (table and Lightning), one board, the river, one live opponent.
     *  Betting a hand that beats no holding he can have (a hand that plays the board): never a value bet; a bluff only
     *  when his measured fold pays for it with chops counted as chops and the cost of being raised off the chop
     *  included; otherwise a check. Facing a raise: a call or a fold by the Horse's exact win and tie shares against
     *  his raises (his own shown river raises once they differ from people's by more than noise, else people's
     *  measured river-raise showdowns when the cell holds at least 30 distinct players, else today's decision); a
     *  straight or better that beats a holding is never folded on people's table; a re-raise is today's decision.
     *  Tournaments are out (the price is in chips, not prize-adjusted). No random draw. Default OFF: only explicit
     *  true turns it on; unset or false decides exactly as before. */
    holdemRiverChopBetAndRaiseCallArePriced?: boolean;
  }
}
