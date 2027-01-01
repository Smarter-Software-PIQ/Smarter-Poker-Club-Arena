export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** PLO6 OPPONENT RECORD STARTS FROM HIS SHARED RECORD (2026-12-29, six-card Omaha shared memory Hand-1 consumer;
     *  STAGE2-PLO6.md, PLO6-LAW-AMENDMENT.COUNTERSIGN.txt). Added to OPPONENT_RECORD_SIX_CARD_CONSUMERS so
     *  {opponentRecord} is attached to PLO6 cash and tournament decisions from Hand #1 when active (HUD packet and
     *  read instants remain closed for PLO6; PLO4/PLO5/NLH packets hold no PLO6 row). Replaces the Omaha presumption
     *  disproof's 15-hand floor in PLO6 with the three-level shared-record posterior (HorseOpponentSharedRead +
     *  decisionRecordOf / decisionRecordPfOf, drift-capped at SHARED_RECORD_DRIFT.pfr = 32) at 0.90 credibility. No
     *  identity, no card of another player, no random draw. Default OFF: only explicit true turns it on; unset or
     *  false reads exactly as before. */
    plo6OpponentRecordStartsFromHisSharedRecord?: boolean;
  }
}
