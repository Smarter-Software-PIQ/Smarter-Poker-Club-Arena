-- Readback after install (also the @live-proof of the migration).
SELECT 'plpgsql_check is in extensions', (SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'plpgsql_check') = 'extensions';
SELECT 'no plpgsql_* function left in public', NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname ~ '^_*plpgsql_');
SELECT 'anon cannot select rollup markers', NOT has_table_privilege('anon', 'public.club_rake_rollup_complete', 'SELECT');
SELECT 'authenticated cannot select rollup markers', NOT has_table_privilege('authenticated', 'public.club_rake_rollup_complete', 'SELECT');
SELECT 'service_role keeps rollup markers', has_table_privilege('service_role', 'public.club_rake_rollup_complete', 'SELECT,INSERT,UPDATE,DELETE');
