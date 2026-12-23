-- Run after the allowance, entitlement and price migrations. Every
-- charge goes through the installed function and is read back from the diamond debit it made. Every
-- check prints "ok <what>"; the test counts them.
\set ON_ERROR_STOP on
SET client_min_messages = notice;

CREATE FUNCTION pg_temp.as_engine() RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.role', 'service_role', false),
         set_config('request.jwt.claim.sub', '', false),
         set_config('request.jwt.claims', '{"role":"service_role"}', false); $$;
CREATE FUNCTION pg_temp.as_player(p uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.role', 'authenticated', false),
         set_config('request.jwt.claim.sub', p::text, false),
         set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',p)::text, false); $$;
CREATE FUNCTION pg_temp.debited() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  SELECT COALESCE(sum(amount), 0) INTO n FROM public.fixture_diamond_charges;
  DELETE FROM public.fixture_diamond_charges;
  RETURN n;
END $$;

INSERT INTO public.profiles (id, is_vip, vip_tier, vip_expires_at, diamonds) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', true,  'monthly',  now() + interval '20 days', 1000),
  ('aaaaaaaa-0000-0000-0000-000000000002', true,  'lifetime', now() - interval '1 day', 1000),
  ('aaaaaaaa-0000-0000-0000-000000000003', false, NULL,       NULL, 1000),
  ('aaaaaaaa-0000-0000-0000-000000000004', true,  'monthly',  now() - interval '1 day', 1000),
  ('aaaaaaaa-0000-0000-0000-000000000005', false, NULL,       NULL, 1000);
-- The fifth player holds an all-access pass, and has spent the hunts and throwables it carries.
INSERT INTO public.premium_feature_access (id, user_id, feature_key, expires_at, diamonds_spent, created_at)
VALUES ('cccccccc-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-000000000005',
        'daily_unlock_all', now() + interval '20 hours', 100, now() - interval '4 hours');

DO $$
DECLARE
  vip  constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  life constant uuid := 'aaaaaaaa-0000-0000-0000-000000000002';
  free constant uuid := 'aaaaaaaa-0000-0000-0000-000000000003';
  gone constant uuid := 'aaaaaaaa-0000-0000-0000-000000000004';
  pass constant uuid := 'aaaaaaaa-0000-0000-0000-000000000005';
  tbl  constant uuid := 'bbbbbbbb-0000-0000-0000-000000000001';
  who uuid; r jsonb; want integer; req uuid; w record;
BEGIN
  FOR w IN SELECT * FROM (VALUES
    ('rabbit_hunt', 5, 10), ('time_bank_seconds', 5, 15), ('throwable', 1, 2), ('show_stack_bb', 0, 0),
    ('card_back_neon', 75, 75)) AS t(feature, member, without)
  LOOP
    ASSERT public.fn_feature_price(vip, w.feature) = w.member, w.feature;
    ASSERT public.fn_feature_price(life, w.feature) = w.member, w.feature;
    ASSERT public.fn_feature_price(free, w.feature) = w.without, w.feature;
    ASSERT public.fn_feature_price(gone, w.feature) = w.without, w.feature;
    ASSERT public.fn_feature_price(pass, w.feature) = w.without, w.feature;
  END LOOP;
  ASSERT public.fn_feature_price(free, 'no_such_feature') IS NULL;
  ASSERT (SELECT e.state FROM public.fn_vip_entitlement(pass) e) = 'pass';
  RAISE NOTICE 'ok every price, for a VIP, Lifetime, an expired VIP, a pass and a player without VIP';

  -- A VIP with nothing left, a player without VIP and an expired VIP: hunt, preview, reveal.
  INSERT INTO public.vip_feature_usage_monthly (user_id, feature, month, usage_count)
  SELECT u, 'rabbit_hunt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 500 FROM unnest(ARRAY[vip, gone]) u
  UNION ALL SELECT pass, 'rabbit_hunt', 'pass:cccccccc-0000-0000-0000-000000000005', 500;
  FOREACH who IN ARRAY ARRAY[vip, free, gone, pass] LOOP
    want := CASE WHEN who = vip THEN 5 ELSE 10 END;
    PERFORM pg_temp.as_player(who);
    r := public.fn_rabbit_hunt_charge_preview();
    ASSERT r->>'source' = 'diamonds' AND (r->>'cost_diamonds')::int = want, r::text;
    PERFORM pg_temp.as_engine();
    req := gen_random_uuid();
    r := public.fn_consume_rabbit_hunt_v2(who, req);
    ASSERT (r->>'diamonds_spent')::int = want AND pg_temp.debited() = want, r::text;
    r := public.fn_consume_rabbit_hunt_v2(who, req);
    ASSERT (r->>'diamonds_spent')::int = 0 AND (r->>'original_diamonds_spent')::int = want
       AND pg_temp.debited() = 0, r::text;
  END LOOP;
  RAISE NOTICE 'ok a rabbit hunt costs what the preview said, and a retry costs nothing';

  INSERT INTO public.rabbit_hunt_offers (table_id, hand_number, cards, eligible_user_ids)
  VALUES (tbl, 7, '["As"]', ARRAY[vip, free, gone, pass]);
  INSERT INTO public.table_seats (table_id, user_id) VALUES (tbl, vip), (tbl, free), (tbl, gone), (tbl, pass);
  FOREACH who IN ARRAY ARRAY[vip, free, gone, pass] LOOP
    want := CASE WHEN who = vip THEN 5 ELSE 10 END;
    PERFORM pg_temp.as_player(who);
    r := public.fn_reveal_rabbit_hunt(tbl, 7);
    ASSERT (r->>'success')::boolean AND pg_temp.debited() = want, r::text;
  END LOOP;
  RAISE NOTICE 'ok the reveal door charges the same';

  FOREACH who IN ARRAY ARRAY[vip, free, gone, pass, life] LOOP
    PERFORM pg_temp.as_player(who);
    want := CASE WHEN who = life THEN 0 WHEN who = vip THEN 5 ELSE 15 END;
    r := public.fn_purchase_time_banks_v2(3, gen_random_uuid());
    ASSERT (r->>'success')::boolean AND pg_temp.debited() = want * 3, r::text;
  END LOOP;
  RAISE NOTICE 'ok three time banks cost 15 with VIP, 45 without and nothing for Lifetime';

  PERFORM pg_temp.as_player(free);
  -- Nobody can buy what everybody has: refused, nothing debited, nothing recorded.
  FOREACH who IN ARRAY ARRAY[free, vip, life] LOOP
    PERFORM pg_temp.as_player(who);
    FOR w IN SELECT unnest(ARRAY['auto_time_bank', 'offline_protection']) AS feature LOOP
      r := public.fn_purchase_feature_v2(who, w.feature, gen_random_uuid());
      ASSERT NOT (r->>'success')::boolean AND r->>'error' LIKE 'Unknown Feature%'
         AND pg_temp.debited() = 0, r::text;
      ASSERT public.fn_feature_price(who, w.feature) IS NULL;
    END LOOP;
  END LOOP;
  ASSERT NOT EXISTS (SELECT FROM public.feature_purchases WHERE feature IN ('auto_time_bank', 'offline_protection'));
  ASSERT NOT EXISTS (SELECT FROM public.digital_purchase_receipts
    WHERE request_payload->>'feature' IN ('auto_time_bank', 'offline_protection'));
  RAISE NOTICE 'ok auto time bank and offline protection are refused and nothing is charged';
  PERFORM pg_temp.as_player(free);
  r := public.fn_purchase_feature_v2(free, 'show_stack_bb', gen_random_uuid());
  ASSERT (r->>'success')::boolean AND (r->>'cost')::int = 0 AND pg_temp.debited() = 0, r::text;
  r := public.fn_purchase_feature_v2(free, 'card_back_neon', gen_random_uuid());
  ASSERT (r->>'cost')::int = 75 AND pg_temp.debited() = 75, r::text;
  PERFORM pg_temp.as_player(vip);
  r := public.fn_purchase_feature_v2(vip, 'card_back_neon', gen_random_uuid());
  ASSERT (r->>'cost')::int = 75 AND pg_temp.debited() = 75, r::text;
  RAISE NOTICE 'ok the stack in big blinds is free, a card back has one price';

  -- Throwables: 10 free without VIP, then 2. 500 with VIP, then 1.
  FOREACH who IN ARRAY ARRAY[vip, free, gone] LOOP
    want := CASE WHEN who = vip THEN 1 ELSE 2 END;
    INSERT INTO public.throw_usage (user_id, throwable_id, created_at)
    SELECT who, 'tomato', date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      FROM generate_series(1, CASE WHEN who = vip THEN 499 ELSE 9 END);
    PERFORM pg_temp.as_player(who);
    r := public.fn_use_throwable_v2('tomato', gen_random_uuid());
    ASSERT (r->>'free_remaining')::int = 0 AND pg_temp.debited() = 0, r::text;
    UPDATE public.throw_usage SET created_at = date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
     WHERE user_id = who;
    req := gen_random_uuid();
    r := public.fn_use_throwable_v2('tomato', req);
    ASSERT (r->>'paid')::boolean AND (r->>'diamonds_spent')::int = want AND pg_temp.debited() = want, r::text;
    r := public.fn_use_throwable_v2('tomato', req);
    ASSERT (r->>'original_diamonds_spent')::int = want AND pg_temp.debited() = 0, r::text;
  END LOOP;
  RAISE NOTICE 'ok the 11th throwable costs 2 without VIP and the 501st costs 1 with it';

  -- The row is the price: change it and every door follows.
  UPDATE public.feature_pricing SET diamond_cost_without_vip = 12 WHERE feature = 'rabbit_hunt';
  PERFORM pg_temp.as_player(free);
  ASSERT (public.fn_rabbit_hunt_charge_preview()->>'cost_diamonds')::int = 12;
  PERFORM pg_temp.as_engine();
  r := public.fn_consume_rabbit_hunt_v2(free, gen_random_uuid());
  ASSERT pg_temp.debited() = 12, r::text;
  DELETE FROM public.feature_pricing WHERE feature = 'rabbit_hunt';
  r := public.fn_consume_rabbit_hunt_v2(free, gen_random_uuid());
  ASSERT NOT (r->>'success')::boolean AND pg_temp.debited() = 0, r::text;
  RAISE NOTICE 'ok a new price reaches the preview and the charge, and no row means no charge';
END $$;

DO $$
DECLARE r record;
BEGIN
  ASSERT NOT EXISTS (SELECT FROM information_schema.columns
    WHERE table_name = 'feature_pricing' AND column_name = 'vip_tiers_included');
  FOR r IN SELECT p.oid::regprocedure::text AS sig, p.prosrc FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc LIKE '%feature_pricing%'
      AND p.proname NOT IN ('fn_feature_price')
  LOOP
    ASSERT r.prosrc LIKE '%fn_feature_price%', r.sig || ' prices a feature by itself';
  END LOOP;
  RAISE NOTICE 'ok no function here prices a feature by itself';
END $$;
