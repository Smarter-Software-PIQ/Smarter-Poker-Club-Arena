-- Fixture (installed first, as production was on 2026-12-04): a diamond-style
-- journal whose amount is integer, a gift cap that takes integer, and the
-- BEFORE INSERT trigger that passes ABS(NEW.amount) to it. Every call resolves.
-- A second trigger already had an unresolved call before any type change: it
-- must be reported as pre-existing, never charged to the pull request.
CREATE TABLE IF NOT EXISTS public.ca_fixture_gift_journal (
  user_id uuid NOT NULL,
  amount integer NOT NULL
);
CREATE OR REPLACE FUNCTION public.ca_fixture_gift_cap(p_user uuid, p_amount integer)
 RETURNS boolean LANGUAGE sql AS $$ SELECT p_amount <= 100000 $$;
CREATE OR REPLACE FUNCTION public.ca_fixture_gift_guard()
 RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF NEW.amount < 0 AND NOT public.ca_fixture_gift_cap(NEW.user_id, ABS(NEW.amount)) THEN
    RAISE EXCEPTION 'gift cap';
  END IF;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.ca_fixture_gift_legacy_note()
 RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  PERFORM public.ca_fixture_gift_note_that_never_existed(NEW.user_id);
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS ca_fixture_gift_guard ON public.ca_fixture_gift_journal;
CREATE TRIGGER ca_fixture_gift_guard BEFORE INSERT ON public.ca_fixture_gift_journal
  FOR EACH ROW EXECUTE FUNCTION public.ca_fixture_gift_guard();
DROP TRIGGER IF EXISTS ca_fixture_gift_legacy_note ON public.ca_fixture_gift_journal;
CREATE TRIGGER ca_fixture_gift_legacy_note AFTER INSERT ON public.ca_fixture_gift_journal
  FOR EACH ROW EXECUTE FUNCTION public.ca_fixture_gift_legacy_note();
