-- 20261231063617_reward_staff_desk_plans_and_off_switches.sql
-- The calendar, the monthly chest set and the personal missions could only change with a
-- release, and nothing could be stopped without stopping check-ins too. Staff now save a
-- dated plan, read a preview and publish it as a separate step. A plan names items only:
-- Diamond amounts, limits and receipts are outside it. Dates already begun never change.
-- Five switches each stop one piece. None of them can stop a check-in.
-- Day 3 of every collection opens a chest: one piece of the monthly set, no Diamonds.
-- @replaces-md5: smarter_private.reward_item(uuid,integer)=b2d4df3d9601426f4ebd8eadcde93731
-- @replaces-md5: smarter_private.reward_calendar_state(uuid,date,integer)=765121da3418244bb01d299b51401412
-- @replaces-md5: smarter_private.collection_set(date)=8aafb240868cc81ec85a7676e549bd31
-- @replaces-md5: public.sp_reward_collection(text,text,text)=718be3ab197f64f5663c64735c848ab9
-- @replaces-md5: smarter_private.reward_mission_open(text,date)=69e024fd9b6e87f0bc7d7e33fd203f55
-- World Hub drew four named items on a profile; it now reads every frame, badge and pin.
-- @replaces-md5: public.sp_daily_public_profile_cosmetics_v1(uuid)=206b8946f2bded73d507b7ab6ca7af5a
-- @live-proof: (SELECT count(*)=5 FROM smarter_private.reward_switches) AND NOT has_table_privilege('authenticated','smarter_private.reward_switches','UPDATE')
-- @live-proof: has_function_privilege('authenticated','public.sp_reward_desk_v1(text,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.sp_reward_desk_v1(text,jsonb)','EXECUTE')
-- @live-proof: position('IN (3,7,14,21,28,30)' in pg_get_functiondef('public.sp_reward_collection(text,text,text)'::regprocedure))>0
-- @live-proof: (SELECT sum(free)=450 AND sum(vip)=900 FROM smarter_private.reward_calendar)
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $guard$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('smarter_private.reward_item(uuid,integer)','436b22d91e25c94640c67dd1c8b2e8cb'),
 ('smarter_private.reward_calendar_state(uuid,date,integer)','81ed356c2cd7876233cde5d95239d503'),
 ('smarter_private.collection_set(date)','974e155de6a7ece4cc165c6a05af9492'),
 ('public.sp_reward_collection(text,text,text)','4d839bf8a702684191f8b84fa21b3ab6'),
 ('smarter_private.reward_mission_open(text,date)','156cc71377747a8fb9736d02459201c0'),
 ('public.sp_daily_public_profile_cosmetics_v1(uuid)','5634912d04aa4183da504f6545e9ba17')
 ) expected(sig,pin) LOOP
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=r.sig::regprocedure) IS DISTINCT FROM r.pin THEN
   RAISE EXCEPTION 'Review current definition of % before installing reward plans',r.sig;
  END IF;
 END LOOP;
END $guard$;

CREATE TABLE smarter_private.reward_switches(
 piece text PRIMARY KEY CHECK(piece IN ('extras','chests','missions','club_goals','reminders')),
 enabled boolean NOT NULL DEFAULT true, changed_by uuid, changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO smarter_private.reward_switches(piece) SELECT unnest(ARRAY['extras','chests','missions','club_goals','reminders']);
CREATE TABLE smarter_private.reward_plans(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('calendar','chests','missions')),
 effective_on date NOT NULL, content jsonb NOT NULL CHECK(jsonb_typeof(content)='object'),
 note text NOT NULL CHECK(length(note) BETWEEN 3 AND 200),
 author uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 published_by uuid, published_at timestamptz, withdrawn_by uuid, withdrawn_at timestamptz,
 CHECK((published_by IS NULL)=(published_at IS NULL)), CHECK((withdrawn_by IS NULL)=(withdrawn_at IS NULL))
);
-- @nullable: reward_plans.published_at
CREATE UNIQUE INDEX reward_plans_one_per_date ON smarter_private.reward_plans(kind,effective_on)
 WHERE published_at IS NOT NULL AND withdrawn_at IS NULL;
ALTER TABLE smarter_private.reward_switches ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_switches,smarter_private.reward_plans FROM PUBLIC,anon,authenticated,service_role;

-- What is saved is what was reviewed, and a date that has begun keeps the plan it had.
CREATE FUNCTION smarter_private.reward_plans_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE d date:=(now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF TG_OP='DELETE' OR ROW(NEW.id,NEW.kind,NEW.effective_on,NEW.content,NEW.note,NEW.author,NEW.created_at)
  IS DISTINCT FROM ROW(OLD.id,OLD.kind,OLD.effective_on,OLD.content,OLD.note,OLD.author,OLD.created_at)
  OR OLD.withdrawn_at IS NOT NULL OR (OLD.published_at IS NOT NULL AND NEW.published_at IS DISTINCT FROM OLD.published_at) THEN
  RAISE EXCEPTION 'A saved reward plan is never edited. Save a new one.' USING ERRCODE='22023'; END IF;
 IF (NEW.published_at IS DISTINCT FROM OLD.published_at OR OLD.published_at IS NOT NULL) AND OLD.effective_on<=d THEN
  RAISE EXCEPTION 'That reward date has already begun.' USING ERRCODE='22023'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER reward_plans_guard BEFORE UPDATE OR DELETE ON smarter_private.reward_plans
 FOR EACH ROW EXECUTE FUNCTION smarter_private.reward_plans_guard();

CREATE FUNCTION smarter_private.reward_on(which text) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT coalesce((SELECT enabled FROM smarter_private.reward_switches WHERE piece=which),true);
$fn$;
CREATE FUNCTION smarter_private.reward_plan(which text,d date) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT content FROM smarter_private.reward_plans WHERE kind=which AND effective_on<=d
  AND published_at IS NOT NULL AND withdrawn_at IS NULL ORDER BY effective_on DESC LIMIT 1;
$fn$;
-- Why a plan cannot be used, or null. Names items and missions only, so no plan can carry an amount.
CREATE FUNCTION smarter_private.reward_plan_problem(which text,content jsonb) RETURNS text
LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE ids text[];
BEGIN
 IF content IS NULL OR jsonb_typeof(content)<>'object' OR octet_length(content::text)>4096
  OR (SELECT count(*) FROM jsonb_object_keys(content))<>1 THEN RETURN 'invalid_plan'; END IF;
 IF which='missions' THEN
  IF jsonb_typeof(content->'off') IS DISTINCT FROM 'array' THEN RETURN 'invalid_plan'; END IF;
  RETURN CASE WHEN EXISTS(SELECT FROM jsonb_array_elements_text(content->'off') k
   WHERE NOT EXISTS(SELECT FROM smarter_private.reward_mission_switches s WHERE s.activity=k)) THEN 'unknown_mission' END;
 END IF;
 IF jsonb_typeof(content->'items') IS DISTINCT FROM 'array' THEN RETURN 'invalid_plan'; END IF;
 ids:=ARRAY(SELECT jsonb_array_elements_text(content->'items'));
 IF cardinality(ids)<>(CASE which WHEN 'calendar' THEN 30 ELSE 4 END) THEN RETURN 'wrong_item_count'; END IF;
 IF (SELECT count(DISTINCT k) FROM unnest(ids) k)<>cardinality(ids) THEN RETURN 'repeated_item'; END IF;
 IF which='chests' THEN
  RETURN CASE WHEN EXISTS(SELECT FROM unnest(ids) k WHERE NOT EXISTS(SELECT FROM smarter_private.daily_v1_items i
   WHERE i.id=k AND i.kind IN ('Permanent Cosmetic','Monthly Cosmetic') AND i.feature IS NULL AND i.duration_hours IS NULL)) THEN 'item_not_allowed' END;
 ELSIF which IS DISTINCT FROM 'calendar' THEN RETURN 'invalid_plan'; END IF;
 IF ids[30]<>'arena-record-30' OR EXISTS(SELECT FROM unnest(ids[1:29]) k WHERE NOT EXISTS(SELECT FROM smarter_private.daily_v1_items i
  WHERE i.id=k AND i.kind IN ('Arena Reward','Permanent Cosmetic','Passport Stamp'))) THEN RETURN 'item_not_allowed'; END IF;
 -- Table features cost Diamonds in the shop, so a plan may give away no more of any than the calendar does now.
 IF EXISTS(SELECT FROM smarter_private.daily_v1_items i WHERE i.feature IS NOT NULL GROUP BY i.feature
  HAVING coalesce(sum(i.quantity) FILTER(WHERE i.id=ANY(ids)),0)>
   coalesce(sum(i.quantity) FILTER(WHERE EXISTS(SELECT FROM smarter_private.reward_calendar c WHERE c.item=i.id)),0)) THEN
  RETURN 'too_many_table_features'; END IF;
 RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION smarter_private.reward_item(u uuid,n integer) RETURNS text
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT CASE WHEN NOT smarter_private.reward_on('extras') THEN 'stamp-'||(1+(n-1)%28) ELSE (
 SELECT item FROM (
 SELECT coalesce(smarter_private.reward_plan('calendar',(now() AT TIME ZONE 'America/Chicago')::date)->'items'->>(c.slot-1),c.item) AS item,0 priority
 FROM smarter_private.reward_calendar c WHERE c.slot=1+(n-1)%30
 UNION ALL
 SELECT i.id,1+((row_number() OVER (ORDER BY i.id)::bigint+n)%31)
 FROM smarter_private.daily_v1_items i WHERE i.kind='Arena Reward' AND (i.duration_hours IS NOT NULL OR i.feature IS NOT NULL)
 UNION ALL SELECT 'shelf-shelfgrid',50
 ) pool WHERE smarter_private.daily_v1_available(u,item) ORDER BY priority,item LIMIT 1) END;
$fn$;
-- A later day shows the plan of the first date it can be claimed on. Days received show their receipt.
CREATE OR REPLACE FUNCTION smarter_private.reward_calendar_state(u uuid,d date,n integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT jsonb_build_object('slot',1+(n-1)%30,
 'streak',smarter_private.reward_run(u,d)+smarter_private.daily_v1_checked_in(u,d)::int,
 'items',coalesce(jsonb_agg(coalesce(j.items[1],CASE WHEN c.slot=1+(n-1)%30 THEN smarter_private.reward_item(u,n) ELSE
  coalesce(smarter_private.reward_plan('calendar',d+greatest(0,c.slot-1-(n-1)%30))->'items'->>(c.slot-1),c.item) END) ORDER BY c.slot),'[]'::jsonb))
 FROM smarter_private.reward_calendar c LEFT JOIN smarter_private.daily_v1_days j ON
 j.user_id=u AND j.lane='arena' AND j.ordinal=n-1-(n-1)%30+c.slot;
$fn$;
-- A staff plan first, then the month's own set, then the original rotation.
CREATE OR REPLACE FUNCTION smarter_private.collection_set(d date) RETURNS text[]
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT coalesce(
  (SELECT array_agg(k ORDER BY n) FROM jsonb_array_elements_text(smarter_private.reward_plan('chests',d)->'items') WITH ORDINALITY p(k,n)),
  (SELECT s.items FROM smarter_private.reward_month_sets s
   WHERE s.starts<=d AND extract(month FROM s.starts)=extract(month FROM d) ORDER BY s.starts DESC LIMIT 1),
  (SELECT coalesce(array_agg(id ORDER BY rank),'{}') FROM (
   SELECT id, (row_number() OVER (ORDER BY id) + extract(month FROM d)::int * 3) % 8 AS rank
   FROM smarter_private.daily_v1_items WHERE kind='Permanent Cosmetic' AND feature IS NULL AND duration_hours IS NULL
  ) entries WHERE rank < 4))
$$;
CREATE OR REPLACE FUNCTION public.sp_daily_public_profile_cosmetics_v1(p_user_id uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(array_agg(DISTINCT item ORDER BY item),'{}'::text[]) FROM smarter_private.daily_v1_ownership
 WHERE user_id=p_user_id AND equipped_at IS NOT NULL AND (active_until IS NULL OR active_until>now())
 AND smarter_private.daily_v1_item_slot(item) IN ('frame','badge','pin');
$$;
-- A chest a member has earned waits while chests are off; it is not lost.
DO $patch$
DECLARE def text:=pg_get_functiondef('public.sp_reward_collection(text,text,text)'::regprocedure);
 anchor constant text:='AND a.reward_date<=d AND 1+(a.ordinal-1)%30 IN (7,14,21,28,30)';
BEGIN
 IF (length(def)-length(replace(def,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'The chest days are not where they were'; END IF;
 EXECUTE replace(def,anchor,'AND smarter_private.reward_on(''chests'') AND a.reward_date<=d AND 1+(a.ordinal-1)%30 IN (3,7,14,21,28,30)');
END $patch$;
CREATE OR REPLACE FUNCTION smarter_private.reward_mission_open(kind text,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT coalesce((SELECT enabled AND d>=starts_on FROM smarter_private.reward_mission_switches WHERE activity=kind),false)
  AND NOT coalesce(smarter_private.reward_plan('missions',d)->'off' ? kind,false);
$fn$;
-- Every mission step is written here first. What was finished before the switch still settles.
CREATE FUNCTION smarter_private.reward_missions_gate() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
 IF NOT smarter_private.reward_on('missions') THEN
  RAISE EXCEPTION 'Daily Missions are paused' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER reward_missions_gate BEFORE INSERT OR UPDATE ON smarter_private.reward_practice
 FOR EACH ROW EXECUTE FUNCTION smarter_private.reward_missions_gate();

CREATE FUNCTION public.sp_reward_desk_v1(p_action text DEFAULT 'status',p_input jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE u uuid:=auth.uid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date;
 p smarter_private.reward_plans; problem text; which text:=p_input->>'kind'; start date;
BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='28000'; END IF;
 IF public.fn_is_platform_admin() IS NOT TRUE OR public.fn_caller_session_is_live() IS NOT TRUE THEN
  RAISE EXCEPTION 'Platform staff required' USING ERRCODE='42501'; END IF;
 IF p_action='switch' THEN
  IF jsonb_typeof(p_input->'on') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Choose on or off' USING ERRCODE='22023'; END IF;
  UPDATE smarter_private.reward_switches SET enabled=(p_input->>'on')::boolean,changed_by=u,changed_at=now()
   WHERE piece=p_input->>'piece' AND enabled IS DISTINCT FROM (p_input->>'on')::boolean;
  IF FOUND THEN
   INSERT INTO smarter_private.reward_event_audit(actor,subject,action)
    VALUES(u,md5('reward_switch:'||(p_input->>'piece'))::uuid,'switch '||(p_input->>'piece')||CASE WHEN (p_input->>'on')::boolean THEN ' on' ELSE ' off' END);
  ELSIF NOT EXISTS(SELECT FROM smarter_private.reward_switches WHERE piece=p_input->>'piece') THEN
   RAISE EXCEPTION 'Unknown switch' USING ERRCODE='22023';
  END IF;
 ELSIF p_action='propose' THEN
  start:=(p_input->>'starts')::date;
  problem:=CASE WHEN start IS NULL OR start NOT BETWEEN d+1 AND d+365 THEN 'date_must_be_ahead'
   ELSE smarter_private.reward_plan_problem(which,p_input->'content') END;
  IF problem IS NOT NULL THEN RETURN jsonb_build_object('error',problem); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('reward_plan:'||which,0));
  -- A retry after a lost reply finds the plan it saved.
  SELECT * INTO p FROM smarter_private.reward_plans r WHERE r.kind=which AND r.effective_on=start
   AND r.content=p_input->'content' AND r.author=u AND r.withdrawn_at IS NULL LIMIT 1;
  IF NOT FOUND THEN
   IF (SELECT count(*) FROM smarter_private.reward_plans r WHERE r.published_at IS NULL AND r.withdrawn_at IS NULL AND r.effective_on>d)>=20 THEN
    RETURN jsonb_build_object('error','too_many_drafts'); END IF;
   INSERT INTO smarter_private.reward_plans(kind,effective_on,content,note,author)
    VALUES(which,start,p_input->'content',btrim(p_input->>'note'),u) RETURNING * INTO p;
   INSERT INTO smarter_private.reward_event_audit(actor,subject,action) VALUES(u,p.id,'draft '||which||' '||start);
  END IF;
 ELSIF p_action IN ('publish','withdraw') THEN
  SELECT * INTO p FROM smarter_private.reward_plans r WHERE r.id=(p_input->>'id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','plan_changed'); END IF;
  IF p_action='publish' AND p.published_at IS NULL AND p.withdrawn_at IS NULL THEN
   problem:=CASE WHEN p.effective_on<=d THEN 'date_must_be_ahead' ELSE smarter_private.reward_plan_problem(p.kind,p.content) END;
   IF problem IS NULL AND EXISTS(SELECT FROM smarter_private.reward_plans r WHERE r.kind=p.kind AND r.effective_on=p.effective_on
     AND r.published_at IS NOT NULL AND r.withdrawn_at IS NULL) THEN problem:='date_already_planned'; END IF;
   IF problem IS NOT NULL THEN RETURN jsonb_build_object('error',problem); END IF;
   UPDATE smarter_private.reward_plans SET published_by=u,published_at=now() WHERE id=p.id;
   INSERT INTO smarter_private.reward_event_audit(actor,subject,action) VALUES(u,p.id,'publish '||p.kind||' '||p.effective_on);
  ELSIF p_action='withdraw' AND p.withdrawn_at IS NULL THEN
   IF p.published_at IS NOT NULL AND p.effective_on<=d THEN RETURN jsonb_build_object('error','date_already_begun'); END IF;
   UPDATE smarter_private.reward_plans SET withdrawn_by=u,withdrawn_at=now() WHERE id=p.id;
   INSERT INTO smarter_private.reward_event_audit(actor,subject,action) VALUES(u,p.id,'withdraw '||p.kind||' '||p.effective_on);
  END IF;
 ELSIF p_action IS DISTINCT FROM 'status' THEN RAISE EXCEPTION 'Unknown action' USING ERRCODE='22023';
 END IF;
 RETURN jsonb_build_object('today',d,
  'switches',(SELECT jsonb_object_agg(piece,enabled) FROM smarter_private.reward_switches),
  'calendar',(SELECT jsonb_agg(jsonb_build_object('item',coalesce(smarter_private.reward_plan('calendar',d)->'items'->>(c.slot-1),c.item),
    'free',c.free,'vip',c.vip) ORDER BY c.slot) FROM smarter_private.reward_calendar c),
  'chests',smarter_private.collection_set(d),
  'missions',(SELECT jsonb_object_agg(s.activity,smarter_private.reward_mission_open(s.activity,greatest(d,s.starts_on))) FROM smarter_private.reward_mission_switches s),
  'items',(SELECT jsonb_agg(jsonb_build_object('id',i.id,'label',i.label,'kind',i.kind) ORDER BY i.kind,i.label) FROM smarter_private.daily_v1_items i
    WHERE i.kind IN ('Arena Reward','Permanent Cosmetic','Monthly Cosmetic','Passport Stamp')),
  'plans',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'starts',r.effective_on,'content',r.content,'note',r.note,
    'published',r.published_at IS NOT NULL,'begun',r.effective_on<=d,'mine',r.author=u) ORDER BY r.effective_on,r.created_at),'[]')
    FROM smarter_private.reward_plans r WHERE r.withdrawn_at IS NULL AND (r.effective_on>d OR r.published_at IS NOT NULL AND r.effective_on>d-60)));
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_on(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_plan(text,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_plan_problem(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_plans_guard() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_missions_gate() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_item(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_calendar_state(uuid,date,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.collection_set(date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_mission_open(text,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.sp_reward_desk_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.sp_reward_desk_v1(text,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.sp_daily_public_profile_cosmetics_v1(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sp_daily_public_profile_cosmetics_v1(uuid) TO service_role;

-- @probe-exempt: smarter_private.reward_plans_guard trigger function on reward_plans, driven by scripts/ci/test-reward-return-postgres.mjs
-- @probe-exempt: smarter_private.reward_missions_gate trigger function on reward_practice, driven by scripts/ci/test-reward-return-postgres.mjs
-- @probe-for: public.sp_reward_desk_v1
-- @probe-for: smarter_private.reward_item
-- @probe-for: smarter_private.reward_calendar_state
-- @probe-for: smarter_private.collection_set
-- @probe-for: public.sp_daily_public_profile_cosmetics_v1
-- @probe-for: public.sp_reward_collection
-- @probe-for: smarter_private.reward_mission_open
DO $probe$
DECLARE nobody uuid:=gen_random_uuid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date; was text[]; items jsonb;
BEGIN
 IF smarter_private.reward_plan('calendar',d) IS NOT NULL THEN RAISE EXCEPTION 'No plan is published yet'; END IF;
 -- A copy of the schema holds no catalogue, so what the catalogue decides is checked where there is one.
 IF EXISTS(SELECT FROM smarter_private.reward_calendar) THEN
 IF cardinality(smarter_private.collection_set(d))<>4 THEN RAISE EXCEPTION 'This week keeps its four pieces'; END IF;
 IF smarter_private.collection_set('2027-01-15') IS DISTINCT FROM (SELECT m.items FROM smarter_private.reward_month_sets m WHERE m.starts='2027-01-01')
  OR public.sp_daily_public_profile_cosmetics_v1(nobody) IS DISTINCT FROM '{}'::text[] THEN
  RAISE EXCEPTION 'A month keeps its own set until staff plan another'; END IF;
 was:=ARRAY(SELECT c.item FROM smarter_private.reward_calendar c ORDER BY c.slot);
 IF smarter_private.reward_calendar_state(nobody,d,1)->'items' IS DISTINCT FROM to_jsonb(was) THEN
  RAISE EXCEPTION 'The calendar must not change when plans are installed'; END IF;
 IF smarter_private.reward_plan_problem('calendar',jsonb_build_object('items',was)) IS NOT NULL
  OR smarter_private.reward_plan_problem('calendar',jsonb_build_object('items',was,'free',1000)) IS DISTINCT FROM 'invalid_plan' THEN
  RAISE EXCEPTION 'A plan carries items and nothing else'; END IF;
 END IF;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',nobody)::text,true),
  set_config('request.jwt.claim.sub',nobody::text,true);
 BEGIN
  PERFORM public.sp_reward_desk_v1('status');
  RAISE EXCEPTION 'A player opened the staff desk';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF public.sp_reward_collection()->>'error' IS DISTINCT FROM 'member_required' THEN RAISE EXCEPTION 'An unknown member reached the collection'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
