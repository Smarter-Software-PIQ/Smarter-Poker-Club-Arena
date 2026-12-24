-- Fixture: the 2026-12-05 shape. The journal's amount widens to bigint and no
-- function is defined, so the old check judged nothing. From here on
-- ca_fixture_gift_guard() calls ca_fixture_gift_cap(uuid, bigint), which does
-- not exist: plpgsql_check must name it (42883) as a NEW error.
BEGIN;
ALTER TABLE public.ca_fixture_gift_journal
  ALTER COLUMN amount TYPE bigint;
COMMIT;
