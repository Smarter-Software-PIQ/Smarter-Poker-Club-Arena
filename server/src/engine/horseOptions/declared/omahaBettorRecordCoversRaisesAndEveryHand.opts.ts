export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaBettorRecordCoversRaisesAndEveryHand (PLO lead-20 worker plo-horsebettor 2026-12-13, default OFF, read
     *  === true): in a PLO4/PLO5 cash turn or river decision that faces a bet, the facing-bet price reads the bettor's
     *  own record for a RAISE as it does for a bet (his first-raise cell of the street), and the record is the one of
     *  EVERY hand of the 72 h before the boot (the boot read's hands plus the every-hand layer), the same for every
     *  bettor. Nothing reads who a player is. */
    omahaBettorRecordCoversRaisesAndEveryHand?: boolean;
  }
}
