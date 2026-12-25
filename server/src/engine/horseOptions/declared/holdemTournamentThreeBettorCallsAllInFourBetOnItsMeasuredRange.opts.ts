export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A 3-BETTOR CALLS AN ALL-IN 4-BET ON ITS MEASURED RANGE (2026-12-25, PLO/NLH lane worker nlh32;
     *  HorseHoldemTournamentThreeBettorAllInFourBet.ts). No-limit hold'em tournaments, preflop: the Horse made the second
     *  raise, one opponent moved all in with the third raise and nobody else is in the hand, above 25 and at most 40 big
     *  blinds. The reference's fold (fixed strength bars) is priced on the measured range of an all-in 4-bet at that depth
     *  (people's shown hands) by the engine's own all-in call price, and becomes the call where the equity clears the
     *  price by the lock margin, for the measured hand classes only. It only adds calls; it never raises or folds. No
     *  identity. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange?: boolean;
  }
}
