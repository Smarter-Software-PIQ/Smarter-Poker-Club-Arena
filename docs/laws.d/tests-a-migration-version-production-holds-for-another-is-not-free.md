# tests/a-migration-version-production-holds-for-another-is-not-free.law.test.ts

A migration file a pull request adds or changes may not carry a version production's schema_migrations already records under another name (2026-12-18: 20261219002107 was production's scheduled_job_watch, so the stranded-anchor fix would have been skipped as ALREADY-APPLIED); the window rehearsal captures version|name rows and scripts/ci/check-migration-version-free-in-production.mjs refuses it before merge.
