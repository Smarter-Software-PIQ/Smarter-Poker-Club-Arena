export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE HOLD'EM RIVER BLUFF READS THE RECENT CROWD'S FOLD BY POSITION (2026-12-22, PLO lead-24 worker rivbluff24;
     *  HorseHoldemPeopleRiverFoldRecent.ts). Acts only while holdemRiverBluffIsPricedOnPeople is on: its people
     *  multiplier times what the last 14 days' people did against it in the Horse's position (then position and
     *  line), each person counted once, read only where the mix-of-people test passes; and a hand that beats no
     *  holding he can have bluffs only when the price of making a tie fold gains. Default OFF: only explicit true
     *  turns it on; unset or false decides exactly as before. */
    holdemRiverBluffFoldIsPricedByPosition?: boolean;
  }
}
