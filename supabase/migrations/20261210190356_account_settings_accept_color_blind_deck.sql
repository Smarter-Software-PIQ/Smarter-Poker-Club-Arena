-- The maintained UserSettings contract has 17 keys; this RPC accepted only 16.
-- PR #12748 introduced colorBlindDeck on 2026-12-06 without a SQL migration.
-- Production browser traces on 2026-12-10 showed its actual boolean save
-- refused with 22023 while the immediately preceding settings saves succeeded.
-- Read-only production capture at 18:57:51 UTC pinned the exact predecessor
-- below, including the current 55P03 refusal and its existing authority.
-- Add the real boolean to both validation lists, and change nothing else.
-- Native PostgreSQL proof executes that predecessor, this exact migration,
-- and every key derived from the maintained TypeScript UserSettings interface.
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-10 19:03:56 UTC.
-- @replaces-md5: public.fn_patch_account_settings(uuid,uuid,jsonb,text)=f3fbebe60b38957c9505f348dd8b5e2c
-- @live-proof: (md5(pg_get_functiondef('public.fn_patch_account_settings(uuid,uuid,jsonb,text)'::regprocedure)) = '25541dcd6e968719400693537a309f93' AND has_function_privilege('authenticated', 'public.fn_patch_account_settings(uuid,uuid,jsonb,text)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_patch_account_settings(uuid,uuid,jsonb,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_patch_account_settings(uuid,uuid,jsonb,text)', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
SET LOCAL transaction_timeout = '8s';
SET LOCAL standard_conforming_strings = on;

DO $repair$
DECLARE
  v_oid oid := to_regprocedure('public.fn_patch_account_settings(uuid,uuid,jsonb,text)');
  v_definition text;
  v_metadata jsonb;
  v_allowed text := $needle$'cardBack', 'fourColorDeck',$needle$;
  v_booleans text := $needle$'soundEnabled', 'fourColorDeck', 'showPotOdds'$needle$;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'Account settings authority is missing' USING ERRCODE = '55000';
  END IF;
  SELECT pg_get_functiondef(p.oid), to_jsonb(p) - 'prosrc'
    INTO v_definition, v_metadata FROM pg_proc p WHERE p.oid = v_oid;
  IF md5(v_definition) <> 'f3fbebe60b38957c9505f348dd8b5e2c' THEN
    RAISE EXCEPTION 'Account settings authority changed; review the current definition'
      USING ERRCODE = '55000';
  END IF;
  IF array_length(string_to_array(v_definition, v_allowed), 1) <> 2
     OR array_length(string_to_array(v_definition, v_booleans), 1) <> 2 THEN
    RAISE EXCEPTION 'Account settings validation targets are not exact'
      USING ERRCODE = '55000';
  END IF;
  v_definition := replace(v_definition, v_allowed,
    $replacement$'cardBack', 'fourColorDeck', 'colorBlindDeck',$replacement$);
  v_definition := replace(v_definition, v_booleans,
    $replacement$'soundEnabled', 'fourColorDeck', 'colorBlindDeck', 'showPotOdds'$replacement$);
  EXECUTE v_definition;
  IF md5(pg_get_functiondef(v_oid)) <> '25541dcd6e968719400693537a309f93'
     OR (SELECT to_jsonb(p) - 'prosrc' FROM pg_proc p WHERE p.oid = v_oid)
       IS DISTINCT FROM v_metadata THEN
    RAISE EXCEPTION 'Account settings result or authority changed unexpectedly'
      USING ERRCODE = '55000';
  END IF;
END;
$repair$;
COMMIT;
