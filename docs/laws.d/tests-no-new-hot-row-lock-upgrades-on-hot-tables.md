# tests/no-new-hot-row-lock-upgrades-on-hot-tables.law.test.ts

New migrations (>= 20261222000000) must not acquire unannotated FOR UPDATE or FOR SHARE row locks on hot dealing/settlement tables (public.tables, public.table_seats, public.profiles).

From 20261224000000 the same rule covers `public.clubs`. Every hand commit takes `FOR KEY SHARE` on its
club through a foreign key, so `FOR UPDATE` on a club row stops every hand save in that club. On
2026-12-24 at 04:13Z a one-off payment script did that and two hands were refused as deadlocks. Use
`FOR NO KEY UPDATE`, which still serializes payments against each other.
