-- 20261231160235_retired_commander_venue_winds_down_open_room_state.sql
--
-- A RETIRED OR UNLISTED COMMANDER VENUE HOLDS NO OPEN ROOM DAY, EVENT, GAME, SESSION OR SEAT (2026-12-31).
--
-- WHY IT BROKE:
-- On 2026-12-29 venue 1996 (Club JAQK, owner-confirmed Commander test account) was
-- retired in public.poker_venues (is_active = false, is_suppressed = true,
-- retired_at = '2026-12-29T22:20:43Z'). Existing trigger
-- trg_pnm_venue_unlisting_retires_tournaments only deactivated
-- public.venue_daily_tournaments; nothing disabled commander_enabled or wound down
-- open Commander room days, running/registration tournaments, cash games, table
-- sessions, dealer rotations, or occupied seats. Venue 1996 remained room_open = true
-- from 2026-12-22T16:33:39Z with 2 non-terminal tournaments, 7 non-closed games,
-- 29 open table sessions, and 29 occupied seats, firing Daily Digest attention item
-- commander_room_health ("Club Commander rooms: 1 room open over 20 hours").
--
-- WHAT CHANGES:
--   1. smarter_private.wind_down_retired_commander_venue(integer, timestamptz)
--      atomically closes open Commander tournaments, games, sessions, dealer
--      rotations, tables, seats, and room_open state for a retired/unlisted venue.
--   2. BEFORE/AFTER UPDATE triggers on public.poker_venues automatically set
--      commander_enabled = false when retired_at is stamped and wind down any open
--      Commander room state whenever a venue becomes retired, inactive, or suppressed.
--   3. Existing retired/inactive/suppressed venues in public.poker_venues (including
--      venue 1996) are wound down in this transaction.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_commander_wind_down_on_venue_retirement' AND tgrelid = 'public.poker_venues'::regclass) AND NOT EXISTS (SELECT 1 FROM public.commander_venue_settings s JOIN public.poker_venues pv ON pv.id = s.venue_id WHERE (pv.retired_at IS NOT NULL OR pv.is_active IS FALSE OR COALESCE(pv.is_suppressed, false) IS TRUE) AND (s.room_open IS TRUE OR (s.room_open IS NULL AND s.desk_customization->'tc_config'->>'room_status' ILIKE 'open')))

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

CREATE OR REPLACE FUNCTION public.fn_commander_disable_on_venue_retirement()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.retired_at IS NOT NULL AND COALESCE(NEW.commander_enabled, false) IS TRUE THEN
    NEW.commander_enabled := false;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_commander_disable_on_venue_retirement()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_commander_disable_on_venue_retirement ON public.poker_venues;
CREATE TRIGGER trg_commander_disable_on_venue_retirement
  BEFORE INSERT OR UPDATE OF retired_at, commander_enabled ON public.poker_venues
  FOR EACH ROW
  WHEN (NEW.retired_at IS NOT NULL AND COALESCE(NEW.commander_enabled, false) IS TRUE)
  EXECUTE FUNCTION public.fn_commander_disable_on_venue_retirement();

CREATE OR REPLACE FUNCTION public.fn_commander_wind_down_on_venue_retirement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'smarter_private', 'pg_temp'
AS $function$
BEGIN
  IF NEW.retired_at IS NOT NULL OR NEW.is_active IS FALSE OR COALESCE(NEW.is_suppressed, false) IS TRUE THEN
    PERFORM smarter_private.wind_down_retired_commander_venue(NEW.id, clock_timestamp());
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_commander_wind_down_on_venue_retirement()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_commander_wind_down_on_venue_retirement ON public.poker_venues;
CREATE TRIGGER trg_commander_wind_down_on_venue_retirement
  AFTER UPDATE OF retired_at, is_active, is_suppressed ON public.poker_venues
  FOR EACH ROW
  WHEN (
    (NEW.retired_at IS NOT NULL OR NEW.is_active IS FALSE OR COALESCE(NEW.is_suppressed, false) IS TRUE)
    AND (
      OLD.retired_at IS DISTINCT FROM NEW.retired_at
      OR OLD.is_active IS DISTINCT FROM NEW.is_active
      OR OLD.is_suppressed IS DISTINCT FROM NEW.is_suppressed
    )
  )
  EXECUTE FUNCTION public.fn_commander_wind_down_on_venue_retirement();

-- Disable commander_enabled on any already-retired venue (e.g. venue 1996, Club JAQK).
UPDATE public.poker_venues pv
   SET commander_enabled = false
 WHERE pv.retired_at IS NOT NULL
   AND pv.commander_enabled IS TRUE;

-- Wind down any already-retired, inactive, or suppressed venue still holding open Commander state.
DO $wind_down_existing$
DECLARE
  v_vid integer;
BEGIN
  FOR v_vid IN
    SELECT DISTINCT pv.id
      FROM public.poker_venues pv
     WHERE (pv.retired_at IS NOT NULL OR pv.is_active IS FALSE OR COALESCE(pv.is_suppressed, false) IS TRUE)
       AND (
         EXISTS (
           SELECT 1 FROM public.commander_venue_settings vs
            WHERE vs.venue_id = pv.id
              AND (vs.room_open IS TRUE OR (vs.room_open IS NULL AND COALESCE(vs.desk_customization->'tc_config'->>'room_status', '') ILIKE 'open'))
         )
         OR EXISTS (
           SELECT 1 FROM public.commander_tournaments t
            WHERE t.venue_id = pv.id AND t.status IN ('scheduled', 'registration', 'running', 'paused', 'final_table')
         )
         OR EXISTS (
           SELECT 1 FROM public.commander_games g
            WHERE g.venue_id = pv.id AND g.status <> 'closed'
         )
         OR EXISTS (
           SELECT 1 FROM public.commander_table_sessions s
            WHERE s.venue_id = pv.id AND s.status IN ('active', 'paused', 'meal_break')
         )
         OR EXISTS (
           SELECT 1 FROM public.commander_table_seats ts
            WHERE ts.venue_id = pv.id AND ts.status <> 'empty'
         )
       )
  LOOP
    PERFORM smarter_private.wind_down_retired_commander_venue(v_vid, clock_timestamp());
  END LOOP;
END
$wind_down_existing$;

-- @probe-for: smarter_private.wind_down_retired_commander_venue
DO $probe$
BEGIN
  PERFORM smarter_private.wind_down_retired_commander_venue(-1996, clock_timestamp());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
