export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaBetReadIsLifetime (lead-19 record19 2026-12-11, default OFF, read === true; owner's rule: per-opponent reads
     *  come from the lifetime record of every previous hand, never a warm-up): a PLO4/PLO5 decision reads the
     *  per-opponent bet record (HorseOmahaBetRead) with its game's lifetime layer, every hand before the boot read,
     *  unweighted. */
    omahaBetReadIsLifetime?: boolean;
  }
}
