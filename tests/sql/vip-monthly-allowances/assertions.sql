-- Run after fixture.sql, preimage.sql and the migration. Every check prints
-- "ok <what>"; the test counts them.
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
CREATE FUNCTION pg_temp.used(p uuid, f text, n integer) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.vip_feature_usage_monthly (user_id, feature, month, usage_count)
  VALUES (p, f, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), n)
  ON CONFLICT (user_id, feature, month) DO UPDATE SET usage_count = EXCLUDED.usage_count; $$;

-- vip: a monthly VIP. life: Lifetime. free: not a VIP. gone: an expired VIP.
INSERT INTO public.profiles (id, is_vip, vip_tier, vip_expires_at, diamonds) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', true,  'monthly',  now() + interval '20 days', 100),
  ('aaaaaaaa-0000-0000-0000-000000000002', true,  'lifetime', NULL, 100),
  ('aaaaaaaa-0000-0000-0000-000000000003', false, NULL,       NULL, 100),
  ('aaaaaaaa-0000-0000-0000-000000000004', true,  'monthly',  now() - interval '1 day', 100);

DO $$
DECLARE
  vip  constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  life constant uuid := 'aaaaaaaa-0000-0000-0000-000000000002';
  free constant uuid := 'aaaaaaaa-0000-0000-0000-000000000003';
  gone constant uuid := 'aaaaaaaa-0000-0000-0000-000000000004';
  tbl  constant uuid := 'bbbbbbbb-0000-0000-0000-000000000001';
  r jsonb; a record; n integer;
BEGIN
  -- The source.
  ASSERT public.fn_vip_monthly_allowances() = '{"rabbit_hunt":500,"time_bank_seconds":4000,"throwable":500,"emoji_pack":1200,"tag_pack":1000}'::jsonb;
  RAISE NOTICE 'ok the source holds the ruled numbers';
  BEGIN
    PERFORM public.fn_vip_monthly_allowance('rabbit_hunts');
    RAISE EXCEPTION 'a mistyped feature was given an allowance';
  EXCEPTION WHEN invalid_parameter_value THEN
    RAISE NOTICE 'ok a mistyped feature is refused, not read as nothing';
  END;
  ASSERT NOT has_function_privilege('anon', 'public.fn_vip_monthly_allowances()', 'execute');
  ASSERT has_function_privilege('authenticated', 'public.fn_vip_monthly_allowances()', 'execute');
  RAISE NOTICE 'ok a signed-in player may read the source and a visitor may not';

  -- Time bank allowance: 4,000 seconds, both doors.
  PERFORM pg_temp.as_engine();
  SELECT * INTO a FROM public.fn_time_bank_allowance_v2(ARRAY[vip]);
  ASSERT a.vip_seconds_remaining = 4000 AND a.extra_seconds = 4000, row_to_json(a)::text;
  SELECT * INTO a FROM public.fn_time_bank_allowance(ARRAY[vip]);
  ASSERT a.vip_seconds_remaining = 4000 AND a.extra_seconds = 4000, row_to_json(a)::text;
  RAISE NOTICE 'ok a monthly VIP starts the month with 4000 seconds (200 time banks)';

  -- The month's use already recorded under the old allowance is kept.
  PERFORM pg_temp.used(vip, 'time_bank_seconds', 120);
  SELECT * INTO a FROM public.fn_time_bank_allowance_v2(ARRAY[vip]);
  ASSERT a.vip_seconds_remaining = 3880, row_to_json(a)::text;
  RAISE NOTICE 'ok a VIP who had used the old 120 seconds has 3880 left';

  -- The 7th time bank of the month was paid for before; now it is the VIP's.
  r := public.fn_consume_time_bank(vip, 20, gen_random_uuid());
  ASSERT (r->>'consumed_vip_seconds')::int = 20 AND (r->>'shortfall_seconds')::int = 0
     AND (r->>'consumed_purchased_uses')::int = 0, r::text;
  RAISE NOTICE 'ok a time bank past the old 120 seconds is taken from the VIP allowance';

  PERFORM pg_temp.used(vip, 'time_bank_seconds', 3990);
  r := public.fn_consume_time_bank(vip, 20, gen_random_uuid());
  ASSERT (r->>'consumed_vip_seconds')::int = 10 AND (r->>'shortfall_seconds')::int = 10, r::text;
  SELECT * INTO a FROM public.fn_time_bank_allowance_v2(ARRAY[vip]);
  ASSERT a.vip_seconds_remaining = 0 AND a.extra_seconds = 0, row_to_json(a)::text;
  r := public.fn_consume_time_bank(vip, 20, gen_random_uuid());
  ASSERT (r->>'consumed_vip_seconds')::int = 0 AND (r->>'shortfall_seconds')::int = 20, r::text;
  RAISE NOTICE 'ok the allowance ends at exactly 4000 seconds';

  SELECT * INTO a FROM public.fn_time_bank_allowance_v2(ARRAY[life]);
  ASSERT a.is_lifetime AND a.unlimited_activations AND a.vip_seconds_remaining IS NULL, row_to_json(a)::text;
  SELECT * INTO a FROM public.fn_time_bank_allowance_v2(ARRAY[free]);
  ASSERT NOT a.is_vip AND a.vip_seconds_remaining = 0 AND a.extra_seconds = 0, row_to_json(a)::text;
  SELECT * INTO a FROM public.fn_time_bank_allowance_v2(ARRAY[gone]);
  ASSERT NOT a.is_vip AND a.vip_seconds_remaining = 0, row_to_json(a)::text;
  RAISE NOTICE 'ok Lifetime stays unlimited; a non-VIP and an expired VIP get no allowance';

  -- Rabbit hunts: 500.
  PERFORM pg_temp.used(vip, 'rabbit_hunt', 100);
  r := public.fn_consume_rabbit_hunt_v2(vip, gen_random_uuid());
  ASSERT r->>'source' = 'vip_monthly' AND (r->>'vip_used')::int = 101
     AND (r->>'vip_remaining')::int = 399 AND (r->>'diamonds_spent')::int = 0, r::text;
  RAISE NOTICE 'ok the 101st rabbit hunt of the month is free for a monthly VIP';

  PERFORM pg_temp.used(vip, 'rabbit_hunt', 499);
  PERFORM pg_temp.as_player(vip);
  r := public.fn_rabbit_hunt_charge_preview();
  ASSERT r->>'source' = 'vip_allowance' AND (r->>'vip_remaining')::int = 1, r::text;
  PERFORM pg_temp.as_engine();
  r := public.fn_consume_rabbit_hunt_v2(vip, gen_random_uuid());
  ASSERT r->>'source' = 'vip_monthly' AND (r->>'vip_remaining')::int = 0, r::text;
  ASSERT NOT EXISTS (SELECT 1 FROM public.fixture_diamond_charges);
  RAISE NOTICE 'ok the 500th rabbit hunt is free and the preview says one is left';

  PERFORM pg_temp.as_player(vip);
  r := public.fn_rabbit_hunt_charge_preview();
  ASSERT r->>'source' = 'diamonds' AND (r->>'cost_diamonds')::int = 5
     AND (r->>'vip_remaining')::int = 0, r::text;
  PERFORM pg_temp.as_engine();
  r := public.fn_consume_rabbit_hunt_v2(vip, gen_random_uuid());
  ASSERT r->>'source' = 'diamonds' AND (r->>'diamonds_spent')::int = 5, r::text;
  SELECT count(*) INTO n FROM public.fixture_diamond_charges WHERE user_id = vip AND amount = 5;
  ASSERT n = 1;
  RAISE NOTICE 'ok the 501st rabbit hunt costs 5 diamonds, and the preview said so';

  r := public.fn_consume_rabbit_hunt_v2(free, gen_random_uuid());
  ASSERT r->>'source' = 'diamonds' AND (r->>'diamonds_spent')::int = 5, r::text;
  r := public.fn_consume_rabbit_hunt_v2(life, gen_random_uuid());
  ASSERT r->>'source' = 'lifetime_vip' AND (r->>'unlimited')::boolean, r::text;
  RAISE NOTICE 'ok a non-VIP still pays 5 diamonds and Lifetime is still unlimited';

  -- The sealed reveal door reads the same allowance.
  DELETE FROM public.fixture_diamond_charges;
  PERFORM pg_temp.used(vip, 'rabbit_hunt', 100);
  INSERT INTO public.rabbit_hunt_offers (table_id, hand_number, cards) VALUES (tbl, 1, '["As"]');
  INSERT INTO public.table_seats (table_id, user_id) VALUES (tbl, vip);
  PERFORM pg_temp.as_player(vip);
  r := public.fn_reveal_rabbit_hunt(tbl, 1);
  ASSERT (r->>'success')::boolean AND (r->>'charged')::int = 0
     AND (r->>'free_remaining')::int = 399, r::text;
  ASSERT NOT EXISTS (SELECT 1 FROM public.fixture_diamond_charges);
  RAISE NOTICE 'ok the reveal door gives the same 500';

  -- Throwables: still 500, now read from the source.
  INSERT INTO public.throw_usage (user_id, throwable_id, created_at)
  SELECT vip, 'tomato', date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    FROM generate_series(1, 499);
  r := public.fn_use_throwable_v2('tomato', gen_random_uuid());
  ASSERT r->>'source' = 'vip_monthly' AND (r->>'free_remaining')::int = 0
     AND NOT (r->>'paid')::boolean, r::text;
  UPDATE public.throw_usage SET created_at = date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
   WHERE user_id = vip;
  r := public.fn_use_throwable_v2('tomato', gen_random_uuid());
  ASSERT r->>'source' IS DISTINCT FROM 'vip_monthly' AND (r->>'diamonds_spent')::int = 1, r::text;
  RAISE NOTICE 'ok the 500th throwable is free and the 501st costs 1 diamond, as before';

  PERFORM pg_temp.as_player(free);
  r := public.fn_use_throwable_v2('tomato', gen_random_uuid());
  ASSERT r->>'source' = 'member_monthly' AND (r->>'free_remaining')::int = 29, r::text;
  RAISE NOTICE 'ok a non-VIP keeps the same 30 free throwables';
END $$;

-- No reader holds a number of its own any more.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS sig, p.prosrc
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN ('fn_consume_rabbit_hunt_v2', 'fn_rabbit_hunt_charge_preview',
         'fn_reveal_rabbit_hunt', 'fn_use_throwable_v2', 'fn_consume_time_bank',
         'fn_time_bank_allowance_v2', 'fn_time_bank_allowance')
  LOOP
    ASSERT r.prosrc ~ 'public\.fn_vip_monthly_allowance\(''(rabbit_hunt|time_bank_seconds|throwable)''\)', r.sig;
    ASSERT r.prosrc !~* ':=\s*(100|120|500|4000)\s*;' AND r.prosrc !~ '\m(120|4000)\s*-', r.sig;
  END LOOP;
  RAISE NOTICE 'ok all seven readers ask the source';
END $$;
