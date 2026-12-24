-- 20261224143846_the_all_in_squeeze_is_sold_by_the_session.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The owner-approved plan (2026-12-22) prices the all-in card squeeze at 10
-- Diamonds a session without VIP, and includes it with VIP. The squeeze exists
-- (2026-09-05, src/presentation/cardPresentation/squeezeEligibility.ts) and
-- was never for sale: a player without VIP could only be told to get the card.
--
--   public.feature_pricing gains the row 'all_in_squeeze': 0 for a member, 10
--     without VIP, per session. fn_feature_price already picks between the two.
--   public.fn_purchase_feature_v2(uuid,text,uuid) names it in the two lists of
--     features an entitled player already has, so a VIP, a Lifetime member, the
--     free first week and a pass are answered "included" and never charged.
--
-- A session is the eight hours every per_session feature has always had. The
-- squeeze is drawn only on the buyer's own screen and moves no card, so the
-- purchase row is read by that screen (src/hooks/useSqueezeSession.ts).
--
-- LOCKS: one row insert into feature_pricing. One function is replaced.
-- MONEY: installing this moves nothing.
-- ROLLBACK: a new migration that deletes the feature_pricing row. A purchase
--   already made keeps running to its end.
--
-- @replaces-md5: public.fn_purchase_feature_v2(uuid,text,uuid)=15534cceb04ead632eedd2576233d242
-- @live-proof: (SELECT count(*) = 1 FROM public.feature_pricing WHERE feature = 'all_in_squeeze' AND diamond_cost = 0 AND diamond_cost_without_vip = 10 AND usage_type = 'per_session')
-- @live-proof: md5(pg_get_functiondef('public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure)) = 'a814b4c94f3b2e95bb95eabb92a03071'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure))
     IS DISTINCT FROM '15534cceb04ead632eedd2576233d242' THEN
    RAISE EXCEPTION 'Review the installed fn_purchase_feature_v2 before selling the squeeze';
  END IF;
END $pin$;

INSERT INTO public.feature_pricing AS f
  (feature, diamond_cost, diamond_cost_without_vip, monthly_free_without_vip, usage_type, description)
VALUES
  ('all_in_squeeze', 0, 10, NULL, 'per_session', 'Squeeze each run out card open when all in')
ON CONFLICT (feature) DO UPDATE
  SET diamond_cost = EXCLUDED.diamond_cost, diamond_cost_without_vip = EXCLUDED.diamond_cost_without_vip,
      monthly_free_without_vip = EXCLUDED.monthly_free_without_vip, usage_type = EXCLUDED.usage_type,
      description = EXCLUDED.description;

DO $in_place$
DECLARE
  target constant regprocedure := 'public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure;
  edited text := pg_get_functiondef(target);
  prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid = target);
  e record;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    (1, $before$      'show_stack_bb',
      'offline_protection',
$before$, $after$      'show_stack_bb',
      'all_in_squeeze',
      'offline_protection',
$after$),
    (2, $before$ARRAY['show_stack_bb', 'offline_protection', 'auto_time_bank']::text[]$before$,
        $after$ARRAY['show_stack_bb', 'all_in_squeeze', 'offline_protection', 'auto_time_bank']::text[]$after$)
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

-- @probe-for: public.fn_purchase_feature_v2
DO $probe$
BEGIN
  IF public.fn_feature_price(NULL, 'all_in_squeeze') IS DISTINCT FROM 10 THEN
    RAISE EXCEPTION 'the squeeze is not 10 without VIP';
  END IF;
  PERFORM set_config('request.jwt.claims', '{}', true), set_config('request.jwt.claim.sub', '', true);
  BEGIN
    IF (public.fn_purchase_feature_v2(gen_random_uuid(), 'all_in_squeeze', gen_random_uuid())->>'success')::boolean
       IS NOT FALSE THEN
      RAISE EXCEPTION 'the squeeze was sold to nobody';
    END IF;
  EXCEPTION WHEN invalid_authorization_specification THEN NULL; -- a dead session is refused first
  END;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure))
     IS DISTINCT FROM 'a814b4c94f3b2e95bb95eabb92a03071' THEN
    RAISE EXCEPTION 'Post-image mismatch on fn_purchase_feature_v2: %',
      md5(pg_get_functiondef('public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure));
  END IF;
END $post$;

COMMIT;
