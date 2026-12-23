export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * omahaBetRaiseReplyReadsRateAtBetSize (PLO/NLH Strategy lane lead-25 worker smallbet27 2026-12-23, default OFF, read
     * `=== true`): successor of omahaSmallBetRaiseReplyReadsRaiseRate at the same step, in its place when on. PLO4/PLO5 cash,
     * heads-up, flop and turn: a fold facing one raise of the Horse's own first wager of under 75% of the pot reads the raiser's
     * own raise rate at the bet's own size (decision HUD f|t.rBet.s and .m, blended), weighed by how people differ (30 / 80
     * faced bets), narrow side. Fold -> call only (HorseOmahaBetRaiseReplyAtSize.ts).
     */
    omahaBetRaiseReplyReadsRateAtBetSize?: boolean;
  }
}
