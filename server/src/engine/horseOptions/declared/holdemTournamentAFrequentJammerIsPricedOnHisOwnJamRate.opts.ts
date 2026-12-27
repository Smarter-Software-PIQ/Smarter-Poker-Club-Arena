export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A FREQUENT JAMMER IS PRICED ON HIS OWN JAM RATE (2026-12-27, PLO/NLH lane worker maniacjam28;
     *  HorseHoldemTournamentOpponentJamRate.ts). No-limit hold'em tournaments, preflop, 25 big blinds effective or less,
     *  one opponent left in the hand, and only where the deciding Horse's own memory holds an all-in of his that
     *  counts at this depth: his all-in rate (jams over chances, shrunk to the width the engine prices the spot at
     *  by the opponent read's prior strength) prices (a) the fold facing his lone all-in, which becomes the call where
     *  the engine's all-in call price says call against the top `rate` of hands, (b) the first-in small raise the
     *  Horse would fold to his re-jam, which becomes the open jam or the fold where the jam beats the raise's best
     *  case or that best case loses, and (c) the first-in fold, which becomes the open jam where his own record of
     *  calling all-ins makes it win chips. No hand floor, no identity, no random draw. Default OFF: only explicit true
     *  turns it on; unset or false decides exactly as before. */
    holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate?: boolean;
  }
}
