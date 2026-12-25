export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** OWN PUBLIC HISTORY IS AS OF ITS READ (2026-12-17, PLO lead-21 worker determ21; services/HorseOwnPublicHistory.ts,
     *  horseDecision/ownPublicHistory.ts). The shared 15-minute own-history read cache never serves a window after an
     *  own committed hand under the same read key, and the hydrated packet is stamped with the read's own instant.
     *  Read on the main thread from the delivered switch (ownPublicHistoryAsOfReadSwitch.ts); the worker reads it only
     *  for the per-hand receipt. Default OFF: only explicit true turns it on; unset or false is exactly as before. */
    ownPublicHistoryIsAsOfItsRead?: boolean;
  }
}
