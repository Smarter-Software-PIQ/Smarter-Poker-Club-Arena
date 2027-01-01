-- 20261231040911_daily_missions_review_the_players_own_hand_statistics_and_cl.sql
-- Daily Missions only offered the same four fixed exercises. The first mission
-- of the day is now, when the player has the records for it, about their own
-- game: a hand they played, their own statistics, or the result of an event at
-- their club. The question and the right answer are written by the server from
-- its own records once per reward date; a player's answer is checked here.
-- The drill offered beside mission three is picked from a measured weakness
-- when enough hands are behind it. Diamonds, limits, three missions a day,
-- two to settle, one swap and existing receipts are unchanged.
-- Opens two reward dates after install so an older open page never meets an
-- activity it cannot draw. Each kind has its own switch.
-- @replaces-md5: smarter_private.reward_tasks(uuid,date)=8ec7e845012f468c00422eb54b383887
-- @replaces-md5: smarter_private.reward_step(uuid,date,integer,text,boolean)=b0a687ce3b8f169307fa1a1ca75705a8
-- @live-proof: position('reward_brief' in pg_get_functiondef('smarter_private.reward_tasks(uuid,date)'::regprocedure))>0 AND NOT has_function_privilege('authenticated','smarter_private.reward_brief(uuid,date)','EXECUTE')
-- @live-proof: position('incorrect_answer' in pg_get_functiondef('smarter_private.reward_step(uuid,date,integer,text,boolean)'::regprocedure))>0
-- @live-proof: (SELECT count(*)=4 FROM smarter_private.reward_mission_switches) AND NOT has_table_privilege('authenticated','smarter_private.reward_mission_briefs','SELECT')
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $guard$
BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='smarter_private.reward_tasks(uuid,date)'::regprocedure) IS DISTINCT FROM '5c1b4ff599986cf6f85429202afbf644'
 OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='smarter_private.reward_step(uuid,date,integer,text,boolean)'::regprocedure) IS DISTINCT FROM '58af55aec779a19672466f1d66a2b9bb' THEN
  RAISE EXCEPTION 'Review current mission definitions before adding personal missions';
 END IF;
END $guard$;

CREATE TABLE smarter_private.reward_mission_switches(
 activity text PRIMARY KEY CHECK (activity IN ('hand','stats','club','focus')),
 starts_on date NOT NULL,
 enabled boolean NOT NULL DEFAULT true
);
INSERT INTO smarter_private.reward_mission_switches(activity,starts_on)
 SELECT k,(now() AT TIME ZONE 'America/Chicago')::date+2 FROM unnest(ARRAY['hand','stats','club','focus']) k;

-- One row per player and reward date: what was asked, the right answers, and the drill pick.
CREATE TABLE smarter_private.reward_mission_briefs(
 user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id),
 reward_date date NOT NULL,
 personal jsonb,
 focus jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,reward_date)
);
ALTER TABLE smarter_private.reward_mission_switches ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_mission_briefs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_mission_switches,smarter_private.reward_mission_briefs FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE smarter_private.reward_practice
 DROP CONSTRAINT reward_practice_activity_check,
 ADD CONSTRAINT reward_practice_activity_check CHECK (activity IN ('replay','practice','lesson','odds','hand','stats','club')) NOT VALID;
ALTER TABLE smarter_private.reward_practice VALIDATE CONSTRAINT reward_practice_activity_check;

CREATE FUNCTION smarter_private.reward_mission_open(kind text,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT coalesce((SELECT enabled AND d>=starts_on FROM smarter_private.reward_mission_switches WHERE activity=kind),false);
$fn$;

-- Reads at most the player's newest 500 hands of the last 90 days, once per reward date.
CREATE FUNCTION smarter_private.reward_brief_from_hands(u uuid,d date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $fn$
 WITH h AS MATERIALIZED (
  SELECT f.hand_id,f.played_at,f.game_variant,f.players_dealt,f.position,f.net,f.net_bb,f.returned,f.vpip,f.pfr,
   f.faced_three_bet,f.folded_to_three_bet,f.three_bet,f.three_bet_opportunity,f.saw_flop,f.went_to_showdown
  FROM public.ca_hand_facts f WHERE f.user_id=u AND f.played_at>now()-interval '90 days'
  ORDER BY f.played_at DESC LIMIT 500
 ), hand AS (
  -- The newest six days: every player can still open the whole action. The biggest swing not asked about before.
  SELECT h.* FROM h WHERE smarter_private.reward_mission_open('hand',d)
   AND h.played_at>now()-interval '6 days' AND h.vpip AND h.saw_flop AND h.players_dealt>=3 AND h.position<>''
   AND (h.went_to_showdown OR h.net>0 OR coalesce(h.returned,0)=0)
   AND EXISTS(SELECT FROM public.hand_history hh WHERE hh.id=h.hand_id)
   AND NOT EXISTS(SELECT FROM smarter_private.reward_mission_briefs b WHERE b.user_id=u AND b.personal->>'ref'=h.hand_id::text)
  ORDER BY abs(h.net_bb) DESC NULLS LAST,h.hand_id LIMIT 1
 ), seats AS (
  SELECT position,count(*)::int AS hands,
   round(100.0*count(*) FILTER(WHERE vpip)/count(*))::int AS played,
   round(100.0*count(*) FILTER(WHERE pfr)/count(*))::int AS raised
  FROM h WHERE smarter_private.reward_mission_open('stats',d) AND players_dealt>=3 AND position<>''
  GROUP BY position HAVING count(*)>=20 ORDER BY count(*) DESC,position LIMIT 6
 ), widest AS (
  SELECT 'loosest' AS q,1 AS n,(SELECT min(position) FROM seats WHERE played=(SELECT max(played) FROM seats) HAVING count(*)=1) AS answer
  UNION ALL
  SELECT 'raiser',2,(SELECT min(position) FROM seats WHERE raised=(SELECT max(raised) FROM seats) HAVING count(*)=1)
 ), holdem AS (
  SELECT count(*) AS hands,
   100.0*count(*) FILTER(WHERE vpip)/nullif(count(*),0) AS vpip,
   100.0*count(*) FILTER(WHERE pfr)/nullif(count(*),0) AS pfr,
   count(*) FILTER(WHERE faced_three_bet) AS f3n,
   100.0*count(*) FILTER(WHERE folded_to_three_bet)/nullif(count(*) FILTER(WHERE faced_three_bet),0) AS f3,
   count(*) FILTER(WHERE three_bet_opportunity) AS tbn,
   100.0*count(*) FILTER(WHERE three_bet AND three_bet_opportunity)/nullif(count(*) FILTER(WHERE three_bet_opportunity),0) AS tb,
   count(*) FILTER(WHERE saw_flop) AS sdn,
   100.0*count(*) FILTER(WHERE went_to_showdown AND saw_flop)/nullif(count(*) FILTER(WHERE saw_flop),0) AS sd
  FROM h WHERE smarter_private.reward_mission_open('focus',d) AND game_variant='nlh' AND players_dealt>=5
 ), leaks AS (
  -- The Smarter HUD's own rules and samples (detectLeaks.ts), for the rates these records hold.
  SELECT l.* FROM holdem s CROSS JOIN LATERAL (VALUES
   ('vpipHigh','cash-001',s.hands,s.vpip,24.0,NULL::numeric,(s.vpip-24)/12,300),
   ('passivePreflop','cash-001',s.hands,s.pfr,18.0,s.vpip,(s.vpip-s.pfr)/16,300),
   ('foldToThreeBetHigh','cash-007',s.f3n,s.f3,55.0,NULL,(s.f3-55)/13,40),
   ('threeBetLow','cash-007',s.tbn,s.tb,7.0,NULL,(7-s.tb)/3.5,150),
   ('showdownHigh','cash-005',s.sdn,s.sd,27.0,NULL,(s.sd-27)/8,100),
   ('showdownLow','adv-012',s.sdn,s.sd,27.0,NULL,(27-s.sd)/8,100)
  ) l(leak,game,sample,value,typical,against,score,needs)
  WHERE s.hands>=300 AND l.sample>=l.needs AND l.score>=1
 ), pick AS (
  -- A drill already used in the last week gives way to the next weakness, then to the normal rotation.
  SELECT l.* FROM leaks l WHERE NOT EXISTS(SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u
   AND a.reward_date>=d-7 AND a.owner='training' AND split_part(a.source_ref,':',2)=l.game)
  ORDER BY l.score DESC,l.leak LIMIT 1
 )
 SELECT jsonb_strip_nulls(jsonb_build_object(
  'hand',(SELECT jsonb_build_object('kind','hand','ref',hand_id,'at',played_at,'steps',jsonb_build_array(
    jsonb_build_object('question','position','options',jsonb_build_array('BTN','SB','BB','other'),
     'answer',CASE WHEN position IN ('BTN','SB','BB') THEN position ELSE 'other' END),
    jsonb_build_object('question','ending','options',jsonb_build_array('showdown','won','folded'),
     'answer',CASE WHEN went_to_showdown THEN 'showdown' WHEN net>0 THEN 'won' ELSE 'folded' END))) FROM hand),
  'stats',(SELECT jsonb_build_object('kind','stats','ref','stats:'||d,'hands',(SELECT count(*) FROM h),
    'table',(SELECT jsonb_agg(jsonb_build_object('position',position,'hands',hands,'played',played,'raised',raised) ORDER BY hands DESC,position) FROM seats),
    'steps',jsonb_agg(jsonb_build_object('question',q,'answer',answer,
     'options',(SELECT jsonb_agg(position ORDER BY hands DESC,position) FROM seats)) ORDER BY n))
   FROM widest WHERE answer IS NOT NULL AND (SELECT count(*) FROM seats)>=3 HAVING count(*)>0),
  'focus',(SELECT jsonb_build_object('leak',leak,'game',game,'value',round(value,1),'typical',typical,'against',round(against,1),'sample',sample) FROM pick)));
$fn$;

-- A finished event at one of the player's clubs, or its union, whose results that player may read.
CREATE FUNCTION smarter_private.reward_brief_from_club(u uuid,d date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $fn$
 WITH event AS (
  SELECT t.id,t.name,t.ended_at FROM public.tournaments t
  WHERE smarter_private.reward_mission_open('club',d) AND t.status='COMPLETED' AND t.ended_at>now()-interval '36 hours'
   AND NOT coalesce(t.is_private,false)
   AND EXISTS(SELECT FROM public.club_members m JOIN public.clubs c ON c.id=m.club_id
    WHERE m.user_id=u AND coalesce(m.is_active,true) AND coalesce(m.status,'active')='active' AND m.departed_at IS NULL
     AND coalesce(c.asset,'chips')='chips'
     AND (t.club_id=c.id OR t.union_id=c.union_id
      OR EXISTS(SELECT FROM public.union_clubs uc WHERE uc.club_id=c.id AND uc.union_id=t.union_id)))
   AND (SELECT count(*)=4 AND count(DISTINCT nullif(btrim(p.username),''))=4
     AND NOT bool_or(public.fn_ca_player_account_is_closed(p.user_id))
    FROM public.tournament_players p WHERE p.tournament_id=t.id AND p.position BETWEEN 1 AND 4)
   AND public.fn_ca_can_read_tournament_roster(t.id)
  ORDER BY t.ended_at DESC,t.id LIMIT 1
 ), names AS (
  SELECT p.position,btrim(p.username) AS name FROM public.tournament_players p JOIN event ON event.id=p.tournament_id
  WHERE p.position BETWEEN 1 AND 4
 )
 SELECT jsonb_build_object('kind','club','ref',event.id,'title',event.name,'at',event.ended_at,'steps',
  (SELECT jsonb_agg(jsonb_build_object('question',CASE names.position WHEN 1 THEN 'winner' ELSE 'second' END,'answer',names.name,
    'options',(SELECT jsonb_agg(o.name ORDER BY md5(event.id::text||o.name)) FROM names o)) ORDER BY names.position)
   FROM names WHERE names.position<=2)) FROM event;
$fn$;

-- Written once per player and reward date, so the board cannot change under a player mid-day.
CREATE FUNCTION smarter_private.reward_brief(u uuid,d date) RETURNS smarter_private.reward_mission_briefs
LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE b smarter_private.reward_mission_briefs; found_hands jsonb; ready jsonb; club jsonb;
BEGIN
 SELECT * INTO b FROM smarter_private.reward_mission_briefs WHERE user_id=u AND reward_date=d;
 IF FOUND OR d IS DISTINCT FROM (now() AT TIME ZONE 'America/Chicago')::date
  OR current_setting('transaction_read_only')='on'
  OR NOT EXISTS(SELECT FROM smarter_private.reward_mission_switches WHERE enabled AND d>=starts_on)
  OR NOT smarter_private.daily_v1_uses_program(u,d) THEN RETURN b; END IF;
 -- The member's own reward lock, the one every reward write takes.
 PERFORM pg_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0));
 SELECT * INTO b FROM smarter_private.reward_mission_briefs WHERE user_id=u AND reward_date=d;
 IF FOUND THEN RETURN b; END IF;
 BEGIN
  PERFORM smarter_private.daily_v1_initialize_member(u);
  found_hands:=smarter_private.reward_brief_from_hands(u,d);
  club:=smarter_private.reward_brief_from_club(u,d);
  SELECT jsonb_agg(m ORDER BY n) INTO ready FROM (VALUES (1,found_hands->'hand'),(2,found_hands->'stats'),(3,club)) v(n,m) WHERE m IS NOT NULL;
  INSERT INTO smarter_private.reward_mission_briefs(user_id,reward_date,personal,focus)
   VALUES(u,d,ready->((d-'2026-01-01'::date)%jsonb_array_length(ready)),found_hands->'focus') RETURNING * INTO b;
  DELETE FROM smarter_private.reward_mission_briefs WHERE user_id=u AND reward_date<d-35;
 EXCEPTION WHEN OTHERS THEN
  -- Never take the reward page down: the four standing missions need none of this.
  RAISE WARNING 'Personal mission could not be prepared (%)',SQLSTATE;
  b:=NULL;
 END;
 RETURN b;
END;
$fn$;

CREATE OR REPLACE FUNCTION smarter_private.reward_tasks(u uuid,d date) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE b smarter_private.reward_mission_briefs:=smarter_private.reward_brief(u,d);
BEGIN
 RETURN (WITH pool AS (SELECT key,row_number() OVER(ORDER BY md5(u::text||d::text||key)) - 1 AS idx
 FROM unnest(ARRAY['replay','practice','lesson','odds']) key),
 tasks AS (SELECT idx,coalesce(r.activity,CASE WHEN idx=0 AND smarter_private.reward_mission_open(b.personal->>'kind',d) THEN b.personal->>'kind' END,p.key) AS activity,
 coalesce(r.progress,0) AS step,coalesce(r.swapped,false) swapped
 FROM pool p LEFT JOIN smarter_private.reward_practice r ON r.user_id=u AND r.reward_date=d AND r.objective=p.idx WHERE idx<3)
 SELECT jsonb_agg(jsonb_build_object('index',idx,'activity',activity,'step',step,'swapped',swapped,
 'goal',CASE WHEN activity IN ('hand','stats','club') THEN jsonb_array_length(b.personal->'steps') WHEN activity='practice' THEN 5 WHEN activity='odds' THEN 2 ELSE 3 END)
 -- The right answer stays on the server.
 || CASE WHEN activity IN ('hand','stats','club') THEN jsonb_build_object('brief',(b.personal-'steps')
   ||coalesce((b.personal->'steps'->step)-'answer','{}'::jsonb)) ELSE '{}'::jsonb END
 || CASE WHEN idx=2 THEN jsonb_build_object(
   'connected',CASE WHEN step=0 THEN smarter_private.reward_connections(u,d) ELSE '{}'::jsonb END,
   'focus',CASE WHEN smarter_private.reward_mission_open('focus',d) THEN b.focus END,
   'linked',(SELECT split_part(source_ref,':',2) FROM smarter_private.daily_v1_answers WHERE user_id=u AND reward_date=d AND objective=2 AND owner IN ('training','trivia'))
  ) ELSE '{}'::jsonb END ORDER BY idx) FROM tasks);
END;
$fn$;
CREATE OR REPLACE FUNCTION smarter_private.reward_step(u uuid,d date,objective_no integer,expected text,swap boolean)
RETURNS text LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE board jsonb:=smarter_private.reward_tasks(u,d); task jsonb; step_no int; activity_key text; game text; proof jsonb; token text;
BEGIN
 IF objective_no IS NULL OR objective_no NOT BETWEEN 0 AND 2 THEN RETURN 'unknown_objective'; END IF;
 task:=board->objective_no; step_no:=(task->>'step')::int; activity_key:=task->>'activity';
 -- sp_daily_rewards_v1 holds the member transaction lock and validates the date.
 -- Re-read the evidence under that lock. A link, tap or client score cannot count.
 IF NOT swap AND objective_no=2 AND step_no=0 AND expected LIKE 'linked:%' THEN
  game:=split_part(expected,':',3);
  proof:=task->'connected'->game;
  IF expected IS DISTINCT FROM ('linked:'||activity_key||':'||game)
   OR proof IS NULL OR (proof->>'score')::int IS DISTINCT FROM (CASE WHEN game='trivia' THEN 1 ELSE 3 END)
  THEN RETURN 'progress_changed'; END IF;
  INSERT INTO smarter_private.reward_practice(user_id,reward_date,objective,activity,progress)
  VALUES(u,d,objective_no,activity_key,(task->>'goal')::int)
  ON CONFLICT(user_id,reward_date,objective) DO UPDATE SET progress=excluded.progress;
  INSERT INTO smarter_private.daily_v1_answers(user_id,reward_date,objective,owner,source_ref)
  VALUES(u,d,objective_no,CASE WHEN game='trivia' THEN 'trivia' ELSE 'training' END,
    'linked:'||game||':'||(proof->>'ref'));
  RETURN NULL;
 END IF;
 token:=activity_key||':'||step_no;
 -- A personal mission advances only on the answer the server wrote down from its own records.
 IF NOT swap AND activity_key IN ('hand','stats','club') AND step_no<(task->>'goal')::int THEN
  IF expected IS NULL OR NOT starts_with(expected,token||':') THEN RETURN 'progress_changed'; END IF;
  IF substr(expected,length(token)+2) IS DISTINCT FROM (SELECT personal->'steps'->step_no->>'answer'
    FROM smarter_private.reward_mission_briefs WHERE user_id=u AND reward_date=d) THEN RETURN 'incorrect_answer'; END IF;
 ELSIF expected IS DISTINCT FROM token OR step_no>=(task->>'goal')::int THEN RETURN 'progress_changed'; END IF;
 IF swap THEN
  IF step_no<>0 OR EXISTS(SELECT FROM smarter_private.reward_practice WHERE user_id=u AND reward_date=d AND swapped) THEN RETURN 'swap_unavailable'; END IF;
  -- The day's fourth standing mission: the one no slot falls back to.
  SELECT k INTO STRICT activity_key FROM unnest(ARRAY['replay','practice','lesson','odds']) k
  WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(board) b WHERE b->>'activity'=k) ORDER BY md5(u::text||d::text||k) DESC LIMIT 1;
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
REVOKE ALL ON FUNCTION smarter_private.reward_brief(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_brief_from_hands(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_brief_from_club(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.reward_mission_open(text,date) FROM PUBLIC,anon,authenticated,service_role;
DO $probe$
DECLARE nobody uuid:=gen_random_uuid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF has_table_privilege('authenticated','public.ca_hand_facts','INSERT,UPDATE,DELETE')
 OR has_table_privilege('authenticated','public.tournament_players','INSERT,UPDATE,DELETE')
 OR jsonb_array_length(smarter_private.reward_tasks(nobody,d)) IS DISTINCT FROM 3
 OR smarter_private.reward_brief_from_hands(nobody,d) IS DISTINCT FROM '{}'::jsonb
 OR smarter_private.reward_brief_from_club(nobody,d) IS NOT NULL
 OR EXISTS(SELECT FROM smarter_private.reward_mission_briefs) THEN
  RAISE EXCEPTION 'Personal missions failed preflight';
 END IF;
END $probe$;
COMMIT;
