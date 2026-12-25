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
--
-- NOBODY LOSES THE DATE. A question still open when its Chicago date ends is answered as "Start
-- Again" by the member's next Hub visit or Arena check-in (daily_v1_settle_waited), before anything
-- else happens there. It pays that date's own amount at the free rate, once, under that date's own
-- reference and inside that date's limits, and it is counted on that date and not on the date it is
-- paid. A shield bought or VIP started since does not reach back to it. Only dates written down as
-- waiting are ever settled this way, so no older unpaid receipt is touched.
--
-- Does nothing while the reward terms have no shield price.
--
-- @replaces-md5: public.sp_daily_rewards_v1(text,text,date,text,integer,text)=de175aceffc7d2202e291f4ea6fc797f
-- @replaces-md5: smarter_private.daily_v1_status(uuid,text,date)=775363a0ad1cf9521a604877bf0ec5f5
-- @replaces-md5: smarter_private.daily_v1_settle_checkin(uuid,date,text)=83786362d782d9058910d638d734dc20
-- @replaces-md5: public.award_diamonds_v2(uuid,text,text,text,jsonb)=9cefd30703f5d71fd47e0fd1a58ca7cd
-- @replaces-md5: smarter_private.diamond_activity_kind(text,text,text)=005c01a16f70e765c38e098b8bbe1499
-- @live-proof: position('daily_v1_waits_for_choice' in pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure)) > 0 AND position('waitsForChoice' in pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure)) > 0
-- @live-proof: position('daily_v1_waited_reference' in pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) > 0 AND position('diamond_activity_record' in pg_get_functiondef('smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure)) > 0 AND NOT has_table_privilege('authenticated','smarter_private.daily_v1_waiting_checkins','SELECT')
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.daily_v1_waits_for_choice(uuid,date)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $pin$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)','de175aceffc7d2202e291f4ea6fc797f'),
  ('smarter_private.daily_v1_status(uuid,text,date)','775363a0ad1cf9521a604877bf0ec5f5'),
  ('smarter_private.daily_v1_settle_checkin(uuid,date,text)','83786362d782d9058910d638d734dc20'),
  ('public.award_diamonds_v2(uuid,text,text,text,jsonb)','9cefd30703f5d71fd47e0fd1a58ca7cd'),
  ('smarter_private.diamond_activity_kind(text,text,text)','005c01a16f70e765c38e098b8bbe1499')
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

CREATE TABLE smarter_private.daily_v1_waiting_checkins (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 reward_date date NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id, reward_date)
);
ALTER TABLE smarter_private.daily_v1_waiting_checkins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.daily_v1_waiting_checkins FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.daily_v1_waiting_checkins IS
 'World Hub visits whose check-in Diamonds waited for an answer about a missed date. Whether one is settled is read from daily_v1_days.';

-- Its date has passed and nothing was paid or refused for it. An issuer that was out of reach is asked again.
CREATE FUNCTION smarter_private.daily_v1_waited(u uuid,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT d < (now() AT TIME ZONE 'America/Chicago')::date
  AND EXISTS(SELECT FROM smarter_private.daily_v1_waiting_checkins w WHERE w.user_id=u AND w.reward_date=d)
  AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane IN ('hub','arena') AND j.reward_date=d
   AND (j.diamonds>0 OR coalesce(j.funding_reason,'issuer_unavailable') NOT IN ('issuer_unavailable','diamond_issuance_frozen')));
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_waited(uuid,date) FROM PUBLIC, anon, authenticated, service_role;

-- The waited date a check-in reference names, or NULL for every other reference.
CREATE FUNCTION smarter_private.daily_v1_waited_reference(u uuid,ref text) RETURNS date
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT w.reward_date FROM smarter_private.daily_v1_waiting_checkins w
 WHERE w.user_id=u AND ref='daily_v1_checkin:'||u||':'||w.reward_date AND smarter_private.daily_v1_waited(u,w.reward_date);
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_waited_reference(uuid,text) FROM PUBLIC, anon, authenticated, service_role;

-- Called under the member reward lock, so two devices settle a date once.
CREATE FUNCTION smarter_private.daily_v1_settle_waited(u uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path='' AS $function$
DECLARE w record;
BEGIN
 FOR w IN SELECT c.reward_date FROM smarter_private.daily_v1_waiting_checkins c
  WHERE c.user_id=u AND smarter_private.daily_v1_waited(u,c.reward_date) ORDER BY c.reward_date LOOP
  PERFORM smarter_private.daily_v1_settle_checkin(u,w.reward_date,'hub');
 END LOOP;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_settle_waited(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure); edited text := definition; e record;
 prior record;
BEGIN
 SELECT p.proacl,p.proconfig,p.prosecdef INTO prior FROM pg_proc p WHERE p.oid='public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure;
 FOR e IN SELECT * FROM (VALUES
  (1,$before$ IF p_action='visit' AND p_lane='hub' THEN
  IF j.user_id IS NULL THEN
$before$,$after$ -- A question left open on an earlier date is answered now, as "Start Again".
 IF p_action IN ('visit','claim') THEN PERFORM smarter_private.daily_v1_settle_waited(u); END IF;
 IF p_action='visit' AND p_lane='hub' THEN
  IF j.user_id IS NULL THEN
$after$),
  (2,$before$  PERFORM smarter_private.daily_v1_settle_checkin(u,d,'hub');
$before$,$after$  -- A client that can ask about a missed date says so. Its visit is stamped and waits for the answer.
  IF p_answer IS NOT DISTINCT FROM 'can_ask' AND smarter_private.daily_v1_waits_for_choice(u,d) THEN
   INSERT INTO smarter_private.daily_v1_waiting_checkins(user_id,reward_date) VALUES(u,d) ON CONFLICT DO NOTHING;
  ELSE
   PERFORM smarter_private.daily_v1_settle_checkin(u,d,'hub');
  END IF;
$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % was not found exactly once in public.sp_daily_rewards_v1(text,text,date,text,integer,text)',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior.proacl
                   AND p.proconfig IS NOT DISTINCT FROM prior.proconfig AND p.prosecdef=prior.prosecdef) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on public.sp_daily_rewards_v1(text,text,date,text,integer,text)';
 END IF;
END $in_place$;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure); edited text := definition; e record;
 prior record;
BEGIN
 SELECT p.proacl,p.proconfig,p.prosecdef INTO prior FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure;
 FOR e IN SELECT * FROM (VALUES
  (1,$before$DECLARE result jsonb; refusal text; vip boolean;
$before$,$after$DECLARE result jsonb; refusal text; vip boolean;
 -- Left waiting on an earlier date: settled at the free rate, inside the limits of that date.
 waited boolean := smarter_private.daily_v1_waited(u,d);
$after$),
  (2,$before$ PERFORM smarter_private.daily_v1_protect_streak(u,d);
 vip:=smarter_private.daily_v1_is_vip(u);
$before$,$after$ -- A shield or VIP that came after a waited date does not reach back to it.
 IF NOT waited THEN PERFORM smarter_private.daily_v1_protect_streak(u,d); END IF;
 vip:=NOT waited AND smarter_private.daily_v1_is_vip(u);
$after$),
  (3,$before$ IF smarter_private.daily_v1_owed(u,'checkin',d,vip)<=0 THEN
$before$,$after$ IF smarter_private.daily_v1_owed(u,'checkin',d,vip)<=0
    OR waited AND NOT coalesce(smarter_private.daily_v1_wallet_has_room(u,d,smarter_private.daily_v1_owed(u,'checkin',d,vip)),false) THEN
$after$),
  (4,$before$funding_reason='funded'
   WHERE user_id=u AND lane=l AND reward_date=d;
$before$,$after$funding_reason='funded'
   WHERE user_id=u AND lane=l AND reward_date=d;
   IF waited THEN PERFORM smarter_private.diamond_activity_record(u,'daily',d,(result->>'awarded')::bigint); END IF;
$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % was not found exactly once in smarter_private.daily_v1_settle_checkin(uuid,date,text)',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior.proacl
                   AND p.proconfig IS NOT DISTINCT FROM prior.proconfig AND p.prosecdef=prior.prosecdef) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on smarter_private.daily_v1_settle_checkin(uuid,date,text)';
 END IF;
END $in_place$;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure); edited text := definition; e record;
 prior record;
BEGIN
 SELECT p.proacl,p.proconfig,p.prosecdef INTO prior FROM pg_proc p WHERE p.oid='public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure;
 FOR e IN SELECT * FROM (VALUES
  (1,$before$    v_activity          text;
BEGIN
$before$,$after$    v_activity          text;
    v_waited_on         date;
BEGIN
$after$),
  (2,$before$    IF p_action_key='daily_v1_checkin' AND
$before$,$after$    -- A check-in whose date passed while the member was being asked about a missed one is paid for its own date.
    IF p_action_key='daily_v1_checkin' THEN
      v_waited_on := smarter_private.daily_v1_waited_reference(p_user_id,p_reference_id);
      v_today     := COALESCE(v_waited_on, v_today);
    END IF;
    IF p_action_key='daily_v1_checkin' AND
$after$),
  (3,$before$p_reference_id IS DISTINCT FROM 'daily_v1_checkin:'||p_user_id||':'||((now() AT TIME ZONE 'America/Chicago')::date)$before$,$after$p_reference_id IS DISTINCT FROM 'daily_v1_checkin:'||p_user_id||':'||v_today$after$),
  (4,$before$j.lane IN ('hub','arena') AND j.reward_date=(now() AT TIME ZONE 'America/Chicago')::date)
$before$,$after$j.lane IN ('hub','arena') AND j.reward_date=v_today)
$after$),
  (5,$before$j.lane IN ('hub','arena') AND j.reward_date=(now() AT TIME ZONE 'America/Chicago')::date AND j.diamonds>0)$before$,$after$j.lane IN ('hub','arena') AND j.reward_date=v_today AND j.diamonds>0)$after$),
  (6,$before$           AND t.amount > 0
           AND t.created_at >= v_day_start
           AND t.created_at < v_day_end;
$before$,$after$           AND t.amount > 0
           AND t.created_at >= v_day_start
           AND t.created_at < v_day_end
           -- A check-in belongs to the date its reference names, not to the date it was paid.
           AND (p_action_key <> 'daily_v1_checkin' OR t.reference_id = v_reference_id);
$after$),
  (7,$before$    IF p_action_key = 'daily_login' THEN
        -- The run$before$,$after$    IF v_waited_on IS NOT NULL THEN
        -- Only a member without VIP is ever asked, so VIP bought since does not raise it.
        v_is_vip    := false;
        v_requested := COALESCE(smarter_private.daily_v1_owed(p_user_id, 'checkin', v_today, false), 0);
    END IF;

    IF p_action_key = 'daily_login' THEN
        -- The run$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % was not found exactly once in public.award_diamonds_v2(uuid,text,text,text,jsonb)',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior.proacl
                   AND p.proconfig IS NOT DISTINCT FROM prior.proconfig AND p.prosecdef=prior.prosecdef) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on public.award_diamonds_v2(uuid,text,text,text,jsonb)';
 END IF;
END $in_place$;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('smarter_private.diamond_activity_kind(text,text,text)'::regprocedure); edited text := definition; e record;
 prior record;
BEGIN
 SELECT p.proacl,p.proconfig,p.prosecdef INTO prior FROM pg_proc p WHERE p.oid='smarter_private.diamond_activity_kind(text,text,text)'::regprocedure;
 FOR e IN SELECT * FROM (VALUES
  (1,$before$  WHEN starts_with(ref,'lucky_wheel:') THEN 'daily'
$before$,$after$  WHEN starts_with(ref,'lucky_wheel:') THEN 'daily'
  -- Paid after its date: daily_v1_settle_checkin counts it on the date it was earned.
  WHEN t='daily_v1_checkin' AND starts_with(ref,'daily_v1_checkin:')
   AND right(ref,10)<((now() AT TIME ZONE 'America/Chicago')::date)::text THEN NULL
$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % was not found exactly once in smarter_private.diamond_activity_kind(text,text,text)',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('smarter_private.diamond_activity_kind(text,text,text)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='smarter_private.diamond_activity_kind(text,text,text)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior.proacl
                   AND p.proconfig IS NOT DISTINCT FROM prior.proconfig AND p.prosecdef=prior.prosecdef) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on smarter_private.diamond_activity_kind(text,text,text)';
 END IF;
END $in_place$;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure); edited text := definition; e record;
 prior record;
BEGIN
 SELECT p.proacl,p.proconfig,p.prosecdef INTO prior FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_status(uuid,text,date)'::regprocedure;
 FOR e IN SELECT * FROM (VALUES
  (1,$before$  'protection',smarter_private.daily_v1_protection(u,d),
$before$,$after$  'protection',smarter_private.daily_v1_protection(u,d),'waitsForChoice',smarter_private.daily_v1_waits_for_choice(u,d),
$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % was not found exactly once in smarter_private.daily_v1_status(uuid,text,date)',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_status(uuid,text,date)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior.proacl
                   AND p.proconfig IS NOT DISTINCT FROM prior.proconfig AND p.prosecdef=prior.prosecdef) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on smarter_private.daily_v1_status(uuid,text,date)';
 END IF;
END $in_place$;

-- @probe-for: public.sp_daily_rewards_v1
-- @probe-for: smarter_private.daily_v1_status
-- @probe-for: smarter_private.daily_v1_settle_checkin
-- @probe-for: public.award_diamonds_v2
-- @probe-for: smarter_private.diamond_activity_kind
DO $probe$
DECLARE nobody uuid := gen_random_uuid(); today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF smarter_private.daily_v1_waits_for_choice(nobody,today)
    OR smarter_private.daily_v1_status(nobody,'hub',today)->'waitsForChoice' IS DISTINCT FROM 'false'::jsonb THEN
  RAISE EXCEPTION 'A member who never visited is asked about a missed date';
 END IF;
 PERFORM smarter_private.daily_v1_settle_waited(nobody);
 PERFORM smarter_private.daily_v1_settle_checkin(nobody,today-1,'hub');
 IF smarter_private.daily_v1_waited(nobody,today-1)
    OR smarter_private.daily_v1_waited_reference(nobody,'daily_v1_checkin:'||nobody||':'||(today-1)) IS NOT NULL THEN
  RAISE EXCEPTION 'A date that never waited is settled late';
 END IF;
 IF public.award_diamonds_v2(nobody,'daily_v1_checkin','daily_v1_checkin:'||nobody||':'||(today-1),NULL,
     jsonb_build_object('_source','sp_daily_rewards_v1'))->>'reason' IS DISTINCT FROM 'checkin_receipt_required' THEN
  RAISE EXCEPTION 'An earlier check-in that never waited was not refused';
 END IF;
 IF smarter_private.diamond_activity_kind('daily_v1_checkin','daily_v1_checkin:'||nobody||':'||(today-1),NULL) IS NOT NULL
    OR smarter_private.diamond_activity_kind('daily_v1_checkin','daily_v1_checkin:'||nobody||':'||today,NULL)
       IS DISTINCT FROM smarter_private.diamond_activity_kind('daily_v1_checkin','x',NULL) THEN
  RAISE EXCEPTION 'A check-in is not counted on its own date';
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
  ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)','c31b6a7e71de1bf547a528e573dc122e'),
  ('smarter_private.daily_v1_status(uuid,text,date)','ee3c0c53ad6e3989c6e900f013fc5098'),
  ('smarter_private.daily_v1_settle_checkin(uuid,date,text)','d24cf7096c33207dafa385529a315b9c'),
  ('public.award_diamonds_v2(uuid,text,text,text,jsonb)','2940684b3bc7f21997989a87d7c150e5'),
  ('smarter_private.diamond_activity_kind(text,text,text)','587b45ae807729f7dd4faeecc29ffd75')
 ) AS installed(signature,post) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
   RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
  END IF;
 END LOOP;
END $post$;
COMMIT;
