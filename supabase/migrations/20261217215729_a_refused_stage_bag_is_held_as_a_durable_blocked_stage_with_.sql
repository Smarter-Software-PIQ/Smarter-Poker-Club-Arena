-- 20261217215729_a_refused_stage_bag_is_held_as_a_durable_blocked_stage_with_.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT WAS WRONG. When the bag of a multi-day stage is refused by a proof the
-- engine will not retry by itself (an invalid stack, a roster that does not
-- match the felt after the redrive budget, a statement that rolled back), the
-- engine holds the event with every table paused and records the reason only
-- in its own memory (TournamentManagerBase.stageBagHeldReason). Nothing in the
-- database says the day is stuck or why, so an operator sees a RUNNING event
-- that deals nothing, and a restart forgets the reason altogether.
-- MULTI-DAY-DESIGN.md sections 5 and 7 call for a durable `blocked` stage
-- state with a receipt naming the failed proof and a "Needs Attention" state
-- on the operator surface; R1 to R6 never built it (section 11 lists it).
--
-- WHAT THIS CHANGES (one transaction; cold tables only, no row moves):
--
--   1. tournament_stages.state admits 'blocked'; tournament_stage_transitions
--      .kind admits 'blocked' and 'unblocked'. Both CHECKs are replaced in one
--      ALTER each. These tables hold no rows in production (the capability is
--      planned, zero plans exist) and are read only by the stage RPCs, so the
--      brief ACCESS EXCLUSIVE is taken with a 1 s lock_timeout.
--
--   2. fn_record_stage_block (service role, lease fenced): a stage that is
--      day_ending becomes blocked, with a 'blocked' receipt carrying the
--      reason and the refusal's facts. Idempotent per lease generation and
--      reason; a second, different reason on a blocked stage adds a receipt.
--      Touches no tournament, seat, roster, wallet or money row.
--
--   3. fn_reopen_blocked_stage (service role, lease fenced): the next owner of
--      the event (a new manager after a restart or a takeover) moves a blocked
--      stage back to day_ending with an 'unblocked' receipt naming the block it
--      lifts, so the existing bag (which requires day_ending, unchanged) can be
--      asked again. A day_ending stage answers as already open.
--
--   4. fn_operator_stage_attention (signed-in operators of the event's club):
--      whether the event needs attention, and the latest block's stage, reason,
--      facts and time. Same authority checks as fn_operator_reschedule_stage.
--
--   5. fn_tournament_stage_view (md5-pinned, patched in place): a blocked
--      stage counts as the current stage, and a seated player keeps seeing
--      their own chair while it is blocked. Without this a blocked Day 2 would
--      be reported as Day 1.
--
-- Horses and humans: nothing here reads a player at all.
--
-- ROLLBACK: drop the three new functions, restore fn_tournament_stage_view
-- from 20261216200206's chain (md5 2650a20099c8a0ea5fad095d1d976dbe) and the
-- two CHECKs without the new values. Safe only while no stage is blocked.
--
-- @live-proof: (SELECT pg_get_constraintdef(oid) LIKE '%''blocked''%' FROM pg_catalog.pg_constraint WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_state_check')
-- @live-proof: (SELECT pg_get_constraintdef(oid) LIKE '%''unblocked''%' FROM pg_catalog.pg_constraint WHERE conrelid = 'public.tournament_stage_transitions'::regclass AND conname = 'tournament_stage_transitions_kind_check')
-- @live-proof: (SELECT has_function_privilege('service_role', 'public.fn_record_stage_block(uuid,uuid,integer,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_record_stage_block(uuid,uuid,integer,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_record_stage_block(uuid,uuid,integer,text,jsonb)', 'EXECUTE'))
-- @live-proof: (SELECT has_function_privilege('service_role', 'public.fn_reopen_blocked_stage(uuid,uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_reopen_blocked_stage(uuid,uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_reopen_blocked_stage(uuid,uuid,integer)', 'EXECUTE'))
-- @live-proof: (SELECT has_function_privilege('authenticated', 'public.fn_operator_stage_attention(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_operator_stage_attention(uuid)', 'EXECUTE'))
-- @live-proof: (SELECT prosrc LIKE '%s.state IN (''running'', ''day_ending'', ''blocked'', ''bagged'')%' AND prosrc LIKE '%v_current_state IN (''running'', ''day_ending'', ''blocked'')%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_tournament_stage_view(uuid)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_multi_day_lease_is_current(uuid,uuid)') IS NULL
     OR to_regprocedure('public.fn_can_continue_multi_day(uuid)') IS NULL
     OR to_regprocedure('public.fn_tournament_stage_view(uuid)') IS NULL THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_FOUNDATION_MISSING' USING ERRCODE = '55000';
  END IF;
  -- Two exact preimages (2026-12-17 22:50 UTC): the single-flight
  -- vocabulary, or the multi-flight one that 20261217164610 installed on
  -- production at about 17:00 UTC (registering, cancelled; flight_start_begin,
  -- flight_start_complete, flight_cancel, entries_closed). Anything else is
  -- drift and nothing changes.
  IF (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_state_check')
     NOT IN ('CHECK ((state = ANY (ARRAY[''planned''::text, ''running''::text, ''day_ending''::text, ''bagged''::text, ''scheduled''::text, ''resuming''::text, ''closed''::text])))',
             'CHECK ((state = ANY (ARRAY[''planned''::text, ''registering''::text, ''running''::text, ''day_ending''::text, ''bagged''::text, ''scheduled''::text, ''resuming''::text, ''closed''::text, ''cancelled''::text])))') THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_STATE_CHECK_CHANGED' USING ERRCODE = '55000';
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stage_transitions'::regclass AND conname = 'tournament_stage_transitions_kind_check')
     NOT IN ('CHECK ((kind = ANY (ARRAY[''seal''::text, ''day_end''::text, ''bag''::text, ''reschedule''::text, ''resume_begin''::text, ''resume_complete''::text])))',
             'CHECK ((kind = ANY (ARRAY[''seal''::text, ''day_end''::text, ''bag''::text, ''reschedule''::text, ''resume_begin''::text, ''resume_complete''::text, ''flight_start_begin''::text, ''flight_start_complete''::text, ''flight_cancel''::text, ''entries_closed''::text])))') THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_KIND_CHECK_CHANGED' USING ERRCODE = '55000';
  END IF;
  -- The two must be the same generation: flight states with flight kinds.
  IF (SELECT pg_get_constraintdef(oid) LIKE '%''registering''%' FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stages'::regclass AND conname = 'tournament_stages_state_check')
     IS DISTINCT FROM
     (SELECT pg_get_constraintdef(oid) LIKE '%''flight_start_begin''%' FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_stage_transitions'::regclass AND conname = 'tournament_stage_transitions_kind_check') THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_VOCABULARY_MIXED' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = 'public.fn_tournament_stage_view(uuid)'::regprocedure)
     IS DISTINCT FROM '2650a20099c8a0ea5fad095d1d976dbe' THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_VIEW_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
END
$pre$;

-- 1. THE VOCABULARY. Cold tables. Each wider CHECK is added NOT VALID (no
-- scan under the ACCESS EXCLUSIVE of the swap) and then validated, which
-- takes only SHARE UPDATE EXCLUSIVE. Every existing row already satisfies a
-- superset, and production holds none.
-- Whichever vocabulary is live keeps every value it has and gains the new
-- ones; a multi-flight state or kind is never dropped.
DO $vocabulary$
DECLARE
  v_flights boolean := (SELECT pg_get_constraintdef(oid) LIKE '%''registering''%'
                          FROM pg_catalog.pg_constraint
                         WHERE conrelid = 'public.tournament_stages'::regclass
                           AND conname = 'tournament_stages_state_check');
BEGIN
  IF v_flights THEN
    ALTER TABLE public.tournament_stages
      DROP CONSTRAINT tournament_stages_state_check,
      ADD CONSTRAINT tournament_stages_state_check
        CHECK (state IN ('planned','registering','running','day_ending','blocked','bagged','scheduled','resuming','closed','cancelled')) NOT VALID;
    ALTER TABLE public.tournament_stage_transitions
      DROP CONSTRAINT tournament_stage_transitions_kind_check,
      ADD CONSTRAINT tournament_stage_transitions_kind_check
        CHECK (kind IN ('seal','day_end','bag','reschedule','resume_begin','resume_complete',
                        'flight_start_begin','flight_start_complete','flight_cancel','entries_closed',
                        'blocked','unblocked')) NOT VALID;
  ELSE
    ALTER TABLE public.tournament_stages
      DROP CONSTRAINT tournament_stages_state_check,
      ADD CONSTRAINT tournament_stages_state_check
        CHECK (state IN ('planned','running','day_ending','blocked','bagged','scheduled','resuming','closed')) NOT VALID;
    ALTER TABLE public.tournament_stage_transitions
      DROP CONSTRAINT tournament_stage_transitions_kind_check,
      ADD CONSTRAINT tournament_stage_transitions_kind_check
        CHECK (kind IN ('seal','day_end','bag','reschedule','resume_begin','resume_complete','blocked','unblocked')) NOT VALID;
  END IF;
END
$vocabulary$;
ALTER TABLE public.tournament_stages VALIDATE CONSTRAINT tournament_stages_state_check;
ALTER TABLE public.tournament_stage_transitions VALIDATE CONSTRAINT tournament_stage_transitions_kind_check;

-- 2. THE BLOCK. Written by the engine when a bag refusal needs a fix.
CREATE FUNCTION public.fn_record_stage_block(
  p_tournament_id uuid, p_lease_generation uuid, p_stage_no integer, p_reason text, p_facts jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_stage public.tournament_stages%ROWTYPE;
  v_receipt public.tournament_stage_transitions%ROWTYPE;
  v_key text;
BEGIN
  IF p_tournament_id IS NULL OR p_lease_generation IS NULL OR p_stage_no IS NULL
     OR p_reason IS NULL OR p_reason !~ '^[a-z][a-z0-9_]{0,63}$'
     OR p_facts IS NULL OR jsonb_typeof(p_facts) <> 'object' OR pg_column_size(p_facts) > 8000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  IF NOT public.fn_capability_available('tournament.multi_day.single_flight')
     AND NOT public.fn_can_continue_multi_day(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  PERFORM pg_advisory_xact_lock_shared(530090, 1);
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  SELECT * INTO v_stage FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_found');
  END IF;

  v_key := 'blocked:' || p_tournament_id::text || ':' || p_stage_no::text || ':'
           || p_lease_generation::text || ':' || p_reason;
  SELECT * INTO v_receipt FROM public.tournament_stage_transitions WHERE idempotency_key = v_key;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'replay', true, 'block_id', v_receipt.id,
      'stage_no', p_stage_no, 'reason', p_reason, 'stage_state', v_stage.state);
  END IF;
  IF v_t.status IS DISTINCT FROM 'RUNNING' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_running', 'status', v_t.status);
  END IF;
  IF v_stage.state NOT IN ('day_ending', 'blocked') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_ending', 'stage_state', v_stage.state);
  END IF;

  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, lease_generation, facts)
  VALUES (p_tournament_id, p_stage_no, 'blocked', v_key, p_lease_generation,
          jsonb_build_object('reason', p_reason, 'detail', p_facts, 'previous_state', v_stage.state))
  RETURNING * INTO v_receipt;
  IF v_stage.state <> 'blocked' THEN
    UPDATE public.tournament_stages
       SET state = 'blocked', state_changed_at = clock_timestamp()
     WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no;
  END IF;
  PERFORM set_config('app.multi_day_stage_writer', '', true);

  RETURN jsonb_build_object('ok', true, 'replay', false, 'block_id', v_receipt.id,
    'stage_no', p_stage_no, 'reason', p_reason, 'stage_state', 'blocked');
END
$fn$;

-- 3. THE NEXT OWNER ASKS AGAIN. Blocked -> day_ending, receipted.
CREATE FUNCTION public.fn_reopen_blocked_stage(
  p_tournament_id uuid, p_lease_generation uuid, p_stage_no integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_stage public.tournament_stages%ROWTYPE;
  v_block public.tournament_stage_transitions%ROWTYPE;
  v_receipt public.tournament_stage_transitions%ROWTYPE;
  v_key text;
BEGIN
  IF p_tournament_id IS NULL OR p_lease_generation IS NULL OR p_stage_no IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  IF NOT public.fn_capability_available('tournament.multi_day.single_flight')
     AND NOT public.fn_can_continue_multi_day(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  PERFORM pg_advisory_xact_lock_shared(530090, 1);
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  SELECT * INTO v_stage FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_found');
  END IF;
  IF v_stage.state = 'day_ending' THEN
    RETURN jsonb_build_object('ok', true, 'replay', true, 'reopened', false,
      'stage_no', p_stage_no, 'stage_state', 'day_ending');
  END IF;
  IF v_stage.state <> 'blocked' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_blocked', 'stage_state', v_stage.state);
  END IF;
  IF v_t.status IS DISTINCT FROM 'RUNNING' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_running', 'status', v_t.status);
  END IF;
  SELECT * INTO v_block FROM public.tournament_stage_transitions
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no AND kind = 'blocked'
   ORDER BY created_at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MULTI_DAY_BLOCKED_STAGE_WITHOUT_RECEIPT' USING ERRCODE = '55000';
  END IF;

  v_key := 'unblocked:' || p_tournament_id::text || ':' || p_stage_no::text || ':' || v_block.id::text;
  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, lease_generation, facts)
  VALUES (p_tournament_id, p_stage_no, 'unblocked', v_key, p_lease_generation,
          jsonb_build_object('block_id', v_block.id, 'reason', v_block.facts ->> 'reason'))
  RETURNING * INTO v_receipt;
  UPDATE public.tournament_stages
     SET state = 'day_ending', state_changed_at = clock_timestamp()
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no;
  PERFORM set_config('app.multi_day_stage_writer', '', true);

  RETURN jsonb_build_object('ok', true, 'replay', false, 'reopened', true, 'unblocked_id', v_receipt.id,
    'block_id', v_block.id, 'stage_no', p_stage_no, 'stage_state', 'day_ending');
END
$fn$;

-- 4. WHAT THE OPERATOR SEES.
CREATE FUNCTION public.fn_operator_stage_attention(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_stage public.tournament_stages%ROWTYPE;
  v_block public.tournament_stage_transitions%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;
  IF NOT public.fn_caller_session_is_live() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'session_revoked');
  END IF;
  IF p_tournament_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  SELECT t.club_id INTO v_club FROM public.tournaments t WHERE t.id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  IF v_club IS NULL OR NOT COALESCE(public.fn_can_create_games(v_club, v_uid), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorised');
  END IF;
  SELECT * INTO v_stage FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND state = 'blocked'
   ORDER BY stage_no DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'tournament_id', p_tournament_id, 'needs_attention', false);
  END IF;
  SELECT * INTO v_block FROM public.tournament_stage_transitions
   WHERE tournament_id = p_tournament_id AND stage_no = v_stage.stage_no AND kind = 'blocked'
   ORDER BY created_at DESC, id DESC LIMIT 1;
  RETURN jsonb_build_object('ok', true, 'tournament_id', p_tournament_id, 'needs_attention', true,
    'stage_no', v_stage.stage_no, 'day_no', v_stage.day_no,
    'reason', v_block.facts ->> 'reason',
    'detail', COALESCE(v_block.facts -> 'detail', '{}'::jsonb),
    'blocked_at', to_char(COALESCE(v_block.created_at, v_stage.state_changed_at) AT TIME ZONE 'UTC',
                          'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
END
$fn$;

REVOKE ALL ON FUNCTION public.fn_record_stage_block(uuid,uuid,integer,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_reopen_blocked_stage(uuid,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_operator_stage_attention(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_record_stage_block(uuid,uuid,integer,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_reopen_blocked_stage(uuid,uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_operator_stage_attention(uuid) TO authenticated;

-- 5. THE VIEW COUNTS A BLOCKED STAGE AS WHERE THE EVENT IS. Pinned above.
DO $install$
DECLARE
  definition text;
  cur_old constant text := $o$AND s.state IN ('running', 'day_ending', 'bagged')$o$;
  cur_new constant text := $n$AND s.state IN ('running', 'day_ending', 'blocked', 'bagged')$n$;
  seat_old constant text := $o$v_current_state IN ('running', 'day_ending')$o$;
  seat_new constant text := $n$v_current_state IN ('running', 'day_ending', 'blocked')$n$;
BEGIN
  definition := pg_get_functiondef('public.fn_tournament_stage_view(uuid)'::regprocedure);
  IF (length(definition) - length(replace(definition, cur_old, ''))) / length(cur_old) <> 1
     OR (length(definition) - length(replace(definition, seat_old, ''))) / length(seat_old) <> 1 THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_VIEW_ANCHORS_CHANGED' USING ERRCODE = '55000';
  END IF;
  definition := replace(replace(definition, cur_old, cur_new), seat_old, seat_new);
  EXECUTE definition;
END
$install$;

DO $post$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.fn_tournament_stage_view(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_VIEW_GRANTS_LOST' USING ERRCODE = '42501';
  END IF;
END
$post$;

-- Each new definer is executed once before COMMIT on a key that names no
-- event, and refuses without writing anything.
-- @probe-for: public.fn_record_stage_block
DO $probe$
BEGIN
  IF (public.fn_record_stage_block(gen_random_uuid(), gen_random_uuid(), 1, 'probe', '{}'::jsonb) ->> 'ok') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_record_stage_block wrote for an event that does not exist';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
-- @probe-for: public.fn_reopen_blocked_stage
DO $probe$
BEGIN
  IF (public.fn_reopen_blocked_stage(gen_random_uuid(), gen_random_uuid(), 1) ->> 'ok') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_reopen_blocked_stage reopened an event that does not exist';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
-- @probe-for: public.fn_operator_stage_attention
DO $probe$
BEGIN
  IF (public.fn_operator_stage_attention(gen_random_uuid()) ->> 'ok') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'fn_operator_stage_attention answered without a caller';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
-- @probe-for: public.fn_tournament_stage_view
DO $probe$
BEGIN
  PERFORM public.fn_tournament_stage_view(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
