export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * omahaRiverBetRaiseReplyReadsRaiseRate (PLO/NLH Strategy lane lead-25 worker leaks27 2026-12-23, default OFF,
     * read `=== true`): PLO4/PLO5 cash, heads-up, the river. A fold facing one raise of the Horse's own first river
     * wager of under 40% of the pot (a bet-time plan's fold included) reads the raiser's own public rate of raising
     * such wagers (decision HUD r.rBet.s, shrunk to the population rate with the weight fitted on people, narrow
     * side). Not above the population rate, or no record: the fold stands. Above it: the river facing-bet verdict
     * prices the call against the range the rate implies, and the call is made only where what the record adds beats
     * the verdict's margin. Fold -> call only (HorseOmahaRiverBetRaiseReply.ts).
     */
    omahaRiverBetRaiseReplyReadsRaiseRate?: boolean;
  }
}
