export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** OPPONENT SAMPLE GATES START FROM HIS SHARED RECORD (2026-12-28, shared memory Hand-1 consumer;
     *  HorseOpponentExploit.withManiacPosteriorGate, presumedAggressorRead, HorseOpponentSharedRead). Added to
     *  OPPONENT_RECORD_CONSUMERS so {opponentRecord} is attached from Hand #1 when active. Replaces the Hold'em
     *  maniac sample gate's raw floors (15 decayed hands, 8 re-raise chances) and the Omaha presumption's 15-hand
     *  floor with the three-level shared-record posterior (people -> shared record via decisionRecordOf /
     *  decisionRecordPfOf, drift-capped -> session) at the same lines and 0.90 credibility. No identity, no card of
     *  another player, no random draw. Default OFF: only explicit true turns it on; unset or false reads exactly as
     *  before. */
    opponentSampleGatesStartFromHisSharedRecord?: boolean;
  }
}
