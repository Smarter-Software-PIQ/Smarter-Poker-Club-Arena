# The prime-time evening seats its Horses under the money guard (2026-12-18)

The first real run of `Ordinary migrations apply, probe and prove on production's schema`
(draft rehearsal 50365293046, #13672's `20261218142726`) proved the migration and then
refused the Lightning prime-time evening with "REFUSED: INSERT on public.table_seats under
session_replication_role = replica". `table_seats` is a chip store, and its ENABLE ALWAYS guard
`fn_ca_refuse_replica_money_write` refuses replica-mode writes on any hosted cluster. The
rehearsal image is one (`cluster_name = main`). The local proof had run on an initdb cluster,
which is not.

The evening now writes `table_seats` only in origin mode, with that table's origin-enabled
triggers off for its rolled-back transaction. The ALWAYS guards and the foreign keys stay on.
The other fixture tables keep replica mode.

Why it broke: the local harness differed from CI in the one setting the guard reads.
Hardening: the law test refuses any `table_seats` write in the evening that is not preceded by
origin mode, and refuses `DISABLE TRIGGER ALL|USER`. The law's doc names `-c cluster_name=main`
for any local harness, which now reproduces the refusal before the fix and the pass after it.
