# tests/a-lock-guard-advises-only-an-installable-route.law.test.ts

The table-size and hot-lock guard (`scripts/ci/migration-table-size-and-lock-guard.mjs`) refuses a plain `DROP INDEX` in an ordinary migration and advises only the route the applier installs: a `-- @install-window: daily-maintenance` file. It used to also advise `DROP INDEX CONCURRENTLY` outside a transaction, which `scripts/ci/migration-concurrent-preamble.mjs` refuses before `BEGIN;`, so 20261217184639 followed the advice and failed the installability law (2026-12-17). Its two drops moved to the window file 20261217193718.
