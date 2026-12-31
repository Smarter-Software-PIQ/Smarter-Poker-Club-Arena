-- 20261231195126_a_star_follows_a_schedule_to_its_replacement.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- A player's star on a scheduled tournament is saved under the schedule's id
-- (player_lobby_favorites.game_key = 'schedule:<id>'). When an operator retires
-- a schedule and creates its replacement, the star stays on the retired id: it
-- lights nothing in the lobby and, since December 31, 2026, sends no favorite
-- reminder. Nobody is told. Measured that day: 10 active stars sat on 9 retired
-- schedules, and one of those schedules ("Last Chance Six-Card PLO") had a live
-- replacement of the same name in the same club.
--
-- WHY IT BROKE: lobby_game_aliases and fn_lobby_current_key were built for
-- exactly this ("a renamed game keeps ONE favorite record"), but nothing ever
-- wrote an alias. The table held zero rows. The forwarding existed; the step
-- that records a replacement did not.
--
-- THE FIX, at the place a replacement happens: when a schedule is created,
-- switched on, switched off or renamed, a retired schedule that players have
-- starred is forwarded to the ONE active schedule with the same name in the
-- same club and union. Two or more candidates is not a replacement anybody can
-- name, so nothing is forwarded. A schedule switched back on stops forwarding.
-- The trigger can only write lobby_game_aliases, and a failure inside it is
-- reported and never refuses the operator's change to the schedule.
--
-- The one existing case is forwarded by the same function at install.
--
-- LOCKS: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on tournament_schedules for
-- the instant it is created (682 rows; the engine reads it). One attempt, one
-- second lock_timeout.
--
-- @replaces-md5: public.fn_lobby_forward_retired_schedule_stars(uuid)=none
-- @replaces-md5: public.trg_lobby_forward_retired_schedule_stars()=none
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.tournament_schedules'::regclass AND tgname = 'zz_lobby_forward_retired_schedule_stars' AND NOT tgisinternal)
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_lobby_forward_retired_schedule_stars(uuid)', 'EXECUTE')
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.lobby_game_aliases a JOIN public.tournament_schedules s ON 'schedule:' || s.id::text = a.old_key WHERE s.active)
-- @probe-exempt: public.trg_lobby_forward_retired_schedule_stars a trigger function is not called directly; the probe below runs the function it calls

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Forward what can be forwarded around one schedule. Returns how many aliases
-- it wrote. Idempotent.
CREATE OR REPLACE FUNCTION public.fn_lobby_forward_retired_schedule_stars(p_schedule_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  s public.tournament_schedules;
  v_successor uuid;
  v_active integer;
  v_written integer := 0;
  v_count integer;
BEGIN
  SELECT * INTO s FROM public.tournament_schedules x WHERE x.id = p_schedule_id;
  IF NOT FOUND OR nullif(btrim(s.name), '') IS NULL THEN RETURN 0; END IF;
  -- A schedule that is on forwards nowhere.
  IF s.active THEN
    DELETE FROM public.lobby_game_aliases a WHERE a.old_key = 'schedule:' || s.id::text;
  END IF;
  -- The active schedules that share this one's name, club and union.
  SELECT count(*), (array_agg(x.id))[1] INTO v_active, v_successor
  FROM public.tournament_schedules x
  WHERE x.active AND lower(btrim(x.name)) = lower(btrim(s.name))
    AND x.club_id IS NOT DISTINCT FROM s.club_id AND x.union_id IS NOT DISTINCT FROM s.union_id;
  -- None, or more than one: there is no replacement anybody can name.
  IF v_active <> 1 THEN RETURN 0; END IF;
  -- Every retired schedule of that name that a player has starred points at it.
  INSERT INTO public.lobby_game_aliases (old_key, new_key, reason)
  SELECT 'schedule:' || o.id::text, 'schedule:' || v_successor::text,
    'Schedule retired; replaced by the one active schedule of the same name, club and union'
  FROM public.tournament_schedules o
  WHERE NOT o.active AND o.id <> v_successor
    AND lower(btrim(o.name)) = lower(btrim(s.name))
    AND o.club_id IS NOT DISTINCT FROM s.club_id AND o.union_id IS NOT DISTINCT FROM s.union_id
    AND EXISTS (SELECT 1 FROM public.player_lobby_favorites pf
      WHERE pf.kind = 'tournament' AND pf.game_key = 'schedule:' || o.id::text)
  ON CONFLICT (old_key) DO UPDATE SET new_key = excluded.new_key, reason = excluded.reason
    WHERE public.lobby_game_aliases.new_key IS DISTINCT FROM excluded.new_key;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_written := v_written + v_count;
  RETURN v_written;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_lobby_forward_retired_schedule_stars(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lobby_forward_retired_schedule_stars(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_lobby_forward_retired_schedule_stars()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  -- Forwarding a star must never refuse an operator's change to a schedule.
  BEGIN
    PERFORM public.fn_lobby_forward_retired_schedule_stars(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'star forwarding skipped for schedule %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.trg_lobby_forward_retired_schedule_stars() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER zz_lobby_forward_retired_schedule_stars
  AFTER INSERT OR UPDATE OF active, name, club_id, union_id ON public.tournament_schedules
  FOR EACH ROW EXECUTE FUNCTION public.trg_lobby_forward_retired_schedule_stars();

-- The stars already stranded. Reads only retired schedules that hold a star.
DO $forward$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT s.id FROM public.tournament_schedules s
    WHERE NOT s.active AND EXISTS (SELECT 1 FROM public.player_lobby_favorites pf
      WHERE pf.kind = 'tournament' AND pf.game_key = 'schedule:' || s.id::text)
  LOOP
    PERFORM public.fn_lobby_forward_retired_schedule_stars(r.id);
  END LOOP;
END $forward$;

-- @probe-for: public.fn_lobby_forward_retired_schedule_stars
DO $probe$
BEGIN
  PERFORM public.fn_lobby_forward_retired_schedule_stars('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
