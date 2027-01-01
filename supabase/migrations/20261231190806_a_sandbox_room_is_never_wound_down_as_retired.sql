-- 20261231190806_a_sandbox_room_is_never_wound_down_as_retired.sql
-- @replaces-md5: smarter_private.wind_down_retired_commander_venue(integer, timestamptz)=6221eadfdd192ab87bf8ea837f6dc997
-- @live-proof: position('pv.is_sandbox IS TRUE' in pg_get_functiondef('smarter_private.wind_down_retired_commander_venue(integer,timestamptz)'::regprocedure)) > 0 AND NOT EXISTS (SELECT 1 FROM public.commander_tournaments WHERE id = '2f1412c8-f81e-4d23-b9db-decb9af7e914' AND status = 'cancelled')
--
-- A SANDBOX ROOM IS NEVER WOUND DOWN AS RETIRED (2026-12-31, alerts 466665 to 466667).
--
-- WHY IT BROKE:
-- 20261231160235 winds down every venue that is retired, inactive OR suppressed.
-- Commander's two sandbox rooms (3711 floor, 3712 cashier) are inactive and
-- suppressed on purpose, so no player sees them. When it installed at 17:27:02Z it
-- cancelled "Cashier Probe Event (Never Starts)" in room 3712, and the hourly check
-- that the cage can register, pay and refund has been refused since 17:42Z.
--
-- WHAT CHANGES:
--   1. smarter_private.wind_down_retired_commander_venue leaves a sandbox room alone
--      unless it is really retired (retired_at). The rest of the body is unchanged.
--   2. The one event that install cancelled is open for registration again. It is
--      matched on the install's own timestamp, so nothing cancelled for another
--      reason is reopened. It holds no player, entry or money: every entry in it is
--      the probe's own and already cancelled.
--
-- The status before the cancellation was not recorded. The probe accepts only an
-- event open for registration before its start, so 'registration' is inferred.
-- late_reg_open goes back to unset, the column's default.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.wind_down_retired_commander_venue(
  p_venue_id integer,
  p_now timestamptz DEFAULT clock_timestamp()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_closed_tournaments integer := 0;
  v_closed_games integer := 0;
  v_ended_sessions integer := 0;
  v_cleared_seats integer := 0;
  v_closed_rooms integer := 0;
  v_rows integer := 0;
BEGIN
  IF p_venue_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'null_venue_id');
  END IF;

  -- A sandbox room is inactive and suppressed for its whole life so that no player
  -- ever sees it. That is not a closure: the hourly Commander probes work inside it.
  -- Only a sandbox somebody retires (retired_at) is wound down.
  IF EXISTS (
    SELECT 1 FROM public.poker_venues pv
     WHERE pv.id = p_venue_id AND pv.is_sandbox IS TRUE AND pv.retired_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', true, 'venue_id', p_venue_id, 'skipped', 'sandbox');
  END IF;

  -- 1. Cancel unfinished Commander entries & tournaments on the retired/unlisted venue.
  UPDATE public.commander_tournament_entries e
     SET status = 'cancelled',
         table_number = NULL,
         seat_number = NULL
   WHERE e.tournament_id IN (
           SELECT t.id
             FROM public.commander_tournaments t
            WHERE t.venue_id = p_venue_id
              AND t.status IN ('scheduled', 'registration', 'running', 'paused', 'final_table')
         )
     AND e.status IN ('registered', 'seated', 'active', 'waitlist');

  UPDATE public.commander_tournaments t
     SET status = 'cancelled',
         ended_at = COALESCE(t.ended_at, p_now),
         late_reg_open = false,
         tables_remaining = 0,
         settings = CASE
           WHEN t.settings ? 'clock_state'
             THEN jsonb_set(COALESCE(t.settings, '{}'::jsonb), '{clock_state}', 'null'::jsonb)
           ELSE t.settings
         END,
         updated_at = p_now
   WHERE t.venue_id = p_venue_id
     AND t.status IN ('scheduled', 'registration', 'running', 'paused', 'final_table');
  GET DIAGNOSTICS v_closed_tournaments = ROW_COUNT;

  -- 2. End open dealer rotations and reset active dealers on the venue to available.
  WITH ended_rot AS (
    UPDATE public.commander_dealer_rotations r
       SET ended_at = p_now
     WHERE r.venue_id = p_venue_id
       AND r.ended_at IS NULL
     RETURNING r.dealer_id
  )
  UPDATE public.commander_dealers d
     SET current_status = 'available',
         break_started_at = NULL
   WHERE d.venue_id = p_venue_id
     AND (
       d.id IN (SELECT dealer_id FROM ended_rot WHERE dealer_id IS NOT NULL)
       OR d.current_status NOT IN ('available', 'inactive')
     );

  -- 3. End active/paused/meal_break table sessions.
  UPDATE public.commander_table_sessions s
     SET status = 'ended',
         ended_at = COALESCE(s.ended_at, p_now),
         updated_at = p_now
   WHERE s.venue_id = p_venue_id
     AND s.status IN ('active', 'paused', 'meal_break');
  GET DIAGNOSTICS v_ended_sessions = ROW_COUNT;

  -- 4. Empty held table seats and legacy game seats.
  UPDATE public.commander_table_seats ts
     SET status = 'empty',
         player_name = NULL,
         member_id = NULL,
         seated_at = NULL,
         away_status = NULL,
         away_since = NULL,
         missed_blinds = 0,
         current_chips = NULL,
         last_chip_count_at = NULL
   WHERE ts.venue_id = p_venue_id
     AND ts.status <> 'empty';
  GET DIAGNOSTICS v_cleared_seats = ROW_COUNT;

  UPDATE public.commander_seats cs
     SET status = 'empty',
         player_id = NULL,
         player_name = NULL
   WHERE cs.game_id IN (
           SELECT g.id
             FROM public.commander_games g
            WHERE g.venue_id = p_venue_id
              AND g.status <> 'closed'
         )
     AND cs.status <> 'empty';

  -- 5. Close any non-closed cash games and release all venue tables.
  UPDATE public.commander_games g
     SET status = 'closed',
         closed_at = COALESCE(g.closed_at, p_now),
         current_players = 0
   WHERE g.venue_id = p_venue_id
     AND g.status <> 'closed';
  GET DIAGNOSTICS v_closed_games = ROW_COUNT;

  UPDATE public.commander_tables tb
     SET status = 'available',
         current_game_id = NULL,
         tournament_id = NULL,
         mode = 'inactive',
         table_purpose = NULL,
         game_type = NULL,
         stakes = NULL,
         assigned_at = NULL,
         occupied_seats = 0,
         player_count = 0
   WHERE tb.venue_id = p_venue_id
     AND (
       tb.status <> 'available'
       OR tb.current_game_id IS NOT NULL
       OR tb.tournament_id IS NOT NULL
       OR COALESCE(tb.mode, 'inactive') <> 'inactive'
       OR COALESCE(tb.occupied_seats, 0) <> 0
       OR COALESCE(tb.player_count, 0) <> 0
     );

  -- 6. Close open Commander room state so retired/unlisted rooms never sit open.
  UPDATE public.commander_venue_settings vs
     SET room_open = false,
         desk_customization = jsonb_set(
           COALESCE(vs.desk_customization, '{}'::jsonb),
           '{tc_config,room_status}',
           '"closed"'::jsonb,
           true
         ),
         updated_at = p_now
   WHERE vs.venue_id = p_venue_id
     AND (
       vs.room_open IS TRUE
       OR (
         vs.room_open IS NULL
         AND COALESCE(vs.desk_customization->'tc_config'->>'room_status', '') ILIKE 'open'
       )
     );
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  v_closed_rooms := v_rows;

  RETURN jsonb_build_object(
    'ok', true,
    'venue_id', p_venue_id,
    'closed_tournaments', v_closed_tournaments,
    'closed_games', v_closed_games,
    'ended_sessions', v_ended_sessions,
    'cleared_seats', v_cleared_seats,
    'closed_rooms', v_closed_rooms
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.wind_down_retired_commander_venue(integer, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

UPDATE public.commander_tournaments t
   SET status = 'registration',
       ended_at = NULL,
       late_reg_open = NULL,
       updated_at = clock_timestamp()
  FROM public.poker_venues pv
 WHERE t.id = '2f1412c8-f81e-4d23-b9db-decb9af7e914'
   AND t.status = 'cancelled'
   AND t.ended_at = '2026-12-31 17:27:02.549877+00'::timestamptz
   AND pv.id = t.venue_id
   AND pv.is_sandbox IS TRUE;

-- @probe-for: smarter_private.wind_down_retired_commander_venue
DO $probe$
DECLARE
  v_sandbox integer;
BEGIN
  PERFORM smarter_private.wind_down_retired_commander_venue(-1996, clock_timestamp());
  SELECT pv.id INTO v_sandbox
    FROM public.poker_venues pv
   WHERE pv.is_sandbox IS TRUE AND pv.retired_at IS NULL
   ORDER BY pv.id LIMIT 1;
  IF v_sandbox IS NOT NULL
     AND smarter_private.wind_down_retired_commander_venue(v_sandbox, clock_timestamp())
         ->> 'skipped' IS DISTINCT FROM 'sandbox' THEN
    RAISE EXCEPTION 'probe failed: sandbox room % would be wound down', v_sandbox;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
END;
$probe$;

COMMIT;
