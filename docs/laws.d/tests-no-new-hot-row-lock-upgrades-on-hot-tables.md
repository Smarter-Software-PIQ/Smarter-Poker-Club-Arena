# tests/no-new-hot-row-lock-upgrades-on-hot-tables.law.test.ts

New migrations (>= 20261222000000) must not acquire unannotated FOR UPDATE or FOR SHARE row locks on hot dealing/settlement tables (public.tables, public.table_seats, public.profiles).
