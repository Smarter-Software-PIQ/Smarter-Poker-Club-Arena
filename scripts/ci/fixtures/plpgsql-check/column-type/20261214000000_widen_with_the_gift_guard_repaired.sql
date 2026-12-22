-- Fixture: the same widening with the repair (20261214213812's shape): the
-- guard refuses a debit past the integer range and casts what it passes. The
-- guard is judged in full as a function this file defines; the legacy note's
-- unresolved call was there before and stays pre-existing.
BEGIN;
ALTER TABLE public.ca_fixture_gift_journal ALTER COLUMN amount SET DATA TYPE bigint;
CREATE OR REPLACE FUNCTION public.ca_fixture_gift_guard()
 RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF NEW.amount < -2147483647 THEN
    RAISE EXCEPTION 'a debit of % is larger than any gift', ABS(NEW.amount);
  END IF;
  IF NEW.amount < 0 AND NOT public.ca_fixture_gift_cap(NEW.user_id, ABS(NEW.amount)::integer) THEN
    RAISE EXCEPTION 'gift cap';
  END IF;
  RETURN NEW;
END $function$;
COMMIT;
