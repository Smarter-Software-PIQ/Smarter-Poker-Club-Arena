export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A FIRST-IN SHOVE NEAR THE MONEY WEIGHS THE PRIZE (2026-12-27, PLO lead-28 worker nashfin28, fix-list item 1;
     *  HorseLogic.firstInShoveNearTheMoneyFactor). The shove half of the Nov 15 payout-aware push/fold option, alone and
     *  repaired: in a No Limit Hold'em scheduled tournament with a pay jump live (in the money, hand for hand, or left at
     *  or under the larger of paid + 1 and 1.15 x paid) the folded-to push/fold table reads the Horse's own bubble factor
     *  in the money and a third of its premium before the money. It only ever turns a first-in shove into a fold; a call
     *  and a re-shove never read it. Default OFF: only explicit true turns it on. */
    holdemTournamentFirstInShoveNearTheMoneyWeighsThePrize?: boolean;
  }
}
