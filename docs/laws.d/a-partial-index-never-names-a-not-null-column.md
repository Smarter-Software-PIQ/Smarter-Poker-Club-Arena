# tests/a-partial-index-never-names-a-not-null-column.law.test.ts

PostgreSQL 17 drops `col IS NOT NULL` from a query when the column is declared NOT NULL, before it proves a partial index's predicate, so an index whose predicate names that clause can match no ordinary query. `idx_tournament_payouts_paid_money` (`WHERE amount > 0 AND user_id IS NOT NULL`, user_id NOT NULL) had 0 scans and the hourly `fn_ca_payout_rows_without_money` read `tournament_payouts` sequentially (4.3 s, 51k blocks on the 2XL disk) until `20261217184639` replaced it. Every partial index created after that migration whose predicate contains `<column> IS NOT NULL` must declare `-- @nullable: <table>.<column>` in the same file, so the author has checked the column can be NULL (2026-12-17).

For immutable recordings only, put the reviewed table and column in the recording’s nullableColumns list after checking production. The check requires the matching path and digest and applies the same predicate scan.
