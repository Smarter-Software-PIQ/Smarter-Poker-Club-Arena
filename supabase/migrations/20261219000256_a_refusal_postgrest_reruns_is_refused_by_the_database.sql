-- @live-proof: (SELECT evtenabled = 'O' FROM pg_catalog.pg_event_trigger WHERE evtname = 'ca_postgrest_rerun_refused') AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','smarter_private') AND smarter_private.fn_ca_raises_rerun_code(p.prosrc) AND NOT smarter_private.fn_ca_rerun_code_is_reviewed(p.oid))
--
-- A REFUSAL POSTGREST RERUNS IS REFUSED BY THE DATABASE (2026-12-18).
--
-- PostgREST 14 reruns a request whose transaction ends in SQLSTATE 40001, with
-- no limit, on the same pooled connection. On 2026-12-18 one stale clock change
-- in Club Commander was rerun about once a second all day: 85,553 times over
-- nine connections. The person who made it never got an answer.
--
-- 20261012061427 removed this class in October and a Club Arena law refuses it
-- in Club Arena migrations. Club Commander and World Hub install into the same
-- database and no guard read theirs, so nine new functions (25 raise sites)
-- brought it back.
--
-- 1. Those nine functions refuse with PT409, which PostgREST returns at once as
--    HTTP 409. Only the code changes: same condition, same message. Commander
--    #774 and the World Hub change of the same day recognise it and ship first.
-- 2. The database refuses any function in public or smarter_private that raises
--    40001, whichever repo it comes from. The nine functions reviewed in
--    20261012061427 stay allowed, for the reasons recorded there.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $install$
DECLARE
  r record;
  d text;
  n text;
  v_sites integer;
  v_before record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.commander_commit_day2_seating(uuid,integer,text,uuid[],jsonb,jsonb,jsonb,uuid)','ef8adbd86c7e069f6f80190766b6343e','a5cf3f49ab97a6cdc9eff6cc971f320e',9),
    ('public.commander_merge_day2_stacks(uuid,integer,jsonb)','cc22d974a41535e362853933c600b16b','cedd7326319acd20ca890b5d4f2563ae',2),
    ('public.commander_record_clock_correction(uuid,jsonb,jsonb,jsonb,uuid,text,text)','58c0414cb94cb0dea2928c01e90d914f','2aa662618ec5308d10c0be4c9a824de0',1),
    ('public.commander_reschedule_tournaments(bigint,uuid,text,timestamp without time zone,text,jsonb)','b48b08f8520866be8e1bc087c40790bd','129036547e2683b3f8b53bc33d8d93c7',4),
    ('public.fn_cashout_escalate_v2(uuid,uuid,uuid,uuid)','0cfed7916e366bb7c1f9081583578f6c','9aef7f77ca25be80e45dde27d687b442',1),
    ('public.fn_club_notice_board(uuid,uuid,text,jsonb)','e781cb0388204b7c6781c0125d5654ae','3c36140a30e0c379abfba8ab4d384f7b',3),
    ('public.fn_commander_open_day(bigint,jsonb,uuid)','0baae3f35a5d8766762e6ccb54379848','0f5e4ccb16495b77a687f9c915aa5c0d',3),
    ('public.fn_save_club_owner_welcome_message(uuid,text,boolean,bigint,uuid)','b7ab756f853f4b0752c18f47a4661278','87cd3d92cece348e9755dfbfa8cf1519',1),
    ('public.fn_save_club_welcome_message(uuid,text,boolean,bigint,uuid)','be15132e30cad39ea06e8fe909173bfc','9f48caaec35314853183f105c44468c1',1)
  ) AS pins(signature, preimage, postimage, sites) LOOP
    d := pg_get_functiondef(r.signature::regprocedure);
    CONTINUE WHEN md5(d) = r.postimage;
    IF md5(d) <> r.preimage THEN
      RAISE EXCEPTION 'RERUN_REFUSAL_PREIMAGE_CHANGED: %', r.signature;
    END IF;
    SELECT count(*) INTO v_sites
      FROM regexp_matches(d, 'ERRCODE\s*=\s*''40001''', 'g');
    IF v_sites <> r.sites THEN
      RAISE EXCEPTION 'RERUN_REFUSAL_SITE_COUNT_CHANGED: % has %', r.signature, v_sites;
    END IF;
    n := regexp_replace(d, '(ERRCODE\s*=\s*)''40001''', '\1''PT409''', 'g');
    IF md5(n) <> r.postimage THEN
      RAISE EXCEPTION 'RERUN_REFUSAL_POSTIMAGE_CHANGED: %', r.signature;
    END IF;
    SELECT proowner, prosecdef, proconfig, proacl INTO v_before
      FROM pg_catalog.pg_proc WHERE oid = r.signature::regprocedure;
    EXECUTE n;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
                    WHERE oid = r.signature::regprocedure
                      AND proowner = v_before.proowner AND prosecdef = v_before.prosecdef
                      AND proconfig IS NOT DISTINCT FROM v_before.proconfig
                      AND proacl IS NOT DISTINCT FROM v_before.proacl)
       OR md5(pg_get_functiondef(r.signature::regprocedure)) <> r.postimage THEN
      RAISE EXCEPTION 'RERUN_REFUSAL_METADATA_CHANGED: %', r.signature;
    END IF;
  END LOOP;
END $install$;

-- The reviewed hand settlement function is named below and not touched here:
-- its one-write collapse (#12687) must still be in the installed body.
DO $untouched$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
     WHERE oid = 'public.fn_ca_settle_hand_stacks_absolute(uuid,bigint,jsonb,numeric,numeric,text,numeric)'::regprocedure
       AND position('app.ca_settlement_one_write' IN prosrc) > 0) THEN
    RAISE EXCEPTION 'RERUN_REFUSAL_SETTLEMENT_LOST_ITS_ONE_WRITE';
  END IF;
END $untouched$;

CREATE FUNCTION smarter_private.fn_ca_raises_rerun_code(p_body text)
RETURNS boolean LANGUAGE sql IMMUTABLE
SET search_path TO 'pg_catalog'
AS $fn$
  SELECT COALESCE(
    p_body ~* 'errcode\s*:?=\s*''(40001|serialization_failure)'''
    OR p_body ~* 'raise\s+(exception\s+)?(sqlstate\s+''40001''|serialization_failure)', false)
$fn$;

CREATE FUNCTION smarter_private.fn_ca_rerun_code_is_reviewed(p_oid oid)
RETURNS boolean LANGUAGE sql STABLE
SET search_path TO 'pg_catalog'
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM unnest(ARRAY[
      'public.fn_ca_settle_hand_stacks_absolute(uuid,bigint,jsonb,numeric,numeric,text,numeric)',
      'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)',
      'public.fn_lock_tournament_launch_proof_parents(uuid[])',
      'public.fn_refuse_new_entries_while_frozen()',
      'public.fn_serialize_entry_statement()',
      'public.fn_settle_final_table_deal_atomic(uuid)',
      'public.fn_settle_satellite_finish_atomic_before_maintenance_gate(uuid,text)',
      'public.fn_settle_tournament_places_atomic(uuid,text)',
      'public.fn_union_pnl_original_frame()'
    ]) AS kept(signature)
    WHERE to_regprocedure(kept.signature) = p_oid)
$fn$;

CREATE FUNCTION smarter_private.fn_ca_refuse_postgrest_rerun()
RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $fn$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT p.oid, e.object_identity
      FROM pg_event_trigger_ddl_commands() e
      JOIN pg_proc p ON p.oid = e.objid
      JOIN pg_namespace s ON s.oid = p.pronamespace
     WHERE e.classid = 'pg_proc'::regclass
       AND s.nspname IN ('public', 'smarter_private')
       AND smarter_private.fn_ca_raises_rerun_code(p.prosrc)
       AND NOT smarter_private.fn_ca_rerun_code_is_reviewed(p.oid)
  LOOP
    RAISE EXCEPTION 'POSTGREST_RERUN_REFUSED: % raises SQLSTATE 40001', c.object_identity
      USING ERRCODE = '55000',
            HINT = 'PostgREST reruns 40001 without limit, so the caller never gets an answer. Use PT409 for a change someone else made first, or 55P03 for a busy lock.';
  END LOOP;
END $fn$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_raises_rerun_code(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_rerun_code_is_reviewed(oid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_refuse_postgrest_rerun() FROM PUBLIC, anon, authenticated, service_role;

CREATE EVENT TRIGGER ca_postgrest_rerun_refused ON ddl_command_end
  WHEN TAG IN ('CREATE FUNCTION', 'CREATE PROCEDURE')
  EXECUTE FUNCTION smarter_private.fn_ca_refuse_postgrest_rerun();

-- The refusal works, and nothing unreviewed is left behind.
DO $prove$
DECLARE v_left text; v_refused boolean := false;
BEGIN
  BEGIN
    EXECUTE $probe$CREATE FUNCTION smarter_private.fn_ca_rerun_probe() RETURNS void LANGUAGE plpgsql
      AS $b$ BEGIN RAISE EXCEPTION 'probe' USING ERRCODE = '40001'; END $b$ $probe$;
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    v_refused := SQLERRM LIKE 'POSTGREST_RERUN_REFUSED:%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'RERUN_REFUSAL_NOT_ENFORCED'; END IF;

  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_left
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'smarter_private')
     AND smarter_private.fn_ca_raises_rerun_code(p.prosrc)
     AND NOT smarter_private.fn_ca_rerun_code_is_reviewed(p.oid);
  IF v_left IS NOT NULL THEN RAISE EXCEPTION 'RERUN_REFUSAL_LEFT_BEHIND: %', v_left; END IF;
END $prove$;

COMMIT;
