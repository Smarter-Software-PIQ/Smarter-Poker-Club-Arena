# server/src/benchmark/aDecisionNoteIsReadOneSeedAtATime.law.test.ts

An option's own note of a decision leaves a replay only with the seed it belongs to: perSeedRows reads the notes right after each seed's own run and a one-seed run is the decision that seed made inside the tally; the pair bar is held per seed and fails a decision it cannot read per seed; no script of server/scripts, server/src/benchmark or scripts/ops calls a ...OfLastDecision getter itself, and the committed harness writes notes only in per-seed rows.
