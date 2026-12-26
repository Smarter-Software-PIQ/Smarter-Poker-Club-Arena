export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE HORSE BETS WHEN EVERY OPPONENT IS SAT OUT (2026-12-25, PLO lead-26 worker seat37;
     *  HorseEveryOpponentSatOut.ts, HorseSatOutSeatFoldShare.json). No Limit Hold'em tournaments: when every opponent
     *  still in the hand is a seat the engine is acting for (sat out, chips behind, not all in) and the answer is a
     *  fold, a check or a call, the answer is the smallest legal bet or raise, priced on the measured share of such
     *  seats that fold to it. Reads each seat's public sit-out state this hand; never who a player is.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    horseBetsWhenEveryOpponentIsSatOut?: boolean;
  }
}
