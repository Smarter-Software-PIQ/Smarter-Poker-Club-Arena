export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT RE-RAISED OPENER, PRICED AGAINST PER-HAND-CLASS RANGES (2026-12-20, lead-24 worker rangeclass24;
     *  HorseHoldemTournamentOpenerReraise.ts, HorseHoldemTournamentReraisedOpenerByClass.data.ts). The successor of
     *  holdemTournamentReraisedOpenerIsPricedBySize: the same exact first-in line, strong hands untouched, stand-aside for the
     *  measured 4-bet line, fold / call / all in in one canonical form; the re-raiser's range is a weight per hand class
     *  (not ten strength bins), keyed on the opener's exact position, and tilted by the measured association between the
     *  opener's hand and the re-raiser's (stronger opens meet stronger re-raises); the call's realisation is refitted on
     *  those equities. Held out (fit to Dec 13, Dec 14-18 hands): equity offset +0.0011 +/- 0.0011 (n 18,826) where the
     *  predecessor's table read -0.0056. One answer per state; a non-all-in raise is never made. No random draw, no
     *  identity. Takes precedence over all three predecessors where several are on. Default OFF: only explicit true turns
     *  it on; unset or false decides exactly as before. */
    holdemTournamentReraisedOpenerIsPricedByHandClass?: boolean;
  }
}
