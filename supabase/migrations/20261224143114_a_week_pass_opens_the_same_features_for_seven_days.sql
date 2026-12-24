-- 20261224143114_a_week_pass_opens_the_same_features_for_seven_days.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The owner-approved plan (2026-12-22, "Diamond passes") sells two passes that
-- open every VIP feature: 150 Diamonds for 24 hours and 600 for 7 days. Only
-- the first was on sale. This file adds the second to the same catalog and the
-- same one-transaction purchase. No second price source, no second debit.
--
--   public.fn_premium_pass_catalog()   one more row, 'weekly_unlock_all',
--     600 Diamonds, 168 hours. The eight rows that were there are unchanged.
--   public.fn_purchase_premium_pass(uuid,text,uuid)   a week pass writes the
--     access row every reader already asks for, 'daily_unlock_all', ending seven
--     days later. fn_vip_entitlement and every World Hub gate read that key, so
--     both apps open with no new rule. The receipt, the debit's metadata and the
--     ledger line name the pass that was bought.
--
-- WHAT IT IS NOT: membership. fn_vip_entitlement answers 'pass' for it, as it
-- does for the day pass: no crest, chips, monthly Diamonds, freeroll seat or
-- double daily Diamonds. Its metered allowance is one month's, once, for the
-- whole seven days, exactly as a day pass has it.
--
-- ONE PASS AT A TIME, as before. While either all-access pass runs, both are
-- refused as PASS_ACTIVE and nothing is charged.
--
-- LOCKS: none on any table. Two functions are replaced.
-- MONEY: installing this moves nothing.
-- ROLLBACK: a new migration that restores both bodies from 20261223063806. An
--   access row already sold keeps working: its key is the day pass's.
--
-- @replaces-md5: public.fn_premium_pass_catalog()=869742c56c11817d09d7f7054ea2c395
-- @replaces-md5: public.fn_purchase_premium_pass(uuid,text,uuid)=e8c43a2c8d9a855a7d5b612aebf67bc5
-- @live-proof: (SELECT count(*) = 1 FROM public.fn_premium_pass_catalog() c WHERE c.feature_key = 'weekly_unlock_all' AND c.diamond_cost = 600 AND c.duration_hours = 168)
-- @live-proof: md5(pg_get_functiondef('public.fn_premium_pass_catalog()'::regprocedure)) = '57422a5f3fcbcea4c0c340dfba8df42e'
-- @live-proof: md5(pg_get_functiondef('public.fn_purchase_premium_pass(uuid,text,uuid)'::regprocedure)) = '4b5515ec2af1d458b7538cb4972a5019'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_premium_pass_catalog()', '869742c56c11817d09d7f7054ea2c395'),
    ('public.fn_purchase_premium_pass(uuid,text,uuid)', 'e8c43a2c8d9a855a7d5b612aebf67bc5')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'Review the installed % before adding the week pass', r.signature;
    END IF;
  END LOOP;
END $pin$;

CREATE OR REPLACE FUNCTION public.fn_premium_pass_catalog()
 RETURNS TABLE(feature_key text, label text, diamond_cost integer, duration_hours integer)
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT * FROM (VALUES
    ('bankroll_pro',       'Bankroll Manager Pro',  25,  24),
    ('poker_near_me',      'Poker Near Me Pro',     25,  24),
    ('lives',              'Go Live And Live Chat', 25,  24),
    ('gto_training',       'GTO Training',          25,  24),
    ('trivia_pvp',         'PvP Trivia Battles',    25,  24),
    ('custom_avatar',      'Custom Avatar Builder', 25,  24),
    ('personal_assistant', 'Personal Assistant',    100, 24),
    ('daily_unlock_all',   'Daily All-Access Pass', 150, 24),
    ('weekly_unlock_all',  'Weekly All-Access Pass', 600, 168)
  ) AS passes(feature_key, label, diamond_cost, duration_hours)
$function$;

-- Two edits to the installed body; everything else stays byte for byte.
DO $in_place$
DECLARE
  target constant regprocedure := 'public.fn_purchase_premium_pass(uuid,text,uuid)'::regprocedure;
  edited text := pg_get_functiondef(target);
  prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid = target);
  e record;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    (1, $before$    p_description      := v_pass.label || ' - ' || v_pass.duration_hours::text || ' Hour Access',
$before$, $after$    p_description      := v_pass.label || ' - ' || CASE WHEN v_pass.duration_hours > 24
                            THEN (v_pass.duration_hours / 24)::text || ' Day'
                            ELSE v_pass.duration_hours::text || ' Hour' END || ' Access',
$after$),
    (2, $before$  VALUES (p_user_id, p_feature_key, v_expires, v_pass.diamond_cost);
$before$, $after$  VALUES (p_user_id,
    -- The week pass opens what the day pass opens, for longer. Every reader in both
    -- apps asks for the day pass's key, so that is the key it is written under.
    CASE p_feature_key WHEN 'weekly_unlock_all' THEN 'daily_unlock_all' ELSE p_feature_key END,
    v_expires, v_pass.diamond_cost);
$after$)
  ) AS edits(step, before_text, after_text) ORDER BY step LOOP
    IF length(edited) - length(replace(edited, e.before_text, '')) <> length(e.before_text) THEN
      RAISE EXCEPTION 'Edit % was not found exactly once in %', e.step, target;
    END IF;
    edited := replace(edited, e.before_text, e.after_text);
  END LOOP;
  EXECUTE edited;
  IF pg_get_functiondef(target) IS DISTINCT FROM edited
     OR (SELECT p.proacl FROM pg_proc p WHERE p.oid = target) IS DISTINCT FROM prior_acl THEN
    RAISE EXCEPTION 'Unrelated source or grants changed on %', target;
  END IF;
END $in_place$;

-- A whole week purchase and its retry where a player who could buy exists (a
-- schema-only copy has none), all of it undone.
-- @probe-for: public.fn_purchase_premium_pass
-- @probe-for: public.fn_premium_pass_catalog
DO $probe$
DECLARE
  v_user    uuid;
  v_request uuid := gen_random_uuid();
  v_first   jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  IF public.fn_purchase_premium_pass(gen_random_uuid(), 'weekly_unlock_all', gen_random_uuid())->>'code'
     IS DISTINCT FROM 'USER_NOT_FOUND' THEN
    RAISE EXCEPTION 'a week pass was sold to nobody';
  END IF;
  SELECT p.id INTO v_user
    FROM public.profiles p
   WHERE p.is_vip IS NOT TRUE AND p.diamonds >= 600
     AND NOT EXISTS (SELECT 1 FROM public.premium_feature_access a WHERE a.user_id = p.id)
   LIMIT 1;
  IF v_user IS NOT NULL THEN
    v_first := public.fn_purchase_premium_pass(v_user, 'weekly_unlock_all', v_request);
    -- A player on the free first week is refused; that is the right answer too.
    IF v_first->>'code' IS DISTINCT FROM 'FREE_WEEK_ACTIVE' AND (
         (v_first->>'cost')::integer IS DISTINCT FROM 600
         OR public.fn_purchase_premium_pass(v_user, 'weekly_unlock_all', v_request) IS DISTINCT FROM v_first
         OR (SELECT sum(t.amount) FROM public.diamond_transactions t
              WHERE t.user_id = v_user AND t.reference_id LIKE 'premium_pass:%' || v_request::text) IS DISTINCT FROM -600
         OR NOT EXISTS (SELECT 1 FROM public.premium_feature_access a
              WHERE a.user_id = v_user AND a.feature_key = 'daily_unlock_all'
                AND a.expires_at = now() + interval '7 days')) THEN
      RAISE EXCEPTION 'the week pass did not charge 600 once for seven days: %', v_first;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_premium_pass_catalog()', '57422a5f3fcbcea4c0c340dfba8df42e'),
    ('public.fn_purchase_premium_pass(uuid,text,uuid)', '4b5515ec2af1d458b7538cb4972a5019')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
    IF has_function_privilege('anon', r.signature, 'EXECUTE')
       OR has_function_privilege('authenticated', r.signature, 'EXECUTE')
       OR NOT has_function_privilege('service_role', r.signature, 'EXECUTE') THEN
      RAISE EXCEPTION '% is not service_role only', r.signature;
    END IF;
  END LOOP;
END $post$;

COMMIT;
