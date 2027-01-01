-- 20261231231934_a_recurring_tournament_can_be_renamed_and_keeps_its_events.sql
--
-- A RECURRING TOURNAMENT CAN BE RENAMED, AND KEEPS ITS EVENTS WHEN ITS CLOCK
-- CHANGES (2026-12-31)
--
-- Two owner controls on the Recurring Tournaments list need the database.
--
-- 1. RENAME. An event is posted under config.name, while the schedule carries a
--    name of its own. The only writer of either takes the whole config, so a
--    rename from a page opened earlier would have written an old copy of the
--    artwork and settings back. fn_rename_tournament_schedule changes the name in
--    both places in one statement and reads the rest from the locked row. A
--    satellite finds its target by the target schedule's name, so the satellites
--    that feed the renamed schedule follow it in the same transaction; without
--    that they would stop being posted, without a word. Events already on the
--    board keep the name players registered under.
--
-- 2. TIME ZONE. The engine knows a posted event by its schedule, date and time,
--    written on the schedule's own clock. 01:00 UTC on January 2 and 19:00 in
--    Chicago on January 1 are one instant and two spellings, so changing the zone
--    made every posted event unknown: the engine would try each one again until
--    it started, then post it a second time, and an event the owner had taken off
--    the board would come back. A trigger now writes the new spelling whenever a
--    schedule's zone changes and the same start still runs. It covers every
--    writer: the new button, the Edit form and the engine's own board.
--    A start the new timetable does not have is left exactly as it was.
--
-- No row changes until an owner renames a schedule or changes its zone.
--
-- Regression: tests/unit/aRecurringTournamentCanBeRenamed.pg.test.ts.
--
-- @live-proof: to_regprocedure('public.fn_rename_tournament_schedule(uuid,text)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_schedule_claims_follow_the_clock' AND tgrelid = 'public.tournament_schedules'::regclass)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_rename_tournament_schedule(p_schedule_id uuid, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  v_s public.tournament_schedules;
  v_feeders uuid[];
BEGIN
  IF v_uid IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(), false) THEN
    RETURN jsonb_build_object('error', 'not_authenticated');
  END IF;
  SELECT * INTO v_s FROM public.tournament_schedules WHERE id = p_schedule_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'schedule_not_found'); END IF;
  -- Two renames under one owner run one after the other: each also reads and
  -- writes its neighbours.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'tournament-schedule-rename:' || COALESCE(v_s.union_id, v_s.club_id)::text, 0));
  SELECT * INTO v_s FROM public.tournament_schedules WHERE id = p_schedule_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'schedule_not_found'); END IF;
  IF NOT COALESCE(public.fn_can_manage_tournament_schedule(v_s.union_id, v_s.club_id, v_uid), false) THEN
    RETURN jsonb_build_object('error', 'not_authorised');
  END IF;
  IF v_s.config ->> 'type' = 'fixed_board' OR v_s.config ?| ARRAY['fixedBoard', 'midwayWeeklyRevision'] THEN
    RETURN jsonb_build_object('error', 'schedule_is_fixed');
  END IF;
  IF v_name = '' THEN RETURN jsonb_build_object('error', 'name_required'); END IF;
  -- The Create Tournament form's own limit.
  IF char_length(v_name) > 44 THEN RETURN jsonb_build_object('error', 'name_too_long'); END IF;

  -- The satellites that find this schedule by its name, as the engine does: the
  -- exact name, else the start of one (ScheduledTournamentService
  -- resolveSatelliteTarget). Another active schedule that answers to the same
  -- words keeps them.
  SELECT array_agg(f.id ORDER BY f.id) INTO v_feeders
    FROM public.tournament_schedules f
    CROSS JOIN LATERAL (SELECT btrim(COALESCE(f.config ->> 'satelliteTargetName', '')) AS target) t
   WHERE t.target <> '' AND f.id <> v_s.id
     AND COALESCE(f.config ->> 'satelliteTargetId', f.config ->> 'satellite_target_id', '') = ''
     AND CASE WHEN v_s.union_id IS NULL THEN f.club_id = v_s.club_id AND f.union_id IS NULL
              ELSE f.union_id = v_s.union_id END
     AND (t.target = v_s.name OR starts_with(lower(v_s.name), lower(t.target)))
     AND NOT EXISTS (
       SELECT 1 FROM public.tournament_schedules o
        WHERE o.id NOT IN (v_s.id, f.id) AND o.active
          AND CASE WHEN v_s.union_id IS NULL THEN o.club_id = v_s.club_id AND o.union_id IS NULL
                   ELSE o.union_id = v_s.union_id END
          AND (o.name = t.target OR (t.target <> v_s.name AND starts_with(lower(o.name), lower(t.target)))));
  IF EXISTS (SELECT 1 FROM public.tournament_schedules f WHERE f.id = ANY (v_feeders)
      AND (f.config ->> 'type' = 'fixed_board' OR f.config ?| ARRAY['fixedBoard', 'midwayWeeklyRevision'])) THEN
    RETURN jsonb_build_object('error', 'schedule_feeds_the_fixed_board');
  END IF;

  UPDATE public.tournament_schedules
     SET name = v_name, config = jsonb_set(config, '{name}', to_jsonb(v_name)), updated_at = now()
   WHERE id = v_s.id
  RETURNING name INTO v_name;
  UPDATE public.tournament_schedules
     SET config = jsonb_set(config, '{satelliteTargetName}', to_jsonb(v_name)), updated_at = now()
   WHERE id = ANY (v_feeders);
  RETURN jsonb_build_object('ok', true, 'schedule_id', v_s.id, 'name', v_name,
    'satellites', COALESCE(cardinality(v_feeders), 0));
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_rename_tournament_schedule(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_rename_tournament_schedule(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_schedule_claims_follow_the_clock()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  -- How far the owner's clock moves now. One shift for every date, so an event
  -- posted across a daylight-saving change is still the same event.
  v_shift interval := (now() AT TIME ZONE COALESCE(NEW.time_zone, 'UTC'))
                    - (now() AT TIME ZONE COALESCE(OLD.time_zone, 'UTC'));
  v_today date := (now() AT TIME ZONE COALESCE(OLD.time_zone, 'UTC'))::date;
  v_from text[];
  v_to text[];
  v_kept integer;
BEGIN
  IF v_shift = interval '0' OR COALESCE(cardinality(NEW.start_times_utc), 0) = 0 THEN
    RETURN NULL;
  END IF;
  -- Every posted start whose new spelling is on the new timetable. The engine
  -- posts at most seven days ahead and looks back five minutes.
  SELECT array_agg(m.was ORDER BY m.was), array_agg(m.becomes ORDER BY m.was) INTO v_from, v_to
    FROM (
      SELECT p.spawn_key AS was,
             NEW.id::text || ':' || to_char(w.at, 'YYYY-MM-DD:HH24:MI') AS becomes,
             w.at
        FROM generate_series(v_today - 2, v_today + 9, interval '1 day') d
        CROSS JOIN LATERAL (
          SELECT DISTINCT x AS tm FROM unnest(OLD.start_times_utc) x
           WHERE x ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') s
        CROSS JOIN LATERAL (SELECT d.d::timestamp + s.tm::time + v_shift AS at) w
        JOIN public.tournament_schedule_spawns p
          ON p.spawn_key = NEW.id::text || ':' || to_char(d.d, 'YYYY-MM-DD') || ':' || s.tm
    ) m
   WHERE to_char(m.at, 'HH24:MI') = ANY (NEW.start_times_utc)
     AND extract(dow FROM m.at)::integer = ANY (NEW.days_of_week);

  -- A spelling another posted event keeps is never taken from it.
  LOOP
    v_kept := cardinality(v_from);
    SELECT array_agg(m.was ORDER BY m.was), array_agg(m.becomes ORDER BY m.was) INTO v_from, v_to
      FROM unnest(v_from, v_to) m(was, becomes)
     WHERE m.becomes = ANY (v_from)
        OR NOT EXISTS (SELECT 1 FROM public.tournament_schedule_spawns p WHERE p.spawn_key = m.becomes);
    EXIT WHEN v_from IS NULL OR cardinality(v_from) = v_kept;
  END LOOP;
  IF v_from IS NULL THEN RETURN NULL; END IF;

  -- In two steps: one event's new spelling can be another's old one.
  UPDATE public.tournament_schedule_spawns SET spawn_key = spawn_key || ':moving'
   WHERE spawn_key = ANY (v_from);
  UPDATE public.tournament_schedule_spawns p SET spawn_key = m.becomes
    FROM unnest(v_from, v_to) m(was, becomes)
   WHERE p.spawn_key = m.was || ':moving';

  -- An engine pass that read the schedule before this change still asks by the
  -- old spelling for a few minutes, so it stays taken too, unless the new
  -- timetable needs it. An off schedule has no such pass, and a certification
  -- club may claim nothing more; neither may refuse the owner's change.
  IF NEW.active THEN
    BEGIN
      INSERT INTO public.tournament_schedule_spawns (schedule_id, spawn_key, tournament_id, created_at)
      SELECT p.schedule_id, m.was, p.tournament_id, p.created_at
        FROM unnest(v_from, v_to) m(was, becomes)
        JOIN public.tournament_schedule_spawns p ON p.spawn_key = m.becomes
       WHERE NOT (right(m.was, 5) = ANY (NEW.start_times_utc)
              AND extract(dow FROM substr(m.was, 38, 10)::date)::integer = ANY (NEW.days_of_week))
      ON CONFLICT (spawn_key) DO NOTHING;
    EXCEPTION WHEN unique_violation OR check_violation THEN NULL;
    END;
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_schedule_claims_follow_the_clock() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_schedule_claims_follow_the_clock ON public.tournament_schedules;
CREATE TRIGGER zz_schedule_claims_follow_the_clock
  AFTER UPDATE OF time_zone ON public.tournament_schedules
  FOR EACH ROW WHEN (OLD.time_zone IS DISTINCT FROM NEW.time_zone)
  EXECUTE FUNCTION smarter_private.fn_ca_schedule_claims_follow_the_clock();

-- A caller with no live session is refused before anything is read. Undone either way.
-- @probe-for: public.fn_rename_tournament_schedule
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  IF public.fn_rename_tournament_schedule(gen_random_uuid(), 'Probe') ->> 'error'
     IS DISTINCT FROM 'not_authenticated' THEN
    RAISE EXCEPTION 'a caller with no live session was not refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
