-- 20261223120116_the_free_week_pays_the_daily_double.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The free first week includes the VIP double on daily rewards. The one
-- entitlement answer already says so (feature double_daily_diamonds:
-- 20261223065216), and nothing that pays a daily reward asked it.
--
-- TWO PLACES DECIDE, AND BOTH ASK NOW:
--   smarter_private.daily_v1_is_vip   the amount a member is shown, their
--       programme limits and the combined activity cap (20261223065439).
--   public.award_diamonds_v2          the amount that is paid. It worked it out
--       from a profiles.is_vip test of its own, so changing only the first
--       would have shown 10 and paid 5. One argument of one call changes.
--
-- WHO DOUBLES: Lifetime VIP, a VIP in date, and a player on the free week. A pass
-- does not. An expired VIP does not. Nobody is singled out: every account goes
-- through the same answer.
--
-- WHEN THE WEEK ENDS the next payment is the ordinary amount for the same streak
-- day. The streak is dates visited, so it is not reset, and nothing paid is
-- taken back. The combined cap goes back to 300 a date at that moment.
--
-- NOTHING CHANGES FOR ANYONE WHEN THIS INSTALLS. The free week is off until
-- fn_vip_trial_open() is run. The old test refused a VIP with no end date and the
-- entitlement answer accepts one: production holds none (0, 2026-12-23).
--
-- INSTALLS AFTER 20261223065216 (the answer) and 20261223065439 (the combined
--   cap, whose award_diamonds_v2 is pinned here). It refuses before either.
-- LOCKS: none on any table. Two function bodies are replaced.
-- MONEY: no balance, ledger row or amount in the terms is read or written.
-- ROLLBACK: a new migration restoring the two bodies.
--
-- @replaces-md5: smarter_private.daily_v1_is_vip(uuid)=734260d41465f3ba697ebf7b824cbd6e
-- @replaces-md5: public.award_diamonds_v2(uuid,text,text,text,jsonb)=559ea1fa45916a80ef2262879aa1837c
-- @live-proof: position('double_daily_diamonds' in pg_get_functiondef('smarter_private.daily_v1_is_vip(uuid)'::regprocedure)) > 0 AND position('v_today, smarter_private.daily_v1_is_vip(p_user_id)), 0)' in pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.daily_v1_is_vip(uuid)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.daily_v1_is_vip(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.award_diamonds_v2(uuid,text,text,text,jsonb)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $in_place$
DECLARE
 issuer constant regprocedure := 'public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure;
 before_text constant text := 'v_today, v_is_vip), 0);';
 after_text constant text := 'v_today, smarter_private.daily_v1_is_vip(p_user_id)), 0);';
 definition text := pg_get_functiondef(issuer);
 edited text; prior record;
BEGIN
 IF to_regprocedure('public.fn_vip_entitlement(uuid,timestamptz)') IS NULL THEN
  RAISE EXCEPTION 'Install 20261223065216 first: the entitlement answer is not here';
 END IF;
 IF md5(definition) IS DISTINCT FROM '559ea1fa45916a80ef2262879aa1837c'
    OR md5(pg_get_functiondef('smarter_private.daily_v1_is_vip(uuid)'::regprocedure)) IS DISTINCT FROM '734260d41465f3ba697ebf7b824cbd6e' THEN
  RAISE EXCEPTION 'Review the installed source before changing who the daily double is for';
 END IF;
 IF length(definition)-length(replace(definition,before_text,''))<>length(before_text) THEN
  RAISE EXCEPTION 'The amount owed is not decided in exactly one place';
 END IF;
 SELECT p.oid,p.proacl,p.proconfig,p.prosecdef INTO prior FROM pg_proc p WHERE p.oid=issuer;
 edited:=replace(definition,before_text,after_text);
 EXECUTE edited;
 IF pg_get_functiondef(issuer) IS DISTINCT FROM edited OR NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=prior.oid
    AND p.proacl IS NOT DISTINCT FROM prior.proacl AND p.proconfig IS NOT DISTINCT FROM prior.proconfig AND p.prosecdef=prior.prosecdef) THEN
  RAISE EXCEPTION 'Something else changed in the issuer';
 END IF;
END $in_place$;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_is_vip(u uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $vip$
 SELECT coalesce((SELECT (e.features->>'double_daily_diamonds')::boolean FROM public.fn_vip_entitlement(u) e),false);
$vip$;
COMMENT ON FUNCTION smarter_private.daily_v1_is_vip(uuid) IS
 'Is this member paid the VIP double on daily rewards and given the VIP activity cap: Lifetime, VIP in date, or the free first week. Never a pass. Asks public.fn_vip_entitlement.';
REVOKE ALL ON FUNCTION smarter_private.daily_v1_is_vip(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.daily_v1_is_vip
-- @probe-for: public.award_diamonds_v2
DO $probe$
DECLARE nobody uuid := gen_random_uuid();
BEGIN
 IF smarter_private.daily_v1_is_vip(nobody) IS DISTINCT FROM false OR smarter_private.daily_v1_is_vip(NULL) IS DISTINCT FROM false
    OR (public.fn_vip_entitlement_features('trial')->>'double_daily_diamonds')::boolean IS NOT TRUE
    OR (public.fn_vip_entitlement_features('pass')->>'double_daily_diamonds')::boolean IS NOT FALSE THEN
  RAISE EXCEPTION 'The daily double is for the wrong player'; END IF;
 IF (public.award_diamonds_v2(nobody,'daily_v1_checkin','double-probe',NULL,'{}'::jsonb)->>'success')::boolean IS DISTINCT FROM false THEN
  RAISE EXCEPTION 'The issuer paid an account that does not exist'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.daily_v1_is_vip(uuid)'::regprocedure)) IS DISTINCT FROM 'cbb1eada182a1db54710adb19af8ec4a'
    OR md5(pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) IS DISTINCT FROM '9cefd30703f5d71fd47e0fd1a58ca7cd' THEN
  RAISE EXCEPTION 'Post-image mismatch: % %', md5(pg_get_functiondef('smarter_private.daily_v1_is_vip(uuid)'::regprocedure)),
   md5(pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure));
 END IF;
END $post$;
COMMIT;
