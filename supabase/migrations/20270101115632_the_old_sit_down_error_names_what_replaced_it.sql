-- The old sit-down error names what replaced it.
--
-- WHY. orb1_buyin_transaction has refused every call since 2026-04-29 and says where to go instead. It
-- named fn_atomic_buyin, which nothing ever called and which 20270101090559 drops.
-- WHAT. The same refusal names fn_micro_task_convert_diamonds, the conversion players use. Text only:
-- the function still moves nothing and still refuses everybody. Before or after 20270101090559.
-- @replaces-md5: public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)=2616cd0479fff82aed919a1b3554732d
-- @live-proof: md5(pg_get_functiondef('public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)'::regprocedure)) = 'f3a29743fea3f8a6d318332bf355b8e9'
-- @live-proof: NOT has_function_privilege('anon','public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)','EXECUTE') AND has_function_privilege('service_role','public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)'::regprocedure))
     IS DISTINCT FROM '2616cd0479fff82aed919a1b3554732d' THEN
    RAISE EXCEPTION 'SIT_DOWN_ERROR_PREIMAGE_MISMATCH: public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)';
  END IF;
END
$before$;

CREATE OR REPLACE FUNCTION public.orb1_buyin_transaction(p_club_id uuid DEFAULT NULL::uuid, p_user_id uuid DEFAULT NULL::uuid, p_table_id uuid DEFAULT NULL::uuid, p_amount numeric DEFAULT 0, p_type text DEFAULT 'buyin'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Walkthrough Round 2 (2026-04-29): this RPC was a phantom that silently
  -- returned success. Caller /api/club-arena/buyin.js has zero clients (the
  -- canonical sit-flow goes direct to atomic_table_buyin from the browser).
  -- Hard-fail so any regression that re-routes traffic here surfaces loudly
  -- as an error instead of silently swallowing a buy-in.
  RAISE EXCEPTION 'orb1_buyin_transaction is deprecated - use atomic_table_buyin (sit) or fn_micro_task_convert_diamonds (Diamonds to chips)';
END;
$function$;

-- Who may call it is unchanged.
REVOKE ALL ON FUNCTION public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text) TO service_role;

DO $after$
BEGIN
  IF md5(pg_get_functiondef('public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)'::regprocedure))
     IS DISTINCT FROM 'f3a29743fea3f8a6d318332bf355b8e9' THEN
    RAISE EXCEPTION 'SIT_DOWN_ERROR_POSTIMAGE_MISMATCH: public.orb1_buyin_transaction(uuid,uuid,uuid,numeric,text)';
  END IF;
END
$after$;

-- @probe-for: public.orb1_buyin_transaction
DO $probe$
BEGIN
  PERFORM public.orb1_buyin_transaction(NULL::uuid, NULL::uuid, NULL::uuid, 0, 'buyin');
  RAISE EXCEPTION 'SIT_DOWN_ERROR_PROBE_ANSWERED';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE 'orb1_buyin_transaction is deprecated%fn_micro_task_convert_diamonds%' THEN RAISE; END IF;
END $probe$;

COMMIT;
