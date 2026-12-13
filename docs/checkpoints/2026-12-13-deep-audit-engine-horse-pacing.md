# Checkpoint — Deep-Audit Engine Horse New-Table Pacing Hardening

- **Date:** 2026-12-13
- **Authorization & Scope:** Owner deep-audit directive for Club Arena Engine horse new-table >= 40s join delay, opening-ramp stagger, lone-human rescue, cluster seat-move pacing, and staged buy-in concurrency (`Club Arena engine` lane, strictly separated from Client PR `#13352`).
- **Policy Receipt:** Policy version `2.9`, manifest SHA-256 `67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`, emitted `2026-12-13T18:24:17.346Z` (`node /Users/smarter.poker/Documents/agent-policy.mjs read`).
- **Worktree / Branch:** `/Volumes/SmarterWork/agent-work/extreme-capacity/deep-audit-engine-6244dda8/repo` — branch `fix/deep-audit-horse-new-table-pacing-hardening` (based on `origin/main` `38a5561f492`, incorporating concurrent PR `#13347`).
- **Operation Owner:** Single conversation (`6244dda8-b1fb-44ec-8688-3794bd27ce82`).
- **Cutover Eligibility:** Engine changes stage and certify on isolated Backup via `stage-engine-release.yml` immediately after protected merge; production activation respects the November 6, 2026 owner rule (04:00–04:05 America/Chicago maintenance window only).

## Root Causes Found & Hard-Coded Source Fixes

1. **Per-table vs global horse-count bug (`HorseFleetManager.ts`):** `seedAllTables` checked global `seatedHorseCount === 0` instead of per-table `horsesAtTable === 0`, making `first_horse` telemetry and per-table first-horse cap dead code whenever any horse sat anywhere on the floor. Fixed all 3 sites to use `horsesAtTable === 0` and moved `recordNewTableHorseSeated` into `finalizeSeedCommit` when buy-in is staged.
2. **Staged buy-in & cross-loop concurrency gaps (`HorseFleetManager.ts`):**
   - `seatHorse` previously checked `pendingHorseBuyIns.has(tableId)` before `await seatArrivalOf(...)` without synchronous reservation, and deleted `pendingHorseBuyIns` before `await executeBuyIn()` completed. Now reserves synchronously before `await seatArrivalOf`, releases on failure/freeze/generation mismatch, and deletes in `finally` only after `executeBuyIn()` + `onCommitted()` complete.
   - `seedAllTables` and `claimOfferedSeats` now check `this.loneHumanRescueInFlight.has(String(table.id))`.
   - `executeBuyIn()` records `recentHorseSeatedAt` on every committed horse buy-in and passes it into all `newTableSubsequentHorseRemainingMs` checks across `performLoneHumanRescue`, `seedAllTables`, and `claimOfferedSeats`.
3. **Opening-ramp edge cases (`HorseLoneTable.ts`, `HorseNewTableJoinEvidence.ts`):**
   - Established horse-only tables joined later by a human (`earliestHorseJoinedAtMs < humanAnchorMs`) no longer falsely enter opening ramp.
   - Negative clock skew and missing horse `joined_at` fail closed during ramp instead of returning `remainingMs: 0`.
   - `HorseNewTableJoinEvidence` counts negative clock-skew samples in `clockSkewSamples` without poisoning `earlyViolations` or `minObservedFirstHorseDelayMs`.
4. **Cluster seat-move bypass & fallback anchor hygiene (`HorseLoneTable.ts`, `ServerTableEngineBase.ts`, `HorseFleetManager.ts`):**
   - Added bounded synchronous `seatMoveWaitsForNewHumanTable` (max 5,000 holds) wired into `ServerTableEngineBase.isSeatMoveRunnableNow` so cluster `balance` / `seat_change` horse moves wait during new-human-table holds while never delaying humans, `must_move`, `break`, or swaps.
   - Upgraded `loneHumanFirstSeenAt` to bounded `{ anchorMs, humanIds, lastSeenMs }`: resets on disjoint human sittings, stays alive across `NEW_TABLE_RAMP_WINDOW_MS`, clears on closed/deleted/breaking/Lightning/empty exits, and prunes each cycle.
   - Wired `noteLoneHumanSeated(this.tableId)` in `ServerTableEngineBase.adoptSeatRoster` for sub-min-dealable cash roster arrivals.
5. **`performLoneHumanRescue` parity guards (`HorseFleetManager.ts`):**
   - Releases picked seat via `picker.release(seatNumber)` on refusal; uses `validHorses` (never disabled horses); resolves Diamond Arena `diamondArenaId` bankroll club; checks `is_sitting_out`/`leave_pending`, `lifecycle === 'breaking'`, `tableHeldByRetainedHand`, `cycleWithheld`, and `liveHorseDecisionWorkerStatus()`; enforces `newTableSubsequentHorseRemainingMs`.

## Verification Log

- Focused Server Vitest suites (`aHorseWaitsFortySecondsAtANewTable.law.test.ts`, `cashGamesStayTwentyPercentNonFullAndHorsesNeverSnapJoin.law.test.ts`, `health.test.ts`, `HorseUnionCashOffer.test.ts`, `phase2-engine-hardening.test.ts`, `everyHorseDecisionRollIsDeclared.law.test.ts`, `aPlanGameWithNoTableStartsFirst.test.ts`, `TheTablesOpenAndCloseThemselves.law.test.ts`, `HorseStaleTable.test.ts`, `HorseFillFirst.test.ts`, `HorseLoneTable.test.ts`): all passed (`178/178` + `97/97` tests).
- `cd server && npm run build` (`tsc`): passed with 0 errors.
- `tests/law-registry.law.test.ts`: passed (`2,625/2,625` tests).
- `node scripts/ci/check-server-test-determinism.mjs` (`2,999` files, 0 new violations) and `node scripts/ci/check-horses-are-players.mjs`: passed.
- `node scripts/ci/execution-preview.mjs --working-tree`: `Components: documentation, engine, verification`.
- Next: pre-push hook + push via `scripts/agent-push.sh`, hosted CI, protected squash merge, and automatic isolated Backup qualification (`backup-engine.yml` + `engine-release-prequalification.yml`).
