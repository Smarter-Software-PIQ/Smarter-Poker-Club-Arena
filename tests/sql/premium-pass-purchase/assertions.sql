-- Every call below is made as service_role, the only role that may make it.
\set ON_ERROR_STOP on
SET request.jwt.claims = '{"role":"service_role"}';

CREATE FUNCTION pg_temp.ok(p_name text, p_pass boolean, p_detail text DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_pass IS NOT TRUE THEN RAISE EXCEPTION 'FAILED %: %', p_name, p_detail; END IF;
  RAISE NOTICE 'ok %', p_name;
END $$;
CREATE FUNCTION pg_temp.player(p_n integer, p_diamonds bigint, p_vip boolean DEFAULT false, p_until timestamptz DEFAULT NULL)
 RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.profiles (id, is_vip, vip_expires_at, diamonds, diamond_balance)
  VALUES (('00000000-0000-4000-8000-0000000001' || lpad(p_n::text, 2, '0'))::uuid, p_vip, p_until, p_diamonds, p_diamonds)
  RETURNING id $$;
-- What a player has, as one line: balance, journal rows, passes, receipts.
CREATE FUNCTION pg_temp.books(p_user uuid) RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT diamonds FROM public.profiles WHERE id = p_user)::text || '/' ||
         (SELECT count(*) FROM public.diamond_transactions WHERE user_id = p_user)::text || '/' ||
         (SELECT count(*) FROM public.premium_feature_access WHERE user_id = p_user)::text || '/' ||
         (SELECT count(*) FROM public.digital_purchase_receipts WHERE user_id = p_user)::text $$;

DO $$
DECLARE
  u uuid; r1 uuid := gen_random_uuid(); a jsonb; b jsonb; t record; p record; c record; n integer := 20;
BEGIN
  PERFORM pg_temp.ok('the migration probe left nothing behind',
    pg_temp.books('00000000-0000-4000-8000-000000000001') = '1000/0/0/0');

  -- Purchase.
  u := pg_temp.player(1, 100);
  a := public.fn_purchase_premium_pass(u, 'bankroll_pro', r1);
  PERFORM pg_temp.ok('a purchase charges the listed price once',
    (a->>'success')::boolean AND (a->>'cost')::int = 25 AND (a->>'balance')::int = 75
    AND pg_temp.books(u) = '75/1/1/1', a::text || ' ' || pg_temp.books(u));
  SELECT * INTO p FROM public.premium_feature_access WHERE user_id = u;
  PERFORM pg_temp.ok('the pass lasts 24 hours and records the price',
    p.feature_key = 'bankroll_pro' AND p.diamonds_spent = 25
    AND p.expires_at = now() + interval '24 hours' AND (a->>'expires_at')::timestamptz = p.expires_at);
  SELECT * INTO t FROM public.diamond_transactions WHERE user_id = u;
  PERFORM pg_temp.ok('the ledger books it as a spend with a stable reference',
    t.amount = -25 AND t.issuance_class = 'spend' AND t.counterparty = 'revenue:feature_unlock'
    AND t.reference_id = 'premium_pass:' || u || ':' || r1 AND t.balance_after = 75
    AND public.fn_ca_diamond_journal_origin(t.type, t.transaction_type, t.source, t.issuance_class, t.amount) = 'spend'
    AND NOT EXISTS (SELECT 1 FROM public.fixture_incidents), to_jsonb(t)::text);
  PERFORM pg_temp.ok('purchased lots are consumed like any other spend',
    (SELECT sum(amount) FROM public.fixture_lot_consumption WHERE user_id = u) = 25);

  -- Replay.
  b := public.fn_purchase_premium_pass(u, 'bankroll_pro', r1);
  PERFORM pg_temp.ok('a repeated request gets its first receipt and moves nothing',
    b = a AND pg_temp.books(u) = '75/1/1/1', b::text);
  UPDATE public.premium_feature_access SET expires_at = now() - interval '1 second' WHERE user_id = u;
  b := public.fn_purchase_premium_pass(u, 'bankroll_pro', r1);
  PERFORM pg_temp.ok('the replay still answers after the pass ran out', b = a AND pg_temp.books(u) = '75/1/1/1');
  b := public.fn_purchase_premium_pass(u, 'lives', r1);
  PERFORM pg_temp.ok('a request id buys one thing only',
    b->>'code' = 'REQUEST_ID_REUSED' AND pg_temp.books(u) = '75/1/1/1', b::text);
  b := public.fn_purchase_premium_pass(u, 'bankroll_pro', gen_random_uuid());
  PERFORM pg_temp.ok('an expired pass can be bought again',
    (b->>'success')::boolean AND pg_temp.books(u) = '50/2/2/2', b::text);

  -- Already active.
  b := public.fn_purchase_premium_pass(u, 'bankroll_pro', gen_random_uuid());
  PERFORM pg_temp.ok('an active pass is not sold twice',
    b->>'code' = 'PASS_ACTIVE' AND pg_temp.books(u) = '50/2/2/2', b::text);
  b := public.fn_purchase_premium_pass(u, 'lives', gen_random_uuid());
  PERFORM pg_temp.ok('another feature is a separate pass', (b->>'success')::boolean, b::text);
  u := pg_temp.player(2, 400);
  b := public.fn_purchase_premium_pass(u, 'lives', gen_random_uuid());
  b := public.fn_purchase_premium_pass(u, 'daily_unlock_all', gen_random_uuid());
  PERFORM pg_temp.ok('a single pass can be followed by all-access',
    (b->>'success')::boolean AND (b->>'cost')::int = 150 AND pg_temp.books(u) = '225/2/2/2', b::text);
  b := public.fn_purchase_premium_pass(u, 'gto_training', gen_random_uuid());
  PERFORM pg_temp.ok('all-access refuses a single pass on top',
    b->>'code' = 'PASS_ACTIVE' AND b->>'active_feature_key' = 'daily_unlock_all'
    AND pg_temp.books(u) = '225/2/2/2', b::text);

  -- Insufficient, then topped up with the same request id.
  u := pg_temp.player(3, 24); r1 := gen_random_uuid();
  b := public.fn_purchase_premium_pass(u, 'lives', r1);
  PERFORM pg_temp.ok('a short balance is refused and nothing is written',
    b->>'code' = 'INSUFFICIENT_DIAMONDS' AND (b->>'required')::int = 25 AND (b->>'balance')::int = 24
    AND pg_temp.books(u) = '24/0/0/0', b::text);
  UPDATE public.profiles SET diamonds = 25, diamond_balance = 25 WHERE id = u;
  b := public.fn_purchase_premium_pass(u, 'lives', r1);
  PERFORM pg_temp.ok('a refusal is not a receipt, and exactly enough is enough',
    (b->>'success')::boolean AND pg_temp.books(u) = '0/1/1/1', b::text);

  -- VIP.
  u := pg_temp.player(4, 500, true, now() + interval '1 day');
  b := public.fn_purchase_premium_pass(u, 'lives', gen_random_uuid());
  PERFORM pg_temp.ok('a VIP is refused', b->>'code' = 'VIP_INCLUDED' AND pg_temp.books(u) = '500/0/0/0', b::text);
  u := pg_temp.player(5, 500, true, NULL);
  b := public.fn_purchase_premium_pass(u, 'daily_unlock_all', gen_random_uuid());
  PERFORM pg_temp.ok('a VIP with no end date is refused', b->>'code' = 'VIP_INCLUDED' AND pg_temp.books(u) = '500/0/0/0');
  UPDATE public.profiles SET vip_tier = 'lifetime', vip_expires_at = now() - interval '1 day' WHERE id = u;
  b := public.fn_purchase_premium_pass(u, 'lives', gen_random_uuid());
  PERFORM pg_temp.ok('a Lifetime VIP is refused whatever the date says', b->>'code' = 'VIP_INCLUDED' AND pg_temp.books(u) = '500/0/0/0');
  u := pg_temp.player(6, 500, true, now() - interval '1 second');
  b := public.fn_purchase_premium_pass(u, 'lives', gen_random_uuid());
  PERFORM pg_temp.ok('a lapsed VIP can buy', (b->>'success')::boolean AND pg_temp.books(u) = '475/1/1/1', b::text);

  -- Bad input.
  PERFORM pg_temp.ok('a missing request id is refused',
    public.fn_purchase_premium_pass(u, 'lives', NULL)->>'code' = 'INVALID_REQUEST');
  PERFORM pg_temp.ok('an unlisted key is refused',
    public.fn_purchase_premium_pass(u, 'bankroll_manager', gen_random_uuid())->>'code' = 'UNKNOWN_PASS');

  -- Every listed pass sells at its listed price.
  FOR c IN SELECT * FROM public.fn_premium_pass_catalog() LOOP
    n := n + 1; u := pg_temp.player(n, 1000);
    b := public.fn_purchase_premium_pass(u, c.feature_key, gen_random_uuid());
    IF (b->>'success')::boolean IS NOT TRUE
       OR pg_temp.books(u) <> (1000 - c.diamond_cost)::text || '/1/1/1' THEN
      RAISE EXCEPTION 'FAILED % at its price: %', c.feature_key, b;
    END IF;
  END LOOP;
  PERFORM pg_temp.ok('every listed pass sells at its listed price', n = 28);
  PERFORM pg_temp.ok('prices are the ones in force on 2026-12-23',
    (SELECT jsonb_object_agg(feature_key, diamond_cost) FROM public.fn_premium_pass_catalog())
    = '{"bankroll_pro":25,"poker_near_me":25,"lives":25,"gto_training":25,"trivia_pvp":25,"custom_avatar":25,"personal_assistant":100,"daily_unlock_all":150}'::jsonb);
END $$;

-- A pass row that cannot be written takes the debit back with it.
DO $$
DECLARE u uuid := pg_temp.player(40, 100); v_state text;
BEGIN
  ALTER TABLE public.premium_feature_access ADD CONSTRAINT refuse_everything CHECK (feature_key <> 'trivia_pvp') NOT VALID;
  BEGIN
    PERFORM public.fn_purchase_premium_pass(u, 'trivia_pvp', gen_random_uuid());
  EXCEPTION WHEN check_violation THEN v_state := 'refused';
  END;
  PERFORM pg_temp.ok('no pass, no charge', v_state = 'refused' AND pg_temp.books(u) = '100/0/0/0', pg_temp.books(u));
  ALTER TABLE public.premium_feature_access DROP CONSTRAINT refuse_everything;
END $$;

-- Browser roles can reach none of it; service_role can.
DO $$
DECLARE v_role text; v_refused integer := 0; v_sql text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_sql IN ARRAY ARRAY[
      'SELECT public.fn_purchase_premium_pass(gen_random_uuid(), ''lives'', gen_random_uuid())',
      'SELECT * FROM public.fn_premium_pass_catalog()',
      'SELECT public.deduct_diamonds(gen_random_uuid(), 1)',
      'INSERT INTO public.premium_feature_access (user_id, feature_key, expires_at) VALUES (gen_random_uuid(), ''lives'', now())'
    ] LOOP
      BEGIN
        EXECUTE format('SET LOCAL ROLE %I', v_role);
        EXECUTE v_sql;
      EXCEPTION WHEN insufficient_privilege THEN v_refused := v_refused + 1;
      END;
      RESET ROLE;
    END LOOP;
  END LOOP;
  PERFORM pg_temp.ok('browser roles are refused', v_refused = 8, v_refused::text);
END $$;
SET ROLE service_role;
SELECT public.fn_purchase_premium_pass('00000000-0000-4000-8000-000000000140', 'lives', gen_random_uuid())->>'success' AS sold \gset
RESET ROLE;
SELECT pg_temp.ok('service_role may buy for the player the API names', :'sold' = 'true');
