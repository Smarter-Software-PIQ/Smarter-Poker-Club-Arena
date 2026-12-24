export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** SATELLITE ALL-IN DECISIONS PRICED ON SEAT PROBABILITY (2026-12-21, PLO lead-24 worker satshort24;
     *  HorseSatelliteSeatPrice.ts). In a No Limit Hold'em satellite after entry closes, a call of an all-in, a first-in jam, a
     *  re-shove and an all-in 3-bet are compared with the fold in seats: the chance of a seat with the chips after each
     *  outcome, from every stack still in, the seats left, the time to the next big blind and the level clock. A close price
     *  keeps the answer the decision had. No identity, no field cap. Default OFF: only explicit true turns it on; unset or
     *  false decides exactly as before. */
    satelliteShortStackAllInIsPricedOnSeatProbability?: boolean;
  }
}
