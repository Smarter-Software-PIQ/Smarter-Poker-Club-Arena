# A scratch database never compiles a query (2026-12-31)

The client publication of `7eb0aede8` stopped because a test migration met its 8 s limit on a statement that takes about 10 ms. The servers our tests start had query compiling on; production has it off. With it on, the first costly-looking statement also loads a 120 MB library inside its own time limit.

`tests/helpers/scratchPostgres.ts` now starts every server with `jit=off`. No time limit was changed and nothing is retried. Law: `tests/a-scratch-database-never-compiles-a-query.law.test.ts`. Measurements: `docs/production-alerts/evidence/scratch-database-compiles-queries/`.
