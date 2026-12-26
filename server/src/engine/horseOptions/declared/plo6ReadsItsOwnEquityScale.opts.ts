export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** PLO6 READS ITS OWN EQUITY SCALE (2026-12-25, sweepF; HorsePlo6EquityScale.ts). PLO6 only, cash and tournaments:
     *  the multiway value-bet bars keep their percentile on an equity scale dealt from PLO6 hands (not the Hold'em / PLO4
     *  average), so the same share of PLO6 hands clears a bar against 1 to 4 opponents.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    plo6ReadsItsOwnEquityScale?: boolean;
  }
}
