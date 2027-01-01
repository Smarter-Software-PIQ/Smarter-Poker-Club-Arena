export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** NEAR THE MONEY IS TEN PERCENT OF THE FIELD (2026-12-27, PLO lead-28 worker nashcalls28; owner ruling of Dec 27 2026
     *  3:55 PM Chicago; HorseLogic.nearTheMoneyFieldBandLive). Widens the band of
     *  holdemTournamentAllInCallNearTheMoneyWeighsThePrize before the money to players left at or under the places paid
     *  plus a tenth of the players entered. Does nothing without that option. Default OFF: only explicit true turns it on. */
    holdemTournamentNearTheMoneyIsTenPercentOfTheField?: boolean;
  }
}
