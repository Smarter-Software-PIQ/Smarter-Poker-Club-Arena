-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.tournament_schedules'::regclass AND tgname='guard_mtt_week_activation' AND tgfoid='smarter_private.guard_mtt_week_activation()'::regprocedure AND tgenabled='O') AND NOT has_function_privilege('authenticated','smarter_private.guard_mtt_week_activation()','EXECUTE')
-- @live-proof: has_function_privilege('authenticated','public.copy_mtt_week(uuid,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.copy_mtt_week(uuid,uuid,jsonb)','EXECUTE')
-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.mtt_week_copies'::regclass) AND NOT has_table_privilege('authenticated','smarter_private.mtt_week_copies','SELECT') AND NOT has_function_privilege('authenticated','smarter_private.mtt_week_eligible(jsonb)','EXECUTE')
-- A copy is an inactive rule, never a booking. Use the same keyed schedule
-- authority for every row and unwind the batch on a single refusal.
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';
CREATE TABLE smarter_private.mtt_week_copies(
 schedule_id uuid PRIMARY KEY, source_id uuid NOT NULL, club_id uuid NOT NULL, union_id uuid,
 copied_by uuid NOT NULL, copied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 copied_version text NOT NULL, activated_by uuid, activated_at timestamptz,
 previous_times text[], active_times text[]
);
ALTER TABLE smarter_private.mtt_week_copies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mtt_week_copies FROM PUBLIC,anon,authenticated,service_role;

-- A paused copy still carries its source's start times. The compact
-- management toggle and legacy editors call the normal upsert directly.
-- Only copy_mtt_week can record its first reviewed activation. Later
-- pause/resume and unrelated schedules keep their original authority.
CREATE FUNCTION smarter_private.guard_mtt_week_activation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS (SELECT FROM smarter_private.mtt_week_copies c
             WHERE c.schedule_id=OLD.id AND c.activated_at IS NULL) THEN
    RAISE EXCEPTION 'mtt_week_review_required' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.guard_mtt_week_activation() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_mtt_week_activation AFTER UPDATE ON public.tournament_schedules
 FOR EACH ROW WHEN (OLD.active IS NOT TRUE AND NEW.active IS TRUE)
 EXECUTE FUNCTION smarter_private.guard_mtt_week_activation();

CREATE FUNCTION smarter_private.mtt_week_eligible(cfg jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $fn$
 SELECT smarter_private.mtt_schedule_artwork_allowed(cfg)
   AND NOT (cfg ?| ARRAY['mttEntryHash','previousStartTimes','startTimesEffectiveFrom'])
   AND COALESCE(cfg->>'isPrivate','false')='false'
   AND COALESCE(cfg->>'is_private','false')='false'
   AND lower(COALESCE(cfg->>'type','mtt'))<>'satellite'
   AND COALESCE(cfg->>'satelliteTargetId',cfg->>'satelliteTarget',cfg->>'satellite_target_id',cfg->>'satellite_target') IS NULL
   AND lower(COALESCE(cfg->>'recurrenceCadence','weekly')) IN ('weekly','daily')
$fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_week_eligible(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.copy_mtt_week(p_club uuid,p_union uuid,p_review jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
 actor uuid:=auth.uid();
 prefix text:=btrim(p_review->>'prefix');
 item jsonb;
 source_row public.tournament_schedules%ROWTYPE;
 destination text;
 request_key uuid;
 copy_id uuid;
 saved jsonb;
 payload jsonb;
 copied uuid[]:='{}';
 rules jsonb;
 activated uuid;
 reviewed_times text[];
 source_label text;
 prior_version text;
BEGIN
 IF actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501';
 END IF;
 IF p_club IS NULL OR public.fn_can_manage_tournament_schedule(p_union,p_club,actor) IS NOT TRUE
    OR (p_union IS NOT NULL AND NOT CASE WHEN p_union=p_club THEN
      EXISTS(SELECT FROM public.clubs c WHERE c.id=p_club AND c.union_id=p_union AND c.is_union IS TRUE)
    ELSE EXISTS(SELECT FROM public.union_clubs m WHERE m.club_id=p_club AND m.union_id=p_union) END)
 THEN RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501'; END IF;
 IF p_review->>'action'='activate' THEN
   IF p_review->'confirmed' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(p_review->'times') IS DISTINCT FROM 'array' THEN
     RAISE EXCEPTION 'activation_review_required' USING ERRCODE='22023';
   END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('mtt-week:'||p_club::text,0));
   SELECT s.* INTO source_row FROM public.tournament_schedules s
     JOIN smarter_private.mtt_week_copies c ON c.schedule_id=s.id AND c.club_id=s.club_id
       AND c.union_id IS NOT DISTINCT FROM s.union_id AND c.activated_at IS NULL
     WHERE s.id=(p_review->>'id')::uuid AND NOT s.active AND s.club_id=p_club AND s.union_id IS NOT DISTINCT FROM p_union
       AND s.interval_minutes IS NULL AND smarter_private.mtt_week_eligible(s.config)
     FOR UPDATE OF s,c;
   IF NOT FOUND THEN RAISE EXCEPTION 'schedule_changed' USING ERRCODE='55000'; END IF;
   prior_version:=encode(sha256(convert_to(to_jsonb(source_row)::text,'UTF8')),'hex');
   IF p_review->>'version' IS DISTINCT FROM prior_version THEN RAISE EXCEPTION 'schedule_changed' USING ERRCODE='55000'; END IF;
   SELECT ARRAY(SELECT jsonb_array_elements_text(p_review->'times')) INTO reviewed_times;
   IF cardinality(reviewed_times) IS DISTINCT FROM cardinality(source_row.start_times_utc)
      OR cardinality(reviewed_times)=0 OR EXISTS(SELECT FROM unnest(reviewed_times) t
        WHERE t IS NULL OR t !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
      OR (SELECT count(DISTINCT t) FROM unnest(reviewed_times) t)<>cardinality(reviewed_times)
   THEN RAISE EXCEPTION 'invalid_start_times' USING ERRCODE='22023'; END IF;
   -- Check same-scope weekly starts on both calendars, including daylight
   -- saving changes and midnight weekday shifts over the next full year.
   IF EXISTS (
     WITH starts AS MATERIALIZED (
       SELECT ((current_date+d)+tm::time) AT TIME ZONE COALESCE(source_row.time_zone,'UTC') AS at_utc
       FROM generate_series(-1,400) d CROSS JOIN unnest(reviewed_times) tm
       WHERE extract(dow FROM current_date+d)::int=ANY(source_row.days_of_week)
     )
     SELECT FROM starts x JOIN public.tournament_schedules s ON s.club_id=p_club
       AND s.union_id IS NOT DISTINCT FROM p_union AND s.active
     WHERE extract(dow FROM x.at_utc AT TIME ZONE COALESCE(s.time_zone,'UTC'))::int=ANY(s.days_of_week)
       AND to_char(x.at_utc AT TIME ZONE COALESCE(s.time_zone,'UTC'),'HH24:MI')=ANY(s.start_times_utc)
     UNION ALL
     SELECT FROM starts x JOIN public.tournaments t ON t.club_id=p_club AND t.union_id IS NOT DISTINCT FROM p_union
       AND t.start_time=x.at_utc AND upper(t.status::text) IN ('SCHEDULED','REGISTERING','ANNOUNCED','UPCOMING')
   ) THEN RAISE EXCEPTION 'schedule_start_conflict' USING ERRCODE='23505'; END IF;
   -- Both rows remain locked. The receipt and activation commit together
   -- only if the ordinary upsert and the exact stored-state check succeed.
   activated:=source_row.id;
   UPDATE smarter_private.mtt_week_copies SET activated_by=actor,activated_at=clock_timestamp(),
       previous_times=source_row.start_times_utc,active_times=reviewed_times
     WHERE schedule_id=activated AND activated_at IS NULL AND club_id=p_club AND union_id IS NOT DISTINCT FROM p_union;
   IF NOT FOUND THEN RAISE EXCEPTION 'schedule_changed' USING ERRCODE='55000'; END IF;
   saved:=public.fn_upsert_tournament_schedule(jsonb_build_object('id',source_row.id,'active',true,'startTimesUtc',reviewed_times));
   IF saved->'ok' IS DISTINCT FROM 'true'::jsonb OR (saved->>'schedule_id')::uuid IS DISTINCT FROM source_row.id
     OR NOT EXISTS(SELECT FROM public.tournament_schedules s WHERE s.id=source_row.id AND s.active
       AND s.start_times_utc=reviewed_times AND (to_jsonb(s)-'updated_at'-'active'-'start_times_utc')=
        (to_jsonb(source_row)-'updated_at'-'active'-'start_times_utc'))
   THEN RAISE EXCEPTION 'schedule_activation_refused'; END IF;
 ELSIF p_review IS NOT NULL THEN
   IF (p_review ? 'action' AND p_review->>'action' IS DISTINCT FROM 'copy') OR jsonb_typeof(p_review->'sources') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p_review->'sources') NOT BETWEEN 1 AND 100
      OR COALESCE(char_length(prefix),0) NOT BETWEEN 1 AND 14 OR prefix ~ '[[:cntrl:]]'
      OR (SELECT count(DISTINCT (x->>'id')::uuid) FROM jsonb_array_elements(p_review->'sources') x)<>jsonb_array_length(p_review->'sources')
   THEN RAISE EXCEPTION 'invalid_schedule_review' USING ERRCODE='22023'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('mtt-week:'||p_club::text,0));
   FOR item IN SELECT x FROM jsonb_array_elements(p_review->'sources') x ORDER BY x->>'id' LOOP
     SELECT * INTO source_row FROM public.tournament_schedules s WHERE s.id=(item->>'id')::uuid
       AND s.club_id=p_club AND s.union_id IS NOT DISTINCT FROM p_union AND s.active
       AND smarter_private.mtt_week_eligible(s.config) AND s.interval_minutes IS NULL AND cardinality(s.start_times_utc)>0
       FOR NO KEY UPDATE;
     IF NOT FOUND OR item->>'version' IS DISTINCT FROM encode(sha256(convert_to(to_jsonb(source_row)::text,'UTF8')),'hex')
     THEN RAISE EXCEPTION 'schedule_changed' USING ERRCODE='55000'; END IF;
     source_label:=source_row.name;
     IF EXISTS(SELECT FROM public.tournament_schedules s WHERE s.club_id=p_club AND s.union_id IS NOT DISTINCT FROM p_union
        AND s.active AND s.id<>source_row.id AND lower(s.name)=lower(source_row.name)
        AND smarter_private.mtt_week_eligible(s.config) AND s.interval_minutes IS NULL AND cardinality(s.start_times_utc)>0) THEN
       source_label:=source_label||' '||left(md5(source_row.id::text),8);
     END IF;
     IF item->>'copyLabel' IS DISTINCT FROM source_label THEN RAISE EXCEPTION 'schedule_changed' USING ERRCODE='55000'; END IF;
     destination:=prefix||' '||source_label;
     IF char_length(destination)>44 OR EXISTS (SELECT FROM public.tournament_schedules s
       WHERE s.club_id=p_club AND s.union_id IS NOT DISTINCT FROM p_union AND lower(s.name)=lower(destination))
     THEN RAISE EXCEPTION 'schedule_copy_name_conflict' USING ERRCODE='23505'; END IF;
     request_key:=left(encode(sha256(convert_to('mtt-week:'||actor::text||':'||source_row.id::text||':'||lower(prefix),'UTF8')),'hex'),32)::uuid;
     payload:=jsonb_build_object('clubId',p_club,'unionId',p_union,'active',false,
       'name',destination,'description',source_row.description,'daysOfWeek',source_row.days_of_week,
       'startTimesUtc',source_row.start_times_utc,'timeZone',source_row.time_zone,
       'intervalMinutes',source_row.interval_minutes,
       'config',jsonb_set(source_row.config,'{name}',to_jsonb(destination)));
     -- A locked scope inherits its current default when a booking is created.
     -- Do not copy over an older series override or edit the source.
     IF source_row.config ? 'mttArtwork' AND smarter_private.enforce_mtt_branding(p_club,p_union,'inherit',NULL) IS NOT NULL THEN
       payload:=payload #- '{config,mttArtwork}';
     END IF;
     saved:=public.fn_create_tournament_schedule_request(payload,request_key,actor);
     copy_id:=(saved->>'schedule_id')::uuid;
     IF saved->'ok' IS DISTINCT FROM 'true'::jsonb OR (saved->>'request_id')::uuid IS DISTINCT FROM request_key
       OR (saved->>'user_id')::uuid IS DISTINCT FROM actor OR copy_id=ANY(copied)
       OR NOT EXISTS(SELECT FROM public.tournament_schedules s WHERE s.id=copy_id AND s.active IS FALSE
           AND s.config=payload->'config' AND s.name=destination AND s.club_id=p_club AND s.union_id IS NOT DISTINCT FROM p_union
           AND s.days_of_week IS NOT DISTINCT FROM source_row.days_of_week
           AND s.start_times_utc IS NOT DISTINCT FROM source_row.start_times_utc
           AND s.interval_minutes IS NOT DISTINCT FROM source_row.interval_minutes
           AND s.time_zone IS NOT DISTINCT FROM source_row.time_zone)
     THEN RAISE EXCEPTION 'schedule_copy_refused'; END IF;
     INSERT INTO smarter_private.mtt_week_copies(schedule_id,source_id,club_id,union_id,copied_by,copied_version)
       VALUES(copy_id,source_row.id,p_club,p_union,actor,item->>'version');
     copied:=array_append(copied,copy_id);
   END LOOP;
 END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'active',s.active,
     'copyLabel',CASE WHEN s.active AND s.duplicates>1 THEN s.name||' '||left(md5(s.id::text),8) ELSE s.name END,
     'canActivate',NOT s.active AND EXISTS (SELECT FROM smarter_private.mtt_week_copies c WHERE c.schedule_id=s.id
       AND c.club_id=p_club AND c.union_id IS NOT DISTINCT FROM p_union AND c.activated_at IS NULL),
     'days',COALESCE(to_jsonb(s.days_of_week),'[]'),'times',COALESCE(to_jsonb(s.start_times_utc),'[]'),
     'zone',COALESCE(s.time_zone,'UTC'),'interval',s.interval_minutes,
     'type',COALESCE(s.config->>'type','mtt'),'buyIn',s.config->'buyIn','guarantee',s.config->'guaranteedPrize',
     'version',encode(sha256(convert_to((to_jsonb(s)-'duplicates')::text,'UTF8')),'hex')) ORDER BY s.active DESC,s.name,s.id),'[]')
 INTO rules FROM (SELECT r.*,count(*) OVER (PARTITION BY r.active,lower(r.name)) duplicates
   FROM public.tournament_schedules r WHERE r.club_id=p_club AND r.union_id IS NOT DISTINCT FROM p_union
     AND smarter_private.mtt_week_eligible(r.config) AND r.interval_minutes IS NULL AND cardinality(r.start_times_utc)>0) s;
 RETURN jsonb_build_object('rules',rules,'copies',copied,'activated',activated);
END $fn$;
REVOKE ALL ON FUNCTION public.copy_mtt_week(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.copy_mtt_week(uuid,uuid,jsonb) TO authenticated;
-- @probe-for: public.copy_mtt_week
DO $probe$
BEGIN
 BEGIN
   PERFORM public.copy_mtt_week(gen_random_uuid(),NULL,NULL);
   RAISE EXCEPTION 'unauthenticated copy accepted';
 EXCEPTION WHEN insufficient_privilege THEN
   IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF;
 END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
