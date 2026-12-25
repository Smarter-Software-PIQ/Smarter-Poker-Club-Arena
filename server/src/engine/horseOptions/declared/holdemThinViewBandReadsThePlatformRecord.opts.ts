export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A THIN OWN VIEW READS THE PLATFORM RECORD (2026-12-24, PLO/NLH lead-25 worker memread28;
     *  opponentKnowledge/thinViewBandRead.ts). No Limit Hold'em, cash and tournaments. The band read (HorseMind.bandFor)
     *  took an opponent's raise rate and VPIP from the deciding Horse's own row only when that row held 8 hands; at a
     *  new table or event it read nothing while the platform's shared row of that game and format held him. On: under
     *  8 own hands and 8+ on that row, the two rates are the row's through the shared opponent read (shrunk to the
     *  population at the declared strength), with the live rule's confidence and thresholds. The first consumer of the
     *  shared opponent read. Default OFF: only explicit true turns it on; unset or false is exactly as before. */
    holdemThinViewBandReadsThePlatformRecord?: boolean;
  }
}
