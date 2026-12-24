-- 20261223151500_primetime_batch_doors_f06_fusion_triggers_and_rule_holds.sql
--
-- Prime-Time (20:00-22:00 America/Chicago) Phase 6 Database Hardening Suite (100% ordinary migration):
--   1. Additive engine-only tournament batch doors:
--        * public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer)
--        * public.fn_move_tournament_players_batch(uuid, jsonb)
--        * public.fn_ensure_late_registration_capacity_batch(uuid, integer)
--      Each resets transaction-local ca.tournament_rebuy_lane before and after per-item
--      subtransactions without calling caller-pinned lane helpers directly.
--   2. Additive batched F06 hand-number allocator & atomic fused F06 deal door, plus
--      idempotent-retry & seq >= 1 seat-distinctness fast path in fn_f06_retain_hand_continuation:
--        * public.fn_f06_allocate_hand_numbers_batch(bigint, integer)
--        * public.fn_f06_begin_and_retain_hand(uuid, uuid, uuid, bigint, uuid, bigint, uuid, text, text, text, text)
--        * public.fn_f06_retain_hand_continuation(uuid, uuid, uuid, bigint, bigint, text, text)
--   3. Inline hand_history trigger set-based rewrites and HOT fillfactor = 80:
--        * public.fn_enqueue_hand_daily_missions() (1 pre-aggregated user_daily_challenges read per hand, zero is_horse)
--        * public.fn_horse_exploit_accept_hand() (1 set-based key-ordered upsert per hand)
--        * fillfactor = 80 on smarter_private.f06_hand_permits (preserving wave7c autovacuum options, zero DELETE),
--          public.horse_exploit_profiles, and public.horse_brain_activity_rollup
--   4. Guarded supabase_realtime DROP TABLE for zero-subscriber public.audit_trail and public.unions
--      (preserving tournament_manager_wakes and tournament_bounty_obligations).
--   5. Prime-Time (19:45/19:49-22:30 America/Chicago) gentle sweep/prune caps & 19:35-19:48 pre-peak drain:
--        * public.sp_prune_hand_state_snapshots(integer)
--        * public.sp_ca_promo_profit_hourly_sweep(integer)
--      Zero cron-roster.tsv schedule changes.
--   6. Bounded 60000 ms tournament rule_hold_ms / rule_hold_kind parity across:
--        * public.fn_ca_hand_gap_unintended_delay(timestamptz, integer)
--        * smarter_private.reliability_runbook_hand_gap_classification(uuid, boolean, jsonb, timestamptz)
--        * public.fn_ca_felt_latency(timestamptz, timestamptz)
--
-- @replaces-md5: public.fn_f06_retain_hand_continuation(uuid,uuid,uuid,bigint,bigint,text,text)=64833fbf30f5e2011550f6f59f8a7fab
-- @replaces-md5: public.fn_enqueue_hand_daily_missions()=cae955969c367ed79926e1cc98ddc979
-- @replaces-md5: public.fn_horse_exploit_accept_hand()=350d48805b019c8eef1657ff6ccf238b
-- @replaces-md5: public.sp_prune_hand_state_snapshots(integer)=1e16aa2573c3b10ce23017320690b2a8
-- @replaces-md5: public.sp_ca_promo_profit_hourly_sweep(integer)=171b9a8b84091afe8f665715848457bf
-- @replaces-md5: public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)=d39ca7fb579b5e62676899c5c226dbcd
-- @replaces-md5: smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)=1f563acaca6779cbbce9c0099b114471
-- @replaces-md5: public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)=5fcadf06fb540700d88d563a253419cf
-- @live-proof: (to_regprocedure('public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)') IS NOT NULL AND to_regprocedure('public.fn_move_tournament_players_batch(uuid,jsonb)') IS NOT NULL AND to_regprocedure('public.fn_ensure_late_registration_capacity_batch(uuid,integer)') IS NOT NULL AND to_regprocedure('public.fn_f06_allocate_hand_numbers_batch(bigint,integer)') IS NOT NULL AND to_regprocedure('public.fn_f06_begin_and_retain_hand(uuid,uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_move_tournament_players_batch(uuid,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_move_tournament_players_batch(uuid,jsonb)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_move_tournament_players_batch(uuid,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ensure_late_registration_capacity_batch(uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ensure_late_registration_capacity_batch(uuid,integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ensure_late_registration_capacity_batch(uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_f06_allocate_hand_numbers_batch(bigint,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_f06_allocate_hand_numbers_batch(bigint,integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_f06_allocate_hand_numbers_batch(bigint,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_f06_begin_and_retain_hand(uuid,uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_f06_begin_and_retain_hand(uuid,uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_f06_begin_and_retain_hand(uuid,uuid,uuid,bigint,uuid,bigint,uuid,text,text,text,text)', 'EXECUTE'))
-- @live-proof: (position('60000 AS rule_hold_max_ms' IN pg_get_functiondef('public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)'::regprocedure)) > 0 AND position('rule_hold_kind' IN pg_get_functiondef('smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)'::regprocedure)) > 0 AND position('rule_hold_kind' IN pg_get_functiondef('public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)'::regprocedure)) > 0)
-- @live-proof: (NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename IN ('audit_trail', 'unions')))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1. Additive Tournament Batch Doors (Items #1, #6, #14)
-- ---------------------------------------------------------------------------

-- 1a. Batched AI Horse Add-On Purchases (<= 32 horses per call).
--     Never calls fn_ca_share_tournament_lane_for_rebuy directly (pinned by
--     fn_ca_settlement_lane_doctrine Rule 6); delegates per-horse to
--     public.process_tournament_rebuy while resetting transaction-local
--     ca.tournament_rebuy_lane before and after each per-horse subtransaction.
CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch(
  p_tournament_id uuid,
  p_horse_ids uuid[],
  p_current_level integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn_horse_addons_batch$
DECLARE
  v_rec record;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_taken integer := 0;
  v_completed integer := 0;
  v_ok_flag boolean;
  v_sqlstate text;
  v_sqlerrm text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch is engine-only'
      USING ERRCODE = '28000';
  END IF;

  IF p_tournament_id IS NULL THEN
    RAISE EXCEPTION 'p_tournament_id is required'
      USING ERRCODE = '22004';
  END IF;

  IF p_horse_ids IS NULL OR cardinality(p_horse_ids) = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'taken', 0,
      'completed', 0,
      'results', '[]'::jsonb
    );
  END IF;

  FOR v_rec IN
    WITH dedup AS (
      SELECT DISTINCT u.horse_id
        FROM unnest(p_horse_ids) AS u(horse_id)
       WHERE u.horse_id IS NOT NULL
    ),
    eligible AS (
      SELECT d.horse_id,
             (
               SELECT ts.table_id
                 FROM public.table_seats ts
                 JOIN public.tables tb ON tb.id = ts.table_id
                WHERE tb.tournament_id = p_tournament_id
                  AND ts.user_id = d.horse_id
                  AND ts.left_at IS NULL
                ORDER BY ts.table_id ASC
                LIMIT 1
             ) AS live_seat_table_id
        FROM dedup d
        JOIN public.profiles pr
          ON pr.id = d.horse_id
         AND pr.is_horse IS TRUE
       ORDER BY d.horse_id ASC
       LIMIT 32
    )
    SELECT e.horse_id
      FROM eligible e
     ORDER BY e.live_seat_table_id ASC NULLS LAST, e.horse_id ASC
  LOOP
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
    BEGIN
      v_res := public.process_tournament_rebuy(
        p_tournament_id,
        v_rec.horse_id,
        'addon',
        NULL,
        NULL,
        p_current_level,
        NULL
      );
      v_ok_flag := COALESCE((v_res->>'success')::boolean, false);
      v_completed := v_completed + 1;
      IF v_ok_flag THEN
        v_taken := v_taken + 1;
      END IF;
      v_results := v_results || jsonb_build_array(
        jsonb_build_object(
          'horse_id', v_rec.horse_id,
          'ok', true,
          'success', v_ok_flag,
          'result', v_res,
          'sqlstate', NULL,
          'error', NULL
        )
      );
    EXCEPTION
      WHEN query_canceled THEN
        PERFORM set_config('ca.tournament_rebuy_lane', '', true);
        RAISE;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_sqlerrm = MESSAGE_TEXT;
        v_results := v_results || jsonb_build_array(
          jsonb_build_object(
            'horse_id', v_rec.horse_id,
            'ok', false,
            'success', false,
            'result', NULL,
            'sqlstate', v_sqlstate,
            'error', v_sqlerrm
          )
        );
    END;
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'taken', v_taken,
    'completed', v_completed,
    'results', v_results
  );
END;
$fn_horse_addons_batch$;

REVOKE ALL ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer)
  TO service_role;

-- 1b. Batched Atomic Tournament Seat Moves (<= 16 moves per call).
--     Never calls fn_ca_share_tournament_lane_for_tables directly (pinned by
--     fn_ca_settlement_lane_doctrine Rule 8). Acquires the event's shared change
--     lane keys (R(id) exclusive, G shared, T(id) shared) and pre-locks
--     tournament_launch_receipts, tournaments FOR NO KEY UPDATE, and all
--     referenced source/destination tables in global ORDER BY tb.id FOR UPDATE
--     so multi-table moves never invert table lock order, then delegates each
--     move to public.fn_move_tournament_player inside its own subtransaction.
CREATE OR REPLACE FUNCTION public.fn_move_tournament_players_batch(
  p_tournament_id uuid,
  p_moves jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn_move_players_batch$
DECLARE
  v_item jsonb;
  v_table_ids uuid[];
  v_request_id uuid;
  v_user_id uuid;
  v_source_table_id uuid;
  v_destination_table_id uuid;
  v_destination_seat_number integer;
  v_source_mode text;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_moved_count integer := 0;
  v_sqlstate text;
  v_sqlerrm text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_move_tournament_players_batch is engine-only'
      USING ERRCODE = '28000';
  END IF;

  IF p_tournament_id IS NULL THEN
    RAISE EXCEPTION 'p_tournament_id is required'
      USING ERRCODE = '22004';
  END IF;

  IF p_moves IS NULL OR jsonb_typeof(p_moves) <> 'array' THEN
    RAISE EXCEPTION 'p_moves must be a JSON array'
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_moves) = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'moved_count', 0,
      'results', '[]'::jsonb
    );
  END IF;

  IF jsonb_array_length(p_moves) > 16 THEN
    RAISE EXCEPTION 'fn_move_tournament_players_batch accepts at most 16 moves per batch'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT t.tbl_id ORDER BY t.tbl_id), ARRAY[]::uuid[])
    INTO v_table_ids
    FROM (
      SELECT CASE
               WHEN (m.val->>'source_table_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               THEN (m.val->>'source_table_id')::uuid
             END AS src_id,
             CASE
               WHEN (m.val->>'destination_table_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               THEN (m.val->>'destination_table_id')::uuid
             END AS dst_id
        FROM jsonb_array_elements(p_moves) AS m(val)
    ) raw_ids
    CROSS JOIN LATERAL (VALUES (raw_ids.src_id), (raw_ids.dst_id)) AS t(tbl_id)
   WHERE t.tbl_id IS NOT NULL;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('ca:tournament-rebuy-lane:v1:' || p_tournament_id::text, 0)
  );
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-terminal-settlement:v1', 0)
  );
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-terminal-settlement:v1:' || p_tournament_id::text, 0)
  );

  IF cardinality(v_table_ids) > 0 THEN
    PERFORM 1
      FROM public.tournament_launch_receipts r
     WHERE r.tournament_id = p_tournament_id
     FOR UPDATE;
    PERFORM 1
      FROM public.tournaments t
     WHERE t.id = p_tournament_id
     FOR NO KEY UPDATE;
    PERFORM 1
      FROM public.tables tb
     WHERE tb.id = ANY(v_table_ids)
       AND tb.tournament_id = p_tournament_id
     ORDER BY tb.id ASC
     FOR NO KEY UPDATE;
  END IF;

  FOR v_item IN
    SELECT value FROM jsonb_array_elements(p_moves)
  LOOP
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
    BEGIN
      v_request_id := (v_item->>'request_id')::uuid;
      v_user_id := COALESCE((v_item->>'user_id')::uuid, (v_item->>'player_id')::uuid);
      v_source_table_id := (v_item->>'source_table_id')::uuid;
      v_destination_table_id := (v_item->>'destination_table_id')::uuid;
      v_destination_seat_number := (v_item->>'destination_seat_number')::integer;
      v_source_mode := COALESCE(v_item->>'source_mode', 'live_source');

      v_res := public.fn_move_tournament_player(
        p_tournament_id,
        v_user_id,
        v_source_table_id,
        v_destination_table_id,
        v_destination_seat_number,
        v_request_id,
        v_source_mode
      );
      v_moved_count := v_moved_count + 1;
      v_results := v_results || jsonb_build_array(
        jsonb_build_object(
          'request_id', v_request_id,
          'player_id', v_user_id,
          'ok', true,
          'result', v_res,
          'sqlstate', NULL,
          'error', NULL
        )
      );
    EXCEPTION
      WHEN query_canceled THEN
        PERFORM set_config('ca.tournament_rebuy_lane', '', true);
        RAISE;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_sqlerrm = MESSAGE_TEXT;
        v_results := v_results || jsonb_build_array(
          jsonb_build_object(
            'request_id', v_item->>'request_id',
            'player_id', COALESCE(v_item->>'user_id', v_item->>'player_id'),
            'ok', false,
            'result', NULL,
            'sqlstate', v_sqlstate,
            'error', v_sqlerrm
          )
        );
    END;
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'moved_count', v_moved_count,
    'results', v_results
  );
END;
$fn_move_players_batch$;

REVOKE ALL ON FUNCTION public.fn_move_tournament_players_batch(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_move_tournament_players_batch(uuid, jsonb)
  TO service_role;

-- 1c. Batched Late-Registration Table Capacity Expansion (1..16 tables in 1 RTT).
CREATE OR REPLACE FUNCTION public.fn_ensure_late_registration_capacity_batch(
  p_tournament_id uuid,
  p_max_tables integer DEFAULT 8
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn_capacity_batch$
DECLARE
  v_cap integer := LEAST(GREATEST(COALESCE(p_max_tables, 1), 1), 16);
  v_i integer;
  v_step jsonb := NULL;
  v_steps jsonb := '[]'::jsonb;
  v_created_ids jsonb := '[]'::jsonb;
  v_created_count integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ensure_late_registration_capacity_batch is engine-only'
      USING ERRCODE = '28000';
  END IF;

  IF p_tournament_id IS NULL THEN
    RAISE EXCEPTION 'p_tournament_id is required'
      USING ERRCODE = '22004';
  END IF;

  FOR v_i IN 1 .. v_cap LOOP
    v_step := public.fn_ensure_late_registration_capacity(p_tournament_id, 0);
    v_steps := v_steps || jsonb_build_array(v_step);
    IF COALESCE((v_step->>'created')::boolean, false) IS TRUE THEN
      v_created_count := v_created_count + 1;
      IF v_step ? 'table_id' AND v_step->>'table_id' IS NOT NULL THEN
        v_created_ids := v_created_ids || jsonb_build_array(v_step->>'table_id');
      END IF;
    ELSE
      EXIT;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'created_count', v_created_count,
    'created_table_ids', v_created_ids,
    'steps', v_steps,
    'last_step', v_step
  );
END;
$fn_capacity_batch$;

REVOKE ALL ON FUNCTION public.fn_ensure_late_registration_capacity_batch(uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ensure_late_registration_capacity_batch(uuid, integer)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Batched Hand Numbers, Fused F06 Deal RPC, & seq >= 1 Fast Path (#3, #9)
-- ---------------------------------------------------------------------------

-- 2a. Batched global F06 hand-number allocator (1..64 strictly increasing numbers).
--     Leaves smarter_private.f06_allocate_number_above and fn_f06_begin_hand untouched.
CREATE OR REPLACE FUNCTION public.fn_f06_allocate_hand_numbers_batch(
  p_floor bigint DEFAULT 1000000,
  p_count integer DEFAULT 32
)
RETURNS bigint[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'smarter_private', 'pg_temp'
AS $fn_alloc_batch$
DECLARE
  v_floor bigint := GREATEST(1000000, COALESCE(p_floor, 1000000));
  v_limit integer := LEAST(GREATEST(COALESCE(p_count, 1), 1), 64);
  v_i integer;
  v_n bigint;
  v_out bigint[] := ARRAY[]::bigint[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_f06_allocate_hand_numbers_batch is engine-only'
      USING ERRCODE = '28000';
  END IF;

  FOR v_i IN 1 .. v_limit LOOP
    v_n := smarter_private.f06_allocate_number_above(v_floor);
    v_out := array_append(v_out, v_n);
    v_floor := GREATEST(v_floor, v_n + 1);
  END LOOP;

  RETURN v_out;
END;
$fn_alloc_batch$;

REVOKE ALL ON FUNCTION public.fn_f06_allocate_hand_numbers_batch(bigint, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_f06_allocate_hand_numbers_batch(bigint, integer)
  TO service_role;

-- 2b. Optimize public.fn_f06_retain_hand_continuation:
--     1. Early lock & idempotent-retry short-circuit on smarter_private.hand_continuations
--        after permit + authority checks so retries skip SHA-256 hashing & JSONB parsing.
--     2. Single c_json := c.payload::jsonb parse when FOUND, skipping the seat-distinctness
--        subquery when c_json->'seats' = v->'seats' (already proven distinct at seq = 0).
CREATE OR REPLACE FUNCTION public.fn_f06_retain_hand_continuation(
  p_tournament_id uuid,
  p_lease_generation uuid,
  p_table_id uuid,
  p_hand_number bigint,
  p_sequence bigint,
  p_payload text,
  p_sha256 text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  h smarter_private.f06_hand_permits;
  c smarter_private.hand_continuations;
  v jsonb;
  c_json jsonb;
  v_c_found boolean := false;
BEGIN
  PERFORM smarter_private.lock_hand_continuation_maintenance_lane();
  PERFORM public.fn_ca_f06_share_table_lane(p_tournament_id, p_lease_generation, p_table_id);
  IF public.fn_platform_frozen() THEN RAISE EXCEPTION 'PLATFORM_FROZEN'; END IF;
  IF p_sequence IS NULL OR p_sequence < 0 OR p_hand_number IS NULL OR p_hand_number < 1
     OR p_payload IS NULL OR octet_length(p_payload) > 1048576
     OR p_sha256 IS NULL OR p_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO h FROM smarter_private.f06_hand_permits
   WHERE table_id = p_table_id AND hand_number = p_hand_number
     AND tournament_id = p_tournament_id FOR SHARE;
  IF h.permit_id IS NULL OR h.state <> 'reserved' OR h.evidence_id IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM public.tables tb WHERE tb.id = p_table_id
                     AND tb.tournament_id = p_tournament_id AND tb.f06_lifecycle = h.lifecycle)
     OR EXISTS (SELECT 1 FROM public.hand_atomic_commits a
                 WHERE a.table_id = p_table_id AND a.hand_number >= p_hand_number)
     OR EXISTS (SELECT 1 FROM public.hand_history hh
                 WHERE hh.table_id = p_table_id AND hh.hand_number >= p_hand_number)
     OR EXISTS (SELECT 1 FROM smarter_private.hand_submission_dispositions d
                 WHERE d.table_id = p_table_id AND d.hand_number = p_hand_number AND d.disposition = 'disposed') THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_ORIGINAL_UNPROVEN' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO c FROM smarter_private.hand_continuations
   WHERE table_id = p_table_id AND hand_number = p_hand_number FOR UPDATE;
  v_c_found := FOUND;

  -- Idempotent-retry fast path: exact stored payload & sha256 were already verified on write.
  IF v_c_found THEN
    IF c.writer_generation IS DISTINCT FROM p_lease_generation
       OR c.original_generation IS DISTINCT FROM h.generation
       OR c.permit_id IS DISTINCT FROM h.permit_id THEN
      RAISE EXCEPTION 'HAND_CONTINUATION_WRITER_FENCED' USING ERRCODE = '42501';
    END IF;
    IF c.hand_number = p_hand_number
       AND c.sequence = p_sequence
       AND c.payload_sha256 = p_sha256
       AND c.payload = p_payload THEN
      RETURN jsonb_build_object('ok', true, 'table_id', p_table_id, 'hand_number', p_hand_number::text,
        'sequence', p_sequence::text, 'sha256', p_sha256, 'writer_generation', c.writer_generation);
    END IF;
  END IF;

  IF encode(extensions.digest(p_payload, 'sha256'), 'hex') IS DISTINCT FROM p_sha256 THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;
  v := p_payload::jsonb;
  IF v->>'version' IS DISTINCT FROM '1' OR v#>>'{batch,version}' IS DISTINCT FROM '1'
     OR v#>>'{batch,sequence}' IS DISTINCT FROM p_sequence::text
     OR v#>>'{original,tournament_id}' IS DISTINCT FROM h.tournament_id::text
     OR v#>>'{original,table_id}' IS DISTINCT FROM h.table_id::text
     OR v#>>'{original,hand_number}' IS DISTINCT FROM h.hand_number::text
     OR v#>>'{original,permit_id}' IS DISTINCT FROM h.permit_id::text
     OR v#>>'{original,lifecycle}' IS DISTINCT FROM h.lifecycle::text
     OR v#>>'{original,custody_id}' IS DISTINCT FROM h.custody_id::text
     OR v#>>'{original,lease_generation}' IS DISTINCT FROM h.generation::text
     OR jsonb_typeof(v->'seats') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v#>'{batch,events}') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v#>'{batch,engine}') IS DISTINCT FROM 'object'
     OR jsonb_typeof(v#>'{batch,controller}') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_BINDING_CHANGED' USING ERRCODE = '22023';
  END IF;

  IF v_c_found THEN
    c_json := c.payload::jsonb;
    IF (c_json->'seats') IS DISTINCT FROM (v->'seats') THEN
      RAISE EXCEPTION 'HAND_CONTINUATION_WRITER_FENCED' USING ERRCODE = '42501';
    END IF;
    IF jsonb_array_length(v->'seats') NOT BETWEEN 2 AND 9 THEN
      RAISE EXCEPTION 'HAND_CONTINUATION_ROSTER_INVALID' USING ERRCODE = '22023';
    END IF;
    IF p_sequence <= c.sequence OR p_sequence <> c.sequence + 1 THEN
      RAISE EXCEPTION 'HAND_CONTINUATION_SEQUENCE_CHANGED' USING ERRCODE = '55000';
    END IF;
    UPDATE smarter_private.hand_continuations SET sequence = p_sequence, payload = p_payload,
      payload_sha256 = p_sha256, updated_at = clock_timestamp()
     WHERE table_id = p_table_id AND hand_number = p_hand_number;
  ELSE
    IF jsonb_array_length(v->'seats') NOT BETWEEN 2 AND 9
       OR (SELECT count(DISTINCT x->>'user_id') FROM jsonb_array_elements(v->'seats') x)
            <> jsonb_array_length(v->'seats') THEN
      RAISE EXCEPTION 'HAND_CONTINUATION_ROSTER_INVALID' USING ERRCODE = '22023';
    END IF;
    IF h.generation IS DISTINCT FROM p_lease_generation OR p_sequence <> 0
       OR v#>'{batch,events}' <> '[]'::jsonb THEN
      RAISE EXCEPTION 'HAND_CONTINUATION_ANCHOR_REQUIRED' USING ERRCODE = '55000';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v->'seats') x
                WHERE NOT EXISTS (SELECT 1 FROM public.table_seats s
                  WHERE s.id::text = x->>'seat_id' AND s.table_id = p_table_id
                    AND s.user_id::text = x->>'user_id' AND s.left_at IS NULL
                    AND s.joined_at = (x->>'seat_joined_at')::timestamptz
                    AND s.stack = (x->>'stack_before')::numeric)) THEN
      RAISE EXCEPTION 'HAND_CONTINUATION_ROSTER_CHANGED' USING ERRCODE = '55000';
    END IF;
    INSERT INTO smarter_private.hand_continuation_dispositions(table_id, hand_number, disposition)
      VALUES(p_table_id, p_hand_number, 'retained') ON CONFLICT(table_id, hand_number) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM smarter_private.hand_continuation_dispositions d
                   WHERE d.table_id = p_table_id AND d.hand_number = p_hand_number AND d.disposition = 'retained') THEN
      RAISE EXCEPTION 'HAND_CONTINUATION_ALREADY_DISPOSED' USING ERRCODE = '55000';
    END IF;
    INSERT INTO smarter_private.hand_continuations
      (table_id, hand_number, tournament_id, permit_id, original_generation, writer_generation,
       sequence, payload, payload_sha256)
    VALUES (p_table_id, p_hand_number, p_tournament_id, h.permit_id, h.generation,
      p_lease_generation, p_sequence, p_payload, p_sha256);
  END IF;
  RETURN jsonb_build_object('ok', true, 'table_id', p_table_id, 'hand_number', p_hand_number::text,
    'sequence', p_sequence::text, 'sha256', p_sha256, 'writer_generation', p_lease_generation);
END $function$;

REVOKE ALL ON FUNCTION public.fn_f06_retain_hand_continuation(uuid, uuid, uuid, bigint, bigint, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_f06_retain_hand_continuation(uuid, uuid, uuid, bigint, bigint, text, text)
  TO service_role;

-- 2c. Atomic Fused F06 Deal RPC: begins permit + retains seq 0 (and optional seq 1) in 1 RTT.
--     Subtransaction guarantees no permit is ever stranded without its seq 0 continuation.
CREATE OR REPLACE FUNCTION public.fn_f06_begin_and_retain_hand(
  p_tournament_id uuid,
  p_lease_generation uuid,
  p_table_id uuid,
  p_lifecycle bigint,
  p_permit_id uuid,
  p_hand_number bigint,
  p_custody_id uuid,
  p_seq0_payload text,
  p_seq0_sha256 text,
  p_seq1_payload text DEFAULT NULL,
  p_seq1_sha256 text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'smarter_private', 'extensions', 'pg_temp'
AS $fn_f06_fused$
DECLARE
  v_begin jsonb;
  v_r0 jsonb;
  v_r1 jsonb := NULL;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_f06_begin_and_retain_hand is engine-only'
      USING ERRCODE = '28000';
  END IF;

  IF p_seq0_payload IS NULL OR p_seq0_sha256 IS NULL THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_INPUT_INVALID'
      USING ERRCODE = '22023';
  END IF;

  IF (p_seq1_payload IS NULL) <> (p_seq1_sha256 IS NULL) THEN
    RAISE EXCEPTION 'HAND_CONTINUATION_INPUT_INVALID'
      USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_begin := public.fn_f06_begin_hand(
      p_tournament_id,
      p_lease_generation,
      p_table_id,
      p_lifecycle,
      p_permit_id,
      p_hand_number,
      p_custody_id
    );
    IF COALESCE((v_begin->>'ok')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'ok', false,
        'stage', 'begin_hand',
        'reason', v_begin->>'reason',
        'begin', v_begin
      );
    END IF;

    v_r0 := public.fn_f06_retain_hand_continuation(
      p_tournament_id,
      p_lease_generation,
      p_table_id,
      p_hand_number,
      0,
      p_seq0_payload,
      p_seq0_sha256
    );
    IF COALESCE((v_r0->>'ok')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'F06_FUSED_SEQ0_NOT_OK' USING ERRCODE = '55000';
    END IF;

    IF p_seq1_payload IS NOT NULL THEN
      v_r1 := public.fn_f06_retain_hand_continuation(
        p_tournament_id,
        p_lease_generation,
        p_table_id,
        p_hand_number,
        1,
        p_seq1_payload,
        p_seq1_sha256
      );
      IF COALESCE((v_r1->>'ok')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'F06_FUSED_SEQ1_NOT_OK' USING ERRCODE = '55000';
      END IF;
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      RAISE;
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'begin', v_begin,
    'seq0', v_r0,
    'seq1', v_r1
  );
END;
$fn_f06_fused$;

REVOKE ALL ON FUNCTION public.fn_f06_begin_and_retain_hand(uuid, uuid, uuid, bigint, uuid, bigint, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_f06_begin_and_retain_hand(uuid, uuid, uuid, bigint, uuid, bigint, uuid, text, text, text, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Inline hand_history Trigger Set-Based Rewrites, Outbox Fast-Path & HOT fillfactor (#2, #8)
-- ---------------------------------------------------------------------------

-- 3a. public.fn_enqueue_hand_daily_missions():
--     Pre-aggregates user_daily_challenges ONCE across all valid seat user_ids in the hand
--     instead of up to 9 per-seat SELECTs inside the loop. Never reads horse identity.
CREATE OR REPLACE FUNCTION public.fn_enqueue_hand_daily_missions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_event jsonb;
  v_uid uuid;
  v_uids uuid[];
  v_udc_map jsonb := '{}'::jsonb;
  v_in_window boolean := false;
  v_at timestamptz;
  v_amounts jsonb;
  v_magnitudes jsonb;
  v_values jsonb;
  v_day text;
  v_week text;
  v_month text;
  v_inert boolean;
BEGIN
  IF jsonb_typeof(NEW.daily_mission_events)<>'array' THEN RETURN NEW; END IF;
  v_at := coalesce(NEW.ended_at,NEW.created_at,now());
  v_day := to_char((v_at AT TIME ZONE 'utc')::date,'YYYY-MM-DD');
  v_week := 'W'||to_char(date_trunc('week',v_at AT TIME ZONE 'utc')::date,'YYYY-MM-DD');
  v_month := 'M'||to_char(v_at AT TIME ZONE 'utc','YYYY-MM');
  v_in_window := (v_at >= now() - interval '35 days' AND v_at <= now() + interval '1 minute');

  IF v_in_window THEN
    BEGIN
      SELECT array_agg(DISTINCT (e.value->>'user_id')::uuid)
        INTO v_uids
        FROM jsonb_array_elements(NEW.daily_mission_events) e
       WHERE (e.value->>'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

      IF v_uids IS NOT NULL AND cardinality(v_uids) > 0 THEN
        SELECT COALESCE(
                 jsonb_object_agg(
                   q.user_id::text,
                   to_jsonb(q.incomplete_types)
                 ) FILTER (WHERE q.fully_assigned),
                 '{}'::jsonb
               )
          INTO v_udc_map
          FROM (
            SELECT u.user_id,
                   (count(*) FILTER (WHERE u.assigned_date=v_day)=5
                    AND count(*) FILTER (WHERE u.assigned_date=v_week)=3
                    AND count(*) FILTER (WHERE u.assigned_date=v_month)=2
                    AND NOT bool_or(u.tier_snapshot IS DISTINCT FROM CASE u.assigned_date
                          WHEN v_day THEN 'daily' WHEN v_week THEN 'weekly' ELSE 'monthly' END)) AS fully_assigned,
                   COALESCE(
                     array_agg(DISTINCT u.challenge_type_snapshot) FILTER (WHERE u.completed = false),
                     ARRAY[]::text[]
                   ) AS incomplete_types
              FROM public.user_daily_challenges u
             WHERE u.user_id = ANY(v_uids)
               AND u.assigned_date IN (v_day,v_week,v_month)
             GROUP BY u.user_id
          ) q;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_udc_map := '{}'::jsonb;
    END;
  END IF;

  FOR v_event IN
    SELECT value FROM jsonb_array_elements(NEW.daily_mission_events)
     ORDER BY value->>'user_id',value::text
  LOOP
    BEGIN
      v_uid := (v_event->>'user_id')::uuid;
      IF v_uid IS NULL THEN CONTINUE; END IF;
      v_amounts := v_event->'amounts';
      v_magnitudes := coalesce(v_event->'magnitudes','{}'::jsonb);
      v_values := coalesce(v_event->'values','{}'::jsonb);

      v_inert := false;
      BEGIN
        IF v_in_window
           AND (v_udc_map ? v_uid::text)
           AND jsonb_typeof(v_amounts)='object'
           AND jsonb_typeof(v_magnitudes)='object'
           AND jsonb_typeof(v_values)='object'
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_object_keys(v_amounts) key
              WHERE key NOT IN ('hands_played','hands_won','showdowns',
                'showdowns_won','hands_won_no_showdown','big_pots',
                'strong_hands','chips_won','tournaments_played','friends_added'))
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_each_text(v_amounts) item
              WHERE CASE
                WHEN item.value ~ '^\d+$' THEN
                  item.value::numeric < 0
                  OR (item.key = 'chips_won' AND item.value::numeric > 1000000000)
                  OR (item.key <> 'chips_won' AND item.value::numeric > 2500)
                ELSE true
              END)
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_each_text(v_magnitudes) item
              WHERE CASE
                WHEN item.value ~ '^\d+(\.\d+)?$' THEN
                  item.value::numeric < 0 OR item.value::numeric > 1000000000
                ELSE true
              END)
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_each(v_values) item
              WHERE item.key NOT IN ('big_pots','strong_hands')
                 OR jsonb_typeof(item.value) <> 'array'
                 OR jsonb_array_length(item.value) > 2500
                 OR NOT (v_amounts ? item.key)
                 OR jsonb_array_length(item.value) <> (v_amounts ->> item.key)::integer)
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_each(v_values) category
             CROSS JOIN LATERAL jsonb_array_elements(category.value) AS candidate(value)
              WHERE CASE
                WHEN jsonb_typeof(candidate.value) = 'number' THEN
                  candidate.value::text::numeric < 0
                  OR candidate.value::text::numeric > 1000000000
                  OR (category.key = 'strong_hands' AND candidate.value::text::numeric > 20)
                ELSE true
              END)
        THEN
          v_inert := NOT EXISTS (
            SELECT 1
              FROM jsonb_array_elements_text(v_udc_map -> (v_uid::text)) AS inc_type
             WHERE v_amounts ? inc_type
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_inert := false;
      END;
      IF v_inert THEN CONTINUE; END IF;

      INSERT INTO public.daily_challenge_event_outbox
        (user_id,event_key,amounts,magnitudes,threshold_values,occurred_at)
      VALUES (
        v_uid,
        'hand:'||NEW.id::text,
        v_amounts,
        v_magnitudes,
        v_values,
        v_at
      )
      ON CONFLICT (user_id,event_key) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Daily Missions hand event % could not be queued: %',NEW.id,SQLERRM;
    END;
  END LOOP;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_enqueue_hand_daily_missions()
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_enqueue_hand_daily_missions() TO postgres;

-- 3b. public.fn_horse_exploit_accept_hand():
--     Replaces per-actor INSERT loop with ONE set-based key-ordered upsert statement.
CREATE OR REPLACE FUNCTION public.fn_horse_exploit_accept_hand()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_mode text;
  v_size text;
  v_increments jsonb;
BEGIN
  IF NEW.game_variant IS NULL
     OR NEW.game_variant NOT IN ('nlh','plo4','plo5','plo6','plo8','flh','flo8','short_deck','pineapple') THEN
    RETURN NEW;
  END IF;
  v_increments := public.fn_horse_exploit_increments(NEW.actions);
  IF v_increments IS NULL OR jsonb_typeof(v_increments) <> 'object' OR v_increments = '{}'::jsonb THEN
    RETURN NEW;
  END IF;
  v_mode := CASE WHEN NEW.tournament_id IS NULL THEN 'cash' ELSE 'tournament' END;
  v_size := CASE
    WHEN coalesce(NEW.horse_exploit_dealt_count, jsonb_array_length(NEW.players)) <= 2 THEN 'hu'
    WHEN coalesce(NEW.horse_exploit_dealt_count, jsonb_array_length(NEW.players)) <= 5 THEN 'short'
    ELSE 'full'
  END;
  -- Sorted lock acquisition protects simultaneous multi-table players in one set-based write.
  INSERT INTO public.horse_exploit_profiles(user_id, variant, mode, size, counters, observed_hands)
  SELECT actor.key, NEW.game_variant, v_mode, v_size, actor.value, 1
    FROM jsonb_each(v_increments) AS actor(key, value)
   ORDER BY actor.key
  ON CONFLICT (user_id, variant, mode, size) DO UPDATE SET
    counters = public.fn_horse_exploit_add(horse_exploit_profiles.counters, EXCLUDED.counters),
    observed_hands = horse_exploit_profiles.observed_hands + 1,
    updated_at = clock_timestamp();
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.fn_horse_exploit_accept_hand()
  FROM PUBLIC, anon, authenticated, service_role;

-- 3c. HOT-update fillfactor = 80 on f06_hand_permits (zero DELETE, preserving all Wave 7C
--     autovacuum options), horse_exploit_profiles, and horse_brain_activity_rollup.
DO $hot_fillfactor$
BEGIN
  IF to_regclass('smarter_private.f06_hand_permits') IS NOT NULL THEN
    ALTER TABLE smarter_private.f06_hand_permits SET (
      fillfactor = 80,
      autovacuum_vacuum_scale_factor = 0.0,
      autovacuum_vacuum_threshold = 2000,
      autovacuum_vacuum_insert_scale_factor = 0.0,
      autovacuum_vacuum_insert_threshold = 5000,
      autovacuum_analyze_scale_factor = 0.0,
      autovacuum_analyze_threshold = 2000,
      autovacuum_vacuum_cost_delay = 2,
      autovacuum_vacuum_cost_limit = 2000
    );
  END IF;

  IF to_regclass('public.horse_exploit_profiles') IS NOT NULL THEN
    ALTER TABLE public.horse_exploit_profiles SET (fillfactor = 80);
  END IF;

  IF to_regclass('public.horse_brain_activity_rollup') IS NOT NULL THEN
    ALTER TABLE public.horse_brain_activity_rollup SET (fillfactor = 80);
  END IF;
END $hot_fillfactor$;

-- ---------------------------------------------------------------------------
-- 4. Guarded supabase_realtime Drop of Zero-Subscriber audit_trail & unions (#12)
-- ---------------------------------------------------------------------------
DO $realtime_drop$
DECLARE
  v_before text[];
  v_expected text[];
  v_after text[];
  v_audit_sub boolean := false;
  v_unions_sub boolean := false;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RETURN;
  END IF;

  IF to_regclass('realtime.subscription') IS NOT NULL THEN
    IF to_regclass('public.audit_trail') IS NOT NULL THEN
      EXECUTE $q$SELECT EXISTS (
        SELECT 1 FROM realtime.subscription
         WHERE entity = 'public.audit_trail'::regclass)$q$
        INTO v_audit_sub;
    END IF;
    IF to_regclass('public.unions') IS NOT NULL THEN
      EXECUTE $q$SELECT EXISTS (
        SELECT 1 FROM realtime.subscription
         WHERE entity = 'public.unions'::regclass)$q$
        INTO v_unions_sub;
    END IF;
  END IF;

  IF v_audit_sub THEN
    RAISE EXCEPTION 'refused: a live Realtime subscription names public.audit_trail';
  END IF;
  IF v_unions_sub THEN
    RAISE EXCEPTION 'refused: a live Realtime subscription names public.unions';
  END IF;

  SELECT coalesce(array_agg(schemaname || '.' || tablename ORDER BY 1), '{}')
    INTO v_before
    FROM pg_publication_tables
   WHERE pubname = 'supabase_realtime';

  v_expected := v_before;

  IF 'public.audit_trail' = ANY (v_before) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.audit_trail;
    v_expected := array_remove(v_expected, 'public.audit_trail');
  END IF;

  IF 'public.unions' = ANY (v_before) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.unions;
    v_expected := array_remove(v_expected, 'public.unions');
  END IF;

  SELECT coalesce(array_agg(schemaname || '.' || tablename ORDER BY 1), '{}')
    INTO v_after
    FROM pg_publication_tables
   WHERE pubname = 'supabase_realtime';

  IF v_after IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'post-check: supabase_realtime membership differed from expected (before %, after %)',
      v_before, v_after;
  END IF;
END $realtime_drop$;

-- ---------------------------------------------------------------------------
-- 5. Prime-Time Gentle Pruning/Sweep Budgets & 19:35-19:48 Pre-Peak Drain (#7, #16)
--    Zero cron-roster.tsv schedule changes.
-- ---------------------------------------------------------------------------

-- 5a. public.sp_prune_hand_state_snapshots(integer):
--     * Pre-peak 19:35-19:48 America/Chicago: 7s drain deadline (v_page <= 50) +
--       bounded FK-safe drain of consumed tournament_manager_wakes older than 2 hours.
--     * Prime Time 19:49-22:30 America/Chicago: gentle micro-batches (v_page <= 20, 2s deadline).
CREATE OR REPLACE FUNCTION public.sp_prune_hand_state_snapshots(p_batch integer DEFAULT 5000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '12s'
AS $$
DECLARE
  v_cursor smarter_private.snapshot_retention_scan;
  v_seen integer := 0;
  v_page integer;
  v_page_cap integer := 50;
  v_page_seen integer;
  v_last_at timestamptz;
  v_last_id uuid;
  v_n integer;
  v_deleted integer := 0;
  v_limit integer := LEAST(10000, GREATEST(COALESCE(p_batch, 5000), 1));
  v_local_time time := (clock_timestamp() AT TIME ZONE 'America/Chicago')::time;
  v_pre_peak boolean := (v_local_time BETWEEN time '19:35' AND time '19:48');
  v_prime_time boolean := (v_local_time BETWEEN time '19:49' AND time '22:30');
  v_deadline timestamptz := clock_timestamp() + CASE
    WHEN v_pre_peak THEN interval '7 seconds'
    WHEN v_prime_time THEN interval '2 seconds'
    ELSE interval '8 seconds'
  END;
  v_wake_tourn_id uuid;
BEGIN
  IF v_prime_time THEN
    v_page_cap := 20;
  END IF;

  -- Pre-peak 19:35-19:48 America/Chicago: bounded FK-safe drain of consumed
  -- tournament_manager_wakes older than 2 hours so wake table enters 20:00 CST lean.
  IF v_pre_peak
     AND to_regclass('public.tournament_manager_wakes') IS NOT NULL
     AND pg_catalog.pg_try_advisory_xact_lock(hashtextextended('ca_prune_tournament_manager_wakes', 0)) THEN
    FOR v_wake_tourn_id IN
      SELECT DISTINCT s.tournament_id
        FROM (
          SELECT w.tournament_id
            FROM public.tournament_manager_wakes w
           WHERE w.consumed_at IS NOT NULL
             AND w.consumed_at < now() - interval '2 hours'
             AND (
               to_regclass('public.tournament_capacity_table_receipts') IS NULL
               OR NOT EXISTS (
                 SELECT 1
                   FROM public.tournament_capacity_table_receipts r
                  WHERE r.manager_wake_id = w.id
               )
             )
           ORDER BY w.id
           LIMIT 2000
        ) s
       ORDER BY s.tournament_id
    LOOP
      PERFORM pg_advisory_xact_lock_shared(
        hashtextextended('ca:tournament-manager-wakes:v1:' || v_wake_tourn_id::text, 0)
      );
    END LOOP;

    DELETE FROM public.tournament_manager_wakes
     WHERE ctid IN (
       SELECT w.ctid
         FROM public.tournament_manager_wakes w
        WHERE w.consumed_at IS NOT NULL
          AND w.consumed_at < now() - interval '2 hours'
          AND (
            to_regclass('public.tournament_capacity_table_receipts') IS NULL
            OR NOT EXISTS (
              SELECT 1
                FROM public.tournament_capacity_table_receipts r
               WHERE r.manager_wake_id = w.id
            )
          )
        ORDER BY w.id
        LIMIT 2000
          FOR UPDATE OF w SKIP LOCKED
     );
  END IF;

  SELECT * INTO v_cursor FROM smarter_private.snapshot_retention_scan
   WHERE singleton FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 0; END IF;

  LOOP
    EXIT WHEN v_seen >= v_limit OR clock_timestamp() >= v_deadline;
    v_page := LEAST(v_page_cap, v_limit - v_seen);
    WITH page AS MATERIALIZED (
      SELECT s.id,s.created_at,s.table_id,s.hand_number FROM public.hand_state_snapshots s
       WHERE s.created_at >= v_cursor.through_at
         AND (s.created_at,s.id) > (v_cursor.through_at,v_cursor.after_id)
         AND s.created_at < statement_timestamp()-interval '8 days'
       ORDER BY s.created_at,s.id LIMIT v_page
    ), certified AS MATERIALIZED (
      SELECT p.id FROM page p
       WHERE EXISTS (SELECT 1 FROM smarter_private.horse_adaptive_disposal_certificates c
                      WHERE c.table_id=p.table_id AND c.hand_number=p.hand_number)
         AND NOT EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits fp
                          WHERE fp.table_id=p.table_id AND fp.hand_number=p.hand_number AND fp.state='reserved')
    ), doomed AS (
      DELETE FROM public.hand_state_snapshots h USING certified c
       WHERE h.id=c.id
         AND h.created_at < statement_timestamp()-interval '8 days'
         AND NOT EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits p
                          WHERE p.table_id=h.table_id AND p.hand_number=h.hand_number AND p.state='reserved')
         AND smarter_private.horse_snapshot_disposable(h.id)
       RETURNING 1
    )
    SELECT (SELECT count(*) FROM doomed),
           (SELECT count(*) FROM page),
           (SELECT created_at FROM page ORDER BY created_at DESC,id DESC LIMIT 1),
           (SELECT id FROM page ORDER BY created_at DESC,id DESC LIMIT 1)
      INTO v_n,v_page_seen,v_last_at,v_last_id;
    EXIT WHEN v_page_seen=0;
    v_deleted := v_deleted+v_n;
    v_seen := v_seen+v_page_seen;
    v_cursor.through_at := v_last_at;
    v_cursor.after_id := v_last_id;
    EXIT WHEN v_page_seen < v_page;
  END LOOP;

  IF v_seen=0 THEN
    v_cursor.through_at := '-infinity';
    v_cursor.after_id := '00000000-0000-0000-0000-000000000000';
  END IF;

  UPDATE smarter_private.snapshot_retention_scan
     SET through_at=v_cursor.through_at,after_id=v_cursor.after_id,
         examined=examined+v_seen,updated_at=clock_timestamp() WHERE singleton;
  RETURN v_deleted;
END
$$;

REVOKE ALL ON FUNCTION public.sp_prune_hand_state_snapshots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sp_prune_hand_state_snapshots(integer) TO service_role;

-- 5b. public.sp_ca_promo_profit_hourly_sweep(integer):
--     Keeps PROCEDURE with proconfig IS NULL, internal COMMITs, POST-ACT CACHE SYNC,
--     and human-first ordering; caps v_budget <= 6s during Prime Time 19:45-22:30 America/Chicago.
CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(
  IN p_budget_seconds integer DEFAULT 15
)
LANGUAGE plpgsql
AS $procedure$
DECLARE
  -- PROMO_P2_20261221
  r             record;
  t_start       timestamptz := clock_timestamp();
  t0            timestamptz;
  v_err         text;
  v_unlock      uuid[];
  v_met         uuid[];
  v_act_mutated boolean;
  v_rows_u      integer;
  v_rows_m      integer;
  v_budget      integer := GREATEST(5, LEAST(COALESCE(p_budget_seconds, 15), 100));
  v_key         integer := hashtext('ca-promo-profit-hourly-sweep');
BEGIN
  IF public.fn_platform_frozen() THEN RETURN; END IF;
  IF NOT pg_try_advisory_lock(v_key) THEN RETURN; END IF;

  IF (clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30' THEN
    v_budget := LEAST(v_budget, 6);
  END IF;

  FOR r IN
    SELECT a.club_id, a.user_id
      FROM (
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o
                            WHERE o.grant_id = g.id)
        UNION
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
         WHERE g.closed_at IS NULL
      ) a
      LEFT JOIN public.profiles p
        ON p.id = a.user_id
      LEFT JOIN public.ca_promo_profit_sweep_state s
        ON s.club_id = a.club_id AND s.user_id = a.user_id
      LEFT JOIN public.ca_promo_fee_state_cache k
        ON k.club_id = a.club_id AND k.user_id = a.user_id
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN k.club_id IS NULL
            OR k.valid_until <= clock_timestamp()
            OR k.computed_at <= clock_timestamp() - interval '6 hours'
            OR (s.last_swept_at IS NOT NULL AND k.computed_at > s.last_swept_at + interval '10 seconds')
          THEN true
          ELSE k.signature IS DISTINCT FROM public.fn_ca_promo_fee_state_signature(a.club_id, a.user_id)
        END AS sig_stale
      ) st
     WHERE s.last_swept_at IS NULL
        OR (
          st.sig_stale
          AND (s.last_error IS NULL OR s.last_swept_at <= clock_timestamp() - interval '5 minutes')
        )
        OR (
          s.last_swept_at <= clock_timestamp() - interval '1 hour'
          AND (
            EXISTS (
              SELECT 1 FROM public.rake_attributions ra
               WHERE ra.player_id = a.user_id AND ra.club_id = a.club_id
                 AND ra.created_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
            OR EXISTS (
              SELECT 1 FROM public.accounting_tournament_fee_sources fs
               WHERE fs.club_id = a.club_id AND fs.player_id = a.user_id
                 AND fs.charged_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
            OR EXISTS (
              SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts cr
               WHERE cr.club_id = a.club_id AND cr.player_id = a.user_id
                 AND cr.earned_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
          )
        )
     ORDER BY
       COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) ASC,
       st.sig_stale DESC,
       s.last_swept_at NULLS FIRST,
       a.club_id,
       a.user_id
  LOOP
    EXIT WHEN clock_timestamp() - t_start > make_interval(secs => v_budget);
    EXIT WHEN public.fn_platform_frozen();
    t0 := clock_timestamp();
    v_err := NULL;
    v_unlock := NULL;
    v_met := NULL;
    v_act_mutated := false;

    BEGIN
      IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
        SELECT array_agg(DISTINCT x.grant_id) FILTER (WHERE x.profit_target > 0 AND x.profit_earned >= x.profit_target
                 AND w.unlocked_at IS NULL AND o.grant_id IS NULL),
               array_agg(DISTINCT x.grant_id) FILTER (WHERE x.phase_kind = 'gift' AND x.principal_state = 'met_pending'
                 AND g.closed_at IS NULL)
          INTO v_unlock, v_met
          FROM public.ca_promo_fee_state_cache k
          CROSS JOIN LATERAL jsonb_to_recordset(k.state) x(grant_id uuid, profit_target numeric, profit_earned numeric,
                 phase_kind text, principal_state text)
          JOIN public.ca_promo_play_through_grants g ON g.id = x.grant_id
          LEFT JOIN public.ca_promo_profit_gates w ON w.grant_id = x.grant_id
          LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = x.grant_id
         WHERE k.club_id = r.club_id AND k.user_id = r.user_id AND k.computed_at >= t0;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 500);
    END;
    COMMIT;

    IF v_err IS NULL AND (v_unlock IS NOT NULL OR v_met IS NOT NULL) THEN
      BEGIN
        PERFORM set_config('lock_timeout', '1s', true);
        IF pg_try_advisory_xact_lock(hashtextextended(
             'ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)) THEN
          PERFORM 1 FROM public.ca_promo_play_through_grants g
            WHERE g.club_id = r.club_id AND g.user_id = r.user_id
            ORDER BY g.granted_at, g.id FOR UPDATE NOWAIT;
          UPDATE public.ca_promo_profit_gates w SET unlocked_at = clock_timestamp()
           WHERE w.grant_id = ANY (COALESCE(v_unlock, '{}'::uuid[])) AND w.unlocked_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = w.grant_id);
          GET DIAGNOSTICS v_rows_u = ROW_COUNT;
          UPDATE public.ca_promo_play_through_grants g
             SET closed_at = clock_timestamp(), close_reason = 'met', remaining = 0
           WHERE g.id = ANY (COALESCE(v_met, '{}'::uuid[])) AND g.closed_at IS NULL
             AND g.club_id = r.club_id AND g.user_id = r.user_id;
          GET DIAGNOSTICS v_rows_m = ROW_COUNT;
          v_act_mutated := (v_rows_u > 0 OR v_rows_m > 0);
        ELSE
          v_err := 'busy';
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_err := CASE WHEN SQLSTATE = '55P03' THEN 'busy' ELSE left(SQLERRM, 500) END;
      END;
    END IF;

    IF v_err IS DISTINCT FROM 'busy' THEN
      INSERT INTO public.ca_promo_profit_sweep_state AS st
        (club_id, user_id, last_swept_at, last_ms, last_error)
      VALUES (r.club_id, r.user_id, clock_timestamp(),
              (extract(epoch FROM clock_timestamp() - t0) * 1000)::integer, v_err)
      ON CONFLICT (club_id, user_id) DO UPDATE
        SET last_swept_at = EXCLUDED.last_swept_at,
            last_ms       = EXCLUDED.last_ms,
            last_error    = EXCLUDED.last_error;
    END IF;
    COMMIT;

    -- POST-ACT CACHE SYNC (20261122205903)
    IF v_act_mutated AND v_err IS NULL AND NOT public.fn_platform_frozen() THEN
      IF EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id AND g.closed_at IS NULL
      ) OR EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id
           AND w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
      ) THEN
        BEGIN
          IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
            UPDATE public.ca_promo_profit_sweep_state
               SET last_swept_at = clock_timestamp()
             WHERE club_id = r.club_id AND user_id = r.user_id;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        COMMIT;
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_advisory_unlock(v_key);
END
$procedure$;

REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. SQL Watch & Parity Contract for Bounded rule_hold_ms / rule_hold_kind (#19)
-- ---------------------------------------------------------------------------

-- 6a. Anchored edit on public.fn_ca_hand_gap_unintended_delay(timestamptz, int):
--     Adds 60000 AS rule_hold_max_ms in k, extracts bounded rule_hold_ms in s only
--     for ('addon_break', 'scheduled_break', 'hand_for_hand', 'final_table_redraw'),
--     and adds clamped tournament rule_hold_ms to owed_ms.
DO $grade_rule_hold$
DECLARE
  c_sig constant text := 'public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)';
  v_oid oid := to_regprocedure(c_sig);
  v_def text;
  c_k_old constant text := '         5000 AS rebuy_pause_max_ms, 30000 AS rit_reveal_max_ms';
  c_k_new constant text := '         5000 AS rebuy_pause_max_ms, 30000 AS rit_reveal_max_ms, 60000 AS rule_hold_max_ms';
  c_s_old constant text :=
    '         EXISTS (SELECT 1 FROM jsonb_array_elements(pair.players) pl' || chr(10) ||
    '                 WHERE coalesce((pl->>''stack'')::numeric, 1) = 0) AS someone_busted,';
  c_s_new constant text :=
    '         EXISTS (SELECT 1 FROM jsonb_array_elements(pair.players) pl' || chr(10) ||
    '                 WHERE coalesce((pl->>''stack'')::numeric, 1) = 0) AS someone_busted,' || chr(10) ||
    '         CASE WHEN jsonb_typeof(pair.next_cadence) = ''object''' || chr(10) ||
    '                   AND pair.next_cadence->>''rule_hold_kind'' IN (''addon_break'', ''scheduled_break'', ''hand_for_hand'', ''final_table_redraw'')' || chr(10) ||
    '                   AND coalesce(pair.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '              THEN (pair.next_cadence->>''rule_hold_ms'')::numeric' || chr(10) ||
    '              ELSE 0 END AS rule_hold_ms,';
  c_owed_old constant text :=
    '                    THEN least(k.rebuy_pause_max_ms, greatest(0, (s.next_cadence->>''rebuy_pause_ms'')::numeric))' || chr(10) ||
    '                    ELSE 0 END)' || chr(10) ||
    '    END AS owed_ms,';
  c_owed_new constant text :=
    '                    THEN least(k.rebuy_pause_max_ms, greatest(0, (s.next_cadence->>''rebuy_pause_ms'')::numeric))' || chr(10) ||
    '                    ELSE 0 END)' || chr(10) ||
    '    END' || chr(10) ||
    '    + CASE WHEN s.tournament_id IS NULL THEN 0' || chr(10) ||
    '           ELSE least(k.rule_hold_max_ms, greatest(0, coalesce(s.rule_hold_ms, 0))) END AS owed_ms,';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_unintended_delay is not installed';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  IF position('60000 AS rule_hold_max_ms' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_k_old, ''))) / length(c_k_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_unintended_delay k anchor did not match once';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_s_old, ''))) / length(c_s_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_unintended_delay s anchor did not match once';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_owed_old, ''))) / length(c_owed_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_unintended_delay owed_ms anchor did not match once';
  END IF;
  EXECUTE replace(replace(replace(v_def, c_k_old, c_k_new), c_s_old, c_s_new), c_owed_old, c_owed_new);
END $grade_rule_hold$;

REVOKE ALL ON FUNCTION public.fn_ca_hand_gap_unintended_delay(timestamptz, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_gap_unintended_delay(timestamptz, int) TO service_role;

-- 6b. Anchored edit on smarter_private.reliability_runbook_hand_gap_classification:
--     Aligns owed_ms with bounded 60000 ms rule_hold_ms for the 4 graded rule_hold_kind values.
DO $runbook_rule_hold$
DECLARE
  c_sig constant text := 'smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)';
  v_oid oid := to_regprocedure(c_sig);
  v_def text;
  c_k_old constant text := '               1500 AS next_hand_rest_ms';
  c_k_new constant text := '               1500 AS next_hand_rest_ms, 60000 AS rule_hold_max_ms';
  c_s_old constant text :=
    '               EXISTS (SELECT 1 FROM jsonb_array_elements(pair.players) pl WHERE coalesce((pl->>''stack'')::numeric, 1) = 0) AS someone_busted' || chr(10) ||
    '          FROM pair';
  c_s_new constant text :=
    '               EXISTS (SELECT 1 FROM jsonb_array_elements(pair.players) pl WHERE coalesce((pl->>''stack'')::numeric, 1) = 0) AS someone_busted,' || chr(10) ||
    '               CASE WHEN jsonb_typeof(pair.next_cadence) = ''object''' || chr(10) ||
    '                         AND pair.next_cadence->>''rule_hold_kind'' IN (''addon_break'', ''scheduled_break'', ''hand_for_hand'', ''final_table_redraw'')' || chr(10) ||
    '                         AND coalesce(pair.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '                    THEN (pair.next_cadence->>''rule_hold_ms'')::numeric' || chr(10) ||
    '                    ELSE 0 END AS rule_hold_ms' || chr(10) ||
    '          FROM pair';
  c_owed_old constant text := '          END + k.next_hand_rest_ms AS owed_ms';
  c_owed_new constant text :=
    '          END + k.next_hand_rest_ms' || chr(10) ||
    '          + CASE WHEN s.tournament_id IS NULL THEN 0' || chr(10) ||
    '                 ELSE least(k.rule_hold_max_ms, greatest(0, coalesce(s.rule_hold_ms, 0))) END AS owed_ms';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'reliability_runbook_hand_gap_classification is not installed';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  IF position('60000 AS rule_hold_max_ms' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_k_old, ''))) / length(c_k_old) <> 1 THEN
    RAISE EXCEPTION 'reliability_runbook_hand_gap_classification k anchor did not match once';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_s_old, ''))) / length(c_s_old) <> 1 THEN
    RAISE EXCEPTION 'reliability_runbook_hand_gap_classification s anchor did not match once';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_owed_old, ''))) / length(c_owed_old) <> 1 THEN
    RAISE EXCEPTION 'reliability_runbook_hand_gap_classification owed_ms anchor did not match once';
  END IF;
  EXECUTE replace(replace(replace(v_def, c_k_old, c_k_new), c_s_old, c_s_new), c_owed_old, c_owed_new);
END $runbook_rule_hold$;

REVOKE ALL ON FUNCTION smarter_private.reliability_runbook_hand_gap_classification(uuid, boolean, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.reliability_runbook_hand_gap_classification(uuid, boolean, jsonb, timestamptz)
  TO service_role;

-- 6c. Anchored edit on public.fn_ca_felt_latency(timestamptz, timestamptz):
--     Carries next_cadence and classifies bounded (< 60s) tournament rule holds
--     ('addon_break', 'scheduled_break', 'hand_for_hand', 'final_table_redraw')
--     as excluded intended rule waits after break and hand_for_hand checks.
DO $felt_rule_hold$
DECLARE
  c_sig constant text := 'public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)';
  v_oid oid := to_regprocedure(c_sig);
  v_def text;
  c_nx_old constant text := '      SELECT n.id, n.table_id, n.started_at, n.created_at';
  c_nx_new constant text := '      SELECT n.id, n.table_id, n.started_at, n.created_at, n.cadence AS next_cadence';
  c_pair_old constant text := '      SELECT nx.id AS next_id, nx.table_id, nx.started_at AS next_start,';
  c_pair_new constant text := '      SELECT nx.id AS next_id, nx.table_id, nx.started_at AS next_start, nx.next_cadence,';
  c_excl_old constant text :=
    '               %s' || chr(10) ||
    '               WHEN s.tournament_id IS NULL';
  c_excl_new constant text :=
    '               %s' || chr(10) ||
    '               WHEN s.tournament_id IS NOT NULL' || chr(10) ||
    '                    AND jsonb_typeof(s.next_cadence) = ''object''' || chr(10) ||
    '                    AND s.next_cadence->>''rule_hold_kind'' IN (''addon_break'', ''scheduled_break'', ''hand_for_hand'', ''final_table_redraw'')' || chr(10) ||
    '                    AND coalesce(s.next_cadence->>''rule_hold_ms'', '''') ~ ''^[0-9]+(\.[0-9]+)?$''' || chr(10) ||
    '                    AND (s.next_cadence->>''rule_hold_ms'')::numeric > 0' || chr(10) ||
    '                    AND (s.next_cadence->>''rule_hold_ms'')::numeric <= 60000 THEN s.next_cadence->>''rule_hold_kind''' || chr(10) ||
    '               WHEN s.tournament_id IS NULL';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'fn_ca_felt_latency is not installed';
  END IF;
  v_def := pg_get_functiondef(v_oid);
  IF position('rule_hold_kind' IN v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_nx_old, ''))) / length(c_nx_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_felt_latency nx anchor did not match once';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_pair_old, ''))) / length(c_pair_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_felt_latency pair anchor did not match once';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_excl_old, ''))) / length(c_excl_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_felt_latency excluded anchor did not match once';
  END IF;
  EXECUTE replace(replace(replace(v_def, c_nx_old, c_nx_new), c_pair_old, c_pair_new), c_excl_old, c_excl_new);
END $felt_rule_hold$;

REVOKE ALL ON FUNCTION public.fn_ca_felt_latency(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_felt_latency(timestamptz, timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. Mandatory Bounded Unwound Runtime Function Probes
-- ---------------------------------------------------------------------------

-- @probe-for: public.fn_process_tournament_horse_addons_batch
DO $probe_addons_batch$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_process_tournament_horse_addons_batch(
    '00000000-0000-4000-8000-000000000000'::uuid,
    ARRAY[]::uuid[],
    1
  );
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch empty probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_addons_batch$;

-- @probe-for: public.fn_move_tournament_players_batch
DO $probe_moves_batch$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_move_tournament_players_batch(
    '00000000-0000-4000-8000-000000000000'::uuid,
    '[]'::jsonb
  );
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_move_tournament_players_batch empty probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_moves_batch$;

-- @probe-for: public.fn_ensure_late_registration_capacity_batch
DO $probe_capacity_batch$
BEGIN
  BEGIN
    PERFORM public.fn_ensure_late_registration_capacity_batch(
      '00000000-0000-4000-8000-000000000000'::uuid,
      1
    );
  EXCEPTION
    WHEN no_data_found THEN
      NULL;
    WHEN OTHERS THEN
      IF SQLERRM <> 'MTT_ADMISSION_CONTRACT_MISSING_OR_UNKNOWN' THEN
        RAISE;
      END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_capacity_batch$;

-- @probe-for: public.fn_f06_allocate_hand_numbers_batch
DO $probe_f06_alloc_batch$
DECLARE
  v_nums bigint[];
BEGIN
  v_nums := public.fn_f06_allocate_hand_numbers_batch(1000000, 2);
  IF cardinality(v_nums) <> 2 OR v_nums[1] < 1000000 OR v_nums[2] <= v_nums[1] THEN
    RAISE EXCEPTION 'fn_f06_allocate_hand_numbers_batch probe returned invalid array: %', v_nums;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_f06_alloc_batch$;

-- @probe-for: public.fn_f06_retain_hand_continuation
DO $probe_f06_retain$
BEGIN
  BEGIN
    PERFORM public.fn_f06_retain_hand_continuation(
      '00000000-0000-4000-8000-000000000000'::uuid,
      '00000000-0000-4000-8000-000000000000'::uuid,
      '00000000-0000-4000-8000-000000000000'::uuid,
      1,
      0,
      '{}',
      'bad'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE NOT IN ('22023', '42501', '55000') THEN
      RAISE;
    END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_f06_retain$;

-- @probe-for: public.fn_f06_begin_and_retain_hand
DO $probe_f06_fused$
BEGIN
  BEGIN
    PERFORM public.fn_f06_begin_and_retain_hand(
      '00000000-0000-4000-8000-000000000000'::uuid,
      '00000000-0000-4000-8000-000000000000'::uuid,
      '00000000-0000-4000-8000-000000000000'::uuid,
      1,
      '00000000-0000-4000-8000-000000000000'::uuid,
      1,
      '00000000-0000-4000-8000-000000000000'::uuid,
      '{}',
      repeat('0', 64),
      NULL,
      NULL
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE NOT IN ('22023', '42501', '55000', 'P0002') THEN
      RAISE;
    END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_f06_fused$;

-- @probe-for: public.sp_prune_hand_state_snapshots
DO $probe_prune_snapshots$
BEGIN
  PERFORM public.sp_prune_hand_state_snapshots(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_prune_snapshots$;

-- @probe-for: public.fn_ca_hand_gap_unintended_delay
DO $probe_hand_gap_delay$
BEGIN
  PERFORM * FROM public.fn_ca_hand_gap_unintended_delay('2099-01-01 00:00:00+00'::timestamptz, 1) LIMIT 1;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_hand_gap_delay$;

-- @probe-for: smarter_private.reliability_runbook_hand_gap_classification
DO $probe_hand_gap_runbook$
BEGIN
  PERFORM smarter_private.reliability_runbook_hand_gap_classification(
    '00000000-0000-4000-8000-000000000000'::uuid,
    true,
    '{"max_alerts_per_attempt":1}'::jsonb,
    '2099-01-01 00:00:00+00'::timestamptz
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_hand_gap_runbook$;

-- @probe-for: public.fn_ca_felt_latency
DO $probe_felt_latency$
BEGIN
  PERFORM * FROM public.fn_ca_felt_latency(
    '2099-01-01 00:00:00+00'::timestamptz,
    '2099-01-01 00:01:00+00'::timestamptz
  ) LIMIT 1;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_felt_latency$;

COMMIT;
