-- @live-proof: NOT has_function_privilege('authenticated', 'public.ca_horse_daily_audit(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.ca_horse_audit_watch_status(integer)', 'EXECUTE') AND (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_diamond_kind_bucket(text, text, text, bigint)'::regprocedure) IS NOT NULL
-- 20261215024500_pin_mutable_search_path_and_revoke_internal_horse_audits.sql
--
-- SECURITY HARDENING WAVE 2 (2026-12-15):
-- 1. Pin SET search_path = pg_catalog, public on the 12 functions flagged by
--    Supabase's `function_search_path_mutable` advisor (all SECURITY INVOKER).
-- 2. Revoke EXECUTE from PUBLIC, anon, authenticated (preserving service_role)
--    on the 2 internal-only SECURITY DEFINER horse audit functions that have
--    zero browser callers (`ca_horse_daily_audit`, `ca_horse_audit_watch_status`).
--
-- Metadata-only ALTER FUNCTION / REVOKE statements: no table locks, no body
-- changes, no data movement. Every signature is guarded by to_regprocedure so
-- fresh schema rebuilds and production both succeed cleanly.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

DO $pin_search_path_and_revoke_audits$
DECLARE
  v_search_path_sigs text[] := ARRAY[
    'public.fn_ca_club_acct_before_snapshot(xid, pg_snapshot)',
    'public.fn_ca_club_acct_in_snapshot(xid, pg_snapshot)',
    'public.fn_diamond_kind_bucket(text, text, text, bigint)',
    'public.fn_gto_v31_public215_keys(jsonb, text[])',
    'public.fn_messenger_continuity_visible(uuid, uuid)',
    'public.fn_union_pnl_touched_registrations(timestamp with time zone, timestamp with time zone, boolean)',
    'public.fn_union_pnl_tournament_entry_club_of(text, numeric, uuid, uuid, uuid, jsonb)',
    'public.sp_ca_promo_profit_hourly_sweep(integer)',
    'public.sp_ca_resolve_settled_financial_alerts_in_pages(integer, integer)',
    'public.sp_drain_daily_challenge_event_outbox(integer, integer, integer)',
    'public.sp_union_pnl_projection_build(integer, integer, integer, integer)',
    'smarter_private.weekly_prep_shard(integer, integer)'
  ];
  v_revoke_sigs text[] := ARRAY[
    'public.ca_horse_audit_watch_status(integer)',
    'public.ca_horse_daily_audit(integer)'
  ];
  v_sig text;
  v_fn regprocedure;
  v_kind "char";
  v_service boolean;
BEGIN
  FOREACH v_sig IN ARRAY v_search_path_sigs LOOP
    v_fn := to_regprocedure(v_sig);
    IF v_fn IS NULL THEN
      RAISE NOTICE 'search_path target not present, skipped: %', v_sig;
      CONTINUE;
    END IF;
    SELECT p.prokind INTO v_kind FROM pg_proc p WHERE p.oid = v_fn;
    IF v_kind = 'p' THEN
      EXECUTE format('ALTER PROCEDURE %s SET search_path = pg_catalog, public', v_fn);
    ELSE
      EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, public', v_fn);
    END IF;
  END LOOP;

  FOREACH v_sig IN ARRAY v_revoke_sigs LOOP
    v_fn := to_regprocedure(v_sig);
    IF v_fn IS NULL THEN
      RAISE NOTICE 'revoke target not present, skipped: %', v_sig;
      CONTINUE;
    END IF;
    v_service := has_function_privilege('service_role', v_fn, 'EXECUTE');
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
    IF v_service AND NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'INTERNAL_AUDIT_STILL_BROWSER_EXECUTABLE: %', v_fn USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$pin_search_path_and_revoke_audits$;

COMMIT;
