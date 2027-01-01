# tests/wave3-promo-watch-and-owner-sms.law.test.ts

Locks in the Wave 3 non-engine operational hardening migration (`20270101014134_wave3_promo_index_watch_health_and_owner_sms_guard.sql`):

1. **Open promo grant covering index**: `public.ca_promo_play_through_grants (user_id, club_id) INCLUDE (cycle_started_at, granted_at) WHERE closed_at IS NULL` is built `CONCURRENTLY` and verified `indisvalid` so `fn_low_chips_candidates(uuid)` uses an index-only lookup for open human grants.
2. **Fleet health telemetry columns**: `public.fn_ca_minute_watch_health_summary()` reports `slow_watches` (`last_duration_ms > 5000` using real `smarter_private.dispatcher_step_telemetry` columns `last_ran_at`, `last_ok_at`, `last_error`) and `failing_cron_jobs` (`>= 3` consecutive failed runs in `cron.job_run_details` over 24h) and requires both to be empty for `ok = true`.
3. **Database-level owner SMS immunity**: `public.fn_sms_receipt_suppresses_refused_number()` exempts `+17088863172` and `OWNER_USER_ID` (`47965354-0e56-43ef-931c-ddaab82af765`) from `smarter_private.sms_suppressed_numbers` insertion and `fn_sms_scrub_number` profile scrubbing while preserving normal suppression for non-owner numbers.
4. **Non-engine classification**: Remains strictly non-engine (`isNonEngineMigration = true`, `engineObjectsChanged = []`).
