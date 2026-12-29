-- Commander stores multiple weekdays. The previous generator treated that
-- whole string as one weekday, slid biweekly dates forward every week and
-- re-created cancelled games. Keep the existing job, owner and grants.
-- @replaces-md5: public.fn_generate_recurring_home_games()=b547743ef526254b6a6c9ac594108278
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_generate_recurring_home_games()'::regprocedure)) = 'fbaf51b67bf1c5bf3316af92417a3e5d' AND (SELECT position('home_calendar_v1' in prosrc)>0 AND NOT prosecdef AND NOT has_function_privilege('anon',oid,'EXECUTE') AND NOT has_function_privilege('authenticated',oid,'EXECUTE') AND has_function_privilege('service_role',oid,'EXECUTE') FROM pg_proc WHERE oid='public.fn_generate_recurring_home_games()'::regprocedure)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.fn_generate_recurring_home_games()'::regprocedure))
     IS DISTINCT FROM 'b547743ef526254b6a6c9ac594108278' THEN
    RAISE EXCEPTION 'Home Games recurring generator changed before install';
  END IF;
END $pin$;

CREATE OR REPLACE FUNCTION public.fn_generate_recurring_home_games()
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $calendar$
DECLARE
  g record;
  calendar jsonb;
  weekdays text[];
  local_day date;
  candidate date;
  anchor_day date;
  wall_time timestamp;
  game_id uuid;
  generated integer := 0;
  skipped integer := 0;
  failed integer := 0;
BEGIN
  -- Serialize cooperating runs. The existing unique active group/date index
  -- arbitrates a simultaneous manual creation.
  PERFORM pg_advisory_xact_lock(hashtextextended('public.fn_generate_recurring_home_games',0));
  FOR g IN SELECT h.* FROM public.commander_home_groups h
    WHERE h.is_active AND h.auto_generate_games
      AND h.frequency IN ('weekly','biweekly','monthly')
      AND h.typical_time IS NOT NULL AND h.typical_day IS NOT NULL
      AND h.last_activity_at > now() - interval '60 days'
    ORDER BY h.id FOR UPDATE OF h
  LOOP
    BEGIN
      local_day := (now() AT TIME ZONE g.timezone)::date;
      calendar := coalesce(g.settings->'home_calendar_v1','{}'::jsonb);
      weekdays := regexp_split_to_array(lower(btrim(g.typical_day)), '[[:space:]]*,[[:space:]]*');
      IF local_day IS NULL OR g.owner_id IS NULL OR g.typical_time >= time '24:00'
        OR jsonb_typeof(calendar) <> 'object'
        OR jsonb_typeof(coalesce(calendar->'skip','[]'::jsonb)) <> 'array'
        OR NOT weekdays <@ ARRAY['sunday','monday','tuesday','wednesday','thursday','friday','saturday',
            'sun','mon','tue','tues','wed','thu','thur','thurs','fri','sat']
        OR NOT EXISTS (SELECT 1 FROM public.commander_home_members m WHERE m.group_id=g.id
          AND m.user_id=g.owner_id AND m.status='approved' AND m.banned_at IS NULL)
      THEN
        skipped := skipped+1;
        CONTINUE;
      END IF;
      anchor_day := coalesce((calendar->>'anchor')::date,(g.created_at AT TIME ZONE g.timezone)::date);
      IF anchor_day IS NULL THEN RAISE EXCEPTION 'Missing Calendar Anchor'; END IF;
    EXCEPTION WHEN OTHERS THEN
      failed := failed+1;
      RAISE WARNING 'Invalid Home Games calendar for group %, SQLSTATE %',g.id,SQLSTATE;
      CONTINUE;
    END;

    FOR offset_days IN 1..(7*least(12,greatest(1,coalesce(g.auto_generate_weeks_ahead,4)))) LOOP
      candidate := local_day + offset_days;
      IF candidate < anchor_day OR NOT EXISTS (
        SELECT 1 FROM unnest(weekdays) AS w(day_name)
        WHERE left(w.day_name,3) = (ARRAY['sun','mon','tue','wed','thu','fri','sat'])[extract(dow FROM candidate)::int+1]
      ) THEN CONTINUE; END IF;
      -- Every other Monday-based week, or the same ordinal weekday each
      -- calendar month. A missing fifth weekday is never rolled forward.
      IF g.frequency='biweekly' AND
        (date_trunc('week',candidate::timestamp)::date-date_trunc('week',anchor_day::timestamp)::date)%14<>0
        THEN CONTINUE; END IF;
      IF g.frequency='monthly' AND (extract(day FROM candidate)::int-1)/7<>(extract(day FROM anchor_day)::int-1)/7
        THEN CONTINUE; END IF;
      wall_time := candidate + g.typical_time;
      IF (calendar->'skip') ? to_char(candidate,'YYYY-MM-DD')
         OR ((wall_time AT TIME ZONE g.timezone) AT TIME ZONE g.timezone) <> wall_time
         OR EXISTS (SELECT 1 FROM public.commander_home_games e WHERE e.group_id=g.id AND e.scheduled_date=candidate)
      THEN
        skipped := skipped+1;
        CONTINUE;
      END IF;
      BEGIN
        INSERT INTO public.commander_home_games
          (group_id,host_id,title,game_type,stakes,format,buyin_min,buyin_max,
           scheduled_date,start_time,timezone,max_players,min_players,status,address_visible_to)
        VALUES (g.id,g.owner_id,'Home Game - '||to_char(candidate,'Mon DD'),
          coalesce(nullif(btrim(g.default_game_type),''),'nlhe'),g.default_stakes,'cash',
          g.typical_buyin_min,g.typical_buyin_max,candidate,g.typical_time,g.timezone,
          coalesce(g.max_players,9),least(4,coalesce(g.max_players,9)),'scheduled','host')
        ON CONFLICT (group_id,scheduled_date) WHERE status IS DISTINCT FROM 'cancelled' DO NOTHING
        RETURNING id INTO game_id;
        IF game_id IS NULL THEN skipped:=skipped+1; CONTINUE; END IF;
        INSERT INTO public.commander_home_audit_log(group_id,actor_id,target_type,target_id,action,metadata)
        VALUES(g.id,NULL,'game',game_id,'auto_generated',
          jsonb_build_object('source','recurring_cron','scheduled_date',candidate,'week',1+(offset_days-1)/7));
        generated := generated+1;
      EXCEPTION WHEN OTHERS THEN
        -- The insert and audit roll back together. One invalid room cannot
        -- starve every other room or leak its free text to the job log.
        failed := failed+1;
        RAISE WARNING 'Home Games generation failed for group %, SQLSTATE %',g.id,SQLSTATE;
        EXIT;
      END;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('success',failed=0,'generated',generated,'skipped',skipped,'failed',failed,'run_at',now());
END;
$calendar$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_generate_recurring_home_games()'::regprocedure))
     IS DISTINCT FROM 'fbaf51b67bf1c5bf3316af92417a3e5d' THEN
    RAISE EXCEPTION 'Unexpected installed Home Games calendar definition';
  END IF;
END $post$;

-- @probe-for: public.fn_generate_recurring_home_games
DO $probe$
DECLARE result jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.commander_home_groups WHERE auto_generate_games AND is_active) THEN
    RAISE EXCEPTION 'Recheck live calendar enrollment before probing';
  END IF;
  SELECT public.fn_generate_recurring_home_games() INTO result;
  IF result->>'success' IS DISTINCT FROM 'true' OR result->>'generated' IS DISTINCT FROM '0' THEN
    RAISE EXCEPTION 'Unexpected idle recurring calendar result';
  END IF;
END $probe$;
COMMIT;
