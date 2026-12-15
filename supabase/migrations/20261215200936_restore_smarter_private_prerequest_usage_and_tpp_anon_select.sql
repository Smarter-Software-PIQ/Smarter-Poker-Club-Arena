-- 20261215200936_restore_smarter_private_prerequest_usage_and_tpp_anon_select
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 20:09:36 UTC.
--
-- ROOT CAUSES FIXED (100% hard-coded permanent schema privilege fixes):
--
-- 1. SEV-0 LIVE OUTAGE (1,966+ browser 42501 errors since 2026-12-12 22:15Z):
--    Role `authenticator` configures:
--      pgrst.db_pre_request = 'smarter_private.fn_smarter_data_api_pre_request'
--    (pinned by tests/stage-b-postgrest-settings-apply-only-to-this-api.law.test.ts).
--    PostgREST invokes `db_pre_request` AFTER `SET LOCAL ROLE anon/authenticated`,
--    which requires `USAGE ON SCHEMA smarter_private` to resolve the hook function.
--    Migration 20261212170359_operator_security_audit_log_and_anon_definer_hardening.sql
--    ran `REVOKE ALL ON SCHEMA smarter_private FROM PUBLIC, anon, authenticated;`,
--    breaking every anon/authenticated PostgREST request with SQLSTATE 42501
--    ("permission denied for schema smarter_private").
--
--    BEFORE restoring `USAGE ON SCHEMA smarter_private` to `anon` and `authenticated`,
--    this migration hardens object-level privileges inside `smarter_private` so it is
--    strictly tighter than before 2026-12-12:
--      - Revokes EXECUTE from PUBLIC, anon, authenticated on all 5 internal
--        `smarter_private` functions that had kept default PUBLIC or legacy grants:
--          * smarter_private.ca_backup_export_lock_key()
--          * smarter_private.f06_new_lifecycle()
--          * smarter_private.fn_ca_release_freeze_refuses_mgmt_api_ddl()
--          * smarter_private.original_treasury_witness_immutable()
--          * smarter_private.tournament_rebuy_lane_held(uuid, uuid)
--      - Paired with scripts/ci/check-new-migration-law-invariants.mjs, which
--        blocks any future migration from revoking USAGE on schema smarter_private
--        or creating a smarter_private routine without revoking PUBLIC EXECUTE
--        (PostgreSQL per-schema ALTER DEFAULT PRIVILEGES cannot revoke the global
--        built-in PUBLIC EXECUTE default on functions, so CI enforces explicit REVOKE).
--      - Restores `GRANT USAGE ON SCHEMA smarter_private TO anon, authenticated, service_role;`
--        leaving `smarter_private.fn_smarter_data_api_pre_request()` as the ONLY object in
--        `smarter_private` accessible to `anon` or `authenticated` (0 tables/views, 0
--        sequences, 0 other functions).
--
-- 2. WAVE 10 REGRESSION (anon SELECT dropped on public.tournament_players_public):
--    Migration 20261215175600_scope_hand_disposal_receipt_lookup_to_table_pk.sql restored
--    the single-FROM query on `public.tournament_players_public` (fixing PGRST200),
--    but its trailing GRANT omitted `anon`, breaking unauthenticated public tournament
--    roster reads required by 20261208170417 and tests/sql/access-rules-2026-12-08/m3_cases.sql.
--    Restores `GRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role;`.
--
-- @live-proof: (SELECT has_schema_privilege('anon','smarter_private','USAGE') AND has_schema_privilege('authenticated','smarter_private','USAGE') AND has_function_privilege('anon','smarter_private.fn_smarter_data_api_pre_request()','EXECUTE') AND has_function_privilege('authenticated','smarter_private.fn_smarter_data_api_pre_request()','EXECUTE') AND NOT has_table_privilege('anon','smarter_private.operator_security_audit_log','SELECT') AND NOT has_table_privilege('authenticated','smarter_private.operator_security_audit_log','SELECT') AND has_table_privilege('anon','public.tournament_players_public','SELECT') AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='smarter_private' AND p.proname<>'fn_smarter_data_api_pre_request' AND (has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE'))))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Tighten all 5 internal smarter_private functions before restoring schema USAGE.
REVOKE ALL ON FUNCTION smarter_private.ca_backup_export_lock_key() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.ca_backup_export_lock_key() TO service_role;

REVOKE ALL ON FUNCTION smarter_private.f06_new_lifecycle() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.f06_new_lifecycle() TO service_role;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_release_freeze_refuses_mgmt_api_ddl() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION smarter_private.original_treasury_witness_immutable() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION smarter_private.tournament_rebuy_lane_held(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.tournament_rebuy_lane_held(uuid, uuid) TO service_role;

-- 2. Restore schema USAGE for PostgREST db_pre_request hook resolution.
--    (EXECUTE on smarter_private.fn_smarter_data_api_pre_request() is already
--    granted to anon, authenticated, and service_role; verified by DO $probe$.)
GRANT USAGE ON SCHEMA smarter_private TO anon, authenticated, service_role;

-- 3. Restore anon SELECT on public.tournament_players_public (dropped by 20261215175600).
GRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role; -- security-ok: restores pre-20261215175600 definer view SELECT grant gated by fn_ca_can_read_tournament_roster and ca_closed_player_labels

-- In-transaction behavioral and privilege probe (unwinds cleanly before COMMIT).
DO $probe$
DECLARE
  v_extra_fn text;
  v_extra_rel text;
  v_denied boolean;
BEGIN
  IF NOT has_schema_privilege('anon', 'smarter_private', 'USAGE')
     OR NOT has_schema_privilege('authenticated', 'smarter_private', 'USAGE') THEN
    RAISE EXCEPTION 'smarter_private USAGE missing for anon or authenticated';
  END IF;

  IF NOT has_function_privilege('anon', 'smarter_private.fn_smarter_data_api_pre_request()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'smarter_private.fn_smarter_data_api_pre_request()', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_smarter_data_api_pre_request EXECUTE missing for anon or authenticated';
  END IF;

  SELECT n.nspname || '.' || p.proname
    INTO v_extra_fn
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'smarter_private'
     AND p.proname <> 'fn_smarter_data_api_pre_request'
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
   LIMIT 1;
  IF v_extra_fn IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected smarter_private function executable by anon/authenticated: %', v_extra_fn;
  END IF;

  SELECT n.nspname || '.' || c.relname
    INTO v_extra_rel
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'smarter_private'
     AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND (has_table_privilege('anon', c.oid, 'SELECT')
       OR has_table_privilege('authenticated', c.oid, 'SELECT'))
   LIMIT 1;
  IF v_extra_rel IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected smarter_private relation readable by anon/authenticated: %', v_extra_rel;
  END IF;

  IF NOT has_table_privilege('anon', 'public.tournament_players_public', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.tournament_players_public', 'SELECT') THEN
    RAISE EXCEPTION 'public.tournament_players_public SELECT missing for anon or authenticated';
  END IF;

  -- Execute the real PostgREST pre-request hook under BOTH anon and authenticated roles.
  BEGIN
    SET LOCAL ROLE anon;
    PERFORM smarter_private.fn_smarter_data_api_pre_request();
    v_denied := false;
    BEGIN
      PERFORM smarter_private.ca_backup_export_lock_key();
    EXCEPTION WHEN insufficient_privilege THEN
      v_denied := true;
    END;
    IF NOT v_denied THEN
      RAISE EXCEPTION 'anon unexpectedly executed smarter_private.ca_backup_export_lock_key()';
    END IF;
    RAISE EXCEPTION 'probe-role-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-role-unwind' THEN RAISE; END IF;
  END;

  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM smarter_private.fn_smarter_data_api_pre_request();
    v_denied := false;
    BEGIN
      PERFORM 1 FROM smarter_private.operator_security_audit_log LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_denied := true;
    END;
    IF NOT v_denied THEN
      RAISE EXCEPTION 'authenticated unexpectedly read smarter_private.operator_security_audit_log';
    END IF;
    RAISE EXCEPTION 'probe-role-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-role-unwind' THEN RAISE; END IF;
  END;
END $probe$;

COMMIT;
