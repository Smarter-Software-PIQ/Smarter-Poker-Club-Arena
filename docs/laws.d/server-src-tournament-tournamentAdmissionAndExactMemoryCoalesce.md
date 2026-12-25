# server/src/tournament/tournamentAdmissionAndExactMemoryCoalesce.law.test.ts

projectTournamentAdmission batches fn_ca_tournament_admission_snapshot in 500-ID chunks with upfront format pre-validation, single-flight in-flight coalescing, and zero cross-pass ABI caching, while readExactHorseOpponentProfiles coalesces concurrent fn_horse_exact_profiles_read reads with a 2,000 ms write-invalidated defensive-cloning cache, isolated caller AbortSignals, and full telemetry receipts.
