-- 20261223071430_table_features_cost_more_without_vip.sql
--
-- TABLE FEATURES COST MORE WITHOUT VIP
--
-- Owner-approved 2026-12-22 (the VIP plan, prices without VIP). Ships together with the VIP wall.
--
--   feature              VIP past the allowance   without VIP
--   rabbit hunt          5                        10
--   time bank            5                        15
--   throwable            1                        10 free a month (was 30), then 2
--   stack in big blinds  free                     free
--
-- ONE PRICE SOURCE. The row of feature_pricing holds both prices, and fn_feature_price picks the
-- one a player pays. diamond_cost stays the member price: the wheel values its feature prizes by it,
-- and the engine sends it with a rabbit hunt offer. diamond_cost_without_vip is the other; NULL means
-- one price for everyone. monthly_free_without_vip is the free throws, which fn_use_throwable_v2 held
-- as a literal 30 beside a literal price of 1. Two rabbit hunt functions also fell back to a price of
-- their own (5 and 1) when the row was missing. They no longer do.
--
-- vip_tiers_included goes. It listed bronze, silver and gold, tiers that do not exist, and no
-- function, view, trigger or client reads it. 20261223045248 emptied it.
--
-- A free week or an all-access pass opens the features and carries its own allowance. Past it the
-- player pays the price without VIP: only the VIP card has the member price (owner, 2026-12-23).
--
-- AUTO TIME BANK AND OFFLINE PROTECTION ARE NO LONGER SOLD (owner, 2026-12-23). They were priced at 5
-- and 10 diamonds and the purchase did nothing: no function and no engine code reads it, and every
-- player has both. Nobody ever bought either. With no price row fn_purchase_feature_v2 refuses the
-- request before it debits or records anything.
--
-- LOCKS: feature_pricing, briefly. It is read when a price is shown or charged, never by a hand.
-- MONEY: no balance, ledger row or receipt is read or written. A receipt already written answers
--   its retry with the price it charged.
-- ROLLBACK: a new migration that sets diamond_cost_without_vip and monthly_free_without_vip.
--
-- @replaces-md5: public.fn_consume_rabbit_hunt_v2(uuid,uuid)=304487d5c9f4b315bdf7b99a5d7f5fb3
-- @replaces-md5: public.fn_rabbit_hunt_charge_preview()=a788dc561345bcc4e243978cbebd3b3b
-- @replaces-md5: public.fn_reveal_rabbit_hunt(uuid,bigint)=09a6f373e43447b2618c5289e4ea9cb4
-- @replaces-md5: public.fn_use_throwable_v2(text,uuid)=afd71f8e113f88c4b4f6f3c274c3c321
-- @replaces-md5: public.fn_purchase_time_banks_v2(integer,uuid)=2d89feaa3849c247837f80749ddd7b41
-- @replaces-md5: public.fn_purchase_feature_v2(uuid,text,uuid)=5252cf01d90355527fdb1d9c1d1d8808
-- @probe-exempt: public.fn_consume_rabbit_hunt_v2 charges diamonds. tests/unit/nonVipPrices.pg.test.ts runs it on PostgreSQL at both prices.
-- @probe-exempt: public.fn_reveal_rabbit_hunt charges diamonds. tests/unit/nonVipPrices.pg.test.ts runs it on PostgreSQL at both prices.
-- @probe-exempt: public.fn_use_throwable_v2 charges diamonds. tests/unit/nonVipPrices.pg.test.ts runs it on PostgreSQL at both prices.
-- @probe-exempt: public.fn_purchase_time_banks_v2 charges diamonds. tests/unit/nonVipPrices.pg.test.ts runs it on PostgreSQL at both prices.
-- @probe-exempt: public.fn_purchase_feature_v2 charges diamonds. tests/unit/nonVipPrices.pg.test.ts runs it on PostgreSQL at both prices.
-- @live-proof: (SELECT count(*) = 4 FROM public.feature_pricing f JOIN (VALUES ('rabbit_hunt',5,10,NULL),('time_bank_seconds',5,15,NULL),('throwable',1,2,10),('show_stack_bb',0,0,NULL)) w(feature,member,without,free) ON w.feature = f.feature AND w.member = f.diamond_cost AND w.without = f.diamond_cost_without_vip AND w.free IS NOT DISTINCT FROM f.monthly_free_without_vip)
-- @live-proof: NOT EXISTS (SELECT FROM public.feature_pricing WHERE feature IN ('auto_time_bank','offline_protection'))
-- @live-proof: NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'feature_pricing' AND column_name = 'vip_tiers_included')
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_feature_price(uuid,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_feature_price(uuid,text)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_consume_rabbit_hunt_v2(uuid,uuid)', '304487d5c9f4b315bdf7b99a5d7f5fb3'),
    ('public.fn_rabbit_hunt_charge_preview()', 'a788dc561345bcc4e243978cbebd3b3b'),
    ('public.fn_reveal_rabbit_hunt(uuid,bigint)', '09a6f373e43447b2618c5289e4ea9cb4'),
    ('public.fn_use_throwable_v2(text,uuid)', 'afd71f8e113f88c4b4f6f3c274c3c321'),
    ('public.fn_purchase_time_banks_v2(integer,uuid)', '2d89feaa3849c247837f80749ddd7b41'),
    ('public.fn_purchase_feature_v2(uuid,text,uuid)', '5252cf01d90355527fdb1d9c1d1d8808')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) <> r.pin THEN
      RAISE EXCEPTION 'Review the installed % before changing its price lookup', r.signature;
    END IF;
  END LOOP;
END $pin$;

ALTER TABLE public.feature_pricing
  ADD COLUMN diamond_cost_without_vip integer CHECK (diamond_cost_without_vip >= 0),
  ADD COLUMN monthly_free_without_vip integer CHECK (monthly_free_without_vip >= 0),
  DROP COLUMN vip_tiers_included;
COMMENT ON COLUMN public.feature_pricing.diamond_cost IS
  'The member price: what a VIP pays past the monthly allowance. The price for everyone when diamond_cost_without_vip is NULL. Charge public.fn_feature_price, never this column alone.';
COMMENT ON COLUMN public.feature_pricing.diamond_cost_without_vip IS
  'What a player without VIP pays. NULL means the same as diamond_cost.';
COMMENT ON COLUMN public.feature_pricing.monthly_free_without_vip IS
  'Free uses a UTC calendar month for a player without VIP. Read for throwable only; a VIP reads fn_vip_monthly_allowance.';

-- An upsert, so a copy of the schema without its rows ends with the same four prices.
INSERT INTO public.feature_pricing AS f
  (feature, diamond_cost, diamond_cost_without_vip, monthly_free_without_vip, usage_type, description)
VALUES
  ('rabbit_hunt', 5, 10, NULL, 'per_use', 'See the cards that would have come'),
  ('time_bank_seconds', 5, 15, NULL, 'per_use', 'Extra time bank (20 seconds)'),
  ('throwable', 1, 2, 10, 'per_use', 'Throw item at table'),
  ('show_stack_bb', 0, 0, NULL, 'per_session', 'Display stack in big blinds')
ON CONFLICT (feature) DO UPDATE
  SET diamond_cost = EXCLUDED.diamond_cost, diamond_cost_without_vip = EXCLUDED.diamond_cost_without_vip,
      monthly_free_without_vip = EXCLUDED.monthly_free_without_vip, usage_type = EXCLUDED.usage_type,
      description = EXCLUDED.description;

DELETE FROM public.feature_pricing WHERE feature IN ('auto_time_bank', 'offline_protection');

CREATE FUNCTION public.fn_feature_price(p_user_id uuid, p_feature text)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  -- What this player pays for one of this feature, once free uses are spent. NULL: not for sale.
  SELECT CASE
           WHEN f.diamond_cost_without_vip IS NULL THEN f.diamond_cost
           WHEN COALESCE((SELECT e.is_vip FROM public.fn_vip_entitlement(p_user_id) e), false) THEN f.diamond_cost
           ELSE f.diamond_cost_without_vip
         END
    FROM public.feature_pricing f
   WHERE f.feature = p_feature;
$function$;
COMMENT ON FUNCTION public.fn_feature_price(uuid,text) IS
  'The one place a feature price is decided (owner-approved 2026-12-22). Every function that charges for a feature_pricing row reads it.';
REVOKE ALL ON FUNCTION public.fn_feature_price(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_feature_price(uuid,text) TO service_role;

-- The six readers. Only the price lookup changes in each.
DO $in_place$
DECLARE
  definition text := pg_get_functiondef('public.fn_consume_rabbit_hunt_v2(uuid,uuid)'::regprocedure);
  edited text := definition;
  prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid = 'public.fn_consume_rabbit_hunt_v2(uuid,uuid)'::regprocedure);
  e record;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    (1, $before$  v_default_cost    CONSTANT int := 5;
$before$, $after$$after$),
    (2, $before$  SELECT COALESCE(diamond_cost, v_default_cost) INTO v_cost
    FROM public.feature_pricing
   WHERE feature = 'rabbit_hunt'
   LIMIT 1;
  v_cost := COALESCE(v_cost, v_default_cost);

  IF v_cost < 0 THEN$before$, $after$  v_cost := public.fn_feature_price(p_user_id, 'rabbit_hunt');

  IF v_cost IS NULL OR v_cost < 0 THEN$after$)
  ) AS edits(step, before_text, after_text) ORDER BY step LOOP
    IF length(edited) - length(replace(edited, e.before_text, '')) <> length(e.before_text) THEN
      RAISE EXCEPTION 'Price lookup % was not found exactly once in public.fn_consume_rabbit_hunt_v2(uuid,uuid)', e.step;
    END IF;
    edited := replace(edited, e.before_text, e.after_text);
  END LOOP;
  EXECUTE edited;
  IF pg_get_functiondef('public.fn_consume_rabbit_hunt_v2(uuid,uuid)'::regprocedure) IS DISTINCT FROM edited
     OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = 'public.fn_consume_rabbit_hunt_v2(uuid,uuid)'::regprocedure
                       AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
    RAISE EXCEPTION 'Unrelated source or grants changed on public.fn_consume_rabbit_hunt_v2(uuid,uuid)';
  END IF;
END $in_place$;

DO $in_place$
DECLARE
  definition text := pg_get_functiondef('public.fn_rabbit_hunt_charge_preview()'::regprocedure);
  edited text := definition;
  prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid = 'public.fn_rabbit_hunt_charge_preview()'::regprocedure);
  e record;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    (1, $before$  SELECT COALESCE(fp.diamond_cost, 5) INTO v_cost FROM public.feature_pricing fp
   WHERE fp.feature = 'rabbit_hunt' LIMIT 1;
  v_cost := COALESCE(v_cost, 5);
$before$, $after$  v_cost := public.fn_feature_price(v_uid, 'rabbit_hunt');
$after$)
  ) AS edits(step, before_text, after_text) ORDER BY step LOOP
    IF length(edited) - length(replace(edited, e.before_text, '')) <> length(e.before_text) THEN
      RAISE EXCEPTION 'Price lookup % was not found exactly once in public.fn_rabbit_hunt_charge_preview()', e.step;
    END IF;
    edited := replace(edited, e.before_text, e.after_text);
  END LOOP;
  EXECUTE edited;
  IF pg_get_functiondef('public.fn_rabbit_hunt_charge_preview()'::regprocedure) IS DISTINCT FROM edited
     OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = 'public.fn_rabbit_hunt_charge_preview()'::regprocedure
                       AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
    RAISE EXCEPTION 'Unrelated source or grants changed on public.fn_rabbit_hunt_charge_preview()';
  END IF;
END $in_place$;

DO $in_place$
DECLARE
  definition text := pg_get_functiondef('public.fn_reveal_rabbit_hunt(uuid,bigint)'::regprocedure);
  edited text := definition;
  prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid = 'public.fn_reveal_rabbit_hunt(uuid,bigint)'::regprocedure);
  e record;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    (1, $before$  SELECT diamond_cost INTO v_price FROM public.feature_pricing WHERE feature = 'rabbit_hunt';
  v_price := COALESCE(v_price, 1);
$before$, $after$  v_price := public.fn_feature_price(v_caller, 'rabbit_hunt');
$after$)
  ) AS edits(step, before_text, after_text) ORDER BY step LOOP
    IF length(edited) - length(replace(edited, e.before_text, '')) <> length(e.before_text) THEN
      RAISE EXCEPTION 'Price lookup % was not found exactly once in public.fn_reveal_rabbit_hunt(uuid,bigint)', e.step;
    END IF;
    edited := replace(edited, e.before_text, e.after_text);
  END LOOP;
  EXECUTE edited;
  IF pg_get_functiondef('public.fn_reveal_rabbit_hunt(uuid,bigint)'::regprocedure) IS DISTINCT FROM edited
     OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = 'public.fn_reveal_rabbit_hunt(uuid,bigint)'::regprocedure
                       AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
    RAISE EXCEPTION 'Unrelated source or grants changed on public.fn_reveal_rabbit_hunt(uuid,bigint)';
  END IF;
END $in_place$;

DO $in_place$
DECLARE
  definition text := pg_get_functiondef('public.fn_use_throwable_v2(text,uuid)'::regprocedure);
  edited text := definition;
  prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid = 'public.fn_use_throwable_v2(text,uuid)'::regprocedure);
  e record;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    (1, $before$  v_member_free constant integer := 30;
$before$, $after$  v_member_free constant integer := COALESCE((SELECT fp.monthly_free_without_vip
    FROM public.feature_pricing fp WHERE fp.feature = 'throwable'), 0);
  v_price       integer;
$after$),
    (2, $before$  v_res := public.deduct_diamonds(
    v_uid,
    1,
$before$, $after$  v_price := public.fn_feature_price(v_uid, 'throwable');
  v_res := public.deduct_diamonds(
    v_uid,
    v_price,
$after$),
    (3, $before$    'diamonds_spent', 1,
$before$, $after$    'diamonds_spent', v_price,
$after$)
  ) AS edits(step, before_text, after_text) ORDER BY step LOOP
    IF length(edited) - length(replace(edited, e.before_text, '')) <> length(e.before_text) THEN
      RAISE EXCEPTION 'Price lookup % was not found exactly once in public.fn_use_throwable_v2(text,uuid)', e.step;
    END IF;
    edited := replace(edited, e.before_text, e.after_text);
  END LOOP;
  EXECUTE edited;
  IF pg_get_functiondef('public.fn_use_throwable_v2(text,uuid)'::regprocedure) IS DISTINCT FROM edited
     OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = 'public.fn_use_throwable_v2(text,uuid)'::regprocedure
                       AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
    RAISE EXCEPTION 'Unrelated source or grants changed on public.fn_use_throwable_v2(text,uuid)';
  END IF;
END $in_place$;

DO $in_place$
DECLARE
  definition text := pg_get_functiondef('public.fn_purchase_time_banks_v2(integer,uuid)'::regprocedure);
  edited text := definition;
  prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid = 'public.fn_purchase_time_banks_v2(integer,uuid)'::regprocedure);
  e record;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    (1, $before$  SELECT diamond_cost INTO v_unit_cost
    FROM public.feature_pricing
   WHERE feature = 'time_bank_seconds';
$before$, $after$  v_unit_cost := public.fn_feature_price(v_caller, 'time_bank_seconds');
$after$)
  ) AS edits(step, before_text, after_text) ORDER BY step LOOP
    IF length(edited) - length(replace(edited, e.before_text, '')) <> length(e.before_text) THEN
      RAISE EXCEPTION 'Price lookup % was not found exactly once in public.fn_purchase_time_banks_v2(integer,uuid)', e.step;
    END IF;
    edited := replace(edited, e.before_text, e.after_text);
  END LOOP;
  EXECUTE edited;
  IF pg_get_functiondef('public.fn_purchase_time_banks_v2(integer,uuid)'::regprocedure) IS DISTINCT FROM edited
     OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = 'public.fn_purchase_time_banks_v2(integer,uuid)'::regprocedure
                       AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
    RAISE EXCEPTION 'Unrelated source or grants changed on public.fn_purchase_time_banks_v2(integer,uuid)';
  END IF;
END $in_place$;

DO $in_place$
DECLARE
  definition text := pg_get_functiondef('public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure);
  edited text := definition;
  prior_acl aclitem[] := (SELECT p.proacl FROM pg_proc p WHERE p.oid = 'public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure);
  e record;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    (1, $before$  SELECT feature, diamond_cost, usage_type INTO v_price
$before$, $after$  SELECT feature, public.fn_feature_price(v_caller, feature) AS diamond_cost, usage_type INTO v_price
$after$)
  ) AS edits(step, before_text, after_text) ORDER BY step LOOP
    IF length(edited) - length(replace(edited, e.before_text, '')) <> length(e.before_text) THEN
      RAISE EXCEPTION 'Price lookup % was not found exactly once in public.fn_purchase_feature_v2(uuid,text,uuid)', e.step;
    END IF;
    edited := replace(edited, e.before_text, e.after_text);
  END LOOP;
  EXECUTE edited;
  IF pg_get_functiondef('public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure) IS DISTINCT FROM edited
     OR NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = 'public.fn_purchase_feature_v2(uuid,text,uuid)'::regprocedure
                       AND p.proacl IS NOT DISTINCT FROM prior_acl) THEN
    RAISE EXCEPTION 'Unrelated source or grants changed on public.fn_purchase_feature_v2(uuid,text,uuid)';
  END IF;
END $in_place$;

-- @probe-for: public.fn_feature_price
-- @probe-for: public.fn_rabbit_hunt_charge_preview
DO $probe$
BEGIN
  IF public.fn_feature_price(gen_random_uuid(), 'rabbit_hunt') IS DISTINCT FROM 10
     OR public.fn_feature_price(NULL, 'card_back_neon') IS DISTINCT FROM
        (SELECT diamond_cost FROM public.feature_pricing WHERE feature = 'card_back_neon')
     OR public.fn_feature_price(NULL, 'no_such_feature') IS NOT NULL THEN
    RAISE EXCEPTION 'A price without VIP was not the row''s';
  END IF;
  PERFORM set_config('request.jwt.claims', '{}', true), set_config('request.jwt.claim.sub', '', true);
  IF public.fn_rabbit_hunt_charge_preview()->>'source' IS DISTINCT FROM 'signed_out' THEN
    RAISE EXCEPTION 'A visitor was quoted a price';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_consume_rabbit_hunt_v2(uuid,uuid)', '8cb3732d7b72427f27264fc6c7c15b97'),
    ('public.fn_rabbit_hunt_charge_preview()', '074259d368bb83c08c4bf4083bc7afb7'),
    ('public.fn_reveal_rabbit_hunt(uuid,bigint)', '52f69ace74e5019d9f1765d0bab4c28e'),
    ('public.fn_use_throwable_v2(text,uuid)', '2ff2b6277600745d39e6449d27c254e0'),
    ('public.fn_purchase_time_banks_v2(integer,uuid)', '6e44f8fe45945c9e761c9e20875b9257'),
    ('public.fn_purchase_feature_v2(uuid,text,uuid)', '15534cceb04ead632eedd2576233d242')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;
COMMIT;
