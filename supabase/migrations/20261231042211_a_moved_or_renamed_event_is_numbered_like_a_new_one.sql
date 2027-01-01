-- 20261231042211_a_moved_or_renamed_event_is_numbered_like_a_new_one.sql
--
-- A MOVED OR RENAMED EVENT IS NUMBERED LIKE A NEW ONE (2026-12-31)
--
-- 20261231005323 numbers a NEW event whose name and start time another event
-- of the club already holds (" #2"). An event MOVED or RENAMED onto the same
-- name and minute was still refused by
-- uq_scheduled_tournament_one_live_per_occurrence: the owner's edit failed, and
-- a schedule whose start time was changed could not carry its built event along
-- (ScheduledTournaments.occurrence_conform_move_failed, every poll).
--
-- Every writer that edits an event sets start_time (fn_update_managed_game sets
-- name and start_time together; the schedule spawner moves start_time), so the
-- rule goes in the function the start_time trigger already runs. No trigger,
-- index or table is altered and no lock is taken on public.tournaments. The
-- naming rule keeps one body, fn_ca_moved_event_name: it takes the event's own
-- id, so an event never collides with itself, and the rule for a new event
-- (fn_ca_same_name_event_name) calls it with none. A name
-- that already ends in a number takes the next number, never two.
--
-- Unchanged: the index, a schedule's own occurrence is still refused twice, and
-- a job's unscheduled event is never renamed. No existing row is written.
--
-- Regression: tests/unit/aMovedEventIsNumbered.pg.test.ts on real PostgreSQL.
--
-- @replaces-md5: public.trg_lock_tournament_start_time_during_launch()=f70cee1070c7d6cf739c1546dc8ed43b
-- @replaces-md5: public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text)=a5f46606b554227fc228990cf86e45ef
-- @live-proof: md5(pg_get_functiondef('public.trg_lock_tournament_start_time_during_launch()'::regprocedure)) = 'eacdd30749e64caa281ab0a95f952366' AND to_regprocedure('public.fn_ca_moved_event_name(uuid,text,text,timestamptz,uuid,text,uuid)') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.trg_lock_tournament_start_time_during_launch()'::regprocedure)) <> 'f70cee1070c7d6cf739c1546dc8ed43b' THEN
    RAISE EXCEPTION 'public.trg_lock_tournament_start_time_during_launch is not the pinned text';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text)'::regprocedure)) <> 'a5f46606b554227fc228990cf86e45ef' THEN
    RAISE EXCEPTION 'public.fn_ca_same_name_event_name is not the pinned text';
  END IF;
END $pre$;

CREATE FUNCTION public.fn_ca_moved_event_name(p_club_id uuid, p_tournament_type text, p_status text, p_start_time timestamp with time zone, p_schedule_id uuid, p_name text, p_event_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_held text;
  v_n integer := 2;
  v_base text := p_name;
BEGIN
  -- Only the rows the occurrence index covers can collide.
  IF p_name IS NULL OR p_club_id IS NULL OR p_start_time IS NULL
     OR p_tournament_type NOT IN ('MTT', 'XMTT')
     OR p_status NOT IN ('ANNOUNCED', 'REGISTERING') THEN
    RETURN p_name;
  END IF;

  -- This schedule already has this occurrence under a number: hand back that
  -- name, so the index refuses the second copy.
  IF p_schedule_id IS NOT NULL THEN
    SELECT o.name INTO v_held
      FROM public.tournaments o
     WHERE o.club_id = p_club_id AND o.tournament_type = p_tournament_type
       AND o.start_time = p_start_time
       AND o.status IN ('ANNOUNCED', 'REGISTERING')
       AND o.schedule_id = p_schedule_id
       AND o.id IS DISTINCT FROM p_event_id
       AND (o.name = p_name
            OR (left(o.name, length(p_name) + 2) = p_name || ' #'
                AND substr(o.name, length(p_name) + 3) ~ '^[0-9]+$'))
     LIMIT 1;
    IF v_held IS NOT NULL THEN
      RETURN v_held;
    END IF;
  ELSIF auth.uid() IS NULL THEN
    -- A server job with no schedule: the index stays its only guard.
    RETURN p_name;
  END IF;

  SELECT o.name INTO v_held
    FROM public.tournaments o
   WHERE o.club_id = p_club_id AND o.tournament_type = p_tournament_type
     AND o.start_time = p_start_time
     AND o.status IN ('ANNOUNCED', 'REGISTERING')
     AND o.name = p_name
     AND o.id IS DISTINCT FROM p_event_id
     AND (auth.uid() IS NOT NULL
          OR o.schedule_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM smarter_private.tournament_create_receipts r
                      WHERE r.tournament_id = o.id));
  IF v_held IS NULL THEN
    RETURN p_name;
  END IF;

  -- A name that already carries a number takes the next one, not a second one.
  IF p_name ~ '^.+ #[0-9]+$' THEN
    v_base := regexp_replace(p_name, ' #[0-9]+$', '');
  END IF;
  WHILE EXISTS (
    SELECT 1 FROM public.tournaments o
     WHERE o.club_id = p_club_id AND o.tournament_type = p_tournament_type
       AND o.start_time = p_start_time
       AND o.status IN ('ANNOUNCED', 'REGISTERING')
       AND o.id IS DISTINCT FROM p_event_id
       AND o.name = v_base || ' #' || v_n::text
  ) LOOP
    v_n := v_n + 1;
  END LOOP;
  RETURN v_base || ' #' || v_n::text;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_moved_event_name(uuid,text,text,timestamptz,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_moved_event_name(uuid,text,text,timestamptz,uuid,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_same_name_event_name(p_club_id uuid, p_tournament_type text, p_status text, p_start_time timestamp with time zone, p_schedule_id uuid, p_name text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- One rule, one body: a new event has no row of its own to step over.
  SELECT public.fn_ca_moved_event_name(
    p_club_id, p_tournament_type, p_status, p_start_time, p_schedule_id, p_name, NULL::uuid);
$function$;

CREATE OR REPLACE FUNCTION public.trg_lock_tournament_start_time_during_launch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_target_id uuid;
  v_target_start timestamptz;
BEGIN
  IF NEW.start_time IS DISTINCT FROM OLD.start_time THEN
    IF EXISTS (
      SELECT 1
        FROM public.tournament_launch_receipts r
       WHERE r.tournament_id = OLD.id
         AND r.completed_at IS NULL
    ) THEN
      RAISE EXCEPTION
        'TOURNAMENT_LAUNCH_START_TIME_LOCKED: an incomplete launch receipt owns the advertised start'
        USING ERRCODE = '55000';
    END IF;

    IF upper(COALESCE(NEW.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'SCHEDULED') THEN
      v_target_id := COALESCE(NEW.satellite_target_id, NEW.satellite_target);
      IF v_target_id IS NOT NULL THEN
        SELECT t.start_time INTO v_target_start
          FROM public.tournaments t
         WHERE t.id = v_target_id;
        IF NEW.start_time IS NULL OR NOT isfinite(NEW.start_time)
           OR v_target_start IS NULL OR NOT isfinite(v_target_start)
           OR NEW.start_time >= v_target_start THEN
          RAISE EXCEPTION 'SATELLITE_NEW_TARGET_SCHEDULE_UNAVAILABLE'
            USING ERRCODE = '22023';
        END IF;
      END IF;

      IF EXISTS (
        SELECT 1
          FROM public.tournaments s
         WHERE COALESCE(s.satellite_target_id, s.satellite_target) = NEW.id
           AND s.id <> NEW.id
           AND upper(COALESCE(s.status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED')
           AND (NEW.start_time IS NULL OR NOT isfinite(NEW.start_time)
                OR (s.start_time IS NOT NULL AND NEW.start_time <= s.start_time))
      ) THEN
        RAISE EXCEPTION 'SATELLITE_LIVE_TARGET_SCHEDULE_CONFLICT'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;
  -- A MOVED OR RENAMED EVENT IS NUMBERED LIKE A NEW ONE (2026-12-31). A
  -- satellite keeps the name its own rule gives it.
  IF (NEW.start_time IS DISTINCT FROM OLD.start_time OR NEW.name IS DISTINCT FROM OLD.name)
     AND NEW.satellite_target_id IS NULL AND NEW.satellite_target IS NULL THEN
    NEW.name := public.fn_ca_moved_event_name(
      NEW.club_id, NEW.tournament_type, NEW.status, NEW.start_time,
      NEW.schedule_id, NEW.name, NEW.id);
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.trg_lock_tournament_start_time_during_launch() FROM PUBLIC, anon, authenticated;

-- Read only: an event already on the board, asked about itself (its own name
-- back) and about another schedule's event at its minute (numbered).
-- @probe-for: public.fn_ca_moved_event_name
DO $probe$
DECLARE
  v record;
  v_other constant uuid := gen_random_uuid();
BEGIN
  FOR v IN
    SELECT t.id, t.club_id, t.tournament_type, t.status, t.start_time, t.schedule_id, t.name
      FROM public.tournaments t
     WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.tournament_type IN ('MTT', 'XMTT')
       AND t.schedule_id IS NOT NULL AND t.name !~ ' #[0-9]+$'
     ORDER BY t.start_time, t.id
     LIMIT 1
  LOOP
    IF public.fn_ca_moved_event_name(v.club_id, v.tournament_type, v.status, v.start_time,
         v.schedule_id, v.name, v.id) IS DISTINCT FROM v.name THEN
      RAISE EXCEPTION 'an event collided with itself';
    END IF;
    IF public.fn_ca_moved_event_name(v.club_id, v.tournament_type, v.status, v.start_time,
         v_other, v.name, v_other) NOT LIKE '% #%' THEN
      RAISE EXCEPTION 'another schedule''s event was not numbered';
    END IF;
  END LOOP;
  IF public.fn_ca_moved_event_name(v_other, 'MTT', 'REGISTERING', now(), v_other, 'Probe', v_other)
     IS DISTINCT FROM 'Probe' THEN
    RAISE EXCEPTION 'a name nobody holds was changed';
  END IF;
  -- The start_time trigger body, on a row it changes nothing in.
  UPDATE public.tournaments SET start_time = start_time
   WHERE id = (SELECT t.id FROM public.tournaments t
                WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.tournament_type = 'MTT'
                  AND t.start_time > now() + interval '1 hour'
                ORDER BY t.start_time DESC, t.id LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.trg_lock_tournament_start_time_during_launch()'::regprocedure)) <> 'eacdd30749e64caa281ab0a95f952366' THEN
    RAISE EXCEPTION 'public.trg_lock_tournament_start_time_during_launch was not installed as reviewed';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text)'::regprocedure)) <> '2bbfbd425408f348ba2a5e94e5b43f6d' THEN
    RAISE EXCEPTION 'public.fn_ca_same_name_event_name was not installed as reviewed';
  END IF;
  IF has_function_privilege('authenticated', 'public.fn_ca_moved_event_name(uuid,text,text,timestamptz,uuid,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_ca_moved_event_name(uuid,text,text,timestamptz,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_ca_same_name_event_name grants are wrong';
  END IF;
END $post$;

COMMIT;
