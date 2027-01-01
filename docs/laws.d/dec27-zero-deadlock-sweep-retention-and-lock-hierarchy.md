# tests/dec27-zero-deadlock-sweep-retention-and-lock-hierarchy.law.test.ts

- **Test:** `tests/dec27-zero-deadlock-sweep-retention-and-lock-hierarchy.law.test.ts`
- **Migration:** `supabase/migrations/20261227183500_zero_spawn_deadlock_bounded_mirrors_sweep_idle.sql`
- **Date:** 2026-12-27

## Why this law exists

Following the Wave 0 fixes (`20261227033500`), production telemetry still showed three recurring root causes:

1. **Last remaining deadlock in production (5/24h):** `public.fn_ca_retire_welcome_certification_club` called `board_leases` / `board_origins` / `board_games` (locking `public.clubs`) before `fn_ca_prepare_unused_welcome_certification_schedule_spawns` locked `public.tournament_schedule_spawns`, forming an AB-BA cycle with concurrent `UPDATE public.tournament_schedule_spawns` -> `fn_guard_retired_club_mutation()` -> `public.clubs FOR KEY SHARE`.
2. **Retention cron 10s statement timeouts (3x/12h):** `smarter_private.reconcile_stale_operational_alert_mirrors`'s `v_twins` `named` CTE joined open `(source, alertname)` pairs against every historical `resolved` row in `public.operational_alert_events` with no `last_received_at` lower bound.
3. **Promo sweep 15s budget burn every 10 minutes:** `public.sp_ca_promo_profit_hourly_sweep` skipped confirmed-idle accounts without advancing a check timestamp, leaving them pinned at the front of `ORDER BY last_swept_at NULLS FIRST` on every 10-minute run.

## What it enforces

1. `public.fn_ca_retire_welcome_certification_club` locks `public.tournament_schedule_spawns ORDER BY s.id FOR UPDATE` before calling `fn_ca_prepare_unused_welcome_certification_board_leases`.
2. `smarter_private.reconcile_stale_operational_alert_mirrors` bounds its `named` CTE join by `r.last_received_at >= open_names.min_received_at - interval '1 hour'` (driving `idx_operational_alert_events_source_alert_last_received`).
3. `public.sp_ca_promo_profit_hourly_sweep` stamps `last_checked_at` on confirmed-idle accounts (without mutating `last_swept_at`), skips non-`obvious_stale` accounts checked within 10 minutes, and rotates fairly by `COALESCE(s.last_checked_at, s.last_swept_at) NULLS FIRST`.
4. Repo-wide canonical hand-path lock hierarchy: any function in `public` or `smarter_private` that locks both `public.tables` (or `fn_ca_f06_share_table_lane`) and `public.hand_atomic_commits FOR UPDATE` must acquire the table lane first.
