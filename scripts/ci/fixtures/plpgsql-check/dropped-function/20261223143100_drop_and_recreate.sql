-- Fixture: a drop that is a replacement (the return type changes). Calls resolve.
BEGIN;
DROP FUNCTION IF EXISTS public.ca_fixture_visit_comps(uuid);
CREATE FUNCTION public.ca_fixture_visit_comps(p_visit uuid)
 RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
COMMIT;
