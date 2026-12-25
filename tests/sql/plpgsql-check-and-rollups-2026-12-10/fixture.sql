-- Scratch database for 20261210223241, shaped as production was read on
-- 2026-12-10: plpgsql_check 2.7 installed in public by the platform superuser
-- (supabase_admin) with EXECUTE for PUBLIC, anon, authenticated and
-- service_role granted by that superuser; postgres a non-superuser holding
-- EXECUTE without grant option; club_rake_rollup_complete owned by postgres
-- with SELECT for anon and authenticated and an open authenticated policy.
-- No rows from production.
CREATE ROLE postgres LOGIN CREATEROLE;
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT anon, authenticated, service_role TO authenticator;
GRANT USAGE, CREATE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO postgres, anon, authenticated, service_role;
ALTER ROLE postgres SET search_path = "$user", public, extensions;

CREATE EXTENSION plpgsql_check;   -- schema public, owned by supabase_admin
DO $g$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_depend d ON d.objid = p.oid
            AND d.deptype = 'e' AND d.refobjid = (SELECT oid FROM pg_extension WHERE extname = 'plpgsql_check')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO postgres, anon, authenticated, service_role', f);
  END LOOP;
END $g$;

SET ROLE postgres;
CREATE FUNCTION public.a_private_rule() RETURNS integer LANGUAGE plpgsql AS $f$
BEGIN
  RETURN 42; -- a body the public key must not be able to read
END $f$;
CREATE TABLE public.club_rake_rollup_complete (club_id uuid, day date, rows_written integer, computed_at timestamptz DEFAULT now(), PRIMARY KEY (club_id, day));
ALTER TABLE public.club_rake_rollup_complete ENABLE ROW LEVEL SECURITY;
CREATE POLICY club_rake_rollup_complete_read ON public.club_rake_rollup_complete FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.club_rake_rollup_complete TO anon, authenticated;
GRANT ALL ON public.club_rake_rollup_complete TO service_role;
INSERT INTO public.club_rake_rollup_complete (club_id, day, rows_written) VALUES (gen_random_uuid(), DATE '2026-12-09', 7);
RESET ROLE;

CREATE SCHEMA t;
CREATE TABLE t.results (phase text, name text, got text, ok boolean);
GRANT USAGE ON SCHEMA t TO authenticator;
GRANT INSERT ON t.results TO authenticator;
