# tests/no-pg-timezone-names-in-row-validators.law.test.ts

Prevents public.fn_schedule_time_zone_is_known and post-2026-12-08 row-level CHECK constraints or trigger functions in supabase/migrations from scanning pg_catalog.pg_timezone_names, which caused the 2026-12-08 12 s transaction_timeout incident across 135+ tournament_schedules rows.
