-- 20261229135912_manual_arena_check_ins_and_verified_daily_mission_rewards.sql
-- Version 3 is the last automatic Arena check-in contract. Later terms use the manual calendar.
-- @replaces-md5: smarter_private.daily_v1_amount(uuid,text,date,boolean)=c034a8e00fc1726e5e96b40209a89134
-- @replaces-md5: smarter_private.daily_v1_checked_in(uuid,date)=687b4097d87f57a830106435a4dbb69e
-- @replaces-md5: smarter_private.daily_v1_forgives(uuid,date)=f723a4ec5562107fef97cfbf584c72c1
-- @replaces-md5: smarter_private.daily_v1_options(uuid,text,integer)=cd4f7f791d6feb195d438451857a45f5
-- @replaces-md5: smarter_private.daily_v1_protect_streak(uuid,date)=c84ffa10cf952b82d60ba9613ca3cd6c
-- @replaces-md5: smarter_private.daily_v1_protection(uuid,date)=aae459d0e583c1e0bd389054aa0bc95b
-- @replaces-md5: smarter_private.daily_v1_shield_offer(uuid,date)=613daeb4e6267e0b5718217460671728
-- @replaces-md5: smarter_private.daily_v1_status(uuid,text,date)=ee3c0c53ad6e3989c6e900f013fc5098
-- @replaces-md5: smarter_private.daily_v1_streak_day(uuid,date)=7742333b0b7dbbdec700ae93ca82bebf
-- @replaces-md5: public.sp_daily_rewards_v1(text,text,date,text,integer,text)=c31b6a7e71de1bf547a528e573dc122e
-- @live-proof: (SELECT count(*)=30 AND sum(free)=450 AND sum(vip)=900 FROM smarter_private.reward_calendar)
-- @live-proof: NOT has_table_privilege('authenticated','smarter_private.reward_practice','INSERT') AND NOT has_function_privilege('authenticated','smarter_private.reward_step(uuid,date,integer,text,boolean)','EXECUTE')
-- @live-proof: position('reward_calendar_state' in pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure))>0 AND position('reward_step' in pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure))>0
-- Manual claim and calendar cut over together on the next whole Chicago date.
-- Prior receipts, pending settlements and dated staff corrections keep their terms.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $guard$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('smarter_private.daily_v1_amount(uuid,text,date,boolean)','5f6f5451b8f6f028f657c47543ad5c46'),
 ('smarter_private.daily_v1_checked_in(uuid,date)','13eb51e01223e4f95a144db1a79860d8'),
 ('smarter_private.daily_v1_forgives(uuid,date)','05c941032ff30ebb445792b4039b5276'),
 ('smarter_private.daily_v1_options(uuid,text,integer)','8da12e9d62cf8edcfd27bd9e8d6f2675'),
 ('smarter_private.daily_v1_protect_streak(uuid,date)','bd46b31718449297a5c9221fea4ff19c'),
 ('smarter_private.daily_v1_protection(uuid,date)','721679b7f505d6787394f04fbf039911'),
 ('smarter_private.daily_v1_shield_offer(uuid,date)','c240aa5c6dc90930fba7f73a20b81d63'),
 ('smarter_private.daily_v1_status(uuid,text,date)','a8ad67bfb32a0502587048d782c944c2'),
 ('smarter_private.daily_v1_streak_day(uuid,date)','a1d650e1b653f32503e4374a30a16db5'),
 ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)','aa82bc0342d793d9100ac1c53e374bf7')
 ) expected(sig,pin) LOOP
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=r.sig::regprocedure) IS DISTINCT FROM r.pin THEN
    RAISE EXCEPTION 'Review current definition of % before installing rewards',r.sig;
  END IF;
 END LOOP;
END $guard$;
INSERT INTO smarter_private.daily_v1_reward_terms
(version,effective_on,checkin,checkin_vip,mission,mission_vip,daily_limit,daily_limit_vip,
window30_limit,window30_limit_vip,streak_shield_price,ruling)
SELECT 4,(now() AT TIME ZONE 'America/Chicago')::date+1,checkin,checkin_vip,mission,mission_vip,daily_limit,daily_limit_vip,
window30_limit,window30_limit_vip,streak_shield_price,'Manual check-in. Thirty claim cycle, weekly ladder plus a 45/90 finale, unchanged shared caps.'
FROM smarter_private.daily_v1_reward_terms WHERE version=3;

CREATE TABLE smarter_private.reward_calendar (
 slot smallint PRIMARY KEY CHECK(slot BETWEEN 1 AND 30),
 item text NOT NULL REFERENCES smarter_private.daily_v1_items(id),
 free integer NOT NULL CHECK(free BETWEEN 1 AND 55),
 vip integer NOT NULL CHECK(vip BETWEEN 1 AND 110)
);
CREATE UNIQUE INDEX reward_calendar_item ON smarter_private.reward_calendar (item);
ALTER TABLE smarter_private.reward_calendar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_calendar FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO smarter_private.reward_calendar
 SELECT i,k,CASE WHEN i=30 THEN 45 ELSE t.checkin[1+(i-1)%7] END,
 CASE WHEN i=30 THEN 90 ELSE t.checkin_vip[1+(i-1)%7] END
 FROM smarter_private.daily_v1_reward_terms t CROSS JOIN unnest(ARRAY[
 'arena-cobalt','arena-react','arena-steel','arena-rabbit','arena-bank','arena-pn','cosmetic-rivercrest',
 'arena-ice','arena-react2','arena-royal','arena-bookmark','arena-midnight','arena-on','cosmetic-crownframe',
 'arena-carbon','arena-annotation','arena-sapphire','arena-layout','arena-session','arena-blue','cosmetic-replaycover',
 'arena-board','arena-pack','cosmetic-positionpin','cosmetic-midnightdeck','cosmetic-positioncover','cosmetic-profilepin',
 'cosmetic-bluesteeldeck','stamp-19','arena-record-30']) WITH ORDINALITY a(k,i) WHERE t.version=4;

CREATE FUNCTION smarter_private.reward_ordinal(u uuid,d date) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT coalesce((SELECT ordinal FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='arena' AND reward_date=d),
  smarter_private.daily_v1_next_day(u,'arena'));
$fn$;
CREATE FUNCTION smarter_private.reward_item(u uuid,n integer) RETURNS text
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT item FROM (
 SELECT c.item,0 priority FROM smarter_private.reward_calendar c WHERE c.slot=1+(n-1)%30
 UNION ALL
 SELECT i.id,1+((row_number() OVER (ORDER BY i.id)::bigint+n)%31)
 FROM smarter_private.daily_v1_items i WHERE i.kind='Arena Reward' AND (i.duration_hours IS NOT NULL OR i.feature IS NOT NULL)
 UNION ALL SELECT 'shelf-shelfgrid',50
 ) pool WHERE smarter_private.daily_v1_available(u,item) ORDER BY priority,item LIMIT 1;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_ordinal(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_item(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the existing weekly Hub benefit for members who cannot use the Arena claim.
-- Once a date is paid, its receipt fixes the schedule even after a membership change.
CREATE FUNCTION smarter_private.reward_arena_date(u uuid,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT coalesce((SELECT lane='arena' FROM smarter_private.daily_v1_days
   WHERE user_id=u AND reward_date=d AND lane IN ('hub','arena') AND
   (lane='arena' OR diamonds>0 OR funding_reason IS NOT NULL) ORDER BY diamonds DESC,lane LIMIT 1),
   EXISTS(SELECT FROM public.club_members m WHERE m.user_id=u AND coalesce(m.is_active,true)
      AND m.departed_at IS NULL AND coalesce(m.status,'active')='active'));
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_arena_date(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_amount(u uuid,kind text,d date,vip boolean)
RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT coalesce((SELECT CASE kind
   WHEN 'mission' THEN CASE WHEN vip THEN t.mission_vip ELSE t.mission END
   WHEN 'checkin' THEN CASE WHEN t.version>3 AND smarter_private.reward_arena_date(u,d) THEN
    (SELECT CASE WHEN $4 THEN c.vip ELSE c.free END FROM smarter_private.reward_calendar c
     WHERE c.slot=1+(smarter_private.reward_ordinal(u,d)-1)%30)
    ELSE (CASE WHEN vip THEN t.checkin_vip ELSE t.checkin END)[smarter_private.daily_v1_streak_day(u,d)] END
  END FROM smarter_private.daily_v1_terms(d) t),0);
$fn$;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_checked_in(u uuid,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT EXISTS(SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.reward_date=d AND
 (j.lane='arena' OR (j.lane='hub' AND (j.diamonds>0 OR j.funding_reason IS NOT NULL OR d<(SELECT effective_on FROM smarter_private.daily_v1_reward_terms WHERE version=4)))));
$fn$;
CREATE FUNCTION smarter_private.reward_run(u uuid,d date) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $fn$

 WITH prior AS (
  SELECT held.reward_date, bool_or(held.checked) AS checked FROM (
   SELECT j.reward_date, true AS checked FROM smarter_private.daily_v1_days j
    WHERE j.user_id=u AND (j.lane='arena' OR (j.lane='hub' AND (j.diamonds>0 OR j.funding_reason IS NOT NULL OR j.reward_date<(SELECT effective_on FROM smarter_private.daily_v1_reward_terms WHERE version=4)))) AND j.reward_date<d
   UNION ALL
   SELECT f.missed_on, false FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on<d
   UNION ALL
   SELECT d-1, false WHERE NOT smarter_private.daily_v1_checked_in(u,d) AND smarter_private.daily_v1_forgives(u,d) IS NOT NULL
  ) held GROUP BY held.reward_date
 ), numbered AS (
  SELECT reward_date, checked, row_number() OVER (ORDER BY reward_date DESC)::integer AS back FROM prior
 )
 SELECT (count(*) FILTER (WHERE reward_date = d - back AND checked))::integer FROM numbered;

$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_run(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_streak_day(u uuid,d date) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $fn$ SELECT 1+smarter_private.reward_run(u,d)%7; $fn$;
-- A step is a dated compare-and-set. Replaying a request cannot advance twice.
CREATE TABLE smarter_private.reward_practice(
 user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id),
 reward_date date NOT NULL, objective smallint NOT NULL CHECK(objective BETWEEN 0 AND 2),
 activity text NOT NULL CHECK(activity IN ('replay','practice','lesson','odds')),
 progress smallint NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 5),
 swapped boolean NOT NULL DEFAULT false,
 PRIMARY KEY(user_id,reward_date,objective), UNIQUE(user_id,reward_date,activity)
);
CREATE UNIQUE INDEX reward_one_swap ON smarter_private.reward_practice(user_id,reward_date) WHERE swapped;
ALTER TABLE smarter_private.reward_practice ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_practice FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.reward_tasks(u uuid,d date) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $fn$
 WITH pool AS (SELECT key,row_number() OVER(ORDER BY md5(u::text||d::text||key)) - 1 AS idx
 FROM unnest(ARRAY['replay','practice','lesson','odds']) key),
 tasks AS (SELECT idx,coalesce(r.activity,p.key) AS activity,coalesce(r.progress,0) AS step,coalesce(r.swapped,false) swapped
 FROM pool p LEFT JOIN smarter_private.reward_practice r ON r.user_id=u AND r.reward_date=d AND r.objective=p.idx WHERE idx<3)
 SELECT jsonb_agg(jsonb_build_object('index',idx,'activity',activity,'step',step,'swapped',swapped,
 'goal',CASE activity WHEN 'practice' THEN 5 WHEN 'odds' THEN 2 ELSE 3 END) ORDER BY idx) FROM tasks;
$fn$;
CREATE FUNCTION smarter_private.reward_step(u uuid,d date,objective_no integer,expected text,swap boolean)
RETURNS text LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE board jsonb:=smarter_private.reward_tasks(u,d); task jsonb; step_no int; activity_key text;
BEGIN
 IF objective_no IS NULL OR objective_no NOT BETWEEN 0 AND 2 THEN RETURN 'unknown_objective'; END IF;
 task:=board->objective_no; step_no:=(task->>'step')::int; activity_key:=task->>'activity';
 IF expected IS DISTINCT FROM (activity_key||':'||step_no) OR step_no>=(task->>'goal')::int THEN RETURN 'progress_changed'; END IF;
 IF swap THEN
  IF step_no<>0 OR EXISTS(SELECT FROM smarter_private.reward_practice WHERE user_id=u AND reward_date=d AND swapped) THEN RETURN 'swap_unavailable'; END IF;
  SELECT k INTO STRICT activity_key FROM unnest(ARRAY['replay','practice','lesson','odds']) k
  WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(board) b WHERE b->>'activity'=k);
  INSERT INTO smarter_private.reward_practice(user_id,reward_date,objective,activity,swapped) VALUES(u,d,objective_no,activity_key,true);
  RETURN NULL;
 END IF;
 INSERT INTO smarter_private.reward_practice(user_id,reward_date,objective,activity,progress)
 VALUES(u,d,objective_no,activity_key,step_no+1) ON CONFLICT(user_id,reward_date,objective) DO UPDATE SET progress=excluded.progress;
 IF step_no+1=(task->>'goal')::int THEN
  INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref)
  VALUES(u,d,objective_no,'daily_v1','practice:'||d||':'||activity_key);
 END IF;
 RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_step(uuid,date,integer,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_tasks(uuid,date) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.reward_calendar_state(u uuid,d date,n integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT jsonb_build_object('slot',1+(n-1)%30,
 'streak',smarter_private.reward_run(u,d)+smarter_private.daily_v1_checked_in(u,d)::int,
 'items',coalesce(jsonb_agg(coalesce(j.items[1],CASE WHEN c.slot=1+(n-1)%30 THEN smarter_private.reward_item(u,n) ELSE c.item END) ORDER BY c.slot),'[]'::jsonb))
 FROM smarter_private.reward_calendar c LEFT JOIN smarter_private.daily_v1_days j ON
 j.user_id=u AND j.lane='arena' AND j.ordinal=n-1-(n-1)%30+c.slot;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_calendar_state(uuid,date,integer) FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE smarter_private.reward_freeze(
 user_id uuid PRIMARY KEY REFERENCES smarter_private.daily_v1_members(user_id),
 earned_on date NOT NULL, used_for date CHECK(used_for>earned_on)
);
ALTER TABLE smarter_private.reward_freeze ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_freeze FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION smarter_private.reward_has_freeze(u uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT EXISTS(SELECT FROM smarter_private.reward_freeze f WHERE f.user_id=u AND used_for IS NULL);
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_has_freeze(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION smarter_private.reward_week(u uuid,d date) RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT count(*)::int FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions'
 AND reward_date BETWEEN d-(extract(isodow FROM d)::int-1) AND d;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_week(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_options(u uuid, l text, n integer)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE src text[]; result text[];
BEGIN
 IF l='arena' AND (smarter_private.daily_v1_terms((now() AT TIME ZONE 'America/Chicago')::date)).version>3 THEN
  RETURN ARRAY[smarter_private.reward_item(u,n)];
 END IF;
 SELECT CASE WHEN l='arena' THEN s.arena ELSE s.hub END INTO src FROM smarter_private.daily_v1_schedule s WHERE slot=1+(n-1)%28;
 IF l NOT IN ('arena','hub') OR cardinality(src)=0 THEN RETURN '{}'; END IF;
 SELECT array_agg(k ORDER BY pos) INTO result FROM unnest(src) WITH ORDINALITY AS a(k,pos)
  WHERE smarter_private.daily_v1_available(u,k);
 IF cardinality(result)>0 THEN RETURN result; END IF;
 SELECT array_agg(id ORDER BY id) INTO result FROM
  (SELECT id FROM smarter_private.daily_v1_items WHERE kind='Permanent Cosmetic' AND smarter_private.daily_v1_available(u,id) ORDER BY id LIMIT 2) rest;
 RETURN COALESCE(result,ARRAY['shelf-shelfgrid','shelf-shelfgallery']);
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_forgives(u uuid, d date)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT CASE
  WHEN (smarter_private.daily_v1_terms(d)).streak_shield_price IS NULL
    OR smarter_private.daily_v1_checked_in(u,d-1) OR NOT smarter_private.daily_v1_checked_in(u,d-2)
    OR EXISTS(SELECT FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on BETWEEN d-7 AND d-1) THEN NULL
  WHEN smarter_private.daily_v1_streak_pass(u) THEN 'vip'
  WHEN (smarter_private.reward_has_freeze(u) OR EXISTS(SELECT FROM smarter_private.daily_v1_streak_shields s WHERE s.user_id=u AND s.used_for IS NULL)) THEN 'shield' END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_protection(u uuid, d date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT o.offer||jsonb_build_object(
  'automatic',smarter_private.daily_v1_streak_pass(u),
  'held',(smarter_private.reward_has_freeze(u) OR EXISTS(SELECT FROM smarter_private.daily_v1_streak_shields s WHERE s.user_id=u AND s.used_for IS NULL)),
  'willProtect',CASE WHEN NOT smarter_private.daily_v1_checked_in(u,d) AND smarter_private.daily_v1_forgives(u,d) IS NOT NULL THEN d-1 END,
  'dates',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',f.missed_on,'source',f.source) ORDER BY f.missed_on DESC),'[]')
   FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on>d-28))
 FROM (SELECT smarter_private.daily_v1_shield_offer(u,d) AS offer) o WHERE o.offer IS NOT NULL;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_shield_offer(u uuid, d date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
 price integer := (smarter_private.daily_v1_terms(d)).streak_shield_price;
 today boolean := smarter_private.daily_v1_checked_in(u,d);
 yesterday boolean := smarter_private.daily_v1_checked_in(u,d-1);
 missed boolean := NOT yesterday AND smarter_private.daily_v1_checked_in(u,d-2)
  AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on=d-1);
 -- The first date this shield could forgive.
 first_date date := CASE WHEN missed THEN d-1 WHEN today THEN d+1 ELSE d END;
 last_forgiven date := (SELECT max(f.missed_on) FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u);
 reason text;
BEGIN
 IF price IS NULL THEN RETURN NULL; END IF;
 reason := CASE
  WHEN smarter_private.daily_v1_streak_pass(u) THEN 'vip_automatic'
  WHEN (smarter_private.reward_has_freeze(u) OR EXISTS(SELECT FROM smarter_private.daily_v1_streak_shields s WHERE s.user_id=u AND s.used_for IS NULL)) THEN 'already_protected'
  WHEN first_date-last_forgiven<7 THEN 'protected_recently'
  WHEN NOT (missed OR today OR yesterday) THEN 'nothing_to_protect' END;
 RETURN jsonb_build_object('price',price,'canBuy',reason IS NULL,'reason',reason,
  'covers',CASE WHEN reason IS NULL AND missed THEN first_date END,
  'availableOn',CASE WHEN reason='protected_recently' THEN last_forgiven+7 END);
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_protect_streak(u uuid, d date)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE by_source text := smarter_private.daily_v1_forgives(u,d);
BEGIN
 IF by_source IS NULL THEN RETURN; END IF;
 INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES(u,d-1,by_source);
 IF by_source='shield' THEN
  UPDATE smarter_private.reward_freeze SET used_for=d-1 WHERE user_id=u AND used_for IS NULL;
  IF FOUND THEN RETURN; END IF;
  UPDATE smarter_private.daily_v1_streak_shields SET used_for=d-1 WHERE user_id=u AND used_for IS NULL;
 END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_status(u uuid, l text, d date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE j smarter_private.daily_v1_days; n int; s int; room7 int; room30 int; hist jsonb; offered text[]; roster boolean;
 terms smarter_private.daily_v1_reward_terms; vip boolean; offer int; paid_today int; checkin jsonb;
BEGIN
 SELECT * INTO j FROM smarter_private.daily_v1_days WHERE user_id=u AND lane=l AND reward_date=d;
 n:=COALESCE(j.ordinal,smarter_private.daily_v1_next_day(u,l)); s:=1+(n-1)%28;
 terms:=smarter_private.daily_v1_terms(d); vip:=smarter_private.daily_v1_is_vip(u);
 -- remaining7 is null when the terms in force have no seven-date limit.
 SELECT (CASE WHEN vip THEN terms.window7_limit_vip ELSE terms.window7_limit END)-least((CASE WHEN vip THEN terms.window7_limit_vip ELSE terms.window7_limit END),COALESCE(sum(diamonds) FILTER (WHERE reward_date>=d-6),0))::int,
        greatest(0,(CASE WHEN vip THEN terms.window30_limit_vip ELSE terms.window30_limit END)-COALESCE(sum(diamonds),0))::int,
        COALESCE(sum(diamonds) FILTER (WHERE reward_date=d),0)::int INTO room7,room30,paid_today
 FROM smarter_private.daily_v1_days WHERE user_id=u AND reward_date BETWEEN d-29 AND d;
 SELECT jsonb_build_object('lane',c.lane,'diamonds',c.diamonds,'fundingReason',c.funding_reason) INTO checkin
 FROM smarter_private.daily_v1_days c WHERE c.user_id=u AND c.lane IN ('hub','arena') AND c.reward_date=d AND (terms.version<=3 OR c.lane='arena' OR c.diamonds>0 OR c.funding_reason IS NOT NULL)
 ORDER BY c.diamonds DESC,(c.funding_reason IS NULL),c.created_at LIMIT 1;
 offer:=CASE WHEN l='missions' AND coalesce(j.diamonds,0)=0 THEN smarter_private.daily_v1_owed(u,'mission',d,vip)
             WHEN l<>'missions' AND coalesce((checkin->>'diamonds')::int,0)=0 THEN smarter_private.daily_v1_owed(u,'checkin',d,vip)
             ELSE 0 END;
 SELECT coalesce(jsonb_agg(smarter_private.daily_v1_day_json(recent) ORDER BY recent.reward_date DESC),'[]') INTO hist
 FROM (SELECT j2.* FROM smarter_private.daily_v1_days j2 WHERE j2.user_id=u AND j2.lane=l ORDER BY j2.reward_date DESC LIMIT 30) recent;
 offered:=CASE WHEN l='hub' AND (j.user_id IS NULL OR j.choice_pending)
                      OR l='arena' AND j.user_id IS NULL THEN smarter_private.daily_v1_options(u,l,n) ELSE '{}'::text[] END;
 roster:=l<>'arena' OR EXISTS(SELECT 1 FROM public.club_members m WHERE m.user_id=u AND coalesce(m.is_active,true)
                                             AND m.departed_at IS NULL AND coalesce(m.status,'active')='active');
 RETURN jsonb_build_object(
  'program','daily_v1','ok',true,'lane',l,'date',d,'resetAt',((d+1)::timestamp AT TIME ZONE 'America/Chicago'),
  'eligible',roster,'day',n,'slot',s,'chapter',((n-1)/28)+1,'claimed',j.user_id IS NOT NULL,
  'receipt',CASE WHEN j.user_id IS NOT NULL THEN smarter_private.daily_v1_day_json(j) END,
  'choices',offered,'history',hist,'recognition',smarter_private.daily_v1_recognition(l,n),
  'choicePending',coalesce(j.choice_pending,false),'shownToday',EXISTS(SELECT FROM smarter_private.daily_v1_shown WHERE user_id=u AND reward_date=d),
  'owned',(SELECT coalesce(jsonb_agg(id ORDER BY id),'[]') FROM (SELECT DISTINCT item id FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u
      AND (o.duration_hours IS NULL OR coalesce(o.active_until,o.activate_by)>now())) a),
  'notes',(SELECT coalesce(jsonb_object_agg(item,body),'{}') FROM smarter_private.daily_v1_notes no WHERE no.user_id=u),
  'entitlements',(SELECT coalesce(jsonb_agg(jsonb_build_object('item',o.item,'earnedOn',o.earned_on,'activateBy',o.activate_by,'expiresAt',o.active_until,'equippedAt',o.equipped_at) ORDER BY o.earned_on DESC),'[]') FROM (SELECT DISTINCT ON (ow.item) ow.* FROM smarter_private.daily_v1_ownership ow WHERE ow.user_id=u ORDER BY ow.item,ow.earned_on DESC) o WHERE (o.duration_hours IS NOT NULL OR o.item LIKE 'arena-%' OR o.item LIKE 'cosmetic-%' OR o.item LIKE 'mission-%' OR o.item LIKE 'shelf-%')),
  'equipped',(SELECT coalesce(jsonb_agg(jsonb_build_object('item',o.item,'catalogSlot',smarter_private.daily_v1_item_slot(o.item),'expiresAt',o.active_until,'equippedAt',o.equipped_at) ORDER BY o.equipped_at DESC),'[]')
    FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.equipped_at IS NOT NULL AND (o.active_until IS NULL OR o.active_until>now())),
  'pendingChoices',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',p.reward_date,'day',p.ordinal,'choices',smarter_private.daily_v1_options(u,'hub',p.ordinal)) ORDER BY p.reward_date),'[]')
     FROM smarter_private.daily_v1_days p WHERE p.user_id=u AND p.lane='hub' AND p.choice_pending),
  'funded',offer>0 AND coalesce(smarter_private.daily_v1_wallet_has_room(u,d,offer),false) AND (SELECT mode='active' FROM smarter_private.daily_v1_rollout)
      AND NOT EXISTS(SELECT FROM public.ca_payout_freeze f WHERE f.scope='diamond_issuance' AND f.cleared_at IS NULL),
  'protection',smarter_private.daily_v1_protection(u,d),'waitsForChoice',smarter_private.daily_v1_waits_for_choice(u,d),
  'diamonds',coalesce(j.diamonds,0),'remaining7',room7,'remaining30',room30,
  'terms',jsonb_build_object('version',terms.version,'vip',vip,
     'streakDay',smarter_private.daily_v1_streak_day(u,d),
     'ladder',to_jsonb(CASE WHEN vip THEN terms.checkin_vip ELSE terms.checkin END),
     'mission',CASE WHEN vip THEN terms.mission_vip ELSE terms.mission END,
     'dailyLimit',CASE WHEN vip THEN terms.daily_limit_vip ELSE terms.daily_limit END,
     'window7Limit',CASE WHEN vip THEN terms.window7_limit_vip ELSE terms.window7_limit END,
     'window30Limit',CASE WHEN vip THEN terms.window30_limit_vip ELSE terms.window30_limit END,
     'remainingToday',greatest(0,(CASE WHEN vip THEN terms.daily_limit_vip ELSE terms.daily_limit END)-paid_today),
     'offer',offer,'checkIn',checkin),
  'calendar',CASE WHEN terms.version>3 AND l='arena' THEN smarter_private.reward_calendar_state(u,d,n) END,
  'practice',CASE WHEN terms.version>3 AND l='missions' THEN smarter_private.reward_tasks(u,d) END,
  'weeklyChests',CASE WHEN l='missions' THEN smarter_private.reward_week(u,d) END,
  'tasks',CASE WHEN l='missions' AND terms.version<=3 THEN (SELECT jsonb_agg(jsonb_build_object('index',t.n,'title',t.title,'prompt',t.prompt,
     'options',t.options,'kind',CASE WHEN t.correct IS NULL THEN 'note' ELSE 'choice' END,
     'completed',a.objective IS NOT NULL,'source',a.owner) ORDER BY t.n) FROM smarter_private.daily_v1_tasks t
     LEFT JOIN smarter_private.daily_v1_answers a ON a.user_id=u AND a.reward_date=d AND a.objective=t.n WHERE t.slot=s)
     ELSE '[]'::jsonb END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.sp_daily_rewards_v1(p_lane text, p_action text DEFAULT 'status'::text, p_day date DEFAULT NULL::date, p_item text DEFAULT NULL::text, p_objective integer DEFAULT NULL::integer, p_answer text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE u uuid:=auth.uid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date; j smarter_private.daily_v1_days;
 n int; s int; opts text[]; awards text[]:='{}'; k text; q smarter_private.daily_v1_tasks; added integer:=0;
 accepted boolean:=false; can_show boolean:=false; new_visit boolean:=false; enabled boolean; available boolean; itemslot text;
 instance smarter_private.daily_v1_ownership; detail jsonb; err text; current_day date;
BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Sign In To View Daily Rewards' USING ERRCODE='28000'; END IF;
 IF p_lane IS NULL OR p_lane NOT IN ('hub','arena','missions') OR p_action IS NULL OR p_action NOT IN ('step','swap','status','visit','claim','answer','shown','equip','save_note','history','sync','collection','legacy') THEN
  RAISE EXCEPTION 'Unknown Reward Action' USING ERRCODE='22023'; END IF;
 IF NOT smarter_private.daily_v1_uses_program(u,d) THEN
  RETURN jsonb_build_object('program','legacy','ok',true);
 END IF;
 IF p_lane = 'arena' AND p_action = 'shown' THEN
  RETURN smarter_private.daily_v1_status(u, p_lane, d) || jsonb_build_object('canShow', false, 'newVisit', false, 'accepted', false);
 END IF;
 SELECT mode='active' INTO enabled FROM smarter_private.daily_v1_rollout;
 IF p_action IN ('status','history','collection','legacy') THEN
   detail:=smarter_private.daily_v1_status(u,p_lane,d);
   IF p_action='history' AND p_day IS NOT NULL THEN
    detail:=detail||jsonb_build_object('history',(SELECT coalesce(jsonb_agg(smarter_private.daily_v1_day_json(h) ORDER BY h.reward_date DESC),'[]')
      FROM (SELECT * FROM smarter_private.daily_v1_days WHERE user_id=u AND lane=p_lane AND reward_date<p_day ORDER BY reward_date DESC LIMIT 28) h));
   END IF;
   IF p_action='legacy' AND p_lane='arena' THEN
    detail:=detail||jsonb_build_object('legacyHistory',(
      WITH dates AS (SELECT DISTINCT r.bonus_date FROM public.ca_daily_bonus_claims r WHERE r.user_id=u
        AND (p_day IS NULL OR r.bonus_date<p_day) ORDER BY r.bonus_date DESC LIMIT 28)
      SELECT coalesce(jsonb_agg(jsonb_build_object('date',r.bonus_date,'slot',r.slot,'streak',r.result->'streak',
        'tile',r.tile-'mystery','granted',r.granted,'revealed',r.result->'revealed','claimedAt',r.created_at)
        ORDER BY r.bonus_date DESC,r.slot),'[]') FROM public.ca_daily_bonus_claims r JOIN dates ON dates.bonus_date=r.bonus_date WHERE r.user_id=u),
     'legacyTickets',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'date',t.bonus_date,'streak',t.streak,
       'entryDiamonds',t.entry_diamonds,'redeemedAt',t.redeemed_at) ORDER BY t.bonus_date DESC),'[]')
       FROM public.diamond_bonus_spin_tickets t WHERE t.user_id=u AND t.redeemed_at IS NULL));
   ELSIF p_action='legacy' AND p_lane='hub' THEN
    detail:=detail||jsonb_build_object('legacyHistory',(WITH dates AS (
      SELECT DISTINCT (t.created_at AT TIME ZONE 'America/Chicago')::date AS reward_day FROM public.diamond_transactions t
       WHERE t.user_id=u AND t.transaction_type='daily_login' AND t.amount>0 AND
        (p_day IS NULL OR t.created_at<p_day::timestamp AT TIME ZONE 'America/Chicago') ORDER BY reward_day DESC LIMIT 28)
      SELECT coalesce(jsonb_agg(jsonb_build_object('date',dts.reward_day,'diamonds',t.amount,'kind',t.transaction_type,
       'reference',t.reference_id,'claimedAt',t.created_at) ORDER BY t.created_at DESC),'[]')
       FROM public.diamond_transactions t JOIN dates dts ON (t.created_at AT TIME ZONE 'America/Chicago')::date=dts.reward_day
       WHERE t.user_id=u AND t.transaction_type='daily_login' AND t.amount>0));
   END IF;
   RETURN detail;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0));
 IF (now() AT TIME ZONE 'America/Chicago')::date<>d THEN d:=(now() AT TIME ZONE 'America/Chicago')::date; END IF;
 IF NOT enabled THEN RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error','program_paused'); END IF;
 IF p_lane='arena' AND NOT EXISTS(SELECT FROM public.club_members m WHERE m.user_id=u AND coalesce(m.is_active,true) AND coalesce(m.status,'active')='active' AND m.departed_at IS NULL) THEN
  RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error','club_membership_required'); END IF;
 PERFORM smarter_private.daily_v1_initialize_member(u);
 current_day:=CASE WHEN p_lane='hub' AND p_action='claim' THEN p_day ELSE d END;
 IF p_action IN ('step','swap','claim','answer') AND (p_day IS NULL OR p_day>d OR (p_day<>d AND NOT (p_lane='hub' AND p_action='claim'))) THEN
   RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error','reward_date_changed'); END IF;
 SELECT * INTO j FROM smarter_private.daily_v1_days WHERE user_id=u AND lane=p_lane AND reward_date=current_day;
 n:=coalesce(j.ordinal,smarter_private.daily_v1_next_day(u,p_lane)); s:=1+(n-1)%28;
 IF j.user_id IS NULL AND n=2147483647 AND EXISTS(SELECT FROM smarter_private.daily_v1_days r WHERE r.user_id=u AND r.lane=p_lane AND r.ordinal=n) THEN
   RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error','track_count_limit'); END IF;
 -- A question left open on an earlier date is answered now, as "Start Again".
 IF p_action IN ('visit','claim') THEN PERFORM smarter_private.daily_v1_settle_waited(u); END IF;
 IF p_action='visit' AND p_lane='hub' THEN
  IF j.user_id IS NULL THEN
   awards:=ARRAY['stamp-'||s]||smarter_private.daily_v1_recognition('hub',n);
   INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items,choice_pending)
    VALUES(u,'hub',d,n,awards,s%7=0);
   FOREACH k IN ARRAY awards LOOP PERFORM smarter_private.daily_v1_add_item(u,k,d); END LOOP;
   new_visit:=true;
  END IF;
  -- A client that can ask about a missed date says so. Its visit is stamped and waits for the answer.
  IF (smarter_private.daily_v1_terms(d)).version>3 AND smarter_private.reward_arena_date(u,d) THEN
   NULL; -- The Passport still records stamps. Only an explicit Arena claim pays.
  ELSIF p_answer IS NOT DISTINCT FROM 'can_ask' AND smarter_private.daily_v1_waits_for_choice(u,d) THEN
   INSERT INTO smarter_private.daily_v1_waiting_checkins(user_id,reward_date) VALUES(u,d) ON CONFLICT DO NOTHING;
  ELSE
   PERFORM smarter_private.daily_v1_settle_checkin(u,d,'hub');
  END IF;
 ELSIF p_action='claim' AND p_lane='arena' THEN
  IF j.user_id IS NULL THEN
   opts:=smarter_private.daily_v1_options(u,'arena',n);
   IF NOT coalesce(p_item=ANY(opts),false) THEN err:='choice_changed';
   ELSE
    awards:=array_remove(smarter_private.daily_v1_recognition('arena',n),p_item);
    awards:=array_prepend(p_item,awards);
    INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items) VALUES(u,'arena',d,n,awards);
    FOREACH k IN ARRAY awards LOOP PERFORM smarter_private.daily_v1_add_item(u,k,d); END LOOP;
    IF p_item LIKE 'shelf-%' THEN
      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=NULL WHERE o.user_id=u AND o.equipped_at IS NOT NULL AND smarter_private.daily_v1_item_slot(o.item)='cabinet';
      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now() WHERE o.user_id=u AND o.item=p_item AND o.earned_on=d;
    END IF;
   END IF;
  END IF;
  IF err IS NULL THEN
   PERFORM smarter_private.daily_v1_settle_checkin(u,d,'arena');
   IF j.user_id IS NULL AND (smarter_private.daily_v1_terms(d)).version>3
     AND smarter_private.daily_v1_streak_day(u,d)=7 AND NOT smarter_private.daily_v1_streak_pass(u)
     AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_streak_shields WHERE user_id=u AND used_for IS NULL) THEN
    INSERT INTO smarter_private.reward_freeze(user_id,earned_on) VALUES(u,d)
    ON CONFLICT(user_id) DO UPDATE SET earned_on=d,used_for=NULL WHERE reward_freeze.used_for IS NOT NULL;
   END IF;
  END IF;
 ELSIF p_action='claim' AND p_lane='hub' THEN
  IF j.user_id IS NULL THEN err:='stamp_required';
  ELSIF j.choice_pending THEN
   opts:=smarter_private.daily_v1_options(u,'hub',n);
   IF NOT coalesce(p_item=ANY(opts),false) THEN err:='choice_changed';
   ELSE
    PERFORM smarter_private.daily_v1_add_item(u,p_item,current_day);
    IF p_item LIKE 'shelf-%' THEN
      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=NULL WHERE o.user_id=u AND o.equipped_at IS NOT NULL AND smarter_private.daily_v1_item_slot(o.item)='cabinet';
      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now() WHERE o.user_id=u AND o.item=p_item AND o.earned_on=current_day;
    END IF;
    UPDATE smarter_private.daily_v1_days SET items=array_append(items,p_item),choice_pending=false WHERE user_id=u AND lane='hub' AND reward_date=current_day;
   END IF;
  END IF;
 ELSIF p_lane='missions' AND p_action IN ('step','swap','answer','claim','sync') AND (smarter_private.daily_v1_terms(d)).version>3 THEN
  IF p_action='answer' THEN err:='refresh_missions';
  ELSIF p_action IN ('step','swap') THEN
   err:=smarter_private.reward_step(u,d,p_objective,p_answer,p_action='swap');
  END IF;
  IF err IS NULL THEN
   PERFORM smarter_private.daily_v1_settle_missions(u,d,n);
   -- Only the transition to the third verified activity grants the extra item.
   IF p_action='step' AND (SELECT count(*) FROM smarter_private.daily_v1_answers WHERE user_id=u AND reward_date=d)=3 THEN
    k:=smarter_private.reward_item(u,2);
    PERFORM smarter_private.daily_v1_add_item(u,k,d);
    UPDATE smarter_private.daily_v1_days SET items=array_append(items,k) WHERE user_id=u AND lane='missions' AND reward_date=d;
   END IF;
   IF j.user_id IS NULL AND smarter_private.reward_week(u,d)=5 AND EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date=d) THEN
    k:=CASE WHEN smarter_private.daily_v1_available(u,'cosmetic-crownframe') THEN 'cosmetic-crownframe' ELSE smarter_private.reward_item(u,5) END;
    PERFORM smarter_private.daily_v1_add_item(u,k,d);
    UPDATE smarter_private.daily_v1_days SET items=array_append(items,k) WHERE user_id=u AND lane='missions' AND reward_date=d;
   END IF;
  END IF;
 ELSIF p_action='sync' AND p_lane='missions' THEN
  -- Only Server-Owned Evidence Can Satisfy An External Objective. Its Original Product Retains Funding.
  -- Reserve Two Slots For Unpaid Board Activities, Even On A Day The Member Uses Both Other Products.
  IF NOT EXISTS(SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u AND a.reward_date=d AND a.owner IN('training','trivia')) THEN
   INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref)
   SELECT u,d,t.n,t.owner,e.ref FROM smarter_private.daily_v1_tasks t
   JOIN LATERAL (
     SELECT a.first_attempt_id::text ref, a.recorded_at ts FROM public.training_streak_activity_days a
       WHERE t.owner='training' AND a.user_id=u AND a.activity_date=d AND a.recorded_at>= (d::timestamp AT TIME ZONE 'America/Chicago')
     UNION ALL
     SELECT a.session_id::text ref,a.completed_at ts FROM public.trivia_session_results a
       WHERE t.owner='trivia' AND a.user_id=u AND a.graded_total>0 AND a.answered>0
       AND a.completed_at>= (d::timestamp AT TIME ZONE 'America/Chicago') AND a.completed_at< ((d+1)::timestamp AT TIME ZONE 'America/Chicago')
   ) e ON true
   WHERE t.slot=s AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u AND a.reward_date=d AND a.objective=t.n)
   ORDER BY e.ts,t.n LIMIT 1 ON CONFLICT DO NOTHING;
  END IF;
  PERFORM smarter_private.daily_v1_settle_missions(u,d,n);
 ELSIF p_action='answer' AND p_lane='missions' THEN
  SELECT tasks.* INTO q FROM smarter_private.daily_v1_tasks AS tasks WHERE tasks.slot=s AND tasks.n=p_objective;
  IF q.slot IS NULL THEN err:='unknown_objective';
  ELSIF q.correct IS NOT NULL AND p_answer IS DISTINCT FROM q.correct THEN err:='incorrect_answer';
  ELSIF q.correct IS NULL AND (p_answer IS NULL OR length(trim(p_answer)) NOT BETWEEN 12 AND 1200 OR trim(p_answer) !~ '[[:alpha:]].*[[:space:]].*[[:alpha:]]') THEN err:='observation_too_short';
  ELSE
   INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref,annotation)
    VALUES(u,d,p_objective,'daily_v1',d||':'||p_objective,CASE WHEN q.correct IS NULL THEN trim(p_answer) END) ON CONFLICT DO NOTHING;
   PERFORM smarter_private.daily_v1_settle_missions(u,d,n); accepted:=true;
  END IF;
 ELSIF p_action='claim' AND p_lane='missions' THEN
   PERFORM smarter_private.daily_v1_settle_missions(u,d,n);
 ELSIF p_action='save_note' THEN
   IF p_answer IS NULL OR length(p_answer)>4000 OR p_item NOT IN ('mission-worksheet','mission-studypack','arena-bookmark','arena-pn','arena-on','arena-annotation','arena-session','arena-pack')
     OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.item=p_item) THEN err:='study_item_required';
   ELSE INSERT INTO smarter_private.daily_v1_notes(user_id,item,body) VALUES(u,p_item,p_answer)
      ON CONFLICT(user_id,item) DO UPDATE SET body=excluded.body,updated_at=now(); END IF;
 ELSIF p_action='equip' THEN
   itemslot:=smarter_private.daily_v1_item_slot(p_item);
   SELECT * INTO instance FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.item=p_item AND
    (o.duration_hours IS NULL OR coalesce(o.active_until,o.activate_by)>now()) ORDER BY o.earned_on DESC LIMIT 1 FOR UPDATE;
   IF itemslot IS NULL OR instance.user_id IS NULL THEN err:='item_unavailable';
   ELSIF instance.equipped_at IS NULL THEN
    UPDATE smarter_private.daily_v1_ownership o SET equipped_at=NULL WHERE o.user_id=u AND o.equipped_at IS NOT NULL AND smarter_private.daily_v1_item_slot(o.item)=itemslot;
    UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now(), active_until=CASE WHEN o.duration_hours IS NULL THEN NULL
      ELSE coalesce(o.active_until,now()+make_interval(hours=>o.duration_hours)) END
    WHERE o.user_id=instance.user_id AND o.item=instance.item AND o.earned_on=instance.earned_on;
   END IF;
 ELSE err:='invalid_lane_action'; END IF;
 detail:=smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('canShow',can_show,'newVisit',new_visit,'accepted',accepted);
 RETURN CASE WHEN err IS NULL THEN detail ELSE detail||jsonb_build_object('ok',false,'error',err) END;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.daily_v1_amount(uuid,text,date,boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_checked_in(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_forgives(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_options(uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_protect_streak(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_protection(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_shield_offer(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_status(uuid,text,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_streak_day(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.sp_daily_rewards_v1(text,text,date,text,integer,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sp_daily_rewards_v1(text,text,date,text,integer,text) TO authenticated,service_role;
-- @probe-for: public.sp_daily_rewards_v1
DO $probe$
DECLARE nobody uuid:=gen_random_uuid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 -- A schema-only rehearsal has no catalog, terms, members or rollout row.
 -- Require a fully funded calendar if any program data is present.
 IF EXISTS(SELECT FROM smarter_private.daily_v1_reward_terms)
 OR EXISTS(SELECT FROM smarter_private.daily_v1_items)
 OR EXISTS(SELECT FROM smarter_private.daily_v1_rollout)
 OR EXISTS(SELECT FROM smarter_private.daily_v1_members) THEN
  IF (SELECT sum(free) FROM smarter_private.reward_calendar) IS DISTINCT FROM 450
  OR (SELECT sum(vip) FROM smarter_private.reward_calendar) IS DISTINCT FROM 900
  OR jsonb_array_length(smarter_private.reward_calendar_state(nobody,d,30)->'items') IS DISTINCT FROM 30 THEN
   RAISE EXCEPTION 'Daily calendar funding or catalog incomplete';
  END IF;
 ELSIF jsonb_array_length(smarter_private.reward_calendar_state(nobody,d,30)->'items') IS DISTINCT FROM 0 THEN
  RAISE EXCEPTION 'Empty catalog returned awards';
 END IF;
 IF (smarter_private.reward_calendar_state(nobody,d,31)->>'slot')::int<>1
 OR jsonb_array_length(smarter_private.reward_tasks(nobody,d))<>3 THEN
  RAISE EXCEPTION 'Daily collection or mission terms failed preflight';
 END IF;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',nobody)::text,true),
  set_config('request.jwt.claim.sub',nobody::text,true);
 IF public.sp_daily_rewards_v1('arena','status')->>'program' IS DISTINCT FROM 'legacy' THEN
  RAISE EXCEPTION 'Unregistered accounts must not enter member rewards';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
