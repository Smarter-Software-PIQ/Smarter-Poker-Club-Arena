# 2026-12-28: Opponent sample gates start from his shared record (default OFF)

- Added `opponentSampleGatesStartFromHisSharedRecord` (default OFF, not graded) as the first active-route consumer in `OPPONENT_RECORD_CONSUMERS` (`server/src/services/OpponentHudStore.ts`).
- Wired `HorseOpponentSharedRead.ts` (`SHARED_RECORD_DRIFT`, `sharedLevelFromRecord`, `sharedLevelFromCounts`, `sharedPriorOf`, `sharedRateRead`, `sharedRateBeyond`) and `OpponentRecordDecision.ts` (`decisionRecordOf`, `decisionRecordContext`, `decisionRecordPfOf`) into `HorseMind.opponentRead` and `HorseOpponentExploit.ts` (`withManiacPosteriorGate`, `presumedAggressorRead`, `neutralUnknownRead`).
- Replaces the Hold'em maniac sample gate's raw floors (15 decayed hands, 8 re-raise chances) and the Omaha presumption disproof's 15-hand floor with the three-level shared-record posterior tested at the same lines and 0.90 credibility from Hand #1.
- Off (default): 0 decisions change and `{opponentRecord}` is not attached.
- Added law test `server/src/engine/opponentSampleGatesStartFromHisSharedRecord.law.test.ts` and relative-cost law `server/src/engine/opponentSampleGatesStartFromHisSharedRecordIsFast.law.test.ts`.
