# server/src/observability/hourlyClosePhaseAndTournamentResumePriority.law.test.ts

Tournament manager `resume`/`resumeStage`/`recoverMixedF06Custody`/`prepareF06SuccessorAdmission` and `handProjection` post-commit obligation RPCs execute under `runWithEventDbPriority('high', ...)` so saturated per-event bulkheads cannot starve 20 s orphan-claim lease custody or post-commit barriers, and `TournamentFreezeSignals.settleRunningBoard` immediately forgets departed/cancelled events.
