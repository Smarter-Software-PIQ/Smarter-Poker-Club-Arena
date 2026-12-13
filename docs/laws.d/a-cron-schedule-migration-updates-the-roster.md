# tests/a-cron-schedule-migration-updates-the-roster.law.test.ts

Every migration from 2026-12-12 onward that schedules a `pg_cron` job via `cron.schedule(` must add the job to `docs/attestation/cron-roster.tsv` and update `ACTIVE_JOBS` in `tests/the-scheduled-work-roster-is-pinned.law.test.ts` in the same PR. Added after `pg_cron` jobs scheduled between 2026-12-06 and 2026-12-11 drifted the active count (`190 -> 196`) without updating the pinned roster, turning `.github/workflows/cron-health.yml` red.
