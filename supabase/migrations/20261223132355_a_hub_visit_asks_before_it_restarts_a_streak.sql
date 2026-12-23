-- 20261223132355_a_hub_visit_asks_before_it_restarts_a_streak.sql
--
-- A HUB VISIT ASKS BEFORE IT RESTARTS A STREAK
--
-- A World Hub visit checks a member in by itself. On the date after a miss it paid day 1 before the
-- member had seen that a streak shield could keep the streak (20261223120522), and a check-in already
-- paid is not paid again at the higher day.
--
-- In that one case the visit is stamped as always and its Diamonds wait for the member's answer:
-- yesterday was missed, a shield can be bought for it now, and no check-in has been paid today. A
-- shield bought first settles it at the streak day it kept. "Start Again" settles it at day 1. So
-- does a Club Arena claim on the same date. Everyone else, VIP included, is settled as before.
--
-- Only a visit that says 'can_ask' waits, so a page opened before this shipped is paid at once.
-- A question left unanswered until midnight in Chicago leaves the stamp and pays nothing for that
-- date: the issuer pays a check-in only on its own date.
--
-- Does nothing while the reward terms have no shield price.
--
-- @replaces-md5: public.sp_daily_rewards_v1(text,text,date,text,integer,text)=de175aceffc7d2202e291f4ea6fc797f
-- @replaces-md5: smarter_private.daily_v1_status(uuid,text,date)=775363a0ad1cf9521a604877bf0ec5f5
-- @live-proof: position('daily_v1_waits_for_choice' in pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure)) > 0 AND position('waitsForChoice' in pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.daily_v1_waits_for_choice(uuid,date)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $pin$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)','de175aceffc7d2202e291f4ea6fc797f'),
  ('smarter_private.daily_v1_status(uuid,text,date)','775363a0ad1cf9521a604877bf0ec5f5')
 ) AS reviewed(signature,pin) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) <> r.pin THEN
   RAISE EXCEPTION 'Review the installed % before a visit waits for an answer', r.signature;
  END IF;
 END LOOP;
END $pin$;

-- A check-in stamped on d, none paid or refused, and a shield on offer for the date missed before it.
CREATE FUNCTION smarter_private.daily_v1_waits_for_choice(u uuid,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT smarter_private.daily_v1_checked_in(u,d)
  AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane IN ('hub','arena')
   AND j.reward_date=d AND (j.diamonds>0 OR j.funding_reason IS NOT NULL))
  AND coalesce((smarter_private.daily_v1_shield_offer(u,d)->>'covers') IS NOT NULL,false);
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_waits_for_choice(uuid,date) FROM PUBLIC, anon, authenticated, service_role;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure);
 before_text text := $before$  PERFORM smarter_private.daily_v1_settle_checkin(u,d,'hub');
$before$;
 edited text := replace(definition,before_text,$after$  -- A client that can ask about a missed date says so. Its visit is stamped and waits for the answer.
  IF p_answer IS DISTINCT FROM 'can_ask' OR NOT smarter_private.daily_v1_waits_for_choice(u,d) THEN
   PERFORM smarter_private.daily_v1_settle_checkin(u,d,'hub');
  END IF;
$after$);
 prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid='public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure);
BEGIN
 IF length(definition)-length(replace(definition,before_text,''))<>length(before_text) THEN
  RAISE EXCEPTION 'The line was not found exactly once in public.sp_daily_rewards_v1(text,text,date,text,integer,text)';
 END IF;
 EXECUTE edited;
 IF pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on public.sp_daily_rewards_v1(text,text,date,text,integer,text)';
 END IF;
END $in_place$;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure);
 before_text text := $before$  'protection',smarter_private.daily_v1_protection(u,d),
$before$;
 edited text := replace(definition,before_text,$after$  'protection',smarter_private.daily_v1_protection(u,d),'waitsForChoice',smarter_private.daily_v1_waits_for_choice(u,d),
$after$);
 prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_status(uuid,text,date)'::regprocedure);
BEGIN
 IF length(definition)-length(replace(definition,before_text,''))<>length(before_text) THEN
  RAISE EXCEPTION 'The line was not found exactly once in smarter_private.daily_v1_status(uuid,text,date)';
 END IF;
 EXECUTE edited;
 IF pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_status(uuid,text,date)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on smarter_private.daily_v1_status(uuid,text,date)';
 END IF;
END $in_place$;

-- @probe-for: public.sp_daily_rewards_v1
-- @probe-for: smarter_private.daily_v1_status
DO $probe$
DECLARE nobody uuid := gen_random_uuid(); today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF smarter_private.daily_v1_waits_for_choice(nobody,today)
    OR smarter_private.daily_v1_status(nobody,'hub',today)->'waitsForChoice' IS DISTINCT FROM 'false'::jsonb THEN
  RAISE EXCEPTION 'A member who never visited is asked about a missed date';
 END IF;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',nobody)::text,true),
  set_config('request.jwt.claim.sub',nobody::text,true);
 IF public.sp_daily_rewards_v1('hub','visit',NULL,NULL,NULL,'can_ask')->>'program' IS DISTINCT FROM 'legacy' THEN
  RAISE EXCEPTION 'An account that does not exist was checked in';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)','386087083dd2e5297f41e9399a14a680'),
  ('smarter_private.daily_v1_status(uuid,text,date)','ee3c0c53ad6e3989c6e900f013fc5098')
 ) AS installed(signature,post) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
   RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
  END IF;
 END LOOP;
END $post$;
COMMIT;
