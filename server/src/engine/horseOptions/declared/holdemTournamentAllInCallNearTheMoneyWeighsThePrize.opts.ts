export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** CALLING AN ALL IN NEAR THE MONEY WEIGHS THE PRIZE (2026-12-27, PLO lead-28 worker nashcalls28, fix-list item 1;
     *  HorseLogic.allInCallNearTheMoneyFactor). The call half of the Nov 15 payout-aware push/fold option, alone: in a No
     *  Limit Hold'em scheduled tournament with a pay jump live (in the money, hand for hand, or left at or under the larger
     *  of paid + 1 and 1.15 x paid) the first-caller table's answer to a lone first-in all in reads the Horse's own bubble
     *  factor. It only ever turns a call into a fold; first-in shoves and re-shoves never read it. Default OFF: only
     *  explicit true turns it on. */
    holdemTournamentAllInCallNearTheMoneyWeighsThePrize?: boolean;
  }
}
