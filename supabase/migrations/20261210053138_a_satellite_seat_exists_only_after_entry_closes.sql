-- @live-proof: Measured on production 2026-12-10 (read-only): satellite 24546108 (Satellite Into Wednesday Feature, 13 seats at 30 and 25 left over at 14th, pool 415) raised satellite.hand_dealt_after_seats (incident 8a3db051) for hand 62355011 started 00:19:45Z, six seconds after the 14th-place bust at 00:19:39Z; entry (rebuys and the add-on) was still open until 00:23:29.47Z, when the plan of 13 seats was frozen. Of the six hands it counted, four started while entry was open and two (62355270, 62355271) started at 00:23:29.74Z, 0.3 s after the close, with 12 players left for 13 seats. Across 253 completed satellites of the last 14 days, the same post-close shape occurs in 4 (6b0bbc23, 1b962c26, 593419be, 24546108), every one at the add-on close; every survivor and every player busted in those hands received a seat (money impact 0).
-- 20261210053138_a_satellite_seat_exists_only_after_entry_closes.sql
--
-- A SATELLITE SEAT EXISTS ONLY AFTER ENTRY CLOSES (incident 8a3db051,
-- 2026-12-10).
--
-- fn_ca_satellite_flag_hands_after_seats (20261209012814) dated "the field
-- reached its seats" from the bust ranked seats + 1 alone. A seat count is
-- the frozen award plan (tournament_satellite_entitlements), and that plan
-- does not exist until entry closes: while late registration, rebuys or the
-- add-on are open the pool, the seat count and the field all still move, and
-- the engine must deal (a busted player may rebuy). So a hand dealt between
-- the seat-line bust and the close is the satellite being played, not a hand
-- after the seats.
--
-- The moment the field is at its seats is therefore the LATER of:
--   - the seat-line bust (seats + 1), and
--   - the plan's entry_closed_at.
-- A field that never had seats + 1 players reached its seats at the close.
--
-- The real defect the corrected check still sees (two hands started 0.3 s
-- after the add-on close of 24546108 with the field already inside the seats)
-- is fixed at its source in the engine in the same change: the pool that
-- freezes a cohort satellite's seats holds the qualifier boundary before any
-- table can deal again (TournamentManagerBase.markPrizePoolFinalized).
--
-- Function body only; no table DDL. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE OR REPLACE FUNCTION public.fn_ca_satellite_flag_hands_after_seats(
  p_tournament_id uuid, p_seats integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_seat_line_user uuid;
  v_seat_line_at timestamptz;
  v_entry_closed_at timestamptz;
  v_reached_at timestamptz;
  v_table_ids uuid[];
  v_hand record;
  v_count integer;
  v_state text;
  v_message text;
BEGIN
  IF p_tournament_id IS NULL OR p_seats IS NULL OR p_seats < 1 THEN
    RETURN jsonb_build_object('ok', true, 'checked', false);
  END IF;
  BEGIN
    -- A_SATELLITE_SEAT_EXISTS_ONLY_AFTER_ENTRY_CLOSES: no seat exists before
    -- the award plan is frozen at entry close.
    SELECT min(e.entry_closed_at) INTO v_entry_closed_at
      FROM public.tournament_satellite_entitlements e
     WHERE e.tournament_id = p_tournament_id;
    IF v_entry_closed_at IS NULL THEN
      RETURN jsonb_build_object('ok', true, 'checked', true, 'reached_at', NULL,
                                'reason', 'no_frozen_plan');
    END IF;

    -- The bust ranked seats + 1 is the one that took the field to the seats.
    SELECT tp.user_id,
           COALESCE(public.fn_ca_tournament_bust_at(tp.tournament_id, tp.user_id), tp.eliminated_at)
      INTO v_seat_line_user, v_seat_line_at
      FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.status::text = 'eliminated'
       AND tp.position = p_seats + 1;
    IF v_seat_line_user IS NOT NULL AND v_seat_line_at IS NULL THEN
      RETURN jsonb_build_object('ok', true, 'checked', true, 'reached_at', NULL);
    END IF;
    -- No seats + 1 finisher: the field was inside the seats when entry closed.
    v_reached_at := GREATEST(COALESCE(v_seat_line_at, v_entry_closed_at), v_entry_closed_at);

    SELECT COALESCE(array_agg(tb.id), ARRAY[]::uuid[]) INTO v_table_ids
      FROM public.tables tb WHERE tb.tournament_id = p_tournament_id;

    WITH hands AS (
      SELECT h.id, h.table_id, h.hand_number, COALESCE(h.started_at, h.created_at) AS started_at
        FROM public.hand_history h
       WHERE h.tournament_id = p_tournament_id
         AND h.created_at > v_reached_at
      UNION
      SELECT h.id, h.table_id, h.hand_number, COALESCE(h.started_at, h.created_at)
        FROM public.hand_history h
       WHERE h.table_id = ANY (v_table_ids)
         AND h.created_at > v_reached_at)
    SELECT count(*) OVER ()::integer AS n, x.*
      INTO v_hand
      FROM hands x
     WHERE x.started_at > v_reached_at
     ORDER BY x.started_at, x.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', true, 'checked', true, 'reached_at', v_reached_at,
                                'entry_closed_at', v_entry_closed_at, 'hands_after', 0);
    END IF;
    v_count := v_hand.n;

    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'satellite.hand_dealt_after_seats',
           format('Satellite %s dealt hand %s (table %s, hand %s) after its field reached its %s seats.',
                  p_tournament_id, v_hand.id, v_hand.table_id, v_hand.hand_number, p_seats),
           jsonb_build_object(
             'tournament_id', p_tournament_id, 'hand_id', v_hand.id,
             'table_id', v_hand.table_id, 'hand_number', v_hand.hand_number,
             'hand_started_at', v_hand.started_at, 'seats', p_seats,
             'seats_reached_at', v_reached_at, 'entry_closed_at', v_entry_closed_at,
             'seat_line_bust_at', v_seat_line_at,
             'seat_line_bust_user_id', v_seat_line_user,
             'hands_started_after', v_count)
     WHERE NOT EXISTS (
       SELECT 1 FROM public.financial_alerts fa
        WHERE fa.source = 'satellite.hand_dealt_after_seats'
          AND fa.context->>'tournament_id' = p_tournament_id::text);
    RETURN jsonb_build_object('ok', false, 'checked', true, 'reached_at', v_reached_at,
                              'entry_closed_at', v_entry_closed_at,
                              'hands_after', v_count, 'first_hand_id', v_hand.id);
  EXCEPTION WHEN OTHERS THEN
    -- The check never costs a player a seat: the settlement completes and the
    -- unchecked satellite is reported by name instead.
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', 'satellite.hand_dealt_after_seats_unchecked',
            format('Satellite %s settled without its hands-after-seats check.', p_tournament_id),
            jsonb_build_object('tournament_id', p_tournament_id, 'sqlstate', v_state,
                               'error', left(v_message, 1000)));
    RETURN jsonb_build_object('ok', false, 'checked', false, 'sqlstate', v_state);
  END;
END;
$function$;

COMMENT ON FUNCTION public.fn_ca_satellite_flag_hands_after_seats(uuid, integer) IS
  'Inside the satellite settlement: the moment the field reached the seat count (the later of the seats + 1 bust and the frozen plan''s entry_closed_at; no seat exists while entry is open) and any hand of the tournament that started after it; one critical financial_alerts row (satellite.hand_dealt_after_seats) names the tournament and the first such hand. Never refuses the settlement.';
REVOKE ALL ON FUNCTION public.fn_ca_satellite_flag_hands_after_seats(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_flag_hands_after_seats(uuid, integer) TO service_role;

-- An event with no frozen plan is checked and clean, and writes nothing.
-- @probe-for: public.fn_ca_satellite_flag_hands_after_seats
DO $probe$
DECLARE r jsonb;
BEGIN
  r := public.fn_ca_satellite_flag_hands_after_seats(gen_random_uuid(), 2);
  IF (r->>'ok')::boolean IS NOT TRUE OR r->>'reason' IS DISTINCT FROM 'no_frozen_plan' THEN
    RAISE EXCEPTION 'hands-after-seats check flagged an event with no plan: %', r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe$;

-- ---------------------------------------------------------------------------
-- The alert of 24546108 (financial_alerts 327b8566, drift incident 9a87684e,
-- reliability incident 8a3db051) closes on its re-measured evidence, in this
-- transaction or not at all. Nothing here moves money.
--   - its first flagged hand (62355011) started while entry was open: the
--     detector defect corrected above;
--   - every hand that started after the close is one of the two the engine
--     fix in PR #13051 stops (markPrizePoolFinalized);
--   - every one of the 13 planned seats was delivered as a seat at 30, the
--     left over (25) was paid once at 14th, and nobody busted after the close.
-- ---------------------------------------------------------------------------
DO $close$
DECLARE
  c_t constant uuid := '24546108-9146-48c4-ac65-7242e9c74d1f';
  v_closed timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.financial_alerts
                  WHERE id = '327b8566-7c39-403f-9615-35e515700ea6'
                    AND resolved IS NOT TRUE) THEN
    RETURN;
  END IF;
  SELECT min(entry_closed_at) INTO v_closed
    FROM public.tournament_satellite_entitlements WHERE tournament_id = c_t;
  IF v_closed IS DISTINCT FROM timestamptz '2026-12-10 00:23:29.467804+00'
     OR (SELECT COALESCE(h.started_at, h.created_at) FROM public.hand_history h
          WHERE h.id = '15c7ef5e-b97c-4911-b213-d55075af8de1') >= v_closed
     OR (SELECT count(*) FROM public.hand_history h
          WHERE h.tournament_id = c_t AND COALESCE(h.started_at, h.created_at) > v_closed) <> 2
     OR (SELECT count(*) FROM public.tournament_satellite_awards a
          WHERE a.tournament_id = c_t AND a.delivery_kind = 'seat' AND a.amount = 30) <> 13
     OR (SELECT count(*) FROM public.tournament_satellite_entitlements e
          WHERE e.tournament_id = c_t AND e.award_kind <> 'cash') <> 13
     OR NOT EXISTS (SELECT 1 FROM public.tournament_obligations o
                     WHERE o.tournament_id = c_t AND o.kind = 'satellite_remainder'
                       AND o.place = 14 AND o.amount_owed = 25 AND o.amount_paid = 25
                       AND o.settled_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.tournament_players tp
                 WHERE tp.tournament_id = c_t AND tp.status::text = 'eliminated'
                   AND tp.eliminated_at > v_closed) THEN
    RAISE EXCEPTION 'satellite 24546108 no longer reads as measured on 2026-12-10; re-measure before closing its alert'
      USING ERRCODE = 'P0404';
  END IF;

  UPDATE public.ca_drift_incidents
     SET status = 'resolved',
         resolved_at = now(),
         closure_basis = 'verified_remeasured',
         root_cause = 'Satellite 24546108 froze its 13 seats at the add-on close (00:23:29Z) with 12 players left; the close did not hold the qualifier boundary, so the add-on break released the tables and two hands started 0.3 s later. The flagged hand 62355011 itself started while rebuys and the add-on were open, which the detector misread as after the seats.',
         correction_ref = 'PR #13051: the entry close holds the deal (TournamentManagerBase.markPrizePoolFinalized) and migration 20261210053138 dates the seats from the entry close; verified: 13 seats at 30 delivered, left over 25 paid once at 14th, no bust after the close (money impact 0)',
         resolution = 'Verified 2026-12-10 by migration 20261210053138: every planned seat delivered, the left over paid once, no player busted after the close; root fix in PR #13051.'
   WHERE id = '9a87684e-9cad-4034-95b3-02d6a4defe7e'
     AND status <> 'resolved';

  UPDATE public.financial_alerts
     SET resolved = true, resolved_at = now(),
         resolution = 'verified 2026-12-10: hand 62355011 started while entry was open (detector corrected, migration 20261210053138); the two hands started 0.3 s after the add-on close are stopped at the source by PR #13051 (the entry close holds the deal). 13 seats at 30 delivered, left over 25 paid once at 14th, no bust after the close: money impact 0.'
   WHERE id = '327b8566-7c39-403f-9615-35e515700ea6'
     AND resolved IS NOT TRUE;
END
$close$;

COMMIT;
