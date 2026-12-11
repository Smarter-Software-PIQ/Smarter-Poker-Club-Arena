-- Run as authenticator (the Data API login) with search_path public, as
-- PostgREST resolves /rest/v1/rpc/<name>. Each case records what it got.
-- ok means the expected post-fix behaviour: restricted cases are refused,
-- kept cases still work.
\set ON_ERROR_STOP 1
SET search_path = public;
CREATE OR REPLACE FUNCTION pg_temp.try(p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $t$
DECLARE v text;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  EXECUTE p_sql INTO v;
  RESET ROLE;
  RETURN 'ok:' || coalesce(v, 'null');
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN 'refused:' || SQLSTATE;
END $t$;
BEGIN;
INSERT INTO t.results SELECT :'phase', 'RESTRICTED anon reads a function body', g, g LIKE 'refused:%' FROM (SELECT pg_temp.try('anon', $q$SELECT string_agg(source, ' ') FROM plpgsql_profiler_function_tb('public.a_private_rule()')$q$) g) x;
INSERT INTO t.results SELECT :'phase', 'RESTRICTED authenticated runs the static checker', g, g LIKE 'refused:%' FROM (SELECT pg_temp.try('authenticated', $q$SELECT count(*)::text FROM plpgsql_check_function_tb('public.a_private_rule()')$q$) g) x;
INSERT INTO t.results SELECT :'phase', 'RESTRICTED anon switches the session profiler on', g, g LIKE 'refused:%' FROM (SELECT pg_temp.try('anon', $q$SELECT plpgsql_check_profiler(true)::text$q$) g) x;
INSERT INTO t.results SELECT :'phase', 'RESTRICTED anon wipes the shared profiler store', g, g LIKE 'refused:%' FROM (SELECT pg_temp.try('anon', $q$SELECT plpgsql_profiler_reset_all()::text$q$) g) x;
INSERT INTO t.results SELECT :'phase', 'RESTRICTED authenticated lists rake rollup markers', g, g LIKE 'refused:%' FROM (SELECT pg_temp.try('authenticated', $q$SELECT count(*)::text FROM public.club_rake_rollup_complete$q$) g) x;
INSERT INTO t.results SELECT :'phase', 'RESTRICTED anon lists rake rollup markers', g, g LIKE 'refused:%' FROM (SELECT pg_temp.try('anon', $q$SELECT count(*)::text FROM public.club_rake_rollup_complete$q$) g) x;
INSERT INTO t.results SELECT :'phase', 'KEPT service_role reads rake rollup markers', g, g = 'ok:1' FROM (SELECT pg_temp.try('service_role', $q$SELECT count(*)::text FROM public.club_rake_rollup_complete$q$) g) x;
COMMIT;
