export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE HEADS-UP OPEN SHOVE IS PRICED ON ITS MEASURED CALL RATE (2026-12-23, PLO lane worker spins27;
     *  HorseHeadsUpFirstInPrice.ts). No-limit hold'em tournaments, two dealt and two left, not a satellite: a first-in shove
     *  of the small blind, in a format and depth where people's call rate is measured, whose exact price against that caller
     *  is below the fold becomes a 2.1 big blind open. Every other shove stands. No draw, no identity.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate?: boolean;
  }
}
