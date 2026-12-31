-- 20261231091608_a_cashout_card_is_read_only_through_its_own_doors.sql
-- A CASHOUT CARD IS READ ONLY THROUGH ITS OWN DOORS (2026-12-31).
--
-- fn_notice_cashout_card(p_actor, p_cashout) answers with one cashout as p_actor
-- may see it: player, amount, notes, promo record. It believes p_actor. The
-- functions that call it are SECURITY DEFINER, owned by postgres, and pass
-- auth.uid(): fn_cashout_queue_v2, fn_cashout_escalate_v2, fn_cashout_request_card
-- and fn_notice_entry. Three migrations closed it to browsers; 20261230164000
-- granted it to `authenticated` when it replaced the body, so any signed-in account
-- could name a club owner as the actor and read a cashout. The Telemetry Exposure
-- check has been red on it since December 30, 5:33 PM Chicago.
--
-- Nothing in the client or the engine calls it, and no row policy does. Only the
-- grant changes: no body, no row, no lock on a table.
-- @live-proof: SELECT NOT has_function_privilege('authenticated','public.fn_notice_cashout_card(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_notice_cashout_card(uuid,uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_notice_cashout_card(uuid,uuid)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

REVOKE ALL ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) TO service_role;

DO $check$
DECLARE
  v_caller regprocedure;
BEGIN
  IF has_function_privilege('authenticated', 'public.fn_notice_cashout_card(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_notice_cashout_card(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a browser role still executes fn_notice_cashout_card';
  END IF;
  -- The doors keep working: each runs as an owner that may still execute it.
  FOREACH v_caller IN ARRAY ARRAY[
    'public.fn_cashout_queue_v2(uuid,text)',
    'public.fn_cashout_escalate_v2(uuid,uuid,uuid,uuid)',
    'public.fn_cashout_request_card(uuid)',
    'public.fn_notice_entry(uuid,uuid)'
  ]::regprocedure[] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
       WHERE p.oid = v_caller AND p.prosecdef
         AND has_function_privilege(p.proowner, 'public.fn_notice_cashout_card(uuid,uuid)', 'EXECUTE')
    ) THEN
      RAISE EXCEPTION '% would lose the cashout card', v_caller;
    END IF;
  END LOOP;
END $check$;

COMMIT;
