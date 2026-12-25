-- A PERSON'S GAME IS NEVER CLOSED UNDER THEM.
--
-- When every chair of a cash game is taken, the next person to join opens the
-- game's feeder and sits there first. The feeder must not cost another table its
-- place, but the hourly closer only looked at the table it was closing. The full
-- Main 1 held Horses only, so it could be closed while the person sat alone on
-- its feeder. The two Horses on their way to that feeder went with it.
--
-- Measured on production 2026-12-10 to 2026-12-25: 127 hourly closures took a
-- table from a game a person was sitting in. Six promo players lost the table
-- they had come for during, or in the seconds before, their first sitting.
--
-- The closer now passes over every table of a game that a person sits in or is
-- on the list for. The hourly count, the ranking and the pacing are unchanged,
-- and the table is closed as before once no person is left in the game.
--
-- LOCKS: none. One function body; no table, row or chip is touched.
--
-- @replaces-md5: public.fn_cash_hourly_table_drain_candidate()=3cffd7815ef414e5b8a99f2e971b96ed
-- @live-proof: position('NEVER CLOSED UNDER THEM' in pg_get_functiondef('public.fn_cash_hourly_table_drain_candidate()'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_drain_candidate()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
 v_candidate uuid;
BEGIN
 -- Short-circuit before running the floor census when caps are disabled or
 -- floor closure pacing is active (incident 1e532243).
 IF NOT public.fn_cash_hourly_table_enabled()
    OR EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing
              WHERE scope = 'floor' AND next_close_at > clock_timestamp()) THEN
  RETURN NULL;
 END IF;
 -- SETTLED OVER-CAP TABLES CLOSE FIRST (20261202174000); within settled tables
 -- the worst-ranked (deep, least played, thinnest) goes first.
 SELECT p.table_id INTO v_candidate
   FROM public.fn_cash_hourly_slot_plan() p
  WHERE p.occupied AND p.n > p.budget
    -- A PERSON'S GAME IS NEVER CLOSED UNDER THEM (20261225): no table of a game
    -- is closed while a person sits at another open table of it or is on its
    -- list. Dan 2026-12-10: a table a person starts only adds to the count, it
    -- never removes or alters the other tables running.
    AND NOT EXISTS (
      SELECT 1 FROM public.tables mate
        JOIN public.table_seats s ON s.table_id = mate.id AND s.left_at IS NULL
        LEFT JOIN public.profiles pr ON pr.id = s.user_id
       WHERE mate.cluster_id = p.game_id AND mate.id <> p.table_id
         AND mate.status IN ('waiting', 'running')
         AND coalesce(mate.lifecycle, '') <> 'closed'
         AND NOT coalesce(mate.is_deleted, false)
         AND pr.is_horse IS DISTINCT FROM true)
    AND NOT EXISTS (
      SELECT 1 FROM public.cash_game_waitlist w
        LEFT JOIN public.profiles wp ON wp.id = w.user_id
       WHERE w.game_id = p.game_id AND w.status IN ('waiting', 'notified')
         AND wp.is_horse IS DISTINCT FROM true)
  ORDER BY p.settled DESC, p.n DESC, p.table_id DESC
  LIMIT 1;
 RETURN v_candidate;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_drain_candidate() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_drain_candidate() TO service_role;

-- @probe-for: public.fn_cash_hourly_table_drain_candidate
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_drain_candidate();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
