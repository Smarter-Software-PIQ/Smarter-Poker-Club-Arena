-- 20261217165525_multi_flight_seal_continuation_and_single_flight_fence.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ===========================================================================
--  MULTI-FLIGHT TOURNAMENTS, STEP 2: THE SEAL, THE CONTINUATION AUTHORITY AND
--  THE FENCE AROUND THE SINGLE-FLIGHT STAGE RPCs
--  Design: docs/handoffs/club-arena-product-completion/MULTI-DAY-DESIGN.md
--  section 12. Requires 20261217164610 (the multi-flight vocabulary).
-- ===========================================================================
--
-- WHAT THIS CHANGES (one transaction; no table, column, row or readiness):
--
--   1. fn_seal_tournament_flight_plan(tournament, plan), service role. Seals a
--      multi-flight plan exactly the way fn_seal_tournament_stage_plan seals a
--      single-flight one (same refusals, same acceptance-version and readiness
--      serialization, same badge under the same marker), for a plan of two or
--      more flights 1A, 1B, ... that all end after the SAME level, run
--      sequentially (each later flight starts strictly after the previous
--      one's start), followed by one or more days numbered 2, 3, ...
--      No entry, rebuy or add-on window may reach the flight end level. Gated
--      by fn_capability_available('tournament.multi_day.multi_flight') and by
--      the event's accepted capability version 'multi-flight-v1'.
--   2. fn_operator_seal_flight_plan(tournament, plan), signed-in operators of
--      the event's club: the same authority checks as fn_operator_seal_stage_
--      plan, then the service-role seal.
--   3. fn_can_continue_multi_flight(tournament), service role: an accepted
--      multi-flight event keeps its continuation after a withdrawal of the
--      capability, exactly as fn_can_continue_multi_day does for single
--      flight. fn_can_continue_multi_day is NOT widened: it gates the
--      single-flight RPCs, which must never act on a flight plan.
--   4. THE FENCE. A BEFORE INSERT trigger on tournament_stage_transitions: a
--      receipt for a multi-flight plan is admitted only under the transaction-
--      local marker app.multi_flight_stage_rpc naming the event. Every
--      single-flight stage RPC (day end, bag, reschedule, resume begin and
--      complete, and #13526's block and reopen) writes its receipt before or
--      with its custody writes in the same transaction, so on a flight plan it
--      now aborts whole. Without this, a deployed single-flight capability
--      would let the whole-roster bag run on flight 1A. Single-flight plans
--      are untouched (the trigger reads the plan and returns).
--   5. fn_tournaments_refuse_unbuilt_multi_day (function only, body pinned by
--      md5 and patched in place; the seven-column trigger is not touched, so
--      nothing here locks public.tournaments): the badge is also admitted for
--      a sealed multi-flight plan; total_days is the plan's last day number
--      (a two-flight event with one merge day is a two-day event), and the
--      stage rows must number the plan's stage count. For a single-flight
--      plan both reduce to the previous test (day_no = stage_no).
--
-- UNREACHABLE. Both capabilities are 'planned' in production. No flight
-- registration, start, bag or merge RPC exists yet (steps 3 and 4).
--
-- NO MONEY. No chip, escrow, obligation, rake, ledger or wallet row is read or
-- written. Horses and humans are not distinguished anywhere.
--
-- ROLLBACK (only while no multi-flight plan exists): drop the three new
-- functions, the fence trigger and its function, and restore the guard from
-- 20261217060744 (md5 ecd1f31f6276d2a974886465245f9f72).
--
-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname IN ('fn_seal_tournament_flight_plan','fn_can_continue_multi_flight') AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
-- @live-proof: (SELECT has_function_privilege('authenticated', 'public.fn_operator_seal_flight_plan(uuid,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_operator_seal_flight_plan(uuid,jsonb)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_operator_seal_flight_plan(uuid,jsonb)', 'EXECUTE'))
-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.tournament_stage_transitions'::regclass AND t.tgname = 'tournament_stage_transitions_multi_flight_fence' AND t.tgenabled = 'O')
-- @live-proof: (SELECT prosrc LIKE '%tournament.multi_day.multi_flight%max(g.day_no)%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure)
-- @live-proof: (SELECT NOT public.fn_can_continue_multi_flight(NULL))

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
BEGIN
  IF to_regclass('public.tournament_flight_memberships') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                     WHERE conrelid = 'public.tournament_stage_plans'::regclass
                       AND conname = 'tournament_stage_plans_capability_pair_check')
     OR to_regprocedure('public.fn_capability_available(text)') IS NULL
     OR to_regprocedure('public.fn_can_continue_multi_day(uuid)') IS NULL
     OR to_regprocedure('public.fn_caller_session_is_live()') IS NULL
     OR to_regprocedure('public.fn_can_create_games(uuid,uuid)') IS NULL
     OR to_regclass('public.accepted_event_operations') IS NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_SEAL_PREREQUISITES_MISSING (20261217164610)' USING ERRCODE = '55000';
  END IF;
  IF to_regprocedure('public.fn_seal_tournament_flight_plan(uuid,jsonb)') IS NOT NULL
     OR to_regprocedure('public.fn_operator_seal_flight_plan(uuid,jsonb)') IS NOT NULL
     OR to_regprocedure('public.fn_can_continue_multi_flight(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_SEAL_NAME_TAKEN' USING ERRCODE = '42723';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_catalog.pg_proc p
       WHERE p.oid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure AND NOT p.prosecdef)
     IS DISTINCT FROM 'ecd1f31f6276d2a974886465245f9f72' THEN
    RAISE EXCEPTION 'MULTI_DAY_GUARD_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_stage_plans
              WHERE capability_id = 'tournament.multi_day.multi_flight') THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_UNEXPECTED_PLAN' USING ERRCODE = '55000';
  END IF;
END
$pre$;

-- ---------------------------------------------------------------------------
-- 1. THE SEAL.
-- plan = {"time_zone":"America/Chicago","stages":[
--   {"stage_no":1,"kind":"flight","flight_label":"1A","end_after_level":12},
--   {"stage_no":2,"kind":"flight","flight_label":"1B","end_after_level":12,
--    "scheduled_start_utc":"2026-12-20T18:00:00Z"},
--   {"stage_no":3,"kind":"day","day_no":2,"scheduled_start_utc":"2026-12-21T18:00:00Z"}]}
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_seal_tournament_flight_plan(p_tournament_id uuid, p_plan jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_existing public.tournament_stage_plans%ROWTYPE;
  v_zone text;
  v_stages jsonb;
  v_stage jsonb;
  v_n integer;
  v_i integer;
  v_flights integer := 0;
  v_flight_end integer;
  v_end integer;
  v_prev_end integer;
  v_day integer := 1;
  v_start timestamptz;
  v_prev_start timestamptz;
  v_entry_levels integer;
  v_hash text;
  v_kind text;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF p_tournament_id IS NULL OR p_plan IS NULL OR jsonb_typeof(p_plan) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;

  -- @lifecycle-exclusive-lock: sealing the flight plan runs once, before any entry, and must exclude a concurrent registration so the players_registered refusal below cannot be raced
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  v_hash := md5(p_plan::text);
  SELECT * INTO v_existing FROM public.tournament_stage_plans WHERE tournament_id = p_tournament_id;
  IF FOUND THEN
    IF v_existing.plan_hash = v_hash AND v_existing.capability_id = 'tournament.multi_day.multi_flight' THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'tournament_id', p_tournament_id,
        'plan_hash', v_hash, 'stage_count', v_existing.stage_count);
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'plan_already_sealed', 'plan_hash', v_existing.plan_hash);
  END IF;

  -- Serialize admission against a readiness withdrawal, and never seal a plan
  -- the event's original acceptance cannot carry to its conclusion.
  PERFORM 1 FROM public.platform_capabilities c
    WHERE c.capability_id = 'tournament.multi_day.multi_flight'
      AND c.readiness IN ('deployed','production_verified') AND c.rule_version = 'multi-flight-v1'
    FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.accepted_event_operations a
     WHERE a.event_kind = 'tournament' AND a.event_id = p_tournament_id
       AND a.club_id IS NOT DISTINCT FROM v_t.club_id
       AND a.union_id IS NOT DISTINCT FROM v_t.union_id
       AND a.parent_event_id IS NOT DISTINCT FROM v_t.parent_tournament_id
       AND a.continuation = 'through_conclusion' AND a.concluded_at IS NULL
       AND a.capability_versions ->> 'tournament.multi_day.multi_flight' = 'multi-flight-v1'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'acceptance_version_missing');
  END IF;

  IF v_t.status NOT IN ('ANNOUNCED', 'REGISTERING') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_plannable', 'status', v_t.status);
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'players_registered');
  END IF;
  IF COALESCE(v_t.restart_every_minutes, 0) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'restart_series_not_multi_day');
  END IF;
  IF upper(COALESCE(v_t.tournament_type, '')) <> 'MTT'
     OR lower(COALESCE(v_t.variant, '')) IN ('spin', 'sng') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'format_not_multi_day');
  END IF;

  IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_plan) k) IS DISTINCT FROM ARRAY['stages', 'time_zone'] THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'plan_shape_invalid');
  END IF;
  v_zone := p_plan ->> 'time_zone';
  IF v_zone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = v_zone) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'time_zone_unknown');
  END IF;
  v_stages := p_plan -> 'stages';
  IF jsonb_typeof(v_stages) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'plan_shape_invalid');
  END IF;
  v_n := jsonb_array_length(v_stages);
  IF v_n NOT BETWEEN 3 AND 14 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_count_out_of_range');
  END IF;

  v_prev_start := v_t.start_time;
  FOR v_i IN 0 .. v_n - 1 LOOP
    v_stage := v_stages -> v_i;
    IF jsonb_typeof(v_stage) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_stage) k
                   WHERE k NOT IN ('stage_no', 'kind', 'flight_label', 'day_no', 'end_after_level', 'scheduled_start_utc'))
       OR jsonb_typeof(v_stage -> 'stage_no') IS DISTINCT FROM 'number'
       OR (v_stage ->> 'stage_no')::numeric <> v_i + 1
       OR jsonb_typeof(v_stage -> 'kind') IS DISTINCT FROM 'string'
       OR (v_stage ->> 'kind') NOT IN ('flight', 'day') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'plan_shape_invalid', 'stage_index', v_i);
    END IF;
    v_kind := v_stage ->> 'kind';

    IF v_kind = 'flight' THEN
      -- Flights come first, labelled 1A, 1B, ... in order; no day_no.
      IF v_flights <> v_i OR v_stage ? 'day_no'
         OR (v_stage ->> 'flight_label') IS DISTINCT FROM ('1' || chr(65 + v_i)) OR v_i > 25 THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'flight_order_invalid', 'stage_no', v_i + 1);
      END IF;
      IF jsonb_typeof(v_stage -> 'end_after_level') IS DISTINCT FROM 'number'
         OR (v_stage ->> 'end_after_level')::numeric <> trunc((v_stage ->> 'end_after_level')::numeric)
         OR (v_stage ->> 'end_after_level')::numeric NOT BETWEEN 1 AND 1000 THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'stage_end_level_invalid', 'stage_no', v_i + 1);
      END IF;
      v_end := (v_stage ->> 'end_after_level')::integer;
      IF v_flight_end IS NOT NULL AND v_end <> v_flight_end THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'flight_end_levels_differ', 'stage_no', v_i + 1);
      END IF;
      v_flight_end := v_end;
      v_prev_end := v_end;
      v_flights := v_flights + 1;
    ELSE
      -- Days follow the flights, numbered 2, 3, ...; no flight label.
      IF v_flights < 2 THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'flight_count_out_of_range', 'flights', v_flights);
      END IF;
      v_day := v_day + 1;
      IF v_stage ? 'flight_label'
         OR jsonb_typeof(v_stage -> 'day_no') IS DISTINCT FROM 'number'
         OR (v_stage ->> 'day_no')::numeric <> v_day THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'day_order_invalid', 'stage_no', v_i + 1);
      END IF;
      IF v_i < v_n - 1 THEN
        IF jsonb_typeof(v_stage -> 'end_after_level') IS DISTINCT FROM 'number'
           OR (v_stage ->> 'end_after_level')::numeric <> trunc((v_stage ->> 'end_after_level')::numeric)
           OR (v_stage ->> 'end_after_level')::numeric <= v_prev_end
           OR (v_stage ->> 'end_after_level')::numeric > 1000 THEN
          RETURN jsonb_build_object('ok', false, 'reason', 'stage_end_level_invalid', 'stage_no', v_i + 1);
        END IF;
        v_prev_end := (v_stage ->> 'end_after_level')::integer;
      ELSIF v_stage ? 'end_after_level' AND jsonb_typeof(v_stage -> 'end_after_level') <> 'null' THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'stage_end_level_invalid', 'stage_no', v_i + 1);
      END IF;
    END IF;

    -- Stage 1 starts at the event's start time; every later stage strictly
    -- after the one before it (flights are sequential, never overlapping).
    IF v_i = 0 THEN
      IF v_stage ? 'scheduled_start_utc' AND jsonb_typeof(v_stage -> 'scheduled_start_utc') <> 'null' THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'stage_start_invalid', 'stage_no', 1);
      END IF;
    ELSE
      IF jsonb_typeof(v_stage -> 'scheduled_start_utc') IS DISTINCT FROM 'string' THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'stage_start_invalid', 'stage_no', v_i + 1);
      END IF;
      BEGIN
        v_start := (v_stage ->> 'scheduled_start_utc')::timestamptz;
      EXCEPTION WHEN others THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'stage_start_invalid', 'stage_no', v_i + 1);
      END;
      IF v_start <= clock_timestamp() OR (v_prev_start IS NOT NULL AND v_start <= v_prev_start) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'stage_start_invalid', 'stage_no', v_i + 1);
      END IF;
      v_prev_start := v_start;
    END IF;
  END LOOP;
  IF v_day < 2 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'merge_day_missing');
  END IF;

  -- No entry, rebuy or add-on window may reach a flight's end (the same rule
  -- as the single-flight seal, applied to every flight's own clock).
  v_entry_levels := GREATEST(COALESCE(v_t.late_reg_levels, 0), COALESCE(v_t.rebuy_levels, 0), 0)
    + CASE WHEN COALESCE(v_t.add_on_available, false) OR COALESCE(v_t.addon_levels, 0) > 0
           THEN GREATEST(COALESCE(v_t.addon_levels, 0), 1) ELSE 0 END;
  IF v_flight_end <= v_entry_levels THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'entry_window_crosses_day_end',
      'entry_levels', v_entry_levels);
  END IF;

  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  PERFORM set_config('app.multi_flight_stage_rpc', p_tournament_id::text, true);
  INSERT INTO public.tournament_stage_plans
    (tournament_id, capability_id, rule_version, time_zone, stage_count, plan, plan_hash)
  VALUES (p_tournament_id, 'tournament.multi_day.multi_flight', 'multi-flight-v1', v_zone, v_n, p_plan, v_hash);
  FOR v_i IN 0 .. v_n - 1 LOOP
    v_stage := v_stages -> v_i;
    INSERT INTO public.tournament_stages
      (tournament_id, stage_no, kind, day_no, flight_label, end_after_level, scheduled_start_utc)
    VALUES (p_tournament_id, v_i + 1, v_stage ->> 'kind',
            CASE WHEN v_i < v_flights THEN 1 ELSE (v_stage ->> 'day_no')::integer END,
            CASE WHEN v_i < v_flights THEN v_stage ->> 'flight_label' END,
            CASE WHEN v_i < v_n - 1 THEN (v_stage ->> 'end_after_level')::integer END,
            CASE WHEN v_i > 0 THEN (v_stage ->> 'scheduled_start_utc')::timestamptz END);
    v_rows := v_rows || jsonb_build_object('stage_no', v_i + 1, 'kind', v_stage ->> 'kind',
      'flight_label', CASE WHEN v_i < v_flights THEN v_stage ->> 'flight_label' END,
      'day_no', CASE WHEN v_i < v_flights THEN 1 ELSE (v_stage ->> 'day_no')::integer END,
      'end_after_level', CASE WHEN v_i < v_n - 1 THEN (v_stage ->> 'end_after_level')::integer END,
      'scheduled_start_utc', CASE WHEN v_i > 0 THEN (v_stage ->> 'scheduled_start_utc')::timestamptz END);
  END LOOP;
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, facts)
  VALUES (p_tournament_id, 1, 'seal', 'seal:' || p_tournament_id::text,
          jsonb_build_object('plan_hash', v_hash, 'stage_count', v_n, 'time_zone', v_zone,
                             'flights', v_flights, 'flight_end_after_level', v_flight_end, 'days', v_day));
  -- The badge: a two-flight event with one merge day is a two-day event.
  PERFORM set_config('app.multi_day_stage_seal', p_tournament_id::text, true);
  UPDATE public.tournaments SET is_multi_day = true, total_days = v_day WHERE id = p_tournament_id;
  PERFORM set_config('app.multi_day_stage_seal', '', true);
  PERFORM set_config('app.multi_flight_stage_rpc', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);

  RETURN jsonb_build_object('ok', true, 'replay', false, 'tournament_id', p_tournament_id,
    'plan_hash', v_hash, 'stage_count', v_n, 'flights', v_flights, 'days', v_day,
    'time_zone', v_zone, 'stages', v_rows);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 2. THE OPERATOR DOOR.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_operator_seal_flight_plan(p_tournament_id uuid, p_plan jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again'
      USING ERRCODE = '28000';
  END IF;
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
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
  RETURN public.fn_seal_tournament_flight_plan(p_tournament_id, p_plan);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3. CONTINUATION: an accepted multi-flight event is never stranded by a
--    later withdrawal of the capability.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_can_continue_multi_flight(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
  SELECT EXISTS (
    SELECT 1
      FROM public.tournament_stage_plans p
      JOIN public.tournaments t ON t.id = p.tournament_id
      JOIN public.accepted_event_operations a ON a.event_kind = 'tournament' AND a.event_id = t.id
      JOIN public.tournament_stage_transitions s
        ON s.tournament_id = t.id AND s.kind = 'seal' AND s.stage_no = 1
       AND s.idempotency_key = 'seal:' || t.id::text AND s.facts ->> 'plan_hash' = p.plan_hash
     WHERE p.tournament_id = p_tournament_id
       AND p.capability_id = 'tournament.multi_day.multi_flight'
       AND p.rule_version = 'multi-flight-v1'
       AND p.plan_hash = md5(p.plan::text)
       AND a.capability_versions ->> p.capability_id = p.rule_version
       AND a.club_id IS NOT DISTINCT FROM t.club_id
       AND a.union_id IS NOT DISTINCT FROM t.union_id
       AND a.parent_event_id IS NOT DISTINCT FROM t.parent_tournament_id
       AND a.continuation = 'through_conclusion' AND a.concluded_at IS NULL
       AND t.status NOT IN ('COMPLETED','CANCELLED')
  );
$body$;

-- ---------------------------------------------------------------------------
-- 4. THE FENCE: a flight plan's receipts are written only by the flight RPCs.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_multi_flight_receipts_need_the_flight_rpcs()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tournament_stage_plans p
              WHERE p.tournament_id = NEW.tournament_id
                AND p.capability_id = 'tournament.multi_day.multi_flight')
     AND current_setting('app.multi_flight_stage_rpc', true) IS DISTINCT FROM NEW.tournament_id::text THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_STAGE_NEEDS_THE_FLIGHT_RPCS: % on a multi-flight plan refused', NEW.kind
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_multi_flight_receipts_need_the_flight_rpcs() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER tournament_stage_transitions_multi_flight_fence
  BEFORE INSERT ON public.tournament_stage_transitions
  FOR EACH ROW EXECUTE FUNCTION public.fn_multi_flight_receipts_need_the_flight_rpcs();

-- ---------------------------------------------------------------------------
-- 5. THE BADGE ALSO FOLLOWS A SEALED FLIGHT PLAN. Function only; pinned.
-- ---------------------------------------------------------------------------
DO $guard$
DECLARE
  definition text;
  old_test constant text := $o$AND p.capability_id = 'tournament.multi_day.single_flight'
          AND p.plan_hash = md5(p.plan::text)
          AND p.stage_count = NEW.total_days
          AND public.fn_capability_available(p.capability_id)
          AND (SELECT count(*) FROM public.tournament_stages g
                WHERE g.tournament_id = p.tournament_id) = NEW.total_days$o$;
  new_test constant text := $n$AND ((p.capability_id = 'tournament.multi_day.single_flight' AND p.rule_version = 'multi-day-v1')
            OR (p.capability_id = 'tournament.multi_day.multi_flight' AND p.rule_version = 'multi-flight-v1'))
          AND p.plan_hash = md5(p.plan::text)
          AND public.fn_capability_available(p.capability_id)
          AND (SELECT count(*) FROM public.tournament_stages g
                WHERE g.tournament_id = p.tournament_id) = p.stage_count
          AND (SELECT max(g.day_no) FROM public.tournament_stages g
                WHERE g.tournament_id = p.tournament_id) = NEW.total_days$n$;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure
     AND NOT p.prosecdef AND md5(p.prosrc) = 'ecd1f31f6276d2a974886465245f9f72';
  IF NOT FOUND
     OR (length(definition) - length(replace(definition, old_test, ''))) <> length(old_test) THEN
    RAISE EXCEPTION 'MULTI_DAY_GUARD_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(definition, old_test, new_test);
END
$guard$;

REVOKE ALL ON FUNCTION public.fn_seal_tournament_flight_plan(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_operator_seal_flight_plan(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_can_continue_multi_flight(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_seal_tournament_flight_plan(uuid,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_operator_seal_flight_plan(uuid,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_can_continue_multi_flight(uuid) TO service_role;

DO $post$
BEGIN
  IF NOT has_function_privilege('service_role', 'public.fn_seal_tournament_flight_plan(uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_seal_tournament_flight_plan(uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_seal_tournament_flight_plan(uuid,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_operator_seal_flight_plan(uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_operator_seal_flight_plan(uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_can_continue_multi_flight(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_SEAL_GRANTS_NOT_AS_DECLARED' USING ERRCODE = '42501';
  END IF;
END
$post$;

-- A synthetic event id with no plan cannot reach an event, whatever the
-- readiness: the seal refuses before it reads a row.
-- @probe-for: public.fn_seal_tournament_flight_plan
DO $probe$
BEGIN
  IF (public.fn_seal_tournament_flight_plan('00000000-0000-0000-0000-000000000000'::uuid, NULL)
        -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_seal_tournament_flight_plan accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- Signed out, the operator door refuses before it reads a row.
-- @probe-for: public.fn_operator_seal_flight_plan
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM public.fn_operator_seal_flight_plan('00000000-0000-0000-0000-000000000000'::uuid, '{}'::jsonb);
    RAISE EXCEPTION 'Unauthenticated flight plan seal accepted';
  EXCEPTION WHEN SQLSTATE '28000' THEN
    IF SQLERRM <> 'Authentication required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
