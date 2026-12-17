# tests/a-cashier-type-list-stays-inside-its-index.law.test.ts

Every chip transaction type list used by the cashier reads
(`fn_cashier_roster_sort_keys`, `fn_cashier_history_page`, `_totals`, `_feed`,
`_summary`) must be a subset of the predicate of the partial index
`idx_chip_tx_club_cashier_activity`. A list that grows past the index silently
turns an index read into a scan of every chip row of the club (13.99 s for
KINGS CLUB on 2026-12-17). Adding a type means rebuilding the index with it in
the same change. Introduced by migration 20261217154010.
