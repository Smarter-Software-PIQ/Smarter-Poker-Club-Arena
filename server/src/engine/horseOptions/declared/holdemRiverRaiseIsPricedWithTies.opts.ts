export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM RIVER: A RAISE IS PRICED WITH TIES (2026-12-13, PLO lead-20 nlh-riverraise;
     *  HorseHoldemRiverRaiseWithTies.ts). NLH cash (table and Lightning), one board, the river, one live opponent.
     *  Facing a raise: call or fold by the Horse's exact win, tie and loss shares against his raises (his own shown
     *  river raises once they differ from people's by more than noise, else people's measured river raises with each
     *  player counted once and a dominated cell refused, else equilibrium) against the exact price, a tie returning
     *  half the pot; two-way; a re-raise only with the effective nuts. Betting: a hand that can only chop (it plays
     *  the board) is never a value bet and bets as a bluff only when his fold past his tying holdings pays for the
     *  bet and for being raised. Tournaments are out (the price is in chips, not prize-adjusted). No random draw.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemRiverRaiseIsPricedWithTies?: boolean;
  }
}
