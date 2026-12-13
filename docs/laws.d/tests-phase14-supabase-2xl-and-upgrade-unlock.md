# tests/phase14-supabase-2xl-and-upgrade-unlock.law.test.ts

Guards Phase 14 Supabase 2XL compute and Postgres 17.12 upgrade unlock migration dropping obsolete cron health views (v_system_health_cron, ops.cron_health), guarded drop of dead idx_ca_union_rake_attr_basis, and staggering/widening 24 active non-tournament pg_cron schedules via cron.alter_job while preserving pinned indexes, active job count, and migration hygiene invariants.
