export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE OPENER CALLS A RE-JAM ON ITS MEASURED RATE (2026-12-22, PLO lane worker spinsfix26;
     *  HorseHoldemTournamentOpenerRejamRate.ts). No-limit hold'em tournaments, preflop: the Horse made the first raise, one
     *  opponent moved all in over it and nobody else is in the hand. The all-in call price reads his range at the measured
     *  all-in re-raise rate of the format, the players dealt and the depth (people's public actions, one standard error
     *  toward the engine's own width; a rate inside its error moves nothing), scaled by his own re-raise record where that
     *  clears its uncertainty. It can turn the fold into the call and the call into the fold; it never raises. No identity.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentOpenerCallsAReJamOnItsMeasuredRate?: boolean;
  }
}
