-- Fixture: the shape 20261110023653 actually used. The wide column is added,
-- the narrow one dropped and the wide one renamed into its place, inside a DO
-- block, with no ALTER COLUMN ... TYPE anywhere. ca_fixture_gift_guard() must
-- still be named (42883) as a NEW error.
BEGIN;
DO $swap$
BEGIN
  ALTER TABLE public.ca_fixture_gift_journal ADD COLUMN amount64 bigint;
  UPDATE public.ca_fixture_gift_journal SET amount64 = amount;
  ALTER TABLE public.ca_fixture_gift_journal DROP COLUMN amount;
  ALTER TABLE public.ca_fixture_gift_journal RENAME COLUMN amount64 TO amount;
  ALTER TABLE public.ca_fixture_gift_journal ALTER COLUMN amount SET NOT NULL;
END $swap$;
COMMIT;
