# tests/between-hand-lag-engine-client-root-causes-stay-closed.law.test.ts

Pins the permanent engine and client root-cause fixes for between-hand delays across tournaments and cash tables (2026-12-14):

1. Stalled elimination sweep hand-off in `server/src/GameServer.ts` gates on step stagnation (`msInStep`) with a hard backstop rather than false-triggering on `msInFlight` during progressing bust batches; `TournamentManagerEliminations.ts` preserves `lastBustProgressAt` and refreshes progress on partial `tryTournamentRebuys`; `TournamentManager.ts` stamps `boundary_balance` step progress.
2. `HorseOwnPublicHistoryCache` (`server/src/engine/horseDecision/ownPublicHistory.ts`) reclaims off-heap payload bytes from acknowledged entries under budget pressure without deleting `acknowledged = true`, refreshes LRU order on cache hits, and removes reclaimed stubs on `null` ACK so provenance stays valid.
3. `EventDatabaseBulkhead` (`server/src/services/supabase/eventDatabaseBulkhead.ts`, `client.ts`) bounds `process_tournament_rebuy` concurrency (`3` per event, `9` fleet-wide), classifies `fn_decline_tournament_rebuy` as `'high'`, skips cap-blocked rebuy queues before idle/rank selection in `pump()`, and wakes waiters on time-based limit recovery.
4. `server/src/engine/equity/equityWorker.ts` uses zero-allocation flat enumeration loops, numeric insurance evaluators, and Linux `nice 10` thread priority; `server/src/engine/ServerTableEngineRunout.ts` deduplicates identical in-flight all-in equity pricing across felt display and horse RIT decisions.
5. `server/src/engine/ServerTableEngineDealing.ts` executes all `readAutoTimeBankPreferences` calls under `runWithEventDbPriority('high', ...)`.
6. `src/components/tournament/TournamentHUD.tsx` paces multi-table MTT `standings_changed` bursts (`STANDINGS_READ_MIN_INTERVAL_MS = 5_000`), and `src/services/readTournamentStandings.ts` omits redundant `{ count: 'exact' }` queries by default.
