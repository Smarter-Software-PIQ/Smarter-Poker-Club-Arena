export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HEADS-UP, THE PUSH/FOLD LINE READS THE STACK IN PLAY (2026-12-27, PLO/NLH lane worker huopen28;
     *  HorseLogic.headsUpOpenDepthBB). A tournament hand with exactly two players dealt in (never a satellite, never
     *  All-In-Or-Fold, the tournament context trusted): the depth the push/fold chart's first-in case is asked at is
     *  the smaller whole stack of the two, not the Horse's own. A Horse that covers a short opponent is then answered
     *  by the chart as a Horse holding that short stack is today. Public stacks only; no opponent record, no
     *  identity, no draw of its own. Default OFF: only explicit true turns it on; unset or false decides exactly as
     *  before. */
    holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay?: boolean;
  }
}
