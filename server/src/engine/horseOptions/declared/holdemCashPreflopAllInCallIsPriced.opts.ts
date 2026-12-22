export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** NLH CASH TABLES (NOT LIGHTNING), A LOOSE PLAYER'S PREFLOP ALL-IN IS CALLED OR FOLDED ON THE PRICE (2026-12-22, cashjam24;
     *  HorseHoldemCashPreflopAllInCall.ts, HorseHoldemCashPreflopJamRanges.json). 3 or more dealt in, last to act against
     *  one player all in on a full raise, his stored PUBLIC VPIP 0.38 or more on 20+ hands: the final answer is a call when
     *  the hand's equity against what loose people show in that role beats the exact price by 3 points, else a fold; no
     *  strength bar, no stack cap, no random draw, no identity. Every other node passes through untouched. Default OFF:
     *  only explicit true turns it on; unset or false decides exactly as before. */
    holdemCashPreflopAllInCallIsPriced?: boolean;
  }
}
