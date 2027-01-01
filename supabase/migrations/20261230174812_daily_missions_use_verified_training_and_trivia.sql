-- 20261230174812_daily_missions_use_verified_training_and_trivia.sql
-- Only the Arena board was connected to the daily chest. Add one optional
-- linked activity without duplicating Training or Trivia diamond funding.
-- December 30 readback found 100 numbered campaign game IDs. Their attempts
-- and scored hands, and graded trivia results, are not player-writable.
-- @replaces-md5: smarter_private.reward_tasks(uuid,date)=9789ba04da6c37a0329232d9da4e2e20
-- @replaces-md5: smarter_private.reward_step(uuid,date,integer,text,boolean)=eb09abe44ca0637b97dcd50a69bd0996
-- @live-proof: position('reward_connections' in pg_get_functiondef('smarter_private.reward_tasks(uuid,date)'::regprocedure))>0 AND NOT has_function_privilege('authenticated','smarter_private.reward_connections(uuid,date)','EXECUTE')
-- @live-proof: position('linked:' in pg_get_functiondef('smarter_private.reward_step(uuid,date,integer,text,boolean)'::regprocedure))>0
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $guard$
BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='smarter_private.reward_tasks(uuid,date)'::regprocedure) IS DISTINCT FROM '0652636fa3d6f60a393454e22e8d7d2f'
 OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='smarter_private.reward_step(uuid,date,integer,text,boolean)'::regprocedure) IS DISTINCT FROM '207db42f1425ab1348cc4e699539ba84' THEN
  RAISE EXCEPTION 'Review current mission definitions before installing verified activities';
 END IF;
END $guard$;

-- One same-day attempt, three different scored hands. The Chicago date bounds
-- use consecutive local midnights, including 23 and 25 hour reward dates.
CREATE FUNCTION smarter_private.reward_connections(u uuid,d date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $fn$
 WITH bounds AS (
  SELECT d::timestamp AT TIME ZONE 'America/Chicago' AS start_at, (d+1)::timestamp AT TIME ZONE 'America/Chicago' AS end_at
 ), candidates AS (
  SELECT a.game_id AS kind,a.id AS ref,least(count(DISTINCT h.hand_ordinal),3) AS score
  FROM public.training_attempts a JOIN public.training_attempt_hands h ON h.attempt_id=a.id CROSS JOIN bounds
  WHERE a.user_id=u AND a.session_kind='campaign' AND a.practice_only=false
   AND a.status IN ('open','completed','expired')
   AND a.started_at>=start_at AND a.started_at<end_at
   AND a.game_id ~ '^((cash|mtt)-(00[1-9]|01[0-9]|02[0-5])|(psy|adv)-(00[1-9]|01[0-9]|020)|spins-(00[1-9]|010))$'
   AND h.status='scored' AND h.scored_at>=start_at AND h.scored_at<end_at
  GROUP BY a.game_id,a.id
  UNION ALL
  SELECT 'trivia',r.session_id,1 FROM public.trivia_session_results r CROSS JOIN bounds
  WHERE r.user_id=u AND r.graded_total>0 AND r.answered>0 AND r.completed_at>=start_at AND r.completed_at<end_at
 ), best AS (
  SELECT DISTINCT ON (kind) kind,score,ref FROM candidates WHERE ref IS NOT NULL ORDER BY kind,score DESC,ref
 )
 SELECT coalesce(jsonb_object_agg(kind,jsonb_build_object('score',score,'ref',ref)), '{}'::jsonb) FROM best;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_connections(uuid,date) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION smarter_private.reward_tasks(u uuid,d date) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $fn$
 WITH pool AS (SELECT key,row_number() OVER(ORDER BY md5(u::text||d::text||key)) - 1 AS idx
 FROM unnest(ARRAY['replay','practice','lesson','odds']) key),
 tasks AS (SELECT idx,coalesce(r.activity,p.key) AS activity,coalesce(r.progress,0) AS step,coalesce(r.swapped,false) swapped
 FROM pool p LEFT JOIN smarter_private.reward_practice r ON r.user_id=u AND r.reward_date=d AND r.objective=p.idx WHERE idx<3)
 SELECT jsonb_agg(jsonb_build_object('index',idx,'activity',activity,'step',step,'swapped',swapped,
 'goal',CASE activity WHEN 'practice' THEN 5 WHEN 'odds' THEN 2 ELSE 3 END)
 || CASE WHEN idx=2 THEN jsonb_build_object(
   'connected',CASE WHEN step=0 THEN smarter_private.reward_connections(u,d) ELSE '{}'::jsonb END,
   'linked',(SELECT split_part(source_ref,':',2) FROM smarter_private.daily_v1_answers WHERE user_id=u AND reward_date=d AND objective=2 AND owner IN ('training','trivia'))
  ) ELSE '{}'::jsonb END ORDER BY idx) FROM tasks;
$fn$;
CREATE OR REPLACE FUNCTION smarter_private.reward_step(u uuid,d date,objective_no integer,expected text,swap boolean)
RETURNS text LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE board jsonb:=smarter_private.reward_tasks(u,d); task jsonb; step_no int; activity_key text; game text; proof jsonb;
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
DO $probe$
DECLARE nobody uuid:=gen_random_uuid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF has_table_privilege('authenticated','public.training_attempts','INSERT,UPDATE,DELETE')
 OR has_table_privilege('authenticated','public.training_attempt_hands','INSERT,UPDATE,DELETE')
 OR has_table_privilege('authenticated','public.trivia_session_results','INSERT,UPDATE,DELETE')
 OR smarter_private.reward_tasks(nobody,d)->2->'connected' IS DISTINCT FROM '{}'::jsonb
 OR smarter_private.reward_step(nobody,d,2,'linked:'||(smarter_private.reward_tasks(nobody,d)->2->>'activity')||':trivia',false) IS DISTINCT FROM 'progress_changed' THEN
  RAISE EXCEPTION 'Verified mission evidence failed preflight';
 END IF;
END $probe$;
COMMIT;
