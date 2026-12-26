-- Fixture: the same drop with both callers taken out first.
BEGIN;
DROP TRIGGER IF EXISTS ca_fixture_visit_closed ON public.ca_fixture_visit;
DROP FUNCTION IF EXISTS public.ca_fixture_visit_closed(), public.ca_fixture_visit_report();
DROP FUNCTION IF EXISTS public.ca_fixture_visit_comps(uuid);
COMMIT;
