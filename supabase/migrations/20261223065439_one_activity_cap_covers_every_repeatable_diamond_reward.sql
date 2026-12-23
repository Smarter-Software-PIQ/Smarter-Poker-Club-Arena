-- 20261223065439_one_activity_cap_covers_every_repeatable_diamond_reward.sql
--
-- ONE ACTIVITY CAP COVERS EVERY REPEATABLE DIAMOND REWARD
--
-- WHAT WAS WRONG. What one person could earn in a date depended on which function paid it. The reward
-- catalog had 110 / 150 a date and 3,300 / 4,500 a calendar month in award_diamonds_v2's body, copied
-- into the bonus readout. Challenges had 4,000 a date and trivia 2,000 in diamond_engine_daily_caps,
-- where no person reaches them, and there the only answer over the limit was an exception. Easter eggs
-- sat outside every limit, up to 1,000 each. Nothing added the lines up, so horses earned about 6,400
-- diamonds each in 30 days from activity while a member checking in every day earned 4.
--
-- WHAT THIS DOES (owner-approved 2026-12-22). One versioned row, smarter_private.diamond_activity_terms,
-- holds the limits and every path reads it:
--   per person, America/Chicago dates    300 a date, 3,000 per 30 rolling dates; VIP 600 and 6,000
--   social (posts, shares, comments, reactions, follows, watching) at most 50 a date inside it
--   an easter egg pays at most 100, inside it
-- Inside: check-in, Daily Missions, Challenges, trivia solo modes, social, repeatable training rewards,
-- easter eggs, and every other catalog action that counts_toward_daily_cap. Outside: one-time grants,
-- referrals, purchases, PvP and tournament winnings, Diamond Spins prizes, streak milestones.
-- The limits apply to every account the same way; no function here reads is_horse to decide them.
--
-- HOW. The journal trigger counts each credit into smarter_private.diamond_activity_days in the paying
-- transaction, after taking the person's wallet row lock, and refuses one that exceeds the room
-- (P0407). Each path asks for the room first under the same lock and answers "limit reached" itself:
--   award_diamonds_v2            daily_cap / monthly_cap, as before, now against the one cap
--   add_diamonds_to_balance      success false, error activity_limit (trivia awards by the service)
--   a trivia run                 pays the room left; the run settles, limit_reached on its receipt
--   the trivia prize wheel       no room: the spin is not taken. Otherwise pays the room left
--   Challenge claims             oldest first while there is room; the others stay claimable and are
--                                named in limitedIds. A reward worth more than half a date's limit (the
--                                monthly 500 to 800) is paid in parts, because it could never fit whole
--   the horse claim run          unchanged: the refusal carries the rule name it already defers on
-- A replay is answered from the journal or the receipt before any room is asked for, so it uses none.
-- The count starts on the date this installs. Earlier earnings are not held against anyone.
--
-- ALSO HERE, from the same approved plan:
--   First purchase pays 100 (was 25), and is paid. Nothing awarded it: no row of it exists although
--   five people have bought. The card settlement now does, once per person.
--   The 2,000-a-month lifetime diamond grant stops for horses (1,062 accounts) and continues for the 24
--   other lifetime members. Owner ruling 2026-12-22, a listed exception to CLAUDE.md 10.5. The accounts
--   are told apart by profiles.is_horse. Lots already granted are left alone.
--   The catalog_v2 line, 500 a date, refused the 1,000 profile survey outright. It is 5,000 now, a fuse
--   on one-time grants only.
--
-- Installs after 20261223045500 (the check-in ladder), whose post-images it pins.
--
-- @replaces-md5: public.fn_ca_diamond_cap_headroom(integer)=d510ce8a9e2cb3c71d41c0523e51894d
-- @replaces-md5: public.award_diamonds_v2(uuid,text,text,text,jsonb)=b5c25fecbd64dc3a62e3106fd9cea23c
-- @replaces-md5: public.fn_ca_diamond_earn_ledger()=9d429da6332a536560aff4be0cb0c1fa
-- @replaces-md5: public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)=090792c2badce829e97bd265fa47d0b1
-- @replaces-md5: public.claim_daily_challenge_serialized_body(uuid,uuid,numeric)=b1394ddf8ea29a658412509fdacf9fe2
-- @replaces-md5: public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)=8822610444f191d1e2d1843270c9f67b
-- @replaces-md5: public.claim_daily_challenges(uuid,uuid[],uuid)=84fd1235f0534f8af52ae3891083c55d
-- @replaces-md5: public.get_daily_challenge_dashboard_serialized_body(text,text[],text,text[],text,text[])=ffd9c20e2bddfded99bc25a0c384c95b
-- @replaces-md5: public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)=50ff80108b86eabe813437d5a2b1f680
-- @replaces-md5: public.fn_trivia_prize_wheel_spin(uuid)=b90fa41c827d01892854996f66c1e853
-- @replaces-md5: public.grant_lifetime_vip_monthly_diamonds(uuid,date)=106bea2204a32e649f3ddf5d80df1720
-- @replaces-md5: public.economy_invariants()=ff810a417bcf5bec33764739ed5efdb8
-- @replaces-md5: smarter_private.daily_v1_record_staff_correction()=886616bdbd22c545166b1439086caa5a
-- @replaces-md5: public.settle_diamond_card_purchase_atomic(uuid,text,text)=91183d810fc48e52616be145c5327cfd
-- @replaces-md5: public.fn_ca_daily_bonus_caps(uuid,boolean)=24d52cfb9818bb0ca528a233a8bd79f3
-- @probe-exempt: public.fn_ca_diamond_earn_ledger is the journal trigger. The PostgreSQL contract attaches it and pays every path through it.
-- @probe-exempt: smarter_private.daily_v1_record_staff_correction is the Staff Desk receipt trigger. The PostgreSQL contracts settle corrections through it.
-- @probe-exempt: smarter_private.diamond_activity_terms_guard is the terms table trigger. The PostgreSQL contract writes through it.
-- @probe-exempt: public.fn_ca_diamond_cap_headroom is a read-only report over fourteen days of awards. One verdict text changes; the PostgreSQL contract reads it.
-- @probe-exempt: public.economy_invariants scans the whole catalog and every profile, with its own 120 second limit. One check in it changes; the PostgreSQL contract reads that check.
-- @live-proof: (SELECT count(*) = 1 FROM smarter_private.diamond_activity_terms WHERE version = 1 AND daily_limit = 300 AND daily_limit_vip = 600 AND window30_limit = 3000 AND window30_limit_vip = 6000 AND social_daily_limit = 50 AND easter_egg_max = 100)
-- @live-proof: position('smarter_private.diamond_activity_record(NEW.user_id' in pg_get_functiondef('public.fn_ca_diamond_earn_ledger()'::regprocedure)) > 0
-- @live-proof: position('smarter_private.diamond_activity_allowance(p_user_id' in pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) > 0 AND position('THEN 150 ELSE 110' in pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) = 0
-- @live-proof: position('smarter_private.diamond_activity_lock_room(v_uid' in pg_get_functiondef('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)'::regprocedure)) > 0 AND position('smarter_private.diamond_activity_lock_room(' in pg_get_functiondef('public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)'::regprocedure)) > 0
-- @live-proof: position('lifetime_grant_stopped_for_horses' in pg_get_functiondef('public.grant_lifetime_vip_monthly_diamonds(uuid,date)'::regprocedure)) > 0
-- @live-proof: (SELECT count(*) = 3 FROM public.diamond_reward_catalog WHERE action_key IN ('easter_egg','training_reward','challenge') AND counts_toward_daily_cap) AND (SELECT diamonds = 100 FROM public.diamond_reward_catalog WHERE action_key = 'first_purchase')
-- @live-proof: (SELECT count(*) = 2 FROM public.diamond_engine_daily_caps WHERE engine IN ('daily_challenges','trivia') AND max_per_user_per_day IS NULL AND max_per_user_per_day_vip IS NULL)
-- @live-proof: NOT has_table_privilege('authenticated','smarter_private.diamond_activity_days','SELECT') AND NOT has_function_privilege('authenticated','smarter_private.diamond_activity_record(uuid,text,date,bigint)','EXECUTE') AND to_regprocedure('smarter_private.daily_v1_cap_usage(uuid,date)') IS NULL
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Every body this file replaces or edits is the one read from production on 2026-12-23, or the one
-- 20261223045500 leaves behind.
DO $pin$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.fn_ca_diamond_cap_headroom(integer)','d510ce8a9e2cb3c71d41c0523e51894d'),
  ('public.award_diamonds_v2(uuid,text,text,text,jsonb)','b5c25fecbd64dc3a62e3106fd9cea23c'),
  ('public.fn_ca_diamond_earn_ledger()','9d429da6332a536560aff4be0cb0c1fa'),
  ('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)','090792c2badce829e97bd265fa47d0b1'),
  ('public.claim_daily_challenge_serialized_body(uuid,uuid,numeric)','b1394ddf8ea29a658412509fdacf9fe2'),
  ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)','8822610444f191d1e2d1843270c9f67b'),
  ('public.claim_daily_challenges(uuid,uuid[],uuid)','84fd1235f0534f8af52ae3891083c55d'),
  ('public.get_daily_challenge_dashboard_serialized_body(text,text[],text,text[],text,text[])','ffd9c20e2bddfded99bc25a0c384c95b'),
  ('public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)','50ff80108b86eabe813437d5a2b1f680'),
  ('public.fn_trivia_prize_wheel_spin(uuid)','b90fa41c827d01892854996f66c1e853'),
  ('public.grant_lifetime_vip_monthly_diamonds(uuid,date)','106bea2204a32e649f3ddf5d80df1720'),
  ('public.economy_invariants()','ff810a417bcf5bec33764739ed5efdb8'),
  ('smarter_private.daily_v1_record_staff_correction()','886616bdbd22c545166b1439086caa5a'),
  ('public.settle_diamond_card_purchase_atomic(uuid,text,text)','91183d810fc48e52616be145c5327cfd'),
  ('public.fn_ca_daily_bonus_caps(uuid,boolean)','24d52cfb9818bb0ca528a233a8bd79f3')
 ) AS reviewed(signature,pin) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) <> r.pin THEN
   RAISE EXCEPTION 'Review the installed % before changing what the activity cap covers', r.signature;
  END IF;
 END LOOP;
END $pin$;

-- ---------------------------------------------------------------------------------------------
-- 1. THE LIMITS: ONE VERSIONED ROW THAT EVERY AWARD PATH READS
-- ---------------------------------------------------------------------------------------------
CREATE TABLE smarter_private.diamond_activity_terms (
 version integer PRIMARY KEY CHECK (version > 0),
 effective_on date NOT NULL UNIQUE,
 daily_limit integer NOT NULL CHECK (daily_limit > 0),
 daily_limit_vip integer NOT NULL CHECK (daily_limit_vip >= daily_limit),
 window30_limit integer NOT NULL CHECK (window30_limit >= daily_limit),
 window30_limit_vip integer NOT NULL CHECK (window30_limit_vip >= window30_limit),
 social_daily_limit integer NOT NULL CHECK (social_daily_limit > 0),
 easter_egg_max integer NOT NULL CHECK (easter_egg_max > 0),
 ruling text NOT NULL CHECK (length(btrim(ruling)) > 0),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.diamond_activity_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.diamond_activity_terms FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.diamond_activity_terms IS
 'The combined activity cap, one row per version: what one person can earn from repeatable activity in a Chicago date and in 30 rolling Chicago dates. The row with the latest effective_on not after a date is in force on it. A change is a new version dated after today.';
INSERT INTO smarter_private.diamond_activity_terms
 (version, effective_on, daily_limit, daily_limit_vip, window30_limit, window30_limit_vip, social_daily_limit, easter_egg_max, ruling)
VALUES (1, (now() AT TIME ZONE 'America/Chicago')::date, 300, 600, 3000, 6000, 50, 100,
 'Owner-approved 2026-12-22: one combined activity cap per person, 300 a date and 3,000 per rolling 30 dates, VIP 600 and 6,000; social 50 a date inside it; an easter egg pays at most 100.');

CREATE FUNCTION smarter_private.diamond_activity_terms_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $terms_guard$
DECLARE today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') AND OLD.effective_on <= today THEN
  RAISE EXCEPTION 'Activity Limits In Force Are Never Rewritten. Add A New Version Dated After Today.';
 END IF;
 IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
 IF NEW.effective_on <= today
    OR (TG_OP = 'UPDATE' AND NEW.version <> OLD.version)
    OR (TG_OP = 'INSERT' AND NEW.version <> (SELECT max(t.version) + 1 FROM smarter_private.diamond_activity_terms t))
    OR EXISTS (SELECT FROM smarter_private.diamond_activity_terms t
               WHERE t.version <> NEW.version AND t.effective_on >= NEW.effective_on) THEN
  RAISE EXCEPTION 'An Activity Limits Version Takes The Next Number And A Later, Future Chicago Date.';
 END IF;
 RETURN NEW;
END $terms_guard$;
REVOKE ALL ON FUNCTION smarter_private.diamond_activity_terms_guard() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER activity_terms_are_versioned BEFORE INSERT OR UPDATE OR DELETE ON smarter_private.diamond_activity_terms
 FOR EACH ROW EXECUTE FUNCTION smarter_private.diamond_activity_terms_guard();

-- What each person has earned from activity, by Chicago date and kind. Written only by
-- diamond_activity_record, in the transaction that pays. No foreign key: profiles is a hot table.
CREATE TABLE smarter_private.diamond_activity_days (
 user_id uuid NOT NULL,
 earned_on date NOT NULL,
 kind text NOT NULL,
 awarded bigint NOT NULL CHECK (awarded > 0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id, earned_on, kind)
);
ALTER TABLE smarter_private.diamond_activity_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.diamond_activity_days FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.diamond_activity_days IS
 'Diamonds earned from repeatable activity per person, Chicago date and kind, counted from the date the combined cap took effect.';

-- A Challenge reward too large for one date is paid over several. This holds what has been paid so far.
CREATE TABLE smarter_private.diamond_challenge_parts (
 challenge_row_id uuid PRIMARY KEY,
 user_id uuid NOT NULL,
 paid integer NOT NULL CHECK (paid > 0),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX diamond_challenge_parts_by_user ON smarter_private.diamond_challenge_parts (user_id);
ALTER TABLE smarter_private.diamond_challenge_parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.diamond_challenge_parts FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE smarter_private.diamond_challenge_parts IS
 'Diamonds already paid towards a Challenge reward that is still open because the activity cap was reached. The rest stays claimable.';

CREATE FUNCTION smarter_private.diamond_activity_terms_on(d date) RETURNS smarter_private.diamond_activity_terms
LANGUAGE sql STABLE SET search_path='' AS $terms$
 SELECT t.* FROM smarter_private.diamond_activity_terms t WHERE t.effective_on <= d ORDER BY t.effective_on DESC LIMIT 1;
$terms$;

-- Which kind of activity a journal row is, or NULL when it is outside the cap. The reward catalog
-- answers for every action it holds (counts_toward_daily_cap, and never a lifetime grant); the
-- writers below do not use the catalog. One-time trivia grants share a type with trivia runs and
-- are told apart by their reference.
CREATE FUNCTION smarter_private.diamond_activity_kind(t text, ref text, src text) RETURNS text
LANGUAGE sql STABLE SET search_path='' AS $kind$
 SELECT CASE
  WHEN starts_with(ref,'trivia_streak_milestone:') OR starts_with(ref,'trivia_achievement:') THEN NULL
  WHEN starts_with(ref,'lucky_wheel:') THEN 'daily'
  WHEN src='complete_daily_challenge' THEN 'training'
  WHEN t IN ('daily_challenge_claim','daily_mission_reward') THEN 'challenge'
  WHEN t IN ('trivia_run','trivia_daily_bonus','trivia_prize_wheel','daily_trivia','trivia_reward','mixed_reward',
             'time_attack_reward','endless_reward','survival_reward','trivia_double_win') THEN 'trivia'
  ELSE (SELECT CASE c.category WHEN 'video' THEN 'social' ELSE coalesce(c.category,'other') END
        FROM public.diamond_reward_catalog c
        WHERE c.action_key=t AND c.counts_toward_daily_cap AND NOT c.lifetime) END;
$kind$;

-- The limits, what is used and what is left for one person, kind and Chicago date. daily_remaining
-- already includes the social limit. No row for a date before the cap took effect.
CREATE FUNCTION smarter_private.diamond_activity_allowance(u uuid, k text, d date)
RETURNS TABLE(daily_limit integer, daily_used integer, daily_remaining integer,
              window_limit integer, window_used integer, window_remaining integer, room integer)
LANGUAGE sql STABLE SET search_path='' AS $allowance$
 WITH lim AS (
  SELECT CASE WHEN v.vip THEN t.daily_limit_vip ELSE t.daily_limit END AS per_day,
         CASE WHEN v.vip THEN t.window30_limit_vip ELSE t.window30_limit END AS per_window,
         t.social_daily_limit AS social
  FROM smarter_private.diamond_activity_terms_on(d) t, (SELECT smarter_private.daily_v1_is_vip(u) AS vip) v
  WHERE t.version IS NOT NULL
 ), used AS (
  SELECT coalesce(sum(a.awarded) FILTER (WHERE a.earned_on=d),0)::integer AS today,
         coalesce(sum(a.awarded) FILTER (WHERE a.earned_on=d AND a.kind='social'),0)::integer AS social_today,
         coalesce(sum(a.awarded),0)::integer AS in_window
  FROM smarter_private.diamond_activity_days a WHERE a.user_id=u AND a.earned_on BETWEEN d-29 AND d
 ), left_over AS (
  SELECT lim.*, used.*,
         greatest(0, least(lim.per_day-used.today, CASE WHEN k='social' THEN lim.social-used.social_today END)) AS day_left,
         greatest(0, lim.per_window-used.in_window) AS window_left
  FROM lim, used
 )
 SELECT per_day, today, day_left, per_window, in_window, window_left, least(day_left, window_left) FROM left_over;
$allowance$;

-- What this person can still be paid for this kind today, read under their wallet row lock so two
-- awards at once cannot both see the same room. NULL when the kind is outside the cap.
CREATE FUNCTION smarter_private.diamond_activity_lock_room(u uuid, k text) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path='' AS $lock_room$
DECLARE left_today integer;
BEGIN
 IF k IS NULL THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.profiles p WHERE p.id=u FOR NO KEY UPDATE;
 SELECT a.room INTO left_today
 FROM smarter_private.diamond_activity_allowance(u,k,(now() AT TIME ZONE 'America/Chicago')::date) a;
 RETURN left_today;
END $lock_room$;

-- The one writer of the count, called from the journal trigger for every credit. A path that pays
-- without asking for the room first is refused here, and its whole transaction with it.
CREATE FUNCTION smarter_private.diamond_activity_record(u uuid, k text, d date, amount bigint) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path='' AS $record$
DECLARE a record;
BEGIN
 IF k IS NULL OR amount IS NULL OR amount<=0 THEN RETURN; END IF;
 PERFORM 1 FROM public.profiles p WHERE p.id=u FOR NO KEY UPDATE;
 SELECT * INTO a FROM smarter_private.diamond_activity_allowance(u,k,d);
 IF NOT FOUND THEN RETURN; END IF;
 IF amount>a.room THEN
  RAISE EXCEPTION 'DR7:user_over_daily_cap: promotional issuance refused (activity limit reached: % on %, % of % that date, % of % in 30 dates, % asked)',
   k,d,a.daily_used,a.daily_limit,a.window_used,a.window_limit,amount USING ERRCODE='P0407';
 END IF;
 INSERT INTO smarter_private.diamond_activity_days AS x(user_id,earned_on,kind,awarded) VALUES(u,d,k,amount)
 ON CONFLICT (user_id,earned_on,kind) DO UPDATE SET awarded=x.awarded+EXCLUDED.awarded, updated_at=now();
END $record$;

-- What a Challenge claim pays now. The whole reward when it fits. A reward worth more than half a
-- date's limit (the monthly ones, 500 to 800) takes the room there is and leaves the rest open, or
-- it could wait for a clear day until it expired. A smaller one waits whole.
CREATE FUNCTION smarter_private.diamond_challenge_payable(reward integer, already_paid integer, left_today integer, per_day integer)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path='' AS $payable$
 SELECT CASE WHEN left_today IS NULL OR reward-already_paid<=left_today THEN reward-already_paid
             WHEN reward*2>per_day THEN greatest(left_today,0) ELSE 0 END;
$payable$;

CREATE FUNCTION smarter_private.diamond_challenge_paid(row_id uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $paid$
 SELECT coalesce((SELECT p.paid FROM smarter_private.diamond_challenge_parts p WHERE p.challenge_row_id=row_id),0);
$paid$;

-- Paid so far on this person's rewards that are still open.
CREATE FUNCTION smarter_private.diamond_challenge_paid_open(u uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path='' AS $paid_open$
 SELECT coalesce(sum(p.paid),0)::bigint FROM smarter_private.diamond_challenge_parts p
 JOIN public.user_daily_challenges c ON c.id=p.challenge_row_id WHERE p.user_id=u AND NOT c.claimed;
$paid_open$;

REVOKE ALL ON FUNCTION smarter_private.diamond_activity_terms_on(date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_activity_kind(text,text,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_activity_allowance(uuid,text,date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_activity_lock_room(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_activity_record(uuid,text,date,bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_challenge_payable(integer,integer,integer,integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_challenge_paid(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.diamond_challenge_paid_open(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. WHAT IS INSIDE THE CAP, AND THE SEPARATE CAPS IT REPLACES
-- ---------------------------------------------------------------------------------------------
UPDATE public.diamond_reward_catalog SET counts_toward_daily_cap=true
 WHERE action_key IN ('easter_egg','training_reward','challenge');
UPDATE public.diamond_reward_catalog SET diamonds=100 WHERE action_key='first_purchase';

UPDATE public.diamond_engine_daily_caps
   SET max_per_user_per_day=NULL, max_per_user_per_day_vip=NULL,
       note='Replaced 2026-12-23 by the combined activity cap (smarter_private.diamond_activity_terms).'
 WHERE engine IN ('daily_challenges','daily_missions','trivia','club_arena_daily');
-- catalog_v2 also carries one-time grants. 500 a date refused the 1,000 profile survey outright and a
-- phone reward earned on the same date as anything else. Repeatable activity is bounded by the
-- combined cap; this line is only a fuse on the grants, above everything one person could collect at once.
UPDATE public.diamond_engine_daily_caps
   SET max_per_user_per_day=5000, max_per_user_per_day_vip=5000,
       note='A fuse on one-time grants. Repeatable activity is limited by smarter_private.diamond_activity_terms.'
 WHERE engine='catalog_v2';

-- ---------------------------------------------------------------------------------------------
-- 3. DAILY MEMBER REWARDS AND THE BONUS READOUT ASK THE SAME CAP
-- ---------------------------------------------------------------------------------------------
-- Room for this amount on its own date and in every 30-date window up to today that contains it.
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_wallet_has_room(u uuid,d date,amount integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT NOT EXISTS (
  SELECT FROM generate_series(d,greatest(d,least(d+29,(now() AT TIME ZONE 'America/Chicago')::date)),interval '1 day') e(at)
  CROSS JOIN LATERAL smarter_private.diamond_activity_allowance(u,'daily',e.at::date) a
  WHERE amount>a.window_remaining OR (e.at::date=d AND amount>a.daily_remaining));
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_wallet_has_room(uuid,date,integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_caps(p_user_id uuid, p_is_vip boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_today       date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_month_start timestamptz := date_trunc('month', v_today::timestamp) AT TIME ZONE 'America/Chicago';
  v_month_end   timestamptz := (date_trunc('month', v_today::timestamp) + interval '1 month') AT TIME ZONE 'America/Chicago';
  v_family_cap  integer := 3750;
  v_family_used integer;
  v_cap         record;
BEGIN
  -- The combined activity cap. VIP is read from the profile there, so p_is_vip is no longer needed.
  -- The monthly keys keep their names for the clients that read them and carry the 30-date window.
  SELECT * INTO v_cap FROM smarter_private.diamond_activity_allowance(p_user_id, 'daily', v_today);
  SELECT COALESCE(SUM(t.amount), 0)::int INTO v_family_used
    FROM public.diamond_transactions t
   WHERE t.user_id = p_user_id AND t.amount > 0 AND t.transaction_type = 'daily_bonus'
     AND t.created_at >= v_month_start AND t.created_at < v_month_end;
  RETURN jsonb_build_object(
    'daily_cap', v_cap.daily_limit,
    'daily_used', v_cap.daily_used,
    'daily_remaining', v_cap.daily_remaining,
    'monthly_cap', v_cap.window_limit,
    'monthly_used', v_cap.window_used,
    'monthly_remaining', v_cap.window_remaining,
    'bonus_monthly_cap', v_family_cap,
    'bonus_monthly_used', v_family_used,
    'bonus_monthly_remaining', GREATEST(v_family_cap - v_family_used, 0),
    'frozen', EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'diamond_issuance' AND f.cleared_at IS NULL)
  );
END;
$function$;
-- As production holds it: the server reads this for a player, nobody else.
REVOKE ALL ON FUNCTION public.fn_ca_daily_bonus_caps(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_daily_bonus_caps(uuid,boolean) TO service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. THE INSTALLED AWARD PATHS ARE EDITED IN PLACE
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
  ('public.fn_ca_diamond_cap_headroom(integer)','d510ce8a9e2cb3c71d41c0523e51894d'),
  ('public.award_diamonds_v2(uuid,text,text,text,jsonb)','b5c25fecbd64dc3a62e3106fd9cea23c'),
  ('public.fn_ca_diamond_earn_ledger()','9d429da6332a536560aff4be0cb0c1fa'),
  ('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)','090792c2badce829e97bd265fa47d0b1'),
  ('public.claim_daily_challenge_serialized_body(uuid,uuid,numeric)','b1394ddf8ea29a658412509fdacf9fe2'),
  ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)','8822610444f191d1e2d1843270c9f67b'),
  ('public.claim_daily_challenges(uuid,uuid[],uuid)','84fd1235f0534f8af52ae3891083c55d'),
  ('public.get_daily_challenge_dashboard_serialized_body(text,text[],text,text[],text,text[])','ffd9c20e2bddfded99bc25a0c384c95b'),
  ('public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)','50ff80108b86eabe813437d5a2b1f680'),
  ('public.fn_trivia_prize_wheel_spin(uuid)','b90fa41c827d01892854996f66c1e853'),
  ('public.grant_lifetime_vip_monthly_diamonds(uuid,date)','106bea2204a32e649f3ddf5d80df1720'),
  ('public.economy_invariants()','ff810a417bcf5bec33764739ed5efdb8'),
  ('smarter_private.daily_v1_record_staff_correction()','886616bdbd22c545166b1439086caa5a'),
  ('public.settle_diamond_card_purchase_atomic(uuid,text,text)','91183d810fc48e52616be145c5327cfd')
 ) AS reviewed(signature,pin) LOOP
  prior_oid:=r.signature::regprocedure;
  definition:=pg_get_functiondef(prior_oid);
  IF md5(definition)<>r.pin THEN RAISE EXCEPTION 'Review the installed source before changing %',r.signature; END IF;
  SELECT p.proacl,p.proconfig,p.prosecdef INTO prior_acl,prior_config,prior_definer FROM pg_proc p WHERE p.oid=prior_oid;
  edited:=definition;
  FOR e IN SELECT * FROM (VALUES
   -- The kind of activity decides whether the cap applies; the catalog declares it.
   ('public.award_diamonds_v2(uuid,text,text,text,jsonb)',1,
    $before$    v_constraint_name   text;
BEGIN
$before$,
    $after$    v_constraint_name   text;
    v_activity          text;
BEGIN
$after$),
   -- The platform allowance of 110 / 150 a date and 3,300 / 4,500 a month becomes the combined cap.
   ('public.award_diamonds_v2(uuid,text,text,text,jsonb)',2,
    $before$    v_daily_cap   := CASE WHEN v_is_vip THEN 150 ELSE 110 END;
    v_monthly_cap := CASE WHEN v_is_vip THEN 4500 ELSE 3300 END;

    IF v_counts_cap THEN
        SELECT cap_usage.daily::int, cap_usage.monthly::int
          INTO v_daily_used, v_monthly_used
          FROM smarter_private.daily_v1_cap_usage(p_user_id, v_today) cap_usage;
    END IF;

    v_daily_remaining   := GREATEST(v_daily_cap - v_daily_used, 0);
    v_monthly_remaining := GREATEST(v_monthly_cap - v_monthly_used, 0);
$before$,
    $after$    -- THE COMBINED ACTIVITY CAP (2026-12-23). One place holds the limits and the count. The month is
    -- 30 rolling Chicago dates, and the daily figure already includes the social limit.
    v_activity   := smarter_private.diamond_activity_kind(p_action_key, v_reference_id, NULL);
    v_counts_cap := v_activity IS NOT NULL;
    SELECT a.daily_limit, a.window_limit, a.daily_used, a.window_used, a.daily_remaining, a.window_remaining
      INTO v_daily_cap, v_monthly_cap, v_daily_used, v_monthly_used, v_daily_remaining, v_monthly_remaining
      FROM smarter_private.diamond_activity_allowance(p_user_id, COALESCE(v_activity, 'other'), v_today) a;
$after$),
   -- An easter egg pays at most the amount in the terms.
   ('public.award_diamonds_v2(uuid,text,text,text,jsonb)',3,
    $before$        v_egg_request := LEAST(GREATEST(v_egg_request, 0), c_egg_max_single);$before$,
    $after$        v_egg_request := LEAST(GREATEST(v_egg_request, 0), c_egg_max_single,
            (smarter_private.diamond_activity_terms_on(v_today)).easter_egg_max);$after$),
   -- ... and the share-streak multiplier cannot lift it.
   ('public.award_diamonds_v2(uuid,text,text,text,jsonb)',4,
    $before$        IF p_action_key IN ('daily_v1_mission', 'daily_v1_checkin', 'vip_stipend')$before$,
    $after$        IF p_action_key IN ('daily_v1_mission', 'daily_v1_checkin', 'vip_stipend', 'easter_egg')$after$),
   -- An egg that does not fit is deferred whole, as it already is against its monthly budget.
   ('public.award_diamonds_v2(uuid,text,text,text,jsonb)',5,
    $before$        v_award := LEAST(v_award, v_daily_remaining, v_monthly_remaining);
$before$,
    $after$        IF v_family_all_or_nothing AND v_award > LEAST(v_daily_remaining, v_monthly_remaining) THEN
            RETURN jsonb_build_object(
                'success', false, 'awarded', 0, 'requested', v_requested,
                'reason', CASE WHEN v_award > v_daily_remaining THEN 'daily_cap' ELSE 'monthly_cap' END,
                'capped', true,
                'daily_remaining', v_daily_remaining,
                'monthly_remaining', v_monthly_remaining,
                'balance_after', v_balance
            );
        END IF;

        v_award := LEAST(v_award, v_daily_remaining, v_monthly_remaining);
$after$),
   -- Every credit is counted and checked here, before and outside the bookkeeping that may fail quietly.
   ('public.fn_ca_diamond_earn_ledger()',1,
    $before$BEGIN
    BEGIN
        IF COALESCE(NEW.issuance_class, '') IN ($before$,
    $after$BEGIN
    -- THE COMBINED ACTIVITY CAP (2026-12-23). Each award path asks for its room first and answers
    -- "limit reached" itself; this counts what was paid and refuses a path that did not ask.
    PERFORM smarter_private.diamond_activity_record(NEW.user_id,
        smarter_private.diamond_activity_kind(COALESCE(NEW.transaction_type, NEW.type), NEW.reference_id, NEW.source),
        (COALESCE(NEW.created_at, now()) AT TIME ZONE 'America/Chicago')::date, NEW.amount);
    BEGIN
        IF COALESCE(NEW.issuance_class, '') IN ($after$),
   -- A credit over the cap is a clean refusal, never an error out of the journal trigger.
   ('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)',1,
    $before$  -- DIAMOND-RULINGS 2: a chargeback the balance could not cover is a receivable, never a
$before$,
    $after$  -- THE COMBINED ACTIVITY CAP (2026-12-23). The wallet row is locked above.
  IF v_actual_amount > 0 AND v_actual_amount > smarter_private.diamond_activity_lock_room(
       p_user_id, smarter_private.diamond_activity_kind(v_type_key, p_reference_id, NULL)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'activity_limit', 'limit_reached', true,
                              'new_balance', v_old_balance);
  END IF;

  -- DIAMOND-RULINGS 2: a chargeback the balance could not cover is a receivable, never a
$after$),
   -- What one claim pays, what was paid before it, and whether the reward is then complete.
   ('public.claim_daily_challenge_serialized_body(uuid,uuid,numeric)',1,
    $before$  v_new_diamonds integer;
BEGIN
$before$,
    $after$  v_new_diamonds integer;
  v_paid_before integer;
  v_pay integer;
  v_complete boolean;
BEGIN
$after$),
   -- The combined cap decides the payment. A reward that is not complete stays claimable.
   ('public.claim_daily_challenge_serialized_body(uuid,uuid,numeric)',2,
    $before$  UPDATE public.user_daily_challenges
  SET claimed = true, claimed_at = now()
  WHERE id = p_challenge_row_id;
$before$,
    $after$  -- THE COMBINED ACTIVITY CAP (2026-12-23). A refusal carries the same rule name the horse claim run
  -- already reads as "capped": it is deferred to the next Chicago date and stays owed.
  v_paid_before := smarter_private.diamond_challenge_paid(p_challenge_row_id);
  SELECT smarter_private.diamond_challenge_payable(v_row.diamond_reward_snapshot, v_paid_before, r.room, a.daily_limit)
    INTO v_pay
    FROM (SELECT smarter_private.diamond_activity_lock_room(v_uid, 'challenge') AS room) r
    LEFT JOIN LATERAL smarter_private.diamond_activity_allowance(
      v_uid, 'challenge', (now() AT TIME ZONE 'America/Chicago')::date) a ON true;
  v_complete := v_pay = v_row.diamond_reward_snapshot - v_paid_before;
  IF v_pay <= 0 AND NOT v_complete THEN
    RAISE EXCEPTION 'DR7:user_over_daily_cap: promotional issuance refused (activity limit reached; the reward stays claimable)'
      USING ERRCODE = 'P0407';
  END IF;
  IF v_complete THEN
    UPDATE public.user_daily_challenges
    SET claimed = true, claimed_at = now()
    WHERE id = p_challenge_row_id;
  ELSE
    INSERT INTO smarter_private.diamond_challenge_parts AS x (challenge_row_id, user_id, paid)
    VALUES (p_challenge_row_id, v_uid, v_pay)
    ON CONFLICT (challenge_row_id) DO UPDATE SET paid = x.paid + EXCLUDED.paid, updated_at = now();
  END IF;
  -- From here the row carries what this claim pays.
  v_row.diamond_reward_snapshot := v_pay;
$after$),
   -- Each part has its own reference; a reward paid in one go keeps the reference it always had.
   ('public.claim_daily_challenge_serialized_body(uuid,uuid,numeric)',3,
    $before$      'challenge_claim:' || p_challenge_row_id::text || ':diamonds',$before$,
    $after$      'challenge_claim:' || p_challenge_row_id::text
        || CASE WHEN v_complete AND v_paid_before = 0 THEN '' ELSE ':from:' || v_paid_before::text END || ':diamonds',$after$),
   -- The answer says whether the reward is complete.
   ('public.claim_daily_challenge_serialized_body(uuid,uuid,numeric)',4,
    $before$    'claimed', true,
    'alreadyClaimed', false,
    'challengeId'$before$,
    $after$    'claimed', v_complete,
    'limitReached', NOT v_complete,
    'alreadyClaimed', false,
    'challengeId'$after$),
   -- What each reward pays now.
   ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)',1,
    $before$  v_boost jsonb := NULL;
$before$,
    $after$  v_boost jsonb := NULL;
  v_owed record;
  v_room integer;
  v_per_day integer;
  v_pay integer;
  v_limited_ids uuid[] := ARRAY[]::uuid[];
$after$),
   -- Oldest first, each reward is paid while there is room; the rest stay in the vault.
   ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)',2,
    $before$  SELECT COALESCE(array_agg(id ORDER BY id) FILTER (WHERE NOT claimed), ARRAY[]::uuid[]),
         COALESCE(array_agg(id ORDER BY id) FILTER (WHERE claimed), ARRAY[]::uuid[]),
         COALESCE(sum(diamond_reward_snapshot) FILTER (WHERE NOT claimed), 0)
    INTO v_claimed_ids, v_already_claimed_ids, v_diamonds
    FROM public.user_daily_challenges
   WHERE id = ANY(v_owned_ids);

  IF cardinality(v_claimed_ids) > 0 THEN
$before$,
    $after$  SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::uuid[])
    INTO v_already_claimed_ids
    FROM public.user_daily_challenges
   WHERE id = ANY(v_owned_ids) AND claimed;

  -- THE COMBINED ACTIVITY CAP (2026-12-23). Oldest first, each reward is paid while there is room for
  -- it. A reward that does not fit is not an error and is not lost: it stays in the vault, named in
  -- limitedIds, and does not stop the ones behind it.
  v_room := smarter_private.diamond_activity_lock_room(v_uid, 'challenge');
  SELECT a.daily_limit INTO v_per_day
    FROM smarter_private.diamond_activity_allowance(v_uid, 'challenge', (now() AT TIME ZONE 'America/Chicago')::date) a;
  FOR v_owed IN
    SELECT u.id, u.diamond_reward_snapshot AS reward, smarter_private.diamond_challenge_paid(u.id) AS paid
      FROM public.user_daily_challenges u
     WHERE u.id = ANY(v_owned_ids) AND NOT u.claimed
     ORDER BY u.completed_at, u.id
  LOOP
    v_pay := smarter_private.diamond_challenge_payable(v_owed.reward, v_owed.paid, v_room, v_per_day);
    IF v_pay = v_owed.reward - v_owed.paid THEN
      v_claimed_ids := v_claimed_ids || v_owed.id;
    ELSE
      v_limited_ids := v_limited_ids || v_owed.id;
      IF v_pay > 0 THEN
        INSERT INTO smarter_private.diamond_challenge_parts AS x (challenge_row_id, user_id, paid)
        VALUES (v_owed.id, v_uid, v_pay)
        ON CONFLICT (challenge_row_id) DO UPDATE SET paid = x.paid + EXCLUDED.paid, updated_at = now();
      END IF;
    END IF;
    v_diamonds := v_diamonds + v_pay;
    v_room := v_room - v_pay;
  END LOOP;
  SELECT COALESCE(array_agg(x ORDER BY x), ARRAY[]::uuid[]) INTO v_claimed_ids FROM unnest(v_claimed_ids) x;
  SELECT COALESCE(array_agg(x ORDER BY x), ARRAY[]::uuid[]) INTO v_limited_ids FROM unnest(v_limited_ids) x;

  IF cardinality(v_claimed_ids) > 0 OR v_diamonds > 0 THEN
$after$),
   -- The journal names the rewards that were left open.
   ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)',3,
    $before$          'challenge_row_ids', to_jsonb(v_claimed_ids),
          'request_id'$before$,
    $after$          'challenge_row_ids', to_jsonb(v_claimed_ids),
          'limited_row_ids', to_jsonb(v_limited_ids),
          'request_id'$after$),
   -- The vault total is what is still owed.
   ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)',4,
    $before$  SELECT count(*), COALESCE(sum(diamond_reward_snapshot), 0)
    INTO v_vault_count, v_vault_diamonds
$before$,
    $after$  SELECT count(*), COALESCE(sum(diamond_reward_snapshot - smarter_private.diamond_challenge_paid(id)), 0)
    INTO v_vault_count, v_vault_diamonds
$after$),
   -- ... for each reward too.
   ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)',5,
    $before$             'diamond_reward', vault.diamond_reward_snapshot,$before$,
    $after$             'diamond_reward', vault.diamond_reward_snapshot - smarter_private.diamond_challenge_paid(vault.id),$after$),
   -- The earned total includes parts already paid.
   ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)',6,
    $before$    INTO v_total_claimed, v_total_diamonds
    FROM public.user_daily_challenges
   WHERE user_id = v_uid
     AND claimed = true;
$before$,
    $after$    INTO v_total_claimed, v_total_diamonds
    FROM public.user_daily_challenges
   WHERE user_id = v_uid
     AND claimed = true;
  v_total_diamonds := v_total_diamonds + smarter_private.diamond_challenge_paid_open(v_uid);
$after$),
   -- The receipt names the rewards the cap held back.
   ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)',7,
    $before$    'alreadyClaimedIds', to_jsonb(v_already_claimed_ids),
$before$,
    $after$    'alreadyClaimedIds', to_jsonb(v_already_claimed_ids),
    'limitedIds', to_jsonb(v_limited_ids),
    'limitReached', cardinality(v_limited_ids) > 0,
$after$),
   -- The earned total includes parts already paid.
   ('public.claim_daily_challenges(uuid,uuid[],uuid)',1,
    $before$  v_total_diamonds_earned := v_total_challenge_diamonds + v_milestones_after;$before$,
    $after$  v_total_diamonds_earned := v_total_challenge_diamonds + smarter_private.diamond_challenge_paid_open(v_uid)
    + v_milestones_after;$after$),
   -- The earned total includes parts already paid.
   ('public.get_daily_challenge_dashboard_serialized_body(text,text[],text,text[],text,text[])',1,
    $before$    INTO v_total_completed, v_total_claimed, v_total_diamonds
    FROM public.user_daily_challenges
   WHERE user_id = v_uid;
$before$,
    $after$    INTO v_total_completed, v_total_claimed, v_total_diamonds
    FROM public.user_daily_challenges
   WHERE user_id = v_uid;
  v_total_diamonds := v_total_diamonds + smarter_private.diamond_challenge_paid_open(v_uid);
$after$),
   -- The vault total is what is still owed.
   ('public.get_daily_challenge_dashboard_serialized_body(text,text[],text,text[],text,text[])',2,
    $before$  SELECT count(*), COALESCE(sum(diamond_reward_snapshot), 0)
    INTO v_vault_count, v_vault_diamonds
$before$,
    $after$  SELECT count(*), COALESCE(sum(diamond_reward_snapshot - smarter_private.diamond_challenge_paid(id)), 0)
    INTO v_vault_count, v_vault_diamonds
$after$),
   -- ... for each reward too.
   ('public.get_daily_challenge_dashboard_serialized_body(text,text[],text,text[],text,text[])',3,
    $before$             'diamond_reward', vault.diamond_reward_snapshot,$before$,
    $after$             'diamond_reward', vault.diamond_reward_snapshot - smarter_private.diamond_challenge_paid(vault.id),$after$),
   -- The receipt says when the cap reduced a run.
   ('public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)',1,
    $before$    v_grade jsonb;
BEGIN
$before$,
    $after$    v_grade jsonb;
    v_limit_reached boolean := false;
    v_room integer;
BEGIN
$after$),
   -- A run pays the room there is, and the run itself always settles.
   ('public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)',2,
    $before$    v_clamped := least(greatest(coalesce(p_diamonds, 0), 0), greatest(v_mode_cap - v_earned_today, 0));
$before$,
    $after$    v_clamped := least(greatest(coalesce(p_diamonds, 0), 0), greatest(v_mode_cap - v_earned_today, 0));
    -- THE COMBINED ACTIVITY CAP (2026-12-23). The wallet row is locked until this settlement commits.
    v_room := smarter_private.diamond_activity_lock_room(v_session.user_id, 'trivia');
    v_limit_reached := v_clamped > v_room;
    v_clamped := least(v_clamped, v_room);
$after$),
   -- The completion bonus is whole or nothing, and nothing is not an error.
   ('public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)',3,
    $before$       AND coalesce(p_completion_answered, 0) >= p_completion_total THEN
        SELECT public.trivia_solo_credit($before$,
    $after$       AND coalesce(p_completion_answered, 0) >= p_completion_total
       AND v_room - v_clamped < 10 THEN
        v_limit_reached := true;
    ELSIF v_was_open AND v_session.mode = 'daily'
       AND coalesce(p_completion_total, 0) >= 10
       AND coalesce(p_completion_answered, 0) >= p_completion_total THEN
        SELECT public.trivia_solo_credit($after$),
   -- The receipt carries it.
   ('public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)',4,
    $before$        'daily_bonus_awarded', v_bonus_amount,
        'new_balance'$before$,
    $after$        'daily_bonus_awarded', v_bonus_amount,
        'limit_reached', v_limit_reached,
        'new_balance'$after$),
   -- With no room left the spin is not taken, so the perfect game keeps it.
   ('public.fn_trivia_prize_wheel_spin(uuid)',1,
    $before$    v_roll:=floor(random()*100)::int;
$before$,
    $after$    -- THE COMBINED ACTIVITY CAP (2026-12-23).
    v_room:=smarter_private.diamond_activity_lock_room(v_user,'trivia');
    IF v_room<=0 THEN RETURN jsonb_build_object('success',false,'error','activity_limit','limit_reached',true); END IF;
    v_roll:=floor(random()*100)::int;
$after$),
   -- (its variable)
   ('public.fn_trivia_prize_wheel_spin(uuid)',2,
    $before$    v_credit jsonb; v_item_qty int;
$before$,
    $after$    v_credit jsonb; v_item_qty int; v_room int;
$after$),
   -- A diamond prize pays the room there is.
   ('public.fn_trivia_prize_wheel_spin(uuid)',3,
    $before$v_amount:=floor(v_base*v_mult)::int; ELSE$before$,
    $after$v_amount:=coalesce(least(floor(v_base*v_mult)::int,v_room),0); ELSE$after$),
   -- The owner stopped this grant for horses on 2026-12-22. Every other lifetime member keeps it.
   ('public.grant_lifetime_vip_monthly_diamonds(uuid,date)',1,
    $before$    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
$before$,
    $after$    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
  -- OWNER RULING 2026-12-22, a listed exception to CLAUDE.md 10.5: the monthly lifetime grant stops
  -- for horses and continues unchanged for every other lifetime member. Lots already granted stay.
  IF COALESCE(v_profile.is_horse, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_eligible', 'reason', 'lifetime_grant_stopped_for_horses');
  END IF;
$after$),
   -- The invariant follows the owner ruling: an egg is inside the cap.
   ('public.economy_invariants()',1,
    $before$    check_name := 'easter_eggs_exempt_from_daily_cap';
    SELECT COALESCE(bool_and(NOT counts_toward_daily_cap), true) INTO ok
      FROM public.diamond_reward_catalog WHERE action_key = 'easter_egg';
    detail := 'the store promises eggs pay on top of the daily cap';
$before$,
    $after$    check_name := 'easter_eggs_inside_the_activity_cap';
    SELECT COALESCE(bool_and(counts_toward_daily_cap), false) INTO ok
      FROM public.diamond_reward_catalog WHERE action_key = 'easter_egg';
    detail := 'an easter egg pays at most 100 and counts toward the combined activity cap (owner, 2026-12-22)';
$after$),
   -- A correction is counted on the date it was earned.
   ('smarter_private.daily_v1_record_staff_correction()',1,
    $before$  WHERE user_id=u AND lane='missions' AND reward_date=d;
 UPDATE smarter_private.daily_v1_recovery_cases$before$,
    $after$  WHERE user_id=u AND lane='missions' AND reward_date=d;
 PERFORM smarter_private.diamond_activity_record(u,'challenge',d,NEW.amount::bigint);
 UPDATE smarter_private.daily_v1_recovery_cases$after$),
   -- The first purchase reward was advertised and nothing paid it. One per person, in the settlement.
   ('public.settle_diamond_card_purchase_atomic(uuid,text,text)',1,
    $before$  SELECT COALESCE(diamonds, 0) INTO v_new_balance FROM public.profiles WHERE id = v_purchase.user_id;
  UPDATE public.diamond_purchases
$before$,
    $after$  -- FIRST PURCHASE REWARD (2026-12-23). A lifetime catalog grant, so a second purchase is answered
  -- already_claimed. A purchase always settles: only a retryable error is passed on.
  BEGIN
    PERFORM public.award_diamonds_v2(v_purchase.user_id, 'first_purchase',
      'first_purchase:' || v_purchase.user_id::text, v_purchase.id::text,
      jsonb_build_object('_source', 'settle_diamond_card_purchase_atomic'));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    RAISE WARNING 'first purchase reward not paid for purchase %: %', v_purchase.id, SQLERRM;
  END;

  SELECT COALESCE(diamonds, 0) INTO v_new_balance FROM public.profiles WHERE id = v_purchase.user_id;
  UPDATE public.diamond_purchases
$after$),
   -- An engine line with no cap of its own is no longer an engine nothing limits.
   ('public.fn_ca_diamond_cap_headroom(integer)',1,
    $before$             'NO CAP. Nothing limits one account on this engine.'$before$,
    $after$             'NO CAP OF ITS OWN. Repeatable activity is limited per person by smarter_private.diamond_activity_terms.'$after$)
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
END $in_place$;

-- Nothing reads the calendar-month count any more: the issuer, the bonus readout and the correction
-- check all read diamond_activity_days.
DROP FUNCTION smarter_private.daily_v1_cap_usage(uuid,date);

-- ---------------------------------------------------------------------------------------------
-- 5. EVERY NEW AND EDITED BODY RUNS ONCE BEFORE COMMIT
-- ---------------------------------------------------------------------------------------------
-- @probe-for: smarter_private.diamond_activity_terms_on
-- @probe-for: smarter_private.diamond_activity_kind
-- @probe-for: smarter_private.diamond_activity_allowance
-- @probe-for: smarter_private.diamond_activity_lock_room
-- @probe-for: smarter_private.diamond_activity_record
-- @probe-for: smarter_private.diamond_challenge_payable
-- @probe-for: smarter_private.diamond_challenge_paid
-- @probe-for: smarter_private.diamond_challenge_paid_open
-- @probe-for: smarter_private.daily_v1_wallet_has_room
-- @probe-for: public.fn_ca_daily_bonus_caps
-- @probe-for: public.award_diamonds_v2
-- @probe-for: public.add_diamonds_to_balance
-- @probe-for: public.claim_daily_challenge_serialized_body
-- @probe-for: public.claim_daily_challenges_serialized_body
-- @probe-for: public.claim_daily_challenges
-- @probe-for: public.get_daily_challenge_dashboard_serialized_body
-- @probe-for: public.award_trivia_run_before_phase9_v4
-- @probe-for: public.fn_trivia_prize_wheel_spin
-- @probe-for: public.grant_lifetime_vip_monthly_diamonds
-- @probe-for: public.settle_diamond_card_purchase_atomic
DO $probe$
DECLARE subject uuid := gen_random_uuid(); nobody uuid := gen_random_uuid(); today date := (now() AT TIME ZONE 'America/Chicago')::date;
 a record; result jsonb; refused boolean;
BEGIN
 -- An unknown account is a free member with nothing used.
 SELECT * INTO a FROM smarter_private.diamond_activity_allowance(subject,'challenge',today);
 IF (a.daily_limit,a.daily_used,a.daily_remaining,a.window_limit,a.window_remaining,a.room) IS DISTINCT FROM (300,0,300,3000,3000,300) THEN
  RAISE EXCEPTION 'The approved limits are not what the allowance returns: %',a; END IF;
 IF smarter_private.diamond_activity_lock_room(subject,'social')<>50 OR smarter_private.diamond_activity_lock_room(subject,NULL) IS NOT NULL
    OR (smarter_private.diamond_activity_terms_on(today)).easter_egg_max<>100
    OR (smarter_private.diamond_activity_terms_on(today-1)).version IS NOT NULL THEN
  RAISE EXCEPTION 'The social limit, the egg limit or the opening date is wrong'; END IF;
 -- These three are read from catalog rows, which a copy of the schema without its data does not have.
 IF (SELECT count(*)=3 FROM public.diamond_reward_catalog WHERE action_key IN ('reaction','video_watch','easter_egg')) AND (
    smarter_private.diamond_activity_kind('reaction','x',NULL) IS DISTINCT FROM 'social'
    OR smarter_private.diamond_activity_kind('video_watch','x',NULL) IS DISTINCT FROM 'social'
    OR smarter_private.diamond_activity_kind('easter_egg','x',NULL) IS NULL
    OR public.award_diamonds_v2(nobody,'easter_egg','activity-probe',NULL,'{"egg_diamonds":500}'::jsonb)->>'reason' IS DISTINCT FROM 'user_not_found') THEN
  RAISE EXCEPTION 'A catalog reward is on the wrong side of the activity cap'; END IF;
 PERFORM public.award_diamonds_v2(nobody,'easter_egg','activity-probe-2',NULL,'{"egg_diamonds":500}'::jsonb);
 IF smarter_private.diamond_activity_kind('daily_challenge_claim','x',NULL) IS DISTINCT FROM 'challenge'
    OR smarter_private.diamond_activity_kind('trivia_run','trivia_session_x',NULL) IS DISTINCT FROM 'trivia'
    OR smarter_private.diamond_activity_kind('trivia_daily_bonus','trivia_streak_milestone:x',NULL) IS NOT NULL
    OR smarter_private.diamond_activity_kind('phone_verified','x',NULL) IS NOT NULL
    OR smarter_private.diamond_activity_kind('referral_qualified','x',NULL) IS NOT NULL
    OR smarter_private.diamond_activity_kind('purchase','x',NULL) IS NOT NULL
    OR smarter_private.diamond_activity_kind('pvp_win','x',NULL) IS NOT NULL
    OR smarter_private.diamond_activity_kind('mint','x','the_mint') IS NOT NULL THEN
  RAISE EXCEPTION 'An action is on the wrong side of the activity cap'; END IF;
 IF smarter_private.diamond_challenge_payable(800,0,300,300)<>300 OR smarter_private.diamond_challenge_payable(800,600,300,300)<>200
    OR smarter_private.diamond_challenge_payable(40,0,30,300)<>0 OR smarter_private.diamond_challenge_payable(40,0,40,300)<>40
    OR smarter_private.diamond_challenge_paid(subject)<>0 OR smarter_private.diamond_challenge_paid_open(subject)<>0 THEN
  RAISE EXCEPTION 'What a Challenge claim pays is wrong'; END IF;
 PERFORM smarter_private.diamond_activity_record(subject,'social',today,50);
 PERFORM smarter_private.diamond_activity_record(subject,'trivia',today,250);
 IF smarter_private.diamond_activity_lock_room(subject,'trivia')<>0 OR NOT smarter_private.daily_v1_wallet_has_room(nobody,today,300)
    OR smarter_private.daily_v1_wallet_has_room(nobody,today,301) OR smarter_private.daily_v1_wallet_has_room(subject,today,1) THEN
  RAISE EXCEPTION 'What was recorded is not what is left'; END IF;
 BEGIN
  PERFORM smarter_private.diamond_activity_record(subject,'trivia',today,1); refused:=false;
 EXCEPTION WHEN SQLSTATE 'P0407' THEN refused:=true; END;
 IF NOT refused THEN RAISE EXCEPTION 'A credit over the cap must be refused'; END IF;
 result:=public.fn_ca_daily_bonus_caps(subject,false);
 IF (result->>'daily_cap',result->>'daily_used',result->>'daily_remaining',result->>'monthly_cap') IS DISTINCT FROM ('300','300','0','3000') THEN
  RAISE EXCEPTION 'The bonus readout does not show the combined cap'; END IF;
 -- The edited money paths, each up to its first refusal. The PostgreSQL contract pays through them.
 IF public.add_diamonds_to_balance(nobody,5::bigint,'trivia_run','probe','trivia_session_probe')->>'error' IS DISTINCT FROM 'profile_not_found'
    OR public.award_trivia_run_before_phase9_v4(nobody,0,0,0,0,0,0,0,nobody)->>'error' IS DISTINCT FROM 'session_not_found'
    OR public.settle_diamond_card_purchase_atomic(nobody,'probe','probe')->>'error' IS DISTINCT FROM 'purchase_not_found' THEN
  RAISE EXCEPTION 'An edited award path did not refuse an account that does not exist'; END IF;
 PERFORM public.fn_trivia_prize_wheel_spin(nobody);
 PERFORM public.grant_lifetime_vip_monthly_diamonds(nobody,NULL);
 -- These four stop at their own session check before touching anything.
 PERFORM set_config('request.jwt.claims','{}',true), set_config('request.jwt.claim.sub','',true);
 BEGIN PERFORM public.claim_daily_challenge_serialized_body(nobody,nobody); RAISE EXCEPTION 'not refused';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='not refused' THEN RAISE; END IF; WHEN invalid_authorization_specification THEN NULL; END;
 BEGIN PERFORM public.claim_daily_challenges_serialized_body(nobody,ARRAY[nobody],nobody); RAISE EXCEPTION 'not refused';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='not refused' THEN RAISE; END IF; WHEN invalid_authorization_specification OR insufficient_privilege OR foreign_key_violation THEN NULL; END;
 BEGIN PERFORM public.claim_daily_challenges(nobody,ARRAY[nobody],nobody); RAISE EXCEPTION 'not refused';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='not refused' THEN RAISE; END IF; WHEN invalid_authorization_specification THEN NULL; END;
 BEGIN PERFORM public.get_daily_challenge_dashboard_serialized_body('d','{}','w','{}','m','{}'); RAISE EXCEPTION 'not refused';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='not refused' THEN RAISE; END IF; WHEN invalid_authorization_specification THEN NULL; END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Every pinned function's post-image.
DO $post$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.fn_ca_diamond_cap_headroom(integer)','a87cece4ff83281a7bc6f1d88f61075b'),
  ('public.award_diamonds_v2(uuid,text,text,text,jsonb)','559ea1fa45916a80ef2262879aa1837c'),
  ('public.fn_ca_diamond_earn_ledger()','44fba4e20ffdd7405e2ca3672ec88704'),
  ('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)','8e95f702986fb4f5cf0784b51f301ea3'),
  ('public.claim_daily_challenge_serialized_body(uuid,uuid,numeric)','347c8ae1896a768d287f66bbc0913d21'),
  ('public.claim_daily_challenges_serialized_body(uuid,uuid[],uuid)','011d2bfb9ec079b47dc25653860f0c59'),
  ('public.claim_daily_challenges(uuid,uuid[],uuid)','89cc99f7c14d3bbb0bed0bb4ec7d5d8e'),
  ('public.get_daily_challenge_dashboard_serialized_body(text,text[],text,text[],text,text[])','34eebb16462d1153e2d0fd1fce99ad8e'),
  ('public.award_trivia_run_before_phase9_v4(uuid,integer,integer,integer,integer,integer,integer,integer,uuid,jsonb)','0f018f119585daf3a641f905ed710754'),
  ('public.fn_trivia_prize_wheel_spin(uuid)','47c28c87525adfe1406d82b5d49a4795'),
  ('public.grant_lifetime_vip_monthly_diamonds(uuid,date)','124c7ecdf62141769248c556b5af8f3b'),
  ('public.economy_invariants()','9df4784521f9c3f3c1762efb6a8275c2'),
  ('smarter_private.daily_v1_record_staff_correction()','8d519ffb1210fd512bb87f00cefb8fd2'),
  ('public.settle_diamond_card_purchase_atomic(uuid,text,text)','a097d6e4aa74faabf8a8fb54fc378284'),
  ('public.fn_ca_daily_bonus_caps(uuid,boolean)','1b31ac746bed170800c9fc312a3209a5')
 ) AS installed(signature,post) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
   RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
  END IF;
 END LOOP;
END $post$;
COMMIT;
