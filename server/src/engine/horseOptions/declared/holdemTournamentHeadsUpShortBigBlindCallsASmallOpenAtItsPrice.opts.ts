export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HEADS-UP, THE SHORT BIG BLIND CALLS A SMALL OPEN AT ITS PRICE (2026-12-28, PLO/NLH lane worker huopen3;
     *  HorseHoldemTournamentHeadsUpShortBigBlindCall, wired in HorseHoldemTournamentRaiseDefenceWiring). The last two
     *  players of a no-limit hold'em tournament (never a satellite), the Horse the big blind facing one raise of 3 big
     *  blinds or less, under 20 big blinds in play: a FOLD becomes the call where the call is worth more than 0.10 big
     *  blinds over folding. Never an all-in; a call, a raise or an all-in is never changed. Public actions and the
     *  Horse's own cards; draws nothing. Default OFF: only explicit true turns it on. */
    holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice?: boolean;
  }
}
