-- 20261231111208_visits_to_missions_report_and_the_digest_line.sql
-- On December 30 World Hub visits held at 105 while only 24 players were paid a check-in,
-- and nothing said so. The daily email now compares each day's club members who came with
-- those who checked in, and names a sharp fall. Staff get the same figures by day, from
-- visit to finished missions, and a list of groups who claim from one device to look at.
-- Test accounts are left out of all of it. The list blocks nobody and changes no reward.
-- @replaces-md5: public.fn_sp_digest_attention(date,jsonb)=0ab3066ca99e982ca165276bccb46921
-- @live-proof: has_function_privilege('authenticated','public.sp_reward_report_v1(text,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.sp_reward_report_v1(text,jsonb)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = '2988ba4a8c7b78b76111d3fd45138dd5'
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_sp_digest_reward_claims(date)','EXECUTE') AND position('fn_sp_digest_reward_claims' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure))>0
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $guard$
BEGIN
 IF md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) IS DISTINCT FROM '0ab3066ca99e982ca165276bccb46921' THEN
  RAISE EXCEPTION 'Review the current daily email rules before adding the reward check'; END IF;
END $guard$;

CREATE TABLE smarter_private.reward_device_reviews(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, group_key text NOT NULL, members uuid[] NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('fine','watch')), note text NOT NULL CHECK(length(note) BETWEEN 3 AND 300),
 reviewer uuid NOT NULL, reviewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reward_device_reviews_group ON smarter_private.reward_device_reviews(group_key,reviewed_at DESC);
ALTER TABLE smarter_private.reward_device_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_device_reviews FROM PUBLIC,anon,authenticated,service_role;

-- A real member of the programme: certification, fixture and probe accounts are not.
CREATE FUNCTION smarter_private.reward_is_counted(u uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT smarter_private.daily_v1_uses_program(u,(now() AT TIME ZONE 'America/Chicago')::date)
  AND NOT EXISTS(SELECT FROM auth.users a WHERE a.id=u AND lower(a.email) ~ '(@probe\.smarter\.poker|@example\.(com|org|net)|\.(test|invalid|example))$');
$fn$;
-- One row per reward date. Members are active club members, the only people a claim pays.
CREATE FUNCTION smarter_private.reward_funnel(first_day date,last_day date)
RETURNS TABLE(day date,visited integer,members integer,opened integer,claimed integer,missions integer)
LANGUAGE sql STABLE SET search_path='' AS $fn$
 WITH seen AS (
  SELECT j.user_id,j.reward_date,bool_or(j.lane='missions') AS missions,false AS opened FROM smarter_private.daily_v1_days j
   WHERE j.reward_date BETWEEN first_day AND last_day GROUP BY j.user_id,j.reward_date
  UNION ALL SELECT o.user_id,o.reward_date,false,true FROM smarter_private.reward_opens o WHERE o.reward_date BETWEEN first_day AND last_day
 ), counted AS MATERIALIZED (
  SELECT p.user_id,EXISTS(SELECT FROM public.club_members m WHERE m.user_id=p.user_id AND coalesce(m.is_active,true)
    AND coalesce(m.status,'active')='active' AND m.departed_at IS NULL) AS member
  FROM (SELECT DISTINCT user_id FROM seen) p WHERE smarter_private.reward_is_counted(p.user_id)
 ), people AS (
  SELECT s.reward_date,s.user_id,c.member,bool_or(s.opened) AS opened,bool_or(s.missions) AS missions,
   smarter_private.daily_v1_checked_in(s.user_id,s.reward_date) AS claimed
  FROM seen s JOIN counted c ON c.user_id=s.user_id GROUP BY s.reward_date,s.user_id,c.member
 )
 SELECT g::date,count(p.user_id)::int,(count(*) FILTER(WHERE p.member))::int,(count(*) FILTER(WHERE p.member AND p.opened))::int,
  (count(*) FILTER(WHERE p.member AND p.claimed))::int,(count(*) FILTER(WHERE p.member AND p.missions))::int
 FROM generate_series(first_day,last_day,interval '1 day') g LEFT JOIN people p ON p.reward_date=g::date GROUP BY g ORDER BY g;
$fn$;
-- A fall is a day whose share of members checking in is under 60% of the middle day of the seven before it.
CREATE FUNCTION public.fn_sp_digest_reward_claims(p_day date) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH days AS (SELECT f.*,f.claimed::numeric/nullif(f.members,0) AS share FROM smarter_private.reward_funnel(p_day-7,p_day) f),
 usual AS (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY share)::numeric AS share,count(*) AS n FROM days WHERE day<p_day AND members>=20)
 SELECT coalesce(jsonb_agg(jsonb_build_object('rule','reward_claims_dropped','severity','warning','dispatch',false,
  'title',format('Daily check-ins fell: %s of %s club members who came were paid (%s%%, usually %s%%)',t.claimed,t.members,round(100*t.share),round(100*u.share)),
  'detail',jsonb_build_object('day',t.day,'members',t.members,'opened',t.opened,'claimed',t.claimed,'usual_share',round(u.share,3)))),'[]')
 FROM days t CROSS JOIN usual u WHERE t.day=p_day AND t.members>=20 AND u.n>=3 AND t.share<0.6*u.share;
$fn$;
DO $patch$
DECLARE def text:=pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
 anchor constant text:=E'  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.\n';
BEGIN
 IF (length(def)-length(replace(def,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'The place to add the reward check is not there once'; END IF;
 -- The rule for stuck horses is kept as it stands.
 IF position('max_degraded_run' in def)=0 THEN RAISE EXCEPTION 'The daily email lost its stuck horse rule'; END IF;
 EXECUTE replace(def,anchor,$new$  -- Daily check-ins against the club members who came (REWARD_CLAIMS_20261231).
  BEGIN
    a := a || public.fn_sp_digest_reward_claims(p_day);
  EXCEPTION WHEN OTHERS THEN
    a := a || jsonb_build_object('rule','reward_claims_unknown','severity','warning','dispatch',false,
      'title','Daily check-ins could not be compared with visits', 'detail', jsonb_build_object('sqlstate', SQLSTATE));
  END;

$new$||anchor);
END $patch$;
INSERT INTO smarter_private.reliability_alert_classes
 (priority,source_pattern,alertname_pattern,severity_pattern,incident_class,default_severity,escalate_immediately,is_incident,note)
SELECT 150,'%',v.name,'%','product_health','warning',false,true,'fn_sp_digest_attention: daily check-ins against visits'
 FROM (VALUES ('DailyDigest.reward_claims_dropped'),('DailyDigest.reward_claims_unknown')) v(name)
 WHERE NOT EXISTS(SELECT FROM smarter_private.reliability_alert_classes c WHERE c.source_pattern='%' AND c.alertname_pattern=v.name AND c.severity_pattern='%');

-- Accounts that claimed on the same dates from the same device, twice or more in 30 dates. A device a
-- protected account has used, an exempt player and a shared network never make a group.
CREATE FUNCTION smarter_private.reward_device_groups(d date) RETURNS TABLE(group_key text,members uuid[],dates integer,last_date date)
LANGUAGE sql STABLE SET search_path='' AS $fn$
 WITH claims AS MATERIALIZED (
  SELECT j.user_id,j.reward_date FROM smarter_private.daily_v1_days j WHERE j.lane='arena' AND j.reward_date BETWEEN d-29 AND d
 ), people AS MATERIALIZED (
  SELECT p.user_id FROM (SELECT DISTINCT user_id FROM claims) p WHERE smarter_private.reward_is_counted(p.user_id)
   AND NOT public.fn_anti_cheat_never_flag(p.user_id)
   AND NOT EXISTS(SELECT FROM public.anti_cheat_exemptions x WHERE x.player_id=p.user_id AND x.flag_type='multi_account')
 ), pairs AS MATERIALIZED (
  SELECT DISTINCT s.device_id,s.user_id FROM people p JOIN public.anti_cheat_device_sightings s ON s.user_id=p.user_id
   WHERE s.last_seen>=(d-29)::timestamp AT TIME ZONE 'America/Chicago'
 ), devices AS (
  SELECT device_id FROM pairs GROUP BY device_id HAVING count(*)>1
 ), clean AS (
  SELECT v.device_id FROM devices v WHERE NOT EXISTS(SELECT FROM public.anti_cheat_device_sightings s
   WHERE s.device_id=v.device_id AND public.fn_anti_cheat_never_flag(s.user_id))
 ), days AS (
  SELECT q.device_id,c.reward_date,array_agg(c.user_id) AS who FROM clean JOIN pairs q USING(device_id) JOIN claims c ON c.user_id=q.user_id
   GROUP BY q.device_id,c.reward_date HAVING count(*)>1
 )
 SELECT md5(y.device_id),(SELECT array_agg(DISTINCT m ORDER BY m) FROM days z CROSS JOIN LATERAL unnest(z.who) m WHERE z.device_id=y.device_id),
  count(*)::int,max(y.reward_date) FROM days y GROUP BY y.device_id HAVING count(*)>1;
$fn$;

CREATE FUNCTION public.sp_reward_report_v1(p_action text DEFAULT 'status',p_input jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE u uuid:=auth.uid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date; g record;
BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='28000'; END IF;
 IF public.fn_is_platform_admin() IS NOT TRUE OR public.fn_caller_session_is_live() IS NOT TRUE THEN
  RAISE EXCEPTION 'Platform staff required' USING ERRCODE='42501'; END IF;
 IF p_action='review' THEN
  SELECT * INTO g FROM smarter_private.reward_device_groups(d) x WHERE x.group_key=p_input->>'group';
  IF NOT FOUND THEN RETURN jsonb_build_object('error','group_changed'); END IF;
  INSERT INTO smarter_private.reward_device_reviews(group_key,members,outcome,note,reviewer)
   VALUES(g.group_key,g.members,p_input->>'outcome',btrim(p_input->>'note'),u);
 ELSIF p_action IS DISTINCT FROM 'status' THEN RAISE EXCEPTION 'Unknown action' USING ERRCODE='22023'; END IF;
 RETURN jsonb_build_object('today',d,
  'funnel',(SELECT jsonb_agg(to_jsonb(f) ORDER BY f.day DESC) FROM smarter_private.reward_funnel(d-13,d) f),
  'groups',(SELECT coalesce(jsonb_agg(jsonb_build_object('group',x.group_key,'dates',x.dates,'last',x.last_date,
     'names',(SELECT jsonb_agg(coalesce(p.username,'Unnamed') ORDER BY p.username) FROM public.profiles p WHERE p.id=ANY(x.members)),
     'review',CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('outcome',r.outcome,'note',r.note,'at',r.reviewed_at,'current',r.members=x.members) END)
     ORDER BY (r.members IS NOT DISTINCT FROM x.members),x.dates DESC,x.group_key),'[]')
   FROM smarter_private.reward_device_groups(d) x LEFT JOIN LATERAL (SELECT * FROM smarter_private.reward_device_reviews v
    WHERE v.group_key=x.group_key ORDER BY v.id DESC LIMIT 1) r ON true));
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_is_counted(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_funnel(date,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_device_groups(date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.fn_sp_digest_reward_claims(date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.sp_reward_report_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_reward_claims(date) TO service_role;
GRANT EXECUTE ON FUNCTION public.sp_reward_report_v1(text,jsonb) TO authenticated;

-- @probe-for: public.sp_reward_report_v1
-- @probe-for: public.fn_sp_digest_reward_claims
-- @probe-for: public.fn_sp_digest_attention
-- @probe-for: smarter_private.reward_funnel
-- @probe-for: smarter_private.reward_device_groups
-- @probe-for: smarter_private.reward_is_counted
DO $probe$
DECLARE nobody uuid:=gen_random_uuid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date; res jsonb;
BEGIN
 IF (SELECT count(*) FROM smarter_private.reward_funnel(d-7,d))<>8 OR smarter_private.reward_is_counted(nobody) THEN
  RAISE EXCEPTION 'The reward figures must hold one row a day and no unknown account'; END IF;
 IF public.fn_sp_digest_reward_claims('2020-01-06') IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'A day with nobody has no fall'; END IF;
 PERFORM * FROM smarter_private.reward_device_groups(d);
 res:=public.fn_sp_digest_attention('2020-01-06'::date,'{}'::jsonb);
 IF jsonb_typeof(res) IS DISTINCT FROM 'array' OR res::text LIKE '%reward_claims%' THEN RAISE EXCEPTION 'The daily email rules changed'; END IF;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',nobody)::text,true),
  set_config('request.jwt.claim.sub',nobody::text,true);
 BEGIN
  PERFORM public.sp_reward_report_v1();
  RAISE EXCEPTION 'A player opened the reward report';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
