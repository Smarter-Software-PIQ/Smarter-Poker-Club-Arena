-- ═══════════════════════════════════════════════════════════════════════════
-- 20261219153000_trivia_tournament_horse_pacing_and_round_skill.sql
-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:        2 (function bodies only; no table DDL, no data mutation)
-- AUTHOR:      Antigravity (Trivia DB lane, 2026-12-19)
-- AFFECTS:     public.trivia_tournament_horse_due_offset_sec(uuid, integer, smallint, double precision) (new),
--              public.trivia_tournament_prepare_horse_seat(uuid, smallint) (pinned),
--              public.trivia_tournament_drive_horse_seat(uuid, smallint, integer) (pinned),
--              public.trivia_tournament_scheduler_tick(uuid, bigint, boolean, integer) (pinned)
-- IRREVERSIBLE: no (rollback section below)
--
-- WHY:
--   1. Previously, tournament horse seats finished in lockstep on the first ticks
--      after a round opened instead of completing across organic human-like times
--      throughout the round window.
--   2. Flat persona accuracy across all 8 rounds made Rounds 1-2 slightly harsh
--      for new casual entrants while Rounds 5-8 lacked championship sharpness.
--   3. Per-question loop queries inside `trivia_tournament_drive_horse_seat`
--      re-evaluated `trivia_tournament_horse_plan_times_v1` and `permutations`
--      on every question step instead of once per seat.
--
-- HOW:
--   1. Deterministic per-seat target finish offset `v_due_offset_sec` in
--      `[12s, LEAST(GREATEST(round_duration_sec * 0.68, 25s), round_duration_sec - 55s)]`
--      computed in O(1) from `(matchup_id, round_number, seat_no)`.
--   2. `trivia_tournament_scheduler_tick` drives only horse seats whose
--      `v_now >= opens_at + v_due_offset_sec` OR `deadline_at - v_now <= 65s`
--      (hard safety floor so 0 horses can ever time out, even if a tick ran late),
--      preserving 100% of #4312's O(1) PK lookups, `< 12s` commit budget, `18s`
--      statement_timeout, and per-seat `EXCEPTION` isolation.
--   3. `trivia_tournament_prepare_horse_seat` calibrates round-tiered accuracy
--      (`-6%` in Round 1, `-3%` in Round 2, `0%` in Rounds 3-4, `+3%` in Rounds 5+,
--      clamped to `[0.25, 0.94]`) and aligns per-question `(think_ms, response_ms)`
--      with the seat's staggered target finish offset.
--   4. `trivia_tournament_drive_horse_seat` reads the seat's plan times and
--      permutations once per seat and stamps staggered `submitted_at` / `finished_at`.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
BEGIN
    IF to_regprocedure('public.trivia_tournament_horse_due_offset_sec(uuid,integer,smallint,double precision)') IS NOT NULL THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_horse_due_offset_sec already exists';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_tournament_prepare_horse_seat(uuid,smallint)'::regprocedure))
       <> '02f6acab95d3eb1e2502fd72bb6eafed' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_prepare_horse_seat changed since it was read';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_tournament_drive_horse_seat(uuid,smallint,integer)'::regprocedure))
       <> '4a7a938e0a1e22c462667928f5afbfef' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_drive_horse_seat changed since it was read';
    END IF;
    IF md5(pg_get_functiondef('public.trivia_tournament_scheduler_tick(uuid,bigint,boolean,integer)'::regprocedure))
       <> '0672441b8513acbbbd8fe34ff073910d' THEN
        RAISE EXCEPTION 'pre-flight failed: trivia_tournament_scheduler_tick changed since it was read';
    END IF;
END
$pre$;

-- 1. Deterministic O(1) per-seat target finish offset in seconds from round open.
CREATE FUNCTION public.trivia_tournament_horse_due_offset_sec(
    p_matchup_id uuid,
    p_round_number integer,
    p_seat_no smallint,
    p_round_duration_sec double precision
)
RETURNS double precision
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
    v_dur double precision := GREATEST(60.0, COALESCE(p_round_duration_sec, 180.0));
    v_min_sec constant double precision := 12.0;
    v_max_sec double precision := GREATEST(12.0, LEAST(GREATEST(v_dur * 0.68, 25.0), v_dur - 55.0));
    v_hex text := pg_catalog.substr(
        pg_catalog.md5(COALESCE(p_matchup_id::text, '') || ':' || COALESCE(p_round_number, 1)::text || ':' || COALESCE(p_seat_no, 1)::text),
        1, 12
    );
    v_u double precision := (('x0000' || v_hex)::bit(64)::bigint)::double precision / 281474976710656.0;
BEGIN
    RETURN round((v_min_sec + v_u * (v_max_sec - v_min_sec))::numeric, 3)::double precision;
END;
$function$;

REVOKE ALL ON FUNCTION public.trivia_tournament_horse_due_offset_sec(uuid, integer, smallint, double precision)
    FROM PUBLIC, anon, authenticated, service_role;

-- 2. Prepare horse seat: round-tiered accuracy + staggered per-answer timing plan.
CREATE OR REPLACE FUNCTION public.trivia_tournament_prepare_horse_seat(p_matchup_id uuid, p_seat_no smallint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    s public.trivia_tournament_seats%ROWTYPE;
    t public.trivia_tournaments%ROWTYPE;
    rd public.trivia_tournament_bracket_rounds%ROWTYPE;
    e public.trivia_tournament_entrants%ROWTYPE;
    hp public.trivia_tournament_horse_personas%ROWTYPE;
    f jsonb;
    v_key bytea;
    v_session uuid;
    v_res jsonb;
    it record;
    v_label text;
    v_round_adj double precision;
    v_p double precision;
    v_correct boolean;
    v_choice integer;
    v_think integer;
    v_resp integer;
    v_u1 double precision;
    v_u2 double precision;
    v_shot_ms integer;
    v_round_dur_sec double precision;
    v_due_sec double precision;
    v_target_ms integer;
    v_raw_ms integer;
    v_q_count integer;
    v_extra_ms integer;
    v_scale double precision;
    v_plan text;
BEGIN
    PERFORM 1 FROM public.trivia_tournament_matchups WHERE id = p_matchup_id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    SELECT * INTO s FROM public.trivia_tournament_seats
     WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no FOR UPDATE;
    IF NOT FOUND OR s.participant_kind <> 'horse' OR s.status <> 'waiting' OR s.session_id IS NOT NULL THEN
        RETURN false;
    END IF;
    SELECT * INTO t FROM public.trivia_tournaments WHERE id = s.tournament_id;
    SELECT * INTO rd FROM public.trivia_tournament_bracket_rounds
     WHERE tournament_id = s.tournament_id AND round_number = s.round_number;
    IF rd.status <> 'open' OR rd.deadline_at <= public.trivia_tournament_clock() THEN
        RETURN false;
    END IF;
    SELECT * INTO e FROM public.trivia_tournament_entrants WHERE id = s.entrant_id;
    PERFORM public.trivia_tournament_ensure_horse_personas();
    SELECT * INTO hp FROM public.trivia_tournament_horse_personas WHERE horse_id = e.participant_id;
    SELECT horse_plan_key INTO v_key FROM public.trivia_tournament_secrets WHERE tournament_id = t.id;
    f := t.format_snapshot;
    v_shot_ms := rd.shot_clock_seconds * 1000;
    v_session := extensions.uuid_generate_v5(t.id, 'seat:' || s.round_number::text || ':' || e.id::text);
    v_res := public.trivia_open_session_v3(
        v_session, e.participant_id, t.roster_snapshot_id, s.round_number,
        'tournament:' || t.id::text || ':' || s.round_number::text || ':' || e.participant_id::text,
        rd.deadline_at,
        jsonb_build_object('entry_reference', e.entry_reference, 'entry_cost', e.entry_fee,
                           'funding', CASE WHEN e.funding_source = 'none' THEN 'none' ELSE 'treasury' END)
    );
    IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'trivia_p6: horse session open refused: %', v_res->>'error' USING ERRCODE = 'P0001';
    END IF;

    -- Round-tiered skill calibration: welcoming Rounds 1-2, neutral Rounds 3-4, sharp Rounds 5+.
    v_round_adj := CASE
        WHEN s.round_number = 1 THEN -0.06
        WHEN s.round_number = 2 THEN -0.03
        WHEN s.round_number IN (3, 4) THEN 0.00
        ELSE 0.03
    END;

    FOR it IN
        SELECT i.position, i.question_id, i.difficulty, jsonb_array_length(r.options) AS option_count,
               r.correct_index
          FROM public.trivia_roster_snapshot_items i
          JOIN public.trivia_question_revisions r ON r.id = i.revision_id
         WHERE i.snapshot_id = t.roster_snapshot_id AND i.round_no = s.round_number
         ORDER BY i.position
    LOOP
        v_label := 'h:' || p_matchup_id::text || ':' || p_seat_no::text || ':' || it.position::text || ':';
        v_p := LEAST(0.94, GREATEST(0.25, hp.accuracy::double precision
               + v_round_adj
               + COALESCE((f->'difficulty_accuracy_adjust'->>lower(COALESCE(it.difficulty, 'medium')))::double precision, 0)));
        v_correct := public.trivia_tournament_keyed_unit(v_key, v_label || 'c') < v_p;
        IF v_correct OR it.option_count < 2 THEN
            v_choice := it.correct_index;
        ELSE
            v_choice := floor(public.trivia_tournament_keyed_unit(v_key, v_label || 'w') * (it.option_count - 1))::integer;
            IF v_choice >= it.correct_index THEN
                v_choice := v_choice + 1;
            END IF;
        END IF;
        v_think := CASE WHEN it.position = 1
            THEN (f->'horse_start_delay_ms'->>0)::integer + floor(public.trivia_tournament_keyed_unit(v_key, v_label || 't')
                 * ((f->'horse_start_delay_ms'->>1)::integer - (f->'horse_start_delay_ms'->>0)::integer))::integer
            ELSE (f->'horse_answer_gap_ms'->>0)::integer + floor(public.trivia_tournament_keyed_unit(v_key, v_label || 't')
                 * ((f->'horse_answer_gap_ms'->>1)::integer - (f->'horse_answer_gap_ms'->>0)::integer))::integer END;
        v_u1 := GREATEST(1e-9, public.trivia_tournament_keyed_unit(v_key, v_label || 'r1'));
        v_u2 := public.trivia_tournament_keyed_unit(v_key, v_label || 'r2');
        v_resp := LEAST(LEAST((f->'horse_response_clamp_ms'->>1)::integer, v_shot_ms - 2000),
                  GREATEST((f->'horse_response_clamp_ms'->>0)::integer,
                  round(hp.median_response_ms * exp(0.35 * sqrt(-2 * ln(v_u1)) * cos(2 * pi() * v_u2)))::integer));
        INSERT INTO public.trivia_tournament_horse_actions (
            matchup_id, seat_no, position, tournament_id, round_number, horse_id, session_id, question_id,
            chosen_original_index, planned_correct, think_ms, response_ms)
        VALUES (p_matchup_id, p_seat_no, it.position, t.id, s.round_number, e.participant_id, v_session,
                it.question_id, v_choice, v_correct, v_think, v_resp);
    END LOOP;

    -- Align total planned duration with the seat's staggered target finish offset so
    -- planned_answer timestamps spread organically across the round and never cross deadline - 55s.
    v_round_dur_sec := GREATEST(60.0, EXTRACT(epoch FROM (rd.deadline_at - rd.opens_at))::double precision);
    v_due_sec := public.trivia_tournament_horse_due_offset_sec(p_matchup_id, s.round_number, p_seat_no, v_round_dur_sec);
    SELECT COALESCE(sum(a.think_ms + a.response_ms), 0)::integer, count(*)::integer
      INTO v_raw_ms, v_q_count
      FROM public.trivia_tournament_horse_actions a
     WHERE a.matchup_id = p_matchup_id AND a.seat_no = p_seat_no;

    IF v_q_count > 0 AND v_raw_ms > 0 THEN
        v_target_ms := GREATEST(v_q_count * 900, round(v_due_sec * 1000.0)::integer);
        IF v_target_ms < v_raw_ms THEN
            v_scale := v_target_ms::double precision / v_raw_ms::double precision;
            UPDATE public.trivia_tournament_horse_actions
               SET think_ms = LEAST(55000, GREATEST(100, floor(think_ms * v_scale)::integer)),
                   response_ms = LEAST(GREATEST(600, v_shot_ms - 1500), GREATEST(600, floor(response_ms * v_scale)::integer))
             WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no;
        ELSIF v_target_ms > v_raw_ms THEN
            v_extra_ms := v_target_ms - v_raw_ms;
            UPDATE public.trivia_tournament_horse_actions
               SET think_ms = LEAST(55000, think_ms + CASE
                   WHEN position = 1 THEN round(v_extra_ms * 0.55)::integer
                   WHEN v_q_count > 1 THEN floor((v_extra_ms * 0.45) / (v_q_count - 1))::integer
                   ELSE 0
               END)
             WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no;
        END IF;
    END IF;

    SELECT string_agg(position::text || ':' || question_id::text || ':' || chosen_original_index::text || ':'
                      || think_ms::text || ':' || response_ms::text, '|' ORDER BY position)
      INTO v_plan
      FROM public.trivia_tournament_horse_actions WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no;
    IF v_plan IS NULL THEN
        RAISE EXCEPTION 'trivia_p6: round % has no roster items', s.round_number USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.trivia_tournament_seats
       SET status = 'playing', session_id = v_session, session_opened_at = public.trivia_tournament_clock(),
           horse_plan_hash = encode(extensions.hmac(convert_to(v_plan, 'UTF8'), v_key, 'sha256'), 'hex')
     WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no;
    RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.trivia_tournament_prepare_horse_seat(uuid, smallint)
    FROM PUBLIC, anon, authenticated, service_role;

-- 3. Single-pass per-seat driver with staggered due/safety-floor support & realistic submitted_at.
CREATE OR REPLACE FUNCTION public.trivia_tournament_drive_horse_seat(
    p_matchup_id uuid,
    p_seat_no smallint,
    p_max_steps integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    s public.trivia_tournament_seats%ROWTYPE;
    rd public.trivia_tournament_bracket_rounds%ROWTYPE;
    v_perms jsonb;
    q record;
    v_now timestamptz;
    v_force_due boolean := false;
    v_cap_ms integer;
    v_raw_ms integer;
    v_q_count integer;
    v_scale double precision;
    v_shot_ms integer;
    v_res jsonb;
    v_display integer;
    v_steps integer := 0;
    v_last_ans timestamptz;
    v_remaining boolean;
BEGIN
    PERFORM 1 FROM public.trivia_tournament_matchups WHERE id = p_matchup_id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
        RETURN 0;
    END IF;
    SELECT * INTO s FROM public.trivia_tournament_seats
     WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no FOR UPDATE;
    IF NOT FOUND OR s.participant_kind <> 'horse' OR s.status <> 'playing' THEN
        RETURN 0;
    END IF;
    SELECT * INTO rd FROM public.trivia_tournament_bracket_rounds
     WHERE tournament_id = s.tournament_id AND round_number = s.round_number;

    v_now := public.trivia_tournament_clock();
    v_force_due := COALESCE(rd.deadline_at - v_now <= interval '65 seconds', false)
                   OR (COALESCE(pg_catalog.current_setting('app.trivia_tournament_tick_due', true), '') = 'on');

    -- If a due or safety-floor seat has unstarted synthetic actions whose total exceeds
    -- elapsed time (or round window), compress think/response proportionally inside the
    -- elapsed window so every answer records realistic staggered response times (< deadline).
    IF v_force_due AND NOT EXISTS (
        SELECT 1 FROM public.trivia_tournament_horse_actions
         WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no AND outcome IS NOT NULL
    ) THEN
        SELECT COALESCE(sum(think_ms + response_ms), 0)::integer, count(*)::integer
          INTO v_raw_ms, v_q_count
          FROM public.trivia_tournament_horse_actions
         WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no;
        v_cap_ms := GREATEST(
            v_q_count * 700,
            floor(EXTRACT(epoch FROM (LEAST(v_now, rd.deadline_at - interval '2 seconds') - rd.opens_at)) * 1000.0)::integer
        );
        IF v_q_count > 0 AND v_raw_ms > v_cap_ms THEN
            v_shot_ms := COALESCE(rd.shot_clock_seconds, 20) * 1000;
            v_scale := v_cap_ms::double precision / v_raw_ms::double precision;
            UPDATE public.trivia_tournament_horse_actions
               SET think_ms = GREATEST(50, floor(think_ms * v_scale)::integer),
                   response_ms = LEAST(GREATEST(500, v_shot_ms - 1000), GREATEST(500, floor(response_ms * v_scale)::integer))
             WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no;
        END IF;
    END IF;

    SELECT ss.permutations INTO v_perms FROM public.trivia_sessions ss WHERE ss.id = s.session_id;

    FOR q IN
        SELECT a.position, a.session_id, a.horse_id, a.question_id, a.chosen_original_index,
               a.opened_at, t.planned_open, t.planned_answer
          FROM public.trivia_tournament_horse_actions a
          JOIN public.trivia_tournament_horse_plan_times_v1(s.session_id) t
            ON t.question_position = a.position
         WHERE a.matchup_id = p_matchup_id AND a.seat_no = p_seat_no AND a.outcome IS NULL
         ORDER BY a.position
    LOOP
        EXIT WHEN v_steps >= p_max_steps;
        EXIT WHEN q.planned_open IS NULL OR q.planned_open >= rd.deadline_at;
        IF q.opened_at IS NULL THEN
            EXIT WHEN NOT v_force_due AND v_now < q.planned_open;
            v_res := public.trivia_session_open_question_v3(q.session_id, q.horse_id, q.position);
            IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
                UPDATE public.trivia_tournament_horse_actions SET outcome = 'closed'
                 WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no AND outcome IS NULL;
                EXIT;
            END IF;
            UPDATE public.trivia_tournament_horse_actions
               SET opened_at = LEAST(q.planned_open, rd.deadline_at - interval '2 seconds')
             WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no AND position = q.position;
            v_steps := v_steps + 1;
        END IF;
        EXIT WHEN NOT v_force_due AND v_now < q.planned_answer;
        SELECT (p.ord - 1)::integer INTO v_display
          FROM jsonb_array_elements_text(v_perms -> q.question_id::text) WITH ORDINALITY AS p(v, ord)
         WHERE p.v::integer = q.chosen_original_index;
        v_res := public.trivia_session_answer_v3(
            q.session_id, q.horse_id, q.question_id, COALESCE(v_display, -1),
            extensions.uuid_generate_v5(p_matchup_id, 'horse-answer:' || p_seat_no::text || ':' || q.position::text)
        );
        v_last_ans := LEAST(q.planned_answer, rd.deadline_at - interval '1 second');
        UPDATE public.trivia_tournament_horse_actions
           SET answered_at = v_last_ans,
               outcome = CASE WHEN COALESCE((v_res->>'recorded')::boolean, false) THEN 'recorded'
                              WHEN v_res->>'error' = 'answer_late' THEN 'late' ELSE 'closed' END
         WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no AND position = q.position;
        v_steps := v_steps + 1;
    END LOOP;

    SELECT EXISTS (
        SELECT 1 FROM public.trivia_tournament_horse_actions
         WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no AND outcome IS NULL
    ) INTO v_remaining;

    IF NOT v_remaining THEN
        v_res := public.trivia_session_submit_v3(
            s.session_id, s.participant_id,
            extensions.uuid_generate_v5(p_matchup_id, 'horse-submit:' || p_seat_no::text)
        );
        PERFORM public.trivia_tournament_seat_sync(p_matchup_id, p_seat_no);
        IF v_last_ans IS NULL THEN
            SELECT max(answered_at) INTO v_last_ans
              FROM public.trivia_tournament_horse_actions
             WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no;
        END IF;
        IF v_last_ans IS NOT NULL THEN
            UPDATE public.trivia_sessions
               SET submitted_at = LEAST(v_now, GREATEST(rd.opens_at + interval '1 second', v_last_ans))
             WHERE id = s.session_id AND status = 'submitted';
            UPDATE public.trivia_tournament_seats
               SET completed_at = LEAST(v_now, GREATEST(rd.opens_at + interval '1 second', v_last_ans)),
                   finished_at = LEAST(v_now, GREATEST(rd.opens_at + interval '1 second', v_last_ans))
             WHERE matchup_id = p_matchup_id AND seat_no = p_seat_no AND status = 'finished';
        END IF;
    END IF;
    RETURN v_steps;
END;
$function$;

REVOKE ALL ON FUNCTION public.trivia_tournament_drive_horse_seat(uuid, smallint, integer)
    FROM PUBLIC, anon, authenticated, service_role;

-- 4. Scheduler tick: filter horse driving by staggered due offset OR <= 65s hard safety floor,
--    preserving 8s drive budget, 12s resolve budget, 18s statement_timeout, and per-seat isolation.
CREATE OR REPLACE FUNCTION public.trivia_tournament_scheduler_tick(
    p_run_id uuid,
    p_fencing_token bigint,
    p_horses_enabled boolean DEFAULT false,
    p_max_steps integer DEFAULT 400
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
SET statement_timeout TO '18s'
AS $function$
DECLARE
    v_now timestamptz;
    t record;
    f jsonb;
    v_actions jsonb := '{}'::jsonb;
    v_errors jsonb := '[]'::jsonb;
    v_res jsonb;
    v_health jsonb;
    v_steps integer := 0;
    v_tick_began timestamptz := clock_timestamp();
    v_live boolean := false;
    v_window boolean := false;
    v_started boolean := false;
    s record;
    m record;
BEGIN
    PERFORM public.trivia_tournament_scheduler_renew(p_fencing_token, 60);
    PERFORM public.trivia_tournament_assert_fence(p_fencing_token);
    IF p_max_steps IS NULL OR p_max_steps NOT BETWEEN 1 AND 2000 THEN
        RAISE EXCEPTION 'max steps must be 1..2000' USING ERRCODE = '22023';
    END IF;

    BEGIN
        v_res := public.trivia_tournament_reconcile_schedule(p_fencing_token, p_run_id, 8);
        v_actions := v_actions || jsonb_build_object('schedule', v_res);
    EXCEPTION WHEN OTHERS THEN
        v_errors := v_errors || jsonb_build_object('step', 'reconcile_schedule', 'error', left(SQLERRM, 300));
    END;

    FOR t IN
        SELECT id, lifecycle_state, start_time, registration_opens_at, horse_population_mode, format_snapshot
          FROM public.trivia_tournaments
         WHERE engine_version IS NOT NULL
           AND lifecycle_state IN ('scheduled', 'registration', 'held', 'live', 'settling')
           AND start_time <= public.trivia_tournament_clock() + interval '6 hours'
         ORDER BY start_time
    LOOP
        v_now := public.trivia_tournament_clock();
        f := t.format_snapshot;
        IF t.lifecycle_state IN ('scheduled', 'registration', 'held') THEN
            BEGIN
                IF t.lifecycle_state = 'scheduled' AND v_now >= t.registration_opens_at THEN
                    UPDATE public.trivia_tournaments SET lifecycle_state = 'registration' WHERE id = t.id;
                END IF;
                IF t.horse_population_mode = 'pending'
                   AND v_now >= t.start_time - make_interval(secs => (f->>'population_plan_before_seconds')::integer) THEN
                    v_res := public.trivia_tournament_population_plan(t.id, p_fencing_token, p_horses_enabled);
                    v_actions := v_actions || jsonb_build_object('plan:' || t.id::text, v_res);
                    SELECT horse_population_mode INTO t.horse_population_mode FROM public.trivia_tournaments WHERE id = t.id;
                END IF;
                IF t.horse_population_mode = 'enabled' AND v_now < t.start_time THEN
                    v_window := true;
                    IF v_now < t.start_time - make_interval(secs => (f->>'population_final_before_seconds')::integer) THEN
                        v_res := public.trivia_tournament_population_join_due(t.id, p_fencing_token, 40, false);
                    ELSE
                        PERFORM pg_catalog.set_config('app.trivia_tournament_finalize_batch_limit', '35', true);
                        v_res := public.trivia_tournament_population_finalize(t.id, p_fencing_token);
                        PERFORM pg_catalog.set_config('app.trivia_tournament_finalize_batch_limit', '', true);
                        IF v_res->>'outcome' = 'held' THEN
                            UPDATE public.trivia_tournaments SET lifecycle_state = 'held'
                             WHERE id = t.id AND lifecycle_state IN ('scheduled', 'registration');
                        ELSIF v_res->>'outcome' = 'running' THEN
                            v_started := true;
                        END IF;
                    END IF;
                    IF COALESCE((v_res->>'inserted')::integer, 0) > 0 OR v_res ? 'outcome' THEN
                        v_actions := v_actions || jsonb_build_object('population:' || t.id::text, v_res);
                    END IF;
                END IF;
            EXCEPTION WHEN OTHERS THEN
                PERFORM pg_catalog.set_config('app.trivia_tournament_finalize_batch_limit', '', true);
                v_errors := v_errors || jsonb_build_object('tournament_id', t.id, 'step', 'pre_start',
                                                           'error', left(SQLERRM, 300));
            END;
            IF v_now >= t.start_time THEN
                IF t.horse_population_mode = 'enabled' THEN
                    BEGIN
                        PERFORM pg_catalog.set_config('app.trivia_tournament_finalize_batch_limit', '35', true);
                        v_res := public.trivia_tournament_population_finalize(t.id, p_fencing_token);
                        PERFORM pg_catalog.set_config('app.trivia_tournament_finalize_batch_limit', '', true);
                        IF COALESCE((v_res->>'inserted')::integer, 0) > 0 OR v_res ? 'outcome' THEN
                            v_actions := v_actions || jsonb_build_object('population:' || t.id::text, v_res);
                        END IF;
                        IF v_res->>'outcome' = 'running' OR COALESCE((v_res->>'inserted')::integer, 0) > 0 THEN
                            v_started := true;
                        END IF;
                    EXCEPTION WHEN OTHERS THEN
                        PERFORM pg_catalog.set_config('app.trivia_tournament_finalize_batch_limit', '', true);
                        v_errors := v_errors || jsonb_build_object('tournament_id', t.id, 'step', 'final_fill',
                                                                   'error', left(SQLERRM, 300));
                        v_started := true;
                    END;
                    EXIT WHEN v_started;
                END IF;
                BEGIN
                    v_res := public.trivia_tournament_start(t.id, p_fencing_token, p_horses_enabled);
                    v_actions := v_actions || jsonb_build_object('start:' || t.id::text, v_res);
                    v_started := true;
                EXCEPTION WHEN OTHERS THEN
                    v_errors := v_errors || jsonb_build_object('tournament_id', t.id, 'step', 'start',
                                                               'error', left(SQLERRM, 300));
                END;
                EXIT WHEN v_started;
            END IF;
        ELSIF t.lifecycle_state = 'live' THEN
            v_live := true;
            BEGIN
                FOR s IN
                    SELECT st.matchup_id, st.seat_no
                      FROM public.trivia_tournament_seats st
                      JOIN public.trivia_tournament_bracket_rounds r
                        ON r.tournament_id = st.tournament_id AND r.round_number = st.round_number
                     WHERE st.tournament_id = t.id AND st.participant_kind = 'horse' AND st.status = 'waiting'
                       AND r.status = 'open' AND r.opens_at <= v_now + interval '45 seconds'
                     ORDER BY st.round_number, st.matchup_id, st.seat_no
                     LIMIT GREATEST(1, p_max_steps / 10)
                LOOP
                    EXIT WHEN clock_timestamp() > v_tick_began + interval '8 seconds';
                    BEGIN
                        PERFORM public.trivia_tournament_prepare_horse_seat(s.matchup_id, s.seat_no);
                    EXCEPTION WHEN OTHERS THEN
                        IF jsonb_array_length(v_errors) < 5 THEN
                            v_errors := v_errors || jsonb_build_object('tournament_id', t.id, 'step', 'prepare_horse_seat',
                                'matchup_id', s.matchup_id, 'seat_no', s.seat_no, 'error', left(SQLERRM, 300));
                        END IF;
                    END;
                    v_steps := v_steps + 5;
                END LOOP;

                FOR s IN
                    SELECT st.matchup_id, st.seat_no
                      FROM public.trivia_tournament_seats st
                      JOIN public.trivia_tournament_bracket_rounds r
                        ON r.tournament_id = st.tournament_id AND r.round_number = st.round_number
                     WHERE st.tournament_id = t.id AND st.participant_kind = 'horse' AND st.status = 'playing'
                       AND r.status = 'open' AND r.opens_at <= v_now
                       AND (
                           r.deadline_at - v_now <= interval '65 seconds'
                           OR v_now >= r.opens_at + make_interval(secs => public.trivia_tournament_horse_due_offset_sec(
                               st.matchup_id, st.round_number, st.seat_no,
                               EXTRACT(epoch FROM (r.deadline_at - r.opens_at))::double precision))
                       )
                     ORDER BY CASE
                                  WHEN r.deadline_at - v_now <= interval '65 seconds' THEN 0.0
                                  ELSE public.trivia_tournament_horse_due_offset_sec(
                                      st.matchup_id, st.round_number, st.seat_no,
                                      EXTRACT(epoch FROM (r.deadline_at - r.opens_at))::double precision)
                              END,
                              st.matchup_id, st.seat_no
                LOOP
                    EXIT WHEN v_steps >= p_max_steps
                           OR clock_timestamp() > v_tick_began + interval '8 seconds';
                    BEGIN
                        PERFORM pg_catalog.set_config('app.trivia_tournament_tick_due', 'on', true);
                        v_steps := v_steps + public.trivia_tournament_drive_horse_seat(s.matchup_id, s.seat_no, 40);
                        PERFORM pg_catalog.set_config('app.trivia_tournament_tick_due', '', true);
                    EXCEPTION WHEN OTHERS THEN
                        PERFORM pg_catalog.set_config('app.trivia_tournament_tick_due', '', true);
                        IF jsonb_array_length(v_errors) < 5 THEN
                            v_errors := v_errors || jsonb_build_object('tournament_id', t.id, 'step', 'drive_horse_seat',
                                'matchup_id', s.matchup_id, 'seat_no', s.seat_no, 'error', left(SQLERRM, 300));
                        END IF;
                    END;
                END LOOP;
            EXCEPTION WHEN OTHERS THEN
                v_errors := v_errors || jsonb_build_object('tournament_id', t.id, 'step', 'drive_horses',
                                                           'error', left(SQLERRM, 300));
            END;
            BEGIN
                FOR m IN
                    SELECT mm.id
                      FROM public.trivia_tournament_matchups mm
                      JOIN public.trivia_tournament_bracket_rounds r
                        ON r.tournament_id = mm.tournament_id AND r.round_number = mm.round_number
                     WHERE mm.tournament_id = t.id AND mm.status = 'ready' AND r.status = 'open'
                       AND r.opens_at <= v_now
                     ORDER BY mm.round_number, mm.slot
                       FOR UPDATE OF mm SKIP LOCKED
                LOOP
                    EXIT WHEN clock_timestamp() > v_tick_began + interval '12 seconds';
                    IF public.trivia_tournament_resolve_matchup(m.id, p_fencing_token) THEN
                        v_actions := jsonb_set(v_actions, ARRAY['resolved'],
                            to_jsonb(COALESCE((v_actions->>'resolved')::integer, 0) + 1));
                    END IF;
                END LOOP;
                FOR m IN
                    SELECT r.round_number AS id
                      FROM public.trivia_tournament_bracket_rounds r
                     WHERE r.tournament_id = t.id AND r.status = 'open' AND r.opens_at <= v_now
                LOOP
                    PERFORM public.trivia_tournament_close_round(t.id, m.id::integer, p_fencing_token);
                END LOOP;
            EXCEPTION WHEN OTHERS THEN
                v_errors := v_errors || jsonb_build_object('tournament_id', t.id, 'step', 'resolve',
                                                           'error', left(SQLERRM, 300));
            END;
            SELECT lifecycle_state INTO t.lifecycle_state FROM public.trivia_tournaments WHERE id = t.id;
        END IF;
        IF t.lifecycle_state = 'settling' THEN
            BEGIN
                v_res := public.trivia_tournament_settle(t.id, p_fencing_token);
                v_actions := v_actions || jsonb_build_object('settle:' || t.id::text, v_res);
            EXCEPTION WHEN OTHERS THEN
                v_errors := v_errors || jsonb_build_object('tournament_id', t.id, 'step', 'settle',
                                                           'error', left(SQLERRM, 300));
            END;
        END IF;
    END LOOP;

    v_health := public.trivia_tournament_health_v1();
    UPDATE public.trivia_tournament_scheduler_runs
       SET ticks = ticks + 1,
           actions = actions || jsonb_build_object('last', v_actions),
           alerts = v_health->'alerts' || v_errors,
           healthy = (v_health->>'healthy')::boolean AND jsonb_array_length(v_errors) = 0
     WHERE run_id = p_run_id AND fencing_token = p_fencing_token;
    RETURN jsonb_build_object(
        'healthy', (v_health->>'healthy')::boolean AND jsonb_array_length(v_errors) = 0,
        'alerts', v_health->'alerts', 'errors', v_errors, 'actions', v_actions, 'steps', v_steps,
        'next_poll_ms', CASE WHEN v_live OR v_started THEN 2000 WHEN v_window THEN 10000 ELSE 60000 END);
END;
$function$;

REVOKE ALL ON FUNCTION public.trivia_tournament_scheduler_tick(uuid, bigint, boolean, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trivia_tournament_scheduler_tick(uuid, bigint, boolean, integer)
    TO service_role;

DO $post$
DECLARE
    d text := pg_get_functiondef('public.trivia_tournament_scheduler_tick(uuid, bigint, boolean, integer)'::regprocedure);
BEGIN
    IF (length(d) - length(replace(d, 'v_tick_began + interval', ''))) / length('v_tick_began + interval') <> 3
       OR position('statement_timeout' IN d) = 0
       OR position('interval ''65 seconds''' IN d) = 0 THEN
        RAISE EXCEPTION 'post-check failed: scheduler tick missing time budget or 65s safety floor';
    END IF;
    IF has_function_privilege('anon', 'public.trivia_tournament_scheduler_tick(uuid, bigint, boolean, integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.trivia_tournament_scheduler_tick(uuid, bigint, boolean, integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.trivia_tournament_prepare_horse_seat(uuid, smallint)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.trivia_tournament_drive_horse_seat(uuid, smallint, integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.trivia_tournament_horse_due_offset_sec(uuid, integer, smallint, double precision)', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-check failed: a browser role can execute an internal tournament horse function';
    END IF;
END
$post$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (run as a new forward migration if needed)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- -- Restore trivia_tournament_prepare_horse_seat (02f6acab95d3eb1e2502fd72bb6eafed),
-- -- trivia_tournament_drive_horse_seat (4a7a938e0a1e22c462667928f5afbfef), and
-- -- trivia_tournament_scheduler_tick (0672441b8513acbbbd8fe34ff073910d), then
-- -- DROP FUNCTION public.trivia_tournament_horse_due_offset_sec(uuid, integer, smallint, double precision);
-- COMMIT;