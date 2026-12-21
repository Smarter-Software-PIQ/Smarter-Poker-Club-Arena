export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT SHORT-STACK RE-SHOVE, PRICED WITH OVER-CALLS (2026-12-21, PLO lead-24 worker reshove22;
     *  HorseHoldemTournamentShortStackReshoveOverCalls.ts). The successor of holdemTournamentShortStackReshoveIsPricedOnEveryAnswer:
     *  the same node (a Horse not in a blind facing one non-all-in first-in raise plus only callers at 25bb effective or less),
     *  the same canonical every-answer logic and bounty stand-down, priced on its own tables (the first answer to the all in
     *  keyed by the opener's seat and the answerer's stack share; over-calls; up to three callers with side pots). No random
     *  draw, no identity. Takes precedence over both predecessors where on. Default OFF: only explicit true turns it on; unset
     *  or false decides exactly as before. */
    holdemTournamentShortStackReshoveIsPricedWithOverCalls?: boolean;
  }
}
