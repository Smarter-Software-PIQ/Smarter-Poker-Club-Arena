# Organic Horse New-Table Opening Ramp, Health Telemetry & Seating Hardening

## Authorization, scope, and delivery classification

- **User request (2026-12-13):** Follow-up enhancements after shipping PR `#13333` (`c285943018da039972b523359ee19f94d8eb51c3`, minimum 40-second horse join delay at new cash tables). Build, wire, and harden all engine-side pacing, observability, and anti-bypass enhancements:
  1. Widen first-horse delay to an organic right-skewed `40–75s` distribution (`u^1.35`, median ~51s, hard floor strictly `>= 40_000 ms`).
  2. Stagger subsequent horses during the opening 5-minute ramp (`NEW_TABLE_RAMP_WINDOW_MS = 300_000`) at `25–45s` between each horse and at most 1 horse per `seedTables` pass (`seatsNeeded = 1`).
  3. Expose zero-PII bounded `/health` observability (`horseNewTableJoinDelay`) gated by `SEAT_MIX_HEALTH_KEYS` so public unauthenticated callers never see human-activity counters (F4.10).
  4. Verify & pin waitlist / Table-2 multi-human overflow (2+ humans deal immediately while horses still respect the `>= 40s` floor), repo-wide zero-bypass seating (`atomic_table_buyin` routed only through `HorseFleetManager.ts`, zero direct `table_seats` inserts/upserts), opposite/spread seat weighting across all three paths, and base schema `table_seats.joined_at TIMESTAMPTZ DEFAULT NOW()`.
- **Component & route:** `Club Arena engine` (`Lane: table-engine`). Merges through protected PR checks -> `backup-engine.yml` + `engine-release-prequalification.yml` + `stage-engine-release.yml` -> `auto-deploy-hetzner.yml` at the next certified three-hourly engine cutover window (`07:00 AM America/Chicago` / `13:00 UTC` per `docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`).
- **Independent companion PR:** Villain hole-card client hardening and solo-table `"Waiting For Players"` polish (`src/`, `tests/`) is delivered separately in a `Lane: club-arena-client` PR so client deployment does not wait on the engine cutover window.
- **Worktree & branch:** `/Volumes/SmarterWork/agent-work/extreme-capacity/enhance-cards-horses-6244dda8/repo-engine` on `feat/horse-new-table-pacing-and-telemetry` (base `520556bee800608e5fadc6bbabf4d54aafe80b3d`).
- **Operation owner:** Conversation `6244dda8-b1fb-44ec-8688-3794bd27ce82`.

## Policy reading receipt

- **Canonical reader:** `node /Users/smarter.poker/Documents/agent-policy.mjs read`
- **Version:** `2.9` (`manifestSHA256: 67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`)
- **Emitted at:** `2026-12-13T10:45:14.986Z` (freshly re-read on resumption after compaction)
- **Canonical files:** `/Users/smarter.poker/Documents/AGENTS.md` (`f5633d1b…`), `AGENT-OPERATING-LAW.md` (`a8bc3c04…`), `AGENT-HARDENING-STANDARD.md` (`d5fc451c…`), `AGENT-REFERENCE-INDEX.md` (`c418ca81…`)
- **Repo references read:** `AGENTS.md`, `PUBLISHING.md`, `docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`, `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`, `.agent/architecture/deploy-paths.md`.

## Hard-coded source changes

- **`server/src/services/HorseLoneTable.ts`:**
  - Widened `NEW_TABLE_HUMAN_JOIN_JITTER_MS` from `15_000` to `35_000` with right-skewed `u^1.35` organic distribution (`[40_000, 75_000)` ms, strictly `>= 40_000` ms).
  - Added opening-ramp subsequent-horse stagger constants and pure helpers: `NEW_TABLE_RAMP_WINDOW_MS = 300_000`, `NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS = 25_000`, `NEW_TABLE_SUBSEQUENT_HORSE_JITTER_MS = 20_000`, `earliestHumanSeatAnchorMs(...)`, `newTableSubsequentHorseGapTargetMs(...)` (`[25s, 45s)`), and `newTableSubsequentHorseRemainingMs(...)` (`{ inRamp, remainingMs }`).
- **`server/src/services/HorseNewTableJoinEvidence.ts`:**
  - Added zero-PII, O(1)-memory diagnostic evidence module (`recordNewTableJoinWithheld`, `recordNewTableHorseSeated`, `resetHorseNewTableJoinEvidenceForTest`, `horseNewTableJoinEvidence`) recording floor/window constants, `withheld_first_horse`, `withheld_stagger`, `seated_first_horse`, `seated_staggered`, `earlyViolations`, and `min/maxObservedFirstHorseDelayMs`.
- **`server/src/services/HorseFleetManager.ts`:**
  - Wired `newTableSubsequentHorseRemainingMs` into `seedTables` to withhold with reason `new_table_horse_stagger_delay` during the `25–45s` inter-horse gap and cap `seatsNeeded = 1` during the 5-minute opening ramp or when seating Horse #1 alongside a human.
  - Wired `recordNewTableJoinWithheld` and `recordNewTableHorseSeated` across all three seating paths (`performLoneHumanRescue`, `seedTables`, `claimOfferedSeats`).
- **`server/src/handlers/health.ts` & `server/src/handlers/health.test.ts`:**
  - Added `horseNewTableJoinDelay: horseNewTableJoinEvidence()` to `fullStatus` and added `'horseNewTableJoinDelay'` to `SEAT_MIX_HEALTH_KEYS` so unauthenticated public `/health` callers (`withoutSeatMix: true`) never receive human-activity counters while authenticated/internal callers see full telemetry.
- **`server/src/engine/HorseDecisionRollSites.census.json`:**
  - Updated `newTableHorseJoinTargetDelayMs` description and added Class C census entry for `newTableSubsequentHorseGapTargetMs`.
- **`server/src/services/HorseUnionCashOffer.test.ts` & `server/src/engine/phase2-engine-hardening.test.ts`:**
  - Updated test timestamps/timers for the widened `[40s, 75s)` organic window.

## Permanent hardening & regression proof

- **Expanded law test:** `server/src/services/aHorseWaitsFortySecondsAtANewTable.law.test.ts` (expanded from 9 to 13 tests):
  1. Right-skewed `[40s, 75s)` distribution spread & strictly `>= 40_000 ms` floor.
  2. Subsequent-horse opening-ramp stagger (`25–45s` gap, 1-per-cycle cap during 5-min ramp, lifted after 5 min).
  3. `/health` telemetry recording (`withheld_first_horse`, `seated_first_horse`, `earlyViolations === 0`) and `SEAT_MIX_HEALTH_KEYS` redaction for public callers.
  4. Waitlist / Table-2 overflow integration (2+ humans immediately dealable at 0 wait while horses still respect the `>= 40s` delay).
  5. Repo-wide static scan across every non-test `server/src/**/*.ts` file proving 0 direct `table_seats` inserts/upserts and that every `atomic_table_buyin` call routes exclusively through `HorseFleetManager.ts`.
  6. Opposite/spread `horseSeatPicker` usage across all 3 paths and base schema `table_seats.joined_at TIMESTAMPTZ DEFAULT NOW()` verification.
- **Local verification results:**
  - 8 server test suites (`aHorseWaitsFortySecondsAtANewTable.law.test.ts`, `HorseLoneTable.test.ts`, `HorseUnionCashOffer.test.ts`, `phase2-engine-hardening.test.ts`, `health.test.ts`, `TheTablesOpenAndCloseThemselves.law.test.ts`, `StableHandSeatingWiring.test.ts`, `HorseDecisionRollSites.law.test.ts`): **185/185 passed**.
  - `cd server && npx tsc --noEmit`: **0 errors**.
  - `npx eslint` on all 8 changed/new server TS files: **0 errors, 0 warnings**.
  - Root `npx vitest run tests/law-registry.law.test.ts tests/server-test-determinism.law.test.ts`: **2,633/2,633 passed**.
  - `node scripts/ci/check-server-test-determinism.mjs`: **PASS** (2,997 server test files, 0 new violations).
  - `node scripts/ci/execution-preview.mjs --working-tree`: `typecheck, isolated-simulations, client-unit, engine-unit, accounting-postgres, component-native`.

## Remaining verification before completion

1. Commit, run `node docs/agent-policy/agent-policy.mjs plan origin/main HEAD`, push via `bash scripts/agent-push.sh`, and open PR with `Lane: table-engine`.
2. Wait for all required CI checks to pass and complete protected squash merge.
3. Track Backup certification (`backup-engine.yml`, `engine-release-prequalification.yml`) and staging (`stage-engine-release.yml`) for the exact merged SHA.
4. Wait for the next certified three-hourly engine cutover (`auto-deploy-hetzner.yml`, target `07:00 AM America/Chicago` / `13:00 UTC`) and verify live `https://engine.smarter.poker/health` reports a `sourceRevision` containing this commit with `liveness = ok`.
