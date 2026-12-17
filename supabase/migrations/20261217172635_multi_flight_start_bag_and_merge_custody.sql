-- 20261217172635_multi_flight_start_bag_and_merge_custody.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ===========================================================================
--  MULTI-FLIGHT TOURNAMENTS, STEP 4: FLIGHT START, FLIGHT BAG AND THE MERGE
--  Design: MULTI-DAY-DESIGN.md section 12. Requires 20261217164610 and
--  20261217165525. Same row, same escrow, same obligations: this file moves
--  custody (felt <-> bag <-> roster mirror) and never money.
-- ===========================================================================
--
-- SEVEN SERVICE-ROLE RPCs, each one transaction, each idempotent on its own
-- receipt, lease-fenced exactly like the single-flight stage RPCs (protocol-2
-- lease with a fresh heartbeat, then T(id), then the tournaments row), each
-- gated by fn_capability_available('tournament.multi_day.multi_flight') or the
-- event's accepted continuation (fn_can_continue_multi_flight), and each
-- writing its stage receipt under app.multi_flight_stage_rpc (the fence of
-- 20261217165525):
--
--   fn_begin_flight_end(t, lease, stage, ended_level)      flight -> day_ending
--   fn_bag_flight(t, lease, stage, watermarks)             flight -> bagged
--     Scoped to THIS flight's memberships: a membership still 'playing' whose
--     roster row is eliminated is closed as 'eliminated'; every live seat must
--     be a 'playing' membership of this flight and vice versa; ONE survivor is
--     enough (a flight never decides the event). Each survivor's stack moves
--     seat -> bag (membership_id) -> one entitlement targeting the MERGE day;
--     the membership becomes 'qualified'; the row becomes BAGGED. The next
--     stage opens: a later flight becomes 'registering', the merge day
--     'scheduled'. Same proofs as the single-flight bag: no hand in flight,
--     watermarks equal the last accepted hands, every stack equals its last
--     accepted hand, conservation before commit.
--   fn_begin_flight_start(t, stage, start_id, schedule_generation, lease, first_level)
--   fn_seat_flight_entry(t, start_id, lease, membership_id, table, seat)
--   fn_complete_flight_start(t, start_id, lease)
--     A later flight starts through the stage-resume receipt (one per stage),
--     so the existing status door, freeze guard and live-seat root guard admit
--     BAGGED -> RUNNING and the seating with their existing narrow exemptions,
--     unchanged. Only from 'registering', only after every earlier flight is
--     bagged or cancelled (sequential), only when due, only with at least two
--     registered memberships (a thinner flight is cancelled and refunded, not
--     started), and only at level 1. Each seat gets exactly the event's
--     starting stack; the mint check refuses any seat that would put more than
--     (seated + seating entries) x starting stack on the felt, and completion
--     proves felt = entries x starting stack = the flight's roster mirror.
--   fn_begin_merge_resume(t, stage, resume_id, schedule_generation, lease, first_level)
--   fn_complete_merge_resume(t, resume_id, lease)
--     The merge day opens only when every flight is bagged or cancelled. Its
--     first level is the level after the flights' common end level, read from
--     the latest bagged flight's clock snapshot. Seating each entitlement uses
--     the existing fn_seat_stage_entitlement unchanged (it writes no stage
--     receipt). Completion proves: every entitlement for the merge consumed;
--     consumed sum = sum of ALL flight bags = felt = roster mirror; then every
--     bagged flight is closed.
--
-- THE FENCE, WIDENED ONLY FOR DAYS AFTER THE MERGE. fn_multi_flight_receipts_
-- need_the_flight_rpcs (20261217165525, this lane's own function) now also
-- admits a single-flight day-end, bag, reschedule, block or reopen receipt on
-- the merge day or a later day, and a resume receipt on a day AFTER the merge,
-- once no flight is still active: from the merge on the event is one field and
-- the whole-roster single-flight RPCs are exactly right.
--
-- UNREACHABLE: both capabilities are 'planned'. No registration door writes a
-- flight membership yet (MULTI-DAY-DESIGN.md 12.5), so no later flight can
-- reach 'registering' with entries in production.
--
-- NO MONEY. No escrow, obligation, rake, ledger, wallet, payout or guarantee
-- row is read for settlement or written. Horses and humans are not
-- distinguished; a horse's seat keeps its horse identity exactly as the launch
-- and the single-flight resume keep it.
--
-- ROLLBACK (only while no multi-flight plan exists): drop the seven functions
-- and restore the fence from 20261217165525.
--
-- @live-proof: (SELECT count(*) = 2 FROM public.ca_money_rpc_registry WHERE proname IN ('fn_bag_flight','fn_seat_flight_entry') AND status = 'approved')
-- @live-proof: (SELECT count(*) = 7 FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname IN ('fn_begin_flight_end','fn_bag_flight','fn_begin_flight_start','fn_seat_flight_entry','fn_complete_flight_start','fn_begin_merge_resume','fn_complete_merge_resume') AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
-- @live-proof: (SELECT prosrc LIKE '%v_merge_stage%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_multi_flight_receipts_need_the_flight_rpcs()'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_seal_tournament_flight_plan(uuid,jsonb)') IS NULL
     OR to_regprocedure('public.fn_can_continue_multi_flight(uuid)') IS NULL
     OR to_regprocedure('public.fn_multi_flight_receipts_need_the_flight_rpcs()') IS NULL
     OR to_regprocedure('public.fn_multi_day_lease_is_current(uuid,uuid)') IS NULL
     OR to_regprocedure('public.fn_ca_lock_settlement_lane_for_tournament(uuid,uuid)') IS NULL
     OR to_regprocedure('public.fn_platform_frozen()') IS NULL
     OR to_regprocedure('public.fn_entry_purchases_frozen()') IS NULL
     OR to_regclass('public.hand_atomic_commits') IS NULL
     OR to_regclass('public.hand_state_snapshots') IS NULL
     OR to_regclass('public.ca_money_rpc_registry') IS NULL
     OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_CUSTODY_PREREQUISITES_MISSING' USING ERRCODE = '55000';
  END IF;
  IF to_regprocedure('public.fn_bag_flight(uuid,uuid,integer,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_CUSTODY_NAME_TAKEN' USING ERRCODE = '42723';
  END IF;
  -- The fence is replaced from the body this lane installed, never another.
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'public.fn_multi_flight_receipts_need_the_flight_rpcs()'::regprocedure)
     IS DISTINCT FROM md5($src$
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
$src$) THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_FENCE_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
END
$pre$;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES
  ('fn_bag_flight', 'approved',
   'Multi-flight bag (multi-flight-v1, tournaments lane, 2026-12-17): moves each seated stack of ONE flight from table_seats.stack into tournament_players.chips and a tournament_stage_bags row tied to its flight membership, sum-checked against the last committed hand watermarks; service-role only, lease-fenced, capability-gated, refused while frozen, idempotent on its bag receipt. No money moves.'),
  ('fn_seat_flight_entry', 'approved',
   'Multi-flight start (multi-flight-v1, tournaments lane, 2026-12-17): seats one registered flight membership once with exactly the event starting stack (mint-checked against entries x starting stack); service-role only, lease-fenced, capability-gated, idempotent on the start receipt. No money moves.')
ON CONFLICT (proname) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 0. THE FENCE, widened only for the merge day and later days.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_multi_flight_receipts_need_the_flight_rpcs()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_merge_stage integer;
  v_kind text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tournament_stage_plans p
                  WHERE p.tournament_id = NEW.tournament_id
                    AND p.capability_id = 'tournament.multi_day.multi_flight')
     OR current_setting('app.multi_flight_stage_rpc', true) IS NOT DISTINCT FROM NEW.tournament_id::text THEN
    RETURN NEW;
  END IF;
  SELECT min(s.stage_no) INTO v_merge_stage FROM public.tournament_stages s
   WHERE s.tournament_id = NEW.tournament_id AND s.kind = 'day';
  SELECT s.kind INTO v_kind FROM public.tournament_stages s
   WHERE s.tournament_id = NEW.tournament_id AND s.stage_no = NEW.stage_no;
  -- From the merge on the event is one field: the whole-roster single-flight
  -- RPCs are right for its days, never for a flight and never for the merge's
  -- own resume (which must prove every flight's bags).
  IF v_kind = 'day'
     AND NOT EXISTS (SELECT 1 FROM public.tournament_stages f
                      WHERE f.tournament_id = NEW.tournament_id AND f.kind = 'flight'
                        AND f.state NOT IN ('bagged', 'closed', 'cancelled'))
     AND (NEW.kind IN ('day_end', 'bag', 'reschedule', 'blocked', 'unblocked')
          OR (NEW.kind IN ('resume_begin', 'resume_complete') AND NEW.stage_no > v_merge_stage)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'MULTI_FLIGHT_STAGE_NEEDS_THE_FLIGHT_RPCS: % on a multi-flight plan refused', NEW.kind
    USING ERRCODE = '55000';
END
$fn$;

-- ---------------------------------------------------------------------------
-- 1. FLIGHT END INTENT.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_begin_flight_end(
  p_tournament_id uuid, p_lease_generation uuid, p_stage_no integer, p_ended_level integer)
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
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight')
     AND NOT public.fn_can_continue_multi_flight(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF p_tournament_id IS NULL OR p_lease_generation IS NULL OR p_stage_no IS NULL OR p_ended_level IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  PERFORM pg_advisory_xact_lock_shared(530090, 1);
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id, NULL);
  -- @lifecycle-exclusive-lock: ending a flight is a lifecycle transition: no hand, rebuy or move on this event may commit while the flight's tables are fenced for the bag
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  SELECT * INTO v_stage FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no FOR UPDATE;
  IF NOT FOUND OR v_stage.kind IS DISTINCT FROM 'flight' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_a_flight');
  END IF;

  v_key := 'flight_end:' || p_tournament_id::text || ':' || p_stage_no::text;
  SELECT * INTO v_receipt FROM public.tournament_stage_transitions WHERE idempotency_key = v_key;
  IF FOUND THEN
    IF (v_receipt.facts ->> 'ended_level')::integer = p_ended_level THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'day_end_id', v_receipt.id,
        'stage_no', p_stage_no, 'ended_level', p_ended_level, 'stage_state', v_stage.state);
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'day_end_already_recorded',
      'ended_level', (v_receipt.facts ->> 'ended_level')::integer);
  END IF;
  IF v_t.status IS DISTINCT FROM 'RUNNING' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_running', 'status', v_t.status);
  END IF;
  -- Flight 1 runs from the ordinary launch (its stage stays 'planned'); a
  -- later flight runs from its own start ('running').
  IF NOT ((p_stage_no = 1 AND v_stage.state IN ('planned', 'running'))
          OR (p_stage_no > 1 AND v_stage.state = 'running')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_running', 'stage_state', v_stage.state);
  END IF;
  IF p_ended_level IS DISTINCT FROM v_stage.end_after_level
     OR v_t.current_level IS DISTINCT FROM v_stage.end_after_level THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'level_mismatch',
      'current_level', v_t.current_level, 'end_after_level', v_stage.end_after_level);
  END IF;

  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  PERFORM set_config('app.multi_flight_stage_rpc', p_tournament_id::text, true);
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, lease_generation, facts)
  VALUES (p_tournament_id, p_stage_no, 'day_end', v_key, p_lease_generation,
          jsonb_build_object('ended_level', p_ended_level, 'flight_label', v_stage.flight_label,
                             'blind_level_state', v_t.blind_level_state,
                             'level_started_at', v_t.level_started_at, 'on_break', COALESCE(v_t.on_break, false)))
  RETURNING * INTO v_receipt;
  UPDATE public.tournament_stages
     SET state = 'day_ending', state_changed_at = clock_timestamp()
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no;
  PERFORM set_config('app.multi_flight_stage_rpc', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);
  RETURN jsonb_build_object('ok', true, 'replay', false, 'day_end_id', v_receipt.id,
    'stage_no', p_stage_no, 'ended_level', p_ended_level, 'stage_state', 'day_ending');
END
$fn$;

-- ---------------------------------------------------------------------------
-- 2. THE FLIGHT BAG.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_bag_flight(
  p_tournament_id uuid, p_lease_generation uuid, p_stage_no integer, p_watermarks jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_stage public.tournament_stages%ROWTYPE;
  v_next public.tournament_stages%ROWTYPE;
  v_merge public.tournament_stages%ROWTYPE;
  v_plan public.tournament_stage_plans%ROWTYPE;
  v_receipt public.tournament_stage_transitions%ROWTYPE;
  v_key text;
  v_tables uuid[];
  v_supplied_count integer;
  v_bad jsonb;
  v_players integer;
  v_seats integer;
  v_total numeric;
  v_bounty numeric;
  v_closed integer;
  v_break jsonb;
  v_facts jsonb;
  v_rows integer;
BEGIN
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight')
     AND NOT public.fn_can_continue_multi_flight(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF p_tournament_id IS NULL OR p_lease_generation IS NULL OR p_stage_no IS NULL
     OR p_watermarks IS NULL OR jsonb_typeof(p_watermarks) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;

  v_key := 'bag:' || p_tournament_id::text || ':' || p_stage_no::text;
  SELECT * INTO v_receipt FROM public.tournament_stage_transitions WHERE idempotency_key = v_key;
  IF FOUND THEN
    RETURN v_receipt.facts || jsonb_build_object('ok', true, 'replay', true, 'bag_id', v_receipt.id);
  END IF;

  PERFORM pg_advisory_xact_lock_shared(530090, 1);
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'platform_frozen');
  END IF;
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id, NULL);
  -- @lifecycle-exclusive-lock: bagging a flight rewrites every surviving stack of the event at once and must exclude concurrent hand commits and lane writers
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  SELECT * INTO v_receipt FROM public.tournament_stage_transitions WHERE idempotency_key = v_key;
  IF FOUND THEN
    RETURN v_receipt.facts || jsonb_build_object('ok', true, 'replay', true, 'bag_id', v_receipt.id);
  END IF;
  IF v_t.status IS DISTINCT FROM 'RUNNING' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_running', 'status', v_t.status);
  END IF;
  SELECT * INTO v_plan FROM public.tournament_stage_plans WHERE tournament_id = p_tournament_id;
  IF v_plan.capability_id IS DISTINCT FROM 'tournament.multi_day.multi_flight' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_flight_plan');
  END IF;
  SELECT * INTO v_stage FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no FOR UPDATE;
  IF NOT FOUND OR v_stage.kind IS DISTINCT FROM 'flight' OR v_stage.state IS DISTINCT FROM 'day_ending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_day_ending', 'stage_state', v_stage.state);
  END IF;
  SELECT * INTO v_next FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no + 1 FOR UPDATE;
  IF NOT FOUND OR v_next.state IS DISTINCT FROM 'planned' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'next_stage_not_planned');
  END IF;
  SELECT * INTO v_merge FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND kind = 'day' ORDER BY stage_no LIMIT 1;

  PERFORM 1 FROM public.tournament_players p
   WHERE p.tournament_id = p_tournament_id ORDER BY p.id FOR UPDATE;
  PERFORM 1 FROM public.tournament_flight_memberships m
   WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no ORDER BY m.id FOR UPDATE;
  SELECT COALESCE(array_agg(x.id ORDER BY x.id), '{}') INTO v_tables
    FROM (SELECT tb.id FROM public.tables tb
           WHERE tb.tournament_id = p_tournament_id
             AND NOT COALESCE(tb.is_deleted, false)
             AND lower(COALESCE(tb.status::text, '')) NOT IN ('closed','deleted','completed','cancelled','finished')
           ORDER BY tb.id FOR UPDATE) x;
  PERFORM 1 FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
   WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL
   ORDER BY s.id FOR UPDATE OF s;

  IF EXISTS (SELECT 1 FROM public.hand_state_snapshots h JOIN public.tables tb ON tb.id = h.table_id
              WHERE tb.tournament_id = p_tournament_id AND NOT h.is_complete) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'hand_in_flight');
  END IF;

  SELECT count(*) INTO v_supplied_count FROM jsonb_array_elements(p_watermarks);
  IF v_supplied_count <> cardinality(v_tables)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_watermarks) e
                 WHERE jsonb_typeof(e) <> 'object'
                    OR NOT (e ? 'table_id') OR NOT (e ? 'last_hand_number')
                    OR jsonb_typeof(e -> 'last_hand_number') NOT IN ('number', 'null'))
     OR (SELECT count(DISTINCT e ->> 'table_id') FROM jsonb_array_elements(p_watermarks) e) <> cardinality(v_tables)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_watermarks) e
                 WHERE NOT ((e ->> 'table_id') = ANY (SELECT unnest(v_tables)::text))) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'watermark_tables_mismatch', 'open_tables', to_jsonb(v_tables));
  END IF;
  SELECT jsonb_agg(jsonb_build_object('table_id', w.table_id, 'supplied', w.supplied, 'accepted', w.accepted))
    INTO v_bad
    FROM (SELECT (e ->> 'table_id')::uuid AS table_id,
                 CASE WHEN jsonb_typeof(e -> 'last_hand_number') = 'null' THEN NULL
                      ELSE (e ->> 'last_hand_number')::numeric END AS supplied,
                 (SELECT max(c.hand_number) FROM public.hand_atomic_commits c
                   WHERE c.table_id = (e ->> 'table_id')::uuid) AS accepted
            FROM jsonb_array_elements(p_watermarks) e) w
   WHERE w.supplied IS DISTINCT FROM w.accepted;
  IF v_bad IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'watermark_mismatch', 'tables', v_bad);
  END IF;

  -- (c) THIS flight's field: no entry of it is still unseated, every live
  -- seat is a playing membership of this flight and every playing membership
  -- holds exactly one live seat. Entries that busted are closed first.
  -- A membership is written 'registered' with its funding receipt; the launch
  -- or a late seat then seats its roster row. The roster row is the witness.
  IF EXISTS (SELECT 1 FROM public.tournament_flight_memberships m
               JOIN public.tournament_players p ON p.id = m.registration_id
              WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
                AND m.state IN ('registered', 'playing') AND p.status::text = 'registered') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unseated_registrant');
  END IF;
  SELECT count(*) INTO v_players
    FROM public.tournament_flight_memberships m
    JOIN public.tournament_players p ON p.id = m.registration_id AND p.tournament_id = m.tournament_id
   WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
     AND m.state IN ('registered', 'playing') AND p.status::text = 'playing';
  SELECT count(*), COALESCE(sum(s.stack), 0) INTO v_seats, v_total
    FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
   WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL;
  IF v_players <> v_seats
     OR EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
                 WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL
                   AND (NOT (s.table_id = ANY (v_tables))
                        OR NOT EXISTS (SELECT 1 FROM public.tournament_flight_memberships m
                                         JOIN public.tournament_players p
                                           ON p.id = m.registration_id AND p.tournament_id = m.tournament_id
                                        WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
                                          AND m.state IN ('registered', 'playing') AND m.user_id = s.user_id
                                          AND p.user_id = s.user_id AND p.status::text = 'playing')))
     OR (SELECT count(DISTINCT s.user_id) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
          WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL) <> v_seats
     OR EXISTS (SELECT 1 FROM public.tournament_flight_memberships m
                  JOIN public.tournament_players p ON p.id = m.registration_id
                 WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
                   AND m.state IN ('registered', 'playing') AND p.status::text NOT IN ('playing', 'eliminated')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'roster_seat_mismatch', 'playing', v_players, 'live_seats', v_seats);
  END IF;
  -- One survivor is a qualifier, not a winner: a flight never decides the event.
  IF v_seats < 1 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'flight_has_no_survivor');
  END IF;
  IF EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
              WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL
                AND (s.stack IS NULL OR s.stack <= 0 OR s.stack <> trunc(s.stack))) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stack_invalid');
  END IF;
  SELECT jsonb_agg(jsonb_build_object('user_id', s.user_id, 'felt', s.stack, 'accepted', w.written,
                                      'hand_number', w.hand_number))
    INTO v_bad
    FROM public.table_seats s
    JOIN public.tables tb ON tb.id = s.table_id
    LEFT JOIN LATERAL (
      SELECT (c.stack_result -> 'written' ->> s.user_id::text)::numeric AS written, c.hand_number
        FROM public.hand_atomic_commits c JOIN public.tables tc ON tc.id = c.table_id
       WHERE tc.tournament_id = p_tournament_id
         AND c.stack_result -> 'written' ? s.user_id::text
       ORDER BY c.hand_number DESC LIMIT 1) w ON true
   WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL
     AND w.written IS DISTINCT FROM s.stack;
  IF v_bad IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'felt_differs_from_accepted_hand', 'seats', v_bad);
  END IF;

  SELECT COALESCE(sum(COALESCE(p.current_bounty, 0)), 0) INTO v_bounty
    FROM public.tournament_flight_memberships m JOIN public.tournament_players p ON p.id = m.registration_id
   WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
     AND m.state IN ('registered', 'playing') AND p.status::text = 'playing';
  v_break := jsonb_build_object('on_break', COALESCE(v_t.on_break, false),
    'break_started_at', v_t.break_started_at, 'break_ends_at', v_t.break_ends_at,
    'addon_period_ends_at', v_t.addon_period_ends_at);

  -- ---- write ----
  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  PERFORM set_config('app.multi_day_stage_custody', p_tournament_id::text, true);
  PERFORM set_config('app.multi_flight_stage_rpc', p_tournament_id::text, true);

  UPDATE public.tournament_flight_memberships m
     SET state = 'playing', state_changed_at = clock_timestamp()
    FROM public.tournament_players p
   WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
     AND m.state = 'registered' AND p.id = m.registration_id
     AND p.status::text IN ('playing', 'eliminated');
  UPDATE public.tournament_flight_memberships m
     SET state = 'eliminated', state_changed_at = clock_timestamp()
    FROM public.tournament_players p
   WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
     AND m.state = 'playing' AND p.id = m.registration_id AND p.status::text = 'eliminated';
  GET DIAGNOSTICS v_closed = ROW_COUNT;

  v_facts := jsonb_build_object('stage_no', p_stage_no, 'flight_label', v_stage.flight_label,
    'next_stage_no', p_stage_no + 1, 'merge_stage_no', v_merge.stage_no,
    'players', v_seats, 'total_chips', v_total, 'bounty_total', v_bounty, 'eliminated_closed', v_closed,
    'level_index', v_t.current_level, 'next_level_index', v_t.current_level + 1,
    'next_stage_start_utc', v_next.scheduled_start_utc, 'merge_start_utc', v_merge.scheduled_start_utc,
    'time_zone', v_plan.time_zone, 'tables_closed', cardinality(v_tables), 'watermarks', p_watermarks,
    'lease_generation', p_lease_generation);
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, lease_generation, facts)
  VALUES (p_tournament_id, p_stage_no, 'bag', v_key, p_lease_generation, v_facts)
  RETURNING * INTO v_receipt;

  INSERT INTO public.tournament_stage_clock_snapshots
    (tournament_id, stage_no, bag_id, rule_version, level_index, small_blind, big_blind, ante,
     blind_level_state, remaining_level_ms, next_level_index, break_state, next_stage_no,
     next_stage_start_utc, next_stage_zone)
  VALUES (p_tournament_id, p_stage_no, v_receipt.id, v_plan.rule_version, v_t.current_level,
          (v_t.blind_level_state ->> 'small_blind')::numeric, (v_t.blind_level_state ->> 'big_blind')::numeric,
          (v_t.blind_level_state ->> 'ante')::numeric, v_t.blind_level_state,
          0, v_t.current_level + 1, v_break, v_merge.stage_no, v_merge.scheduled_start_utc, v_plan.time_zone);

  INSERT INTO public.tournament_stage_bag_watermarks
    (tournament_id, stage_no, table_id, bag_id, last_hand_number, last_hand_id, seat_count, seat_stack_sum)
  SELECT p_tournament_id, p_stage_no, tb.id, v_receipt.id, c.hand_number, c.hand_id,
         (SELECT count(*) FROM public.table_seats s WHERE s.table_id = tb.id AND s.left_at IS NULL),
         (SELECT COALESCE(sum(s.stack), 0) FROM public.table_seats s WHERE s.table_id = tb.id AND s.left_at IS NULL)
    FROM unnest(v_tables) AS tb(id)
    LEFT JOIN LATERAL (SELECT c2.hand_number, c2.hand_id FROM public.hand_atomic_commits c2
                        WHERE c2.table_id = tb.id ORDER BY c2.hand_number DESC LIMIT 1) c ON true;

  INSERT INTO public.tournament_stage_bags
    (tournament_id, stage_no, bag_id, registration_id, user_id, stack, bounty_head,
     source_table_id, source_seat_id, source_seat_number, seat_club_id, seat_horse_id,
     watermark_hand_number, membership_id)
  SELECT p_tournament_id, p_stage_no, v_receipt.id, p.id, p.user_id, s.stack, COALESCE(p.current_bounty, 0),
         s.table_id, s.id, s.seat_number, s.club_id, s.horse_id,
         (SELECT max(c.hand_number) FROM public.hand_atomic_commits c JOIN public.tables tc ON tc.id = c.table_id
           WHERE tc.tournament_id = p_tournament_id AND c.stack_result -> 'written' ? s.user_id::text),
         m.id
    FROM public.table_seats s
    JOIN public.tables tb ON tb.id = s.table_id
    JOIN public.tournament_flight_memberships m
      ON m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
     AND m.state = 'playing' AND m.user_id = s.user_id
    JOIN public.tournament_players p ON p.id = m.registration_id
   WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL;

  INSERT INTO public.tournament_qualification_entitlements
    (tournament_id, user_id, source_stage_no, source_registration_id, source_bag_row_id,
     stack, bounty_head, target_stage_no)
  SELECT b.tournament_id, b.user_id, b.stage_no, b.registration_id, b.id, b.stack, b.bounty_head, v_merge.stage_no
    FROM public.tournament_stage_bags b
   WHERE b.bag_id = v_receipt.id;

  UPDATE public.tournament_flight_memberships m
     SET state = 'qualified', state_changed_at = clock_timestamp()
    FROM public.tournament_stage_bags b
   WHERE b.bag_id = v_receipt.id AND m.id = b.membership_id;

  UPDATE public.tournament_players p
     SET chips = b.stack::integer, table_id = NULL, seat_number = NULL
    FROM public.tournament_stage_bags b
   WHERE b.bag_id = v_receipt.id AND p.id = b.registration_id;

  UPDATE public.table_seats s
     SET stack = 0, left_at = clock_timestamp()
    FROM public.tournament_stage_bags b
   WHERE b.bag_id = v_receipt.id AND s.id = b.source_seat_id AND s.left_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> v_seats THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_BAG_SEAT_COUNT_CHANGED: % vacated, % expected', v_rows, v_seats USING ERRCODE = '40001';
  END IF;

  UPDATE public.tables tb
     SET status = 'closed', current_players = 0, updated_at = now()
   WHERE tb.id = ANY (v_tables);

  PERFORM set_config('app.atomic_stage_bag', p_tournament_id::text || ':' || v_receipt.id::text, true);
  UPDATE public.tournaments
     SET status = 'BAGGED',
         on_break = false,
         break_started_at = CASE WHEN COALESCE(v_t.on_break, false) THEN NULL ELSE break_started_at END,
         break_ends_at = CASE WHEN COALESCE(v_t.on_break, false) THEN NULL ELSE break_ends_at END
   WHERE id = p_tournament_id;
  PERFORM set_config('app.atomic_stage_bag', '', true);

  UPDATE public.tournament_stages
     SET state = 'bagged', state_changed_at = clock_timestamp()
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no;
  -- The next stage opens: a later flight takes entries; the merge day waits
  -- for its scheduled start.
  UPDATE public.tournament_stages
     SET state = CASE WHEN kind = 'flight' THEN 'registering' ELSE 'scheduled' END,
         state_changed_at = clock_timestamp()
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no + 1;

  -- ---- conservation, before commit ----
  IF (SELECT count(*) FROM public.tournament_stage_bags WHERE bag_id = v_receipt.id) <> v_seats
     OR (SELECT COALESCE(sum(stack), 0) FROM public.tournament_stage_bags WHERE bag_id = v_receipt.id) <> v_total
     OR (SELECT count(*) FROM public.tournament_stage_bags WHERE bag_id = v_receipt.id AND membership_id IS NULL) <> 0
     OR (SELECT COALESCE(sum(e.stack), 0) FROM public.tournament_qualification_entitlements e
          JOIN public.tournament_stage_bags b ON b.id = e.source_bag_row_id WHERE b.bag_id = v_receipt.id) <> v_total
     OR (SELECT COALESCE(sum(p.chips), 0) FROM public.tournament_flight_memberships m
           JOIN public.tournament_players p ON p.id = m.registration_id
          WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
            AND m.state = 'qualified') <> v_total
     OR (SELECT count(*) FROM public.tournament_flight_memberships m
          WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no
            AND m.state = 'playing') <> 0
     OR EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
                 WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL)
     OR (SELECT status FROM public.tournaments WHERE id = p_tournament_id) IS DISTINCT FROM 'BAGGED' THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_BAG_CONSERVATION_FAILED' USING ERRCODE = '55000';
  END IF;

  PERFORM set_config('app.multi_flight_stage_rpc', '', true);
  PERFORM set_config('app.multi_day_stage_custody', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);
  RETURN v_facts || jsonb_build_object('ok', true, 'replay', false, 'bag_id', v_receipt.id);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 3. FLIGHT START BEGIN. first_level = {"index":1,"small_blind":..,"big_blind":..,
--    "ante":..,"duration_ms":..}: every flight plays from level 1.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_begin_flight_start(
  p_tournament_id uuid, p_stage_no integer, p_start_id uuid, p_schedule_generation bigint,
  p_lease_generation uuid, p_first_level jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_stage public.tournament_stages%ROWTYPE;
  v_receipt public.tournament_stage_resume_receipts%ROWTYPE;
  v_count integer;
  v_level jsonb;
BEGIN
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight')
     AND NOT public.fn_can_continue_multi_flight(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF p_tournament_id IS NULL OR p_stage_no IS NULL OR p_start_id IS NULL
     OR p_schedule_generation IS NULL OR p_lease_generation IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  PERFORM pg_advisory_xact_lock_shared(530090, 1);
  IF public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'platform_frozen');
  END IF;
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id, NULL);
  -- @lifecycle-exclusive-lock: starting a flight is a lifecycle transition that must exclude registration and lane writers while the flight's lease is taken
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;

  SELECT * INTO v_receipt FROM public.tournament_stage_resume_receipts
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no FOR UPDATE;
  IF FOUND THEN
    IF v_receipt.completed_at IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'completed', true,
        'start_id', v_receipt.resume_id, 'stage_no', p_stage_no, 'status', v_t.status);
    END IF;
    IF v_receipt.lease_generation IS DISTINCT FROM p_lease_generation THEN
      PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
      UPDATE public.tournament_stage_resume_receipts
         SET lease_generation = p_lease_generation
       WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no;
      PERFORM set_config('app.multi_day_stage_writer', '', true);
    END IF;
    RETURN jsonb_build_object('ok', true, 'replay', true, 'completed', false,
      'adopted', v_receipt.lease_generation IS DISTINCT FROM p_lease_generation,
      'start_id', v_receipt.resume_id, 'stage_no', p_stage_no, 'first_level', v_receipt.first_level);
  END IF;

  IF v_t.status IS DISTINCT FROM 'BAGGED' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_bagged', 'status', v_t.status);
  END IF;
  SELECT * INTO v_stage FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no FOR UPDATE;
  IF NOT FOUND OR v_stage.kind IS DISTINCT FROM 'flight' OR v_stage.state IS DISTINCT FROM 'registering' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'flight_not_registering', 'stage_state', v_stage.state);
  END IF;
  -- Sequential flights: every earlier flight is bagged or cancelled.
  IF EXISTS (SELECT 1 FROM public.tournament_stages f
              WHERE f.tournament_id = p_tournament_id AND f.kind = 'flight' AND f.stage_no < p_stage_no
                AND f.state NOT IN ('bagged', 'cancelled')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'previous_flight_not_bagged');
  END IF;
  IF v_stage.schedule_generation <> p_schedule_generation THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'schedule_generation_stale',
      'schedule_generation', v_stage.schedule_generation, 'scheduled_start_utc', v_stage.scheduled_start_utc);
  END IF;
  IF clock_timestamp() < v_stage.scheduled_start_utc THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_due', 'scheduled_start_utc', v_stage.scheduled_start_utc);
  END IF;
  IF p_first_level IS NULL OR jsonb_typeof(p_first_level) <> 'object'
     OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_first_level) k)
        IS DISTINCT FROM ARRAY['ante', 'big_blind', 'duration_ms', 'index', 'small_blind']
     OR EXISTS (SELECT 1 FROM jsonb_each(p_first_level) e WHERE jsonb_typeof(e.value) <> 'number')
     OR (p_first_level ->> 'index')::numeric IS DISTINCT FROM 1
     OR (p_first_level ->> 'small_blind')::numeric < 0
     OR (p_first_level ->> 'big_blind')::numeric <= 0
     OR (p_first_level ->> 'big_blind')::numeric > 10000000
     OR (p_first_level ->> 'small_blind')::numeric > (p_first_level ->> 'big_blind')::numeric
     OR (p_first_level ->> 'ante')::numeric < 0
     OR (p_first_level ->> 'ante')::numeric > 10000000
     OR (p_first_level ->> 'duration_ms')::numeric NOT BETWEEN 60000 AND 86400000
     OR (p_first_level ->> 'duration_ms')::numeric <> trunc((p_first_level ->> 'duration_ms')::numeric) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'first_level_invalid', 'expected_index', 1);
  END IF;
  SELECT count(*) INTO v_count FROM public.tournament_flight_memberships m
   WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = p_stage_no AND m.state = 'registered';
  IF v_count < 2 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'flight_too_thin', 'entries', v_count);
  END IF;
  v_level := jsonb_build_object('index', 1,
    'small_blind', (p_first_level ->> 'small_blind')::numeric,
    'big_blind', (p_first_level ->> 'big_blind')::numeric,
    'ante', (p_first_level ->> 'ante')::numeric);

  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  PERFORM set_config('app.multi_flight_stage_rpc', p_tournament_id::text, true);
  INSERT INTO public.tournament_stage_resume_receipts
    (tournament_id, stage_no, resume_id, lease_generation, schedule_generation, first_level)
  VALUES (p_tournament_id, p_stage_no, p_start_id, p_lease_generation, p_schedule_generation, p_first_level);
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, lease_generation, schedule_generation, facts)
  VALUES (p_tournament_id, p_stage_no, 'flight_start_begin',
          'flight_start_begin:' || p_tournament_id::text || ':' || p_stage_no::text,
          p_lease_generation, p_schedule_generation,
          jsonb_build_object('start_id', p_start_id, 'flight_label', v_stage.flight_label,
                             'first_level', p_first_level, 'entries', v_count,
                             'starting_stack', v_t.starting_chips,
                             'overdue_ms', floor(extract(epoch FROM clock_timestamp() - v_stage.scheduled_start_utc) * 1000)));
  UPDATE public.tournament_stages
     SET state = 'resuming', state_changed_at = clock_timestamp()
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no;
  UPDATE public.tournaments
     SET current_level = 1, blind_level_state = v_level
   WHERE id = p_tournament_id;
  PERFORM set_config('app.multi_flight_stage_rpc', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);

  RETURN jsonb_build_object('ok', true, 'replay', false, 'completed', false, 'adopted', false,
    'start_id', p_start_id, 'stage_no', p_stage_no, 'first_level', p_first_level, 'entries', v_count);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 4. SEAT ONE FLIGHT ENTRY, once, with exactly the starting stack.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_seat_flight_entry(
  p_tournament_id uuid, p_start_id uuid, p_lease_generation uuid, p_membership_id uuid,
  p_table_id uuid, p_seat_number integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_receipt public.tournament_stage_resume_receipts%ROWTYPE;
  v_member public.tournament_flight_memberships%ROWTYPE;
  v_player public.tournament_players%ROWTYPE;
  v_table public.tables%ROWTYPE;
  v_destination public.table_seats%ROWTYPE;
  v_current public.table_seats%ROWTYPE;
  v_seat_id uuid;
  v_live_total numeric;
  v_allowed numeric;
  v_horse uuid;
  v_now timestamptz;
BEGIN
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight')
     AND NOT public.fn_can_continue_multi_flight(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF p_tournament_id IS NULL OR p_start_id IS NULL OR p_lease_generation IS NULL
     OR p_membership_id IS NULL OR p_table_id IS NULL
     OR p_seat_number IS NULL OR p_seat_number NOT BETWEEN 1 AND 10 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id, NULL);
  -- @lifecycle-exclusive-lock: seating runs only inside a flight start the lease already fences, and must not race a concurrent start, bag or merge on the same event
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  SELECT * INTO v_receipt FROM public.tournament_stage_resume_receipts
   WHERE tournament_id = p_tournament_id AND resume_id = p_start_id FOR UPDATE;
  IF NOT FOUND OR v_receipt.lease_generation IS DISTINCT FROM p_lease_generation THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'start_receipt_mismatch');
  END IF;
  SELECT * INTO v_member FROM public.tournament_flight_memberships
   WHERE id = p_membership_id AND tournament_id = p_tournament_id
     AND flight_stage_no = v_receipt.stage_no
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'membership_not_found');
  END IF;
  IF v_member.state = 'playing' THEN
    SELECT * INTO v_current FROM public.table_seats s
     WHERE s.table_id = p_table_id AND s.seat_number = p_seat_number
       AND s.user_id = v_member.user_id AND s.left_at IS NULL;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'membership_id', v_member.id,
        'user_id', v_member.user_id, 'table_id', p_table_id, 'seat_id', v_current.id,
        'seat_number', p_seat_number, 'stack', v_current.stack);
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'membership_already_seated');
  END IF;
  IF v_member.state IS DISTINCT FROM 'registered' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'membership_not_registered', 'state', v_member.state);
  END IF;
  IF v_receipt.completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'start_already_complete');
  END IF;
  IF v_t.status IS DISTINCT FROM 'BAGGED' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_bagged', 'status', v_t.status);
  END IF;

  SELECT * INTO v_player FROM public.tournament_players
   WHERE id = v_member.registration_id AND tournament_id = p_tournament_id FOR UPDATE;
  IF NOT FOUND OR v_player.user_id IS DISTINCT FROM v_member.user_id
     OR v_player.status::text <> 'registered'
     OR v_player.table_id IS NOT NULL
     OR v_player.chips IS DISTINCT FROM v_t.starting_chips
     OR COALESCE(v_t.starting_chips, 0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'roster_is_not_a_fresh_entry');
  END IF;
  SELECT * INTO v_table FROM public.tables WHERE id = p_table_id FOR UPDATE;
  IF NOT FOUND OR v_table.tournament_id IS DISTINCT FROM p_tournament_id
     OR lower(COALESCE(v_table.status::text, '')) NOT IN ('waiting', 'running', 'active')
     OR COALESCE(v_table.is_deleted, false)
     OR p_seat_number > LEAST(10, COALESCE(NULLIF(v_table.max_players, 0), 10)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_assignable');
  END IF;
  PERFORM 1 FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
   WHERE tb.tournament_id = p_tournament_id AND s.user_id = v_member.user_id AND s.left_at IS NULL
   FOR UPDATE OF s;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'player_already_seated');
  END IF;
  SELECT * INTO v_destination FROM public.table_seats
   WHERE table_id = p_table_id AND seat_number = p_seat_number FOR UPDATE;
  IF FOUND AND v_destination.left_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'seat_taken');
  END IF;

  -- THE MINT CHECK: never more on the felt than (entries of this flight) x
  -- the starting stack.
  SELECT COALESCE(sum(s.stack), 0) INTO v_live_total
    FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
   WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL;
  SELECT count(*) * v_t.starting_chips INTO v_allowed
    FROM public.tournament_flight_memberships m
   WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = v_receipt.stage_no
     AND m.state IN ('registered', 'playing');
  IF v_live_total + v_t.starting_chips > v_allowed THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_SEAT_WOULD_MINT: live % + % exceeds entries x starting stack %',
      v_live_total, v_t.starting_chips, v_allowed USING ERRCODE = '55000';
  END IF;
  -- Identification only (CLAUDE.md 10.5): the seat carries the horse identity
  -- the launch gives it; the stack, the rules and the timers are identical.
  SELECT CASE WHEN COALESCE(pr.is_horse, false) THEN pr.id END INTO v_horse
    FROM public.profiles pr WHERE pr.id = v_member.user_id;

  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  PERFORM set_config('app.multi_day_stage_custody', p_tournament_id::text, true);
  PERFORM set_config('app.atomic_stage_resume', p_tournament_id::text || ':' || p_start_id::text, true);
  v_now := clock_timestamp();
  IF v_destination.id IS NULL THEN
    INSERT INTO public.table_seats(
      table_id, user_id, player_id, member_id, seat_number, stack, status,
      joined_at, left_at, is_sitting_out, is_away, leave_pending,
      scheduled_leave_hands, horse_id, auto_rebuy, time_bank_remaining,
      time_bank_uses_remaining, club_id, sit_out_at, entry_hold, entry_post_agreed)
    VALUES (
      p_table_id, v_member.user_id, NULL, NULL, p_seat_number, v_t.starting_chips, 'active',
      v_now, NULL, false, false, false, NULL, v_horse, false, 30, 4,
      v_player.club_id, NULL, NULL, false)
    RETURNING id INTO v_seat_id;
  ELSE
    UPDATE public.table_seats s
       SET user_id = v_member.user_id, player_id = NULL, member_id = NULL, stack = v_t.starting_chips,
           status = 'active', joined_at = v_now, left_at = NULL,
           is_sitting_out = false, is_away = false, leave_pending = false,
           sit_out_at = NULL, scheduled_leave_hands = NULL,
           horse_id = v_horse, entry_hold = NULL, entry_post_agreed = false,
           auto_rebuy = false, time_bank_remaining = 30, time_bank_uses_remaining = 4,
           club_id = v_player.club_id
     WHERE s.id = v_destination.id AND s.left_at IS NOT NULL
    RETURNING id INTO v_seat_id;
    IF v_seat_id IS NULL THEN
      RAISE EXCEPTION 'vacated tournament seat changed during flight seating' USING ERRCODE = '40001';
    END IF;
  END IF;

  UPDATE public.tournament_players
     SET status = 'playing', table_id = p_table_id, seat_number = p_seat_number
   WHERE id = v_player.id;
  UPDATE public.tournament_flight_memberships
     SET state = 'playing', state_changed_at = v_now
   WHERE id = v_member.id;
  UPDATE public.tables tb
     SET current_players = (SELECT count(*) FROM public.table_seats s
                             WHERE s.table_id = p_table_id AND s.left_at IS NULL),
         updated_at = now()
   WHERE tb.id = p_table_id;

  PERFORM set_config('app.atomic_stage_resume', '', true);
  PERFORM set_config('app.multi_day_stage_custody', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);
  RETURN jsonb_build_object('ok', true, 'replay', false, 'membership_id', v_member.id,
    'user_id', v_member.user_id, 'table_id', p_table_id, 'seat_id', v_seat_id,
    'seat_number', p_seat_number, 'stack', v_t.starting_chips);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 5. FLIGHT START COMPLETE.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_complete_flight_start(
  p_tournament_id uuid, p_start_id uuid, p_lease_generation uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_receipt public.tournament_stage_resume_receipts%ROWTYPE;
  v_done public.tournament_stage_transitions%ROWTYPE;
  v_count integer;
  v_total numeric;
  v_facts jsonb;
  v_started timestamptz;
BEGIN
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight')
     AND NOT public.fn_can_continue_multi_flight(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF p_tournament_id IS NULL OR p_start_id IS NULL OR p_lease_generation IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  SELECT * INTO v_receipt FROM public.tournament_stage_resume_receipts
   WHERE tournament_id = p_tournament_id AND resume_id = p_start_id;
  IF FOUND AND v_receipt.completed_at IS NOT NULL THEN
    SELECT * INTO v_done FROM public.tournament_stage_transitions
     WHERE idempotency_key = 'flight_start_complete:' || p_tournament_id::text || ':' || v_receipt.stage_no::text;
    RETURN v_done.facts || jsonb_build_object('ok', true, 'replay', true);
  END IF;
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id, NULL);
  -- @lifecycle-exclusive-lock: completing a flight start flips the event's running stage and must exclude every concurrent writer on the event row
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  SELECT * INTO v_receipt FROM public.tournament_stage_resume_receipts
   WHERE tournament_id = p_tournament_id AND resume_id = p_start_id FOR UPDATE;
  IF NOT FOUND OR v_receipt.lease_generation IS DISTINCT FROM p_lease_generation THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'start_receipt_mismatch');
  END IF;
  IF v_receipt.completed_at IS NOT NULL THEN
    SELECT * INTO v_done FROM public.tournament_stage_transitions
     WHERE idempotency_key = 'flight_start_complete:' || p_tournament_id::text || ':' || v_receipt.stage_no::text;
    RETURN v_done.facts || jsonb_build_object('ok', true, 'replay', true);
  END IF;
  IF v_t.status IS DISTINCT FROM 'BAGGED' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_bagged', 'status', v_t.status);
  END IF;
  IF (SELECT s.state FROM public.tournament_stages s
       WHERE s.tournament_id = p_tournament_id AND s.stage_no = v_receipt.stage_no
         AND s.kind = 'flight' FOR UPDATE) IS DISTINCT FROM 'resuming' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'flight_not_starting');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_flight_memberships m
              WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = v_receipt.stage_no
                AND m.state = 'registered') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unseated_entries');
  END IF;
  SELECT count(*), count(*) * v_t.starting_chips INTO v_count, v_total
    FROM public.tournament_flight_memberships m
   WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = v_receipt.stage_no
     AND m.state = 'playing';
  -- Felt = entries x starting stack = this flight's roster mirror, and nobody
  -- else in the event holds a seat.
  IF v_count < 2
     OR (SELECT count(*) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
          WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL) <> v_count
     OR (SELECT COALESCE(sum(s.stack), 0) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
          WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL) <> v_total
     OR EXISTS (SELECT 1 FROM public.tournament_flight_memberships m
                  JOIN public.tournament_players p ON p.id = m.registration_id
                  LEFT JOIN public.table_seats s
                    ON s.table_id = p.table_id AND s.seat_number = p.seat_number AND s.left_at IS NULL
                 WHERE m.tournament_id = p_tournament_id AND m.flight_stage_no = v_receipt.stage_no
                   AND m.state = 'playing'
                   AND (p.status::text <> 'playing' OR p.chips IS DISTINCT FROM v_t.starting_chips
                        OR s.user_id IS DISTINCT FROM m.user_id OR s.stack IS DISTINCT FROM v_t.starting_chips)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'seats_differ_from_entries');
  END IF;

  v_started := clock_timestamp();
  v_facts := jsonb_build_object('start_id', p_start_id, 'stage_no', v_receipt.stage_no,
    'status', 'RUNNING', 'players', v_count, 'total_chips', v_total, 'starting_stack', v_t.starting_chips,
    'current_level', 1, 'level_started_at', v_started,
    'level_duration_ms', (v_receipt.first_level ->> 'duration_ms')::bigint);

  PERFORM set_config('app.atomic_stage_resume', p_tournament_id::text || ':' || p_start_id::text, true);
  UPDATE public.tournaments
     SET status = 'RUNNING', level_started_at = v_started, on_break = false
   WHERE id = p_tournament_id;
  PERFORM set_config('app.atomic_stage_resume', '', true);
  IF (SELECT status FROM public.tournaments WHERE id = p_tournament_id) IS DISTINCT FROM 'RUNNING' THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_START_STATUS_NOT_ACKNOWLEDGED' USING ERRCODE = '40001';
  END IF;

  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  PERFORM set_config('app.multi_flight_stage_rpc', p_tournament_id::text, true);
  UPDATE public.tournament_stage_resume_receipts
     SET completed_at = v_started
   WHERE tournament_id = p_tournament_id AND stage_no = v_receipt.stage_no;
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, lease_generation, facts)
  VALUES (p_tournament_id, v_receipt.stage_no, 'flight_start_complete',
          'flight_start_complete:' || p_tournament_id::text || ':' || v_receipt.stage_no::text,
          p_lease_generation, v_facts);
  UPDATE public.tournament_stages
     SET state = 'running', state_changed_at = v_started
   WHERE tournament_id = p_tournament_id AND stage_no = v_receipt.stage_no;
  PERFORM set_config('app.multi_flight_stage_rpc', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);
  RETURN v_facts || jsonb_build_object('ok', true, 'replay', false);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 6. MERGE BEGIN. Seating uses fn_seat_stage_entitlement unchanged.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_begin_merge_resume(
  p_tournament_id uuid, p_stage_no integer, p_resume_id uuid, p_schedule_generation bigint,
  p_lease_generation uuid, p_first_level jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_stage public.tournament_stages%ROWTYPE;
  v_snapshot public.tournament_stage_clock_snapshots%ROWTYPE;
  v_receipt public.tournament_stage_resume_receipts%ROWTYPE;
  v_count integer;
  v_total numeric;
  v_level jsonb;
BEGIN
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight')
     AND NOT public.fn_can_continue_multi_flight(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF p_tournament_id IS NULL OR p_stage_no IS NULL OR p_resume_id IS NULL
     OR p_schedule_generation IS NULL OR p_lease_generation IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  PERFORM pg_advisory_xact_lock_shared(530090, 1);
  IF public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'platform_frozen');
  END IF;
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id, NULL);
  -- @lifecycle-exclusive-lock: the merge resume is a lifecycle transition that gathers every flight's bags and must exclude concurrent hand commits and lane writers
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  SELECT * INTO v_receipt FROM public.tournament_stage_resume_receipts
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no FOR UPDATE;
  IF FOUND THEN
    IF v_receipt.completed_at IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'completed', true,
        'resume_id', v_receipt.resume_id, 'stage_no', p_stage_no, 'status', v_t.status);
    END IF;
    IF v_receipt.lease_generation IS DISTINCT FROM p_lease_generation THEN
      PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
      UPDATE public.tournament_stage_resume_receipts
         SET lease_generation = p_lease_generation
       WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no;
      PERFORM set_config('app.multi_day_stage_writer', '', true);
    END IF;
    RETURN jsonb_build_object('ok', true, 'replay', true, 'completed', false,
      'adopted', v_receipt.lease_generation IS DISTINCT FROM p_lease_generation,
      'resume_id', v_receipt.resume_id, 'stage_no', p_stage_no, 'first_level', v_receipt.first_level);
  END IF;
  IF v_t.status IS DISTINCT FROM 'BAGGED' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_bagged', 'status', v_t.status);
  END IF;
  SELECT * INTO v_stage FROM public.tournament_stages
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no FOR UPDATE;
  IF NOT FOUND OR v_stage.kind IS DISTINCT FROM 'day'
     OR p_stage_no IS DISTINCT FROM (SELECT min(s.stage_no) FROM public.tournament_stages s
                                      WHERE s.tournament_id = p_tournament_id AND s.kind = 'day') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_the_merge');
  END IF;
  IF v_stage.state IS DISTINCT FROM 'scheduled' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_scheduled', 'stage_state', v_stage.state);
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_stages f
              WHERE f.tournament_id = p_tournament_id AND f.kind = 'flight'
                AND f.state NOT IN ('bagged', 'cancelled')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'a_flight_is_still_open');
  END IF;
  IF v_stage.schedule_generation <> p_schedule_generation THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'schedule_generation_stale',
      'schedule_generation', v_stage.schedule_generation, 'scheduled_start_utc', v_stage.scheduled_start_utc);
  END IF;
  IF clock_timestamp() < v_stage.scheduled_start_utc THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_due', 'scheduled_start_utc', v_stage.scheduled_start_utc);
  END IF;
  -- Every flight ends after the same level: the latest bagged flight's clock
  -- is the merge's clock.
  SELECT c.* INTO v_snapshot FROM public.tournament_stage_clock_snapshots c
    JOIN public.tournament_stages f ON f.tournament_id = c.tournament_id AND f.stage_no = c.stage_no
   WHERE c.tournament_id = p_tournament_id AND f.kind = 'flight' AND f.state = 'bagged'
   ORDER BY c.stage_no DESC LIMIT 1;
  IF v_snapshot.bag_id IS NULL OR v_snapshot.next_stage_no IS DISTINCT FROM p_stage_no THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_flight_bagged');
  END IF;
  IF p_first_level IS NULL OR jsonb_typeof(p_first_level) <> 'object'
     OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_first_level) k)
        IS DISTINCT FROM ARRAY['ante', 'big_blind', 'duration_ms', 'index', 'small_blind']
     OR EXISTS (SELECT 1 FROM jsonb_each(p_first_level) e WHERE jsonb_typeof(e.value) <> 'number')
     OR (p_first_level ->> 'index')::numeric IS DISTINCT FROM v_snapshot.next_level_index
     OR (p_first_level ->> 'small_blind')::numeric < 0
     OR (p_first_level ->> 'big_blind')::numeric <= 0
     OR (p_first_level ->> 'big_blind')::numeric > 10000000
     OR (p_first_level ->> 'small_blind')::numeric > (p_first_level ->> 'big_blind')::numeric
     OR (p_first_level ->> 'ante')::numeric < 0
     OR (p_first_level ->> 'ante')::numeric > 10000000
     OR (p_first_level ->> 'duration_ms')::numeric NOT BETWEEN 60000 AND 86400000
     OR (p_first_level ->> 'duration_ms')::numeric <> trunc((p_first_level ->> 'duration_ms')::numeric) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'first_level_invalid',
      'expected_index', v_snapshot.next_level_index);
  END IF;
  SELECT count(*), COALESCE(sum(e.stack), 0) INTO v_count, v_total
    FROM public.tournament_qualification_entitlements e
   WHERE e.tournament_id = p_tournament_id AND e.target_stage_no = p_stage_no AND e.state = 'active';
  IF v_count < 2 THEN
    -- One qualifier across every flight has already won; that is the terminal
    -- path's to settle, never a merge of one.
    RETURN jsonb_build_object('ok', false, 'reason', 'field_decided', 'qualifiers', v_count);
  END IF;
  v_level := jsonb_build_object('index', (p_first_level ->> 'index')::integer,
    'small_blind', (p_first_level ->> 'small_blind')::numeric,
    'big_blind', (p_first_level ->> 'big_blind')::numeric,
    'ante', (p_first_level ->> 'ante')::numeric);

  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  PERFORM set_config('app.multi_flight_stage_rpc', p_tournament_id::text, true);
  INSERT INTO public.tournament_stage_resume_receipts
    (tournament_id, stage_no, resume_id, lease_generation, schedule_generation, first_level)
  VALUES (p_tournament_id, p_stage_no, p_resume_id, p_lease_generation, p_schedule_generation, p_first_level);
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, lease_generation, schedule_generation, facts)
  VALUES (p_tournament_id, p_stage_no, 'resume_begin',
          'resume_begin:' || p_tournament_id::text || ':' || p_stage_no::text,
          p_lease_generation, p_schedule_generation,
          jsonb_build_object('resume_id', p_resume_id, 'first_level', p_first_level, 'merge', true,
                             'entitlements', v_count, 'total_chips', v_total,
                             'overdue_ms', floor(extract(epoch FROM clock_timestamp() - v_stage.scheduled_start_utc) * 1000)));
  UPDATE public.tournament_stages
     SET state = 'resuming', state_changed_at = clock_timestamp()
   WHERE tournament_id = p_tournament_id AND stage_no = p_stage_no;
  UPDATE public.tournaments
     SET current_level = (p_first_level ->> 'index')::integer, blind_level_state = v_level
   WHERE id = p_tournament_id;
  PERFORM set_config('app.multi_flight_stage_rpc', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);
  RETURN jsonb_build_object('ok', true, 'replay', false, 'completed', false, 'adopted', false,
    'resume_id', p_resume_id, 'stage_no', p_stage_no, 'first_level', p_first_level,
    'entitlements', v_count, 'total_chips', v_total);
END
$fn$;

-- ---------------------------------------------------------------------------
-- 7. MERGE COMPLETE: consumed = every flight's bags = felt = mirror.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_complete_merge_resume(
  p_tournament_id uuid, p_resume_id uuid, p_lease_generation uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_receipt public.tournament_stage_resume_receipts%ROWTYPE;
  v_done public.tournament_stage_transitions%ROWTYPE;
  v_count integer;
  v_total numeric;
  v_bags numeric;
  v_bag_rows integer;
  v_unseated integer;
  v_facts jsonb;
  v_started timestamptz;
BEGIN
  IF NOT public.fn_capability_available('tournament.multi_day.multi_flight')
     AND NOT public.fn_can_continue_multi_flight(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF p_tournament_id IS NULL OR p_resume_id IS NULL OR p_lease_generation IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  SELECT * INTO v_receipt FROM public.tournament_stage_resume_receipts
   WHERE tournament_id = p_tournament_id AND resume_id = p_resume_id;
  IF FOUND AND v_receipt.completed_at IS NOT NULL THEN
    SELECT * INTO v_done FROM public.tournament_stage_transitions
     WHERE idempotency_key = 'resume_complete:' || p_tournament_id::text || ':' || v_receipt.stage_no::text;
    RETURN v_done.facts || jsonb_build_object('ok', true, 'replay', true);
  END IF;
  IF NOT public.fn_multi_day_lease_is_current(p_tournament_id, p_lease_generation) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_lost');
  END IF;
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id, NULL);
  -- @lifecycle-exclusive-lock: completing the merge flips the event to its merged day and must exclude every concurrent writer on the event row
  SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;
  SELECT * INTO v_receipt FROM public.tournament_stage_resume_receipts
   WHERE tournament_id = p_tournament_id AND resume_id = p_resume_id FOR UPDATE;
  IF NOT FOUND OR v_receipt.lease_generation IS DISTINCT FROM p_lease_generation THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'resume_receipt_mismatch');
  END IF;
  IF v_receipt.completed_at IS NOT NULL THEN
    SELECT * INTO v_done FROM public.tournament_stage_transitions
     WHERE idempotency_key = 'resume_complete:' || p_tournament_id::text || ':' || v_receipt.stage_no::text;
    RETURN v_done.facts || jsonb_build_object('ok', true, 'replay', true);
  END IF;
  IF v_t.status IS DISTINCT FROM 'BAGGED' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_bagged', 'status', v_t.status);
  END IF;
  IF (SELECT s.state FROM public.tournament_stages s
       WHERE s.tournament_id = p_tournament_id AND s.stage_no = v_receipt.stage_no AND s.kind = 'day'
       FOR UPDATE) IS DISTINCT FROM 'resuming' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stage_not_resuming');
  END IF;

  SELECT count(*), COALESCE(sum(e.stack), 0), count(*) FILTER (WHERE e.state <> 'consumed')
    INTO v_count, v_total, v_unseated
    FROM public.tournament_qualification_entitlements e
   WHERE e.tournament_id = p_tournament_id AND e.target_stage_no = v_receipt.stage_no;
  IF v_unseated > 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unseated_entitlements', 'unseated', v_unseated);
  END IF;
  -- The merge equals the sum of EVERY flight's bags, not only the last one.
  SELECT count(*), COALESCE(sum(b.stack), 0) INTO v_bag_rows, v_bags
    FROM public.tournament_stage_bags b
    JOIN public.tournament_stages f ON f.tournament_id = b.tournament_id AND f.stage_no = b.stage_no
   WHERE b.tournament_id = p_tournament_id AND f.kind = 'flight';
  IF v_bag_rows <> v_count OR v_bags <> v_total
     OR EXISTS (SELECT 1 FROM public.tournament_qualification_entitlements e
                  LEFT JOIN public.table_seats s ON s.id = e.consumed_seat_id
                  LEFT JOIN public.tournament_players p ON p.id = e.source_registration_id
                 WHERE e.tournament_id = p_tournament_id AND e.target_stage_no = v_receipt.stage_no
                   AND (s.id IS NULL OR s.left_at IS NOT NULL OR s.user_id IS DISTINCT FROM e.user_id
                        OR s.stack IS DISTINCT FROM e.stack OR s.table_id IS DISTINCT FROM e.consumed_table_id
                        OR p.status::text IS DISTINCT FROM 'playing' OR p.chips::numeric IS DISTINCT FROM e.stack
                        OR COALESCE(p.current_bounty, 0) IS DISTINCT FROM e.bounty_head
                        OR p.table_id IS DISTINCT FROM s.table_id OR p.seat_number IS DISTINCT FROM s.seat_number))
     OR (SELECT count(*) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
          WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL) <> v_count
     OR (SELECT COALESCE(sum(s.stack), 0) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
          WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL) <> v_total
     OR (SELECT COALESCE(sum(p.chips), 0) FROM public.tournament_players p
          WHERE p.tournament_id = p_tournament_id AND p.status::text = 'playing') <> v_total
     OR (SELECT count(*) FROM public.tournament_flight_memberships m
          WHERE m.tournament_id = p_tournament_id AND m.state IN ('registered', 'playing')) <> 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'merge_differs_from_flight_bags',
      'entitlements', v_count, 'entitled_chips', v_total, 'bags', v_bag_rows, 'bagged_chips', v_bags);
  END IF;

  v_started := clock_timestamp();
  v_facts := jsonb_build_object('resume_id', p_resume_id, 'stage_no', v_receipt.stage_no, 'merge', true,
    'status', 'RUNNING', 'players', v_count, 'total_chips', v_total,
    'current_level', (v_receipt.first_level ->> 'index')::integer,
    'level_started_at', v_started, 'level_duration_ms', (v_receipt.first_level ->> 'duration_ms')::bigint);

  PERFORM set_config('app.atomic_stage_resume', p_tournament_id::text || ':' || p_resume_id::text, true);
  UPDATE public.tournaments
     SET status = 'RUNNING', level_started_at = v_started, on_break = false
   WHERE id = p_tournament_id;
  PERFORM set_config('app.atomic_stage_resume', '', true);
  IF (SELECT status FROM public.tournaments WHERE id = p_tournament_id) IS DISTINCT FROM 'RUNNING' THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_MERGE_STATUS_NOT_ACKNOWLEDGED' USING ERRCODE = '40001';
  END IF;

  PERFORM set_config('app.multi_day_stage_writer', p_tournament_id::text, true);
  PERFORM set_config('app.multi_flight_stage_rpc', p_tournament_id::text, true);
  UPDATE public.tournament_stage_resume_receipts
     SET completed_at = v_started
   WHERE tournament_id = p_tournament_id AND stage_no = v_receipt.stage_no;
  INSERT INTO public.tournament_stage_transitions
    (tournament_id, stage_no, kind, idempotency_key, lease_generation, facts)
  VALUES (p_tournament_id, v_receipt.stage_no, 'resume_complete',
          'resume_complete:' || p_tournament_id::text || ':' || v_receipt.stage_no::text,
          p_lease_generation, v_facts);
  UPDATE public.tournament_stages
     SET state = 'running', state_changed_at = v_started
   WHERE tournament_id = p_tournament_id AND stage_no = v_receipt.stage_no;
  UPDATE public.tournament_stages
     SET state = 'closed', state_changed_at = v_started
   WHERE tournament_id = p_tournament_id AND kind = 'flight' AND state = 'bagged';
  PERFORM set_config('app.multi_flight_stage_rpc', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);
  RETURN v_facts || jsonb_build_object('ok', true, 'replay', false);
END
$fn$;

-- ---------------------------------------------------------------------------
-- WHO MAY CALL: the engine (service_role) only.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_begin_flight_end(uuid,uuid,integer,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_bag_flight(uuid,uuid,integer,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_begin_flight_start(uuid,integer,uuid,bigint,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_seat_flight_entry(uuid,uuid,uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_complete_flight_start(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_begin_merge_resume(uuid,integer,uuid,bigint,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_complete_merge_resume(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_begin_flight_end(uuid,uuid,integer,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_bag_flight(uuid,uuid,integer,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_begin_flight_start(uuid,integer,uuid,bigint,uuid,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_seat_flight_entry(uuid,uuid,uuid,uuid,uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_complete_flight_start(uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_begin_merge_resume(uuid,integer,uuid,bigint,uuid,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_complete_merge_resume(uuid,uuid,uuid) TO service_role;

DO $grants$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_begin_flight_end(uuid,uuid,integer,integer)',
    'public.fn_bag_flight(uuid,uuid,integer,jsonb)',
    'public.fn_begin_flight_start(uuid,integer,uuid,bigint,uuid,jsonb)',
    'public.fn_seat_flight_entry(uuid,uuid,uuid,uuid,uuid,integer)',
    'public.fn_complete_flight_start(uuid,uuid,uuid)',
    'public.fn_begin_merge_resume(uuid,integer,uuid,bigint,uuid,jsonb)',
    'public.fn_complete_merge_resume(uuid,uuid,uuid)'] LOOP
    IF NOT has_function_privilege('service_role', v_sig, 'EXECUTE')
       OR has_function_privilege('authenticated', v_sig, 'EXECUTE')
       OR has_function_privilege('anon', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'MULTI_FLIGHT_RPC_GRANTS_NOT_AS_DECLARED: %', v_sig USING ERRCODE = '42501';
    END IF;
  END LOOP;
END
$grants$;

-- A synthetic event id with an incomplete request reaches no event: each
-- flight transition refuses before it reads a row.

-- @probe-for: public.fn_begin_flight_end
DO $probe$
BEGIN
  IF (public.fn_begin_flight_end('00000000-0000-0000-0000-000000000000'::uuid, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_begin_flight_end did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_bag_flight
DO $probe$
BEGIN
  IF (public.fn_bag_flight('00000000-0000-0000-0000-000000000000'::uuid, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_bag_flight did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_begin_flight_start
DO $probe$
BEGIN
  IF (public.fn_begin_flight_start('00000000-0000-0000-0000-000000000000'::uuid, NULL, NULL, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_begin_flight_start did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_seat_flight_entry
DO $probe$
BEGIN
  IF (public.fn_seat_flight_entry('00000000-0000-0000-0000-000000000000'::uuid, NULL, NULL, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_seat_flight_entry did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_complete_flight_start
DO $probe$
BEGIN
  IF (public.fn_complete_flight_start('00000000-0000-0000-0000-000000000000'::uuid, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_complete_flight_start did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_begin_merge_resume
DO $probe$
BEGIN
  IF (public.fn_begin_merge_resume('00000000-0000-0000-0000-000000000000'::uuid, NULL, NULL, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_begin_merge_resume did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_complete_merge_resume
DO $probe$
BEGIN
  IF (public.fn_complete_merge_resume('00000000-0000-0000-0000-000000000000'::uuid, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_complete_merge_resume did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
