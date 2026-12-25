export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * holdemFlopTurnCallReadsTheBettorChangeAware (lead-20 holdemreads20 2026-12-13, default OFF, read `=== true`): NLH
     * cash heads-up flop/turn facing the street's first bet, the fold/call priced on a read of the bettor that joins his
     * recent window and his long-run record by a measured change detector (a thin table size borrows his other sizes),
     * with the measured later-street cost; two-way, only where his read supports the change (HorseHoldemChangeAwareRead.ts).
     */
    holdemFlopTurnCallReadsTheBettorChangeAware?: boolean;
  }
}
