export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A TOURNAMENT BREAK KEEPS THE HORSE'S MEMORY (2026-12-25, PLO lead-26 worker seat37;
     *  HorseObserverReadContext.horseObserverReadContextFromRequest). Tournaments, every game: a decision whose
     *  context is incomplete only because the level clock is paused reads the observer memory the hand is played
     *  under instead of an empty one. Read on the engine's main thread from the delivered switch
     *  (horseDecision/tournamentBreakMemorySwitch.ts), which marks the snapshot; no rule reads this field.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    aTournamentBreakKeepsTheHorsesMemory?: boolean;
  }
}
