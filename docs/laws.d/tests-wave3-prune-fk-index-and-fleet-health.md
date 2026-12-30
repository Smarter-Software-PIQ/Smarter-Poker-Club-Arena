# tests/wave3-prune-fk-index-and-fleet-health.law.test.ts

Locks in the Wave 3 non-engine operational hardening migration (`20261230213000_wave3_prune_fk_index_low_chips_and_fleet_health.sql`):

1. **Prune FK index**: `operational_source_intake.deliveries(inbox_event_id)` must remain concurrently indexed (with `indisvalid` verification) so `public.fn_ca_prune_archived_alert_mirrors` never regresses into a 28.5s full sequential scan of the 35 MB deliveries table on every deleted row.
2. **Low-chips open-grant user index**: `public.ca_promo_play_through_grants(user_id, club_id) INCLUDE (cycle_started_at, granted_at) WHERE closed_at IS NULL` prevents `public.fn_low_chips_candidates(uuid)` from scanning all 18k+ horse and human open promo grants on every run.
3. **Fleet-wide health summary**: `public.fn_ca_minute_watch_health_summary()` must report `slow_watches` (`last_duration_ms > 5000`) and `failing_cron_jobs` (`>= 3` consecutive failed runs in `cron.job_run_details` over the last 24h) and require both to be empty for `ok = true`.
4. **Non-engine classification**: The migration must remain strictly non-engine (`isNonEngineMigration = true`, `engineObjectsChanged = []`).
