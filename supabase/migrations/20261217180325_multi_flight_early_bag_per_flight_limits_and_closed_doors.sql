-- 20261217180325_multi_flight_early_bag_per_flight_limits_and_closed_doors.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- MULTI-FLIGHT, THE DATABASE GAPS OF MULTI-DAY-DESIGN.md 12.7.
-- Requires 20261217173915. Function bodies only; no table or trigger DDL.
--
--   1. A DECIDED FLIGHT BAGS EARLY. fn_begin_flight_end (this lane's body,
--      md5 bbc6eb4050dc6b3ac53d7d9b14bfa7eb) also accepts a flight that is
--      down to ONE live seat before its end level, at the level it is on, once
--      its late registration and rebuy window are both closed (nobody can come
--      back into it). The one survivor then bags and qualifies like any other.
--      fn_begin_merge_resume (b05b3e8a18180b86c827cf57f46b4acf) now opens the
--      merge at the flights' common end level + 1 instead of the latest bagged
--      flight's clock, which an early bag no longer carries.
--   2. THE FLIGHT SEAL REFUSES ADD-ON EVENTS (fn_seal_tournament_flight_plan,
--      0882e4e7469607c4c27a8f1d194a77a1): an add-on's own deadline finalizes the
--      pool, which would settle the guarantee at the first flight.
--   3. RE-ENTRY AND REBUY LIMITS ARE PER FLIGHT.
--      fn_ca_process_tournament_chip_purchase_money_v1 (production body
--      8cff5d39f050882b7680c66bda9e60c8): its two limit checks compare
--      fn_flight_purchase_count(...) instead of tournament_players.rebuys. For
--      every event that is not a multi-flight plan the helper returns that same
--      rebuys value, so the checks are unchanged. For a multi-flight event it
--      counts the player's rebuy and re-entry receipts in the CURRENT flight.
--   4. TICKETS ARE NOT OFFERED FOR FLIGHTS (v1).
--      fn_ca_register_for_tournament_with_ticket_for (production body
--      935b9d81376bc4e919f02ecb6bb2fbfc) records no participant funding
--      receipt, so a ticket entry would have no flight membership and its
--      flight could never bag. It now answers tickets_not_offered_for_flights
--      for a multi-flight event and is unchanged for every other event.
--
-- NOT HERE: thin-flight cancel and refund. The established per-entry refund
-- lives inside atomic_cancel_tournament (36,578 characters, md5
-- c7172f9d760fc00219cb2186f19f93ed), which refuses any started event
-- (started_at, hand_history), and fn_settle_tournament_refund_exact admits only
-- its listed platform sources; a flight refund would be a second refund
-- implementation of the pool, roster, ticket and diamond adjustments. Until
-- that is built, fn_begin_flight_start refuses a thin flight (flight_too_thin)
-- and its entries stay registered, unrefunded and unharmed. MULTI-DAY-DESIGN.md 12.8.
--
-- ROLLBACK: CREATE OR REPLACE the five bodies from their pinned images
-- (scripts/ci/fixtures/multi-flight-door/production-preimages.json for the two
-- production bodies) and drop fn_flight_purchase_count.
--
-- @live-proof: (SELECT prosrc LIKE '%fn_flight_purchase_count(p_tournament_id,p_user_id%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)'::regprocedure)
-- @live-proof: (SELECT prosrc LIKE '%tickets_not_offered_for_flights%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_ca_register_for_tournament_with_ticket_for(uuid,uuid,uuid)'::regprocedure)
-- @live-proof: (SELECT public.fn_flight_purchase_count(NULL, NULL, 'rebuy', 3) = 3)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_flight_entry_stage(uuid)') IS NULL
     OR to_regprocedure('public.fn_ca_tournament_rebuy_window(uuid)') IS NULL
     OR to_regprocedure('public.fn_tournament_late_registration_open(uuid)') IS NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_GAPS_PREREQUISITES_MISSING (20261217173915)' USING ERRCODE = '55000';
  END IF;
  IF to_regprocedure('public.fn_flight_purchase_count(uuid,uuid,text,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_GAPS_NAME_TAKEN' USING ERRCODE = '42723';
  END IF;
END
$pre$;

-- The per-flight purchase count. Any event that is not a multi-flight plan,
-- or a flight that takes no purchase now, answers the event-wide count it was
-- given, unchanged.
CREATE FUNCTION public.fn_flight_purchase_count(
  p_tournament_id uuid, p_user_id uuid, p_kind text, p_event_count integer)
RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_stage integer;
  v_since timestamptz;
BEGIN
  IF p_tournament_id IS NULL OR p_user_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.tournament_stage_plans p
                     WHERE p.tournament_id = p_tournament_id
                       AND p.capability_id = 'tournament.multi_day.multi_flight') THEN
    RETURN p_event_count;
  END IF;
  v_stage := public.fn_flight_entry_stage(p_tournament_id);
  IF v_stage IS NULL THEN
    RETURN p_event_count;
  END IF;
  SELECT min(m.created_at) INTO v_since FROM public.tournament_flight_memberships m
   WHERE m.tournament_id = p_tournament_id AND m.user_id = p_user_id AND m.flight_stage_no = v_stage;
  IF v_since IS NULL THEN
    RETURN 0;
  END IF;
  -- tournament_players.rebuys counts rebuys and re-entries together; so does this.
  RETURN (SELECT count(*)::integer FROM public.tournament_participant_funding_receipts r
           WHERE r.tournament_id = p_tournament_id AND r.user_id = p_user_id
             AND r.operation IN ('rebuy', 'reentry') AND r.observed_at >= v_since);
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_flight_purchase_count(uuid,uuid,text,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_flight_purchase_count(uuid,uuid,text,integer) TO service_role;

DO $patch$
DECLARE
  r record;
  definition text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    (1, 'public.fn_begin_flight_end(uuid,uuid,integer,integer)',
     'bbc6eb4050dc6b3ac53d7d9b14bfa7eb',
     $o$  IF p_ended_level IS DISTINCT FROM v_stage.end_after_level
     OR v_t.current_level IS DISTINCT FROM v_stage.end_after_level THEN$o$,
     $n$  -- At the flight's end level, or EARLY when the flight is decided: one
  -- live seat left and nobody able to come back in (late registration and
  -- rebuy window closed). The survivor bags and qualifies like any other.
  IF p_ended_level IS DISTINCT FROM v_t.current_level
     OR (v_t.current_level IS DISTINCT FROM v_stage.end_after_level
         AND NOT (v_t.current_level < v_stage.end_after_level
                  AND (SELECT count(*) FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
                        WHERE tb.tournament_id = p_tournament_id AND s.left_at IS NULL) = 1
                  AND NOT public.fn_tournament_late_registration_open(p_tournament_id)
                  AND NOT COALESCE((public.fn_ca_tournament_rebuy_window(p_tournament_id) ->> 'open')::boolean, false))) THEN$n$),
    (2, 'public.fn_begin_merge_resume(uuid,integer,uuid,bigint,uuid,jsonb)',
     'b05b3e8a18180b86c827cf57f46b4acf',
     $o$     OR (p_first_level ->> 'index')::numeric IS DISTINCT FROM v_snapshot.next_level_index$o$,
     $n$     OR (p_first_level ->> 'index')::numeric IS DISTINCT FROM
        (SELECT max(f.end_after_level) + 1 FROM public.tournament_stages f
          WHERE f.tournament_id = p_tournament_id AND f.kind = 'flight')$n$),
    (3, 'public.fn_seal_tournament_flight_plan(uuid,jsonb)',
     '0882e4e7469607c4c27a8f1d194a77a1',
     $o$    RETURN jsonb_build_object('ok', false, 'reason', 'format_not_multi_day');
  END IF;$o$,
     $n$    RETURN jsonb_build_object('ok', false, 'reason', 'format_not_multi_day');
  END IF;
  -- An add-on's own deadline finalizes the pool; with flights that would be
  -- the first flight's, before the later flights' entries exist.
  IF COALESCE(v_t.add_on_available, false) OR COALESCE(v_t.addon_levels, 0) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'addon_not_offered_for_flights');
  END IF;$n$),
    (4, 'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)',
     '8cff5d39f050882b7680c66bda9e60c8',
     $o$    IF p_rebuy_type='rebuy' AND v_t.max_rebuys IS NOT NULL
       AND COALESCE(v_p.rebuys,0)>=v_t.max_rebuys THEN$o$,
     $n$    IF p_rebuy_type='rebuy' AND v_t.max_rebuys IS NOT NULL
       AND public.fn_flight_purchase_count(p_tournament_id,p_user_id,'rebuy',COALESCE(v_p.rebuys,0))>=v_t.max_rebuys THEN$n$),
    (5, 'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)',
     NULL,
     $o$    IF p_rebuy_type='reentry' AND v_t.max_reentries IS NOT NULL
       AND COALESCE(v_p.rebuys,0)>=v_t.max_reentries THEN$o$,
     $n$    IF p_rebuy_type='reentry' AND v_t.max_reentries IS NOT NULL
       AND public.fn_flight_purchase_count(p_tournament_id,p_user_id,'reentry',COALESCE(v_p.rebuys,0))>=v_t.max_reentries THEN$n$),
    (6, 'public.fn_ca_register_for_tournament_with_ticket_for(uuid,uuid,uuid)',
     '935b9d81376bc4e919f02ecb6bb2fbfc',
     $o$  IF v_t.status NOT IN ('ANNOUNCED','REGISTERING') AND NOT v_late_open THEN
    RETURN jsonb_build_object('ok',false,'reason','registration_closed');
  END IF;$o$,
     $n$  IF v_t.status NOT IN ('ANNOUNCED','REGISTERING') AND NOT v_late_open THEN
    RETURN jsonb_build_object('ok',false,'reason','registration_closed');
  END IF;
  -- A ticket entry records no participant funding receipt, so it would have
  -- no flight membership (multi-flight, 20261217180325).
  IF EXISTS (SELECT 1 FROM public.tournament_stage_plans sp
              WHERE sp.tournament_id = p_tournament_id
                AND sp.capability_id = 'tournament.multi_day.multi_flight') THEN
    RETURN jsonb_build_object('ok',false,'reason','tickets_not_offered_for_flights');
  END IF;$n$)
  ) AS v(ord, signature, expected, old_text, new_text)
    ORDER BY ord
  LOOP
    -- The second purchase replacement applies to the body the first produced
    -- (expected NULL: same function, same transaction).
    SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_catalog.pg_proc p
     WHERE p.oid = r.signature::regprocedure
       AND (r.expected IS NULL OR md5(p.prosrc) = r.expected);
    IF NOT FOUND
       OR (length(definition) - length(replace(definition, r.old_text, ''))) <> length(r.old_text) THEN
      RAISE EXCEPTION 'MULTI_FLIGHT_GAPS_SOURCE_CHANGED: %', r.signature USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(definition, r.old_text, r.new_text);
  END LOOP;
END
$patch$;

-- Without a flight plan the per-flight count is the event's own count.

-- @probe-for: public.fn_flight_purchase_count
DO $probe$
BEGIN
  IF public.fn_flight_purchase_count('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, 'rebuy', 3) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'fn_flight_purchase_count did not refuse a synthetic event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
