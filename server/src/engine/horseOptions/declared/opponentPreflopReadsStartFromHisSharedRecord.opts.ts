export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** OPPONENT PREFLOP READS START FROM HIS SHARED RECORD (2026-12-29, shared memory Hand-1 preflop consumer).
     *  Added to OPPONENT_RECORD_CONSUMERS so {opponentRecord} is attached from Hand #1 when active. Bridges the
     *  three remaining raw preflop sample floors in HorseMind (`foldTo3BetOf` 8-opp per-Horse floor,
     *  `OMAHA_MANIAC_RERAISE_MIN_OPPS = 12` 3-bet opp floor in `bandFor`, and `bandFor` 8-hand thin-view VPIP/PFR
     *  floor when no other thin-view band option owns the spot) using the three-level shared-record posterior
     *  (HorseOpponentSharedRead + decisionRecordOf / decisionRecordPfOf, drift-capped at SHARED_RECORD_DRIFT = 32).
     *  No identity, no card of another player, no random draw. Default OFF: only explicit true turns it on; unset or
     *  false reads exactly as before. */
    opponentPreflopReadsStartFromHisSharedRecord?: boolean;
  }
}
