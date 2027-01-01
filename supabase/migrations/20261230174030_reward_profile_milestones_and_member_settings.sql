-- 20261230174030_reward_profile_milestones_and_member_settings.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: has_function_privilege('authenticated','public.sp_reward_center_v1(uuid,text,jsonb,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.sp_reward_center_v1(uuid,text,jsonb,uuid)','EXECUTE')
-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.reward_showcase'::regclass)
-- Read rewards directly from verified activity. Preferences never mint currency or items.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
CREATE TABLE smarter_private.reward_showcase(
 user_id uuid PRIMARY KEY, prefs jsonb NOT NULL DEFAULT '{}',
 pins text[] NOT NULL DEFAULT '{}', CHECK(cardinality(pins)<=3)
);
ALTER TABLE smarter_private.reward_showcase ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.reward_showcase FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.sp_reward_center_v1(p_member uuid,p_action text DEFAULT 'status',p_input jsonb DEFAULT '{}',p_target uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 u uuid:=auth.uid(); who uuid:=coalesce(p_target,u); k text:=p_input->>'key'; v jsonb:=p_input->'value';
 cfg jsonb; pinned text[]; badges jsonb; stats jsonb; receipts jsonb; best integer; earned integer; xp integer;
 d date:=(now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF u IS NULL OR u IS DISTINCT FROM p_member OR p_action IS NULL OR p_action NOT IN ('status','save','profile','archive')
 OR (who<>u AND p_action<>'profile') OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR octet_length(p_input::text)>512 THEN
  RAISE EXCEPTION 'Invalid reward request' USING ERRCODE='42501';
 END IF;
 IF p_action='save' THEN
  IF k IS NULL OR v IS NULL OR NOT (k IN ('public','compact','quiet','large','intro') AND jsonb_typeof(v)='boolean'
   OR k='hour' AND jsonb_typeof(v)='number' AND v::text ~ '^(-1|[0-9]|1[0-9]|2[0-3])$'
   OR k='pin' AND jsonb_typeof(v)='boolean') THEN RAISE EXCEPTION 'Invalid preference'; END IF;
  INSERT INTO smarter_private.reward_showcase(user_id) VALUES(u) ON CONFLICT DO NOTHING;
  IF k='pin' THEN
   k:=p_input->>'id';
   IF k IS NULL OR (v='true'::jsonb AND NOT EXISTS(
    SELECT FROM public.training_user_achievements a JOIN public.training_achievement_definitions b ON b.id=a.achievement_id
     WHERE a.user_id=u AND a.achievement_id=k AND a.unlocked_at IS NOT NULL)) THEN RAISE EXCEPTION 'Unlock this trophy first'; END IF;
   UPDATE smarter_private.reward_showcase SET pins=CASE WHEN v='false'::jsonb THEN array_remove(pins,k)
    WHEN k=ANY(pins) THEN pins ELSE array_append(pins,k) END WHERE user_id=u;
  ELSE
   UPDATE smarter_private.reward_showcase SET prefs=prefs||jsonb_build_object(k,v) WHERE user_id=u;
  END IF;
 END IF;
 SELECT prefs,pins INTO cfg,pinned FROM smarter_private.reward_showcase WHERE user_id=who;
 IF p_action='profile' AND (coalesce(cfg->>'public','false')<>'true' OR
  EXISTS(SELECT FROM public.user_blocks WHERE (blocker_id=u AND blocked_id=who) OR (blocker_id=who AND blocked_id=u)) OR
  EXISTS(SELECT FROM public.blocked_users WHERE (blocker_id=u AND blocked_id=who) OR (blocker_id=who AND blocked_id=u))) THEN RETURN '{}'; END IF;

 IF p_action='archive' THEN
  IF coalesce(p_input->>'lane','') NOT IN ('all','arena','missions','hub') THEN RAISE EXCEPTION 'Invalid lane'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.date DESC,h.lane),'[]') INTO receipts FROM (
   SELECT reward_date AS date,lane,ordinal,diamonds,funding_reason AS reason,items FROM smarter_private.daily_v1_days
   WHERE user_id=u AND (p_input->>'lane'='all' OR lane=p_input->>'lane')
    AND (lane<>'hub' OR diamonds>0 OR funding_reason IS NOT NULL OR cardinality(items)>0)
   ORDER BY reward_date DESC,lane LIMIT 21 OFFSET greatest(0,(p_input->>'offset')::int)
  ) h;
  RETURN jsonb_build_object('receipts',receipts);
 END IF;
 WITH unlocked AS (
  SELECT DISTINCT b.id,b.name FROM public.training_user_achievements a JOIN public.training_achievement_definitions b ON b.id=a.achievement_id
   WHERE a.user_id=who AND a.unlocked_at IS NOT NULL
 )
 SELECT count(*),coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'pin',coalesce(id=ANY(pinned),false)) ORDER BY name)
 FILTER(WHERE p_action<>'profile' OR id=ANY(pinned)),'[]') INTO earned,badges FROM unlocked;

 WITH history AS (
 SELECT reward_date dt,true checked FROM smarter_private.daily_v1_days WHERE user_id=who AND
 (lane='arena' OR (lane='hub' AND (diamonds>0 OR funding_reason IS NOT NULL OR reward_date<(SELECT effective_on FROM smarter_private.daily_v1_reward_terms WHERE version=4))))
 UNION ALL SELECT missed_on,false FROM smarter_private.daily_v1_forgiven_dates WHERE user_id=who
 ), islands AS (SELECT dt,bool_or(checked) counted,dt-(row_number() OVER(ORDER BY dt))::int grp FROM history GROUP BY dt),
 runs AS (SELECT count(*) FILTER(WHERE counted) n FROM islands GROUP BY grp)
 SELECT coalesce(max(n),0),coalesce(sum(n),0)*10 INTO best,xp FROM runs;
 SELECT jsonb_build_object('diamonds',coalesce(sum(diamonds),0),'month',coalesce(sum(diamonds) FILTER(WHERE reward_date>=date_trunc('month',d::timestamp)::date),0),
 'missions',count(*) FILTER(WHERE lane='missions'),'checkins',xp/10,'best',best,'trophies',earned) INTO stats
 FROM smarter_private.daily_v1_days WHERE user_id=who;
 xp:=xp+earned*50+(stats->>'missions')::integer*20;
 IF p_action='profile' THEN RETURN jsonb_build_object('level',least(100,1+xp/100),'badges',badges); END IF;
 RETURN jsonb_build_object('xp',xp,'level',least(100,1+xp/100),'badges',badges,'stats',stats,'prefs',coalesce(cfg,'{}'));
END;
$fn$;
REVOKE ALL ON FUNCTION public.sp_reward_center_v1(uuid,text,jsonb,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sp_reward_center_v1(uuid,text,jsonb,uuid) TO authenticated,service_role;
-- @probe-for: public.sp_reward_center_v1
DO $probe$
DECLARE u uuid:=gen_random_uuid();
BEGIN
 BEGIN
 PERFORM public.sp_reward_center_v1(gen_random_uuid(),'status','{}',NULL);
 RAISE EXCEPTION 'Owner check missing';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',u)::text,true),
 set_config('request.jwt.claim.sub',u::text,true);
 IF (public.sp_reward_center_v1(u,'status','{}',NULL)->>'xp')::int IS DISTINCT FROM 0 THEN
 RAISE EXCEPTION 'New member XP must start at zero';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe$;
COMMIT;
