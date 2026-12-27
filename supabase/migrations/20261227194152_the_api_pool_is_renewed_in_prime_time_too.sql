-- 20261227194152_the_api_pool_is_renewed_in_prime_time_too.sql
--
-- @replaces-md5: smarter_private.fn_renew_postgrest_pool()=f37f718db83a3177de40c4f08c366335
-- @probe-exempt: smarter_private.fn_renew_postgrest_pool zero-arg pg_cron maintenance caller that emits pg_notify('pgrst', 'reload schema')
-- @live-proof: position('prime' IN lower(pg_get_functiondef(to_regprocedure('smarter_private.fn_renew_postgrest_pool()')))) = 0
--
-- THE API POOL IS RENEWED IN PRIME TIME TOO (2026-12-27).
--
-- 20261004004616 renews PostgREST's 40 connections every ten minutes because
-- each one grows until the host has no memory left: four outages on October 3.
-- 20261224043000 stopped that from 19:45 to 22:30 America/Chicago, to spare
-- hands the short slowdown after a renewal. Those are the hours when the
-- connections grow fastest. Lowest memory available from 19:45 to 22:30, of
-- 32.9 GB: 4.3 GB or more every evening from December 13 to 24, 2.9 on December
-- 25, 0.9 on December 26. PostgREST logged no renewal from 20:18 to 22:11 that
-- evening, and at 21:31 the whole database stood still for 37 seconds.
--
-- The slowdown it avoided is nearly gone: hand starts, hand saves and purchases
-- left this pool on December 26. Since then, outside those hours, 0.30% of
-- tournament hands start late in five-minute windows with a renewal and 0.14%
-- in those without (cash 0.45% and 0.47%).
--
-- The exception goes. The renewal is again every ten minutes, all day, unless a
-- DDL statement renewed the pool in the last eight.
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE v_actual text := md5(pg_get_functiondef('smarter_private.fn_renew_postgrest_pool()'::regprocedure));
BEGIN
  IF v_actual IS DISTINCT FROM 'f37f718db83a3177de40c4f08c366335' THEN
    RAISE EXCEPTION 'pool-renewal: not the version this file replaces (got %)', v_actual USING ERRCODE = '55000';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION smarter_private.fn_renew_postgrest_pool()
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_latest_recent_ddl timestamptz;
BEGIN
  SELECT max(e.occurred_at) INTO v_latest_recent_ddl
    FROM public.ca_ddl_events e
   WHERE e.occurred_at > v_now - interval '8 minutes' AND e.triggers_pgrst_reload;
  IF v_latest_recent_ddl IS NULL THEN
    PERFORM pg_notify('pgrst', 'reload schema');
  END IF;
  INSERT INTO smarter_private.postgrest_pool_renew_state AS s (singleton, last_reloaded_at, updated_at)
  VALUES (true, COALESCE(v_latest_recent_ddl, v_now), v_now)
  ON CONFLICT (singleton) DO UPDATE
    SET last_reloaded_at = GREATEST(s.last_reloaded_at, EXCLUDED.last_reloaded_at), updated_at = EXCLUDED.updated_at;
  RETURN CASE WHEN v_latest_recent_ddl IS NULL THEN 'renewed'
              ELSE 'skipped: a DDL reload renewed the pool within 8 minutes' END;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_renew_postgrest_pool() FROM PUBLIC, anon, authenticated, service_role;

DO $post_image$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_renew_postgrest_pool()'::regprocedure)) IS DISTINCT FROM '864b6f255f1c9ff1fc289277ef7d17e5' THEN
    RAISE EXCEPTION 'Post-image differs for smarter_private.fn_renew_postgrest_pool()';
  END IF;
END $post_image$;

COMMIT;
