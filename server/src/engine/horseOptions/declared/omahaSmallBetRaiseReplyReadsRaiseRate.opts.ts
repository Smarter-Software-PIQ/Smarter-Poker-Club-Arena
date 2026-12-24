export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * omahaSmallBetRaiseReplyReadsRaiseRate (PLO/NLH Strategy lane lead-24 worker raiseresp25 2026-12-22, default OFF,
     * read `=== true`): PLO4/PLO5 cash, heads-up, flop and turn. A fold facing one raise of the Horse's own first wager
     * of under 40% of the pot (the bet-time plan's fold included) reads the raiser's own public rate of raising such
     * wagers (decision HUD f|t.rBet.s, shrunk to the population rate, narrow side). Not above the population rate, or
     * no record: the fold stands. Above it: the street's facing-bet verdict prices the call against the range the rate
     * implies, out of position priced below in position. Fold -> call only (HorseOmahaSmallBetRaiseReply.ts).
     */
    omahaSmallBetRaiseReplyReadsRaiseRate?: boolean;
  }
}
