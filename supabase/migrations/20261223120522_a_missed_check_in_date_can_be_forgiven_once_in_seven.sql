-- 20261223120522_a_missed_check_in_date_can_be_forgiven_once_in_seven.sql
--
-- A MISSED CHECK-IN DATE CAN BE FORGIVEN ONCE IN SEVEN
--
-- Owner-approved 2026-12-22 (the VIP plan, "Missed days" and "Streak protection").
--
--   VIP, and the free first week       one missed Chicago date forgiven in any 7 dates, by itself
--   anyone else                        the same date, with a streak shield bought for diamonds
--
-- THIS FILE INSTALLS IT SWITCHED OFF. The price of a shield is a column of the versioned reward
-- terms, and terms without a price have no streak protection. No version has one until the migration
-- that ships with the screen adds it, so nobody's streak, payment or screen changes here.
--
-- THE RULES, on Chicago reward dates (no hour is counted, so a clock change cannot move one):
--   * A forgiven date pays nothing and is not a streak day. The streak goes on from where it was:
--     day 4, a missed date, then day 5.
--   * Only a single missed date between two check-ins. Two in a row start the week again.
--   * One forgiven date in any 7 dates, whichever way it was forgiven. A member who bought a shield
--     and then got VIP keeps the shield: VIP is used first.
--   * A shield waits until it is needed. One is held at a time.
--   * On the date after the miss it can be bought before or after that date's check-in. After it, the
--     check-in already paid stands and the streak goes on from there.
--
-- Whether a member has VIP here is public.fn_vip_entitlement's double_daily_diamonds (20261223065216):
-- lifetime, a VIP card or the free week. An all-access pass does not carry it.
--
-- MONEY: fn_protect_my_streak debits through deduct_diamonds, once per request id, in the same
-- transaction as the shield. Diamonds only leave a wallet. Nothing here pays any.
--
-- Trivia already has a bought streak freeze (25 diamonds, up to 5 held). It is kept as it is. VIP gets
-- one missed date a week without spending one, under the same switch.
--
-- LOCKS: daily_v1_reward_terms and trivia_streak_freeze_consumptions (0 rows), briefly.
-- ROLLBACK: a new terms version without a price switches all of it off.
--
-- @replaces-md5: smarter_private.daily_v1_streak_day(uuid,date)=afdc43042365b36115b366a642df5c6f
-- @replaces-md5: smarter_private.daily_v1_settle_checkin(uuid,date,text)=70417f0aa7f019bb356ca73717c504e8
-- @replaces-md5: smarter_private.daily_v1_status(uuid,text,date)=e7209aaa5c10c08ed54e3e7d9c8905f0
-- @replaces-md5: public.trivia_streak_apply_daily_v1(uuid,date)=f261a16400e63c5957c3767f308ebd35
-- @live-proof: to_regclass('smarter_private.daily_v1_streak_shields') IS NOT NULL AND to_regclass('smarter_private.daily_v1_forgiven_dates') IS NOT NULL AND to_regprocedure('public.fn_protect_my_streak(uuid,text)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon','public.fn_protect_my_streak(uuid,text)','EXECUTE') AND has_function_privilege('authenticated','public.fn_protect_my_streak(uuid,text)','EXECUTE') AND NOT has_table_privilege('authenticated','smarter_private.daily_v1_streak_shields','SELECT')
-- @live-proof: position('daily_v1_protect_streak(u,d)' in pg_get_functiondef('smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure)) > 0 AND position('trivia_vip_freeze_is_due' in pg_get_functiondef('public.trivia_streak_apply_daily_v1(uuid,date)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $pin$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('smarter_private.daily_v1_streak_day(uuid,date)','afdc43042365b36115b366a642df5c6f'),
  ('smarter_private.daily_v1_settle_checkin(uuid,date,text)','70417f0aa7f019bb356ca73717c504e8'),
  ('smarter_private.daily_v1_status(uuid,text,date)','e7209aaa5c10c08ed54e3e7d9c8905f0'),
  ('public.trivia_streak_apply_daily_v1(uuid,date)','f261a16400e63c5957c3767f308ebd35')
 ) AS reviewed(signature,pin) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) <> r.pin THEN
   RAISE EXCEPTION 'Review the installed % before changing what a missed date does', r.signature;
  END IF;
 END LOOP;
END $pin$;

ALTER TABLE smarter_private.daily_v1_reward_terms ADD COLUMN streak_shield_price integer CHECK (streak_shield_price > 0);
COMMENT ON COLUMN smarter_private.daily_v1_reward_terms.streak_shield_price IS
 'What one streak shield costs in diamonds. NULL: these terms have no streak protection, bought or with VIP.';

CREATE TABLE smarter_private.daily_v1_streak_shields (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 bought_on date NOT NULL,
 price integer NOT NULL CHECK (price > 0),
 used_for date,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id, request_id)
);
CREATE UNIQUE INDEX daily_v1_one_shield_is_held ON smarter_private.daily_v1_streak_shields (user_id) WHERE used_for IS NULL;
COMMENT ON TABLE smarter_private.daily_v1_streak_shields IS
 'Every streak shield bought, by request id. used_for is the missed date it forgave; NULL while it is held.';

CREATE TABLE smarter_private.daily_v1_forgiven_dates (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 missed_on date NOT NULL,
 source text NOT NULL CHECK (source IN ('vip','shield')),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id, missed_on)
);
COMMENT ON TABLE smarter_private.daily_v1_forgiven_dates IS
 'Missed check-in dates that did not break the streak. At most one in any 7 dates per member, written under the member reward lock.';

ALTER TABLE smarter_private.daily_v1_streak_shields ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.daily_v1_forgiven_dates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.daily_v1_streak_shields, smarter_private.daily_v1_forgiven_dates
 FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.trivia_streak_freeze_consumptions
 ADD COLUMN source text NOT NULL DEFAULT 'freeze' CHECK (source IN ('freeze','vip'));

-- VIP for a streak: the entitlement that also doubles the check-in.
CREATE FUNCTION smarter_private.daily_v1_streak_pass(u uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT coalesce((SELECT (e.features->>'double_daily_diamonds')::boolean FROM public.fn_vip_entitlement(u) e),false);
$function$;

CREATE FUNCTION smarter_private.daily_v1_checked_in(u uuid,d date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT EXISTS(SELECT FROM smarter_private.daily_v1_days j
  WHERE j.user_id=u AND j.lane IN ('hub','arena') AND j.reward_date=d);
$function$;

-- What would forgive the date before d for a check-in on d: 'vip', 'shield', or NULL. The missed date
-- stands alone between two check-ins, and no other date in the 6 before it was forgiven.
CREATE FUNCTION smarter_private.daily_v1_forgives(u uuid,d date) RETURNS text
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT CASE
  WHEN (smarter_private.daily_v1_terms(d)).streak_shield_price IS NULL
    OR smarter_private.daily_v1_checked_in(u,d-1) OR NOT smarter_private.daily_v1_checked_in(u,d-2)
    OR EXISTS(SELECT FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on BETWEEN d-7 AND d-1) THEN NULL
  WHEN smarter_private.daily_v1_streak_pass(u) THEN 'vip'
  WHEN EXISTS(SELECT FROM smarter_private.daily_v1_streak_shields s WHERE s.user_id=u AND s.used_for IS NULL) THEN 'shield' END;
$function$;

-- Records it. Called under the member reward lock when a check-in on d settles.
CREATE FUNCTION smarter_private.daily_v1_protect_streak(u uuid,d date) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path='' AS $function$
DECLARE by_source text := smarter_private.daily_v1_forgives(u,d);
BEGIN
 IF by_source IS NULL THEN RETURN; END IF;
 INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES(u,d-1,by_source);
 IF by_source='shield' THEN
  UPDATE smarter_private.daily_v1_streak_shields SET used_for=d-1 WHERE user_id=u AND used_for IS NULL;
 END IF;
END;
$function$;

-- Day 1 to 7 of the weekly streak for date d: the check-ins in the run of dates before d, counted in
-- sevens. A forgiven date keeps the run together and is not counted. Before the check-in on d is
-- recorded, a missed yesterday that would be forgiven already keeps it.
CREATE OR REPLACE FUNCTION smarter_private.daily_v1_streak_day(u uuid,d date) RETURNS integer
LANGUAGE sql STABLE SET search_path='' AS $streak$
 WITH prior AS (
  SELECT held.reward_date, bool_or(held.checked) AS checked FROM (
   SELECT j.reward_date, true AS checked FROM smarter_private.daily_v1_days j
    WHERE j.user_id=u AND j.lane IN ('hub','arena') AND j.reward_date<d
   UNION ALL
   SELECT f.missed_on, false FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on<d
   UNION ALL
   SELECT d-1, false WHERE NOT smarter_private.daily_v1_checked_in(u,d) AND smarter_private.daily_v1_forgives(u,d) IS NOT NULL
  ) held GROUP BY held.reward_date
 ), numbered AS (
  SELECT reward_date, checked, row_number() OVER (ORDER BY reward_date DESC)::integer AS back FROM prior
 )
 SELECT 1 + (count(*) FILTER (WHERE reward_date = d - back AND checked) % 7)::integer FROM numbered;
$streak$;

-- What the shield button says and what the purchase does, decided once. covers is the missed date a
-- purchase forgives at once; NULL when the shield is bought ahead.
CREATE FUNCTION smarter_private.daily_v1_shield_offer(u uuid,d date) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path='' AS $function$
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
  WHEN EXISTS(SELECT FROM smarter_private.daily_v1_streak_shields s WHERE s.user_id=u AND s.used_for IS NULL) THEN 'already_protected'
  WHEN first_date-last_forgiven<7 THEN 'protected_recently'
  WHEN NOT (missed OR today OR yesterday) THEN 'nothing_to_protect' END;
 RETURN jsonb_build_object('price',price,'canBuy',reason IS NULL,'reason',reason,
  'covers',CASE WHEN reason IS NULL AND missed THEN first_date END,
  'availableOn',CASE WHEN reason='protected_recently' THEN last_forgiven+7 END);
END;
$function$;

-- What the check-in tile shows. NULL while the terms have no streak protection.
CREATE FUNCTION smarter_private.daily_v1_protection(u uuid,d date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT o.offer||jsonb_build_object(
  'automatic',smarter_private.daily_v1_streak_pass(u),
  'held',EXISTS(SELECT FROM smarter_private.daily_v1_streak_shields s WHERE s.user_id=u AND s.used_for IS NULL),
  'willProtect',CASE WHEN NOT smarter_private.daily_v1_checked_in(u,d) AND smarter_private.daily_v1_forgives(u,d) IS NOT NULL THEN d-1 END,
  'dates',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',f.missed_on,'source',f.source) ORDER BY f.missed_on DESC),'[]')
   FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on>d-28))
 FROM (SELECT smarter_private.daily_v1_shield_offer(u,d) AS offer) o WHERE o.offer IS NOT NULL;
$function$;

-- Trivia: one missed date in any 7 comes with VIP, while streak protection is on.
CREATE FUNCTION smarter_private.trivia_vip_freeze_is_due(u uuid,missed date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $function$
 SELECT (smarter_private.daily_v1_terms(missed+1)).streak_shield_price IS NOT NULL
  AND NOT EXISTS(SELECT FROM public.trivia_streak_freeze_consumptions c
   WHERE c.user_id=u AND c.source='vip' AND c.missed_date BETWEEN missed-6 AND missed)
  AND smarter_private.daily_v1_streak_pass(u);
$function$;

REVOKE ALL ON FUNCTION smarter_private.daily_v1_streak_day(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_streak_pass(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_checked_in(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_forgives(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_protect_streak(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_shield_offer(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_protection(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.trivia_vip_freeze_is_due(uuid,date) FROM PUBLIC, anon, authenticated, service_role;

-- Buys one streak shield for the signed-in member. The same request id answers with the same purchase
-- and never debits twice.
CREATE FUNCTION public.fn_protect_my_streak(p_request_id uuid,p_lane text DEFAULT 'arena') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $function$
DECLARE
 u uuid := auth.uid();
 d date;
 offer jsonb;
 debit jsonb;
 bought smarter_private.daily_v1_streak_shields;
 answer jsonb;
 err text;
BEGIN
 IF u IS NULL OR NOT public.fn_caller_session_is_live() THEN
  RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE='28000';
 END IF;
 IF p_request_id IS NULL OR p_lane IS NULL OR p_lane NOT IN ('hub','arena') THEN
  RAISE EXCEPTION 'Secure Request Id Required' USING ERRCODE='22023';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0));
 d := (clock_timestamp() AT TIME ZONE 'America/Chicago')::date;
 IF NOT smarter_private.daily_v1_uses_program(u,d) THEN
  RETURN jsonb_build_object('program','legacy','ok',false,'error','not_available');
 END IF;
 SELECT * INTO bought FROM smarter_private.daily_v1_streak_shields s WHERE s.user_id=u AND s.request_id=p_request_id;
 IF bought.user_id IS NOT NULL THEN
  RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('shield',jsonb_build_object(
   'price',bought.price,'covers',bought.used_for,'diamondsSpent',0,'replayed',true));
 END IF;
 IF (SELECT r.mode FROM smarter_private.daily_v1_rollout r) IS DISTINCT FROM 'active' THEN
  err := 'program_paused';
 ELSE
  offer := smarter_private.daily_v1_shield_offer(u,d);
  err := CASE WHEN offer IS NULL THEN 'not_available' ELSE offer->>'reason' END;
 END IF;
 IF err IS NULL THEN
  debit := public.deduct_diamonds(
   p_user_id := u, p_amount := (offer->>'price')::integer, p_description := 'Streak Shield',
   p_transaction_type := 'feature_purchase', p_source := 'feature_purchase',
   p_metadata := jsonb_build_object('feature','streak_shield','request_id',p_request_id,'covers',offer->'covers'),
   p_reference_id := 'streak_shield:'||u||':'||p_request_id, p_cooldown_seconds := 0);
  IF NOT coalesce((debit->>'success')::boolean,false) THEN
   err := CASE WHEN debit->>'error' ILIKE '%insufficient%' THEN 'insufficient_diamonds' ELSE 'purchase_unavailable' END;
  END IF;
 END IF;
 IF err IS NOT NULL THEN
  RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('ok',false,'error',err);
 END IF;
 INSERT INTO smarter_private.daily_v1_streak_shields(user_id,request_id,bought_on,price,used_for)
  VALUES(u,p_request_id,d,(offer->>'price')::integer,(offer->>'covers')::date) RETURNING * INTO bought;
 IF bought.used_for IS NOT NULL THEN
  INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES(u,bought.used_for,'shield');
 END IF;
 answer := jsonb_build_object('price',bought.price,'covers',bought.used_for,'diamondsSpent',bought.price,'replayed',false);
 RETURN smarter_private.daily_v1_status(u,p_lane,d)||jsonb_build_object('shield',answer);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_protect_my_streak(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_protect_my_streak(uuid,text) TO authenticated, service_role;

-- The three readers. Only the lines named here change.
DO $in_place$
DECLARE
 definition text := pg_get_functiondef('smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure); edited text := definition; e record;
 prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure);
BEGIN
 FOR e IN SELECT * FROM (VALUES
  (1,$before$ vip:=smarter_private.daily_v1_is_vip(u);
$before$,$after$ -- A missed yesterday is forgiven before the streak day is read, so the payment and the record agree.
 PERFORM smarter_private.daily_v1_protect_streak(u,d);
 vip:=smarter_private.daily_v1_is_vip(u);
$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % was not found exactly once in smarter_private.daily_v1_settle_checkin(uuid,date,text)',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_settle_checkin(uuid,date,text)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on smarter_private.daily_v1_settle_checkin(uuid,date,text)';
 END IF;
END $in_place$;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure); edited text := definition; e record;
 prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_status(uuid,text,date)'::regprocedure);
BEGIN
 FOR e IN SELECT * FROM (VALUES
  (1,$before$  'diamonds',coalesce(j.diamonds,0),'remaining7',room7,$before$,$after$  'protection',smarter_private.daily_v1_protection(u,d),
  'diamonds',coalesce(j.diamonds,0),'remaining7',room7,$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % was not found exactly once in smarter_private.daily_v1_status(uuid,text,date)',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('smarter_private.daily_v1_status(uuid,text,date)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='smarter_private.daily_v1_status(uuid,text,date)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on smarter_private.daily_v1_status(uuid,text,date)';
 END IF;
END $in_place$;

DO $in_place$
DECLARE
 definition text := pg_get_functiondef('public.trivia_streak_apply_daily_v1(uuid,date)'::regprocedure); edited text := definition; e record;
 prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid='public.trivia_streak_apply_daily_v1(uuid,date)'::regprocedure);
BEGIN
 FOR e IN SELECT * FROM (VALUES
  (1,$before$        IF NOT v_already_consumed AND FOUND AND COALESCE(v_item_qty, 0) >= 1 THEN
$before$,$after$        IF NOT v_already_consumed AND FOUND AND COALESCE(v_item_qty, 0) >= 1
           AND NOT smarter_private.trivia_vip_freeze_is_due(p_user_id, v_missed_date) THEN
$after$),
  (2,$before$            v_action := 'freeze_consumed';
        ELSE
$before$,$after$            v_action := 'freeze_consumed';
        ELSIF NOT v_already_consumed AND smarter_private.trivia_vip_freeze_is_due(p_user_id, v_missed_date) THEN
            -- One missed date a week comes with VIP. No bought freeze is spent on it.
            INSERT INTO public.trivia_streak_freeze_consumptions (user_id, missed_date, consumed_at, source)
            VALUES (p_user_id, v_missed_date, now(), 'vip');
            v_new_streak := GREATEST(COALESCE(v_streak.current_streak, 0), 0) + 1;
            v_freeze_consumed := true;
            v_action := 'freeze_consumed';
        ELSE
$after$)
 ) AS edits(step,before_text,after_text) ORDER BY step LOOP
  IF length(edited)-length(replace(edited,e.before_text,''))<>length(e.before_text) THEN
   RAISE EXCEPTION 'Anchor % was not found exactly once in public.trivia_streak_apply_daily_v1(uuid,date)',e.step;
  END IF;
  edited:=replace(edited,e.before_text,e.after_text);
 END LOOP;
 EXECUTE edited;
 IF pg_get_functiondef('public.trivia_streak_apply_daily_v1(uuid,date)'::regprocedure) IS DISTINCT FROM edited
    OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid='public.trivia_streak_apply_daily_v1(uuid,date)'::regprocedure AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
  RAISE EXCEPTION 'Unrelated source or grants changed on public.trivia_streak_apply_daily_v1(uuid,date)';
 END IF;
END $in_place$;

-- @probe-for: public.fn_protect_my_streak
-- @probe-for: public.trivia_streak_apply_daily_v1
-- @probe-for: smarter_private.daily_v1_settle_checkin
-- @probe-for: smarter_private.daily_v1_status
DO $probe$
DECLARE nobody uuid := gen_random_uuid(); today date := (now() AT TIME ZONE 'America/Chicago')::date; answer jsonb;
BEGIN
 -- Switched off: no version of the terms has a price.
 IF EXISTS(SELECT FROM smarter_private.daily_v1_reward_terms t WHERE t.streak_shield_price IS NOT NULL)
    OR smarter_private.daily_v1_protection(nobody,today) IS NOT NULL OR smarter_private.daily_v1_forgives(nobody,today) IS NOT NULL
    OR smarter_private.daily_v1_streak_day(nobody,today)<>1 OR smarter_private.daily_v1_streak_pass(nobody)
    OR smarter_private.trivia_vip_freeze_is_due(nobody,today-1) THEN
  RAISE EXCEPTION 'Streak protection was installed switched on';
 END IF;
 PERFORM smarter_private.daily_v1_settle_checkin(nobody,today,'hub');
 IF smarter_private.daily_v1_status(nobody,'arena',today)->'protection' IS DISTINCT FROM 'null'::jsonb THEN
  RAISE EXCEPTION 'The status shows streak protection before it is switched on'; END IF;
 PERFORM set_config('request.jwt.claims','{}',true), set_config('request.jwt.claim.sub','',true);
 BEGIN PERFORM public.fn_protect_my_streak(gen_random_uuid()); RAISE EXCEPTION 'not refused';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='not refused' THEN RAISE; END IF; WHEN invalid_authorization_specification THEN NULL; END;
 answer := public.trivia_streak_apply_daily_v1(NULL,today);
 IF answer->>'error' IS DISTINCT FROM 'authentication_required' THEN RAISE EXCEPTION 'A Trivia streak without a player was not refused'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('smarter_private.daily_v1_streak_day(uuid,date)','7742333b0b7dbbdec700ae93ca82bebf'),
  ('smarter_private.daily_v1_settle_checkin(uuid,date,text)','83786362d782d9058910d638d734dc20'),
  ('smarter_private.daily_v1_status(uuid,text,date)','775363a0ad1cf9521a604877bf0ec5f5'),
  ('public.trivia_streak_apply_daily_v1(uuid,date)','4b5abcd5a1ac357fdc703148b78433c4')
 ) AS installed(signature,post) LOOP
  IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
   RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
  END IF;
 END LOOP;
END $post$;
COMMIT;
