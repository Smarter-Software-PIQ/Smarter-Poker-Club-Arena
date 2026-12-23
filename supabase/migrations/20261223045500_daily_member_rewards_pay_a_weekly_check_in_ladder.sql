-- 20261223045500_daily_member_rewards_pay_a_weekly_check_in_ladder.sql
--
-- DAILY MEMBER REWARDS PAY A WEEKLY CHECK-IN LADDER
--
-- WHAT WAS WRONG. Daily Member Rewards (20261205234210) replaced a programme that paid 10 to 55
-- diamonds a day with one that pays 4 diamonds per date, 12 per 7 dates and 48 per 30 dates, to
-- VIP and free members alike, and only for Daily Missions: a World Hub visit and a Club Arena
-- check-in pay stamps and items, never diamonds. In its first 17 days it paid 56 diamonds to 9
-- members while about 60 members a day checked in. No owner ruling set 4/12/48; the numbers
-- arrived with the release as literals in six function bodies, a table constraint, an index
-- predicate and a view.
--
-- WHAT THIS DOES (owner-approved 2026-12-22). The structure stays: one authenticated RPC, one
-- Chicago reward date, the 28-slot item schedule, one wallet receipt per reference, the wallet
-- freeze and the platform allowance. The amounts and limits move into ONE versioned table,
-- smarter_private.daily_v1_reward_terms, and every function reads it:
--   check-in by day of the weekly streak, free  5, 5, 10, 10, 15, 15, 40   VIP 10, 10, 20, 20, 30, 30, 80
--   daily missions (two board answers)          free 5                      VIP 10
--   per member                                  free 60 a date, 600 per rolling 30 dates
--                                               VIP 120 a date, 1,200 per rolling 30 dates
--   no platform-wide ceiling and no 7-date limit
-- Version 1 of the table records the terms the programme opened with (4 / 12 / 48), so a dated
-- Staff Desk correction still pays what was in force on its earned date. Version 2 takes effect
-- on the first whole Chicago date after this file installs.
--
-- The check-in pays once per Chicago date, on whichever of the World Hub visit or the Club Arena
-- claim records first, through award_diamonds_v2 under the new catalog action daily_v1_checkin
-- and the wallet reference daily_v1_checkin:<member>:<date>. The weekly streak day is read from
-- the existing journal: the run of consecutive dates with a hub or arena row. VIP is the profile
-- test the issuer already uses (is_vip with a lifetime tier or an unexpired vip_expires_at), read
-- when the payment is made, so a membership that lapses mid-week pays free amounts from then on.
-- A payout larger than the room left under a member limit pays the room; a payout the platform
-- allowance cannot cover whole pays nothing and the receipt says why (unchanged rule).
--
-- The new route (sp_daily_rewards_v1 -> daily_v1_settle_checkin -> award_diamonds_v2) is named in
-- fn_guard_profile_privileged_columns in this same file. The route that was not named on
-- 2026-12-06 refused every Daily Mission for a day (20261207164130).
--
-- Daily Missions streak milestones (public.daily_challenge_milestones, paid as
-- daily_mission_milestone) become 250 / 500 / 1,000 at 30 / 60 / 100 days. The 7 and 14 day rows
-- and claims already recorded keep their amounts.
--
-- Horses, guests, fixture and certification accounts are untouched: daily_v1_uses_program still
-- decides who is in the programme and is not changed here.
--
-- @replaces-md5: public.award_diamonds_v2(uuid,text,text,text,jsonb)=1ddaa4a48a0f072088dfd9e1979f3897
-- @replaces-md5: public.sp_daily_rewards_v1(text,text,date,text,integer,text)=7337b00fdbc478d3ffa96a4394ba3445
-- @replaces-md5: public.fn_guard_profile_privileged_columns()=be78829bb1d955ec2b7fb59c226f0dae
-- @replaces-md5: smarter_private.daily_v1_settle_missions(uuid,date,integer)=f8abf1638b7412577aa0d76a8145e100
-- @replaces-md5: smarter_private.daily_v1_status(uuid,text,date)=f678f82de8622d433853216172638c74
-- @replaces-md5: smarter_private.daily_v1_cap_usage(uuid,date)=a04c5dda98d0ff3064929e0ce3eabdc9
-- @replaces-md5: smarter_private.daily_v1_wallet_has_room(uuid,date)=187e92dc823af893cc1791226f2345ec
-- @replaces-md5: smarter_private.daily_v1_record_staff_correction()=4793bb5c7df341d6d0a3ea9f1747ff00
-- @probe-exempt: public.fn_guard_profile_privileged_columns is the profiles trigger. The PostgreSQL contract attaches it and pays a check-in under a member session.
-- @probe-exempt: smarter_private.daily_v1_record_staff_correction is the Staff Desk receipt trigger. The PostgreSQL contract settles real corrections through it.
-- @probe-exempt: smarter_private.daily_v1_reward_terms_guard is the terms table trigger. The PostgreSQL contract writes through it.
-- @live-proof: to_regclass('smarter_private.daily_v1_reward_terms') IS NOT NULL AND to_regprocedure('smarter_private.daily_v1_settle_checkin(uuid,date,text)') IS NOT NULL AND to_regprocedure('smarter_private.daily_v1_wallet_has_room(uuid,date,integer)') IS NOT NULL
-- @live-proof: position('function smarter_private[.]daily_v1_settle_checkin[(]' in pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) > 0
-- @live-proof: position('smarter_private.daily_v1_owed(p_user_id' in pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) > 0 AND position('daily_v1_checkin:' in pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) > 0
-- @live-proof: position('daily_v1_settle_checkin(u,d,''hub'')' in pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure)) > 0 AND position('daily_v1_settle_checkin(u,d,''arena'')' in pg_get_functiondef('public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure)) > 0
-- @live-proof: NOT has_table_privilege('authenticated','smarter_private.daily_v1_reward_terms','SELECT') AND NOT has_function_privilege('authenticated','smarter_private.daily_v1_settle_checkin(uuid,date,text)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.daily_v1_owed(uuid,text,date,boolean)','EXECUTE')
-- @live-proof: (SELECT count(*) = 2 FROM smarter_private.daily_v1_reward_terms WHERE (version = 1 AND mission = 4 AND window30_limit = 48) OR (version = 2 AND checkin = ARRAY[5,5,10,10,15,15,40] AND checkin_vip = ARRAY[10,10,20,20,30,30,80] AND mission = 5 AND mission_vip = 10 AND daily_limit = 60 AND daily_limit_vip = 120 AND window30_limit = 600 AND window30_limit_vip = 1200 AND window7_limit IS NULL))
-- @live-proof: (SELECT count(*) = 2 FROM public.diamond_reward_catalog WHERE action_key IN ('daily_v1_mission','daily_v1_checkin') AND diamonds = 5 AND max_per_day = 1 AND counts_toward_daily_cap AND active)
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Every body this file replaces or edits is the one that was read from production on 2026-12-22.
DO $pin$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.award_diamonds_v2(uuid,text,text,text,jsonb)','1ddaa4a48a0f072088dfd9e1979f3897'),
  ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)','7337b00fdbc478d3ffa96a4394ba3445'),
  ('public.fn_guard_profile_privileged_columns()','be78829bb1d955ec2b7fb59c226f0dae'),
  ('smarter_private.daily_v1_settle_missions(uuid,date,integer)','f8abf1638b7412577aa0d76a8145e100'),
  ('smarter_private.daily_v1_status(uuid,text,date)','f678f82de8622d433853216172638c74'),
  ('smarter_private.daily_v1_cap_usage(uuid,date)','a04c5dda98d0ff3064929e0ce3eabdc9'),
  ('smarter_private.daily_v1_record_staff_correction()','4793bb5c7df341d6d0a3ea9f1747ff00'),
  ('smarter_private.daily_v1_record_mission_day(uuid,date,integer)','54baea5a54607bba8fd70b48a9d54dc8'),
  ('smarter_private.daily_v1_uses_program(uuid,date)','c18e5654cd66ee148f50dbcbc7c71288')
 ) AS reviewed(signature,pin) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) <> r.pin THEN
   RAISE EXCEPTION 'Review the installed % before changing what Daily Member Rewards pays', r.signature;
  END IF;
 END LOOP;
 -- daily_v1_wallet_has_room(uuid,date) is dropped below, so it leaves no post-image and is not
 -- pinned by md5. Its replacement assumes exactly this shape: the four allowance numbers and the 4
 -- diamonds asked about on both lines. Anything else stops here.
 IF (SELECT p.prosrc !~ 'daily[ ]*[+][ ]*4[ ]*<=' OR p.prosrc !~ 'monthly[ ]*[+][ ]*4[ ]*<='
       OR p.prosrc !~ '150' OR p.prosrc !~ '110' OR p.prosrc !~ '4500' OR p.prosrc !~ '3300'
     FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_wallet_has_room(uuid,date)'::regprocedure) THEN
  RAISE EXCEPTION 'Review the installed daily_v1_wallet_has_room before replacing it';
 END IF;
END $pin$;

-- ---------------------------------------------------------------------------------------------
-- 1. THE TERMS: ONE VERSIONED PLACE FOR EVERY AMOUNT AND LIMIT
-- ---------------------------------------------------------------------------------------------
CREATE TABLE smarter_private.daily_v1_reward_terms (
 version integer PRIMARY KEY CHECK (version > 0),
 effective_on date NOT NULL UNIQUE,
 checkin integer[] NOT NULL CHECK (cardinality(checkin) = 7 AND 0 <= ALL (checkin) AND 32767 >= ALL (checkin)),
 checkin_vip integer[] NOT NULL CHECK (cardinality(checkin_vip) = 7 AND 0 <= ALL (checkin_vip) AND 32767 >= ALL (checkin_vip)),
 mission integer NOT NULL CHECK (mission BETWEEN 0 AND 32767),
 mission_vip integer NOT NULL CHECK (mission_vip BETWEEN 0 AND 32767),
 daily_limit integer NOT NULL CHECK (daily_limit >= 0),
 daily_limit_vip integer NOT NULL CHECK (daily_limit_vip >= 0),
 window7_limit integer CHECK (window7_limit >= 0),
 window7_limit_vip integer CHECK (window7_limit_vip >= 0),
 window30_limit integer NOT NULL CHECK (window30_limit >= 0),
 window30_limit_vip integer NOT NULL CHECK (window30_limit_vip >= 0),
 ruling text NOT NULL CHECK (length(btrim(ruling)) > 0),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.daily_v1_reward_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.daily_v1_reward_terms FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.daily_v1_reward_terms IS
 'Daily Member Rewards amounts and per-member limits, one row per version. The row with the latest effective_on not after a Chicago reward date is in force on that date. Terms in force are never rewritten: a change is a new version dated after today.';

INSERT INTO smarter_private.daily_v1_reward_terms
 (version, effective_on, checkin, checkin_vip, mission, mission_vip, daily_limit, daily_limit_vip,
  window7_limit, window7_limit_vip, window30_limit, window30_limit_vip, ruling)
VALUES
 (1, '-infinity', ARRAY[0,0,0,0,0,0,0], ARRAY[0,0,0,0,0,0,0], 4, 4, 4, 4, 12, 12, 48, 48,
  'The terms Daily Member Rewards opened with on 2026-12-06 (migration 20261205234210): missions only, 4 a date, 12 per 7 dates, 48 per 30 dates.'),
 (2, (now() AT TIME ZONE 'America/Chicago')::date + 1,
  ARRAY[5,5,10,10,15,15,40], ARRAY[10,10,20,20,30,30,80], 5, 10, 60, 120, NULL, NULL, 600, 1200,
  'Owner-approved 2026-12-22: a weekly check-in ladder, VIP double, daily missions 5 and 10, per-member limits only.');

CREATE FUNCTION smarter_private.daily_v1_reward_terms_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $terms_guard$
DECLARE today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') AND OLD.effective_on <= today THEN
  RAISE EXCEPTION 'Reward Terms In Force Are Never Rewritten. Add A New Version Dated After Today.';
 END IF;
 IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
 IF NEW.effective_on <= today
    OR (TG_OP = 'UPDATE' AND NEW.version <> OLD.version)
    OR (TG_OP = 'INSERT' AND NEW.version <> (SELECT max(t.version) + 1 FROM smarter_private.daily_v1_reward_terms t))
    OR EXISTS (SELECT FROM smarter_private.daily_v1_reward_terms t
               WHERE t.version <> NEW.version AND t.effective_on >= NEW.effective_on) THEN
  RAISE EXCEPTION 'A Reward Terms Version Takes The Next Number And A Later, Future Chicago Date.';
 END IF;
 RETURN NEW;
END $terms_guard$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_reward_terms_guard() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER daily_reward_terms_are_versioned BEFORE INSERT OR UPDATE OR DELETE ON smarter_private.daily_v1_reward_terms
 FOR EACH ROW EXECUTE FUNCTION smarter_private.daily_v1_reward_terms_guard();

CREATE FUNCTION smarter_private.daily_v1_terms(d date) RETURNS smarter_private.daily_v1_reward_terms
LANGUAGE sql STABLE SET search_path='' AS $terms$
 SELECT t.* FROM smarter_private.daily_v1_reward_terms t WHERE t.effective_on <= d ORDER BY t.effective_on DESC LIMIT 1;
$terms$;

-- The VIP test the issuer applies to its allowance, and the feature gates apply to the profile.
CREATE FUNCTION smarter_private.daily_v1_is_vip(u uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $vip$
 SELECT coalesce((SELECT coalesce(p.is_vip,false)
   AND (coalesce(p.vip_tier,'')='lifetime' OR (p.vip_expires_at IS NOT NULL AND p.vip_expires_at>now()))
  FROM public.profiles p WHERE p.id=u),false);
$vip$;

-- Day 1 to 7 of the weekly streak for date d: the run of consecutive Chicago dates before d that
-- hold a World Hub visit or a Club Arena check-in, counted in sevens. A missed date starts at 1.
CREATE FUNCTION smarter_private.daily_v1_streak_day(u uuid,d date) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $streak$
 WITH prior AS (
  SELECT DISTINCT j.reward_date FROM smarter_private.daily_v1_days j
  WHERE j.user_id=u AND j.lane IN ('hub','arena') AND j.reward_date<d
 ), numbered AS (
  SELECT reward_date, row_number() OVER (ORDER BY reward_date DESC)::integer AS back FROM prior
 )
 SELECT 1 + (count(*) FILTER (WHERE reward_date = d - back) % 7)::integer FROM numbered;
$streak$;

-- Diamonds this member can still receive from the programme on date d under the limits in force.
CREATE FUNCTION smarter_private.daily_v1_room(u uuid,d date,vip boolean) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $room$
 SELECT coalesce((SELECT greatest(0, least(
    (CASE WHEN vip THEN t.daily_limit_vip ELSE t.daily_limit END) - used.today,
    (CASE WHEN vip THEN t.window30_limit_vip ELSE t.window30_limit END) - used.month,
    coalesce((CASE WHEN vip THEN t.window7_limit_vip ELSE t.window7_limit END) - used.week, 2147483647)))::integer
  FROM smarter_private.daily_v1_terms(d) t,
   (SELECT coalesce(sum(j.diamonds) FILTER (WHERE j.reward_date = d),0) AS today,
           coalesce(sum(j.diamonds) FILTER (WHERE j.reward_date >= d-6),0) AS week,
           coalesce(sum(j.diamonds),0) AS month
    FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.reward_date BETWEEN d-29 AND d) used),0);
$room$;

-- What a payment of this kind is worth on date d before the member limits: kind is 'checkin' or 'mission'.
CREATE FUNCTION smarter_private.daily_v1_amount(u uuid,kind text,d date,vip boolean) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $amount$
 SELECT coalesce((SELECT CASE kind
    WHEN 'mission' THEN CASE WHEN vip THEN t.mission_vip ELSE t.mission END
    WHEN 'checkin' THEN (CASE WHEN vip THEN t.checkin_vip ELSE t.checkin END)[smarter_private.daily_v1_streak_day(u,d)]
   END FROM smarter_private.daily_v1_terms(d) t),0);
$amount$;

-- What the issuer pays: the amount in force, never more than the room left under the member limits.
CREATE FUNCTION smarter_private.daily_v1_owed(u uuid,kind text,d date,vip boolean) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $owed$
 SELECT least(smarter_private.daily_v1_amount(u,kind,d,vip), smarter_private.daily_v1_room(u,d,vip));
$owed$;

REVOKE ALL ON FUNCTION smarter_private.daily_v1_terms(date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_is_vip(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_streak_day(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_room(uuid,date,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_amount(uuid,text,date,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_owed(uuid,text,date,boolean) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. THE JOURNAL HOLDS ANY WHOLE AMOUNT, NOT ONLY 0 OR 4
-- ---------------------------------------------------------------------------------------------
ALTER TABLE smarter_private.daily_v1_days DROP CONSTRAINT daily_v1_days_diamonds_check;
ALTER TABLE smarter_private.daily_v1_days ADD CONSTRAINT daily_v1_days_diamonds_check CHECK (diamonds >= 0) NOT VALID;
ALTER TABLE smarter_private.daily_v1_days VALIDATE CONSTRAINT daily_v1_days_diamonds_check;
-- The partial index daily_reward_funded_dates (WHERE diamonds=4) is left in place: an index drop needs
-- the maintenance window. It holds only opening-terms receipts and no query reads it any more; every
-- lookup here is served by the primary key (user_id, lane, reward_date).
CREATE OR REPLACE VIEW smarter_private.daily_v1_release_status AS
SELECT mode,starts_on,(now() AT TIME ZONE 'America/Chicago')::date AS current_chicago_date,
 mode='active' AND starts_on<=(now() AT TIME ZONE 'America/Chicago')::date AS effective,
 (SELECT count(*) FROM smarter_private.daily_v1_members) AS initialized_members,
 (SELECT count(*) FROM smarter_private.daily_v1_days WHERE diamonds>0) AS funded_receipts
FROM smarter_private.daily_v1_rollout;
REVOKE ALL ON TABLE smarter_private.daily_v1_release_status FROM PUBLIC, anon, authenticated, service_role;
UPDATE smarter_private.daily_v1_items SET label='Mission Diamonds' WHERE id='mission-diamonds';

-- ---------------------------------------------------------------------------------------------
-- 3. THE PLATFORM ALLOWANCE IS ASKED ABOUT THE AMOUNT ACTUALLY OWED
-- ---------------------------------------------------------------------------------------------
-- The installed body with its two "+4" replaced by the amount. 110 / 150 a day and 3,300 / 4,500 a
-- month are award_diamonds_v2's own platform allowance (ruling 18), mirrored here, not programme terms.
DROP FUNCTION smarter_private.daily_v1_wallet_has_room(uuid,date);
CREATE FUNCTION smarter_private.daily_v1_wallet_has_room(u uuid,d date,amount integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $function$
 WITH wallet AS (
  SELECT coalesce(p.is_vip,false) AND (coalesce(p.vip_tier,'')='lifetime' OR p.vip_expires_at>now()) AS vip
   FROM public.profiles p WHERE p.id=u
 ), used AS (
  SELECT * FROM smarter_private.daily_v1_cap_usage(u,d)
 )
 SELECT used.daily+amount<=CASE WHEN wallet.vip IS TRUE THEN 150 ELSE 110 END AND
        used.monthly+amount<=CASE WHEN wallet.vip IS TRUE THEN 4500 ELSE 3300 END FROM wallet,used;
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_wallet_has_room(uuid,date,integer) FROM PUBLIC, anon, authenticated, service_role;

-- A settled recovery is counted at the amount its dated journal row records, not at a literal 4.
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_cap_usage(u uuid,d date)
RETURNS TABLE(daily bigint,monthly bigint) LANGUAGE sql STABLE SET search_path='' AS $function$
 WITH bounds AS (
  SELECT date_trunc('month',d::timestamp)::date AS first_day,
         (date_trunc('month',d::timestamp)+interval '1 month')::date AS next_month
 ), corrections AS (
  SELECT c.reward_date AS earned_date,t.id AS wallet_id,t.amount
  FROM smarter_private.daily_v1_recovery_cases c
  JOIN smarter_private.daily_v1_days j ON j.user_id=c.user_id AND j.lane='missions' AND j.reward_date=c.reward_date
   AND j.funding_reason='staff_correction' AND j.diamonds>0
  JOIN public.ca_diamond_adjustment_receipts r ON r.adjustment_id=c.adjustment_id
  JOIN public.ca_mint_ledger m ON m.op_id='diamond-adjustment:'||c.adjustment_id||':mint:player'
  JOIN public.diamond_transactions t ON t.id=m.diamond_tx_id
  JOIN public.diamond_reward_catalog catalog ON catalog.action_key='daily_v1_mission' AND catalog.counts_toward_daily_cap
  CROSS JOIN bounds b
  WHERE c.user_id=u AND c.reward_date>=b.first_day AND c.reward_date<b.next_month
   AND r.target_kind='diamond_wallet' AND r.target_id=u AND r.amount=j.diamonds AND r.settled_at IS NOT NULL
   AND r.receipt @> jsonb_build_object('ok',true,'status','settled','asset','diamonds',
       'target_kind','diamond_wallet','target_id',u,'adjustment_id',c.adjustment_id,
       'amount',j.diamonds::integer,'direction','credit','source',r.source,
       'reason','Daily Missions recovery '||c.reward_date||' case '||c.case_id)
   AND nullif(r.receipt->>'proposed_by','') IS NOT NULL
   AND nullif(r.receipt->>'approved_by','') IS NOT NULL
   AND r.receipt->>'proposed_by'<>r.receipt->>'approved_by'
   AND m.asset='diamonds' AND m.action='mint' AND m.holder_type='player' AND m.holder_id=u AND m.amount=j.diamonds
   AND t.user_id=u AND t.amount=j.diamonds AND t.type='earn' AND t.transaction_type='mint'
   AND t.source='the_mint' AND t.counterparty='issuance' AND t.issuance_class='admin'
   AND t.metadata->>'op_id'=m.op_id AND t.reference_id=m.op_id
 ), earned AS (
  SELECT (t.created_at AT TIME ZONE 'America/Chicago')::date AS earned_date,t.amount
  FROM public.diamond_transactions t
  JOIN public.diamond_reward_catalog c ON c.action_key=t.transaction_type
  CROSS JOIN bounds b
  WHERE t.user_id=u AND t.amount>0 AND c.counts_toward_daily_cap
   AND t.created_at>=b.first_day::timestamp AT TIME ZONE 'America/Chicago'
   AND t.created_at<b.next_month::timestamp AT TIME ZONE 'America/Chicago'
   AND NOT EXISTS (SELECT FROM corrections paid WHERE paid.wallet_id=t.id)
  UNION ALL SELECT earned_date,amount FROM corrections
 )
 SELECT coalesce(sum(amount) FILTER(WHERE earned_date=d),0)::bigint,
        coalesce(sum(amount),0)::bigint FROM earned;
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_cap_usage(uuid,date) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. MISSIONS PAY THE AMOUNT IN FORCE
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_settle_missions(u uuid,d date,n integer) RETURNS void LANGUAGE plpgsql VOLATILE
SET search_path='' AS $function$
DECLARE verified int; unpaid int; result jsonb; refusal text;
BEGIN
 SELECT count(*), count(*) FILTER (WHERE owner='daily_v1') INTO verified,unpaid FROM smarter_private.daily_v1_answers
 WHERE user_id=u AND reward_date=d;
 IF verified<2 THEN RETURN; END IF;
 PERFORM smarter_private.daily_v1_record_mission_day(u,d,n);
 IF unpaid<2 OR EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date=d AND diamonds>0) THEN RETURN; END IF;
 IF smarter_private.daily_v1_owed(u,'mission',d,smarter_private.daily_v1_is_vip(u))<=0 THEN
   UPDATE smarter_private.daily_v1_days SET funding_reason='rolling_cap' WHERE user_id=u AND lane='missions' AND reward_date=d; RETURN;
 END IF;
 -- A Partial Platform Allowance Cannot Produce A Partial Award. The Inner Subtransaction Rolls Back All Issuer Writes.
 BEGIN
  BEGIN
   result:=public.award_diamonds_v2(u,'daily_v1_mission','challenge_claim:daily_v1_mission:'||u||':'||d,NULL,
                                   jsonb_build_object('_source','sp_daily_rewards_v1'));
  EXCEPTION WHEN insufficient_privilege OR lock_not_available THEN
   -- All issuer writes roll back together. Keep the two accepted answers and the earned seal.
   RAISE WARNING 'Daily Missions issuer unavailable (%)', SQLSTATE;
   UPDATE smarter_private.daily_v1_days SET funding_reason='issuer_unavailable'
    WHERE user_id=u AND lane='missions' AND reward_date=d;
   RETURN;
  END;
  IF coalesce((result->>'success')::boolean,false) AND (result->>'awarded')::integer>0
     AND NOT coalesce((result->>'capped')::boolean,false) THEN
   UPDATE smarter_private.daily_v1_days SET diamonds=(result->>'awarded')::integer,items=array_append(items,'mission-diamonds'),funding_reason='funded'
   WHERE user_id=u AND lane='missions' AND reward_date=d;
  ELSIF coalesce((result->>'success')::boolean,false) THEN
   RAISE EXCEPTION USING ERRCODE='P0404',MESSAGE='Partial Allowance';
  ELSE
   refusal:=coalesce(result->>'reason','issuer_unavailable');
   UPDATE smarter_private.daily_v1_days SET funding_reason=refusal WHERE user_id=u AND lane='missions' AND reward_date=d;
  END IF;
 EXCEPTION WHEN SQLSTATE 'P0407' THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='accounting_limit' WHERE user_id=u AND lane='missions' AND reward_date=d;
 WHEN SQLSTATE 'P0404' THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='insufficient_allowance' WHERE user_id=u AND lane='missions' AND reward_date=d;
 END;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_settle_missions(uuid,date,integer) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. THE CHECK-IN PAYS ONCE PER CHICAGO DATE
-- ---------------------------------------------------------------------------------------------
-- Called under the member reward lock by the World Hub visit and the Club Arena claim. The row of
-- the lane that reached the wallet first carries the receipt. A refusal never undoes the stamp or
-- the claimed item, and the member's next visit or claim on the same date asks again.
CREATE FUNCTION smarter_private.daily_v1_settle_checkin(u uuid,d date,l text) RETURNS void LANGUAGE plpgsql VOLATILE
SET search_path='' AS $function$
DECLARE result jsonb; refusal text; vip boolean;
BEGIN
 IF l IS NULL OR l NOT IN ('hub','arena')
    OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane=l AND reward_date=d)
    OR EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane IN ('hub','arena') AND reward_date=d AND diamonds>0) THEN
  RETURN;
 END IF;
 vip:=smarter_private.daily_v1_is_vip(u);
 -- Terms that pay nothing for a check-in leave the receipt exactly as it was.
 IF smarter_private.daily_v1_amount(u,'checkin',d,vip)<=0 THEN RETURN; END IF;
 IF smarter_private.daily_v1_owed(u,'checkin',d,vip)<=0 THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='rolling_cap' WHERE user_id=u AND lane=l AND reward_date=d; RETURN;
 END IF;
 -- A Partial Platform Allowance Cannot Produce A Partial Award. The Inner Subtransaction Rolls Back All Issuer Writes.
 BEGIN
  BEGIN
   result:=public.award_diamonds_v2(u,'daily_v1_checkin','daily_v1_checkin:'||u||':'||d,NULL,
                                   jsonb_build_object('_source','sp_daily_rewards_v1'));
  EXCEPTION WHEN insufficient_privilege OR lock_not_available THEN
   RAISE WARNING 'Daily Check-In issuer unavailable (%)', SQLSTATE;
   UPDATE smarter_private.daily_v1_days SET funding_reason='issuer_unavailable'
    WHERE user_id=u AND lane=l AND reward_date=d;
   RETURN;
  END;
  IF coalesce((result->>'success')::boolean,false) AND (result->>'awarded')::integer>0
     AND NOT coalesce((result->>'capped')::boolean,false) THEN
   UPDATE smarter_private.daily_v1_days SET diamonds=(result->>'awarded')::integer,funding_reason='funded'
   WHERE user_id=u AND lane=l AND reward_date=d;
  ELSIF coalesce((result->>'success')::boolean,false) THEN
   RAISE EXCEPTION USING ERRCODE='P0404',MESSAGE='Partial Allowance';
  ELSE
   refusal:=coalesce(result->>'reason','issuer_unavailable');
   UPDATE smarter_private.daily_v1_days SET funding_reason=refusal WHERE user_id=u AND lane=l AND reward_date=d;
  END IF;
 EXCEPTION WHEN SQLSTATE 'P0407' THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='accounting_limit' WHERE user_id=u AND lane=l AND reward_date=d;
 WHEN SQLSTATE 'P0404' THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='insufficient_allowance' WHERE user_id=u AND lane=l AND reward_date=d;
 END;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_settle_checkin(uuid,date,text) FROM PUBLIC, anon, authenticated, service_role;

-- The issuer registers the action. Its amount is read from the terms, so the catalog number is
-- the free member's day-one amount for the reward list and is never what the issuer pays.
UPDATE public.diamond_reward_catalog SET diamonds=(SELECT t.mission FROM smarter_private.daily_v1_reward_terms t WHERE t.version=2)
 WHERE action_key='daily_v1_mission';
INSERT INTO public.diamond_reward_catalog(action_key,diamonds,max_per_day,counts_toward_daily_cap,lifetime,category,active)
SELECT 'daily_v1_checkin',t.checkin[1],1,true,false,'daily',true FROM smarter_private.daily_v1_reward_terms t WHERE t.version=2;

-- ---------------------------------------------------------------------------------------------
-- 6. THE INSTALLED ISSUER, RPC AND PROFILE GUARD ARE EDITED IN PLACE
-- ---------------------------------------------------------------------------------------------
-- Each edit is anchored on text that must occur exactly once in the pinned source. Afterwards the
-- installed source must be exactly the pinned source with those edits, under the same identity,
-- grants and configuration.
DO $in_place$
DECLARE
 r record; e record; definition text; edited text; after_definition text; prior_oid oid;
 prior_acl aclitem[]; prior_config text[]; prior_definer boolean;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.award_diamonds_v2(uuid,text,text,text,jsonb)','1ddaa4a48a0f072088dfd9e1979f3897'),
  ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)','7337b00fdbc478d3ffa96a4394ba3445'),
  ('public.fn_guard_profile_privileged_columns()','be78829bb1d955ec2b7fb59c226f0dae')
 ) AS reviewed(signature,pin) LOOP
  prior_oid:=r.signature::regprocedure;
  definition:=pg_get_functiondef(prior_oid);
  IF md5(definition)<>r.pin THEN RAISE EXCEPTION 'Review the installed source before changing %',r.signature; END IF;
  SELECT p.proacl,p.proconfig,p.prosecdef INTO prior_acl,prior_config,prior_definer FROM pg_proc p WHERE p.oid=prior_oid;
  edited:=definition;
  FOR e IN SELECT * FROM (VALUES
   -- The check-in is admitted only from the reward RPC, for a member in the programme, under the
   -- one reference for today's Chicago date, with a visit or claim recorded and no check-in paid.
   ('public.award_diamonds_v2(uuid,text,text,text,jsonb)',1,
    $before$      RETURN jsonb_build_object('success',false,'awarded',0,'reason','verified_receipt_required');
    END IF;$before$,
    $after$      RETURN jsonb_build_object('success',false,'awarded',0,'reason','verified_receipt_required');
    END IF;
    IF p_action_key='daily_v1_checkin' AND
      (p_metadata->>'_source' IS DISTINCT FROM 'sp_daily_rewards_v1'
       OR NOT smarter_private.daily_v1_uses_program(p_user_id,(now() AT TIME ZONE 'America/Chicago')::date)
       OR p_reference_id IS DISTINCT FROM 'daily_v1_checkin:'||p_user_id||':'||((now() AT TIME ZONE 'America/Chicago')::date)
       OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=p_user_id AND j.lane IN ('hub','arena') AND j.reward_date=(now() AT TIME ZONE 'America/Chicago')::date)
       OR EXISTS(SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=p_user_id AND j.lane IN ('hub','arena') AND j.reward_date=(now() AT TIME ZONE 'America/Chicago')::date AND j.diamonds>0)) THEN
      RETURN jsonb_build_object('success',false,'awarded',0,'reason','checkin_receipt_required');
    END IF;$after$),
   -- Both programme actions are paid the amount the versioned terms owe, never the catalog number.
   ('public.award_diamonds_v2(uuid,text,text,text,jsonb)',2,
    $before$    v_requested := COALESCE(v_base_diamonds, 0);
$before$,
    $after$    v_requested := COALESCE(v_base_diamonds, 0);
    IF p_action_key IN ('daily_v1_mission', 'daily_v1_checkin') THEN
        v_requested := COALESCE(smarter_private.daily_v1_owed(p_user_id,
            CASE p_action_key WHEN 'daily_v1_mission' THEN 'mission' ELSE 'checkin' END, v_today, v_is_vip), 0);
    END IF;
$after$),
   -- The VIP double is in the terms; the share-streak multiplier applies to neither action.
   ('public.award_diamonds_v2(uuid,text,text,text,jsonb)',3,
    $before$        IF p_action_key IN ('daily_v1_mission', 'vip_stipend')$before$,
    $after$        IF p_action_key IN ('daily_v1_mission', 'daily_v1_checkin', 'vip_stipend')$after$),
   -- A visit pays the check-in, and a later visit on the same date asks again after a refusal.
   ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)',1,
    $before$   new_visit:=true;
  END IF;
$before$,
    $after$   new_visit:=true;
  END IF;
  PERFORM smarter_private.daily_v1_settle_checkin(u,d,'hub');
$after$),
   ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)',2,
    $before$      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now() WHERE o.user_id=u AND o.item=p_item AND o.earned_on=d;
    END IF;
   END IF;
  END IF;
$before$,
    $after$      UPDATE smarter_private.daily_v1_ownership o SET equipped_at=now() WHERE o.user_id=u AND o.item=p_item AND o.earned_on=d;
    END IF;
   END IF;
  END IF;
  PERFORM smarter_private.daily_v1_settle_checkin(u,d,'arena');
$after$),
   ('public.fn_guard_profile_privileged_columns()',1,
    $before$     OR v_stack ~ 'function smarter_private[.]daily_v1_settle_missions[(]'
$before$,
    $after$     OR v_stack ~ 'function smarter_private[.]daily_v1_settle_missions[(]'
     -- DAILY CHECK-IN (2026-12-22): a World Hub visit or Club Arena claim pays the
     -- weekly ladder through award_diamonds_v2 under the player's JWT.
     OR v_stack ~ 'function smarter_private[.]daily_v1_settle_checkin[(]'
$after$)
  ) AS edits(signature,step,before_text,after_text) WHERE edits.signature=r.signature ORDER BY edits.step LOOP
   IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
    RAISE EXCEPTION 'Anchor % of % was not found exactly once',e.step,r.signature;
   END IF;
   edited:=replace(edited,e.before_text,e.after_text);
  END LOOP;
  EXECUTE edited;
  after_definition:=pg_get_functiondef(r.signature::regprocedure);
  IF r.signature::regprocedure::oid<>prior_oid OR after_definition IS DISTINCT FROM edited OR
     NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=prior_oid
       AND p.proacl IS NOT DISTINCT FROM prior_acl
       AND p.proconfig IS NOT DISTINCT FROM prior_config AND p.prosecdef=prior_definer) THEN
   RAISE EXCEPTION 'Unrelated source, identity, grants or configuration changed for %',r.signature;
  END IF;
 END LOOP;
 IF has_function_privilege('anon','public.fn_guard_profile_privileged_columns()','EXECUTE')
    OR has_function_privilege('authenticated','public.fn_guard_profile_privileged_columns()','EXECUTE')
    OR has_function_privilege('anon','public.award_diamonds_v2(uuid,text,text,text,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.award_diamonds_v2(uuid,text,text,text,jsonb)','EXECUTE') THEN
  RAISE EXCEPTION 'The issuer or the profile guard is executable by a browser role';
 END IF;
 PERFORM public.fn_ca_declare_guard_redefinition('fn_guard_profile_privileged_columns',
  'migration 20261223045500_daily_member_rewards_pay_a_weekly_check_in_ladder');
END $in_place$;

-- ---------------------------------------------------------------------------------------------
-- 7. THE STATUS A CLIENT READS CARRIES THE NUMBERS IT SHOWS
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_status(u uuid,l text,d date) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path='' AS $function$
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
 FROM smarter_private.daily_v1_days c WHERE c.user_id=u AND c.lane IN ('hub','arena') AND c.reward_date=d
 ORDER BY c.diamonds DESC,(c.funding_reason IS NULL),c.created_at LIMIT 1;
 offer:=CASE WHEN l='missions' AND coalesce(j.diamonds,0)=0 THEN smarter_private.daily_v1_owed(u,'mission',d,vip)
             WHEN l<>'missions' AND coalesce((checkin->>'diamonds')::int,0)=0 THEN smarter_private.daily_v1_owed(u,'checkin',d,vip)
             ELSE 0 END;
 SELECT coalesce(jsonb_agg(smarter_private.daily_v1_day_json(recent) ORDER BY recent.reward_date DESC),'[]') INTO hist
 FROM (SELECT j2.* FROM smarter_private.daily_v1_days j2 WHERE j2.user_id=u AND j2.lane=l ORDER BY j2.reward_date DESC LIMIT 28) recent;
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
  'tasks',CASE WHEN l='missions' THEN (SELECT jsonb_agg(jsonb_build_object('index',t.n,'title',t.title,'prompt',t.prompt,
     'options',t.options,'kind',CASE WHEN t.correct IS NULL THEN 'note' ELSE 'choice' END,
     'completed',a.objective IS NOT NULL,'source',a.owner) ORDER BY t.n) FROM smarter_private.daily_v1_tasks t
     LEFT JOIN smarter_private.daily_v1_answers a ON a.user_id=u AND a.reward_date=d AND a.objective=t.n WHERE t.slot=s)
     ELSE '[]'::jsonb END);
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_status(uuid,text,date) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 8. A STAFF DESK CORRECTION PAYS WHAT WAS IN FORCE ON ITS EARNED DATE
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_record_staff_correction() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $function$
DECLARE
 signature text[];
 evidence smarter_private.daily_v1_recovery_cases;
 journal smarter_private.daily_v1_days;
 terms smarter_private.daily_v1_reward_terms;
 vip_amount boolean;
 u uuid := NEW.target_id;
 d date;
 today date := (now() AT TIME ZONE 'America/Chicago')::date;
 n integer;
BEGIN
 signature:=regexp_match(NEW.receipt->>'reason','^Daily Missions recovery ([0-9]{4}-[0-9]{2}-[0-9]{2}) case ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
 IF signature IS NULL OR NEW.target_kind<>'diamond_wallet' OR NEW.amount IS NULL OR NEW.amount<=0 OR u IS NULL
    OR NEW.receipt->>'direction' IS DISTINCT FROM 'credit'
    OR NULLIF(NEW.receipt->>'proposed_by','') IS NULL OR NULLIF(NEW.receipt->>'approved_by','') IS NULL
    OR NEW.receipt->>'proposed_by'=NEW.receipt->>'approved_by' THEN
  RAISE EXCEPTION 'Expected a dated mission correction with independent approval and a verified case';
 END IF;
 d:=signature[1]::date;
 IF d>today THEN RAISE EXCEPTION 'Mission corrections cannot fund a future Chicago date'; END IF;
 terms:=smarter_private.daily_v1_terms(d);
 IF terms.version IS NULL OR NEW.amount NOT IN (terms.mission,terms.mission_vip) THEN
  RAISE EXCEPTION 'A mission correction pays the mission amount in force on its earned date: % diamonds, or % for a member who was VIP that day',terms.mission,terms.mission_vip;
 END IF;
 -- The private evidence review verifies the member's tier on the earned date; the amount states it.
 vip_amount:=NEW.amount=terms.mission_vip AND terms.mission_vip<>terms.mission;
 -- Staff settlement already owns the wallet row. Avoid taking these locks in the reverse order from a member claim.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0)) THEN
  RAISE EXCEPTION 'Member reward operation in progress; retry settlement' USING ERRCODE='55P03';
 END IF;
 SELECT * INTO evidence FROM smarter_private.daily_v1_recovery_cases c
 WHERE c.case_id=signature[2]::uuid AND c.user_id=u AND c.reward_date=d FOR UPDATE;
 IF NOT FOUND OR evidence.adjustment_id IS NOT NULL THEN RAISE EXCEPTION 'Missing or already settled mission recovery case'; END IF;
 IF NOT EXISTS (SELECT FROM smarter_private.daily_v1_members m WHERE m.user_id=u AND m.starts_on<=d)
    OR NOT EXISTS (SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u AND a.reward_date=d AND a.owner='daily_v1') THEN
  RAISE EXCEPTION 'Missing original board evidence on the earned date';
 END IF;
 SELECT * INTO journal FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane='missions' AND j.reward_date=d;
 IF journal.diamonds>0 OR (journal.funding_reason IS NOT NULL AND journal.funding_reason<>'issuer_unavailable')
    OR EXISTS (SELECT FROM public.diamond_transactions t WHERE t.user_id=u AND t.amount>0
        AND (t.reference_id='challenge_claim:daily_v1_mission:'||u||':'||d OR
          (t.transaction_type='daily_v1_mission' AND (t.created_at AT TIME ZONE 'America/Chicago')::date=d))) THEN
  RAISE EXCEPTION 'The dated reward already has funding or an issuer policy decision';
 END IF;
 -- Adding the amount may affect later rolling windows. Check each funded endpoint in the next 29 days and the
 -- earned date itself, each against the limits in force on that endpoint.
 IF EXISTS (
  SELECT FROM (SELECT d AS endpoint UNION SELECT reward_date FROM smarter_private.daily_v1_days
      WHERE user_id=u AND diamonds>0 AND reward_date BETWEEN d+1 AND d+29) e
  CROSS JOIN LATERAL smarter_private.daily_v1_terms(e.endpoint) lim
  CROSS JOIN LATERAL (SELECT coalesce(sum(j.diamonds) FILTER(WHERE j.reward_date=d),0) AS daily,
      coalesce(sum(j.diamonds) FILTER(WHERE j.reward_date>=e.endpoint-6),0) AS weekly,
      coalesce(sum(j.diamonds),0) AS monthly FROM smarter_private.daily_v1_days j
      WHERE j.user_id=u AND j.reward_date BETWEEN e.endpoint-29 AND e.endpoint) used
  WHERE (e.endpoint=d AND used.daily+NEW.amount>CASE WHEN vip_amount THEN lim.daily_limit_vip ELSE lim.daily_limit END)
     OR (e.endpoint<=d+6 AND used.weekly+NEW.amount>CASE WHEN vip_amount THEN lim.window7_limit_vip ELSE lim.window7_limit END)
     OR used.monthly+NEW.amount>CASE WHEN vip_amount THEN lim.window30_limit_vip ELSE lim.window30_limit END
 ) OR NOT coalesce(smarter_private.daily_v1_wallet_has_room(u,d,NEW.amount::integer),false)
   OR EXISTS(SELECT FROM public.ca_payout_freeze f WHERE f.scope='diamond_issuance' AND f.cleared_at IS NULL) THEN
  RAISE EXCEPTION 'Funding limits or an issuance freeze prevent mission correction';
 END IF;
 IF journal.user_id IS NULL THEN
  -- Progress numbers are awarded in settlement order. Preserve all issued milestones and today's partially answered board.
  IF d<today AND EXISTS (SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u AND a.reward_date=today)
    AND NOT EXISTS (SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane='missions' AND j.reward_date=today) THEN
   RAISE EXCEPTION 'Finish or close the current board before adding historical progress';
  END IF;
  n:=smarter_private.daily_v1_next_day(u,'missions');
  PERFORM smarter_private.daily_v1_record_mission_day(u,d,n);
 END IF;
 UPDATE smarter_private.daily_v1_days SET diamonds=NEW.amount::integer, funding_reason='staff_correction', items=array_append(items,'mission-diamonds')
  WHERE user_id=u AND lane='missions' AND reward_date=d;
 UPDATE smarter_private.daily_v1_recovery_cases SET adjustment_id=NEW.adjustment_id WHERE case_id=evidence.case_id;
 RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_record_staff_correction() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 9. DAILY MISSIONS STREAK MILESTONES
-- ---------------------------------------------------------------------------------------------
-- 30 / 60 / 100 days pay 250 / 500 / 1,000 (were 1,000 / 2,500 / 6,000), the same for every member.
-- A claim already written to daily_challenge_milestone_claims keeps the amount it recorded, so the
-- daily_mission_milestones line in diamond_engine_daily_caps stays where a still-owed claim needs it.
UPDATE public.daily_challenge_milestones
   SET reward_diamonds = CASE days WHEN 30 THEN 250 WHEN 60 THEN 500 WHEN 100 THEN 1000 END
 WHERE days IN (30, 60, 100);

-- ---------------------------------------------------------------------------------------------
-- 10. EVERY NEW AND EDITED BODY RUNS ONCE BEFORE COMMIT
-- ---------------------------------------------------------------------------------------------
-- @probe-for: public.award_diamonds_v2
-- @probe-for: public.sp_daily_rewards_v1
-- @probe-for: smarter_private.daily_v1_settle_missions
-- @probe-for: smarter_private.daily_v1_settle_checkin
-- @probe-for: smarter_private.daily_v1_status
-- @probe-for: smarter_private.daily_v1_cap_usage
-- @probe-for: smarter_private.daily_v1_wallet_has_room
-- @probe-for: smarter_private.daily_v1_terms
-- @probe-for: smarter_private.daily_v1_is_vip
-- @probe-for: smarter_private.daily_v1_streak_day
-- @probe-for: smarter_private.daily_v1_room
-- @probe-for: smarter_private.daily_v1_amount
-- @probe-for: smarter_private.daily_v1_owed
DO $probe$
DECLARE subject uuid := gen_random_uuid(); today date := (now() AT TIME ZONE 'America/Chicago')::date; result jsonb;
 opens date := (SELECT effective_on FROM smarter_private.daily_v1_reward_terms WHERE version=2);
BEGIN
 IF (smarter_private.daily_v1_terms(today)).version<>1 OR (smarter_private.daily_v1_terms(opens)).version<>2 THEN
  RAISE EXCEPTION 'The opening terms hold until the new terms take effect'; END IF;
 IF smarter_private.daily_v1_is_vip(subject) OR smarter_private.daily_v1_streak_day(subject,opens)<>1 THEN
  RAISE EXCEPTION 'An unknown member is a free member on day one'; END IF;
 IF smarter_private.daily_v1_amount(subject,'checkin',opens,false)<>5 OR smarter_private.daily_v1_amount(subject,'checkin',opens,true)<>10
    OR smarter_private.daily_v1_amount(subject,'mission',opens,false)<>5 OR smarter_private.daily_v1_amount(subject,'mission',opens,true)<>10
    OR smarter_private.daily_v1_room(subject,opens,false)<>60 OR smarter_private.daily_v1_room(subject,opens,true)<>120
    OR smarter_private.daily_v1_owed(subject,'checkin',opens,true)<>10 THEN
  RAISE EXCEPTION 'The approved amounts and limits are not what the terms return'; END IF;
 IF smarter_private.daily_v1_amount(subject,'checkin',today,true)<>0 OR smarter_private.daily_v1_owed(subject,'mission',today,true)<>4 THEN
  RAISE EXCEPTION 'The opening terms pay missions four and check-ins nothing'; END IF;
 PERFORM smarter_private.daily_v1_cap_usage(subject,today);
 PERFORM smarter_private.daily_v1_wallet_has_room(subject,today,5);
 PERFORM smarter_private.daily_v1_settle_missions(subject,today,1);
 PERFORM smarter_private.daily_v1_settle_checkin(subject,today,'hub');
 result:=smarter_private.daily_v1_status(subject,'arena',today);
 IF result->'terms'->>'version' IS DISTINCT FROM '1' OR (result->>'funded')::boolean THEN
  RAISE EXCEPTION 'An unregistered member is offered no diamonds under the opening terms'; END IF;
 result:=public.award_diamonds_v2(subject,'daily_v1_checkin','unverified',NULL,'{}'::jsonb);
 IF result->>'reason' IS DISTINCT FROM 'checkin_receipt_required' OR result->>'awarded' IS DISTINCT FROM '0' THEN
  RAISE EXCEPTION 'An unverified check-in must be refused before a wallet write'; END IF;
 result:=public.award_diamonds_v2(subject,'daily_v1_mission','unverified',NULL,'{}'::jsonb);
 IF result->>'reason' IS DISTINCT FROM 'verified_receipt_required' THEN
  RAISE EXCEPTION 'An unverified mission must still be refused before a wallet write'; END IF;
 PERFORM set_config('request.jwt.claim.sub',subject::text,true);
 result:=public.sp_daily_rewards_v1('hub','status');
 IF result->>'program' IS DISTINCT FROM 'legacy' THEN RAISE EXCEPTION 'An unregistered account stays on its existing route'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Every pinned function's post-image: seven changed, two read and left exactly as they were.
DO $post$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.award_diamonds_v2(uuid,text,text,text,jsonb)','b5c25fecbd64dc3a62e3106fd9cea23c'),
  ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)','de175aceffc7d2202e291f4ea6fc797f'),
  ('public.fn_guard_profile_privileged_columns()','6ccdfd8d15ebdfb65977e1d00b3975dc'),
  ('smarter_private.daily_v1_settle_missions(uuid,date,integer)','c0d06bb3fa29426f78987364669bd69c'),
  ('smarter_private.daily_v1_status(uuid,text,date)','e7209aaa5c10c08ed54e3e7d9c8905f0'),
  ('smarter_private.daily_v1_cap_usage(uuid,date)','d42f34d7b6c8e497f022aa2b6be90452'),
  ('smarter_private.daily_v1_record_staff_correction()','886616bdbd22c545166b1439086caa5a'),
  ('smarter_private.daily_v1_record_mission_day(uuid,date,integer)','54baea5a54607bba8fd70b48a9d54dc8'),
  ('smarter_private.daily_v1_uses_program(uuid,date)','c18e5654cd66ee148f50dbcbc7c71288')
 ) AS installed(signature,post) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
   RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
  END IF;
 END LOOP;
END $post$;
COMMIT;
