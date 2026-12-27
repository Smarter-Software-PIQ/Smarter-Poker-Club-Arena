# Task Checkpoint: MTT Satellite Start Refusal, Early-Finish Settlement, Dealing Freeze Guards, Overlay Cover, Boot Metrics & Owner Alert Hardening

- **Date**: 2026-12-25 / 2026-12-26 UTC
- **Operation Owner**: Antigravity (`3f5bf7f4-04ef-4af5-a84a-950a4d0719be`)
- **Owned SSD2 Worktree**: `/Volumes/SmarterWork/agent-work/extreme-capacity/agy-mtt-start-hardening-3f5bf7f4/agy-3f5bf7f4`
- **Owned Private TMPDIR**: `/Volumes/SmarterWork/agent-work/extreme-capacity/agy-mtt-start-hardening-3f5bf7f4/tmp`
- **Branch**: `agent/agy-3f5bf7f4/fix/mtt-never-started-and-dealing-hardening`
- **Pull Request**: `#14495` (`https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/pull/14495`)
- **Policy Reading Receipt**:
  - Policy version: `2.9` (September 17, 2026; storage amended November 9, 2026; live verification November 1, 2026; close-out audit November 24, 2026; self-alarm November 27, 2026)
  - Canonical `/Users/smarter.poker/Documents/agent-policy.mjs read` + portable `node docs/agent-policy/agent-policy.mjs read` verified at task start (`2026-12-25T19:07:22Z`), first resumption (`2026-12-25T19:19:50Z`), post-compaction resumption (`2026-12-26T02:47:48.369Z`), pre-test resumption (`2026-12-26T03:06:36.250Z`), post-restart resumption (`2026-12-26T14:29:51.819Z`), pre-push compaction resumption (`2026-12-26T15:10:26.266Z`), host-restart resumption (`2026-12-26T19:04:44.673Z`), and final pre-push compaction resumption (`2026-12-27T00:35Z`), `manifestSHA256: dc5f397ae48569c86bcdfd7597f51705d5f42af82e903aa4c712f5371e14d038`.

---

## 1. Live Incident & Scope

- **Owner Notification**: `609ab3c5-4502-4d85-b50f-dcb508fcde12` (`2026-12-25T17:31:06.204357Z`), title `"Tables Have Stopped Dealing"`, message `"1 MTT(s) past their start time and never started 1 more of this kind since the last alert."`
- **Operational Alert Events**:
  - `463943` (`MttStartedLate`, `17:21:06Z`), `463945` (`TournamentNeverStarted`, `17:31:06Z`);
  - `463958` & `463959` (`resolved` at `19:01:06Z`, 35 seconds after the `19:00:31Z` 3-hourly engine cutover);
  - `463960` (`MttStartedLate`, `19:02:36Z`) & `463963` (`TournamentNeverStarted`, `19:06:36Z`, re-fired 5 minutes later while the event was still unstarted).
- **Stuck Live Event**: `4522f699-8c6e-41bc-8751-004cf0085d4b` (`"Satellite Into Sunday 200 Deep Stack"`, Midway Union `fade0000-0000-0000-0000-000000000001`, `start_time: 2026-12-25T17:15:00Z`, `format_contract: mtt-v2`, `variant: satellite`, `tournament_type: MTT`, `satellite_seats: 3`, target `62a564de-12ca-4dfa-9b01-9bb4bbfec898` `"Sunday 200 Deep Stack"` at `180 + 20 = 200.00` ticket value => `600.00` advertised seat promise, `19` entrants at `22.50 + 2.50` => `prize_pool: 427.50`, `late_reg_levels: 9`, `rebuy_levels: 12`, `is_rebuy: true`, `is_reentry: true`, `add_on_available: true`).
- **Assignment & Exclusions**:
  - Fix the primary root cause and every similar or connected tournament-start, early-finish settlement, dealing-freeze, overlay-coverage, boot-metric, and owner-alert failure mode across authoritative SQL and engine source code with 100% hard-coded fixes (zero manual DB row edits, zero runtime hotfixes, zero background watchers/cron/repair loops, zero tournament-start holds).
  - Perform a complete close-out audit per fix (`AGENT-PLAYBOOK.md` "Close out a set of fixes"): verify each fix sits in its owning source, prove fail-before / pass-after regressions, document why and how each broke and what guard was missing, and add permanent build-failing hardening.

---

## 2. Close-Out Audit of All Eleven Root-Cause Fixes & Permanent Hardening

### Fix 1: Deferred-Funding Guaranteed-Seat Satellites Refused at Start (`TournamentNeverStarted`)

- **Authoritative Owner**: `public.trg_capture_satellite_economics_on_start()` in `supabase/migrations/20261225192630_satellite_start_close_early_finish_overlay_and_alert_hardening.sql`.
- **Why & How It Broke**:
  - Migration `20260908042300_a_satellite_finish_pays_one_frozen_entitlement_plan.sql` created `zzzz_capture_satellite_economics_on_start` (`trg_capture_satellite_economics_on_start()`), running right after `zz_ca_fund_overlay_on_lock` (`fn_ca_fund_overlay_on_lock()`) on `UPDATE public.tournaments SET status = 'RUNNING'`. At that time `fn_ca_fund_overlay_on_lock()` funded guaranteed satellite seats at start, so `trg_capture_satellite_economics_on_start()` asserted `round(COALESCE(NEW.prize_pool, 0), 2) >= v_required`.
  - Migration `20261114161610_a_guarantee_moves_no_chips_until_every_entry_window_closes.sql` changed `fn_ca_fund_overlay_on_lock()` to defer guaranteed-seat overlay funding until entry close (`fn_ca_fund_satellite_seats_at_close_locked`) whenever a satellite has a post-start entry period (`COALESCE(NEW.late_reg_levels, NEW.rebuy_levels, 0) > 0 OR COALESCE(NEW.late_reg_mins, 0) > 0 OR COALESCE(NEW.is_rebuy, false) OR COALESCE(NEW.is_reentry, false) OR COALESCE(NEW.add_on_available, false)`), **without updating `trg_capture_satellite_economics_on_start()`**.
  - Every `startTournament()` attempt on `4522f699` rolled back with `check_violation`: `satellite cannot start: funded pool 427.50 is below advertised seat promise 600.00`.
- **Missing Guard**:
  - `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` attached `zz_ca_fund_overlay_on_lock` in scratch PostgreSQL without attaching `zzzz_capture_satellite_economics_on_start`.
- **Hard-Coded Fix & Permanent Hardening**:
  - `trg_capture_satellite_economics_on_start()` evaluates the exact same 5-clause post-start entry deferral predicate as `fn_ca_fund_overlay_on_lock()`, preserving start-time funding refusal for immediate-close satellites (`NOT v_defers_seat_funding`) while recording `funded_source_pool = NULL` when deferred below `v_required`.
  - `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` attaches `zzzz_capture_satellite_economics_on_start`, reproduces the `427.50 < 600.00` failure before `20261225192630`, and proves pass-after; `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts` pins all 5 deferral clauses across both functions.

### Fix 2: Early-Decided Single-Winner Satellites Unable to Finalize/Fund Their Pool (`receipt_version = 2`)

- **Authoritative Owners**: `public.fn_apply_prize_guarantee(uuid, text)`, `public.fn_ca_fund_satellite_seats_at_close_locked(uuid)`, and `public.fn_settle_satellite_tournament(uuid, uuid)` in `20261225192630_...sql`.
- **Why & How It Broke**:
  - Migration `20261114161610` exempted only `'engine.fn_settle_tournament_places'` and `'engine.fn_settle_tournament_final_table_deal'` from `NOT fn_ca_guarantee_entry_period_ended(p_tournament_id)`, omitting `'engine.fn_settle_satellite_tournament'`.
  - Furthermore, `fn_ca_fund_satellite_seats_at_close_locked(uuid)` re-checked `fn_ca_guarantee_entry_period_ended` directly without honoring `current_setting('ca.guarantee_entry_period_ended', true) = p_tournament_id::text`, and `fn_settle_satellite_tournament(uuid, uuid)` did not finalize an unfinalized 1-survivor pool before `fn_settle_satellite_tournament_pre_money_path_gate`.
- **Missing Guard**:
  - `aGuaranteeWaitsForEntryClose.pg.test.ts` tested early finish only with `'engine.fn_settle_tournament_places'`, never with a satellite.
- **Hard-Coded Fix & Permanent Hardening**:
  - `fn_apply_prize_guarantee` admits all three terminal settlement authorities; `fn_ca_fund_satellite_seats_at_close_locked` honors `ca.guarantee_entry_period_ended`; and `fn_settle_satellite_tournament` acquires `fn_ca_lock_settlement_lane_for_satellite_finish` and invokes `fn_finalize_tournament_entry_pool_locked(p_tournament_id, 'engine.fn_settle_satellite_tournament', 'immediate')` atomically when 1 live survivor remains.
  - Proved on real PostgreSQL in `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` (Case #7a) and pinned by `tests/a-guarantee-moves-no-chips-until-entry-closes.law.test.ts` + `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

### Fix 3: Early-Decided Multi-Seat Cohort Satellites Freezing on `entry_open` or Crashing `23514` When `field_size < seats` (`receipt_version = 3`)

- **Authoritative Owner**: `public.fn_get_satellite_qualifier_state(uuid)` in `20261225192630_...sql`.
- **Why & How It Broke**:
  - 94.7% (`523 / 552`) of MTT satellites on the platform are cohort satellites (`format_contract = 'mtt-v2'`) with 9-12 levels of late registration, rebuys, and add-on.
  - While `prize_pool_finalized = false`, `fn_get_satellite_qualifier_state` unconditionally returned `{ state: 'entry_open' }`, even when the entire field had already busted down to `1` lone survivor (`status = 'playing' AND chips > 0`) with zero unresolved hands or knockouts.
  - Routing an early-decided multi-seat cohort satellite (e.g., 3 guaranteed seats, 2 entrants where 1 busts early) through legacy `fn_settle_satellite_tournament` (`receipt_version = 2`) crashes with `23514` (`satellite % pool needs 3 ticket/remainder finishers but field has 2`) because only `receipt_version = 3` (`fn_materialize_satellite_entitlements_locked` + `fn_ca_settle_satellite_cohort`) clamps `ticket_award_count := LEAST(field_size, floor(pool / ticket_cost))` and attaches any excess remainder to slot `field_size`.
- **Missing Guard**:
  - Cohort satellite qualifier tests exercised `entry_open` only with `>= 2` active players, and our initial scratch stub for `fn_settle_satellite_tournament_pre_money_path_gate` omitted the real `23514` field-size check.
- **Hard-Coded Fix & Permanent Hardening**:
  - Inside `fn_get_satellite_qualifier_state(uuid)` (already holding `fn_ca_lock_satellite_answer_lane` plus target-then-source `FOR UPDATE`), when `NOT prize_pool_finalized` and the `RUNNING` cohort satellite has busted down to exactly `1` settled live survivor (`chips > 0`) with zero unresolved players, zero pending knockouts, and zero incomplete hand post-commits, `fn_get_satellite_qualifier_state` atomically calls `fn_finalize_tournament_entry_pool_locked(p_tournament_id, 'engine.fn_settle_satellite_tournament', 'immediate')` and falls straight through to `fn_materialize_satellite_entitlements_locked`:
    - When `full_ticket_count >= 2`, it returns `state: 'qualifying'` so `checkSatelliteQualifierCompletion()` settles the capped cohort via `requestSatelliteQualifierReceipt` (`receipt_version = 3`).
    - When `full_ticket_count < 2` (1-seat satellite), it returns `state: 'continuing'` with `full_ticket_count = 1`, which `checkSatelliteQualifierCompletion()` routes as `'legacy'` to `finishTournament(winner)` (`receipt_version = 2`).
  - Proved on real PostgreSQL (including the real `23514` gate check) in `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` (Case #7b) and in `server/src/tournament/anEarlyDecidedSatelliteFinishesBeforeEntryClose.test.ts`.

### Fix 4: Early-Decided Union Guaranteed MTTs Refused by `fn_ca_fund_union_guarantee_promo_locked`

- **Authoritative Owner**: `public.fn_ca_fund_union_guarantee_promo_locked(uuid)` in `20261225192630_...sql`.
- **Why & How It Broke**:
  - Migration `20261108041131_net_guarantee_coverage_and_union_promo_funding.sql` wired `fn_ca_fund_union_guarantee_promo_locked(p_tournament_id)` into `fn_apply_prize_guarantee` with an unconditional check: `IF public.fn_tournament_late_registration_open(t.id) THEN RAISE EXCEPTION 'guarantee promo cannot fund before registration closes'; END IF;`.
  - Migration `20261114161610` added `set_config('ca.guarantee_entry_period_ended', p_tournament_id::text, true)` in `fn_apply_prize_guarantee` for the terminal settlement authorities, **without updating `fn_ca_fund_union_guarantee_promo_locked` to honor that marker**. Because `fn_settle_tournament_places`, `fn_settle_tournament_final_table_deal`, and `fn_settle_satellite_tournament` all invoke `fn_apply_prize_guarantee` while `t.status = 'RUNNING'`, any Union-affiliated guaranteed MTT with `house_due > 0` that busted down to 1 winner before late registration closed rolled back settlement with `'guarantee promo cannot fund before registration closes'`.
- **Missing Guard**:
  - `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` stubbed `fn_ca_fund_union_guarantee_promo_locked` to `SELECT 0::numeric`.
- **Hard-Coded Fix & Permanent Hardening**:
  - `fn_ca_fund_union_guarantee_promo_locked(uuid)` now checks `fn_tournament_late_registration_open(t.id)` only when `COALESCE(current_setting('ca.guarantee_entry_period_ended', true), '') IS DISTINCT FROM p_tournament_id::text`.
  - `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` now installs the real `fn_ca_fund_union_guarantee_promo_locked` pre-image, proves fail-before (`guarantee promo cannot fund before registration closes`) prior to `20261225192630`, and proves exact `200.00` `net_guarantee_promo` funding after.

### Fix 5: Pre-Start & Late-Registration Horse Overlay Protection Blind to Guaranteed-Seat (and Dual-Guarantee) MTT Satellites

- **Authoritative Owners**: `public.fn_overlay_at_risk(uuid)` in `20261225192630_...sql` and `server/src/services/HorseOverlayGuard.ts`.
- **Why & How It Broke**:
  - Guaranteed-seat satellites store `satellite_seats > 0` (promising `satellite_seats * (target.buy_in_amount + target.buy_in_fee)` against `t.prize_pool`, where each entrant contributes `t.buy_in_amount` excluding `t.buy_in_fee`), often with `guaranteed_prize = 0.00` (or a smaller cash floor alongside `satellite_seats > 0`).
  - Both `fn_overlay_at_risk(uuid)` and `HorseOverlayGuard.ts` (`overlayGuardHosts`, `lateRegisterHorsesOnce`, `reportFundedOverlaysOnce`, `checkGuaranteeSupplyOnce`) checked only `guaranteed_prize > 0`.
- **Missing Guard**:
  - Overlay risk and late-reg rescue unit tests covered only cash-guarantee MTTs (`guaranteed_prize > 0, satellite_seats = 0`).
- **Hard-Coded Fix & Permanent Hardening**:
  - `fn_overlay_at_risk(uuid)` computes `sat.seat_promise` for MTT (`mtt-v1`, `mtt-v2`) satellites (excluding `sng-v1` seat-first SNGs) and uses `ceil(GREATEST(guaranteed_prize, seat_promise) / nullif(buy_in_amount, 0))`.
  - `HorseOverlayGuard.ts` resolves target ticket values via `resolveSatelliteSeatPromises` for all rows with `satellite_seats > 0` (making zero extra DB queries when none exist) and applies `Math.max(Number(guaranteed_prize) || 0, seatPromise)` across `lateRegisterHorsesOnce`, `reportFundedOverlaysOnce`, and `checkGuaranteeSupplyOnce`.
  - Verified on real PostgreSQL in `tests/unit/aGuaranteeWaitsForEntryClose.pg.test.ts` (Case #8) and in `server/src/services/aSatelliteSeatPromiseIsGuardedAndMetricsNeverInventZero.test.ts`.

### Fix 6: `ScheduledTournamentService` Spawning Unstartable `satellite_seats = NULL` Satellites When `satelliteSeats` Omitted

- **Authoritative Owner**: `server/src/services/ScheduledTournamentService.ts`.
- **Why & How It Broke**:
  - In `ScheduledTournamentService.ts` (`line 2367`), `clampInt(cfg.satelliteSeats ?? targetRecord.seatsAwarded, 1, 10000, 0)` used fallback `0` and converted `0 -> null`, inserting `satellite_seats = NULL` with `status = 'REGISTERING'`.
  - `trg_tournaments_publish_readiness` allows `incomplete` contracts on insert, whereas `trg_tournaments_start_readiness` (`fn_tournament_management_readiness_for_row`) requires `satellite_seats > 0` on every non-Diamond satellite at `REGISTERING -> RUNNING`, permanently refusing start with `55000: Tournament cannot start because its published contract is incomplete`.
- **Hard-Coded Fix & Permanent Hardening**:
  - `ScheduledTournamentService.ts` now defaults omitted `satelliteSeats` / `seatsAwarded` on scheduled satellites to `1` (`clampInt(..., 1, 10000, 1)`), matching `CreateTournamentModal.tsx` and `TournamentRecurringService.ts`. Pinned by `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

### Fix 7: Cold-Boot `TournamentMetrics` Starvation & Invented Zero Counts Falsely Resolving Active Alerts on Engine Cutovers

- **Authoritative Owner**: `server/src/services/TournamentMetrics.ts`.
- **Why & How It Broke**:
  - Observed live on `2026-12-25` at `19:00:31Z -> 19:01:06Z -> 19:06:36Z`: on engine cutover, `TournamentMetrics.start()` queued its initial `refresh()` inside the 4-slot `BackgroundDatabaseBulkhead` behind boot `HorseFleet` and `ScheduledTournament` queries. When Prometheus scraped `/metrics` before that first read completed (`snapshot.collectedAt === 0`), `toPrometheus()` withheld `poker_mtt_late_*` samples yet emitted invented `0`s for `poker_tournaments_overdue_start` and the other 7 `snapshot` gauges, falsely resolving `TournamentNeverStarted` (`463959`) and re-firing 5 minutes later (`463963`).
- **Hard-Coded Fix & Permanent Hardening**:
  - `TournamentMetrics.refresh()` runs its one-time cold-boot prime read via `runOutsideBackgroundDbLane` and `toPrometheus()` withholds uncollected DB count samples until `snapshot.collectedAt !== 0`.
  - Covered by `server/src/services/aSatelliteSeatPromiseIsGuardedAndMetricsNeverInventZero.test.ts` and pinned by `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

### Fix 8: Run-On Sentence in Owner Alert Notifications (`fn_ca_a_real_alert_reaches_the_owner`)

- **Authoritative Owner**: `public.fn_ca_a_real_alert_reaches_the_owner()` in `20261225192630_...sql`.
- **Why & How It Broke**:
  - Alertmanager summaries and `[tournament 4522f699]` entity tags carry no trailing period; concatenating `format(' %s more of this kind since the last alert.', v_state.held_since_page)` directly produced `"1 MTT(s) past their start time and never started 1 more of this kind since the last alert."`
- **Hard-Coded Fix & Permanent Hardening**:
  - `fn_ca_a_real_alert_reaches_the_owner()` prepends `.` to `v_held_suffix` whenever `v_summary` is non-empty and does not end in `.`, `!`, or `?`, on both `fn_raise_notification` (bell) and `fn_send_message_once` (Messenger, preserving `OWNER_PAGE_REACHES_MESSENGER_20261225`).

### Fix 9: `addOnDrainPending` / `pendingAddOnPeriod` Stranding Tournament Tables Parked Forever on DB Error or Maintenance Freeze

- **Authoritative Owners**: `server/src/tournament/TournamentManagerEliminations.ts` (`addOnStage`) and `server/src/tournament/TournamentManagerBase.ts` (`beginBreakCountdown`, `resumeFromBreak`, `resyncAddOnPeriodAfterMaintenanceThaw`).
- **Why & How It Broke**:
  - `triggerAddOnPeriod()` sets `this.addOnDrainPending = true`, stops the blind clock, and parks every table `untilResumed: true` before persisting `addon_period_triggered = true`.
  - If the DB write/read-back threw (which scheduled `requestUrgentEliminationSweepAfter(ADD_ON_RETRY_MS)`) or the last table parked during `isMaintenanceFrozen()`, `addOnPeriodTriggered` stayed `false` while `addOnDrainPending` stayed `true`, and neither `addOnStage`, `resumeFromBreak`, nor `resyncAddOnPeriodAfterMaintenanceThaw` ever called `triggerAddOnPeriod()` again. In addition, `beginBreakCountdown` cleared `this.pendingAddOnPeriod = false` even when `isMaintenanceFrozen()` caused `triggerAddOnPeriod()` to return immediately.
- **Hard-Coded Fix & Permanent Hardening**:
  - `addOnStage`, `resumeFromBreak`, and `resyncAddOnPeriodAfterMaintenanceThaw` now retry `triggerAddOnPeriod()` whenever `(addOnDrainPending || pendingAddOnPeriod) && !addOnPeriodTriggered && !prizePoolFinalized`, `beginBreakCountdown` preserves `pendingAddOnPeriod` while frozen, and `canStillResume` checks `!this.addOnDrainPending`.
  - Verified in `server/src/tournament/anEarlyDecidedSatelliteFinishesBeforeEntryClose.test.ts` and pinned by `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

### Fix 10: Lifecycle-Tracked `triggerAddOnPeriod` Dispatch on Synchronized Break Release & Mystery Bounty Sweep Club Recovery Verification

- **Authoritative Owner**: `server/src/tournament/TournamentManagerBase.ts` (`resumeFromBreak`, `registerEliminationScheduler`).
- **Why & How It Broke / Was Hardened**:
  - Synchronous break release (`resumeFromBreak`) must dispatch `triggerAddOnPeriod()` through `this.dispatchLifecycleCallback(...)` (matching `addon_drain_open_failed` at line 5400) so `drainLifecycleJobs()` tracks the persistence write across teardown (`TournamentLifecycleOwnership.guard.test.ts`), while `MysteryActivationCutoff.test.ts` verified `registerEliminationScheduler` (line 4350) already owns the single per-sweep `readTournamentClub(this.tournamentCache.club_id, lifecycle)` recovery without guessing `chips` from an unselected `fresh.club_id`.

### Fix 11: Bounty-Only PKO Already at Two Players When Entry/Add-On Closes Dealing Through Two Instead of Closing at Two

- **Authoritative Owner**: `server/src/tournament/TournamentManagerBase.ts` (`markPrizePoolFinalized`, `resumeFromBreak`, `finishAddOnBreak`).
- **Why & How It Broke**:
  - While `prizePoolFinalized === false`, a Bounty-Only PKO busting down to `2` players legitimately cannot close at two (a 3rd entrant can still register). When entry/add-on subsequently closed, `markPrizePoolFinalized()` only fenced/woke `this.isCohortSatellite()`, allowing `finishAddOnBreak` or the live table to deal a heads-up hand at `2` players before any sweep ran `closeBountyOnlyPkoAtTwo`.
- **Hard-Coded Fix & Permanent Hardening**:
  - `markPrizePoolFinalized()` now arms a bounded `pauseAfterHand(BOUNTY_ONLY_FINAL_TWO_PARK_MS, { beforeNextHand: true })` when a running Bounty-Only PKO has 1 table with `<= 2` occupied seats and wakes `requestUrgentEliminationSweepAfter(0)` immediately; `resumeFromBreak` and `finishAddOnBreak` also check `!this.bountyOnlyFinalTwoOwnsPause()`.
  - Verified in `server/src/tournament/anEarlyDecidedSatelliteFinishesBeforeEntryClose.test.ts` and pinned by `tests/a-deferred-satellite-starts-covers-and-settles-atomically.law.test.ts`.

### Supporting Blocker Fix (Recorded per Operating Law §1/§4): Pre-Push Migration Law Gate Table-Read Explosion & Serial USB Read Timeout

- **Demonstrated Task Blocker**: Four consecutive `scripts/agent-push.sh` runs timed out in `scripts/ci/check-new-migration-law-invariants.mjs` (`261s-348s` per file on USB SSD2) because `FN_REF_RE` matched bare table reads (`FROM public.tournament_players`, `FROM public.hand_atomic_commits`, `FROM public.tournament_escrow`) inside function bodies (selecting `215` corpus-wide law tests instead of the `56` routine-referencing law tests), and `readMigration()` in `tests/helpers/migrations.ts` issued `8,205` serial blocking `readFileSync` calls whenever a law scanned `migrationFiles()` without calling `latestDeclaring()` first.
- **Smallest Authoritative Correction**: `FN_REF_RE` requires `(?=\s*\()` on table-prefix stems (`hand|ca|atomic|prune|weekly|get|f06|original|tournament`) while keeping `CREATE_OBJ_RE` (`FUNCTION|PROCEDURE|VIEW`) and routine prefixes (`fn_|sp_|trg_|assert_|reliability_`), and `readMigration()` warms `contents` via the existing 16-way concurrent `migrationCorpus()` reader once a test exceeds 32 serial reads.

---

## 3. SQL Pre-Image / Post-Image MD5 Receipt (`20261226184500`)

Note: Fixes 1, 2, 7, and 8 (`trg_capture_satellite_economics_on_start`, `fn_apply_prize_guarantee`, `fn_ca_fund_satellite_seats_at_close_locked`, `fn_settle_satellite_tournament`, `fn_overlay_at_risk`, `TournamentMetrics.ts`, and `fn_ca_a_real_alert_reaches_the_owner`) were integrated onto `main` overnight in `#14530` (`084dd8711f0`, crediting `#14495`) and `#14565` (`7465fe6dca4`), after which live event `4522f699` started, finalized (`prize_pool = 1282.5`), and completed (`overdue_start = 0`). Reconciling onto `origin/main` preserves all 6 of those live functions (including `#14530`'s `P0407` bank-shortfall refusal and `#14525`/`#14565`'s `OWNER_ALERT_NAMES_ITS_GAME_20261225`) and ships `20261226184500_early_cohort_satellite_union_promo_and_dealing_hardening.sql` for the remaining 2 unpatched SQL authorities plus the 5 engine dealing/overlay/scheduler fixes (including removing `#14530`'s `lastSatelliteQualifierEntryOpen` `23514` crash path on multi-seat cohort satellites where `field_size < seats`):

| Function Signature                                     | Production Pre-Image MD5           | Verified Post-Image MD5            | ACL                                             |
| ------------------------------------------------------ | ---------------------------------- | ---------------------------------- | ----------------------------------------------- |
| `public.fn_ca_fund_union_guarantee_promo_locked(uuid)` | `23798a4253ba93f5e540fafb5ca7d43f` | `f6c46bd73753986a14567697b7252a6e` | `{postgres=X/postgres,service_role=X/postgres}` |
| `public.fn_get_satellite_qualifier_state(uuid)`        | `3d7d6152ba1406ba9865fa5450b5505f` | `2f2263eb3f689c294b8d36a68e70dfe3` | `{postgres=X/postgres,service_role=X/postgres}` |

---

## 4. Delivery & Verification State Tracking

- **Implemented**: Yes (`20261226184500_early_cohort_satellite_union_promo_and_dealing_hardening.sql` + 4 engine files + 6 test/law files reconciled cleanly onto `origin/main`).
- **Tested & Hardened Locally**: Verifying reconciled merge tree now before pushing to PR `#14495`.
- **Pushed / PR / CI**: PR `#14495` open; pushing reconciled merge commit next.
- **Merged**: Pending.
- **Database Migration Installed & Read Back Live**: Pending (`20261226184500`; `20261225182843` and `20261226045607` already verified live).
- **Live Incident `4522f699` Started & Dealing Verified**: Verified live (`status = 'COMPLETED'`, `prize_pool = 1282.5`, `prize_pool_finalized = true`, `fn_tournament_metrics` `overdue_start = 0`); final post-install readback of `20261226184500` pending.
- **Engine Cutover Staged / Activated**: Pending (staged on merge for certified Backup soak & scheduled 3-hourly cutover).
