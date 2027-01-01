-- Fixture (installed first, as production was on 2026-05-12): closing a visit
-- fires a trigger function that calls the comps calculation, and a SQL report
-- calls it too. Every call resolves.
CREATE TABLE IF NOT EXISTS public.ca_fixture_visit (id uuid NOT NULL, status text);
CREATE OR REPLACE FUNCTION public.ca_fixture_visit_comps(p_visit uuid)
 RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE OR REPLACE FUNCTION public.ca_fixture_visit_closed()
 RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF NEW.status = 'completed' THEN
    PERFORM public.ca_fixture_visit_comps(NEW.id);
  END IF;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.ca_fixture_visit_report()
 RETURNS numeric LANGUAGE sql AS $$ SELECT sum(public.ca_fixture_visit_comps(id)) FROM public.ca_fixture_visit $$;
DROP TRIGGER IF EXISTS ca_fixture_visit_closed ON public.ca_fixture_visit;
CREATE TRIGGER ca_fixture_visit_closed AFTER UPDATE ON public.ca_fixture_visit
  FOR EACH ROW EXECUTE FUNCTION public.ca_fixture_visit_closed();
