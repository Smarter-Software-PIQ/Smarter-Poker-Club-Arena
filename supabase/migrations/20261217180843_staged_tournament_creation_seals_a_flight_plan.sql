-- 20261217180843_staged_tournament_creation_seals_a_flight_plan.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- MULTI-FLIGHT: THE ATOMIC CREATE-PLUS-SEAL REQUEST ALSO SEALS A FLIGHT PLAN.
-- Requires 20261217165525 (fn_operator_seal_flight_plan).
--
-- WHAT THIS CHANGES. One body, fn_create_staged_tournament_request (production
-- md5 bd4765c82e2a4449bfbabbba1d25cc7e, as patched by 20261216182322), two
-- exact replacements; abort on drift:
--   1. A plan whose first stage says "kind": "flight" is sealed by
--      fn_operator_seal_flight_plan; every other plan by
--      fn_operator_seal_stage_plan exactly as before (a single-flight plan
--      carries no "kind" key; its seal refuses one).
--   2. The withdrawal replay (a retried request after the capability was
--      withdrawn answers from the original receipt) also accepts a sealed
--      multi-flight plan with its own rule version.
-- Same request lock, same receipt, same refusal and rollback as before: a
-- refused seal leaves no tournament behind (request_state not_created).
--
-- ROLLBACK: CREATE OR REPLACE the body without the two replacements.
--
-- @live-proof: (SELECT prosrc LIKE '%fn_operator_seal_flight_plan(v_id,p_plan)%' AND prosrc LIKE '%tournament.multi_day.multi_flight%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_create_staged_tournament_request(uuid,jsonb,uuid,uuid,jsonb)'::regprocedure)
-- @live-proof: (SELECT prosrc LIKE '%IF v_existed AND v_sealed%capability_unavailable%p.plan = p_plan%r.receipt = v_created%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_create_staged_tournament_request(uuid,jsonb,uuid,uuid,jsonb)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $patch$
DECLARE
  definition text;
  seal_old constant text := $o$    v_sealed:=public.fn_operator_seal_stage_plan(v_id,p_plan);$o$;
  seal_new constant text := $n$    -- A flight plan says so in its first stage; every other plan is sealed
    -- exactly as before (multi-flight, 20261217180843).
    v_sealed:=CASE WHEN p_plan->'stages'->0->>'kind' = 'flight'
      THEN public.fn_operator_seal_flight_plan(v_id,p_plan)
      ELSE public.fn_operator_seal_stage_plan(v_id,p_plan) END;$n$;
  replay_old constant text := $o$           AND p.capability_id = 'tournament.multi_day.single_flight' AND p.rule_version = 'multi-day-v1'$o$;
  replay_new constant text := $n$           AND ((p.capability_id = 'tournament.multi_day.single_flight' AND p.rule_version = 'multi-day-v1')
             OR (p.capability_id = 'tournament.multi_day.multi_flight' AND p.rule_version = 'multi-flight-v1'))$n$;
BEGIN
  IF to_regprocedure('public.fn_operator_seal_flight_plan(uuid,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'STAGED_FLIGHT_CREATE_PREREQUISITES_MISSING (20261217165525)' USING ERRCODE = '55000';
  END IF;
  SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.fn_create_staged_tournament_request(uuid,jsonb,uuid,uuid,jsonb)'::regprocedure
     AND p.prosecdef AND md5(p.prosrc) = 'bd4765c82e2a4449bfbabbba1d25cc7e';
  IF NOT FOUND
     OR (length(definition) - length(replace(definition, seal_old, ''))) <> length(seal_old)
     OR (length(definition) - length(replace(definition, replay_old, ''))) <> length(replay_old) THEN
    RAISE EXCEPTION 'STAGED_REQUEST_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
  definition := replace(definition, seal_old, seal_new);
  definition := replace(definition, replay_old, replay_new);
  EXECUTE definition;
END
$patch$;

DO $post$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.fn_create_staged_tournament_request(uuid,jsonb,uuid,uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_create_staged_tournament_request(uuid,jsonb,uuid,uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'STAGED_REQUEST_GRANTS_NOT_AS_DECLARED' USING ERRCODE = '42501';
  END IF;
END
$post$;

COMMIT;
