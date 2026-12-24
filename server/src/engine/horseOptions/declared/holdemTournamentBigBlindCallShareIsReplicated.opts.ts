export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** NLH TOURNAMENTS, THE BIG-BLIND CALL PRICE READS ONLY THE PARTS OF THE REALISED SHARE THAT REPEAT (2026-12-24,
     *  lane lead-25 worker nlh28; HorseHoldemTournamentBigBlindCallReplicated.ts). Acts only where
     *  holdemTournamentBigBlindCallIsPricedAtEffectiveDepth acts: the same price with the share read without the
     *  hand-shape term, which did not repeat from one fit week to another. Never folds a hand the parent calls; no
     *  new table, no random draw, no identity. Default OFF: only explicit true turns it on; unset or false decides
     *  exactly as before. */
    holdemTournamentBigBlindCallShareIsReplicated?: boolean;
  }
}
