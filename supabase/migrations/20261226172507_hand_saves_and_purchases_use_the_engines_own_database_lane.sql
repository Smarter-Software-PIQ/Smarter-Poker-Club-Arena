-- 20261226172507_hand_saves_and_purchases_use_the_engines_own_database_lane.sql
--
-- MONEY HAS ITS OWN WAY IN. Hand saves, tournament purchases, cash buy-ins and seat moves may now reach their functions
-- over the engine's own database login, engine_lightning_lane, as Lightning and F06 dealing already do
-- (server/src/services/supabase/moneyLane.ts says why). The gateway stays the second way in.
--
-- smarter_private.fn_engine_money_lane(operation, args, actor headers):
--   * answers only that login, only with a durable commit, and runs as service_role;
--   * sets the same request context the gateway sets and runs the same request hook, so a replaced tournament manager is
--     refused here exactly as it is there;
--   * knows eight functions and the arguments of each, and refuses anything else;
--   * refuses a purchase or a seat move that does not name its own receipt, because the engine may send it twice.
-- The eight functions are not changed. No table, row or index changes. Revoking EXECUTE from the login sends everything
-- back through the gateway within a minute.
-- Proof: scripts/ci/test-money-has-its-own-lane.py
-- @live-proof: (to_regprocedure('smarter_private.fn_engine_money_lane(text,jsonb,jsonb)') IS NOT NULL AND has_function_privilege('engine_lightning_lane','smarter_private.fn_engine_money_lane(text,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','smarter_private.fn_engine_money_lane(text,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.fn_engine_money_lane(text,jsonb,jsonb)','EXECUTE'))
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.fn_engine_money_lane(p_operation text, p_args jsonb, p_actor_headers jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_fn text;
  v_allowed text[];
  v_named boolean;
  v_actor text := p_actor_headers ->> 'x-smarter-data-actor';
  v_protocol text := p_actor_headers ->> 'x-smarter-data-protocol';
  v_keys integer;
BEGIN
  IF session_user <> 'engine_lightning_lane' OR current_user <> 'service_role' THEN
    RAISE EXCEPTION 'MONEY_LANE_SESSION_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF current_setting('synchronous_commit') <> 'on' THEN
    RAISE EXCEPTION 'MONEY_LANE_DURABLE_COMMIT_REQUIRED' USING ERRCODE = '22023';
  END IF;
  IF p_args IS NULL OR jsonb_typeof(p_args) <> 'object' THEN
    RAISE EXCEPTION 'MONEY_LANE_ARGS_INVALID' USING ERRCODE = '22023';
  END IF;

  -- What each operation calls, the arguments it takes, and whether this request names its own receipt.
  CASE p_operation
    WHEN 'retain_hand' THEN
      v_fn := 'fn_ca_retain_hand_submission'; v_allowed := ARRAY['p_request']; v_named := true;
    WHEN 'commit_hand' THEN
      v_fn := 'fn_ca_commit_hand_submission'; v_allowed := ARRAY['p_submission_id','p_instance_id','p_lease_generation'];
      v_named := true;
    WHEN 'tournament_purchase' THEN
      v_fn := 'process_tournament_rebuy';
      v_allowed := ARRAY['p_tournament_id','p_user_id','p_rebuy_type','p_cost','p_chips','p_current_level','p_client_token'];
      v_named := btrim(coalesce(p_args ->> 'p_client_token', '')) <> '' OR p_args ->> 'p_rebuy_type' = 'addon';
    WHEN 'horse_addons_batch' THEN
      v_fn := 'fn_process_tournament_horse_addons_batch';
      v_allowed := ARRAY['p_tournament_id','p_horse_ids','p_current_level']; v_named := true;
    WHEN 'cash_buyin' THEN
      v_fn := 'atomic_table_buyin';
      v_allowed := ARRAY['p_user_id','p_table_id','p_seat_number','p_amount','p_auto_rebuy','p_club_id','p_idempotency_key'];
      v_named := p_args ->> 'p_idempotency_key' IS NOT NULL;
    WHEN 'horse_cash_rebuy' THEN
      v_fn := 'fn_horse_fund_from_treasury'; v_allowed := ARRAY['p_table_id','p_user_id','p_amount','p_op_id'];
      v_named := p_args ->> 'p_op_id' IS NOT NULL;
    WHEN 'move_player' THEN
      v_fn := 'fn_move_tournament_player';
      v_allowed := ARRAY['p_tournament_id','p_user_id','p_source_table_id','p_destination_table_id',
                         'p_destination_seat_number','p_request_id','p_source_mode'];
      v_named := p_args ->> 'p_request_id' IS NOT NULL;
    WHEN 'move_players_batch' THEN
      v_fn := 'fn_move_tournament_players_batch'; v_allowed := ARRAY['p_tournament_id','p_moves'];
      v_named := jsonb_typeof(p_args -> 'p_moves') = 'array'
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_args -> 'p_moves') m WHERE m ->> 'request_id' IS NULL);
    ELSE
      RAISE EXCEPTION 'MONEY_LANE_OPERATION_INVALID' USING ERRCODE = '22023';
  END CASE;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_args) k WHERE k <> ALL (v_allowed)) THEN
    RAISE EXCEPTION 'MONEY_LANE_ARGS_INVALID' USING ERRCODE = '22023';
  END IF;
  IF v_named IS NOT TRUE THEN
    RAISE EXCEPTION 'MONEY_LANE_RECEIPT_REQUIRED' USING ERRCODE = '22023';
  END IF;

  IF p_actor_headers IS NULL OR jsonb_typeof(p_actor_headers) <> 'object' THEN
    RAISE EXCEPTION 'MONEY_LANE_ACTOR_INVALID' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_keys FROM jsonb_object_keys(p_actor_headers);
  IF EXISTS (SELECT 1 FROM jsonb_each(p_actor_headers) e
              WHERE jsonb_typeof(e.value) <> 'string'
                 OR e.key NOT IN ('x-smarter-data-actor','x-smarter-data-protocol','x-smarter-tournament-id',
                                  'x-smarter-tournament-lease-generation'))
     OR ((v_actor = 'service' AND v_protocol = '1' AND v_keys = 2)
         OR (v_actor = 'tournament-manager' AND v_protocol = '2' AND v_keys = 4)) IS NOT TRUE THEN
    RAISE EXCEPTION 'MONEY_LANE_ACTOR_INVALID' USING ERRCODE = '22023';
  END IF;

  -- The request context the gateway sets, then the hook it runs before every request.
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.headers', p_actor_headers::text, true);
  PERFORM set_config('request.method', 'POST', true);
  PERFORM set_config('request.path', 'rpc/' || v_fn, true);
  PERFORM smarter_private.fn_smarter_data_api_pre_request();

  CASE p_operation
    WHEN 'retain_hand' THEN
      RETURN public.fn_ca_retain_hand_submission(p_args -> 'p_request');
    WHEN 'commit_hand' THEN
      RETURN public.fn_ca_commit_hand_submission((p_args ->> 'p_submission_id')::uuid, p_args ->> 'p_instance_id',
        (p_args ->> 'p_lease_generation')::uuid);
    WHEN 'tournament_purchase' THEN
      RETURN public.process_tournament_rebuy((p_args ->> 'p_tournament_id')::uuid, (p_args ->> 'p_user_id')::uuid,
        p_args ->> 'p_rebuy_type', (p_args ->> 'p_cost')::numeric, (p_args ->> 'p_chips')::numeric,
        (p_args ->> 'p_current_level')::integer, p_args ->> 'p_client_token');
    WHEN 'horse_addons_batch' THEN
      RETURN public.fn_process_tournament_horse_addons_batch((p_args ->> 'p_tournament_id')::uuid,
        CASE WHEN jsonb_typeof(p_args -> 'p_horse_ids') = 'array'
             THEN ARRAY(SELECT h.id::uuid FROM jsonb_array_elements_text(p_args -> 'p_horse_ids') WITH ORDINALITY h(id, n)
                         ORDER BY h.n) END,
        (p_args ->> 'p_current_level')::integer);
    WHEN 'cash_buyin' THEN
      PERFORM public.atomic_table_buyin((p_args ->> 'p_user_id')::uuid, (p_args ->> 'p_table_id')::uuid,
        (p_args ->> 'p_seat_number')::integer, (p_args ->> 'p_amount')::numeric,
        CASE WHEN p_args ? 'p_auto_rebuy' THEN (p_args ->> 'p_auto_rebuy')::boolean ELSE false END,
        (p_args ->> 'p_club_id')::uuid, (p_args ->> 'p_idempotency_key')::uuid);
      RETURN NULL;
    WHEN 'horse_cash_rebuy' THEN
      RETURN public.fn_horse_fund_from_treasury((p_args ->> 'p_table_id')::uuid, (p_args ->> 'p_user_id')::uuid,
        (p_args ->> 'p_amount')::numeric, (p_args ->> 'p_op_id')::uuid);
    WHEN 'move_player' THEN
      RETURN public.fn_move_tournament_player((p_args ->> 'p_tournament_id')::uuid, (p_args ->> 'p_user_id')::uuid,
        (p_args ->> 'p_source_table_id')::uuid, (p_args ->> 'p_destination_table_id')::uuid,
        (p_args ->> 'p_destination_seat_number')::integer, (p_args ->> 'p_request_id')::uuid, p_args ->> 'p_source_mode');
    WHEN 'move_players_batch' THEN
      RETURN public.fn_move_tournament_players_batch((p_args ->> 'p_tournament_id')::uuid, p_args -> 'p_moves');
  END CASE;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_engine_money_lane(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
DO $owner$
DECLARE
  v_could_create boolean := has_schema_privilege('service_role', 'smarter_private', 'CREATE');
BEGIN
  IF NOT v_could_create THEN GRANT CREATE ON SCHEMA smarter_private TO service_role; END IF;
  ALTER FUNCTION smarter_private.fn_engine_money_lane(text, jsonb, jsonb) OWNER TO service_role;
  IF NOT v_could_create THEN REVOKE CREATE ON SCHEMA smarter_private FROM service_role; END IF;
  GRANT EXECUTE ON FUNCTION smarter_private.fn_engine_money_lane(text, jsonb, jsonb) TO engine_lightning_lane;
END
$owner$;

-- @probe-for: smarter_private.fn_engine_money_lane
DO $probe$
BEGIN
  BEGIN
    PERFORM smarter_private.fn_engine_money_lane('commit_hand', '{}'::jsonb, '{}'::jsonb);
    RAISE EXCEPTION 'the money lane answered a session that is not the lane';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
COMMIT;
