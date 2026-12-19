-- 20261219040511_declare_installed_cert_retirement_mint_velocity_guard.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- Record the omitted guard declaration for immutable, already-installed
-- 20261218144605_a_retired_certification_club_leaves_the_mint_ceiling.sql.
--
-- WHAT WENT WRONG. Installed migration 20261218144605 patched watched guard
-- public.fn_ca_mint_velocity_watch() via an intermediate regprocedure constant:
--   f constant regprocedure := 'public.fn_ca_mint_velocity_watch()'::regprocedure;
--   s text := pg_get_functiondef(f);
--   EXECUTE s;
-- without calling fn_ca_declare_guard_redefinition in the same transaction.
-- The law test a-declared-guard-change-is-recorded-not-raised only matched
-- direct pg_get_functiondef('public.<guard>(...') calls, missing intermediate
-- regprocedure bindings.
--
-- WHY THIS FILE RECORDS FORWARD. Installed migration 20261218144605 is
-- immutable in supabase_migrations.schema_migrations. This file records only
-- the declaration after proving the exact installed migration sha256, live
-- function hash, owner, and privileges. It carries no DDL and modifies no
-- function body, grant, or incident row.
--
-- @rehearsal-schema-only-exempt: verifies immutable installed history in supabase_migrations.schema_migrations for 20261218144605, which is omitted from schema-only rehearsal dumps
-- @live-proof: EXISTS (SELECT 1 FROM public.ca_guard_defs WHERE proname = 'fn_ca_mint_velocity_watch' AND declared_ref LIKE '%20261219040511%')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $declare_installed_cert_retirement_mint_velocity_guard$
DECLARE
  v_ref constant text := 'migration 20261218144605_a_retired_certification_club_leaves_the_mint_ceiling; omitted declaration recorded by migration 20261219040511_declare_installed_cert_retirement_mint_velocity_guard';
  v_expected constant text := 'c77a237b15d49b937420a4fc54181ee9';
  v_declared text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
     WHERE version = '20261218144605'
       AND name = 'a_retired_certification_club_leaves_the_mint_ceiling'
       AND cardinality(statements) = 1
       AND encode(extensions.digest(convert_to(array_to_string(statements, E'\n'), 'UTF8'), 'sha256'), 'hex')
         = 'e1434495a348970f7fcb875c69de21f298ae8c357f4912cce7aa80ed74a2778a'
  ) THEN
    RAISE EXCEPTION 'cert retirement mint velocity guard declaration refuses unmatched installed migration history for 20261218144605';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid=to_regprocedure('public.fn_ca_declare_guard_redefinition(text,text)')
       AND md5(pg_get_functiondef(p.oid))='3a3746dc6e0a5b7a1db97805588c0eb8'
       AND pg_get_userbyid(p.proowner)='postgres'
       AND p.proacl::text='{postgres=X/postgres,service_role=X/postgres}'
  ) THEN
    RAISE EXCEPTION 'cert retirement mint velocity guard declaration refuses changed declaration helper';
  END IF;

  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='public' AND p.proname='fn_ca_mint_velocity_watch') <> 1
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc p
        WHERE p.oid=to_regprocedure('public.fn_ca_mint_velocity_watch()')
          AND md5(pg_get_functiondef(p.oid))=v_expected
          AND pg_get_userbyid(p.proowner)='postgres'
          AND p.proacl::text='{postgres=X/postgres,service_role=X/postgres}'
          AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
          AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
          AND has_function_privilege('service_role', p.oid, 'EXECUTE')
     ) THEN
    RAISE EXCEPTION 'declaration refuses changed definition, owner, or grants for fn_ca_mint_velocity_watch';
  END IF;

  v_declared := public.fn_ca_declare_guard_redefinition(
    'fn_ca_mint_velocity_watch',
    v_ref
  );
  IF v_declared IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'declaration hash moved during recording for fn_ca_mint_velocity_watch';
  END IF;
END
$declare_installed_cert_retirement_mint_velocity_guard$;

COMMIT;
