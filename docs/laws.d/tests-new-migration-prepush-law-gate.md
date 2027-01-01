# tests/new-migration-prepush-law-gate.law.test.ts

`scripts/ci/check-new-migration-law-invariants.mjs` catches banned dashes and the other faults it can read in a new migration, in seconds. It ran in `.husky/pre-push` until 2026-12-27; since 2027-01-01 CI's first check runs it with `--house-rules` and an author runs the same command.

Since 2026-12-08 it also runs `migrationCostRisks` from `scripts/ci/migration-cost-shape.mjs` (the module CI's `tests/unit/aMigrationFitsTheInstallBudget.test.ts` and the applier use) on every new or modified migration and refuses the push with CI's exact reasons, so a probe that calls a watcher with `now()` is caught before the push instead of in the required check.
