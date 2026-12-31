-- 20261231064117_reward_streak_marks_club_crests_and_reminders.sql
-- After day 30 nothing marked a long streak until day 100, a club had nothing to reach
-- together, and a player who wanted a reminder could only get one by already having the
-- page open. Adds marks at 90 and 180 days in a row, a weekly club goal with a crest for
-- everyone who took part, and two reminders that are off until the player picks an hour.
-- Keepsakes and notices only: nothing here can pay, spend or raise a Diamond.
-- @live-proof: (SELECT count(*)=3 FROM smarter_private.daily_v1_items WHERE id IN ('streak-record-90','streak-record-180','club-crest') AND feature IS NULL)
-- @live-proof: has_function_privilege('authenticated','public.sp_reward_return_v1(text,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.sp_reward_return_v1(text,jsonb)','EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.reward_send_reminders(timestamptz)','EXECUTE') AND EXISTS(SELECT FROM cron.job WHERE jobname='daily-reward-reminders-hourly' AND active)
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
INSERT INTO smarter_private.daily_v1_items(id,label,kind,art) VALUES
 ('streak-record-90','90 Days In A Row','Engraved Recognition','honor60'),
 ('streak-record-180','180 Days In A Row','Engraved Recognition','honor100'),
 ('club-crest','Club Week Crest','Club Collectible','honorannual');

-- One row per club and week, written the first time a member looks, so the goal cannot move mid-week.
CREATE TABLE smarter_private.reward_club_weeks(
 club_id uuid NOT NULL, week_on date NOT NULL CHECK(extract(isodow FROM week_on)=1),
 goal integer NOT NULL CHECK(goal>=3), reached_at timestamptz,
 PRIMARY KEY(club_id,week_on)
);
CREATE TABLE smarter_private.reward_club_crests(
 user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id),
 club_id uuid NOT NULL, week_on date NOT NULL, claimed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,club_id,week_on),
 FOREIGN KEY(club_id,week_on) REFERENCES smarter_private.reward_club_weeks(club_id,week_on)
);
CREATE INDEX reward_club_crests_week ON smarter_private.reward_club_crests(club_id,week_on);
-- Who opened the reward page on a reward date. A date and an account, nothing else.
CREATE TABLE smarter_private.reward_opens(
 reward_date date NOT NULL, user_id uuid NOT NULL, PRIMARY KEY(reward_date,user_id)
);
CREATE TABLE smarter_private.reward_reminders(
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 ready_hour smallint CHECK(ready_hour BETWEEN 0 AND 23), streak_hour smallint CHECK(streak_hour BETWEEN 0 AND 23),
 tz text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE smarter_private.reward_reminder_sends(
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, reward_date date NOT NULL,
 kind text NOT NULL CHECK(kind IN ('ready','streak')), notification_id uuid,
 sent_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,reward_date,kind)
);
ALTER TABLE smarter_private.reward_club_weeks ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_club_crests ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_opens ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_reminder_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_club_weeks,smarter_private.reward_club_crests,smarter_private.reward_opens,
 smarter_private.reward_reminders,smarter_private.reward_reminder_sends FROM PUBLIC,anon,authenticated,service_role;

-- The longest run of dates in a row this member has ever checked in for. A protected date holds a run and adds nothing.
CREATE FUNCTION smarter_private.reward_best_run(u uuid) RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $fn$
 WITH history AS (
  SELECT j.reward_date dt,true checked FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND
   (j.lane='arena' OR (j.lane='hub' AND (j.diamonds>0 OR j.funding_reason IS NOT NULL OR j.reward_date<(SELECT effective_on FROM smarter_private.daily_v1_reward_terms WHERE version=4))))
  UNION ALL SELECT f.missed_on,false FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u
 ), islands AS (SELECT dt,bool_or(checked) counted,dt-(row_number() OVER(ORDER BY dt))::int grp FROM history GROUP BY dt)
 SELECT coalesce(max(n),0)::int FROM (SELECT count(*) FILTER(WHERE counted) n FROM islands GROUP BY grp) runs;
$fn$;
-- Current members of the club who claimed an Arena check-in that week, on or after the day they joined.
CREATE FUNCTION smarter_private.reward_club_took_part(club uuid,week date) RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT m.user_id FROM public.club_members m WHERE m.club_id=club AND coalesce(m.is_active,true)
  AND coalesce(m.status,'active')='active' AND m.departed_at IS NULL
  AND EXISTS(SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=m.user_id AND j.lane='arena'
   AND j.reward_date BETWEEN week AND week+6 AND j.reward_date>=coalesce((m.joined_at AT TIME ZONE 'America/Chicago')::date,week));
$fn$;
-- A tenth more members than last week, at least three, and never more than the club has.
CREATE FUNCTION smarter_private.reward_club_goal(club uuid,week date) RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT CASE WHEN members>=3 THEN least(members,greatest(3,ceil(before*1.1)))::int END FROM (
  SELECT (SELECT count(*) FROM public.club_members m JOIN smarter_private.daily_v1_members e ON e.user_id=m.user_id WHERE m.club_id=club
    AND coalesce(m.is_active,true) AND coalesce(m.status,'active')='active' AND m.departed_at IS NULL) members,
   (SELECT count(*) FROM smarter_private.reward_club_took_part(club,week-7)) before) c;
$fn$;

-- One bounded pass each hour. A row in reward_reminder_sends is written before the notice, so a repeat sends nothing.
CREATE FUNCTION smarter_private.reward_send_reminders(at timestamptz DEFAULT now()) RETURNS integer
LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE r record; d date:=(at AT TIME ZONE 'America/Chicago')::date; which text; run integer; note uuid; sent integer:=0;
BEGIN
 IF NOT smarter_private.reward_on('reminders') OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_rollout WHERE mode='active') THEN RETURN 0; END IF;
 FOR r IN SELECT m.user_id,m.ready_hour IS NOT DISTINCT FROM extract(hour FROM at AT TIME ZONE m.tz)::int AS ready,
   m.streak_hour IS NOT DISTINCT FROM extract(hour FROM at AT TIME ZONE m.tz)::int AS streak FROM smarter_private.reward_reminders m
  WHERE extract(hour FROM at AT TIME ZONE m.tz)::int IN (m.ready_hour,m.streak_hour) ORDER BY m.user_id LIMIT 5000 LOOP
  CONTINUE WHEN smarter_private.daily_v1_checked_in(r.user_id,d) OR NOT smarter_private.daily_v1_uses_program(r.user_id,d)
   OR NOT smarter_private.reward_arena_date(r.user_id,d);
  run:=smarter_private.reward_run(r.user_id,d);
  which:=CASE WHEN r.streak AND run>=2 THEN 'streak' WHEN r.ready THEN 'ready' END;
  CONTINUE WHEN which IS NULL;
  INSERT INTO smarter_private.reward_reminder_sends(user_id,reward_date,kind) VALUES(r.user_id,d,which) ON CONFLICT DO NOTHING;
  CONTINUE WHEN NOT FOUND;
  note:=NULL;
  INSERT INTO public.notifications(user_id,type,title,message,link,action_url,read,is_read,data)
  VALUES(r.user_id,'daily_challenge',CASE which WHEN 'streak' THEN 'Your '||run||' Day Streak Ends Tonight' ELSE 'Your Daily Reward Is Ready' END,
   CASE which WHEN 'streak' THEN 'Check In Before Midnight Central To Keep It.' ELSE 'Today’s Check-In Is Waiting For You In Club Arena.' END,
   '/hub/club-arena/bonuses','/hub/club-arena/bonuses',false,false,
   jsonb_build_object('source','club_arena_daily_rewards','kind',which,'reward_date',d)) RETURNING id INTO note;
  UPDATE smarter_private.reward_reminder_sends SET notification_id=note WHERE user_id=r.user_id AND reward_date=d AND kind=which;
  sent:=sent+1;
 END LOOP;
 RETURN sent;
END $fn$;
-- Once claimed there is nothing left to remind about: take the notice down and stop a push still waiting.
CREATE FUNCTION smarter_private.reward_reminder_done() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE notes uuid[];
BEGIN
 SELECT array_agg(notification_id) INTO notes FROM smarter_private.reward_reminder_sends
  WHERE user_id=NEW.user_id AND reward_date=NEW.reward_date AND notification_id IS NOT NULL;
 IF notes IS NULL THEN RETURN NULL; END IF;
 UPDATE public.push_outbox SET status='skipped',failure_reason='reward_claimed'
  WHERE recipient_user_id=NEW.user_id AND status='pending' AND related_entity_id=ANY(notes);
 DELETE FROM public.notifications WHERE id=ANY(notes) AND user_id=NEW.user_id;
 RETURN NULL;
EXCEPTION WHEN OTHERS THEN
 -- A check-in is never refused because its reminder could not be taken down.
 RAISE WARNING 'Reward reminder was not removed (%)',SQLSTATE;
 RETURN NULL;
END $fn$;
CREATE TRIGGER reward_reminder_done AFTER INSERT ON smarter_private.daily_v1_days
 FOR EACH ROW WHEN (NEW.lane='arena') EXECUTE FUNCTION smarter_private.reward_reminder_done();

CREATE FUNCTION public.sp_reward_return_v1(p_action text DEFAULT 'status',p_input jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE u uuid:=auth.uid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date; week date:=d-(extract(isodow FROM d)::int-1);
 best integer; mark text; c record; w smarter_private.reward_club_weeks; clubs jsonb:='[]'; took integer; mine boolean; part jsonb;
 h smarter_private.reward_reminders; zone text;
BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='28000'; END IF;
 IF p_action IS NULL OR p_action NOT IN ('status','mark','crest','remind') OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
  OR octet_length(p_input::text)>512 THEN RAISE EXCEPTION 'Unknown action' USING ERRCODE='22023'; END IF;
 IF NOT smarter_private.daily_v1_uses_program(u,d) THEN RETURN jsonb_build_object('error','member_required'); END IF;
 IF p_action IN ('mark','crest') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0));
  IF NOT EXISTS(SELECT FROM smarter_private.daily_v1_rollout WHERE mode='active') OR
   NOT EXISTS(SELECT FROM smarter_private.daily_v1_members WHERE user_id=u) THEN RETURN jsonb_build_object('error','not_available'); END IF;
 END IF;
 best:=smarter_private.reward_best_run(u);
 IF p_action='mark' THEN
  mark:=CASE p_input->>'days' WHEN '90' THEN 'streak-record-90' WHEN '180' THEN 'streak-record-180' END;
  IF mark IS NULL OR best<(p_input->>'days')::int THEN RETURN jsonb_build_object('error','not_reached'); END IF;
  IF NOT EXISTS(SELECT FROM smarter_private.daily_v1_ownership WHERE user_id=u AND item=mark) THEN
   PERFORM smarter_private.daily_v1_add_item(u,mark,d); END IF;
 ELSIF p_action='crest' THEN
  -- Paused goals keep what was already earned; only new weeks stop.
  SELECT * INTO w FROM smarter_private.reward_club_weeks x WHERE x.club_id=(p_input->>'club')::uuid AND x.week_on=(p_input->>'week')::date FOR UPDATE;
  IF NOT FOUND OR d>w.week_on+20 OR NOT EXISTS(SELECT FROM smarter_private.reward_club_took_part(w.club_id,w.week_on) t WHERE t=u)
   OR (w.reached_at IS NULL AND (SELECT count(*) FROM smarter_private.reward_club_took_part(w.club_id,w.week_on))<w.goal) THEN
   RETURN jsonb_build_object('error','not_reached'); END IF;
  INSERT INTO smarter_private.reward_club_crests(user_id,club_id,week_on) VALUES(u,w.club_id,w.week_on) ON CONFLICT DO NOTHING;
  IF FOUND THEN
   UPDATE smarter_private.reward_club_weeks SET reached_at=now() WHERE club_id=w.club_id AND week_on=w.week_on AND reached_at IS NULL;
   PERFORM smarter_private.daily_v1_add_item(u,'club-crest',d); END IF;
 ELSIF p_action='remind' THEN
  zone:=p_input->>'tz';
  IF zone IS NULL OR NOT EXISTS(SELECT FROM pg_catalog.pg_timezone_names WHERE name=zone)
   OR NOT coalesce((p_input->>'ready')::int BETWEEN 0 AND 23,true) OR NOT coalesce((p_input->>'streak')::int BETWEEN 0 AND 23,true) THEN
   RETURN jsonb_build_object('error','invalid_hour'); END IF;
  IF p_input->>'ready' IS NULL AND p_input->>'streak' IS NULL THEN DELETE FROM smarter_private.reward_reminders WHERE user_id=u;
  ELSE INSERT INTO smarter_private.reward_reminders(user_id,ready_hour,streak_hour,tz) VALUES(u,(p_input->>'ready')::smallint,(p_input->>'streak')::smallint,zone)
   ON CONFLICT(user_id) DO UPDATE SET ready_hour=excluded.ready_hour,streak_hour=excluded.streak_hour,tz=excluded.tz,updated_at=now();
  END IF;
 ELSE
  INSERT INTO smarter_private.reward_opens(reward_date,user_id) VALUES(d,u) ON CONFLICT DO NOTHING;
 END IF;
 FOR c IN SELECT m.club_id,k.name FROM public.club_members m JOIN public.clubs k ON k.id=m.club_id WHERE m.user_id=u
   AND coalesce(m.is_active,true) AND coalesce(m.status,'active')='active' AND m.departed_at IS NULL ORDER BY k.name,k.id LIMIT 10 LOOP
  IF smarter_private.reward_on('club_goals') AND NOT EXISTS(SELECT FROM smarter_private.reward_club_weeks x WHERE x.club_id=c.club_id AND x.week_on=week) THEN
   INSERT INTO smarter_private.reward_club_weeks(club_id,week_on,goal) SELECT c.club_id,week,g FROM smarter_private.reward_club_goal(c.club_id,week) g
    WHERE g IS NOT NULL ON CONFLICT DO NOTHING;
  END IF;
  FOR w IN SELECT * FROM smarter_private.reward_club_weeks x WHERE x.club_id=c.club_id AND x.week_on BETWEEN d-20 AND week ORDER BY x.week_on DESC LOOP
   CONTINUE WHEN w.week_on=week AND NOT smarter_private.reward_on('club_goals') AND w.reached_at IS NULL;
   SELECT count(*),coalesce(bool_or(t=u),false) INTO took,mine FROM smarter_private.reward_club_took_part(c.club_id,w.week_on) t;
   IF w.reached_at IS NULL AND took>=w.goal THEN
    UPDATE smarter_private.reward_club_weeks SET reached_at=now() WHERE club_id=w.club_id AND week_on=w.week_on AND reached_at IS NULL;
    w.reached_at:=now();
   END IF;
   part:=jsonb_build_object('club',c.club_id,'name',c.name,'week',w.week_on,'ends',w.week_on+6,'goal',w.goal,'count',took,'mine',mine,
    'reached',w.reached_at IS NOT NULL,'claimed',EXISTS(SELECT FROM smarter_private.reward_club_crests x WHERE x.user_id=u AND x.club_id=w.club_id AND x.week_on=w.week_on));
   -- A finished week is shown only while it still holds something for this member.
   IF w.week_on=week OR (mine AND w.reached_at IS NOT NULL AND NOT (part->>'claimed')::boolean) THEN clubs:=clubs||part; END IF;
  END LOOP;
 END LOOP;
 SELECT * INTO h FROM smarter_private.reward_reminders WHERE user_id=u;
 RETURN jsonb_build_object('today',d,'switches',(SELECT jsonb_object_agg(piece,enabled) FROM smarter_private.reward_switches),
  'best',best,'marks',(SELECT jsonb_agg(jsonb_build_object('item','streak-record-'||n,'days',n,'reached',best>=n,
    'owned',EXISTS(SELECT FROM smarter_private.daily_v1_ownership o WHERE o.user_id=u AND o.item='streak-record-'||n)) ORDER BY n) FROM unnest(ARRAY[90,180]) n),
  'clubs',clubs,'crests',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT k.name,a.week_on AS week FROM smarter_private.reward_club_crests a
    LEFT JOIN public.clubs k ON k.id=a.club_id WHERE a.user_id=u ORDER BY a.week_on DESC,k.name LIMIT 26) x),
  'reminders',jsonb_build_object('ready',h.ready_hour,'streak',h.streak_hour,'tz',h.tz));
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_best_run(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_club_took_part(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_club_goal(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_send_reminders(timestamptz) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_reminder_done() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.sp_reward_return_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.sp_reward_return_v1(text,jsonb) TO authenticated;

-- periodic-work: the reminder is the product. A player picks the hour and is told once at it; nothing upstream failed and nothing is repaired.
-- Hourly because players choose the hour. Minute 21 is the quietest of the hour, outside the hourly break.
SELECT cron.schedule('daily-reward-reminders-hourly','21 * * * *',
 $job$DO $body$ BEGIN IF pg_try_advisory_xact_lock(hashtext('daily-reward-reminders-hourly')) THEN SET LOCAL statement_timeout='60s'; PERFORM smarter_private.reward_send_reminders(); END IF; END $body$;$job$);

-- @probe-for: public.sp_reward_return_v1
-- @probe-for: smarter_private.reward_send_reminders
-- @probe-for: smarter_private.reward_best_run
-- @probe-for: smarter_private.reward_club_goal
-- @probe-for: smarter_private.reward_club_took_part
-- @probe-exempt: smarter_private.reward_reminder_done trigger function on daily_v1_days, driven through real claims by scripts/ci/test-reward-return-postgres.mjs
DO $probe$
DECLARE nobody uuid:=gen_random_uuid(); week date:=date_trunc('week',now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF smarter_private.reward_send_reminders() IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Nobody has asked for a reminder yet'; END IF;
 IF smarter_private.reward_best_run(nobody) IS DISTINCT FROM 0 OR smarter_private.reward_club_goal(nobody,week) IS NOT NULL
  OR EXISTS(SELECT FROM smarter_private.reward_club_took_part(nobody,week)) THEN RAISE EXCEPTION 'An unknown member or club has no progress'; END IF;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',nobody)::text,true),
  set_config('request.jwt.claim.sub',nobody::text,true);
 IF public.sp_reward_return_v1('mark','{"days":90}')->>'error' IS DISTINCT FROM 'member_required' THEN
  RAISE EXCEPTION 'An unknown member reached streak marks'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
