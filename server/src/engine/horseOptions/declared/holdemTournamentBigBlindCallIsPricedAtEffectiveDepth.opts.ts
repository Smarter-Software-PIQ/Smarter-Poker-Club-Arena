export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** THE BIG BLIND'S CALL OF ONE SMALL OPEN AT THE EFFECTIVE DEPTH (2026-12-22, PLO lead-24 worker bbcall24;
     *  HorseHoldemTournamentBigBlindCall.ts). Hold'em tournaments, three or more dealt, 25bb effective or less: only a FOLD
     *  of the big blind to one non-all-in open of 2.5bb or less is priced, and becomes the call or (12bb or less) the all in
     *  where measured play puts it 0.25bb above folding. Stands down in satellites and near the bubble. No random draw, no
     *  identity. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemTournamentBigBlindCallIsPricedAtEffectiveDepth?: boolean;
  }
}
