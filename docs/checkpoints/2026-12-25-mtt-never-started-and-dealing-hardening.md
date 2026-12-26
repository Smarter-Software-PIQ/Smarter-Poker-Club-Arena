# Task Checkpoint: MTT Satellite Start Refusal, Early-Finish Settlement, Overlay Cover, Boot Metrics & Owner Alert Hardening

- **Date**: 2026-12-25
- **Operation Owner**: Antigravity (`3f5bf7f4-04ef-4af5-a84a-950a4d0719be`)
- **Owned SSD2 Worktree**: `/Volumes/SmarterWork/agent-work/extreme-capacity/agy-mtt-start-hardening-3f5bf7f4/agy-3f5bf7f4`
- **Owned Private TMPDIR**: `/Volumes/SmarterWork/agent-work/extreme-capacity/agy-mtt-start-hardening-3f5bf7f4/tmp`
- **Branch**: `agent/agy-3f5bf7f4/fix/mtt-never-started-and-dealing-hardening`
- **Base `origin/main` Revision**: `ecf265f3c061eaa10fc1b7ceb7ae166df4fca4e8`
- **Policy Reading Receipt**:
  - Policy version: `2.9` (September 17, 2026; storage amended November 9, 2026; live verification November 1, 2026; self-alarm November 27, 2026)
  - Canonical `/Users/smarter.poker/Documents/agent-policy.mjs read` + portable `node docs/agent-policy/agent-policy.mjs read` verified at task start (`2026-12-25T19:07:22Z`) and on resumption (`2026-12-25T19:19:50Z`), `manifestSHA256: dc5f397ae48569c86bcdfd7597f51705d5f42af82e903aa4c712f5371e14d038`.

---

## 1. Live Incident & Scope

- **Owner Notification**: `609ab3c5-4502-4d85-b50f-dcb508fcde12` (`2026-12-25T17:31:06.204357Z`), title `"Tables Have Stopped Dealing"`, message `"1 MTT(s) past their start time and never started 1 more of this kind since the last alert."`
- **Operational Alert Events**:
  - `463943` (`MttStartedLate`, `17:21:06Z`), `463945` (`TournamentNeverStarted`, `17:31:06Z`);
  - `463958` & `463959` (`resolved` at `19:01:06Z`, 35 seconds after the `19:00:31Z` 3-hourly engine cutover);
  - `463960` (`MttStartedLate`, `19:02:36Z`) & `463963` (`TournamentNeverStarted`, `19:06:36Z`, re-fired 5 minutes later while the event was still unstarted).
- **Stuck Live Event**: `4522f699-8c6e-41bc-8751-004cf0085d4b` (`"Satellite Into Sunday 200 Deep Stack"`, Midway Union `fade0000-0000-0000-0000-000000000001`, `start_time: 2026-12-25T17:15:00Z`, `format_contract: mtt-v2`, `variant: satellite`, `tournament_type: MTT`, `satellite_seats: 3`, target `62a564de-12ca-4dfa-9b01-9bb4bbfec898` `"Sunday 200 Deep Stack"` at `180 + 20 = 200.00` ticket value => `600.00` advertised seat promise, `19` entrants at `22.50 + 2.50` => `prize_pool: 427.50`, `late_reg_levels: 9`, `rebuy_levels: 12`, `is_rebuy: true`, `is_reentry: true`, `add_on_available: true`).
- **Assignment & Exclusions**:
  - Fix the primary root cause and every similar or connected failure mode across SQL and engine source code with 100% hard-coded authoritative fixes (zero manual DB edits, zero runtime hotfixes, zero background watchers/cron/repair loops, zero tournament-start holds).
  - Audit each fix at close-out: why and how it broke, what guard was missing, and add permanent hardening so the class of regression cannot recur.

---

## 2. Close-Out Audit of All Six Root-Cause Fixes & Permanent Hardening

### Fix 1: Deferred-Funding Guaranteed-Seat Satellites Refused at Start (`TournamentNeverStarted`)

- **Authoritative Owner**: `public.trg_capture_satellite_economics_on_start()` in `supabase/migrations/20261225192630_satellite_start_close_early_finish_overlay_and_alert_hardening.sql`.
- **Why & How It Broke (Regression Mechanism)**:
  - Migration `20260908042300_a_satellite_finish_pays_one_frozen_entitlement_plan.sql` created `zzzz_capture_satellite_economics_on_start` (`trg_capture_satellite_economics_on_start()`), running right after `zz_ca_fund_overlay_on_lock` (`fn_ca_fund_overlay_on_lock()`) on `UPDATE public.tournaments SET status = 'RUNNING'`. At that time `fn_ca_fund_overlay_on_lock()` funded guaranteed satellite seats at start, so `trg_capture_satellite_economics_on_start()` asserted `round(COALESCE(NEW.prize_pool, 0), 2) >= v_required`.
  - Migration `20261114161610_a_guarantee_moves_no_chips_until_every_entry_window_closes.sql` changed `fn_ca_fund_overlay_on_lock()` to defer guaranteed-seat overlay funding until entry close (`fn_ca_fund_satellite_seats_at_close_locked`) whenever a satellite has a post-start entry period (`COALESCE(NEW.late_reg_levels, NEW.rebuy_levels, 0) > 0 OR COALESCE(NEW.late_reg_mins, 0) > 0 OR COALESCE(NEW.is_rebuy, false) OR COALESCE(NEW.is_reentry, false) OR COALESCE(NEW.add_on_available, false)`), **without updating `trg_capture_satellite_economics_on_start()`**.
  - Consequently, every `startTournament()` attempt on `4522f699` rolled back with `check_violation`: `satellite cannot start: funded pool 427.50 is below advertised seat promise 600.00`.
- **Why Existing Tests Missed It**:
  - `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` attached `zz_ca_fund_overlay_on_lock` in its scratch PostgreSQL database, omitting the companion `zzzz_capture_satellite_economics_on_start` trigger from `20260908042300`.
- **Hard-Coded Fix & Permanent Hardening**:
  - `trg_capture_satellite_economics_on_start()` now evaluates the exact same 5-clause post-start entry deferral predicate as `fn_ca_fund_overlay_on_lock()`. Immediate-close satellites (`NOT v_defers_seat_funding`) retain their start-time funding refusal; deferred satellites start cleanly and record `funded_source_pool = NULL` when `prize_pool < v_required` (satisfying `tournament_satellite_economic_snapshots_check2`).
  - `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` now attaches `zzzz_capture_satellite_economics_on_start`, reproduces the exact `427.50 < 600.00` failure before `20261225192630`, and proves both deferred-start and immediate-close start-refusal after.
  - `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts` pins all 5 deferral clauses across both trigger functions so they can never diverge again.

### Fix 2: Early-Decided Deferred Satellites Unable to Finalize/Fund Their Pool at Settlement

- **Authoritative Owners**: `public.fn_apply_prize_guarantee(uuid, text)`, `public.fn_ca_fund_satellite_seats_at_close_locked(uuid)`, and `public.fn_settle_satellite_tournament(uuid, uuid)` in `supabase/migrations/20261225192630_satellite_start_close_early_finish_overlay_and_alert_hardening.sql`.
- **Why & How It Broke**:
  - Migration `20261114161610` exempted terminal settlement authorities from `NOT fn_ca_guarantee_entry_period_ended(p_tournament_id)` when a tournament finishes down to one winner before its entry/rebuy/add-on clock expires, **naming only two of the three settlement authorities** (`'engine.fn_settle_tournament_places'` and `'engine.fn_settle_tournament_final_table_deal'`) and omitting `'engine.fn_settle_satellite_tournament'`.
  - In addition, `fn_ca_fund_satellite_seats_at_close_locked(uuid)` checked `fn_ca_guarantee_entry_period_ended(p_tournament_id)` directly without honoring the transaction-scoped `ca.guarantee_entry_period_ended` marker set by `fn_apply_prize_guarantee`, and `fn_settle_satellite_tournament(uuid, uuid)` never finalized an unfinalized pool before `fn_settle_satellite_tournament_pre_money_path_gate` demanded `prize_pool_finalized = true`.
- **Why Existing Tests Missed It**:
  - Case #4 of `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` tested early finish only with `'engine.fn_settle_tournament_places'`, never with a satellite.
- **Hard-Coded Fix & Permanent Hardening**:
  - `fn_apply_prize_guarantee` admits all three terminal settlement authorities; `fn_ca_fund_satellite_seats_at_close_locked` honors `current_setting('ca.guarantee_entry_period_ended', true) = p_tournament_id::text`; and `fn_settle_satellite_tournament` acquires `fn_ca_lock_settlement_lane_for_satellite_finish` (G shared, F exclusive, T(min) & T(max) exclusive, target-before-source row order) and invokes `fn_finalize_tournament_entry_pool_locked(p_tournament_id, 'engine.fn_settle_satellite_tournament', 'immediate')` atomically inside the settlement transaction ONLY when the `RUNNING` satellite has bust down to 1 live survivor matching `p_observed_winner_id` with zero unresolved statuses. While >= 2 survivors remain with entry open, early settlement is still refused.
  - Proved on real isolated PostgreSQL in `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` (Case #7) and pinned by `tests/a-guarantee-moves-no-chips-until-entry-closes.law.test.ts` + `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

### Fix 3: Cohort Satellites Busting to 1 Survivor While `entry_open` Freezing Table Without Settling (`MttPlayStopped`)

- **Authoritative Owner**: `server/src/tournament/TournamentManagerEliminations.ts`.
- **Why & How It Broke**:
  - 94.7% (`523 / 552`) of MTT satellites on the platform are cohort satellites (`format_contract = 'mtt-v2'`) with 9-12 levels of late registration, rebuys, and add-on.
  - While `prize_pool_finalized = false`, `fn_get_satellite_qualifier_state` returns `{ state: 'entry_open' }`, and `checkSatelliteQualifierCompletion()` returns `'continue'` so tables do not park far from the bubble.
  - However, `finishStage` in `runEliminationSweep` (`TournamentManagerEliminations.ts` line 2223) unconditionally executed `if (satelliteFinish === 'continue') { ... break finishStage; }`, skipping the `remainingCount <= 1` check and `finishTournament(winner.user_id)`! Any cohort satellite busting down to 1 survivor before Level 11/12 add-on close sat frozen with 1 lone player at an undealable table for up to 30+ minutes.
- **Why Existing Tests Missed It**:
  - Unit tests called `checkSatelliteQualifierCompletion()` directly on `entry_open` without running `runEliminationSweep` down to `remainingPlaying = 1`.
- **Hard-Coded Fix & Permanent Hardening**:
  - `TournamentManagerEliminations` tracks `this.lastSatelliteQualifierEntryOpen = answer.state === 'entry_open'` and only breaks out of `finishStage` on `satelliteFinish === 'continue' && !this.lastSatelliteQualifierEntryOpen`. When `entry_open` and `remainingCount > 1`, play continues untouched; when `remainingCount <= 1`, `finishStage` calls `finishTournament(winner.user_id)` immediately.
  - Covered by `server/src/tournament/anEarlyDecidedSatelliteFinishesBeforeEntryClose.test.ts` and pinned by `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

### Fix 4: Pre-Start & Late-Registration Horse Overlay Protection Blind to Guaranteed-Seat MTT Satellites

- **Authoritative Owners**: `public.fn_overlay_at_risk(uuid)` in `20261225192630_...sql` and `server/src/services/HorseOverlayGuard.ts`.
- **Why & How It Broke**:
  - Guaranteed-seat satellites store `guaranteed_prize = 0.00` and `satellite_seats > 0` (promising `satellite_seats * (target.buy_in_amount + target.buy_in_fee)` against `t.prize_pool`, where each entrant contributes `t.buy_in_amount` excluding `t.buy_in_fee`).
  - Both `fn_overlay_at_risk(uuid)` and `HorseOverlayGuard.ts` (`overlayGuardHosts`, `lateRegisterHorsesOnce`, `reportFundedOverlaysOnce`, `checkGuaranteeSupplyOnce`) filtered strictly on `guaranteed_prize > 0`, making pre-start top-up, late-reg `overlayCover` / `closing` rescue, house-overlay reporting, and hourly fleet supply checks blind to every guaranteed-seat satellite (explaining why `4522f699` arrived at start with 19 entrants instead of `ceil(600 / 22.50) = 27`).
- **Why Existing Tests Missed It**:
  - Overlay risk and rescue tests covered cash-guarantee freezeouts and bounty MTTs (`guaranteed_prize > 0`), never a `satellite_seats > 0` MTT satellite.
- **Hard-Coded Fix & Permanent Hardening**:
  - `fn_overlay_at_risk(uuid)` computes `sat.seat_promise` for MTT (`mtt-v1`, `mtt-v2`) satellites (excluding `sng-v1` seat-first SNGs) and uses `ceil(GREATEST(guaranteed_prize, seat_promise) / nullif(buy_in_amount, 0))` for `entries_needed`.
  - `HorseOverlayGuard.ts` resolves target ticket values via `resolveSatelliteSeatPromises` across host discovery, late-reg `overlayCover` / `closing` rescue, `reportFundedOverlaysOnce`, and `checkGuaranteeSupplyOnce` (making zero extra DB queries when no `satellite_seats > 0` row is present).
  - Verified on real PostgreSQL in `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` (Case #8) and in `server/src/services/aSatelliteSeatPromiseIsGuardedAndMetricsNeverInventZero.test.ts`.

### Fix 5: Cold-Boot `TournamentMetrics` Starvation & Invented Zero Counts Falsely Resolving Active Alerts on Engine Cutovers

- **Authoritative Owner**: `server/src/services/TournamentMetrics.ts`.
- **Why & How It Broke**:
  - Observed live on `2026-12-25` at `19:00:31Z -> 19:01:06Z -> 19:06:36Z`: on every 3-hourly engine cutover, `TournamentMetrics.start()` queued its initial `refresh()` inside the 4-slot `BackgroundDatabaseBulkhead` behind dozens of boot `HorseFleet` and `ScheduledTournament` queries. When Prometheus scraped `/metrics` before that queued refresh completed (`snapshot.collectedAt === 0`), `toPrometheus()` withheld `poker_mtt_late_*` samples (`latenessKnown = false`) **yet emitted invented `0`s for `poker_tournaments_overdue_start` and the other 7 `snapshot` DB count gauges**, falsely resolving `TournamentNeverStarted` (`463959`) and re-firing 5 minutes later (`463963`).
- **Why Existing Tests Missed It**:
  - `TournamentLaunchLateness.test.ts` asserted no sample before `collectedAt > 0` for `poker_mtt_late_*`, whereas `tournamentsAreObservable.law.test.ts` only asserted that gauge names/`# HELP`/`# TYPE` and loud `stale_seconds` (`86400`) were present before `collectedAt > 0`.
- **Hard-Coded Fix & Permanent Hardening**:
  - `TournamentMetrics.refresh()` runs its one-time cold-boot prime read (`this.snapshot.collectedAt === 0 && this.lateness.collectedAt === 0`) via `runOutsideBackgroundDbLane` so boot counts populate immediately in ~50 ms, while keeping periodic 60s refreshes inside `runInBackgroundDbLane('TournamentMetrics', ...)`.
  - `TournamentMetrics.toPrometheus()` withholds uncollected DB count samples until `snapshot.collectedAt !== 0` (still emitting `# HELP`, `# TYPE`, `poker_tournaments_owned`, `poker_tournament_fleet_unserved 0`, and `poker_tournament_metrics_stale_seconds 86400`), eliminating invented boot zeroes forever.
  - Covered by `server/src/services/aSatelliteSeatPromiseIsGuardedAndMetricsNeverInventZero.test.ts` and pinned by `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

### Fix 6: Run-On Sentence in Owner Alert Notifications (`fn_ca_a_real_alert_reaches_the_owner`)

- **Authoritative Owner**: `public.fn_ca_a_real_alert_reaches_the_owner()` in `supabase/migrations/20261225192630_...sql`.
- **Why & How It Broke**:
  - Alertmanager summaries (e.g. `"1 MTT(s) past their start time and never started"`) carry no trailing period, and `[tournament 4522f699]` entity tags also end with `]`. `fn_ca_a_real_alert_reaches_the_owner()` concatenated `format(' %s more of this kind since the last alert.', v_state.held_since_page)` directly with only a space, producing the confusing run-on owner message `"1 MTT(s) past their start time and never started 1 more of this kind since the last alert."`
- **Hard-Coded Fix & Permanent Hardening**:
  - `fn_ca_a_real_alert_reaches_the_owner()` computes `v_held_suffix` with a leading `.` whenever `v_summary` is non-empty and does not already end in `.`, `!`, or `?`, applying `v_summary || v_held_suffix` consistently to both `fn_raise_notification` (bell) and `fn_send_message_once` (Messenger, preserving `OWNER_PAGE_REACHES_MESSENGER_20261225`).
  - Pinned by `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

---

## 3. SQL Pre-Image / Post-Image MD5 Receipt (`20261225192630`)

| Function Signature                                        | Production Pre-Image MD5           | Verified Post-Image MD5            | ACL                                             |
| --------------------------------------------------------- | ---------------------------------- | ---------------------------------- | ----------------------------------------------- |
| `public.trg_capture_satellite_economics_on_start()`       | `9a39bb425387ade0232c76f78267d598` | `2f4ee3c11a63b27665c9fe4a0204bc29` | `{postgres=X/postgres}`                         |
| `public.fn_apply_prize_guarantee(uuid,text)`              | `e4af2ae76eff01e45cb80729e2e3ac46` | `74a00d8543096a8237be11275148796c` | `{postgres=X/postgres,service_role=X/postgres}` |
| `public.fn_ca_fund_satellite_seats_at_close_locked(uuid)` | `88abb3b6e51ef1b753e295dd07b24caa` | `f461522730a36affc6a6244c107336e9` | `{postgres=X/postgres}`                         |
| `public.fn_settle_satellite_tournament(uuid,uuid)`        | `5537ad0729a9a2cd9d14c961de5fcee2` | `a67799d9bfcb8ce412a4ac9c8e57278b` | `{postgres=X/postgres,service_role=X/postgres}` |
| `public.fn_overlay_at_risk(uuid)`                         | `c67cf06323b076c2daa51c8aec66c7b2` | `0241f065accba286d4e2aa0a9301c3df` | `{postgres=X/postgres,service_role=X/postgres}` |
| `public.fn_ca_a_real_alert_reaches_the_owner()`           | `81ff25ad9fdfe8ea86e5374859fe50c9` | `b6900183df85c5e962387f3fcc0db769` | `{postgres=X/postgres,service_role=X/postgres}` |

---

## 4. Delivery & Verification State Tracking

- **Implemented**: Yes (SQL migration `20261225192630` + 3 engine files).
- **Tested & Hardened Locally**: Yes (`npx tsc --noEmit` root + `server/`; `node scripts/ci/check-migration-preimage-collisions.mjs` OK across 1,088 migrations; `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` real PostgreSQL fail-before/pass-after proof; 9 root law/PG vitest suites [3,295 tests] + 18 `server/` vitest suites [205 tests] all green).
- **Pushed / PR / CI**: In progress.
- **Merged**: Pending.
- **Database Migration Installed & Read Back Live**: Pending.
- **Live Incident `4522f699` Started & Dealing Verified**: Pending.
- **Engine Cutover Staged / Activated**: Pending (next scheduled 3-hourly cutover window `16:00 America/Chicago` / `22:00 UTC`).
