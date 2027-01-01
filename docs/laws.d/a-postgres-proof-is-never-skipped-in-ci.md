# tests/a-postgres-proof-is-never-skipped-in-ci.law.test.ts

The CI runner moved to PostgreSQL 18 while tests listed versions up to 16 or 17, so their database proofs skipped or returned early and the job stayed green. An optional PostgreSQL proof finds its server through `tests/helpers/postgresBin.ts`: it reads the installed versions from the machine, prefers production's major version, and fails in CI when there is none. Outside CI a missing PostgreSQL still skips.
