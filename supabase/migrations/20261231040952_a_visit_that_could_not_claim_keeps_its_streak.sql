-- 20261231040952_a_visit_that_could_not_claim_keeps_its_streak.sql
-- From December 30 only an explicit Club Arena claim pays a club member. The World
-- Hub had no claim button, so a member who came there every day was stamped, paid
-- nothing and lost the streak: 69 members on December 30 alone. The next day the
-- card would have sold them a shield for a date the platform made them miss.
-- Those dates now hold the streak. They never count as the member's own one missed
-- date in seven, never use a freeze or shield, add no day and pay no Diamonds.
-- The window is one row: smarter_private.reward_make_good. Its last date is inclusive.
-- @replaces-md5: smarter_private.daily_v1_forgives(uuid,date)=aefd90cf4901f7223194e98076b76e06
-- @replaces-md5: smarter_private.daily_v1_shield_offer(uuid,date)=e1ea13d271ed82b31de16fd30f97480c
-- @replaces-md5: smarter_private.daily_v1_protection(uuid,date)=37264db8c327369e59a71743f0bb5a71
-- @live-proof: (SELECT starts_on='2026-12-30' AND ends_on>=starts_on FROM smarter_private.reward_make_good)
-- @live-proof: position('reward_held' in pg_get_functiondef('smarter_private.daily_v1_shield_offer(uuid,date)'::regprocedure))>0 AND position('reward_held' in pg_get_functiondef('smarter_private.daily_v1_forgives(uuid,date)'::regprocedure))>0
-- @live-proof: EXISTS(SELECT FROM pg_trigger WHERE tgname='reward_visit_make_good' AND tgrelid='smarter_private.daily_v1_days'::regclass AND tgenabled='O')
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $guard$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('smarter_private.daily_v1_forgives(uuid,date)','b0635aca08df4302ca5677793d79f706'),
 ('smarter_private.daily_v1_shield_offer(uuid,date)','fb1f8dcb1c9575c9e0eb6ef511873746'),
 ('smarter_private.daily_v1_protection(uuid,date)','375eb496334999157241a4297245dbbb')
 ) expected(sig,pin) LOOP
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=r.sig::regprocedure) IS DISTINCT FROM r.pin THEN
   RAISE EXCEPTION 'Review current definition of % before installing the streak make-good',r.sig;
  END IF;
 END LOOP;
END $guard$;

-- World Hub got its claim button late on December 30 (World Hub #5295). December 31 is
-- covered too, for a page opened before it arrived. Then the window closes by itself.
CREATE TABLE smarter_private.reward_make_good(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 starts_on date NOT NULL, ends_on date NOT NULL CHECK(ends_on>=starts_on)
);
ALTER TABLE smarter_private.reward_make_good ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_make_good FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO smarter_private.reward_make_good(starts_on,ends_on) VALUES('2026-12-30','2026-12-31');

ALTER TABLE smarter_private.daily_v1_forgiven_dates DROP CONSTRAINT daily_v1_forgiven_dates_source_check;
ALTER TABLE smarter_private.daily_v1_forgiven_dates ADD CONSTRAINT daily_v1_forgiven_dates_source_check
 CHECK (source IN ('vip','shield','make_good')) NOT VALID;
ALTER TABLE smarter_private.daily_v1_forgiven_dates VALIDATE CONSTRAINT daily_v1_forgiven_dates_source_check;

-- Is a streak alive at the end of this date? A made-good date holds one only when
-- an unbroken line of made-good dates reaches back to a real check-in.
CREATE FUNCTION smarter_private.reward_held(u uuid,on_date date) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT smarter_private.daily_v1_checked_in(u,on_date) OR EXISTS(
  SELECT FROM generate_series(1,31) n WHERE smarter_private.daily_v1_checked_in(u,on_date-n)
   AND (SELECT count(*) FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.source='make_good'
    AND f.missed_on BETWEEN on_date-n+1 AND on_date)=n);
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_held(uuid,date) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_forgives(u uuid, d date)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT CASE
  WHEN (smarter_private.daily_v1_terms(d)).streak_shield_price IS NULL
    OR smarter_private.daily_v1_checked_in(u,d-1) OR NOT smarter_private.reward_held(u,d-2)
    OR EXISTS(SELECT FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on BETWEEN d-7 AND d-1
     AND (f.source<>'make_good' OR f.missed_on=d-1)) THEN NULL
  WHEN smarter_private.daily_v1_streak_pass(u) THEN 'vip'
  WHEN (smarter_private.reward_has_freeze(u) OR EXISTS(SELECT FROM smarter_private.daily_v1_streak_shields s WHERE s.user_id=u AND s.used_for IS NULL)) THEN 'shield' END;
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
 yesterday boolean := smarter_private.reward_held(u,d-1);
 missed boolean := NOT yesterday AND smarter_private.reward_held(u,d-2)
  AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.missed_on=d-1);
 -- The first date this shield could forgive.
 first_date date := CASE WHEN missed THEN d-1 WHEN today THEN d+1 ELSE d END;
 -- A date the platform made good is not the member's one in seven.
 last_forgiven date := (SELECT max(f.missed_on) FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.source<>'make_good');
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

-- 'dates' stays what a member's VIP or shield forgave. 'covered' is what we made good:
-- past dates only, and never one the member did check in on.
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
  'covered',(SELECT coalesce(jsonb_agg(f.missed_on ORDER BY f.missed_on DESC),'[]')
   FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.source='make_good' AND f.missed_on<d AND f.missed_on>d-28
   AND NOT smarter_private.daily_v1_checked_in(u,f.missed_on)),
  'dates',(SELECT coalesce(jsonb_agg(jsonb_build_object('date',f.missed_on,'source',f.source) ORDER BY f.missed_on DESC),'[]')
   FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=u AND f.source<>'make_good' AND f.missed_on>d-28))
 FROM (SELECT smarter_private.daily_v1_shield_offer(u,d) AS offer) o WHERE o.offer IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_forgives(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_shield_offer(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_protection(uuid,date) FROM PUBLIC,anon,authenticated,service_role;

-- Recorded with the visit itself, so there is no job to run and no gap after midnight.
-- If the member claims later the same day the check-in wins and this row says nothing.
CREATE FUNCTION smarter_private.reward_visit_make_good() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
 IF EXISTS(SELECT FROM smarter_private.reward_make_good w WHERE NEW.reward_date BETWEEN w.starts_on AND w.ends_on)
  AND smarter_private.reward_arena_date(NEW.user_id,NEW.reward_date)
  AND NOT smarter_private.daily_v1_checked_in(NEW.user_id,NEW.reward_date) THEN
  INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source)
  VALUES(NEW.user_id,NEW.reward_date,'make_good') ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
EXCEPTION WHEN OTHERS THEN
 -- A visit is never refused because its make-good could not be written.
 RAISE WARNING 'Streak make-good was not recorded (%)',SQLSTATE;
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.reward_visit_make_good() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER reward_visit_make_good AFTER INSERT ON smarter_private.daily_v1_days
 FOR EACH ROW WHEN (NEW.lane='hub') EXECUTE FUNCTION smarter_private.reward_visit_make_good();

-- The dates already past. A repeat changes nothing, and a date somebody already
-- protected keeps the protection it has.
INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source)
 SELECT j.user_id,j.reward_date,'make_good' FROM smarter_private.daily_v1_days j
 JOIN smarter_private.reward_make_good w ON j.reward_date BETWEEN w.starts_on AND w.ends_on
 WHERE j.lane='hub' AND smarter_private.reward_arena_date(j.user_id,j.reward_date)
  AND NOT smarter_private.daily_v1_checked_in(j.user_id,j.reward_date)
 ON CONFLICT DO NOTHING;

-- @probe-for: smarter_private.reward_held
-- @probe-exempt: smarter_private.reward_visit_make_good trigger function on daily_v1_days, driven through real Hub visits by scripts/ci/test-streak-make-good-postgres.mjs
DO $probe$
DECLARE d date:=(now() AT TIME ZONE 'America/Chicago')::date; nobody uuid:=gen_random_uuid();
BEGIN
 IF smarter_private.reward_held(nobody,d) IS NOT FALSE OR smarter_private.daily_v1_forgives(nobody,d) IS NOT NULL
  -- A schema with no reward terms sells no shield, so there is no offer to read there.
  OR (smarter_private.daily_v1_terms(d)).streak_shield_price IS NOT NULL
   AND (smarter_private.daily_v1_shield_offer(nobody,d)->>'reason' IS DISTINCT FROM 'nothing_to_protect'
    OR smarter_private.daily_v1_protection(nobody,d)->'covered' IS DISTINCT FROM '[]'::jsonb) THEN
  RAISE EXCEPTION 'A member with no history must have nothing to protect'; END IF;
 -- Everyone the window owes is covered, and nothing but a hold was written.
 IF EXISTS(SELECT FROM smarter_private.daily_v1_days j JOIN smarter_private.reward_make_good w ON j.reward_date BETWEEN w.starts_on AND w.ends_on
  WHERE j.lane='hub' AND smarter_private.reward_arena_date(j.user_id,j.reward_date) AND NOT smarter_private.daily_v1_checked_in(j.user_id,j.reward_date)
  AND NOT EXISTS(SELECT FROM smarter_private.daily_v1_forgiven_dates f WHERE f.user_id=j.user_id AND f.missed_on=j.reward_date)) THEN
  RAISE EXCEPTION 'A missed claim was left uncovered'; END IF;
END $probe$;
COMMIT;
