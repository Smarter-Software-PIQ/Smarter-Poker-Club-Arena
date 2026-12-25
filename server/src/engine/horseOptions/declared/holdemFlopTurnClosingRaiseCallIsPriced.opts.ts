export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * holdemFlopTurnClosingRaiseCallIsPriced (lead-24 raisefold24 2026-12-22, default OFF, read `=== true`): NLH cash heads-up flop/turn, the first raise
     * over the Horse's own wager, a call closing the betting, a hand beating 85% of holdings or more: the fold or call
     * is one price against people's shown closing raises, not the V66 shade and V20 cap
     * (HorseHoldemClosingRaisePrice.ts).
     */
    holdemFlopTurnClosingRaiseCallIsPriced?: boolean;
  }
}
