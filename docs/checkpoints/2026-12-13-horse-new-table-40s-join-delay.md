# Minimum 40-Second Horse Join Delay at New Cash Tables

## Authorization, scope, and delivery classification

- **User request (2026-12-13):** When a player sits down at a new table in the Poker Arena, a horse joins way too fast; it must take a minimum of 40 seconds (`40_000 ms`) for a horse to join. Identify why and how it broke, fix it permanently in source without patches, and harden it so it cannot regress.
- **Component & route:** `Club Arena engine` (`Lane: table-engine`). Merges through protected PR checks -> `backup-engine.yml` + `engine-release-prequalification.yml` + `stage-engine-release.yml` -> `auto-deploy-hetzner.yml` at the next certified three-hourly engine cutover window (`01:00 / 04:00 / 07:00 / …` America/Chicago per `docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`).
- **Independent companion PR:** Villain hole card placement/sizing (`src/`) is delivered separately in a `Lane: club-arena-client` PR so client deployment does not wait on the engine cutover window.
- **Worktree & branch:** `/Volumes/SmarterWork/agent-work/extreme-capacity/horse-join-villain-cards-6244dda8/repo-engine` on `fix/horse-new-table-40s-min-join-delay` (base `b183bcfd58d`).
- **Operation owner:** Conversation `6244dda8-b1fb-44ec-8688-3794bd27ce82`.

## Policy reading receipt

- **Canonical reader:** `node /Users/smarter.poker/Documents/agent-policy.mjs read`
- **Version:** `2.9` (`manifestSHA256: 67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`)
- **Emitted at:** `2026-12-13T06:57:47.179Z` (freshly re-read on resumption after compaction)
- **Canonical files:** `/Users/smarter.poker/Documents/AGENTS.md` (`f5633d1b…`), `AGENT-OPERATING-LAW.md` (`a8bc3c04…`), `AGENT-HARDENING-STANDARD.md` (`d5fc451c…`), `AGENT-REFERENCE-INDEX.md` (`c418ca81…`)
- **Repo references read:** `AGENTS.md`, `PUBLISHING.md`, `AGENT-PLAYBOOK.md`, `docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`, `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`, `.agent/architecture/deploy-paths.md`, `ops/ownership.json`.

## Root cause — why and how it broke

1. **300ms lone-human rescue debounce (PR `#12831`, commit `227c1be8cd2`, 2026-12-06):** Added event-driven rescue (`ServerTableEngine.noteSeatArrival` -> `noteLoneHumanSeated` -> `HorseFleetManager.rescueLoneHumanOnArrival`) with `LONE_HUMAN_RESCUE_DEBOUNCE_MS = 300` (**0.3 seconds**). `performLoneHumanRescue` did not even select `joined_at` from `table_seats`, seating a horse 300ms after a human sat at a new table.
2. **Unchecked periodic seeder and offer-claim bypasses:** Independently, `HorseFleetManager.seedTables` (30-second periodic sweep) and `HorseFleetManager.claimOfferedSeats` never checked how long the first human had been seated (`table_seats.joined_at`), allowing a horse to join in 1–30 seconds whenever a sweep ticked right after arrival.
3. **Exhaustive call-site trace:** Confirmed exactly three `this.seatHorse(` call sites exist in `HorseFleetManager.ts` (`performLoneHumanRescue`, `seedTables`, `claimOfferedSeats`). Dormant Lightning tables also enter through `HorseFleetManager` (while subsequent Lightning admissions are already paced at 70–90s in `fn_lightning_horse_admit_paced`). SNG/Spin default partner holds (`SEAT_FIRST_HUMAN_PARTNER_HOLD_MS`, 3–7 min) and explicit Heads-Up `play_anyone` modal selections remain unchanged.

## Hard-coded source fix

- **`server/src/services/HorseLoneTable.ts`:** Added single-source-of-truth floor and calculation helpers:
  - `NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS = 40_000`
  - `NEW_TABLE_HUMAN_JOIN_JITTER_MS = 15_000`
  - `newTableHorseJoinTargetDelayMs(tableId, anchorSeatedAtMs)`: deterministic FNV-1a spread in `[40_000, 55_000)` ms (always `>= 40_000`, avoiding a robotic 40.000s bell).
  - `newTableHorseJoinRemainingMs({ tableId, seats, horseIdSet, nowMs, fallbackSeatedAtMs })`: returns `0` when `humanCount === 0` or `horseCount > 0`; when `humanCount > 0 && horseCount === 0`, anchors on earliest readable human `joined_at` (falling back to `fallbackSeatedAtMs`, else failing closed with `40_000`), bounds future clock skew to `targetDelayMs`, and returns remaining milliseconds.
- **`server/src/services/HorseFleetManager.ts`:**
  - Raised `LONE_HUMAN_RESCUE_DEBOUNCE_MS` from `300` to `NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS` (`40_000`).
  - Added `loneHumanFirstSeenAt` per-table tracking (cleared on release and in `stop()`), `newTableJoinDelayRemaining(...)`, and `scheduleLoneHumanRescueTimer(...)` (coalescing bursts without resetting an armed >=40s timer and avoiding `loneHumanRescueInFlight` dropping follow-up reschedules).
  - Guarded all three cash-table `this.seatHorse(` call sites:
    1. `performLoneHumanRescue` — now selects `'user_id, seat_number, joined_at'`, enforces `newTableJoinDelayRemaining(...)`, and reschedules `remainingMs + 25` if called early.
    2. `seedTables` — checks `!queueOnly && this.newTableJoinDelayRemaining(...) > 0` right after `tableHeldByRetainedHand`, withholding with reason `new_table_human_join_delay`.
    3. `claimOfferedSeats` — accepts `joined_at?: string | null` on `allActiveSeats` and checks `this.newTableJoinDelayRemaining(...) > 0` before seating.
- **`server/src/cluster/cashSeatCommittedSignal.ts`:** Updated JSDoc comment to match the >=40s delay contract.
- **`server/src/engine/phase2-engine-hardening.test.ts`:** Updated lone-human rescue test to provide `joined_at`, assert `LONE_HUMAN_RESCUE_DEBOUNCE_MS >= 40_000`, verify 0 seats at `39_999 ms`, and verify 1 seat + wake once the `[40s, 55s)` window completes.

## Permanent hardening & regression proof

- **New law test:** `server/src/services/aHorseWaitsFortySecondsAtANewTable.law.test.ts` (registered in `docs/laws.d/server-src-services-aHorseWaitsFortySecondsAtANewTable.md`).
- **Pre-fix failure guarantee:** Against unmodified `origin/main` (`b183bcfd58d`), `LONE_HUMAN_RESCUE_DEBOUNCE_MS` was `300` (`< 40_000`), `performLoneHumanRescue` omitted `joined_at` and had 0/3 `this.seatHorse(` call sites guarded by `newTableJoinDelayRemaining`, and runtime direct `performLoneHumanRescue` at 10s seated immediately instead of waiting >=40s.
- **Post-fix local verification results:**
  - `npx vitest run src/services/aHorseWaitsFortySecondsAtANewTable.law.test.ts`: **9/9 passed** (constant floor, deterministic `[40s, 55s)` spread, earliest-human anchor, no delay once horse present, fail-closed null `joined_at` + future clock skew, source-level wiring check covering every `this.seatHorse(` call site, and fake-timer runtime enforcement at 10s / 39.999s / target).
  - 23 existing server suites (`phase2-engine-hardening.test.ts`, `HorseLoneTable.test.ts`, `TheTablesOpenAndCloseThemselves.law.test.ts`, `theFreezeIsTotal.law.test.ts`, `StableHandSeatingWiring.test.ts`, etc.): **420/420 passed**.
  - `cd server && npx tsc --noEmit`: **0 errors**.
  - Root `npx vitest run tests/law-registry.law.test.ts tests/server-test-determinism.law.test.ts`: **2,628/2,628 passed**.
  - `node scripts/ci/check-server-test-determinism.mjs`: **PASS** (2,991 files checked, 0 new violations).

## Remaining verification before completion

1. Push branch via `bash scripts/agent-push.sh` (full pre-push hook) and open PR with `Lane: table-engine`.
2. Wait for all required CI checks to pass and complete protected squash merge.
3. Track Backup certification (`backup-engine.yml`, `engine-release-prequalification.yml`) and staging (`stage-engine-release.yml`) for the exact merged SHA.
4. Wait for the next certified three-hourly engine cutover (`auto-deploy-hetzner.yml`) and verify live `https://engine.smarter.poker/health` reports a `releaseSha` containing this commit with `liveness = ok`.
